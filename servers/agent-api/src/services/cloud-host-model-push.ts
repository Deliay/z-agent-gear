import { logger as rootLogger } from '../observability/logger.js';
import { CloudHost } from '../models/cloud-host.js';
import { Session } from '../models/session.js';
import { config } from '../config/index.js';
import { cloudControllerClient } from './cloud-controller-client.js';
import { invalidateAllAcpOptions } from './acp-options-cache.js';
import { modelService } from './model.js';
import { providerService } from './provider.js';
import { buildModelProvision, type ModelProvision } from './model-provision.js';
import { workspaceService } from './workspace-service.js';
import { runWithWorkspace } from './workspace-context.js';
import {
  DistributedLock,
  LockBackendUnavailableError,
  type DistributedLockHandle,
  type AcquireOrMarkPendingOptions,
} from './distributed-lock.js';

const logger = rootLogger.child({ component: 'cloud-host-model-push' });

/** 单轮扇出的并发上限（D3：防 ack 超时拖慢整体）。 */
export const MODEL_PUSH_CONCURRENCY = 5;

interface PushTargetHost {
  _id?: unknown;
  containerId?: unknown;
  resourceWorkspaceId?: unknown;
  controllerId?: unknown;
}

interface PushRound {
  /** 本轮内按 resourceWorkspaceId 复用 ModelProvision 计算（不跨轮次）。 */
  workspaceMemo: Map<string, Promise<ModelProvision | null>>;
  /** 本轮 providersSyncEnabled 时批量查询并按 controllerId 分组的活跃会话。 */
  sessionsByController: Map<string, Array<{ modelAccessMode?: string }>>;
  sessionQueryFailed: boolean;
}

function createPushRound(): PushRound {
  return {
    workspaceMemo: new Map(),
    sessionsByController: new Map(),
    sessionQueryFailed: false,
  };
}

/**
 * 候选主机查询。**必须在无 ALS 工作区上下文的调用点执行**（显式清空）：
 * `applyWorkspaceScope` 在请求上下文内会把云容器收敛到当前工作区，与「按租户 / 全量扇出」冲突（D2）。
 */
async function listRunningHosts(extraFilter: Record<string, unknown>): Promise<PushTargetHost[]> {
  const filter: Record<string, unknown> = {
    status: 'RUNNING',
    deletedAt: null,
    ...extraFilter,
  };
  return runWithWorkspace(undefined, async () => {
    const hosts = await CloudHost.find(filter)
      .select('_id containerId resourceWorkspaceId controllerId')
      .lean();
    return hosts as unknown as PushTargetHost[];
  });
}

/**
 * 单轮扇出内按工作区复用载荷计算（D2）：
 * `resourceWorkspaceId` → `systemWorkspaceContext` → `runWithWorkspace` 内 findAll。
 * 上下文缺失/非法 → null（调用方跳过并告警），绝不裸跑 `findAll`。
 * Memo 仅在当前 `PushRound` 生命周期内有效，不跨轮次复用。
 */
async function resolveProvisionForWorkspace(
  round: PushRound,
  workspaceId: string,
  cloudHostId: string,
): Promise<ModelProvision | null> {
  const existing = round.workspaceMemo.get(workspaceId);
  if (existing) return existing;
  const pending = (async () => {
    const context = await workspaceService.systemWorkspaceContext(workspaceId);
    if (!context) {
      logger.warn(
        { cloudHostId, workspaceId },
        'skip model provision push: workspace context not resolved',
      );
      return null;
    }
    return runWithWorkspace(context, async () => {
      const [models, providers] = await Promise.all([
        modelService.findAll(),
        providerService.findAll(),
      ]);
      return buildModelProvision(models, providers);
    });
  })();
  // 防止首个等待者尚未挂载 await 前短暂窗口出现未处理拒绝；等待方仍各自捕获。
  pending.catch(() => undefined);
  round.workspaceMemo.set(workspaceId, pending);
  return pending;
}

