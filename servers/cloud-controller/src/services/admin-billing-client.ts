import {
  classifyHttpStatus,
  truncateLastError,
  type CallbackDeliveryResult,
} from './callback-delivery.js';

/**
 * cloud-controller → admin-api 内部计费客户端（裁决 A16：终态撤销运行专用模型 Key）。
 *
 * 按 `cloudHostId` 幂等撤销（admin-api 端幂等）：容器终态时调用；失败由调用方告警，
 * 不阻断容器生命周期。请求/错误均不携带 Key 明文。
 */
export interface AdminBillingClientOptions {
  /** admin-api 内部地址；为空表示未配置，调用为 no-op。 */
  baseUrl: string;
  token: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 5000;

export class AdminBillingClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AdminBillingClientOptions) {
    this.baseUrl = (options.baseUrl ?? '').trim().replace(/\/+$/, '');
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get configured(): boolean {
    return this.baseUrl.length > 0;
  }

  /** 单次分类投递 revoke-by-host（供 Outbox dispatcher 使用；不抛出异常）。 */
  async deliverRevokeByHostOnce(cloudHostId: string): Promise<CallbackDeliveryResult> {
    if (!this.configured) {
      return { ok: false, retryable: false, error: 'admin-api not configured' };
    }
    const url = `${this.baseUrl}/internal/billing/api-keys/revoke-by-host`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ cloudHostId }),
        signal: controller.signal,
      });
      const classification = classifyHttpStatus(response.status);
      if (!classification.ok) {
        return {
          ok: false,
          retryable: classification.retryable,
          status: response.status,
          error: truncateLastError(`admin-api revoke-by-host failed: HTTP ${response.status}`),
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
            `admin-api revoke-by-host response read failed: ${(err as Error)?.message ?? err}`,
          ),
        };
      }
      return { ok: true };
    } catch (err) {
      const error =
        (err as Error)?.name === 'AbortError'
          ? `admin-api revoke-by-host timeout after ${this.timeoutMs}ms`
          : `admin-api revoke-by-host failed: ${(err as Error)?.message ?? String(err)}`;
      return { ok: false, retryable: true, error: truncateLastError(error) };
    } finally {
      clearTimeout(timer);
    }
  }

  async revokeByHost(cloudHostId: string): Promise<void> {
    if (!this.configured) return;

    const url = `${this.baseUrl}/internal/billing/api-keys/revoke-by-host`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ cloudHostId }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`admin-api revoke-by-host failed: HTTP ${response.status}`);
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        throw new Error(`admin-api revoke-by-host timeout after ${this.timeoutMs}ms`);
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
}
