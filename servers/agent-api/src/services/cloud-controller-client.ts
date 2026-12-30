import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import type { ModelProvision } from './model-provision.js';

const clientLogger = rootLogger.child({ component: 'cloud-controller-client' });

export interface StartHarnessStorageInput {
  id: string;
  pvcName: string;
  sizeGi: number;
  workspaceId: string;
  storageClass?: string | null;
  restore?: { archivePath: string } | null;
}

export interface StartHarnessInput {
  hostId: string;
  /** 云容器 controllerId（Job env `ZAG_CONTROLLER_ID`）。 */
  controllerId?: string | null;
  /** 标准连接使用的 ControllerKey ID（作为内部请求 `refId` 下发）。 */
  controllerKeyId: string;
  containerApiKeyId: string;
  userId: string;
  /** 前台租户 ID（多租户二期：工作区所属租户） */
  tenantId: string;
  /** 前台当前租户工作区 ID（多租户二期；缺失由 cloud-controller 按 tenantId 回退全局工作区） */
  workspaceId?: string | null;
  hostName: string;
  /** harnessKey 列表（小写 slug） */
  harnessTypes: string[];
  /** 运行期 Harness 规格（引导快照）；旧链路缺省不发送。 */
  harnessSpecs?: Array<{
    key: string;
    displayName: string;
    command: string;
    args: string[];
    probeCommand: string | null;
  }>;
  expiresAt: Date;
  billingAccountId: string;
  agentGearMinVersion: string;
  workloadPlan: Array<{
    workloadId: string;
    params: Record<string, unknown>;
    implicit: boolean;
    required: boolean;
  }>;
  /** 可选：挂载云存储（缺省不发送该字段，报文与历史逐字段一致）。 */
  storage?: StartHarnessStorageInput | null;
  /** 容器规格快照（可选；缺省发送时不带该字段，旧链路行为不变）。 */
  spec?: {
    id: string;
    name: string;
    cpu: number;
    memoryGi: number;
    ephemeralStorageGi: number;
  } | null;
  /** 可选：覆盖容器 OCI 镜像地址（缺省回落控制面 WORKER_IMAGE）。 */
  image?: string | null;
  /** 可选：本次容器所属基础镜像标识（如 ubuntu-container / nixos-container）。 */
  containerKey?: string | null;
  secrets: {
    hostEndpoint: string;
    hostKey: string;
    modelApiKey: string;
    modelBaseUrl: string;
    modelIds: string;
    /** 模型 ID → 最长上下文（token）JSON object 字符串（无有效条目时为 `{}`）。 */
    modelContextLengths: string;
    /** ModelProvision JSON 字符串（多 vendor 载荷，与旧字段同源投影，D1）。 */
    modelProviders: string;
    defaultWorkspace: string;
  };
}

/** 运行期模型下发结果（契约 A.2.15；`delivered=false` 不视为失败，D11）。 */
export interface HarnessModelsPushResult {
  delivered: boolean;
  appliedTypes?: string[];
  reason?: string;
}

export interface CloudContainerSummary {
  id: string;
  status: string;
}

export type CloudControllerFailureKind = 'config' | 'network' | 'timeout' | 'http' | 'parse';

export interface CloudControllerErrorMeta {
  failureKind?: CloudControllerFailureKind;
  status?: number;
  code?: string;
}

export class CloudControllerUnavailableError extends Error {
  readonly failureKind?: CloudControllerFailureKind;
  readonly status?: number;
  readonly code?: string;

  constructor(message = 'control plane unavailable', meta?: CloudControllerErrorMeta) {
    super(message);
    this.name = 'CloudControllerUnavailableError';
    if (meta?.failureKind !== undefined) this.failureKind = meta.failureKind;
    if (meta?.status !== undefined) this.status = meta.status;
    if (meta?.code !== undefined) this.code = meta.code;
  }
}

/** 内部 API 明确返回非 2xx（保留状态码与错误码，供上层映射可读文案）。 */
export class CloudControllerRequestError extends Error {
  readonly failureKind = 'http' as const;

  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'CloudControllerRequestError';
  }
}

export interface StartRuntimeWorkloadInput {
  containerId: string;
  workloadId: string;
  params?: Record<string, unknown>;
  source?: 'user' | 'mcp';
}

export interface StartRuntimeScriptInput {
  containerId: string;
  workloadId: string;
  workloadName: string;
  script: string;
  params?: Record<string, unknown>;
  source?: 'user' | 'mcp' | 'system';
  githubAuth?: boolean;
  /** 本批针对的仓库 `owner/repo`（仅 `githubAuth === true` 时有意义）。 */
  githubRepoFullName?: string;
}

