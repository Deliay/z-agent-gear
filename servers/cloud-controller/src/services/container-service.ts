import {
  isTerminalStatus,
  type CloudContainerPurpose,
  type CloudContainerStatus,
  type WorkloadPlanEntry,
} from '../models/cloud-container.js';
import type {
  CloudContainerEntity,
  ContainerRepository,
  UpdateContainerInput,
} from '../repositories/container-repository.js';
import {
  InMemoryHarnessSecretRepository,
  type HarnessSecretRepository,
} from '../repositories/harness-secret-repository.js';
import type { K8sJobManager } from './k8s-job-manager.js';
import type { K8sJobInfo } from './k8s-client.js';
import { KeyedMutex } from './keyed-mutex.js';
import type { TokenService } from './token-service.js';
import { SecretStore, type HarnessSecrets } from './secret-store.js';
import type { ModelProvision } from './model-provision.js';
import { projectModelProvision } from './model-provision.js';
import type { StorageService, StartStorageInput } from './storage-service.js';
import { type ObservationLogger } from '../observability/logger.js';
import { injectTraceparent, withSpan } from '../observability/trace.js';

export class ContainerNotFoundError extends Error {
  constructor(public readonly containerId: string) {
    super(`Container not found: ${containerId}`);
    this.name = 'ContainerNotFoundError';
  }
}

export class UnsupportedPurposeError extends Error {
  constructor(message = '该任务类型暂未开放') {
    super(message);
    this.name = 'UnsupportedPurposeError';
  }
}

export class JobCreationError extends Error {
  constructor(
    public readonly containerId: string,
    reason: string,
    public readonly container: CloudContainerEntity | null,
  ) {
    super(reason);
    this.name = 'JobCreationError';
  }
}

export interface ContainerServiceConfig {
  namespace: string;
  image: string;
  connectTimeoutMs: number;
  shutdownGraceMs: number;
  /** agent-api 内部地址（harness Job env `ZAG_AGENT_API_ENDPOINT`；缺失则仅告警）。 */
  agentApiUrl?: string;
}

/** 允许被生命周期转移覆写的状态（非终态）。 */
const ACTIVE_STATUSES: readonly CloudContainerStatus[] = [
  'creating',
  'connecting',
  'initializing',
  'online',
];

