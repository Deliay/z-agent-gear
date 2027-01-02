import mongoose from 'mongoose';
import { config } from '../../config/index.js';
import { CloudHost } from '../../models/cloud-host.js';
import {
  HARNESS_ACP_TYPES,
  isBuiltinHarnessKey,
  projectBuiltinHarnessTypes,
  type HarnessType,
} from '../../models/harness-keys.js';
import { CloudContainer } from '../../models/cloud-container.js';
import { Controller } from '../../models/controller.js';
import { ControllerKey } from '../../models/controller-key.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import {
  deleteWorkingDirectoryRows,
} from '../working-directory-compat.js';
import { GitHubAccount } from '../../models/github-account.js';
import { Session } from '../../models/session.js';
import {
  billingClient,
  BillingServiceUnavailableError,
  InsufficientBalanceError,
} from '../billing-client.js';
import {
  CloudControllerRequestError,
  CloudControllerUnavailableError,
  type StartHarnessStorageInput,
} from '../cloud-controller-client.js';
import { toHarnessSpec, type HarnessPreset } from '../cloud-workload-reader.js';
import { evictKeyById } from '../key-cache.js';
import { sessionService } from '../session.js';
import { actorFilter, getWorkspaceContext } from '../workspace-context.js';
import { controllerKeyService } from '../controller-key.js';
import { controllerService } from '../controller.js';
import { logVisibilityDenied } from '../workload-visibility.js';
import { cloudHostIssuesLinkageService } from '../cloud-host-issues-linkage.js';
import { configuredWorkflowService } from '../workflow/configured.js';
import {
  MAX_CREATE_WORKLOADS,
  resolveCreateWorkloadPlan,
  type CreateWorkloadPlanEntry,
} from '../cloud-host-workload-plan.js';
import { getLatestAgentGearVersion } from '../agent-gear-version.js';
import { cloudHostSpecService } from '../cloud-host-spec-service.js';
import { mapAgentGearUpgradeError, mapCloudHost } from './presenter.js';
import {
  DEFAULT_CONTAINER_KEY,
  resolveWorkloadContainerKeyMap,
} from '../cloud-workload-catalog.js';
import {
  ACTIVE_STATUSES,
  resolveAgentGearMinVersion,
  resolveHarnessSelection,
  parseWorkloadIds,
  type CloudHostAgentGearVersionInfo,
  type CloudHostCapabilitiesView,
  type CloudHostContainerOption,
  type CloudHostHarnessOption,
  type CloudHostRuntime,
  type CloudHostStopImpact,
  type CreateCloudHostInput,
  type Doc,
} from './shared.js';
import { cleanupOrphanContainers, isUncertainStartHarnessFailure } from './orphan-cleanup.js';
import {
  assembleStartHarnessInput,
  buildStartHarnessSecrets,
  buildStartHarnessStoragePayload,
} from './start-payload.js';

export { buildStartHarnessSecrets, buildStartHarnessStoragePayload } from './start-payload.js';

export interface ValidatedCreateCloudHostInput {
  name: string;
  harnessKeys: string[];
  legacyHarnessTypes: HarnessType[];
  workloadIds: string[];
  createDefaultSession: boolean;
  githubAccountId: string | null;
  storageId: string | null;
  specId: string;
  containerKey: string | null;
}

export class LifecycleManager {
  constructor(private readonly rt: CloudHostRuntime) {}