async function resolveProvisionForHost(
  host: PushTargetHost,
  round: PushRound,
): Promise<ModelProvision | null> {
  const cloudHostId = host._id ? String(host._id) : '';
  const workspaceId = host.resourceWorkspaceId ? String(host.resourceWorkspaceId) : '';
  if (!workspaceId) {
    logger.warn({ cloudHostId }, 'skip model provision push: missing resource workspace');
    return null;
  }
  return resolveProvisionForWorkspace(round, workspaceId, cloudHostId);
}

/**
 * 是否可对目标主机启用 `harness:models` 精简模式（D10）。
 *
 * 判定必须由服务端（平台开关 + 会话接入方式）给出，不能由容器只看主机环境变量：
 * - 平台灰度关闭（一键止损）→ 全量，保证文件通道回退仍维护全部 vendor；
 * - 该主机存在活跃会话，且**全部**会话都已走 `providers/*` 协议注入 → 精简（仅维护 zag）；
 * - 任一会话回退/不支持（file-sync/fallback）或尚无活跃会话 → 全量（安全优先）。
 *
 * `Session` 同样挂 `applyWorkspaceScope`，必须在无工作区上下文下按 controller 批量查询。
 */
async function preloadSessionsForRound(
  hosts: PushTargetHost[],
  round: PushRound,
): Promise<void> {
  if (config.providersSyncEnabled !== true) return;
  const controllerIds = [
    ...new Set(
      hosts
        .map((host) => (host.controllerId ? String(host.controllerId) : ''))
        .filter(Boolean),
    ),
  ];
  if (controllerIds.length === 0) return;
  try {
    const sessions = await runWithWorkspace(undefined, async () => {
      return (await Session.find({
        controllerId: { $in: controllerIds },
        status: { $ne: 'ended' },
        externalSessionId: { $nin: [null, ''] },
      } as unknown as Parameters<typeof Session.find>[0])
        .select('controllerId modelAccessMode')
        .lean()) as unknown as Array<{
        controllerId?: unknown;
        modelAccessMode?: string;
      }>;
    });
    for (const session of sessions) {
      const controllerId = session.controllerId ? String(session.controllerId) : '';
      if (!controllerId) continue;
      const entries = round.sessionsByController.get(controllerId) ?? [];
      entries.push({ modelAccessMode: session.modelAccessMode });
      round.sessionsByController.set(controllerId, entries);
    }
  } catch (err) {
    // 批量判定失败按全量模式（minimal=false）继续推送，避免模型变更整体丢失。
    round.sessionsByController.clear();
    round.sessionQueryFailed = true;
    logger.warn({ err }, 'load active sessions for model push failed');
  }
}

function resolveMinimalForHost(host: PushTargetHost, round: PushRound): boolean {
  if (config.providersSyncEnabled !== true) return false;
  if (round.sessionQueryFailed) return false;
  const controllerId = host.controllerId ? String(host.controllerId) : '';
  if (!controllerId) return false;
  const sessions = round.sessionsByController.get(controllerId) ?? [];
  if (sessions.length === 0) return false;
  return sessions.every((session) => session.modelAccessMode === 'protocol');
}

async function pushToHost(host: PushTargetHost, round: PushRound): Promise<void> {
  const cloudHostId = host._id ? String(host._id) : '';
  const containerId = host.containerId ? String(host.containerId) : '';
  if (!containerId) {
    logger.warn({ cloudHostId }, 'skip model provision push: missing containerId');
    return;
  }
  try {
    const provision = await resolveProvisionForHost(host, round);
    if (!provision) return;
    const minimal = resolveMinimalForHost(host, round);
    const result = await cloudControllerClient.pushHarnessModels(containerId, provision, minimal);
    if (!result.delivered) {
      logger.warn(
        { cloudHostId, containerId, delivered: result.delivered, reason: result.reason },
        'model provision not delivered',
      );
    }
  } catch (err) {
    // 单台失败只告警：不影响保存与其他云容器（D11）；共享 Promise 拒绝逐台捕获。
    logger.warn({ cloudHostId, containerId, err }, 'push model provision failed');
  }
}

