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

/** 用户侧模型/供应商变更：按租户扇出全部 RUNNING 云容器（D2）。 */
export async function pushModelProvisionForTenant(tenantId: string): Promise<void> {
  if (!tenantId) return;
  const hosts = await listRunningHosts({ tenantId });
  await runModelPushRound(hosts);
}

/** 全局（后台）模型变更：全量扇出全部 RUNNING 云容器。 */
export async function pushModelProvisionForAllRunning(): Promise<void> {
  const hosts = await listRunningHosts({});
  await runModelPushRound(hosts);
}

async function runGlobalRefreshOnce(): Promise<void> {
  await pushModelProvisionForAllRunning();
  await invalidateAllAcpOptions();
  // providers/* 动态同步（global 变更）：与文件通道同轮次触发；best-effort，不阻塞 refresh 收敛
  void import('./providers-sync-push.js')
    .then(({ syncProvidersForAllRunning }) => syncProvidersForAllRunning())
    .catch((err) => logger.warn({ err }, 'global providers sync failed'));
}

/** 进程内 single-flight：进行中合并；结束后若期间有新触发则补跑一轮（D3）。 */
let globalRefreshRunning = false;
let globalRefreshPending = false;
/** 当前轮是否已真正开始执行（同一 tick 内到达的并发触发只合并，不额外补跑）。 */
let globalRefreshStarted = false;

/**
 * 全局模型变更入口（admin-api → `POST /internal/model-config/refresh`）：
 * 全量 RUNNING 推送 + 全量 ACP 选项缓存失效，single-flight 防 batch/import 风暴。
 */
export async function applyGlobalModelRefresh(): Promise<void> {
  if (globalRefreshRunning) {
    // 同一 tick 内的并发触发视为一次；轮次已开始后再到达的触发需在结束后补跑一轮。
    if (globalRefreshStarted) globalRefreshPending = true;
    return;
  }
  globalRefreshRunning = true;
  globalRefreshStarted = false;
  try {
    let again = true;
    while (again) {
      globalRefreshPending = false;
      globalRefreshStarted = false;
      // 让出一次微任务：把同一 tick 内的并发触发合并进本轮，避免批量变更产生额外轮次。
      await Promise.resolve();
      globalRefreshStarted = true;
      try {
        await runGlobalRefreshOnce();
      } catch (err) {
        logger.warn({ err }, 'global model refresh failed');
      }
      again = globalRefreshPending;
    }
  } finally {
    globalRefreshRunning = false;
    globalRefreshStarted = false;
    // 临界区兜底：循环退出与新触发之间的窗口也必须补跑一轮。
    const pending = globalRefreshPending;
    globalRefreshPending = false;
    if (pending) {
      void applyGlobalModelRefresh().catch((err) => {
        logger.warn({ err }, 'global model refresh failed');
      });
    }
  }
}
