import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import { CloudHost, normalizeCloudHostEverReady } from '../models/cloud-host.js';
import { Controller } from '../models/controller.js';
import { CloudStorage } from '../models/cloud-storage.js';
import { resolveHarnessKeysFromHost } from '../models/harness-keys.js';
import { billingClient } from './billing-client.js';
import {
  cloudControllerClient,
  type StartHarnessInput,
  type StartHarnessStorageInput,
} from './cloud-controller-client.js';
import { controllerKeyService } from './controller-key.js';
import { cloudStorageService } from './cloud-storage-service.js';
import { cloudWorkloadReader, toHarnessSpec, type HarnessPreset } from './cloud-workload-reader.js';
import { cloudWorkloadCatalog } from './cloud-workload-catalog.js';
import { resolveCreateWorkloadPlan } from './cloud-host-workload-plan.js';
import { DistributedKeyedMutex } from './distributed-keyed-mutex.js';
import {
  assembleStartHarnessInput,
  buildStartHarnessSecrets,
  buildStartHarnessStoragePayload,
} from './cloud-host/start-payload.js';
import { resolveAgentGearMinVersion, type Doc, type KeyedMutexLike } from './cloud-host/shared.js';
import { BOT_ERRORS, createBotError } from './bot/bot-errors.js';

const log = rootLogger.child({ component: 'cloud-host-wake' });

const POLL_INTERVAL_MS = 1_000;

export interface WakeResult {
  cloudHostId: string;
  controllerId: string;
  status: 'RUNNING';
}

export interface CloudHostWakeDeps {
  controllerClient?: typeof cloudControllerClient;
  billing?: typeof billingClient;
  keyService?: typeof controllerKeyService;
  storageService?: typeof cloudStorageService;
  workloadReader?: typeof cloudWorkloadReader;
  catalog?: typeof cloudWorkloadCatalog;
  hostMutex?: KeyedMutexLike;
  buildSecrets?: typeof buildStartHarnessSecrets;
  ttlSeconds?: number;
  timeoutMs?: () => number;
}

export class CloudHostWakeService {
  private readonly deps: CloudHostWakeDeps;
  private readonly hostMutex: KeyedMutexLike;

  constructor(deps: CloudHostWakeDeps = {}) {
    this.deps = deps;
    this.hostMutex = deps.hostMutex ?? new DistributedKeyedMutex();
  }

