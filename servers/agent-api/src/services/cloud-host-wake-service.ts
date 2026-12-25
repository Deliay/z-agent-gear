import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import { CloudHost, normalizeCloudHostEverReady } from '../models/cloud-host.js';
import { Controller } from '../models/controller.js';
import { CloudStorage } from '../models/cloud-storage.js';
import { billingClient } from './billing-client.js';
import { cloudControllerClient } from './cloud-controller-client.js';
import { controllerKeyService } from './controller-key.js';
import { cloudStorageService } from './cloud-storage-service.js';
import { resolveHarnessKeysFromHost } from '../models/harness-keys.js';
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
  timeoutMs?: () => number;
}

export class CloudHostWakeService {
  private deps: CloudHostWakeDeps;

  constructor(deps: CloudHostWakeDeps = {}) {
    this.deps = deps;
  }

  /**
   * 唤醒休眠云电脑（复用同一 CloudHost 行 / controllerId / workingDirectoryId，
   * 不二次收取 cloud_host.create 创建费）。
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
    const timeoutMs =
      params.timeoutMs ?? (this.deps.timeoutMs ? this.deps.timeoutMs() : config.botCloudHostWakeTimeoutMs);

    const existing = await CloudHost.findOne({ _id: params.cloudHostId, deletedAt: null }).lean();
    if (!existing) {
      throw createBotError(BOT_ERRORS.cloudHostWakeFailed);
    }

    if (existing.status === 'STOPPING' || existing.status === 'FAILED') {
      throw createBotError(BOT_ERRORS.cloudHostWakeFailed);
    }

    if (existing.status === 'RUNNING') {
      const ctrl = await Controller.findById(existing.controllerId).select('status').lean();
      if (ctrl?.status === 'online') {
        return {
          cloudHostId: String(existing._id),
          controllerId: String(existing.controllerId),
          status: 'RUNNING',
        };
      }
      return this.waitForRunning(String(existing._id), String(existing.controllerId), timeoutMs);
    }

    // 仅当 STOPPED 时执行 CAS 唤醒；若已被并发请求推到 STARTING 则直接等待
    if (existing.status === 'STOPPED') {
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

      if (cas) {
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
                failureReason: 'missing spec or harness snapshot for wake',
              },
            },
          );
          log.warn({ cloudHostId: String(cas._id), failureCode: 'INVALID_SNAPSHOT' }, 'wake.failed');
          throw createBotError(BOT_ERRORS.cloudHostWakeFailed);
        }

        try {
          const rotated = await keyService.rotateForCloudHostWake(String(cas.controllerId), params.userId);
          if (!rotated) {
            throw new Error('controller key rotation failed');
          }
          log.info({ cloudHostId: String(cas._id), controllerId: String(cas.controllerId) }, 'wake.key_rotated');

          const tenantId = String(cas.tenantId);
          const account = await billing.getOrCreateAccount('tenant', tenantId);
          const modelKey = await billing.createCloudHostApiKey({
            accountId: account.id,
            ownerType: 'tenant',
            ownerId: tenantId,
            cloudHostId: String(cas._id),
            name: `cloud-host:${String(cas._id)}`.slice(0, 64),
          });

          let storagePayload: Record<string, unknown> | undefined;
          if (cas.storageId) {
            const attached = await storageService.attachStorage({
              storageId: String(cas.storageId),
              cloudHostId: String(cas._id),
              userId: params.userId,
              controllerId: String(cas.controllerId),
            });
            if (attached?.storage) {
              storagePayload = {
                id: String(cas.storageId),
                pvcName: (attached.storage as { pvcName?: string }).pvcName,
              };
            }
          }

          const started = await controllerClient.startHarness({
            hostId: String(cas._id),
            hostKey: rotated.rawKey,
            userId: String(cas.userId),
            controllerEndpoint: config.controllerApiInternalEndpoint,
            modelBaseUrl: config.cloudHostModelBaseUrl,
            modelApiKey: modelKey.secret,
            harnessKeys,
            ...(storagePayload ? { storage: storagePayload } : {}),
            spec: {
              cpu: cas.specCpu,
              memoryGi: cas.specMemoryGi,
              ephemeralStorageGi: cas.specEphemeralStorageGi,
            },
          } as never);

          const containerId = (started as { containerId?: string })?.containerId;
          if (containerId) {
            await CloudHost.updateOne({ _id: cas._id }, { $set: { containerId } });
            if (cas.storageId) {
              await storageService.recordContainer(String(cas.storageId), String(cas._id), containerId).catch(() => undefined);
            }
          }
          log.info({ cloudHostId: String(cas._id), controllerId: String(cas.controllerId) }, 'wake.container_started');
        } catch (err) {
          await CloudHost.updateOne(
            { _id: cas._id },
            {
              $set: {
                status: 'FAILED',
                wakeStartedAt: null,
                failureReason: err instanceof Error ? err.message : 'wake start failed',
              },
            },
          ).catch(() => undefined);
          if (cas.storageId && wakeStorageFrom) {
            if (wakeStorageFrom === 'IDLE') {
              await storageService.detachToIdle(String(cas.storageId), String(cas._id)).catch(() => undefined);
            }
            log.info({ cloudHostId: String(cas._id), wakeStorageFrom }, 'wake.storage_rollback');
          }
          log.error({ err, cloudHostId: String(cas._id) }, 'wake.failed');
          throw createBotError(BOT_ERRORS.cloudHostWakeFailed);
        }
      }
    }

    return this.waitForRunning(String(existing._id), String(existing.controllerId), timeoutMs);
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
