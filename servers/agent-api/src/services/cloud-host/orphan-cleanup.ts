import type { ObservationLogger } from '../../observability/logger.js';
import {
  CloudControllerRequestError,
  CloudControllerUnavailableError,
  type CloudControllerClient,
} from '../cloud-controller-client.js';

export const ORPHAN_CLEANUP_MAX_ATTEMPTS = 2;
export const ORPHAN_CLEANUP_BACKOFF_MS = 500;

export interface OrphanCleanupInput {
  client: Pick<CloudControllerClient, 'listContainers' | 'destroyContainer'>;
  cloudHostId: string;
  logger: ObservationLogger;
  sleep?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 判断 `startHarness` 失败是否属于「结果不确定」（云端可能已创建容器）。
 * 配置缺失、明确 4xx 等确定性失败返回 false；无元数据/网络/超时/解析/5xx 返回 true。
 */
export function isUncertainStartHarnessFailure(err: unknown): boolean {
  if (err instanceof CloudControllerUnavailableError) {
    if (err.failureKind === 'config') return false;
    if (err.failureKind === 'http') {
      return err.status === undefined || err.status >= 500;
    }
    return true;
  }
  if (err instanceof CloudControllerRequestError) {
    return err.status >= 500;
  }
  return true;
}

async function retryBounded<T>(
  task: () => Promise<T>,
  sleep: (ms: number) => Promise<void>,
  maxAttempts = ORPHAN_CLEANUP_MAX_ATTEMPTS,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await task();
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts) await sleep(ORPHAN_CLEANUP_BACKOFF_MS);
    }
  }
  throw lastErr;
}

/**
 * 创建失败回滚后的尽力而为孤儿容器清理：
 * 仅按本次 `cloudHostId` 查询容器，逐个幂等销毁；所有异常内部捕获，绝不向调用方抛出。
 */
export async function cleanupOrphanContainers(input: OrphanCleanupInput): Promise<void> {
  const { client, cloudHostId, logger } = input;
  const sleep = input.sleep ?? defaultSleep;

  let containers: Array<{ id: string }> = [];
  try {
    const list = await retryBounded(
      () => client.listContainers({ hostId: cloudHostId }),
      sleep,
    );
    containers = Array.isArray(list) ? (list as Array<{ id: string }>) : [];
  } catch (err) {
    logger.warn(
      {
        event: 'start-harness-orphan-cleanup',
        cloudHostId,
        foundCount: 0,
        destroyedCount: 0,
        failedCount: 0,
        err,
      },
      'orphan container cleanup failed',
    );
    return;
  }

  const foundCount = containers.length;
  if (foundCount === 0) {
    logger.info(
      {
        event: 'start-harness-orphan-cleanup',
        cloudHostId,
        foundCount: 0,
        destroyedCount: 0,
        failedCount: 0,
      },
      'orphan container cleanup completed',
    );
    return;
  }

  let destroyedCount = 0;
  let failedCount = 0;
  let lastErr: unknown;
  for (const container of containers) {
    try {
      await retryBounded(
        () => client.destroyContainer(String(container?.id ?? ''), { ignoreNotFound: true }),
        sleep,
      );
      destroyedCount += 1;
    } catch (err) {
      failedCount += 1;
      lastErr = err;
    }
  }

  if (failedCount > 0) {
    logger.warn(
      {
        event: 'start-harness-orphan-cleanup',
        cloudHostId,
        foundCount,
        destroyedCount,
        failedCount,
        ...(lastErr !== undefined ? { err: lastErr } : {}),
      },
      'orphan container cleanup failed',
    );
    return;
  }
  logger.info(
    {
      event: 'start-harness-orphan-cleanup',
      cloudHostId,
      foundCount,
      destroyedCount,
      failedCount: 0,
    },
    'orphan container cleanup completed',
  );
}
