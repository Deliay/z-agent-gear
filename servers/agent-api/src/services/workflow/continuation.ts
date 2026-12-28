import { WorkflowInstance, type IWorkflowInstance } from '../../models/workflow-instance.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { legacyFindOneWorkingDirectory } from '../working-directory-compat.js';
import { GraphQLError } from 'graphql';
import { logger as rootLogger } from '../../observability/logger.js';
import { getAvailableServerTypes } from './capability.js';
import { actorFilter, assertWorkspaceWritable, getWorkspaceContext } from '../workspace-context.js';
import { resolveWorkingDirectoryDefaultBranch } from '../working-directory-default-branch.js';
import { createWorkflowWorktree, removeWorkflowWorktree } from './workflow-worktree.js';
import { invalidateWorkflowInstanceCache } from './instance.js';
import { workflowEngine, type LockedTransitionContext } from './engine.js';
import { workflowConcurrencyScheduler } from './workflow-concurrency-scheduler.js';
import { nodeSessionGate } from './node-session-gate.js';
import { epochMatchFilter, normalizeExecutionEpoch } from './execution-fence.js';
import { cancelSessionIdleWaiters } from '../session-idle-waiter.js';
import { resolveInstanceUnavailableReason, loadControllerStatus } from './unavailable.js';
import type { ResolvedWorktreeCommitter } from '../commit-settings-service.js';

const logger = rootLogger.child({ component: 'workflow-continuation' });

export interface NodeHarnessMapping {
  nodeId: string;
  acpServerType: string;
  /**
   * 接续后 Mode：缺省 = 同一 Harness 保留原值 / 切换 Harness 归一 null；
   * null 或空串 = 清空；非空 = trim 后覆盖（长度上限 128）
   */
  modeId?: string | null;
  /** 接续后 Model，三态语义同 modeId */
  modelId?: string | null;
}

/** Mode/Model 长度上限（trim 后） */
const MODE_MODEL_MAX_LENGTH = 128;

interface AgentConfigSnapshot {
  acpServerType: string;
  modeId?: string | null;
  modelId?: string | null;
  initNewWorktree?: boolean | null;
}

export interface ContinueWorkflowInstanceInput {
  controllerId: string;
  workingDirectoryId?: string;
  /** @deprecated 兼容别名：请使用 workingDirectoryId */
  workspaceId?: string;
  /** 缺省 true */
  createWorkflowWorktree?: boolean | null;
  harnessMappings: NodeHarnessMapping[];
}

export const CONTINUATION_MESSAGES = {
  notFound: '工作流实例不存在或无权限',
  deleted: '工作流实例已删除',
  finished: '工作流实例已完成，无需接续',
  available: '工作流实例当前可用，无需接续',
  workspaceInvalid: '工作目录不存在、无权限或不属于该控制器',
  mappingsNotExact: 'Harness 映射必须恰好覆盖全部未完成 AI 节点',
  mappingInvalidNode: (name: string) => `Harness 映射包含非 AI 或已完成节点：${name}`,
  harnessUnsupported: (type: string) => `控制器不支持该 Harness 类型: ${type}`,
  modeModelInvalid: 'Mode/Model 配置不合法（长度上限 128）',
  notGitRepo: '该工作目录不是 Git 仓库（未设置默认分支），无法创建 Worktree',
  concurrent: '实例已被并发接续或状态已变化，请刷新后重试',
  nodeFailedReason: '控制器不可用，工作流已接续到新环境，请重启节点继续执行',
} as const;

function isUnfinishedAiNode(node: { type?: string; status?: string }): boolean {
  return node.type === 'AI' && node.status !== 'DONE';
}

/**
 * Mode/Model 三态归一：
 * - `undefined`：保持缺省（由 resolveMappingAgentConfig 决定保留或清空）
 * - `null` / 空串 / 纯空白：清空为 null
 * - 非空字符串：trim 后覆盖，trim 后长度 > 128 拒绝
 */
function normalizeModeModelValue(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > MODE_MODEL_MAX_LENGTH) {
    throw new Error(CONTINUATION_MESSAGES.modeModelInvalid);
  }
  return trimmed;
}

/**
 * 解析单个映射最终落库的完整 agentConfig：
 * - 字段缺省且 Harness 未变 → 保留原值（含原值为 null）
 * - 字段缺省且切换了 Harness → 归一为 null（不残留上一 Harness 的 Mode/Model）
 * - 显式值 → 三态归一
 * - initNewWorktree 始终沿用原配置（默认 false），避免整组写入时丢失
 */
