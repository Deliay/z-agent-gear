import { config } from '../../config/index.js';
import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { auditRateLimited } from './audit.js';
import type { ControlPlaneAuth } from './types.js';

const logger = rootLogger.child({ component: 'control-plane-mcp' });
const WINDOW_TTL_SECONDS = 120;

/** 固定窗口 key：`ratelimit:control-plane-mcp:{patId}:{yyyyMMddHHmm}`（UTC 分钟）。 */
export function rateLimitKey(patId: string, now: Date = new Date()): string {
  const minute = now
    .toISOString()
    .slice(0, 16)
    .replace(/[-:T]/g, '')
    .slice(0, 12);
  return `ratelimit:control-plane-mcp:${patId}:${minute}`;
}

/** 距下一分钟开始的秒数（`Retry-After`）。 */
export function retryAfterSeconds(now: Date = new Date()): number {
  return Math.max(1, 60 - now.getUTCSeconds());
}

export interface RateLimitCheck {
  allowed: boolean;
  retryAfter?: number;
}

/**
 * per-PAT Redis 固定窗口限流（读写工具同额度）。
 * Redis 故障 **fail-open**：放行并 warn，不因限流设施故障拒绝全部调用。
 */
export async function checkRateLimit(
  auth: ControlPlaneAuth,
  now: Date = new Date(),
): Promise<RateLimitCheck> {
  try {
    const redis = getRedisClient();
    const key = rateLimitKey(auth.patId, now);
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, WINDOW_TTL_SECONDS);
    const limit = config.controlPlaneMcpRateLimitPerMin;
    if (count > limit) {
      const retryAfter = retryAfterSeconds(now);
      auditRateLimited(auth, retryAfter);
      return { allowed: false, retryAfter };
    }
    return { allowed: true };
  } catch (err) {
    logger.warn({ err, patId: auth.patId }, 'control-plane rate limiter unavailable, failing open');
    return { allowed: true };
  }
}