async function runModelPushRound(hosts: PushTargetHost[]): Promise<void> {
  if (hosts.length === 0) return;
  const round = createPushRound();
  await preloadSessionsForRound(hosts, round);
  await runWithLimit(hosts, MODEL_PUSH_CONCURRENCY, (host) => pushToHost(host, round));
}

/** 简单并发闸门（保持原顺序，逐台隔离失败）。 */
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

const modelPushLock = new DistributedLock({ logger });

function lockOptions(): AcquireOrMarkPendingOptions {
  return {
    ttlMs: config.distributedLockTtlMs ?? 30_000,
    pendingTtlMs: config.modelRefreshPendingTtlMs ?? 300_000,
    renewIntervalMs: config.distributedLockRenewIntervalMs ?? 10_000,
  };
}

/** 进程内 single-flight 状态（同 tick 合并 + 轮次/释放中触发补跑；Redis 不可用时回退）。 */
type FlightPhase = 'idle' | 'acquiring' | 'merging' | 'running' | 'releasing';

interface LocalFlightState {
  running: boolean;
  phase: FlightPhase;
  pending: boolean;
}

function createFlightState(): LocalFlightState {
  return { running: false, phase: 'idle', pending: false };
}

const globalFlight = createFlightState();
const tenantFlights = new Map<string, LocalFlightState>();

async function runDistributedLoop(
  label: string,
  state: LocalFlightState,
  lockKey: string,
  pendingKey: string,
  runRound: () => Promise<void>,
): Promise<boolean> {
  const options = lockOptions();
  let handle: DistributedLockHandle | null = null;
  let retryAfterRelease = false;
  try {
    for (;;) {
      if (!handle) {
        let lockResult: Awaited<ReturnType<DistributedLock['tryAcquireOrMarkPending']>>;
        state.phase = 'acquiring';
        try {
          lockResult = await modelPushLock.tryAcquireOrMarkPending(lockKey, pendingKey, options);
        } catch (err) {
          if (err instanceof LockBackendUnavailableError) {
            logger.warn(
              { event: 'backend-unavailable', label, lockKey, err },
              'model push distributed lock backend unavailable',
            );
            logger.warn(
              { event: 'fallback-local', label, lockKey },
              'model push falling back to in-process single-flight',
            );
            await runFallbackLoop(label, state, runRound);
            return false;
          }
          throw err;
        }
        if (lockResult.status === 'MARKED_PENDING') {
          // 获取 await 期间到达的触发必须转为外层重试（由其再次竞争/标记 pending），绝不静默丢弃。
          return state.pending;
        }
        handle = lockResult.handle;
      }

      state.pending = false;
      state.phase = 'merging';
      await Promise.resolve();
      state.phase = 'running';
      try {
        await runRound();
      } catch (err) {
        logger.warn({ label, err }, 'model push round failed');
      }
      state.phase = 'releasing';

      if (state.pending) {
        state.pending = false;
        let markResult: Awaited<ReturnType<DistributedLock['tryAcquireOrMarkPending']>>;
        try {
          markResult = await modelPushLock.tryAcquireOrMarkPending(lockKey, pendingKey, options);
        } catch (err) {
          if (err instanceof LockBackendUnavailableError) {
            retryAfterRelease = true;
            break;
          }
          throw err;
        }
        if (markResult.status === 'ACQUIRED') {
          // 轮次中锁已丢失：Lua 获新锁并已启动续租，必须接管新 handle（绝不丢弃）。
          const previous = handle;
          handle = markResult.handle;
          previous.stopRenewal();
          continue;
        }
      }

      const release = await modelPushLock.releaseOrContinue(handle, pendingKey);
      if (release === 'CONTINUE') {
        continue;
      }
      if (release === 'LOST') {
        logger.warn({ event: 'lease-lost', label, lockKey }, 'model push lease lost');
      }
      handle.stopRenewal();
      handle = null;
      if (state.pending) {
        // 释放 await 期间到达的新触发：重新竞争锁并补跑一轮（不能丢弃）。
        state.pending = false;
        state.phase = 'acquiring';
        continue;
      }
      break;
    }
  } finally {
    if (handle) {
      handle.stopRenewal();
      await handle.release().catch(() => undefined);
    }
  }
  return retryAfterRelease;
}