  async getCapabilities(tenantId?: string | null): Promise<CloudHostCapabilitiesView> {
    if (!config.harnessEnabled) {
      return { enabled: false, supportedHarnesses: [], harnessOptions: [], containerOptions: [] };
    }
    try {
      const [workloads, containers, allWorkloads] = await Promise.all([
        this.rt.workloadReader.listHarnessWorkloads(tenantId),
        this.rt.catalog.listContainers(tenantId),
        this.rt.catalog.listAllUnfiltered(),
      ]);
      const containerKeyMap = resolveWorkloadContainerKeyMap(allWorkloads);
      const harnessOptions: CloudHostHarnessOption[] = workloads.map((workload) => ({
        harnessKey: workload.harnessKey,
        displayName: workload.displayName,
        source: isBuiltinHarnessKey(workload.harnessKey) ? 'BUILTIN' : 'CUSTOM',
        available: true,
        containerKey: containerKeyMap.get(workload.id) ?? null,
      }));
      const containerOptions: CloudHostContainerOption[] = containers
        .filter((item) => Boolean(item.containerKey))
        .map((item) => ({
          workloadId: item.id,
          containerKey: item.containerKey as string,
          displayName: item.displayName,
          isPreset: item.isPreset,
          isDefault: item.containerKey === DEFAULT_CONTAINER_KEY,
        }));
      this.rt.logger.debug(
        {
          component: 'workload-visibility',
          entryPoint: 'cloud_host_capabilities',
          tenantId: tenantId ?? null,
          visibleCount: harnessOptions.length,
          containerCount: containerOptions.length,
        },
        'harness capabilities filtered',
      );
      return {
        enabled: true,
        supportedHarnesses: harnessOptions.map((option) => option.harnessKey),
        harnessOptions,
        containerOptions,
      };
    } catch {
      return { enabled: true, supportedHarnesses: [], harnessOptions: [], containerOptions: [] };
    }
  }

  private assertFeature(): void {
    if (!config.harnessEnabled) {
      throw new Error('harness feature is disabled');
    }
  }

  private assertConfigured(): void {
    if (
      !config.controllerApiInternalEndpoint ||
      !config.cloudHostModelBaseUrl ||
      !config.cloudControllerUrl ||
      !config.internalApiToken
    ) {
      throw new Error('cloud host is not configured');
    }
  }

  private validateInput(input: CreateCloudHostInput): {
    name: string;
    harnessKeys: string[];
    legacyHarnessTypes: HarnessType[];
    workloadIds: string[];
    createDefaultSession: boolean;
    githubAccountId: string | null;
    storageId: string | null;
    specId: string;
    containerKey: string | null;
  } {
    const name = (input.name ?? '').trim();
    if (!name) throw new Error('name is required');
    if (name.length > 64) throw new Error('name is too long');
    const rawAccountId =
      input.githubAccountId === undefined || input.githubAccountId === null
        ? ''
        : String(input.githubAccountId).trim();
    if (rawAccountId && !mongoose.isValidObjectId(rawAccountId)) {
      throw new Error('Github 账号不存在或不属于当前用户');
    }
    const rawStorageId =
      input.storageId === undefined || input.storageId === null
        ? ''
        : String(input.storageId).trim();
    if (rawStorageId && !mongoose.isValidObjectId(rawStorageId)) {
      throw new Error('storage not found');
    }
    const rawSpecId =
      input.specId === undefined || input.specId === null ? '' : String(input.specId).trim();
    if (!rawSpecId) throw new Error('spec not found');
    if (!mongoose.isValidObjectId(rawSpecId)) throw new Error('spec not found');
    const selection = resolveHarnessSelection(input);
    const rawContainerKey =
      input.containerKey === undefined || input.containerKey === null
        ? ''
        : String(input.containerKey).trim();
    return {
      name,
      harnessKeys: selection.harnessKeys,
      legacyHarnessTypes: selection.legacyTypes,
      workloadIds: parseWorkloadIds(input.workloadIds, MAX_CREATE_WORKLOADS),
      createDefaultSession: input.createDefaultSession !== false,
      githubAccountId: rawAccountId || null,
      storageId: rawStorageId || null,
      specId: rawSpecId,
      containerKey: rawContainerKey || null,
    };
  }

  private buildSpecSnapshot(specDoc: Record<string, unknown>): {
    specId: string;
    specName: string;
    specCpu: number;
    specMemoryGi: number;
    specEphemeralStorageGi: number;
  } {
    return {
      specId: String(specDoc._id ?? ''),
      specName: String(specDoc.name ?? ''),
      specCpu: Number(specDoc.cpu ?? 0),
      specMemoryGi: Number(specDoc.memoryGi ?? 0),
      specEphemeralStorageGi: Number(specDoc.ephemeralStorageGi ?? 0),
    };
  }

