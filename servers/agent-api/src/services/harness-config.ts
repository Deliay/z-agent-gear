import { HarnessConfig } from '../models/harness-config.js';
import { logger as rootLogger } from '../observability/logger.js';
import { HARNESS_KEY_PATTERN } from './workload-visibility.js';

const logger = rootLogger.child({ component: 'harness-config' });

/** 默认压缩指令（唯一来源；未配置/未命中映射时兜底） */
export const DEFAULT_COMPACT_COMMAND = '/compact';

/** 进程内缓存 TTL（60s；命中失败不回填、不缓存失败） */
export const COMPACT_COMMAND_CACHE_TTL_MS = 60_000;

interface CacheEntry {
  value: string;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

/**
 * 解析指定 Harness key（= ACP server type）的压缩指令。
 *
 * - 格式非法的 key → 默认 `/compact`（不查库、不缓存）；
 * - 合法 key → 进程内缓存（TTL 60s）→ 查只读镜像 `harnessconfigs.harnessKey`；
 * - 无配置行 / 查询失败 → 默认 `/compact`；查询失败不写缓存（下次重试）。
 */
export async function resolveCompactCommand(acpServerType: string): Promise<string> {
  if (typeof acpServerType !== 'string' || !HARNESS_KEY_PATTERN.test(acpServerType)) {
    return DEFAULT_COMPACT_COMMAND;
  }
  const key = acpServerType;

  const now = Date.now();
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return cached.value;

  try {
    const doc = await HarnessConfig.findOne({ harnessKey: key }).lean();
    const value =
      typeof doc?.compactCommand === 'string' && doc.compactCommand.trim()
        ? doc.compactCommand.trim()
        : DEFAULT_COMPACT_COMMAND;
    cache.set(key, { value, expiresAt: now + COMPACT_COMMAND_CACHE_TTL_MS });
    return value;
  } catch (err) {
    // 短暂故障不放大为 60s 不可用：不写缓存，下次重试
    logger.warn(
      { event: 'compact-command-resolve-failed', harnessKey: key, err },
      'resolve compact command failed',
    );
    return DEFAULT_COMPACT_COMMAND;
  }
}

/** 清空缓存（仅测试使用） */
export function _clearCompactCommandCache(): void {
  cache.clear();
}
