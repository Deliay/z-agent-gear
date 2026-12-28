/**
 * cloud-controller → agent-api 内部回调客户端（契约 §5.1 / 裁决 A19）。
 *
 * 仅发送生命周期事实，不携带 secret：
 * - `POST /internal/cloud-hosts/:hostId/ready`：容器首次就绪（幂等，服务端已 RUNNING 不重复建会话）；
 * - `POST /internal/cloud-hosts/:hostId/terminal`：容器终态（`status: stopped|failed`）。
 *
 * 超时由 AbortController 控制；失败抛错交给调用方告警（不阻断容器生命周期），
 * 错误消息只包含 HTTP 状态/方法，不含请求头或 secret。
 */
import {
  classifyHttpStatus,
  truncateLastError,
  type CallbackDeliveryResult,
} from './callback-delivery.js';

export interface AgentApiClientOptions {
  /** agent-api 内部地址；为空表示未配置，所有调用为 no-op。 */
  baseUrl: string;
  /** 内部 API Bearer token（与 `INTERNAL_API_TOKEN` 一致）。 */
  token: string;
  /** 请求超时（默认 5000ms）。 */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** 存储回调重试退避（默认 0/250/1000/3000ms，共 4 次；单测可缩短）。 */
  storageRetryDelaysMs?: readonly number[];
}

export type TerminalStatus = 'stopped' | 'failed';

/** terminal 回调附带的存储归档状态（契约 A.2.10；未挂载存储时不携带）。 */
export interface TerminalStorageState {
  id: string;
  archiveStatus: 'pending' | 'running' | 'succeeded' | 'failed' | null;
  /** 本次归档 id（契约 A.2.10 扩展；新周期占位/旧回调判定）。 */
  archiveId?: string | null;
  /** 本次销毁显式跳过归档（destroy storageArchive:false）；仅 true 时携带。 */
  archiveSkipped?: boolean;
}

/**
 * terminal 报文的 storage 组装（契约 A.2.10 / 零回归）：
 * - 未挂载存储 → null（不携带该字段）；
 * - 显式跳过归档（`storageArchiveSkipped === true`）→ 携带 `archiveSkipped:true`；
 * - 其它情况（缺省/历史 null/false）不携带 `archiveSkipped`，保持旧报文逐字段等价。
 */
export function buildTerminalStorageState(
  storageId: string | null | undefined,
  snapshot: {
    archiveStatus?: 'pending' | 'running' | 'succeeded' | 'failed' | null;
    archiveId?: string | null;
    archiveSkipped?: boolean | null;
  },
): TerminalStorageState | null {
  if (!storageId) return null;
  return {
    id: storageId,
    archiveStatus: snapshot.archiveStatus ?? null,
    archiveId: snapshot.archiveId ?? null,
    ...(snapshot.archiveSkipped === true ? { archiveSkipped: true } : {}),
  };
}

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_STORAGE_RETRY_DELAYS_MS = [0, 250, 1000, 3000] as const;