  /**
   * 创建前校验（feature/configured/参数/GitHub 账号归属）：在 span 与用户互斥锁之前执行，
   * 保持拆分前校验顺序与错误优先级，非法请求不等待锁、不产生 span。
   */
  async prepareCreate(
    userId: string,
    input: CreateCloudHostInput,
  ): Promise<ValidatedCreateCloudHostInput> {
    this.assertFeature();
    this.assertConfigured();
    const validated = this.validateInput(input);
    if (validated.githubAccountId) {
      const account = await GitHubAccount.findOne({
        _id: validated.githubAccountId,
        ...actorFilter(userId),
      }).lean();
      if (!account) throw new Error('Github 账号不存在或不属于当前用户');
    }
    return validated;
  }

  async createLocked(
    userId: string,
    prepared: ValidatedCreateCloudHostInput,
  ): Promise<Doc> {
    const {
      name,
      harnessKeys,
      legacyHarnessTypes,
      workloadIds,
      createDefaultSession,
      githubAccountId,
      storageId,
      specId,
      containerKey: requestedContainerKey,
    } = prepared;

    const workspaceContext = getWorkspaceContext();
    const ownerTenantId = workspaceContext?.tenantId ?? userId;
    const ownerWorkspaceId = workspaceContext?.id ?? null;

    // 解析容器基础镜像：对解析后的目标镜像统一执行存在性与租户可见性判定。
    // 显式指定缺失/不可见与缺省默认镜像存在但不可见均拒绝；仅「未显式指定且默认镜像目录
    // 未播种（记录完全不存在）」保留历史兼容回落。
    const targetContainerKey = requestedContainerKey ?? DEFAULT_CONTAINER_KEY;
    const containerWorkload = await this.rt.catalog.findContainerByKey(
      targetContainerKey,
      ownerTenantId,
    );
    let containerSnapshot: {
      containerWorkloadId: string | null;
      containerKey: string;
      containerDisplayName: string;
      containerImage: string | null;
    };
    if (containerWorkload) {
      containerSnapshot = {
        containerWorkloadId: containerWorkload.id,
        containerKey: containerWorkload.containerKey ?? targetContainerKey,
        containerDisplayName:
          containerWorkload.displayName ??
          (targetContainerKey === DEFAULT_CONTAINER_KEY ? 'Ubuntu' : targetContainerKey),
        containerImage: containerWorkload.containerImage ?? null,
      };
    } else if (requestedContainerKey) {
      // 显式指定：不存在或存在但不可见统一拒绝，不泄露存在性差异
      logVisibilityDenied('create_cloud_host', ownerTenantId, 'not_visible', {
        containerKey: targetContainerKey,
        explicit: true,
      });
      throw new Error(`container image is not available: ${targetContainerKey}`);
    } else {
      // 缺省默认镜像：用不叠加可见性的存在性查询区分「目录未播种」与「记录存在但隐藏」
      const existingContainer = await this.rt.catalog.findContainerByKey(
        targetContainerKey,
        null,
        { skipVisibility: true },
      );
      if (existingContainer) {
        logVisibilityDenied('create_cloud_host', ownerTenantId, 'not_visible', {
          containerKey: targetContainerKey,
          explicit: false,
        });
        throw new Error(`container image is not available: ${targetContainerKey}`);
      }
      this.rt.logger.info(
        {
          event: 'container_catalog_not_seeded',
          entryPoint: 'create_cloud_host',
          containerKey: targetContainerKey,
        },
        'container catalog not seeded, fallback to default image',
      );
      containerSnapshot = {
        containerWorkloadId: null,
        containerKey: DEFAULT_CONTAINER_KEY,
        containerDisplayName: 'Ubuntu',
        containerImage: null,
      };
    }

    const presets: HarnessPreset[] = [];
    for (const key of harnessKeys) {
      const found = await this.rt.workloadReader.findHarnessWorkload(key, ownerTenantId);
      if (!found) {
        logVisibilityDenied('create_cloud_host', ownerTenantId, 'not_visible', {
          harnessKey: key,
        });
        throw new Error(`harness is not available: ${key}`);
      }
      presets.push(found);
    }
    const workloadPlan = await this.resolveWorkloadPlan(
      presets,
      workloadIds,
      ownerTenantId,
      containerSnapshot.containerKey,
    );
    const harnessSpecs = presets.map(toHarnessSpec);

    let account: { id: string };
    try {
      account = await billingClient.getAccount('tenant', ownerTenantId);
    } catch {
      throw new Error('billing service unavailable');
    }

    const cloudHostId = new mongoose.Types.ObjectId().toString();
    const controllerId = new mongoose.Types.ObjectId().toString();
    const expiresAt = new Date(Date.now() + this.rt.ttlSeconds * 1000);
    const chargeKey = `cloud_host.create:${cloudHostId}`;

    const specDoc = await cloudHostSpecService.findVisibleById(specId, ownerTenantId);
    if (!specDoc) throw new Error('spec not found');
    const specSnapshot = this.buildSpecSnapshot(specDoc);
    const specPayload = {
      id: String(specDoc._id ?? specId),
      name: String(specDoc.name ?? ''),
      cpu: specSnapshot.specCpu,
      memoryGi: specSnapshot.specMemoryGi,
      ephemeralStorageGi: specSnapshot.specEphemeralStorageGi,
    };

    let attachment: Awaited<
      ReturnType<typeof this.rt.storageService.attachStorage>
    > | null = null;
    if (storageId) {
      attachment = await this.rt.storageService.attachStorage({
        storageId,
        cloudHostId,
        userId,
        controllerId,
      });
    }

    try {
      await billingClient.createCharge({
        accountId: account.id,
        productId: 'cloud_host.create',
        quantity: 1,
        idempotentKey: chargeKey,
        refType: 'cloud_host',
        refId: cloudHostId,
        description: `创建云容器 ${name}`,
      });
    } catch (err) {
      if (attachment) {
        await this.rt.storageService
          .releaseStorage(storageId as string, cloudHostId)
          .catch(() => undefined);
      }
      if (err instanceof InsufficientBalanceError) throw new Error('insufficient balance');
      if (err instanceof BillingServiceUnavailableError) {
        throw new Error('billing service unavailable');
      }
      throw err;
    }

    let keyId: string | null = null;
    const workspaceId: string | null = null;
    let modelKeyId: string | null = null;
    let containerStarted = false;
    let startHarnessFailure: unknown = null;

    try {
      const createdKey = await controllerKeyService.createForCloudHost(
        userId,
        controllerId,
        name,
      );
      keyId = String(createdKey.key.id);

      await controllerService.createCloudHostController(userId, controllerId, name, keyId);

      await CloudHost.create({
        _id: cloudHostId,
        userId,
        name,
        harnessKeys,
        harnessTypes: Array.from(
          new Set([...legacyHarnessTypes, ...projectBuiltinHarnessTypes(harnessKeys)]),
        ),
        status: 'STARTING',
        controllerId,
        keyId,
        workingDirectoryId: workspaceId,
        workspaceId,
        resourceWorkspaceId: ownerWorkspaceId,
        createDefaultSession,
        githubAccountId,
        storageId,
        startedAt: new Date(),
        ...specSnapshot,
        ...containerSnapshot,
      });

      const modelKey = await billingClient.createCloudHostApiKey({
        accountId: account.id,
        ownerType: 'tenant',
        ownerId: ownerTenantId,
        name: `cloud-host:${name}`.slice(0, 64),
        cloudHostId,
      });
      modelKeyId = modelKey.apiKey.id;
      const secrets = await buildStartHarnessSecrets({
        hostKey: createdKey.rawKey,
        modelApiKey: modelKey.secret,
      });

      const container = await this.rt.controllerClient
        .startHarness(
          assembleStartHarnessInput({
            input: {
              hostId: cloudHostId,
              controllerId,
              controllerKeyId: keyId,
              containerApiKeyId: modelKeyId,
              userId,
              tenantId: ownerTenantId,
              workspaceId: ownerWorkspaceId,
              hostName: name,
              harnessTypes: harnessKeys,
              harnessSpecs,
              expiresAt,
              billingAccountId: account.id,
              agentGearMinVersion: resolveAgentGearMinVersion(harnessKeys),
              workloadPlan,
              spec: specPayload,
              ...(containerSnapshot.containerImage ? { image: containerSnapshot.containerImage } : {}),
              containerKey: containerSnapshot.containerKey,
            },
            storage: attachment
              ? buildStartHarnessStoragePayload(attachment.storage, attachment.fromStatus)
              : null,
            secrets,
          }),
        )
        .catch((err) => {
          startHarnessFailure = err;
          if (err instanceof CloudControllerUnavailableError || err instanceof CloudControllerRequestError) {
            throw err;
          }
          throw new CloudControllerUnavailableError();
        });
      containerStarted = true;

      const updated = await CloudHost.findOneAndUpdate(
        { _id: cloudHostId, status: 'STARTING' },
        { $set: { containerId: container.id } },
        { returnDocument: 'after' },
      ).lean();
      if (!updated) {
        await this.reclaimStartedContainer(cloudHostId, container.id);
        if (attachment) {
          await this.rt.storageService
            .releaseStorage(storageId as string, cloudHostId)
            .catch(() => undefined);
        }
        const current = await CloudHost.findById(cloudHostId).lean();
        if (!current) throw new Error('Cloud host not found');
        return mapCloudHost(current as Doc, 0);
      }
      if (attachment) {
        await this.rt.storageService
          .recordContainer(storageId as string, cloudHostId, container.id)
          .catch(() => undefined);
        await this.rt.storageService
          .markAttached(storageId as string, cloudHostId)
          .catch((err) => {
            this.rt.logger.warn(
              { event: 'storage-attach-confirm-failed', cloudHostId, err },
              'confirm storage attached failed',
            );
          });
      }
      return mapCloudHost(updated as Doc, 0);
    } catch (err) {
      if (!containerStarted) {
        await billingClient
          .refundCharge({
            idempotentKey: chargeKey,
            refundKey: `cloud_host.create.refund:${cloudHostId}`,
            reason: (err as Error)?.message || 'create failed',
          })
          .catch((refundErr) => {
            this.rt.logger.warn(
              { event: 'refund-create-charge-failed', err: refundErr },
              'refund create charge failed',
            );
          });
        await this.rollback({
          userId,
          cloudHostId,
          controllerId,
          keyId,
          workspaceId,
        });
        if (attachment) {
          await this.rt.storageService
            .releaseStorage(storageId as string, cloudHostId)
            .catch((releaseErr) => {
              this.rt.logger.warn(
                { event: 'storage-release-rollback-failed', cloudHostId, err: releaseErr },
                'release storage on rollback failed',
              );
            });
        }
        if (
          startHarnessFailure !== null &&
          isUncertainStartHarnessFailure(startHarnessFailure)
        ) {
          const runCleanup = async (): Promise<void> => {
            try {
              await cleanupOrphanContainers({
                client: this.rt.controllerClient,
                cloudHostId,
                logger: this.rt.logger,
              });
            } catch (cleanupErr) {
              this.rt.logger.warn(
                {
                  event: 'start-harness-orphan-cleanup',
                  cloudHostId,
                  err: cleanupErr,
                },
                'orphan container cleanup failed',
              );
            }
          };
          try {
            this.rt.scheduleBackground(runCleanup);
          } catch (cleanupErr) {
            this.rt.logger.warn(
              {
                event: 'start-harness-orphan-cleanup',
                cloudHostId,
                err: cleanupErr,
              },
              'orphan container cleanup failed',
            );
          }
        }
      }
      if (err instanceof CloudControllerUnavailableError) {
        throw new Error('control plane unavailable');
      }
      if (err instanceof CloudControllerRequestError) {
        throw new Error('control plane unavailable');
      }
      if (err instanceof BillingServiceUnavailableError) {
        throw new Error('billing service unavailable');
      }
      throw err;
    }
  }