  /**
   * 唤醒休眠云电脑（复用同一 CloudHost 行 / controllerId / workingDirectoryId，
   * 不二次收取 cloud_host.create 创建费）。
   * 持 `cloud-host:host:${cloudHostId}` 锁完成 CAS + 拉起容器，轮询在锁外进行以允许回调落库。
   */
  async wakeAndWait(params: {
    cloudHostId: string;
    userId: string;
    timeoutMs?: number;
  }): Promise<WakeResult> {
    const controllerClient = this.deps.controllerClient ?? cloudControllerClient;
    const billing = this.deps.billing ?? billingClient;
    const keyService = this.deps.keyService ?? controllerKeyService;
    const storageService = this.deps.storageService ?? cloudStorageService;
    const workloadReader = this.deps.workloadReader ?? cloudWorkloadReader;
    const catalog = this.deps.catalog ?? cloudWorkloadCatalog;
    const buildSecrets = this.deps.buildSecrets ?? buildStartHarnessSecrets;
    const ttlSeconds = this.deps.ttlSeconds ?? config.harnessContainerTtlSeconds;
    const timeoutMs =
      params.timeoutMs ?? (this.deps.timeoutMs ? this.deps.timeoutMs() : config.botCloudHostWakeTimeoutMs);

    const immediate = await this.hostMutex.runExclusive(
      `cloud-host:host:${params.cloudHostId}`,
      async (): Promise<{ controllerId: string; alreadyReady: boolean }> => {
        const existing = await CloudHost.findOne({ _id: params.cloudHostId, deletedAt: null }).lean();
        if (!existing) {
          throw createBotError(BOT_ERRORS.cloudHostWakeFailed);
        }
        if (existing.status === 'STOPPING' || existing.status === 'FAILED') {
          throw createBotError(BOT_ERRORS.cloudHostWakeFailed);
        }

        const controllerId = String(existing.controllerId);
        if (existing.status === 'RUNNING') {
          const ctrl = await Controller.findById(controllerId).select('status').lean();
          return { controllerId, alreadyReady: ctrl?.status === 'online' };
        }
        if (existing.status === 'STARTING') {
          return { controllerId, alreadyReady: false };
        }

        // status === 'STOPPED'：CAS 切到 STARTING 并复用同一 CloudHost / controllerId
        let wakeStorageFrom: 'IDLE' | 'ARCHIVED' | null = null;
        if (existing.storageId) {
          const storage = await CloudStorage.findById(existing.storageId).select('status').lean();
          if (storage?.status === 'IDLE' || storage?.status === 'ARCHIVED') {
            wakeStorageFrom = storage.status;
          }
        }

        const cas = await CloudHost.findOneAndUpdate(
          { _id: existing._id, deletedAt: null, status: 'STOPPED' },
          {
            $set: {
              status: 'STARTING',
              wakeStartedAt: new Date(),
              stoppedAt: null,
              failureReason: null,
              readyAt: null,
              everReady: normalizeCloudHostEverReady(existing),
              wakeStorageFrom,
            },
            $inc: { wakeCount: 1 },
          },
          { returnDocument: 'after', lean: true },
        );

        if (!cas) {
          return { controllerId, alreadyReady: false };
        }

        log.info(
          { cloudHostId: String(cas._id), controllerId: String(cas.controllerId), wakeCount: cas.wakeCount },
          'wake.cas',
        );

        const harnessKeys = resolveHarnessKeysFromHost(cas);
        const hasSpec = Boolean(cas.specCpu && cas.specMemoryGi);
        if (harnessKeys.length === 0 || !hasSpec) {
          await CloudHost.updateOne(
            { _id: cas._id },
            {
              $set: {
                status: 'FAILED',
                wakeStartedAt: null,
                wakeStorageFrom: null,
                failureReason: 'missing spec or harness snapshot for wake',
              },
            },
          );
          log.warn({ cloudHostId: String(cas._id), failureCode: 'INVALID_SNAPSHOT' }, 'wake.failed');
          throw createBotError(BOT_ERRORS.cloudHostWakeFailed);
        }

        let modelKeyId: string | null = null;
        let attachedStorage = false;
        let containerStarted = false;
        try {
          const tenantId = String(cas.tenantId);
          const presets: HarnessPreset[] = [];
          for (const key of harnessKeys) {
            const found = await workloadReader.findHarnessWorkload(key, tenantId);
            if (!found) {
              throw new Error(`harness is not available: ${key}`);
            }
            presets.push(found);
          }
          const allStandard = await catalog.listStandardAll();
          const workloadPlan = resolveCreateWorkloadPlan({
            harnessPresets: presets.map((preset) => ({
              id: preset.id,
              paramSchema: preset.paramSchema,
            })),
            selectedIds: [],
            standardCatalog: allStandard,
          });
          const harnessSpecs = presets.map(toHarnessSpec);

          const rotated = await keyService.rotateForCloudHostWake(String(cas.controllerId), params.userId);
          if (!rotated) {
            throw new Error('controller key rotation failed');
          }
          log.info({ cloudHostId: String(cas._id), controllerId: String(cas.controllerId) }, 'wake.key_rotated');

          const account = await billing.getOrCreateAccount('tenant', tenantId);
          const modelKey = await billing.createCloudHostApiKey({
            accountId: account.id,
            ownerType: 'tenant',
            ownerId: tenantId,
            cloudHostId: String(cas._id),
            name: `cloud-host:${String(cas.name || cas._id)}`.slice(0, 64),
          });
          modelKeyId = modelKey.apiKey.id;

          let storagePayload: StartHarnessStorageInput | undefined;
          if (cas.storageId) {
            const attached = await storageService.attachStorage({
              storageId: String(cas.storageId),
              cloudHostId: String(cas._id),
              userId: params.userId,
              controllerId: String(cas.controllerId),
            });
            if (attached?.storage) {
              attachedStorage = true;
              storagePayload = buildStartHarnessStoragePayload(
                attached.storage as Doc,
                attached.fromStatus,
              );
            }
          }

          const secrets = await buildSecrets({
            hostKey: rotated.rawKey,
            modelApiKey: modelKey.secret,
          });

          const startInput: StartHarnessInput = assembleStartHarnessInput({
            input: {
              hostId: String(cas._id),
              controllerId: String(cas.controllerId),
              controllerKeyId: String(rotated.key.id ?? cas.keyId),
              containerApiKeyId: modelKeyId,
              userId: String(cas.userId),
              tenantId,
              workspaceId: cas.resourceWorkspaceId ? String(cas.resourceWorkspaceId) : null,
              hostName: String(cas.name),
              harnessTypes: harnessKeys,
              harnessSpecs,
              expiresAt: new Date(Date.now() + ttlSeconds * 1000),
              billingAccountId: account.id,
              agentGearMinVersion: resolveAgentGearMinVersion(harnessKeys),
              workloadPlan,
              ...(typeof cas.containerImage === 'string' && cas.containerImage.trim()
                ? { image: cas.containerImage.trim() }
                : {}),
              ...(typeof cas.containerKey === 'string' && cas.containerKey.trim()
                ? { containerKey: cas.containerKey.trim() }
                : {}),
              spec: {
                id: cas.specId ? String(cas.specId) : String(cas._id),
                name: cas.specName ? String(cas.specName) : 'custom',
                cpu: Number(cas.specCpu),
                memoryGi: Number(cas.specMemoryGi),
                ephemeralStorageGi: Number(cas.specEphemeralStorageGi ?? 0),
              },
            },
            storage: storagePayload,
            secrets,
          });

          const started = await controllerClient.startHarness(startInput);
          containerStarted = true;

          await CloudHost.updateOne({ _id: cas._id }, { $set: { containerId: started.id } });
          if (cas.storageId && attachedStorage) {
            await storageService
              .recordContainer(String(cas.storageId), String(cas._id), started.id)
              .catch(() => undefined);
            await storageService
              .markAttached(String(cas.storageId), String(cas._id))
              .catch(() => undefined);
          }
          log.info(
            { cloudHostId: String(cas._id), controllerId: String(cas.controllerId), containerId: started.id },
            'wake.container_started',
          );
          return { controllerId: String(cas.controllerId), alreadyReady: false };
        } catch (err) {
          if (modelKeyId && !containerStarted) {
            await billing.revokeApiKeyById(modelKeyId).catch(() => undefined);
          }
          if (cas.storageId && (attachedStorage || wakeStorageFrom)) {
            const released = await storageService
              .releaseStorage(String(cas.storageId), String(cas._id))
              .catch(() => null);
            if (!released && wakeStorageFrom === 'IDLE') {
              await storageService
                .detachToIdle(String(cas.storageId), String(cas._id))
                .catch(() => undefined);
            }
            log.info({ cloudHostId: String(cas._id), wakeStorageFrom }, 'wake.storage_rollback');
          }
          await CloudHost.updateOne(
            { _id: cas._id },
            {
              $set: {
                status: 'FAILED',
                wakeStartedAt: null,
                wakeStorageFrom: null,
                failureReason: err instanceof Error ? err.message : 'wake start failed',
              },
            },
          ).catch(() => undefined);
          log.error({ err, cloudHostId: String(cas._id) }, 'wake.failed');
          throw createBotError(BOT_ERRORS.cloudHostWakeFailed);
        }
      },
      { lockKey: `cloud-host:host:${params.cloudHostId}` },
    );

    if (immediate.alreadyReady) {
      return {
        cloudHostId: params.cloudHostId,
        controllerId: immediate.controllerId,
        status: 'RUNNING',
      };
    }

    return this.waitForRunning(params.cloudHostId, immediate.controllerId, timeoutMs);
  }

  private async waitForRunning(
    cloudHostId: string,
    controllerId: string,
    timeoutMs: number,
  ): Promise<WakeResult> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const [host, ctrl] = await Promise.all([
        CloudHost.findById(cloudHostId).select('status failureReason').lean(),
        Controller.findById(controllerId).select('status').lean(),
      ]);
      if (!host || host.status === 'FAILED' || host.status === 'STOPPED' || host.status === 'STOPPING') {
        log.warn({ cloudHostId, status: host?.status ?? 'missing' }, 'wake.failed');
        throw createBotError(BOT_ERRORS.cloudHostWakeFailed);
      }
      if (host.status === 'RUNNING' && ctrl?.status === 'online') {
        log.info({ cloudHostId, controllerId }, 'wake.ready');
        return { cloudHostId, controllerId, status: 'RUNNING' };
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    }

    log.warn({ cloudHostId, controllerId }, 'wake.timeout');
    throw createBotError(BOT_ERRORS.cloudHostWakeInProgress);
  }
}

export const cloudHostWakeService = new CloudHostWakeService();