export interface RuntimeBatchResponse {
  batchId: string;
  items: Array<{ logId: string; workloadId: string; workloadName: string }>;
}

export interface CloudWorkloadLogSummary {
  id: string;
  workloadName: string;
  status: string;
  log: string;
  exitCode: number | null;
}

export interface StorageCreateResponse {
  storageId: string;
  pvcName: string;
  created: boolean;
}

export interface StorageInfoResponse {
  storageId: string;
  pvcName: string;
  exists: boolean;
  capacity?: string | null;
  phase?: string | null;
}

export type StorageArchiveStatusWire = 'NONE' | 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export interface StorageArchiveInfoResponse {
  status: StorageArchiveStatusWire;
  archiveId?: string | null;
  fileName?: string | null;
  usageBytes?: number | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  failureReason?: string | null;
}

/** 存储级归档请求（契约 A.2.11）。 */
export interface StorageArchiveOperationInput {
  operationId: string;
  archiveId: string;
  fileName: string;
  workspaceId: string;
  tenantId?: string | null;
}

/** 存储级复原请求（契约 A.2.12；复原到归档与 fork 共用）。 */
export interface StorageRestoreOperationInput {
  operationId: string;
  workspaceId: string;
  tenantId?: string | null;
  archivePath: string;
  sizeGi: number;
  storageClass?: string | null;
}

/** 存储级操作查询响应（契约 A.2.13）。 */
export interface StorageOperationInfoResponse {
  operationId: string;
  type: 'archive' | 'restore';
  status: 'pending' | 'running' | 'succeeded' | 'failed';
  usageBytes?: number | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  failureReason?: string | null;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_DESTROY_TIMEOUT_MS = 180_000;

/** cloud-controller 内部管理 API 客户端（原生 fetch + 超时 + Bearer 内部 token）。 */
export class CloudControllerClient {
  private readonly destroyTimeoutMs: number;

  constructor(
    private readonly baseUrl: string = config.cloudControllerUrl,
    private readonly token: string = config.internalApiToken,
    private readonly timeoutMs: number = DEFAULT_TIMEOUT_MS,
    destroyTimeoutMs?: number | { destroyTimeoutMs?: number },
  ) {
    const explicitDestroyTimeout =
      typeof destroyTimeoutMs === 'number'
        ? destroyTimeoutMs
        : destroyTimeoutMs?.destroyTimeoutMs;
    this.destroyTimeoutMs =
      explicitDestroyTimeout ??
      (config as { cloudControllerDestroyTimeoutMs?: number }).cloudControllerDestroyTimeoutMs ??
      DEFAULT_DESTROY_TIMEOUT_MS;
  }