function resolveMappingAgentConfig(
  mapping: NodeHarnessMapping,
  original: AgentConfigSnapshot | null | undefined,
): Required<AgentConfigSnapshot> {
  const sameHarness = original?.acpServerType === mapping.acpServerType;
  const modeId =
    mapping.modeId === undefined
      ? (sameHarness ? (original?.modeId ?? null) : null)
      : normalizeModeModelValue(mapping.modeId);
  const modelId =
    mapping.modelId === undefined
      ? (sameHarness ? (original?.modelId ?? null) : null)
      : normalizeModeModelValue(mapping.modelId);
  return {
    acpServerType: mapping.acpServerType,
    modeId: modeId ?? null,
    modelId: modelId ?? null,
    initNewWorktree: original?.initNewWorktree ?? false,
  };
}

/**
 * legacy 实例（`nodes[].agentConfig` 为空）回退：按 `configuredWorkflowId` + `nodeKey`
 * 读取已配置工作流同节点配置（对齐 instance.ts 的 backfillSnapshotFromConfigured 口径）。
 * 回退不到时返回 null，由调用侧使用默认值，不阻断接续。
 */
async function loadLegacyAgentConfigs(
  instance: { configuredWorkflowId?: unknown; nodes: Array<{ nodeId: string; nodeKey?: string; type?: string; status?: string; agentConfig?: unknown }> },
): Promise<Map<string, AgentConfigSnapshot>> {
  const result = new Map<string, AgentConfigSnapshot>();
  const missing = instance.nodes.filter(
    (node) => isUnfinishedAiNode(node) && !node.agentConfig,
  );
  if (missing.length === 0) return result;

  const byNodeKey = new Map<string, AgentConfigSnapshot>();
  if (instance.configuredWorkflowId) {
    const configured = await ConfiguredWorkflow.findById(String(instance.configuredWorkflowId)).lean();
    const nodes = (configured?.nodes ?? []) as Array<{ nodeKey: string; agentConfig?: AgentConfigSnapshot | null }>;
    for (const node of nodes) {
      if (node.agentConfig?.acpServerType) byNodeKey.set(node.nodeKey, node.agentConfig);
    }
  }

  for (const node of missing) {
    const fallback = node.nodeKey ? byNodeKey.get(node.nodeKey) : undefined;
    if (fallback) result.set(node.nodeId, fallback);
  }
  return result;
}

/** 从实例快照还原 Worktree 提交人（换绑不换身份；两者皆空 = 不下发，沿用容器级 bot） */
function resolveCommitterSnapshot(instance: {
  worktreeCommitterName?: string | null;
  worktreeCommitterEmail?: string | null;
  worktreeCoAuthorName?: string | null;
  worktreeCoAuthorEmail?: string | null;
}): ResolvedWorktreeCommitter | null {
  if (!instance.worktreeCommitterName || !instance.worktreeCommitterEmail) return null;
  const committer: ResolvedWorktreeCommitter = {
    name: instance.worktreeCommitterName,
    email: instance.worktreeCommitterEmail,
  };
  if (instance.worktreeCoAuthorName && instance.worktreeCoAuthorEmail) {
    committer.coAuthorName = instance.worktreeCoAuthorName;
    committer.coAuthorEmail = instance.worktreeCoAuthorEmail;
  }
  return committer;
}

/**
 * 已实例化工作流接续：
 * 校验（状态门/不可用门/目标控制器与工作区/逐节点映射恰好覆盖）→ 可选创建新 Worktree →
 * 字段级 CAS 换绑（含 Harness 逐节点改写、清未完成节点 sessionId、追加接续历史）→
 * RUNNING/REWORK AI 节点经引擎收敛 FAILED(CONTROLLER_UNAVAILABLE) → 缓存失效。
 *
 * 任一前置校验失败即整体拒绝，实例零改动。全程持有实例转移锁，避免与进行中的 engine.transition 并发覆盖写。
 */
export async function continueWorkflowInstance(
  userId: string,
  instanceId: string,
  input: ContinueWorkflowInstanceInput,
): Promise<IWorkflowInstance> {
  assertWorkspaceWritable(getWorkspaceContext());
  return workflowEngine.withInstanceLock(instanceId, (ctx) =>
    continueWorkflowInstanceLocked(userId, instanceId, input, ctx),
  );
}