async function runFallbackLoop(
  label: string,
  state: LocalFlightState,
  runRound: () => Promise<void>,
): Promise<void> {
  for (;;) {
    state.pending = false;
    state.phase = 'merging';
    await Promise.resolve();
    state.phase = 'running';
    try {
      await runRound();
    } catch (err) {
      logger.warn({ label, err }, 'model push fallback round failed');
    }
    state.phase = 'releasing';
    if (state.pending) {
      state.pending = false;
      continue;
    }
    break;
  }
}

async function runGlobalRefreshOnce(): Promise<void> {
  await pushModelProvisionForAllRunning();
  await invalidateAllAcpOptions();
  // providers/* 动态同步（global 变更）：与文件通道同轮次触发；best-effort，不阻塞 refresh 收敛
  void import('./providers-sync-push.js')
    .then(({ syncProvidersForAllRunning }) => syncProvidersForAllRunning())
    .catch((err) => logger.warn({ err }, 'global providers sync failed'));
}

/** 用户侧模型/供应商变更：按租户扇出全部 RUNNING 云容器（跨副本 single-flight，D2/D3）。 */
export async function pushModelProvisionForTenant(tenantId: string): Promise<void> {
  if (!tenantId) return;
  let state = tenantFlights.get(tenantId);
  if (!state) {
    state = createFlightState();
    tenantFlights.set(tenantId, state);
  }
  if (state.running) {
    if (state.phase !== 'merging') state.pending = true;
    return;
  }
  state.running = true;
  state.phase = 'acquiring';
  state.pending = false;
  let retry = false;
  try {
    const runTenantRound = async () => {
      const hosts = await listRunningHosts({ tenantId });
      await runModelPushRound(hosts);
    };
    retry = await runDistributedLoop(
      `tenant:${tenantId}`,
      state,
      `model-refresh:tenant:${tenantId}`,
      `agent-api:model-refresh:pending:tenant:${tenantId}`,
      runTenantRound,
    );
  } finally {
    state.running = false;
    state.phase = 'idle';
    if (state.pending) {
      state.pending = false;
      retry = true;
    }
    tenantFlights.delete(tenantId);
  }
  if (retry) {
    void pushModelProvisionForTenant(tenantId).catch((err) => {
      logger.warn({ err, tenantId }, 'tenant model push retry failed');
    });
  }
}

/** 全局（后台）模型变更：全量扇出全部 RUNNING 云容器。 */
export async function pushModelProvisionForAllRunning(): Promise<void> {
  const hosts = await listRunningHosts({});
  await runModelPushRound(hosts);
}

/**
 * 全局模型变更入口（admin-api → `POST /internal/model-config/refresh`）：
 * 全量 RUNNING 推送 + 全量 ACP 选项缓存失效；跨副本 Redis single-flight 防风暴。
 */
export async function applyGlobalModelRefresh(): Promise<void> {
  if (globalFlight.running) {
    if (globalFlight.phase !== 'merging') globalFlight.pending = true;
    return;
  }
  globalFlight.running = true;
  globalFlight.phase = 'acquiring';
  globalFlight.pending = false;
  let retry = false;
  try {
    retry = await runDistributedLoop(
      'global',
      globalFlight,
      'model-refresh:global',
      'agent-api:model-refresh:pending:global',
      runGlobalRefreshOnce,
    );
  } finally {
    globalFlight.running = false;
    globalFlight.phase = 'idle';
    if (globalFlight.pending) {
      globalFlight.pending = false;
      retry = true;
    }
  }
  if (retry) {
    void applyGlobalModelRefresh().catch((err) => {
      logger.warn({ err }, 'global model refresh retry failed');
    });
  }
}