  private buildStoragePayload(
    storage: Doc,
    fromStatus: 'IDLE' | 'ARCHIVED',
  ): StartHarnessStorageInput {
    return buildStartHarnessStoragePayload(storage, fromStatus);
  }

  async rollback(input: {
    userId: string;
    cloudHostId: string;
    controllerId: string;
    keyId: string | null;
    workspaceId: string | null;
  }): Promise<void> {
    const tasks: Array<Promise<unknown>> = [
      billingClient.revokeApiKeysByHost(input.cloudHostId).catch((err) => {
        this.rt.logger.warn(
          { event: 'revoke-key-rollback-failed', err },
          'revoke model key on rollback failed',
        );
      }),
    ];
    if (input.workspaceId) {
      tasks.push(WorkingDirectory.deleteOne({ _id: input.workspaceId }));
      tasks.push(deleteWorkingDirectoryRows(input.workspaceId));
    }
    tasks.push(Controller.deleteOne({ _id: input.controllerId }));
    if (input.keyId) {
      tasks.push(evictKeyById(input.keyId));
      tasks.push(ControllerKey.deleteOne({ _id: input.keyId }));
    }
    tasks.push(CloudHost.deleteOne({ _id: input.cloudHostId }));
    await Promise.allSettled(tasks);
  }

