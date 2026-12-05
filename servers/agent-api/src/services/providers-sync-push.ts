import { randomUUID } from 'node:crypto';
import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import { publish } from '../middleware/publish.js';
import { Session } from '../models/session.js';
import {
  gatewayProviderAssemblyService,
  TokenMintFailedError,
} from './gateway-provider-assembly.js';
import { MODEL_PUSH_CONCURRENCY } from './cloud-host-model-push.js';
import { runWithWorkspace } from './workspace-context.js';

const logger = rootLogger.child({ component: 'acp-providers-sync' });

interface PushTargetSession {
  _id?: unknown;
  userId?: unknown;
  tenantId?: unknown;
  workspaceId?: unknown;
  controllerId?: unknown;
  agentCapabilities?: unknown;
}

/** 平台级灰度/一键止损开关：关闭时动态同步完全不下发（含运行中会话）。 */
export function providersSyncPlatformEnabled(): boolean {
  return config.providersSyncEnabled === true;
}

/** 仅对已上报 `providers.manage = supported` 的活跃会话下发（旧快照/无能力跳过）。 */
export function sessionSupportsProviders(session: PushTargetSession): boolean {
  const snapshot = session.agentCapabilities as
    | { features?: Array<{ id?: unknown; status?: unknown }> }
    | null
    | undefined;
  return Boolean(
    snapshot?.features?.some?.(
      (feature) => feature?.id === 'providers.manage' && feature?.status === 'supported',
    ),
  );
}

async function listActiveSessions(tenantId?: string): Promise<PushTargetSession[]> {
  const filter: Record<string, unknown> = {
    status: { $nin: ['ended'] },
    externalSessionId: { $nin: [null, ''] },
    ...(tenantId ? { tenantId } : {}),
  };
  // `Session` 挂 `applyWorkspaceScope`：GraphQL 触发点运行在工作区 ALS 上下文内，
  // 直接查询会被收窄到当前工作区，与「按租户/全量扇出全部活跃会话」冲突（D9）。
  // 与 cloud-host-model-push.listRunningHosts 同口径，显式清空上下文。
  return runWithWorkspace(undefined, async () => {
    return (await Session.find(filter)
      .select('_id userId tenantId workspaceId controllerId agentCapabilities')
      .lean()) as unknown as PushTargetSession[];
  });
}

async function runWithLimit<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      await worker(items[index]);
    }
  });
  await Promise.all(runners);
}

/**
 * 会话级串行化 + 合并：同一会话的并发同步按到达顺序串行，且在途期间重复触发合并为
 * 「结束后再跑一轮」，避免两轮 spec/Token 交错导致 Agent 持有已撤销 Token（P2-2）。
 */
const sessionChains = new Map<string, Promise<void>>();
const sessionPending = new Map<string, boolean>();

async function runSessionSerialized(sessionId: string, task: () => Promise<void>): Promise<void> {
  if (sessionChains.has(sessionId)) {
    sessionPending.set(sessionId, true);
    return sessionChains.get(sessionId)!;
  }
  let tail: Promise<void>;
  const runLoop = async (): Promise<void> => {
    do {
      sessionPending.set(sessionId, false);
      await task();
    } while (sessionPending.get(sessionId) === true);
    sessionPending.delete(sessionId);
  };
  tail = runLoop().finally(() => {
    if (sessionChains.get(sessionId) === tail) sessionChains.delete(sessionId);
  });
  sessionChains.set(sessionId, tail);
  return tail;
}

async function pushToSessionOnce(session: PushTargetSession): Promise<void> {
  const sessionId = session._id ? String(session._id) : '';
  const controllerId = session.controllerId ? String(session.controllerId) : '';
  const tenantId = session.tenantId ? String(session.tenantId) : '';
  const userId = session.userId ? String(session.userId) : '';
  if (!sessionId || !controllerId || !tenantId) return;
  if (!sessionSupportsProviders(session)) return;
  try {
    const spec = await gatewayProviderAssemblyService.buildSpec({
      sessionId,
      userId,
      tenantId,
      workspaceId: session.workspaceId ? String(session.workspaceId) : null,
    });
    if (!spec) {
      logger.warn({ sessionId }, 'skip providers sync push: spec unavailable');
      return;
    }
    await publish('session:command', {
      type: 'acp:providers:sync',
      requestId: `prov_${Date.now()}_${randomUUID().slice(0, 8)}`,
      sessionId,
      controllerId,
      providersSync: { enabled: true, spec },
    });
    logger.info(
      { sessionId, controllerId, tenantId, entryCount: spec.entries.length },
      'providers.sync.sent',
    );
  } catch (err) {
    // 单会话失败隔离：不影响同批其他会话
    logger.warn(
      { sessionId, tenantId, err, code: err instanceof TokenMintFailedError ? err.code : undefined },
      'providers.sync.fallback',
    );
  }
}

async function pushToSession(session: PushTargetSession): Promise<void> {
  const sessionId = session._id ? String(session._id) : '';
  if (!sessionId) return;
  await runSessionSerialized(sessionId, () => pushToSessionOnce(session));
}

/** 用户侧 Provider/Model 变更：按租户扇出全部活跃会话（并发 ≤5）。 */
export async function syncProvidersForActiveSessions(tenantId: string): Promise<void> {
  if (!tenantId) return;
  if (!providersSyncPlatformEnabled()) return;
  const sessions = await listActiveSessions(tenantId);
  await runWithLimit(sessions, MODEL_PUSH_CONCURRENCY, pushToSession);
}

let globalSyncRunning = false;
let globalSyncPending = false;

async function runGlobalSyncOnce(): Promise<void> {
  const sessions = await listActiveSessions();
  await runWithLimit(sessions, MODEL_PUSH_CONCURRENCY, pushToSession);
}

/**
 * 全局（后台）Provider/Model 变更：全量扇出全部活跃会话（single-flight，P2-2）。
 * 关闭平台开关时直接 return（一键止损，P0-1）。
 */
export async function syncProvidersForAllRunning(): Promise<void> {
  if (!providersSyncPlatformEnabled()) return;
  if (globalSyncRunning) {
    globalSyncPending = true;
    return;
  }
  globalSyncRunning = true;
  try {
    do {
      globalSyncPending = false;
      await runGlobalSyncOnce();
    } while (globalSyncPending);
  } finally {
    globalSyncRunning = false;
    if (globalSyncPending) void syncProvidersForAllRunning();
  }
}
