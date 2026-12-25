import { getRedisClient } from '../middleware/redis.js';

export type ContextDelivery = 'system_prompt' | 'first_message' | 'failed';

export type StartResultOutcome =
  | { kind: 'missing' }
  | { kind: 'failed'; error?: string }
  | { kind: 'success'; contextDelivery: ContextDelivery | null };

const DEFAULT_POLL_INTERVAL_MS = 1_000;
const DEFAULT_POLL_ATTEMPTS = 35;

/**
 * 轮询 Redis `acp:start:{requestId}` 一次性消费启动回执（来源：session-handoff.ts 抽取）。
 * 首次立即读取 + 35 次 1s 间隔（略大于 controller-api 30s 超时）。
 */
export async function waitForStartResult(
  requestId: string,
  options?: { intervalMs?: number; attempts?: number },
): Promise<StartResultOutcome> {
  const intervalMs = options?.intervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const attempts = options?.attempts ?? DEFAULT_POLL_ATTEMPTS;
  const redis = getRedisClient();

  for (let attempt = 0; attempt <= attempts; attempt += 1) {
    const raw = await redis.get(`acp:start:${requestId}`);
    if (raw) {
      await redis.del(`acp:start:${requestId}`).catch(() => {});
      try {
        const parsed = JSON.parse(raw) as {
          success?: boolean;
          error?: string;
          contextDelivery?: ContextDelivery | null;
        };
        if (parsed.success === true) {
          return { kind: 'success', contextDelivery: parsed.contextDelivery ?? null };
        }
        return { kind: 'failed', error: parsed.error };
      } catch {
        return { kind: 'failed' };
      }
    }
    if (attempt === attempts) break;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return { kind: 'missing' };
}