  private async resolveWorkloadPlan(
    presets: HarnessPreset[],
    workloadIds: string[],
    tenantId: string,
    selectedContainerKey?: string | null,
  ): Promise<CreateWorkloadPlanEntry[]> {
    const visibleStandard = await this.rt.catalog.listStandard(tenantId);
    const visibleIds = new Set(visibleStandard.map((item) => item.id));
    for (const id of workloadIds) {
      if (visibleIds.has(id)) continue;
      if (!mongoose.isValidObjectId(id)) throw new Error(`invalid workload: ${id}`);
      const visible = await this.rt.catalog.findById(id, tenantId);
      if (!visible) {
        logVisibilityDenied('create_cloud_host', tenantId, 'not_visible', { workloadId: id });
        throw new Error(`invalid workload: ${id}`);
      }
      throw new Error(`workload is not installable: ${visible.name}`);
    }
    const allWorkloads = await this.rt.catalog.listAllUnfiltered();
    const containerKeyMap = resolveWorkloadContainerKeyMap(allWorkloads);
    if (selectedContainerKey) {
      for (const preset of presets) {
        const harnessContainerKey = containerKeyMap.get(preset.id) ?? null;
        if (harnessContainerKey && harnessContainerKey !== selectedContainerKey) {
          throw new Error(`workload is incompatible with selected container: ${preset.displayName}`);
        }
      }
    }
    return resolveCreateWorkloadPlan({
      harnessPresets: presets.map((preset) => ({
        id: preset.id,
        paramSchema: preset.paramSchema,
      })),
      selectedIds: workloadIds,
      standardCatalog: allWorkloads,
      selectedContainerKey,
    });
  }