/** 接续主流程（调用方已持有实例锁；状态收敛使用 ctx.transition 避免重复取锁） */
async function continueWorkflowInstanceLocked(
  userId: string,
  instanceId: string,
  input: ContinueWorkflowInstanceInput,
  ctx: LockedTransitionContext,
): Promise<IWorkflowInstance> {
  // 1. 读取与状态门（不过滤 deletedAt，区分「不存在」与「已删除」）
  const instance = await WorkflowInstance.findOne({ _id: instanceId, ...actorFilter(userId) }).lean();
  if (!instance) {
    throw new Error(CONTINUATION_MESSAGES.notFound);
  }
  if (instance.deletedAt) {
    throw new Error(CONTINUATION_MESSAGES.deleted);
  }
  if (instance.finishedAt) {
    throw new Error(CONTINUATION_MESSAGES.finished);
  }

  // 2. 不可用门：当前实例必须不可用，否则无需接续
  const unavailableReason = await resolveInstanceUnavailableReason(instance, loadControllerStatus);
  if (!unavailableReason) {
    throw new Error(CONTINUATION_MESSAGES.available);
  }

  // 3. 目标控制器：归属 + 在线 + 能力清单（一站式校验，离线/不归属文案原样冒泡）
  const availableServerTypes = await getAvailableServerTypes(input.controllerId, userId);

  const workingDirectoryId = input.workingDirectoryId ?? input.workspaceId;
  if (!workingDirectoryId) {
    throw new GraphQLError('Provide workingDirectoryId or workspaceId', {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }
  // 4. 目标工作目录：必须归属目标控制器（工作目录跟随控制器可见性，团队成员可复用）
  const wdQuery = getWorkspaceContext()
    ? { _id: workingDirectoryId, controllerId: input.controllerId }
    : { _id: workingDirectoryId, userId, controllerId: input.controllerId };
  const workspace = ((await WorkingDirectory.findOne(wdQuery).lean()) ??
    (await legacyFindOneWorkingDirectory(wdQuery as Record<string, unknown>))) as Record<string, unknown> | null;
  if (!workspace) {
    throw new Error(CONTINUATION_MESSAGES.workspaceInvalid);
  }
  // 兼容窗口：旧实例/旧代码可能只更新旧集合的 defaultBranch
  if (!workspace.defaultBranch) {
    const legacy = await legacyFindOneWorkingDirectory({ _id: workingDirectoryId });
    if (legacy?.defaultBranch) workspace.defaultBranch = legacy.defaultBranch;
  }

  // 5. Harness 映射校验：恰好覆盖全部未完成 AI 节点 + 逐一能力校验
  const nodeById = new Map(instance.nodes.map((node) => [node.nodeId, node]));
  const unfinishedAiNodes = instance.nodes.filter(isUnfinishedAiNode);
  const unfinishedIds = new Set(unfinishedAiNodes.map((node) => node.nodeId));
  const mappings = input.harnessMappings ?? [];
  const mappingIds = new Set(mappings.map((mapping) => mapping.nodeId));

  if (mappingIds.size !== mappings.length) {
    throw new Error(CONTINUATION_MESSAGES.mappingsNotExact);
  }
  for (const mapping of mappings) {
    if (unfinishedIds.has(mapping.nodeId)) continue;
    const node = nodeById.get(mapping.nodeId);
    // 命中实例内非 AI / 已完成节点：语义明确的拒绝文案；未知 nodeId 归入「必须恰好覆盖」
    if (node) {
      throw new Error(CONTINUATION_MESSAGES.mappingInvalidNode(node.name));
    }
    throw new Error(CONTINUATION_MESSAGES.mappingsNotExact);
  }
  if (mappingIds.size !== unfinishedIds.size) {
    throw new Error(CONTINUATION_MESSAGES.mappingsNotExact);
  }
  for (const mapping of mappings) {
    if (!availableServerTypes.includes(mapping.acpServerType)) {
      throw new Error(CONTINUATION_MESSAGES.harnessUnsupported(mapping.acpServerType));
    }
  }

  // 5.1 Mode/Model 三态归一 + legacy 回退（纯读），先于任何写入/Worktree 创建
  const legacyAgentConfigs = await loadLegacyAgentConfigs(instance);
  const resolvedConfigs = new Map<string, Required<AgentConfigSnapshot>>();
  let hasModeModelOverride = false;
  for (const mapping of mappings) {
    if (mapping.modeId !== undefined || mapping.modelId !== undefined) hasModeModelOverride = true;
    const node = nodeById.get(mapping.nodeId)!;
    const original = (node.agentConfig ?? legacyAgentConfigs.get(mapping.nodeId) ?? null) as AgentConfigSnapshot | null;
    resolvedConfigs.set(mapping.nodeId, resolveMappingAgentConfig(mapping, original));
  }

  // 6. Worktree 决策：默认创建；非 Git 工作区（缺默认分支）先回填尝试，仍缺失则拒绝
  const createWorktree = input.createWorkflowWorktree ?? true;
  if (createWorktree && !workspace.defaultBranch) {
    const resolved = await resolveWorkingDirectoryDefaultBranch({
      userId,
      controllerId: input.controllerId,
      workingDirectoryId,
    });
    if (!resolved) {
      throw new Error(CONTINUATION_MESSAGES.notGitRepo);
    }
    workspace.defaultBranch = resolved;
  }

  // 7. 创建新 Worktree（提交人快照沿用实例既有快照，换绑不换身份）
  let created: { path: string; branch: string } | null = null;
  if (createWorktree && workspace.defaultBranch) {
    created = await createWorkflowWorktree(
      input.controllerId,
      {
        _id: String(workspace._id),
        name: String(workspace.name),
        path: String(workspace.path),
        defaultBranch: String(workspace.defaultBranch),
      },
      instance.name,
      resolveCommitterSnapshot(instance),
    );
  }

  // 8. 字段级 CAS 换绑（controllerId 旧值防并发重复接续）
  const oldControllerId = instance.controllerId ? String(instance.controllerId) : null;
  const oldQueueControllerId = instance.queueControllerId ? String(instance.queueControllerId) : null;
  const unfinishedNodes = (instance.nodes ?? []).filter((node) => node.status !== 'DONE');
  const unfinishedNodeIds = unfinishedNodes.map((node) => node.nodeId).sort();
  const set: Record<string, unknown> = {
    controllerId: input.controllerId,
    workingDirectoryId,
    workspaceId: workingDirectoryId,
    workflowWorktreePath: created?.path ?? null,
    workflowWorktreeBranch: created?.branch ?? null,
    // 清理旧控制器槽位/队列/预约租约（换绑后按目标控制器重新调度）
    concurrencySlotHeld: false,
    concurrencySlotAcquiredAt: null,
    queueControllerId: null,
    queueSeq: null,
    queueQueuedAt: null,
    queueClaimedAt: null,
    queueClaimExpiresAt: null,
    queueClaimToken: null,
  };
  const arrayFilters: Record<string, unknown>[] = [];
  unfinishedNodes.forEach((node, index) => {
    const ident = `u${index}`;
    arrayFilters.push({ [`${ident}.nodeId`]: node.nodeId });
    set[`nodes.$[${ident}].sessionId`] = null;
    set[`nodes.$[${ident}].retryPhase`] = null;
    set[`nodes.$[${ident}].nextRetryAt`] = null;
    set[`nodes.$[${ident}].retryDeadlineAt`] = null;
    set[`nodes.$[${ident}].retryTrigger`] = null;
    set[`nodes.$[${ident}].executionEpoch`] = normalizeExecutionEpoch(node) + 1;
    if (isUnfinishedAiNode(node) && resolvedConfigs.has(node.nodeId)) {
      set[`nodes.$[${ident}].agentConfig`] = resolvedConfigs.get(node.nodeId);
    }
  });
  const nodeConditions = unfinishedNodes.map((node) => ({
    nodes: {
      $elemMatch: {
        nodeId: node.nodeId,
        executionEpoch: epochMatchFilter(normalizeExecutionEpoch(node)),
      },
    },
  }));
  const oldSessionIds = unfinishedNodes
    .map((node) => (node.sessionId ? String(node.sessionId) : null))
    .filter((id): id is string => Boolean(id));

  const applyContinuationUpdate = async () => {
    const filter: Record<string, unknown> = {
      _id: instanceId,
      deletedAt: null,
      finishedAt: null,
      controllerId: instance.controllerId,
    };
    if (nodeConditions.length > 0) filter.$and = nodeConditions;
    return WorkflowInstance.updateOne(
      filter,
      {
        $set: set,
        $push: {
          continuationHistory: {
            fromControllerId: instance.controllerId,
            fromWorkingDirectoryId: instance.workingDirectoryId ?? instance.workspaceId,
            fromWorkspaceId: instance.workingDirectoryId ?? instance.workspaceId,
            toControllerId: input.controllerId,
            toWorkingDirectoryId: workingDirectoryId,
            toWorkspaceId: workingDirectoryId,
            at: new Date(),
          },
        },
      },
      { arrayFilters },
    );
  };

  const withNodeGates = async <T>(index: number, task: () => Promise<T>): Promise<T> => {
    if (index >= unfinishedNodeIds.length) return task();
    return nodeSessionGate.runExclusive(instanceId, unfinishedNodeIds[index], () =>
      withNodeGates(index + 1, task),
    );
  };

  const result = await withNodeGates(0, applyContinuationUpdate);

  if (result.modifiedCount === 0) {
    // 回滚本次新建的 Worktree（失败仅告警，不改变拒绝结果）
    if (created) {
      try {
        await removeWorkflowWorktree(input.controllerId, String(workspace.path), created.path, created.branch);
      } catch (err) {
        logger.warn(
          { event: 'continuation-rollback-worktree-failed', instanceId, err },
          'rollback continuation worktree failed',
        );
      }
    }
    throw new Error(CONTINUATION_MESSAGES.concurrent);
  }

  // 持久化成功后取消旧会话等待器（旧等待器立即 cancelled 释放 scheduler 节点锁）
  for (const oldSessionId of oldSessionIds) {
    cancelSessionIdleWaiters({ sessionId: oldSessionId });
  }

  logger.debug(
    { event: 'continuation-harness-config-resolved', instanceId, nodeCount: mappings.length, hasModeModelOverride },
    'workflow continuation harness config resolved',
  );

  // 8.1 唤醒旧控制器释放原队列位/补位（异步不阻塞换绑）
  workflowConcurrencyScheduler.wake(oldControllerId);
  if (oldQueueControllerId && oldQueueControllerId !== oldControllerId) {
    workflowConcurrencyScheduler.wake(oldQueueControllerId);
  }

  // 9. RUNNING/REWORK 的 AI 节点会话已随原控制器死亡：经引擎收敛为 FAILED（单节点失败仅告警）
  for (const node of instance.nodes) {
    if (node.type !== 'AI') continue;
    if (node.status !== 'RUNNING' && node.status !== 'REWORK') continue;
    try {
      await ctx.transition(node.nodeId, 'fail', {
        reason: CONTINUATION_MESSAGES.nodeFailedReason,
        source: 'CONTROLLER_UNAVAILABLE',
      });
    } catch (err) {
      logger.warn(
        { event: 'continuation-fail-node-failed', instanceId, nodeId: node.nodeId, err },
        'mark node failed after continuation failed',
      );
    }
  }

  // 9.1 根进程域接续换绑：尽力释放旧控制器域并记录 staleBindings（失败不阻断接续）
  const scopeDoc = instance as unknown as {
    resourceScopeId?: unknown;
    resourceScopeRelation?: string | null;
    isolationMode?: string | null;
  };
  if (
    scopeDoc.resourceScopeId &&
    scopeDoc.resourceScopeRelation === 'OWNED' &&
    scopeDoc.isolationMode === 'SUB_WORKER'
  ) {
    try {
      const { resourceScopeService } = await import('../resource-scope/service.js');
      await resourceScopeService.handleContinuation(
        scopeDoc,
        String(instance.controllerId),
        input.controllerId,
      );
    } catch (err) {
      logger.warn(
        { event: 'continuation-scope-release-failed', instanceId, err },
        'resource scope continuation handling failed',
      );
    }
  }

  // 9.2 剩余 QUEUED 节点在目标控制器按规则重新挂队列尾部（保留意图与返工上下文，不重复计数）
  const hasQueuedNodes = (instance.nodes ?? []).some((node) => node.status === 'QUEUED');
  if (hasQueuedNodes) {
    try {
      await workflowConcurrencyScheduler.rehangQueuedInstance(instanceId, input.controllerId);
    } catch (err) {
      logger.warn(
        { event: 'continuation-requeue-failed', instanceId, targetControllerId: input.controllerId, err },
        'rehang queued nodes on target controller failed',
      );
    }
  }

  // 10. 缓存失效并返回更新后实例
  await invalidateWorkflowInstanceCache(instanceId);
  const updated = await WorkflowInstance.findById(instanceId).lean();
  if (!updated) {
    throw new Error(CONTINUATION_MESSAGES.notFound);
  }
  return updated as unknown as IWorkflowInstance;
}