/** 去重且保持选择顺序（契约：启动 `workloadIds` 去重、保序、≤10）。 */
export function dedupeWorkloadIds(ids: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids ?? []) {
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * 归一化执行计划条目：`params` 缺省 `{}`、`implicit` 缺省 false，并去掉空/非法 ID。
 * 数组顺序即执行顺序（由调用方/上游保证已展开、已排序）。
 */
export function normalizeWorkloadPlan(
  plan: readonly WorkloadPlanEntry[] | undefined | null,
): WorkloadPlanEntry[] {
  const result: WorkloadPlanEntry[] = [];
  for (const entry of plan ?? []) {
    if (!entry || typeof entry.workloadId !== 'string' || entry.workloadId.length === 0) continue;
    const params =
      entry.params && typeof entry.params === 'object' && !Array.isArray(entry.params)
        ? { ...(entry.params as Record<string, unknown>) }
        : {};
    result.push({
      workloadId: entry.workloadId,
      params,
      implicit: entry.implicit === true,
      required: entry.required === true,
    });
  }
  return result;
}

function randomSuffix(length: number): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface DestroyResult {
  success: boolean;
  id: string;
  status: string;
  deletedJob: boolean;
}

/** 容器规格快照（契约 A.2.2；缺省 = 现状资源常量）。 */
export interface StartSpecInput {
  id: string;
  name: string;
  cpu: number;
  memoryGi: number;
  ephemeralStorageGi: number;
}

export interface StartHarnessOptions {
  /**
   * 是否由 `workloadPlan` 派生容器 `workloadIds`（契约 A.2.2）。
   *
   * - `true`（默认）：请求显式下发 plan 时由 plan 派生（保序）；
   * - `false`：仅 `workloadIds` 的旧版请求，`workloadIds` 按选择顺序落库，
   *   `plan`（含兜底展开的隐式依赖）仅用于执行，避免与契约文字产生静默偏差。
   */
  deriveWorkloadIdsFromPlan?: boolean;
  /** 计费归属账户（费用中心）：非空时容器参与计费；缺省/空表示不计费。 */
  billingAccountId?: string | null;
  /** 云容器 ID（`purpose=harness` 必填，由 internal-api 校验）。 */
  hostId?: string | null;
  /** 云容器用户命名。 */
  hostName?: string | null;
  /** harness 类型列表（harnessKey，小写 slug）。 */
  harnessTypes?: string[];
  /** Harness 运行规格（引导快照；不持久化；旧调用方缺省不注入）。 */
  harnessSpecs?: Array<{
    key: string;
    displayName: string;
    command: string;
    args: string[];
    probeCommand: string | null;
  }> | null;
  /** 云容器 controllerId（Job env `ZAG_CONTROLLER_ID`）。 */
  controllerId?: string | null;
  /** 标准连接使用的 ControllerKey ID。 */
  controllerKeyId?: string | null;
  /** 运行专用模型 Key ID。 */
  containerApiKeyId?: string | null;
  /** 云容器最低 agent-gear 版本（已按 max(常量, 请求值) 收敛）。 */
  agentGearMinVersion?: string | null;
  /** 关联前台用户 ID。 */
  userId?: string | null;
  /** 租户归属（多租户一期）：personal 期与 `userId` 同值；缺省为 null。 */
  tenantId?: string | null;
  /** 租户工作区归属（多租户二期）：String 口径；缺省/解析不到为 null（迁移 002 回填存量行）。 */
  workspaceId?: string | null;
  /** 容器 TTL 到期时间（harness；仅落库留存，Job 不再设置最长运行时间）。 */
  expiresAt?: Date | null;
  /** 云容器运行期 secret（仅内存，不落库）。 */
  secrets?: HarnessSecrets | null;
  /** 云存储挂载（可选；缺省时 Job manifest 与现状逐字节一致）。 */
  storage?: StartStorageInput | null;
  /** 容器规格快照（可选；缺省时 Job 资源维持现状常量）。 */
  spec?: StartSpecInput | null;
  /** 可选覆盖容器 OCI 镜像地址（缺省回落 cfg.image）。 */
  image?: string | null;
  /** 可选基础镜像标识（如 ubuntu-container / nixos-container；留档）。 */
  containerKey?: string | null;
}

/** 兼容既有调用方命名。 */
export type StartOptions = StartHarnessOptions;

/** 计费生命周期事件钩子（由 BillingEventPublisher 注入；不阻塞生命周期）。 */
export interface ContainerServiceHooks {
  onReady?: (container: CloudContainerEntity) => void | Promise<void>;
  onDestroyed?: (container: CloudContainerEntity) => void | Promise<void>;
}

/**
 * 容器生命周期状态机编排：
 * creating → connecting → online → destroying → exited（失败终态 failed）。
 *
 * 状态写回一律带状态前置条件（CAS），并对同一容器串行化 start/destroy/回收操作，
 * 避免多链路交错产生状态错乱或孤儿 Job。
 */
export class ContainerService {
  private readonly shutdownHandlers = new Set<
    (containerId: string, reason?: string) => Promise<void> | void
  >();
  private readonly mutex = new KeyedMutex();

  constructor(
    private readonly repo: ContainerRepository,
    private readonly tokenService: TokenService,
    private readonly jobManager: K8sJobManager,
    private readonly cfg: ContainerServiceConfig,
    private readonly logger: ObservationLogger,
    private readonly hooks: ContainerServiceHooks = {},
    private readonly secretStore: SecretStore = new SecretStore(),
    private readonly storageService?: StorageService,
    private readonly harnessSecretRepository: HarnessSecretRepository = new InMemoryHarnessSecretRepository(),
  ) {}

  /** 在途计费钩子（O-1：停机前必须排空，避免 outbox 写入被 SIGTERM 截断）。 */
  private readonly billingHookTasks = new Set<Promise<void>>();

  /**
   * 触发计费生命周期钩子：失败只告警，绝不阻断生命周期（裁决 2）。
   *
   * O-1：不再「fire-and-forget 后丢失」——
   * - 同步调用钩子（不退化为微任务，缩小 CAS 写成功→outbox 写入之间的窗口）；
   * - 失败重试：共 **3 次尝试**（首次 + 100ms、250ms 两次退避重试），仍失败记 **error** 日志；
   * - 在途任务登记到 `billingHookTasks`，`drainBillingHooks()` 供 SIGTERM 前排空；
   * - 长期丢失由 admin-api 反向对账线（扫描 billingStartedAt≠null 且未生效的容器）补投。
   */
  private emitHook(
    name: 'onReady' | 'onDestroyed',
    container: CloudContainerEntity,
  ): void {
    const hook = this.hooks[name];
    if (!hook) return;
    const task = (async () => {
      const delays = [0, 100, 250];
      let lastError: unknown;
      for (const delay of delays) {
        if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
        try {
          await hook(container);
          return;
        } catch (err) {
          lastError = err;
        }
      }
      this.logger.error(
        { component: 'billing', hook: name, containerId: container.id, err: lastError },
        'billing hook failed',
      );
    })();
    this.billingHookTasks.add(task);
    void task.finally(() => this.billingHookTasks.delete(task));
  }

  /** O-1：排空在途计费钩子（SIGTERM / 单测）。超时后放弃并告警，交给反向对账兜底。 */
  async drainBillingHooks(timeoutMs = 5000): Promise<void> {
    if (this.billingHookTasks.size === 0) return;
    const pending = [...this.billingHookTasks];
    const timeout = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.logger.warn(
          { component: 'billing', pending: this.billingHookTasks.size },
          'drain hooks timeout',
        );
        resolve();
      }, timeoutMs);
      timer.unref?.();
    });
    await Promise.race([Promise.allSettled(pending).then(() => undefined), timeout]);
  }

  /**
   * cloud-controller 启动时把已落库的 harness secret 恢复到进程内 `SecretStore`（Issue #446）。
   *
   * - 仅恢复 `purpose=harness` 且仍处于活跃状态的容器；
   * - 容器已终态/已不存在（崩溃窗口残留）→ 删除记录，保证 secret 与容器生命周期一致；
   * - 幂等可重复调用；返回本次加载/清理条数（供启动日志，值本身不打印）。
   */
  async restoreHarnessSecrets(): Promise<{ loaded: number; purged: number }> {
    const records = await this.harnessSecretRepository.findAll();
    if (records.length === 0) return { loaded: 0, purged: 0 };
    const containers = await this.repo.findAll();
    const byId = new Map(containers.map((container) => [container.id, container]));
    let loaded = 0;
    let purged = 0;
    for (const record of records) {
      const container = byId.get(record.containerId);
      if (
        container &&
        container.purpose === 'harness' &&
        !isTerminalStatus(container.status)
      ) {
        this.secretStore.put(record.containerId, record.secrets);
        loaded += 1;
      } else {
        await this.deleteHarnessSecret(record.containerId);
        purged += 1;
      }
    }
    return { loaded, purged };
  }

  /** 注册销毁通知（由 Socket.IO 网关接入，用于向在线容器 emit shutdown）。 */
  onShutdown(
    handler: (containerId: string, reason?: string) => Promise<void> | void,
  ): () => void {
    this.shutdownHandlers.add(handler);
    return () => this.shutdownHandlers.delete(handler);
  }

  /**
   * 依次执行销毁通知处理器（串行 await）：网关在 handler 内先下发并等待 post 脚本批次，
   * 再 emit shutdown（契约 §2.8）。单个 handler 失败只告警，不阻断后续删除 Job 流程。
   */
  private async notifyShutdown(containerId: string, reason?: string): Promise<void> {
    for (const handler of this.shutdownHandlers) {
      try {
        await handler(containerId, reason);
      } catch (err) {
        this.logger.warn({ containerId, err }, 'shutdown handler failed');
      }
    }
  }

  /** 带状态前置条件的写入：条件不满足（已被并发转移/进入终态）时回读最新记录。 */
  private async updateGuarded(
    containerId: string,
    patch: UpdateContainerInput,
  ): Promise<CloudContainerEntity | null> {
    const updated = await this.repo.update(containerId, patch, {
      fromStatuses: [...ACTIVE_STATUSES],
    });
    if (updated) return updated;
    return this.repo.findById(containerId);
  }

  /**
   * 若 Job 仍存在则删除；区分「Job 不存在（absent）」与「删除失败（failed）」：
   * 卡死的 `destroying` 记录即便 Job 已不存在也需迁移 `exited`，故必须能区分二者。
   */
  private async deleteJobIfExistsDetailed(
    name: string,
  ): Promise<'deleted' | 'absent' | 'failed'> {
    let exists: boolean;
    try {
      exists = (await this.jobManager.getJob(name)) !== null;
    } catch (err) {
      this.logger.error({ jobName: name, err }, 'Failed to check job');
      return 'failed';
    }
    if (!exists) return 'absent';
    try {
      await this.jobManager.deleteJob(name);
      return 'deleted';
    } catch (err) {
      this.logger.error({ jobName: name, err }, 'Failed to delete residual job');
      return 'failed';
    }
  }

  /**
   * 启动容器：① 落库 creating → ② 签发 token → ③ 创建 Job → ④ 成功 connecting / 失败 failed。
   * 全程持有该容器的串行锁，且在 creating→connecting 时做状态前置校验：若记录已被并发
   * 销毁/置终态，则回收刚创建的 Job，避免孤儿资源。
   *
   * 执行计划（契约 A.2.2 / 裁决 5）：携带非空 `workloadPlan` 时优先落库该计划；当
   * `deriveWorkloadIdsFromPlan` 为 true（请求显式下发 plan）时由 plan 派生 `workloadIds`
   * （保序），否则（仅 `workloadIds` 的旧版请求）按选择顺序落库 `workloadIds`、plan 仅用于执行。
   */
  async start(
    purpose: CloudContainerPurpose,
    refId: string | null = null,
    workloadIds: readonly string[] = [],
    workloadPlan: readonly WorkloadPlanEntry[] | null = null,
    options: StartHarnessOptions = {},
  ): Promise<CloudContainerEntity> {
    if (purpose !== 'idle' && purpose !== 'harness') {
      throw new UnsupportedPurposeError();
    }

    const plan = normalizeWorkloadPlan(workloadPlan);
    const deriveFromPlan = options.deriveWorkloadIdsFromPlan ?? true;
    const effectiveWorkloadIds =
      deriveFromPlan && plan.length > 0
        ? dedupeWorkloadIds(plan.map((entry) => entry.workloadId))
        : dedupeWorkloadIds(workloadIds);

    const name = `zag-worker-${randomSuffix(6)}`;
    const effectiveImage = options.image?.trim() || this.cfg.image;
    const created = await this.repo.create({
      name,
      namespace: this.cfg.namespace,
      purpose,
      image: effectiveImage,
      containerKey: options.containerKey ?? null,
      refId: refId ?? null,
      userId: options.userId ?? null,
      tenantId: options.tenantId ?? null,
      workspaceId: options.workspaceId ?? null,
      hostId: options.hostId ?? null,
      hostName: options.hostName ?? null,
      harnessTypes: options.harnessTypes ?? [],
      controllerKeyId: options.controllerKeyId ?? null,
      containerApiKeyId: options.containerApiKeyId ?? null,
      agentGearMinVersion: options.agentGearMinVersion ?? null,
      expiresAt: options.expiresAt ?? null,
      status: 'creating',
      workloadIds: effectiveWorkloadIds,
      workloadPlan: plan,
      billingAccountId: options.billingAccountId ?? null,
      specId: options.spec?.id ?? null,
      specName: options.spec?.name ?? null,
      specCpu: options.spec?.cpu ?? null,
      specMemoryGi: options.spec?.memoryGi ?? null,
      specEphemeralStorageGi: options.spec?.ephemeralStorageGi ?? null,
      storageId: options.storage?.id ?? null,
      storagePvcName: options.storage?.pvcName ?? null,
      storageSizeGi: options.storage?.sizeGi ?? null,
      storageWorkspaceId: options.storage?.workspaceId ?? null,
      storageStorageClass: options.storage?.storageClass ?? null,
      storageRestorePath: options.storage?.restore?.archivePath ?? null,
    });

    // 云容器 secret：内存 `SecretStore` 供本进程读取，同时落库（`cloudcontainersecrets`）
    // 供 cloud-controller 重启后恢复（Issue #446）；终态统一删除。本模块不打印任何值。
    if (purpose === 'harness' && options.secrets) {
      this.secretStore.put(created.id, options.secrets);
      await this.persistHarnessSecret(created.id, options.secrets);
    }

    try {
      return await this.mutex.runExclusive(created.id, async () => {
        const token = await this.tokenService.issue(created.id);

        // 云存储：ensure PVC（恢复时先删同名残留 PVC 再按原容量/StorageClass 重建）。
        const storage = options.storage ?? null;
        if (storage) {
          if (!this.storageService) {
            const failed = await this.markFailed(created.id, '存储服务未配置');
            throw new JobCreationError(
              created.id,
              'storage service not configured',
              failed ?? (await this.repo.findById(created.id)),
            );
          }
          try {
            await this.storageService.prepareForStart(storage, options.tenantId ?? null);
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            const failed = await this.markFailed(
              created.id,
              `存储 PVC 准备失败: ${reason}`,
            );
            throw new JobCreationError(
              created.id,
              reason,
              failed ?? (await this.repo.findById(created.id)),
            );
          }
        }

        try {
          await withSpan(
            'container.start',
            {
              'zag.container.purpose': purpose,
              ...(options.hostId ? { 'zag.cloud.host.id': options.hostId } : {}),
              ...(options.userId ? { 'zag.user.id': options.userId } : {}),
              ...(options.tenantId ? { 'zag.tenant.id': options.tenantId } : {}),
              ...(options.workspaceId ? { 'zag.workspace.id': options.workspaceId } : {}),
            },
            async (span) => {
              // span 内取创建链路 traceparent，随 Job env 注入容器（无活跃 span 时不注入）
              const carrier: { traceparent?: string } = injectTraceparent({});
              await this.jobManager.createJob({
                jobName: name,
                containerId: created.id,
                token,
                image: effectiveImage,
                // 最长运行时间无限制（不设置 activeDeadlineSeconds）；expiresAt 仅落库留存。
                ...(purpose === 'harness'
                  ? { env: this.buildHarnessJobEnv(options, created.id, carrier.traceparent) }
                  : {}),
                ...(purpose === 'harness' && options.spec
                  ? {
                      resources:
                        options.spec.cpu === 0 &&
                        options.spec.memoryGi === 0 &&
                        options.spec.ephemeralStorageGi === 0
                          ? null
                          : {
                              cpu: options.spec.cpu,
                              memoryGi: options.spec.memoryGi,
                              ephemeralStorageGi: options.spec.ephemeralStorageGi,
                            },
                    }
                  : {}),
                ...(storage
                  ? {
                      storage: {
                        pvcName: storage.pvcName,
                        archivePvcName: storage.restore
                          ? this.storageService?.archivePvcName(storage.workspaceId) ?? null
                          : null,
                        restorePath: storage.restore?.archivePath ?? null,
                      },
                    }
                  : {}),
              });
              span.setAttribute('zag.container.id', created.id);
            },
          );
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          // R7：统一走 markFailed（含终态钩子一致性），不再裸写 failed。
          const failed = await this.markFailed(created.id, `Job 创建失败: ${reason}`);
          throw new JobCreationError(
            created.id,
            reason,
            failed ?? (await this.repo.findById(created.id)),
          );
        }

        const connecting = await this.repo.update(
          created.id,
          { status: 'connecting' },
          { fromStatuses: ['creating'] },
        );
        if (connecting) return connecting;

        // CAS 未命中：除「记录被并发销毁/置终态」外，还可能是 worker 先注册
        // （`markOnline` 允许 creating→online）。因此回读记录，仅当已进入终态
        // （destroying/exited/failed）才回收 Job；online/connecting 的健康容器
        // 不得被误删活 Job（问题 58）。
        const current = await this.repo.findById(created.id);
        if (current && isTerminalStatus(current.status)) {
          await this.deleteResidualJob(name);
        }
        return current ?? created;
      });
    } catch (err) {
      // 启动链路异常（如 token 签发失败）：仅当容器已进入终态或记录不存在时清理内存 secret，
      // 避免与仍在运行的 worker 初始化批次竞态；非终态由后续销毁/巡检路径清理。
      const current = await this.repo.findById(created.id);
      if (!current || isTerminalStatus(current.status)) {
        this.secretStore.delete(created.id);
        await this.deleteHarnessSecret(created.id);
      }
      throw err;
    }
  }

  /**
   * harness Job env（契约 A.2.2 + observability.md §8）：`ZAG_SERVER_ENDPOINT`/`ZAG_CONTROLLER_KEY`
   * 由 job manager 固定注入；此处仅返回追加项。模型 Key/BaseURL/模型列表**不进入 Job env**（只走
   * `workload:run.env`），避免容器环境变量长期暴露模型凭据。
   *
   * 注入顺序：先 9 项业务 env，再追加观测 env（F12/T-OBS15）：
   * - 已配置采集端（`OTEL_EXPORTER_OTLP_ENDPOINT` 非空且 `OTEL_SDK_DISABLED !== 'true'`）：
   *   `OTEL_*` 透传 + `OTEL_RESOURCE_ATTRIBUTES`（容器/宿主/用户/租户/工作区五维），
   *   且仅当 `traceparent` 非空（`container.start` span 存在）时注入 `ZAG_INIT_TRACEPARENT`；
   * - 否则仅注入 `OTEL_SDK_DISABLED=true`（容器内 SDK 完全不启动）。
   *
   * `OTEL_EXPORTER_OTLP_HEADERS` 仅经 env 传递，**禁止出现在任何日志输出**。
   */
  private buildHarnessJobEnv(
    options: StartHarnessOptions,
    containerId: string,
    traceparent: string | undefined,
  ): Record<string, string> {
    const env: Record<string, string> = {};
    const secrets = options.secrets;
    if (secrets?.hostEndpoint) env.ZAG_HOST_ENDPOINT = secrets.hostEndpoint;
    if (secrets?.hostKey) env.ZAG_HOST_KEY = secrets.hostKey;
    if (options.hostName) env.ZAG_HOST_NAME = options.hostName;
    if (options.harnessTypes && options.harnessTypes.length > 0) {
      env.ZAG_HARNESS_TYPES = options.harnessTypes.join(',');
    }
    if (options.harnessSpecs && options.harnessSpecs.length > 0) {
      // 引导快照：权威来源仍为 register/补装/刷新触发的 harness:specs 事件
      env.ZAG_HARNESS_SPECS = JSON.stringify(options.harnessSpecs);
    }
    if (secrets?.defaultWorkspace) env.ZAG_DEFAULT_WORKSPACE = secrets.defaultWorkspace;
    env.ZAG_USER_TYPE = 'front_user';
    if (options.userId) env.ZAG_USER_ID = options.userId;
    // 云存储挂载：entrypoint 据此执行严格自举（fail-fast；提案实现点 4）。
    if (options.storage) env.ZAG_STORAGE_HOME = '1';
    if (options.controllerId) env.ZAG_CONTROLLER_ID = options.controllerId;
    if (this.cfg.agentApiUrl) {
      env.ZAG_AGENT_API_ENDPOINT = this.cfg.agentApiUrl.replace(/\/+$/, '');
    } else {
      this.logger.warn(
        { component: 'harness' },
        'AGENT_API_URL 未配置：Github 凭据申请不可用（Git 项目设置会失败）',
      );
    }

    const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    if (endpoint && endpoint.trim().length > 0 && process.env.OTEL_SDK_DISABLED !== 'true') {
      env.OTEL_EXPORTER_OTLP_ENDPOINT = endpoint;
      env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/protobuf';
      const headers = process.env.OTEL_EXPORTER_OTLP_HEADERS;
      if (headers) env.OTEL_EXPORTER_OTLP_HEADERS = headers;
      env.OTEL_SERVICE_NAME = 'agent-gear';
      const sampler = (process.env.OTEL_TRACES_SAMPLER ?? '').trim();
      env.OTEL_TRACES_SAMPLER = sampler === '' ? 'parentbased_traceidratio' : sampler;
      const samplerArg = (process.env.OTEL_TRACES_SAMPLER_ARG ?? '').trim();
      env.OTEL_TRACES_SAMPLER_ARG = samplerArg === '' ? '1.0' : samplerArg;
      env.OTEL_RESOURCE_ATTRIBUTES = [
        `zag.container.id=${containerId}`,
        `zag.cloud.host.id=${options.hostId ?? ''}`,
        `zag.user.id=${options.userId ?? ''}`,
        `zag.tenant.id=${options.tenantId ?? ''}`,
        `zag.workspace.id=${options.workspaceId ?? ''}`,
      ].join(',');
      // 仅在 `container.start` span 存在时注入（SDK 关闭/无 span 不注入，避免容器内建出无效 link）
      if (traceparent) env.ZAG_INIT_TRACEPARENT = traceparent;
    } else {
      env.OTEL_SDK_DISABLED = 'true';
    }
    return env;
  }

  private async deleteResidualJob(name: string): Promise<void> {
    try {
      await this.jobManager.deleteJob(name);
    } catch (err) {
      this.logger.error({ jobName: name, err }, 'Failed to reclaim orphaned job');
    }
  }

  async markConnecting(containerId: string): Promise<CloudContainerEntity | null> {
    return this.updateGuarded(containerId, {
      status: 'connecting',
      currentWorkloadName: null,
    });
  }

  /**
   * 容器回连并开始执行初始化脚本：置 `initializing` 并写入当前执行的工作负载名称。
   * 注册即视为已连接，写入 `connectedAt`（销毁流程据此决定是否需要发送 shutdown）。
   */
  async markInitializing(
    containerId: string,
    currentWorkloadName: string,
  ): Promise<CloudContainerEntity | null> {
    return this.updateGuarded(containerId, {
      status: 'initializing',
      currentWorkloadName,
      connectedAt: new Date(),
      exitReason: null,
    });
  }

  async markOnline(containerId: string): Promise<CloudContainerEntity | null> {
    // 首次进入 online：原子写入 billingStartedAt，并投递 container.ready。
    // 重复 markOnline / 已计费容器重连（initializing→online）不重置计费起点、不重复投递（裁决 3）。
    const current = await this.repo.findById(containerId);
    if (!current) return null;

    const now = new Date();
    const basePatch = {
      status: 'online' as const,
      connectedAt: now,
      exitReason: null,
      currentWorkloadName: null,
      // 起始初始化已收口（工作流只初始化一次）：首次 online 落标记，后续断线重连不得重跑 init。
      ...(current.initCompletedAt ? {} : { initCompletedAt: now }),
    };
    if (current.billingStartedAt) {
      return this.updateGuarded(containerId, basePatch);
    }

    // 首次 online：原子条件写入（filter billingStartedAt=null），并发 markOnline 只有一次生效
    const firstOnline = await this.repo.update(
      containerId,
      { ...basePatch, billingStartedAt: now },
      {
        fromStatuses: [...ACTIVE_STATUSES],
        requireNullFields: ['billingStartedAt'],
      },
    );
    if (firstOnline) {
      // 计费就绪与云容器就绪共用同一「首次 online」时机；harness 无计费账户也必须回调。
      const shouldEmit =
        (firstOnline.billingAccountId !== null && firstOnline.billingStartedAt !== null) ||
        firstOnline.purpose === 'harness';
      if (shouldEmit) this.emitHook('onReady', firstOnline);
      return firstOnline;
    }

    // CAS 未命中（并发转移）：回读，避免用陈旧值覆写。
    return this.repo.findById(containerId);
  }

  async markExited(
    containerId: string,
    exitReason: string,
    at: Date = new Date(),
  ): Promise<CloudContainerEntity | null> {
    // 阻断项 4a：仅当 CAS **真的发生转移**时才投递 destroyed。CAS 未命中（记录已被并发
    // 转移/处于 destroying）时不得回读后投递——否则会用提前的 exitedAt 顶替精确事件（少计费）。
    const updated = await this.repo.update(
      containerId,
      {
        status: 'exited',
        exitedAt: at,
        exitReason,
        tokenHash: null,
        currentWorkloadName: null,
      },
      { fromStatuses: [...ACTIVE_STATUSES] },
    );
    if (updated) {
      // 先触发归档 CAS（pending），再投递终态回调，使 terminal 报文携带 archiveStatus=pending
      // （契约 A.2.10）；归档 Job 本身在容器锁外异步执行。
      await this.prepareStorageArchive(updated);
      // 非 destroy 路径的终态（Job 自退/异常退出）同样投递 destroyed，避免尾结与冻结释放被拖延
      await this.finalizeTerminal(updated);
    }
    // CAS 未命中仅回读用于返回值，绝不据此投递事件。
    return updated ?? this.repo.findById(containerId);
  }

  async markFailed(
    containerId: string,
    exitReason: string,
    at: Date = new Date(),
  ): Promise<CloudContainerEntity | null> {
    // 阻断项 4a：同 markExited，仅 CAS 命中才投递。
    const updated = await this.repo.update(
      containerId,
      {
        status: 'failed',
        exitedAt: at,
        exitReason,
        tokenHash: null,
        currentWorkloadName: null,
      },
      { fromStatuses: [...ACTIVE_STATUSES] },
    );
    if (updated) {
      await this.prepareStorageArchive(updated);
      await this.finalizeTerminal(updated);
    }
    return updated ?? this.repo.findById(containerId);
  }

  async getById(containerId: string): Promise<CloudContainerEntity | null> {
    return this.repo.findById(containerId);
  }

  /**
   * 读取容器记录（**不触发** K8s 巡检/状态回写）：运行期模型下发端点用它做 404/409 判定，
   * 避免像 `list()` 那样因 Job 消失而改写状态。
   */
  async get(containerId: string): Promise<CloudContainerEntity | null> {
    return this.repo.findById(containerId);
  }

  /**
   * 运行期模型清单下发前的持久化（契约 A.2.15 / 计划 D11）：
   * 读取内存 secret → 合并 `modelProviders`（原样 JSON）+ 旧字段投影
   * （`modelIds` 展开去重、`modelContextLengths` 同 id 首个正整数）→ 写内存 + 落库。
   *
   * - secret 不存在（容器未创建 secret / 已被终态清理）→ 返回 `null`（调用方 409）；
   * - 落库失败仅 `error` 日志（内存副本对本进程仍有效，重启恢复降级）。
   *
   * 本方法不打印任何 secret 值。
   */
  async updateModelProvision(
    containerId: string,
    provision: ModelProvision,
  ): Promise<HarnessSecrets | null> {
    const current = this.secretStore.get(containerId);
    if (!current) return null;

    const projected = projectModelProvision(provision);
    const next: HarnessSecrets = {
      ...current,
      modelProviders: JSON.stringify(provision),
      modelIds: JSON.stringify(projected.modelIds),
      modelContextLengths: JSON.stringify(projected.modelContextLengths),
    };
    this.secretStore.put(containerId, next);
    await this.persistHarnessSecret(containerId, next);
    return next;
  }

  /**
   * 记录 worker `register` 上报的 agent-gear 版本（契约 A.3 `agentGearVersion`）：
   * 仅在版本门禁通过后的注册副作用阶段调用；写失败由调用方降级为 WARN（不阻断注册）。
   * 内存 `workerVersions`（gateway）继续服务 runtime harness 门禁，本方法是读侧展示的落库来源。
   */
  async recordAgentGearVersion(containerId: string, version: string): Promise<void> {
    await this.repo.update(containerId, { agentGearVersion: version });
  }

  /**
   * 必须工作负载失败时的强制注销（工作负载三期，spi `WorkloadContainerStatePort.forceDestroy`）：
   * 复用既有 `destroy` 链路（CAS `destroying` → 清理批次 + `shutdown` → 删除 Job → `exited`），
   * `reason` 写入 `exitReason`（缺省「强制销毁」）。不新增独立删除路径。
   */
  async forceDestroy(containerId: string, reason: string): Promise<DestroyResult> {
    return this.destroy(containerId, { reason });
  }

  /**
   * 强制销毁：在线先 emit shutdown 宽限 → deleteJob → destroying → exited（清空 tokenHash）。
   * 对终态记录仍会核实 Job 是否存在并清理残留（幂等体现在响应上，`deletedJob` 反映真实动作）。
   * 全程持有该容器的串行锁，避免与 `start()` 交错产生孤儿 Job。
   */
  async destroy(
    containerId: string,
    options?: { reason?: string; storageArchive?: boolean },
  ): Promise<DestroyResult> {
    const container = await this.repo.findById(containerId);
    if (!container) {
      throw new ContainerNotFoundError(containerId);
    }
    const result = await this.mutex.runExclusive(containerId, () =>
      this.destroyLocked(containerId, options),
    );
    // 归档触发在容器互斥锁**外**（KeyedMutex 非可重入；裁决 12）。
    // 卡死的 destroying（Job 删除失败）不在此触发，由终态巡检 reclaim 成功后补触发。
    const current = await this.repo.findById(containerId);
    // 非 404 删除失败时不触发归档（Job 可能仍在读写源卷；由终态巡检 reclaim 成功后补触发）。
    if (
      current &&
      current.status !== 'destroying' &&
      (result.deletedJob || isTerminalStatus(container.status))
    ) {
      this.triggerStorageArchive(current);
    }
    return result;
  }

  /**
   * 云存储归档触发（裁决 12）：仅已挂载存储且**曾经就绪**（`connectedAt` 非空）的容器。
   *
   * `connectedAt` 为空表示容器从未完成注册（创建/恢复失败），此时源卷可能为空或仅部分恢复，
   * 归档会覆盖已有可用归档；由 agent-api 回滚到挂载前状态（IDLE/ARCHIVED）。
   */
  private triggerStorageArchive(container: CloudContainerEntity): void {
    void this.prepareStorageArchive(container).catch((err) => {
      this.logger.error(
        { component: 'cloud-storage', containerId: container.id, err },
        'failed to trigger storage archive',
      );
    });
  }

  private async prepareStorageArchive(container: CloudContainerEntity): Promise<void> {
    if (!this.storageService || !container.storageId || container.connectedAt === null) return;
    // 显式不归档（destroy body storageArchive:false）：跳过标记在 destroying CAS 同一次写入，
    // 终态回调/巡检收口一律尊重（D2）；显式 startArchive（手动重试）不走此入口，不受限。
    if (container.storageArchiveSkipped === true) return;
    try {
      await this.storageService.maybeStartArchive(container.id);
    } catch (err) {
      this.logger.error(
        { component: 'cloud-storage', containerId: container.id, err },
        'failed to trigger storage archive',
      );
    }
  }

  private async destroyLocked(
    containerId: string,
    options?: { reason?: string; storageArchive?: boolean },
  ): Promise<DestroyResult> {
    const container = await this.repo.findById(containerId);
    if (!container) {
      throw new ContainerNotFoundError(containerId);
    }

    // 终态记录：不跳过清理，核实并删除残留 Job（幂等语义 = Job 不存在时不再重复删除）。
    if (isTerminalStatus(container.status)) {
      // 云容器 secret 随终态清理（内存 + 落库，幂等）。
      this.secretStore.delete(containerId);
      await this.deleteHarnessSecret(containerId);
      const deletion = await this.deleteJobIfExistsDetailed(container.name);
      // 卡死的 destroying（销毁被 SIGTERM 打断）：Job 删除失败则保留待巡检重试；
      // 否则迁移 exited，兑现契约 `destroying → exited`（问题 50）。
      if (container.status === 'destroying') {
        if (deletion === 'failed') {
          return { success: true, id: containerId, status: 'destroying', deletedJob: false };
        }
        const exited = await this.repo.update(
          containerId,
          {
            status: 'exited',
            exitedAt: new Date(),
            // D2：保留调用方传入的强拆原因（如「余额不足…」），仅在为空时回退默认文案。
            exitReason:
              container.exitReason && container.exitReason.length > 0
                ? container.exitReason
                : deletion === 'deleted'
                  ? '强制销毁'
                  : '强制销毁（Job 已不存在）',
            tokenHash: null,
            currentWorkloadName: null,
          },
          { fromStatuses: ['destroying'] },
        );
        const current = exited ?? (await this.repo.findById(containerId));
        if (exited && current) {
          await this.prepareStorageArchive(current);
          await this.finalizeTerminal(current);
        }
        return {
          success: true,
          id: containerId,
          status: current?.status ?? 'exited',
          deletedJob: deletion === 'deleted',
        };
      }
      const deletedJob = deletion === 'deleted';
      if (deletedJob) {
        await this.repo.update(containerId, { tokenHash: null });
      }
      return { success: true, id: containerId, status: container.status, deletedJob };
    }

    // D2：跳过标记必须与 `destroying` CAS 同一次写入（无「已 destroying 但未打标记」窗口）。
    // 仅「显式 false + 挂载存储」时写入；true/缺省/未挂载不写（保持旧报文行为）。
    const destroyingPatch: {
      status: 'destroying';
      currentWorkloadName: null;
      storageArchiveSkipped?: true;
    } = { status: 'destroying', currentWorkloadName: null };
    if (options?.storageArchive === false && container.storageId) {
      destroyingPatch.storageArchiveSkipped = true;
    }
    const destroying = await this.repo.update(containerId, destroyingPatch, {
      fromStatuses: [...ACTIVE_STATUSES],
    });
    if (!destroying) {
      // 并发操作已将其置为终态，按终态路径幂等清理。
      return this.destroyLocked(containerId, options);
    }

    // 用 CAS 之后的状态决定是否优雅停机：`markOnline` 可能在 destroy 的初始快照之后、
    // CAS 之前把记录置为 online（connectedAt 被写入且随 CAS 结果保留），此时不得跳过
    // shutdown，否则会丢掉一次优雅停机机会（建议 G）。
    if (destroying.connectedAt !== null) {
      // R2-20：把真实销毁原因透传给 worker（必须失败 = markMustFailure 写入的 exitReason），
      // 避免 gateway 硬编码「强制销毁」导致 worker 以 exit(0) 掩盖失败。
      await this.notifyShutdown(
        containerId,
        options?.reason ?? container.exitReason ?? '强制销毁',
      );
      if (this.cfg.shutdownGraceMs > 0) {
        await delay(this.cfg.shutdownGraceMs);
      }
    }

    let deletedJob = false;
    try {
      await this.jobManager.deleteJob(container.name);
      deletedJob = true;
    } catch (err) {
      this.logger.error({ jobName: container.name, err }, 'Failed to delete job');
    }

    // Job 删除失败时显式告警，便于运维发现残留 Job（不静默）
    // R7：未显式传 reason 时保留既有 exitReason（如必须失败原因），不无条件覆写。
    const baseReason = options?.reason ?? container.exitReason ?? '强制销毁';
    const exitReason = deletedJob ? baseReason : `${baseReason}（Job 删除失败，需人工清理）`;
    // 终态写回同样带 CAS（问题 50）：仅从 destroying 迁移，避免扩副本/并发下用陈旧状态覆写。
    const exited = await this.repo.update(
      containerId,
      {
        status: 'exited',
        exitedAt: new Date(),
        exitReason,
        tokenHash: null,
        currentWorkloadName: null,
      },
      { fromStatuses: ['destroying'] },
    );
    if (!exited) {
      // CAS 未命中（已被并发转移）：回读当前状态返回，绝不用陈旧值覆写。
      const current = await this.repo.findById(containerId);
      return {
        success: true,
        id: containerId,
        status: current?.status ?? 'exited',
        deletedJob,
      };
    }

    // Job 删除失败时不归档（容器可能仍在读写源卷；由终态巡检 reclaim 成功后补触发）。
    if (deletedJob) await this.prepareStorageArchive(exited);
    await this.finalizeTerminal(exited);

    return { success: true, id: containerId, status: 'exited', deletedJob };
  }

  /** 落库 harness secret（失败仅告警：内存副本仍可支撑本进程初始化，终态/启动对账兜底）。 */
  private async persistHarnessSecret(
    containerId: string,
    secrets: HarnessSecrets,
  ): Promise<void> {
    try {
      await this.harnessSecretRepository.upsert(containerId, secrets);
    } catch (err) {
      this.logger.error(
        { component: 'harness', containerId, err },
        'failed to persist harness secret (restart recovery degraded)',
      );
    }
  }

  /** 删除落库的 harness secret（失败仅告警；启动加载对账会清理残留）。 */
  private async deleteHarnessSecret(containerId: string): Promise<void> {
    try {
      await this.harnessSecretRepository.delete(containerId);
    } catch (err) {
      this.logger.warn(
        { component: 'harness', containerId, err },
        'failed to delete persisted harness secret',
      );
    }
  }

  /**
   * 终态统一收口：先清理内存与持久化 secret，再按需投递销毁钩子。
   *
   * 销毁事件投递条件（裁决 4）：`billingAccountId` 与 `billingStartedAt` 均非空（计费），
   * 或 `purpose=harness`（云容器 terminal 回调不依赖计费，裁决 A19/A24）。
   */
  private async finalizeTerminal(container: CloudContainerEntity): Promise<void> {
    this.secretStore.delete(container.id);
    await this.deleteHarnessSecret(container.id);
    const billed = container.billingAccountId !== null && container.billingStartedAt !== null;
    if (!billed && container.purpose !== 'harness') return;
    this.emitHook('onDestroyed', container);
  }

  /**
   * 终态回收兜底：对 `failed` / `exited` / `destroying` 记录，若仍存在关联 Job 则删除
   * （问题 50：`exited` 记录若 Job 删除曾失败也需重试回收，不再只扫 `failed`/`destroying`）。
   * 卡死的 `destroying` 记录（销毁流程被 SIGTERM 打断）在 Job 回收后按契约迁移 `exited`
   * （`destroying → exited`），避免永久停在 destroying。
   * 供周期性巡检与 reconcile 调用。
   */
  async reclaimResidualJob(containerId: string): Promise<boolean> {
    return this.mutex.runExclusive(containerId, async () => {
      const record = await this.repo.findById(containerId);
      if (!record) return false;
      if (
        record.status !== 'failed' &&
        record.status !== 'destroying' &&
        record.status !== 'exited'
      ) {
        return false;
      }

      const deletion = await this.deleteJobIfExistsDetailed(record.name);
      if (deletion === 'failed') {
        // Job 确实存在但删除失败：保留当前状态，等待下一次巡检重试（不谎报已回收）。
        return false;
      }

      if (record.status === 'destroying') {
        // 契约要求 destroying → exited：无论 Job 本次被删除还是已不存在，都迁移终态。
        const exited = await this.repo.update(
          containerId,
          {
            status: 'exited',
            exitedAt: new Date(),
            // D2：保留既有强拆原因，仅在为空时回退默认文案。
            exitReason:
              record.exitReason && record.exitReason.length > 0
                ? record.exitReason
                : deletion === 'deleted'
                  ? '强制销毁'
                  : '强制销毁（Job 已不存在）',
            tokenHash: null,
            currentWorkloadName: null,
          },
          { fromStatuses: ['destroying'] },
        );
        if (exited) {
          await this.prepareStorageArchive(exited);
          await this.finalizeTerminal(exited);
        }
      } else if (deletion === 'deleted') {
        await this.repo.update(containerId, { tokenHash: null });
      }

      return deletion === 'deleted';
    });
  }

  /**
   * 列表：落库状态合并 K8s 实时状态（Job 消失/失败/成功时回写）。
   * `creating` 记录在 Job 尚未创建完成前不判定为「Job 已回收」，避免误置 failed。
   */
  async list(): Promise<CloudContainerEntity[]> {
    const records = await this.repo.findAll();
    const result: CloudContainerEntity[] = [];

    let byContainerId = new Map<string, K8sJobInfo>();
    let byName = new Map<string, K8sJobInfo>();
    if (records.some((record) => !isTerminalStatus(record.status))) {
      const jobs = await this.jobManager.listJobs();
      for (const job of jobs) {
        byName.set(job.name, job);
        if (job.containerId) byContainerId.set(job.containerId, job);
      }
    } else {
      byContainerId = new Map();
      byName = new Map();
    }

    for (const record of records) {
      let effective = record;
      if (!isTerminalStatus(record.status)) {
        const job = byContainerId.get(record.id) ?? byName.get(record.name);
        if (!job) {
          if (record.status !== 'creating') {
            effective = (await this.markFailed(record.id, 'Job 已回收')) ?? record;
          }
        } else if (job.phase === 'failed') {
          effective = (await this.markFailed(record.id, job.message ?? '容器异常退出')) ?? record;
        } else if (job.phase === 'succeeded') {
          effective = (await this.markExited(record.id, '容器正常退出')) ?? record;
        }
      }
      result.push(effective);
    }

    return result;
  }
}