export class AgentApiClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly storageRetryDelaysMs: readonly number[];

  constructor(options: AgentApiClientOptions) {
    this.baseUrl = (options.baseUrl ?? '').trim().replace(/\/+$/, '');
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.storageRetryDelaysMs =
      options.storageRetryDelaysMs ?? DEFAULT_STORAGE_RETRY_DELAYS_MS;
  }

  /** 是否已配置 agent-api 地址（未配置时回调 no-op）。 */
  get configured(): boolean {
    return this.baseUrl.length > 0;
  }

  /** 云容器 harness:specs:result applied===true 成功后回调 agent-api 失效能力缓存（失败不抛）。 */
  async notifyHarnessRegistryCacheInvalidate(input: { controllerKeyId: string }): Promise<void> {
    if (!this.configured) return;
    if (!input?.controllerKeyId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      await this.fetchImpl(`${this.baseUrl}/internal/harness-registry/cache-invalidate`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ controllerKeyId: input.controllerKeyId }),
        signal: controller.signal,
      });
    } catch {
      // best-effort，不阻断 ack 路径
    } finally {
      clearTimeout(timer);
    }
  }

  async notifyReady(hostId: string): Promise<void> {
    await this.post(hostId, 'ready');
  }

  async notifyTerminal(
    hostId: string,
    status: TerminalStatus,
    reason?: string,
    storage?: TerminalStorageState | null,
  ): Promise<void> {
    const body: Record<string, unknown> = { status };
    if (reason !== undefined) body.reason = reason;
    // 契约 A.2.10：仅挂载存储时携带，未挂载时保持既有报文形状。
    if (storage) body.storage = storage;
    await this.post(hostId, 'terminal', body);
  }

  /** 单次分类投递 ready（供 Outbox dispatcher 使用；不抛出异常）。 */
  async deliverReadyOnce(hostId: string): Promise<CallbackDeliveryResult> {
    return this.deliverLifecycleOnce(hostId, 'ready', undefined);
  }

  /** 单次分类投递 terminal（快照 payload；供 Outbox dispatcher 使用；不抛出异常）。 */
  async deliverTerminalOnce(
    hostId: string,
    status: TerminalStatus,
    reason?: string,
    storage?: TerminalStorageState | null,
  ): Promise<CallbackDeliveryResult> {
    const body: Record<string, unknown> = { status };
    if (reason !== undefined) body.reason = reason;
    if (storage) body.storage = storage;
    return this.deliverLifecycleOnce(hostId, 'terminal', body);
  }

  private async deliverLifecycleOnce(
    hostId: string,
    action: 'ready' | 'terminal',
    body: Record<string, unknown> | undefined,
  ): Promise<CallbackDeliveryResult> {
    if (!this.configured) {
      return { ok: false, retryable: false, error: 'agent-api not configured' };
    }
    const path = `/internal/cloud-hosts/${encodeURIComponent(hostId)}/${action}`;
    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      const classification = classifyHttpStatus(response.status);
      if (!classification.ok) {
        return {
          ok: false,
          retryable: classification.retryable,
          status: response.status,
          error: truncateLastError(`agent-api ${action} failed: HTTP ${response.status}`),
        };
      }
      try {
        await response.text();
      } catch (err) {
        return {
          ok: false,
          retryable: true,
          status: response.status,
          error: truncateLastError(
            `agent-api ${action} response read failed: ${(err as Error)?.message ?? err}`,
          ),
        };
      }
      return { ok: true };
    } catch (err) {
      const error =
        (err as Error)?.name === 'AbortError'
          ? `agent-api ${action} timeout after ${this.timeoutMs}ms`
          : `agent-api ${action} failed: ${(err as Error)?.message ?? String(err)}`;
      return { ok: false, retryable: true, error: truncateLastError(error) };
    } finally {
      clearTimeout(timer);
    }
  }

  /** 归档状态回调（`POST /internal/cloud-storages/:id/archives`，4 次退避重试）。 */
  async notifyStorageArchive(storageId: string, body: object): Promise<void> {
    await this.postWithRetry(
      `/internal/cloud-storages/${encodeURIComponent(storageId)}/archives`,
      body,
      'storage archive',
    );
  }

  /** 用量回调（`POST /internal/cloud-storages/:id/usage`，4 次退避重试）。 */
  async notifyStorageUsage(storageId: string, body: object): Promise<void> {
    await this.postWithRetry(
      `/internal/cloud-storages/${encodeURIComponent(storageId)}/usage`,
      body,
      'storage usage',
    );
  }

  /** 复原回调（`POST /internal/cloud-storages/:id/restores`，4 次退避重试）。 */
  async notifyStorageRestore(storageId: string, body: object): Promise<void> {
    await this.postWithRetry(
      `/internal/cloud-storages/${encodeURIComponent(storageId)}/restores`,
      body,
      'storage restore',
    );
  }

  private async postWithRetry(
    path: string,
    body: object,
    label: string,
  ): Promise<void> {
    if (!this.configured) return;
    const delays = this.storageRetryDelaysMs;
    let lastError: unknown;
    for (let attempt = 0; attempt < delays.length; attempt += 1) {
      if (delays[attempt]! > 0) {
        await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
      }
      try {
        await this.request(path, body, label);
        return;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError;
  }

  private async post(
    hostId: string,
    action: 'ready' | 'terminal',
    body?: Record<string, unknown>,
  ): Promise<void> {
    if (!this.configured) return;
    const path = `/internal/cloud-hosts/${encodeURIComponent(hostId)}/${action}`;
    if (body) {
      await this.request(path, body, action);
    } else {
      await this.request(path, undefined, action);
    }
  }

  private async request(
    path: string,
    body: object | undefined,
    label: string,
  ): Promise<void> {
    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`agent-api ${label} failed: HTTP ${response.status}`);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        throw new Error(`agent-api ${label} timeout after ${this.timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