  /**
   * 单一私有 HTTP 核心：URL/Token 未配置检查、超时 AbortController、Bearer/Content-Type、
   * 网络异常与响应解析统一归一；错误映射由策略参数化：
   * - `'unavailable'`：任意非 2xx / 网络 / 超时 / 解析失败均抛 `CloudControllerUnavailableError`；
   * - `'detailed'`：非 2xx 解析 `{error,message}` 抛 `CloudControllerRequestError(status, code?, message?)`
   *   （非 JSON 回退 `HTTP_<status>`），2xx 解析失败抛 `CloudControllerUnavailableError`。
   * 超时、忽略状态码按次参数传入，每次请求独立 AbortController 并在 finally 清理计时器。
   */
  private async requestCore<T>(
    path: string,
    init: RequestInit,
    strategy: 'unavailable' | 'detailed',
    options: { timeoutMs?: number; ignoreHttpStatuses?: number[] } = {},
  ): Promise<T> {
    if (!this.baseUrl || !this.token) {
      throw new CloudControllerUnavailableError(undefined, { failureKind: 'config' });
    }
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs ?? this.timeoutMs);
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl.replace(/\/+$/, '')}${path}`, {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.token}`,
          ...(init.headers ?? {}),
        },
        signal: controller.signal,
      });
    } catch (err) {
      const name = (err as { name?: string } | undefined)?.name;
      const failureKind: CloudControllerFailureKind =
        timedOut || name === 'AbortError' || name === 'TimeoutError' ? 'timeout' : 'network';
      throw new CloudControllerUnavailableError(undefined, { failureKind });
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      if (options.ignoreHttpStatuses?.includes(response.status)) {
        return undefined as T;
      }
      if (strategy === 'unavailable') {
        let code: string | undefined;
        try {
          const body = (await response.json()) as { error?: unknown; message?: unknown };
          if (typeof body.error === 'string') code = body.error;
        } catch {
          // 非 JSON 响应保留 status
        }
        throw new CloudControllerUnavailableError(undefined, {
          failureKind: 'http',
          status: response.status,
          ...(code ? { code } : {}),
        });
      }
      let code = `HTTP_${response.status}`;
      let message: string | undefined;
      try {
        const body = (await response.json()) as { error?: unknown; message?: unknown };
        if (typeof body.error === 'string') code = body.error;
        if (typeof body.message === 'string') message = body.message;
      } catch {
        // 非 JSON 响应保留 HTTP_<status>
      }
      throw new CloudControllerRequestError(response.status, code, message);
    }
    try {
      return (await response.json()) as T;
    } catch {
      throw new CloudControllerUnavailableError(undefined, { failureKind: 'parse' });
    }
  }

  private request<T>(path: string, init: RequestInit = {}): Promise<T> {
    return this.requestCore<T>(path, init, 'unavailable');
  }

  async startHarness(input: StartHarnessInput): Promise<CloudContainerSummary> {
    const storage = input.storage
      ? {
          id: input.storage.id,
          pvcName: input.storage.pvcName,
          sizeGi: input.storage.sizeGi,
          workspaceId: input.storage.workspaceId,
          ...(input.storage.storageClass ? { storageClass: input.storage.storageClass } : {}),
          ...(input.storage.restore ? { restore: input.storage.restore } : {}),
        }
      : undefined;
    const body = {
      purpose: 'harness',
      hostId: input.hostId,
      controllerId: input.controllerId ?? undefined,
      refId: input.controllerKeyId,
      userId: input.userId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId ?? undefined,
      hostName: input.hostName,
      harnessTypes: input.harnessTypes,
      ...(input.harnessSpecs ? { harnessSpecs: input.harnessSpecs } : {}),
      expiresAt: input.expiresAt.toISOString(),
      billingAccountId: input.billingAccountId,
      agentGearMinVersion: input.agentGearMinVersion,
      containerApiKeyId: input.containerApiKeyId,
      secrets: input.secrets,
      workloadPlan: input.workloadPlan,
      ...(storage ? { storage } : {}),
      ...(input.spec ? { spec: input.spec } : {}),
      ...(input.image ? { image: input.image } : {}),
      ...(input.containerKey ? { containerKey: input.containerKey } : {}),
    };
    const result = await this.request<{ id?: string; status?: string }>('/internal/containers', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!result || typeof result.id !== 'string' || result.id.length === 0) {
      throw new CloudControllerUnavailableError(undefined, { failureKind: 'parse' });
    }
    return { id: result.id, status: result.status ?? 'creating' };
  }

  /**
   * 请求 cloud-controller 对在线容器重新收敛 Harness 运行规格
   * （`POST /internal/harness-specs/refresh`）。
   */
  async refreshHarnessSpecs(input: { harnessKey?: string } = {}): Promise<{
    delivered: number;
    skipped: number;
  }> {
    return this.request<{ delivered: number; skipped: number }>(
      '/internal/harness-specs/refresh',
      {
        method: 'POST',
        body: JSON.stringify(input.harnessKey ? { harnessKey: input.harnessKey } : {}),
      },
    );
  }

  async listContainers(filter: { hostId?: string; userId?: string } = {}): Promise<CloudContainerSummary[]> {
    const params = new URLSearchParams();
    if (filter.hostId) params.set('hostId', filter.hostId);
    if (filter.userId) params.set('userId', filter.userId);
    const suffix = params.toString() ? `?${params.toString()}` : '';
    return this.request<CloudContainerSummary[]>(`/internal/containers${suffix}`);
  }

  async destroyContainer(
    id: string,
    options?: { storageArchive?: boolean; ignoreNotFound?: boolean },
  ): Promise<void> {
    // D4：仅显式 false 时下发 `storageArchive:false`；true/缺省保持旧报文形状（无 body）。
    const body =
      options?.storageArchive === false
        ? JSON.stringify({ storageArchive: false })
        : undefined;
    const startedAt = Date.now();
    try {
      await this.requestCore<{ success: boolean }>(
        `/internal/containers/${encodeURIComponent(id)}`,
        {
          method: 'DELETE',
          ...(body ? { body } : {}),
        },
        'unavailable',
        {
          timeoutMs: this.destroyTimeoutMs,
          ignoreHttpStatuses: options?.ignoreNotFound ? [404] : undefined,
        },
      );
    } catch (err) {
      const meta = err instanceof CloudControllerUnavailableError ? err : undefined;
      const failureKind: CloudControllerFailureKind =
        meta?.failureKind ??
        (err instanceof CloudControllerRequestError ? 'http' : 'network');
      clientLogger.warn(
        {
          event: 'destroy-container-failed',
          containerId: id,
          storageArchive: options?.storageArchive ?? true,
          durationMs: Date.now() - startedAt,
          failureKind,
          ...(meta?.status !== undefined ? { status: meta.status } : {}),
          ...(meta?.code ? { code: meta.code } : {}),
          err,
        },
        'destroy container failed',
      );
      throw err;
    }
  }

  /**
   * 运行期模型下发（契约 A.2.15）：先由 cloud-controller 更新 secret + 落库，再 emit 等 ack（≤10s）。
   * 4xx/5xx 抛 `CloudControllerRequestError`（保留 status/code），网络/解析失败抛不可用。
   */
  async pushHarnessModels(
    containerId: string,
    provision: ModelProvision,
    minimal = false,
  ): Promise<HarnessModelsPushResult> {
    const result = await this.requestWithError<{
      delivered?: unknown;
      appliedTypes?: unknown;
      reason?: unknown;
    }>(`/internal/containers/${encodeURIComponent(containerId)}/harness-models`, {
      method: 'POST',
      body: JSON.stringify({ provision, minimal }),
    });
    if (!result || typeof result !== 'object' || typeof result.delivered !== 'boolean') {
      throw new CloudControllerUnavailableError(undefined, { failureKind: 'parse' });
    }
    return {
      delivered: result.delivered,
      ...(Array.isArray(result.appliedTypes)
        ? { appliedTypes: result.appliedTypes.filter((type): type is string => typeof type === 'string') }
        : {}),
      ...(typeof result.reason === 'string' ? { reason: result.reason } : {}),
    };
  }

  private requestWithError<T>(path: string, init: RequestInit = {}): Promise<T> {
    return this.requestCore<T>(path, init, 'detailed');
  }

  async startRuntimeWorkload(input: StartRuntimeWorkloadInput): Promise<RuntimeBatchResponse> {
    return this.requestWithError<RuntimeBatchResponse>(
      `/internal/containers/${encodeURIComponent(input.containerId)}/workloads`,
      {
        method: 'POST',
        body: JSON.stringify({
          workloadId: input.workloadId,
          params: input.params ?? {},
          source: input.source ?? 'user',
        }),
      },
    );
  }

  async startRuntimeScript(
    input: StartRuntimeScriptInput,
  ): Promise<{ batchId: string; logId: string }> {
    return this.requestWithError<{ batchId: string; logId: string }>(
      `/internal/containers/${encodeURIComponent(input.containerId)}/runtime-scripts`,
      {
        method: 'POST',
        body: JSON.stringify({
          workloadId: input.workloadId,
          workloadName: input.workloadName,
          script: input.script,
          params: input.params ?? {},
          source: input.source ?? 'system',
          githubAuth: input.githubAuth === true,
          // 仅在显式提供时附加：旧报文形状（无该键）逐字保持。
          ...(input.githubRepoFullName
            ? { githubRepoFullName: input.githubRepoFullName }
            : {}),
        }),
      },
    );
  }

  async getWorkloadLogs(containerId: string): Promise<CloudWorkloadLogSummary[]> {
    return this.requestWithError<CloudWorkloadLogSummary[]>(
      `/internal/containers/${encodeURIComponent(containerId)}/workload-logs`,
    );
  }

  // ---- 云存储（contracts/cloud-controller-websocket.md 附录 A.2.7 ~ A.2.9） ----

  async createStorage(input: {
    storageId: string;
    tenantId: string;
    workspaceId: string;
    sizeGi: number;
    storageClass?: string | null;
  }): Promise<StorageCreateResponse> {
    return this.requestWithError<StorageCreateResponse>('/internal/storages', {
      method: 'POST',
      body: JSON.stringify({
        storageId: input.storageId,
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        sizeGi: input.sizeGi,
        ...(input.storageClass ? { storageClass: input.storageClass } : {}),
      }),
    });
  }

  async getStorage(storageId: string): Promise<StorageInfoResponse> {
    return this.requestWithError<StorageInfoResponse>(
      `/internal/storages/${encodeURIComponent(storageId)}`,
    );
  }

  async deleteStorage(storageId: string): Promise<{ storageId: string; deleted: boolean }> {
    return this.requestWithError<{ storageId: string; deleted: boolean }>(
      `/internal/storages/${encodeURIComponent(storageId)}`,
      { method: 'DELETE' },
    );
  }

  async cleanupStorage(
    storageId: string,
    input: { workspaceId: string; deleteArchive?: boolean },
  ): Promise<{ accepted: boolean }> {
    return this.requestWithError<{ accepted: boolean }>(
      `/internal/storages/${encodeURIComponent(storageId)}/cleanup`,
      {
        method: 'POST',
        body: JSON.stringify({
          workspaceId: input.workspaceId,
          deleteArchive: input.deleteArchive !== false,
        }),
      },
    );
  }

  async triggerArchive(
    containerId: string,
    input: { archiveId: string; fileName: string },
  ): Promise<{ accepted: boolean; archiveId?: string }> {
    return this.requestWithError<{ accepted: boolean; archiveId?: string }>(
      `/internal/containers/${encodeURIComponent(containerId)}/archive`,
      {
        method: 'POST',
        body: JSON.stringify({ archiveId: input.archiveId, fileName: input.fileName }),
      },
    );
  }

  async getArchive(containerId: string): Promise<StorageArchiveInfoResponse> {
    return this.requestWithError<StorageArchiveInfoResponse>(
      `/internal/containers/${encodeURIComponent(containerId)}/archive`,
    );
  }

  /** 存储级归档（手动归档；契约 A.2.11）。 */
  async archiveStorageOperation(
    storageId: string,
    input: StorageArchiveOperationInput,
  ): Promise<{ accepted: boolean; operationId: string }> {
    return this.requestWithError<{ accepted: boolean; operationId: string }>(
      `/internal/storages/${encodeURIComponent(storageId)}/archive`,
      {
        method: 'POST',
        body: JSON.stringify({
          operationId: input.operationId,
          archiveId: input.archiveId,
          fileName: input.fileName,
          workspaceId: input.workspaceId,
          ...(input.tenantId ? { tenantId: input.tenantId } : {}),
        }),
      },
    );
  }

  /** 存储级复原（复原到归档 / fork；契约 A.2.12）。 */
  async restoreStorageOperation(
    storageId: string,
    input: StorageRestoreOperationInput,
  ): Promise<{ accepted: boolean; operationId: string }> {
    return this.requestWithError<{ accepted: boolean; operationId: string }>(
      `/internal/storages/${encodeURIComponent(storageId)}/restore`,
      {
        method: 'POST',
        body: JSON.stringify({
          operationId: input.operationId,
          workspaceId: input.workspaceId,
          ...(input.tenantId ? { tenantId: input.tenantId } : {}),
          archivePath: input.archivePath,
          sizeGi: input.sizeGi,
          ...(input.storageClass ? { storageClass: input.storageClass } : {}),
        }),
      },
    );
  }

  /** 存储级操作查询（对账兜底；契约 A.2.13）。 */
  async getStorageOperation(
    storageId: string,
    operationId: string,
  ): Promise<StorageOperationInfoResponse> {
    return this.requestWithError<StorageOperationInfoResponse>(
      `/internal/storages/${encodeURIComponent(storageId)}/operations/${encodeURIComponent(operationId)}`,
    );
  }

  async refreshUsage(
    storageId: string,
    input: { containerId: string },
  ): Promise<{ accepted: boolean }> {
    return this.requestWithError<{ accepted: boolean }>(
      `/internal/storages/${encodeURIComponent(storageId)}/usage-refresh`,
      { method: 'POST', body: JSON.stringify({ containerId: input.containerId }) },
    );
  }

  /**
   * 立即升级云容器工作组件（契约 A.2.14）：cloud-controller 门禁通过后下发 `agent-gear:upgrade`
   * 并等待 worker 回执；成功返回 `{accepted:true, currentVersion?}`，失败抛
   * `CloudControllerRequestError`（code 表由服务层映射为 GraphQL 白名单文案）。
   */
  async upgradeAgentGear(
    containerId: string,
    input?: { targetVersion?: string },
  ): Promise<{ accepted: boolean; currentVersion?: string }> {
    const body =
      input?.targetVersion && input.targetVersion.trim()
        ? JSON.stringify({ targetVersion: input.targetVersion.trim() })
        : undefined;
    return this.requestWithError<{ accepted: boolean; currentVersion?: string }>(
      `/internal/containers/${encodeURIComponent(containerId)}/upgrade-agent-gear`,
      { method: 'POST', ...(body ? { body } : {}) },
    );
  }
}

export const cloudControllerClient = new CloudControllerClient();