  async list(userId: string): Promise<Doc[]> {
    const hosts = await CloudHost.find({ ...actorFilter(userId), deletedAt: null })
      .sort({ createdAt: -1 })
      .lean();
    if (hosts.length === 0) return [];
    const controllerIds = hosts.map((host) => String(host.controllerId ?? ''));
    const counts = await this.countActiveSessionsByControllerIds(controllerIds, userId);
    return hosts.map((host) =>
      mapCloudHost(host as Doc, counts.get(String(host.controllerId ?? '')) ?? 0),
    );
  }

  async countActiveSessionsByControllerIds(
    controllerIds: string[],
    userId: string,
  ): Promise<Map<string, number>> {
    const ids = [
      ...new Set(
        controllerIds.filter(
          (id) => typeof id === 'string' && mongoose.isValidObjectId(id),
        ),
      ),
    ];
    if (ids.length === 0) return new Map();

    const context = getWorkspaceContext();
    const scope: Record<string, unknown> = {};
    if (context) {
      if (!mongoose.isValidObjectId(context.tenantId) || !mongoose.isValidObjectId(context.id)) {
        return new Map();
      }
      scope.tenantId = new mongoose.Types.ObjectId(context.tenantId);
      scope.workspaceId = new mongoose.Types.ObjectId(context.id);
    } else {
      if (!mongoose.isValidObjectId(userId)) return new Map();
      const ownerId = new mongoose.Types.ObjectId(userId);
      scope.userId = ownerId;
      scope.tenantId = ownerId;
    }

    const result = new Map<string, number>(ids.map((id) => [id, 0]));
    const rows = (await Session.aggregate([
      {
        $match: {
          controllerId: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) },
          status: { $ne: 'ended' },
          ...scope,
        },
      },
      { $group: { _id: '$controllerId', count: { $sum: 1 } } },
    ])) as Array<{ _id?: unknown; count?: number }>;
    for (const row of rows) {
      const key = String(row._id ?? '');
      if (key) result.set(key, Number(row.count ?? 0));
    }
    return result;
  }

  async stopImpact(id: string, userId: string): Promise<CloudHostStopImpact> {
    const host = await this.rt.findOwnedHost(id, userId);
    const sessions = await Session.find({
      controllerId: String(host.controllerId),
      ...actorFilter(userId),
      status: { $ne: 'ended' },
    })
      .sort({ createdAt: -1 })
      .lean();
    const storageId = host.storageId ? String(host.storageId) : null;
    const storage = storageId ? await this.rt.storageService.getSummary(storageId) : null;
    return {
      activeSessionCount: sessions.length,
      sessionsWillBeLost: sessions.length > 0,
      sessions: sessions.map((session) => ({
        id: String(session._id),
        title: String(session.title ?? ''),
        status: String(session.status ?? ''),
        acpServerType: String(session.acpServerType ?? ''),
      })),
      storage,
    };
  }

  private async reclaimStartedContainer(
    cloudHostId: string,
    containerId: string,
  ): Promise<void> {
    await Promise.allSettled([
      Promise.resolve(this.rt.controllerClient.destroyContainer(containerId)).catch((err) => {
        this.rt.logger.warn({ event: 'destroy-orphan-failed', err }, 'destroy orphan container failed');
      }),
      Promise.resolve(billingClient.revokeApiKeysByHost(cloudHostId)).catch((err) => {
        this.rt.logger.warn(
          { event: 'revoke-key-orphan-failed', err },
          'revoke model key on orphan reclaim failed',
        );
      }),
    ]);
  }

  async stopLocked(
    id: string,
    userId: string,
    force?: boolean,
    archiveStorage?: boolean | null,
  ): Promise<Doc> {
    const host = await this.rt.findOwnedHost(id, userId);
    if (host.status === 'STOPPED' || host.status === 'FAILED') {
      return mapCloudHost(host as unknown as Doc, await this.rt.countActive(host));
    }

    const previousStatus = host.status;
    const stopping = await CloudHost.findOneAndUpdate(
      { _id: id, ...actorFilter(userId), status: { $in: ACTIVE_STATUSES } },
      { $set: { status: 'STOPPING' } },
      { returnDocument: 'after' },
    ).lean();
    if (!stopping) {
      const current = await this.rt.findOwnedHost(id, userId);
      if (current.status === 'STOPPED' || current.status === 'FAILED') {
        return mapCloudHost(current, 0);
      }
      throw new Error('control plane unavailable');
    }

    const activeCount = await this.rt.countActive(stopping as Doc);
    if (activeCount > 0 && force !== true) {
      await CloudHost.updateOne(
        { _id: id, ...actorFilter(userId), status: 'STOPPING' },
        { $set: { status: previousStatus } },
      );
      throw new Error('stopping this cloud host will permanently lose all active sessions');
    }

    await sessionService.endByController(String(host.controllerId), userId);

    const containerId = (stopping as Doc).containerId;
    if (containerId) {
      try {
        const storageId = (stopping as Doc).storageId;
        if (storageId && archiveStorage === false) {
          await this.rt.controllerClient.destroyContainer(String(containerId), {
            storageArchive: false,
          });
        } else {
          await this.rt.controllerClient.destroyContainer(String(containerId));
        }
      } catch {
        throw new Error('control plane unavailable');
      }
    }

    await billingClient.revokeApiKeysByHost(id).catch((err) => {
      this.rt.logger.warn({ event: 'revoke-key-stop-failed', err }, 'revoke model key on stop failed');
    });

    const stopped = await CloudHost.findOneAndUpdate(
      { _id: id, ...actorFilter(userId), status: 'STOPPING' },
      {
        $set: {
          status: 'STOPPED',
          stoppedAt: new Date(),
          containerId: null,
        },
      },
      { returnDocument: 'after' },
    ).lean();
    const latest = stopped ?? (await this.rt.findOwnedHost(id, userId));
    await sessionService.endByController(String(host.controllerId), userId);
    return mapCloudHost(latest, 0);
  }

  async deleteLocked(id: string, userId: string): Promise<boolean> {
    if (!mongoose.isValidObjectId(id)) {
      throw new Error('Cloud host not found');
    }
    const host = await CloudHost.findOne({ _id: id, ...actorFilter(userId) }).lean();
    if (!host) throw new Error('Cloud host not found');
    if (host.deletedAt) return true;
    if (host.status !== 'STOPPED' && host.status !== 'FAILED') {
      throw new Error('stop the cloud host before deleting');
    }

    await billingClient.revokeApiKeysByHost(id).catch((err) => {
      this.rt.logger.warn({ event: 'revoke-key-delete-failed', err }, 'revoke model key on delete failed');
    });

    const keyId = String(host.keyId);
    try {
      await evictKeyById(keyId);
    } catch (err) {
      this.rt.logger.warn({ event: 'evict-controller-key-failed', err }, 'evict controller key failed');
    }
    await ControllerKey.deleteOne({ _id: keyId });
    await controllerService.markCloudHostOffline(String(host.controllerId), userId);
    await CloudHost.updateOne({ _id: id }, { $set: { deletedAt: new Date() } });
    await cloudHostIssuesLinkageService.deleteByController(String(host.controllerId)).catch((err) => {
      this.rt.logger.warn(
        { event: 'cascade-delete-linkages-failed', err },
        'cascade delete issues linkages failed',
      );
    });
    await configuredWorkflowService
      .deleteRepoScopedByController(String(host.controllerId))
      .catch((err) => {
        this.rt.logger.warn(
          { event: 'cascade-delete-repo-workflows-failed', err },
          'cascade delete repo workflows failed',
        );
      });
    return true;
  }

  findRawHost(id: string): Promise<Doc | null> {
    return this.rt.findRawHost(id);
  }

  findRawHostByController(controllerId: string): Promise<Doc | null> {
    return this.rt.findRawHostByController(controllerId);
  }

  findOwnedRawHostByController(controllerId: string, userId: string): Promise<Doc | null> {
    return this.rt.findOwnedRawHostByController(controllerId, userId);
  }

  defaultWorkingDirectory(host: Doc): Promise<string> {
    return this.rt.defaultWorkingDirectory(host);
  }

  defaultWorkspace(host: Doc): Promise<string> {
    return this.rt.defaultWorkingDirectory(host);
  }

  async getAgentGearVersionInfo(
    host: Doc,
    currentVersionOverride?: string | null,
  ): Promise<CloudHostAgentGearVersionInfo> {
    let currentVersion: string | null = null;
    if (currentVersionOverride !== undefined) {
      currentVersion = currentVersionOverride;
    } else {
      const containerId = host.containerId ? String(host.containerId) : '';
      if (containerId && mongoose.isValidObjectId(containerId)) {
        try {
          const container = await CloudContainer.findOne({ _id: containerId })
            .select({ agentGearVersion: 1 })
            .lean();
          currentVersion =
            typeof container?.agentGearVersion === 'string' && container.agentGearVersion
              ? container.agentGearVersion
              : null;
        } catch (err) {
          this.rt.logger.warn(
            { event: 'agent-gear-version-read-failed', containerId, err },
            'read agentGearVersion failed; degrading to null',
          );
        }
      }
    }
    const latestVersion = await getLatestAgentGearVersion().catch(() => null);
    return {
      currentVersion,
      latestVersion,
      upgradeAvailable: Boolean(
        currentVersion && latestVersion && currentVersion !== latestVersion,
      ),
      autoUpdateIntervalMinutes: config.agentGearAutoUpdateIntervalMinutes,
    };
  }

  async upgradeCloudHostAgentGear(
    controllerId: string,
    userId: string,
  ): Promise<{ accepted: boolean }> {
    if (!mongoose.isValidObjectId(controllerId)) {
      throw new Error('Cloud host not found');
    }
    const controller = await Controller.findOne({
      _id: controllerId,
      ...actorFilter(userId),
    }).lean();
    if (!controller) throw new Error('Cloud host not found');
    const host = await CloudHost.findOne({
      controllerId,
      ...actorFilter(userId),
      deletedAt: null,
    }).lean();
    if (!host) throw new Error('Cloud host not found');
    if (host.status !== 'RUNNING') throw new Error('cloud host is not running');
    const containerId = host.containerId ? String(host.containerId) : '';
    if (!containerId) throw new Error('container is not online');
    try {
      const result = await this.rt.controllerClient.upgradeAgentGear(containerId);
      return { accepted: result.accepted === true };
    } catch (err) {
      throw new Error(mapAgentGearUpgradeError(err));
    }
  }
}
