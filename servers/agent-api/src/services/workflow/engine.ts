import { AsyncLocalStorage } from 'node:async_hooks';
import mongoose from 'mongoose';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { KeyedMutex } from '../keyed-mutex.js';
import { cancelSessionIdleWaiters } from '../session-idle-waiter.js';
import { artifactKey, getArtifactKeys, removeKey, addRejectRecord, putValue } from './blackboard.js';
import {
  advanceExecutionEpoch,
  epochMatchFilter,
  evaluateNodeFence,
  normalizeExecutionEpoch,
  normalizeSessionId,
  type AbandonReason,
  type FenceExpectation,
} from './execution-fence.js';
import { nodeSessionGate } from './node-session-gate.js';
import { getWorkspaceContext, runWithWorkspace } from '../workspace-context.js';
import {
  clearNodeQueueFields,
  hasActiveControlledNode,
  hasQueuedNode,
  isControlledNode,
  isQueueEligibleNode,
  resolveRestartTargetStatus,
} from './concurrency-rules.js';
import {
  workflowConcurrencyScheduler,
  type QueueIntent,
  type QueueReworkContext,
  type QueueTargetStatus,
} from './workflow-concurrency-scheduler.js';

/** 引擎可操作的最小节点结构（Mongoose 文档或测试 mock 均可满足） */
export interface WorkflowNodeDoc {
  nodeId: string;
  nodeKey: string;
  type: string;
  name: string;
  description?: string | null;
  stage: string;
  status: string;
  dependsOn: string[];
  sessionId?: unknown;
  createdAt?: Date;
  startedAt?: Date;
  reworkedAt?: Date;
  reworkCount: number;
  /** 当前中断 episode 已排期的自动重试次数（0~10） */
  retryCount?: number;
  /** 下一次重试计划时间；null = 已发送/未排期 */
  nextRetryAt?: Date | null;
  /** SCHEDULED（已排期待执行）/ RECONNECTING（已占位，close→resume→等待空闲中） */
  retryPhase?: string | null;
  /** RECONNECTING 的空闲等待截止 */
  retryDeadlineAt?: Date | null;
  /** ENDED / IDLED：决定重发哪条提示词 */
  retryTrigger?: string | null;
  /** 节点执行代次：单调递增整数，缺失按 0 归一；不暴露 GraphQL */
  executionEpoch?: number;
  rejectInfo?: { reason: string; fromNodeId?: string | null; at: Date } | null;
  failInfo?: { reason: string; source: string; at: Date } | null;
  agentConfig?: {
    acpServerType: string;
    modeId?: string | null;
    modelId?: string | null;
    initNewWorktree: boolean;
  } | null;
  /** 进入 QUEUED 的时间；出队/失败/删除后清空 */
  queuedAt?: Date | null;
  /** 恢复意图：START / REWORK / RESUME / RESTART */
  queueIntent?: QueueIntent | string | null;
  /** 出队后目标态：RUNNING / REWORK */
  queueTargetStatus?: QueueTargetStatus | string | null;
  /** 返工入队上下文 */
  queueReworkReason?: string | null;
  queueReworkFromNodeId?: string | null;
  /** 首个人类节点 Issue 上下文预填（complete/completeRework 同次转移清空） */
  prefilledInput?: string | null;
}

/** 引擎可操作的最小实例结构 */
export interface WorkflowInstanceDoc {
  _id: { toString(): string };
  userId: { toString(): string };
  controllerId: { toString(): string };
  workspaceId: { toString(): string };
  /** 租户工作区 id（多租户二期；引擎建节点会话继承，显式传值绕过 ALS） */
  resourceWorkspaceId?: { toString(): string } | null;
  /** 资源进程域绑定（节点会话继承；普通共享/历史数据可缺省/null） */
  resourceScopeId?: { toString(): string } | null;
  resourceScopeRelation?: string | null;
  isolationMode?: string | null;
  configuredWorkflowId: { toString(): string };
  name: string;
  nodes: WorkflowNodeDoc[];
  currentNodeNames: string[];
  blackboard: Map<string, string>;
  blackboardTrash: Map<string, string>;
  blackboardUpdatedAt: Map<string, Date>;
  /** 工作流级追加提示词（key 去重，同 key 只插入一次） */
  additionalPrompts?: Map<string, string> | Record<string, string> | null;
  /** 软删除标记（删除实例时置为删除时间；非空则拒绝一切转移） */
  deletedAt?: Date | null;
  /** 归档标记（归档即解除 PR 联动） */
  archivedAt?: Date | null;
  /** 最后执行过的节点（实例对外状态展示；引擎每次转移按时间序更新，级联末位为准） */
  lastNodeName?: string | null;
  lastNodeStatus?: string | null;
  /** 工作流 Worktree 路径（createWorkflowWorktree=true 且 Git 工作区时存在） */
  workflowWorktreePath?: string | null;
  /** 工作流 Worktree 分支名（createWorkflowWorktree=true 且 Git 工作区时存在） */
  workflowWorktreeBranch?: string | null;
  /** 工作流完成时间（全部节点 DONE 时由引擎一次性写入） */
  finishedAt?: Date | null;
  /** 控制器并发槽位与 FIFO 队列字段（存量缺失视为 false/null） */
  concurrencySlotHeld?: boolean | null;
  concurrencySlotAcquiredAt?: Date | null;
  queueControllerId?: unknown;
  queueSeq?: number | null;
  queueQueuedAt?: Date | null;
  queueClaimedAt?: Date | null;
  queueClaimExpiresAt?: Date | null;
  queueClaimToken?: string | null;
  save(): Promise<unknown>;
}

export type WorkflowEvent =
  | 'start'
  | 'complete'
  | 'reject'
  | 'rework'
  | 'completeRework'
  | 'resume'
  | 'fail'
  | 'resumeFailed'
  | 'restart'
  /** 中断自动重试 10 次用尽：RUNNING/REWORK → RETRY_FAILED，阻断流程等待人工介入 */
  | 'retryExhausted';

export interface TransitionPayload {
  /** reject：打回原因 */
  reason?: string;
  /** reject/rework：发起打回的节点 nodeId */
  fromNodeId?: string | null;
  /** reject：限定返工的直接上游 nodeId 列表（默认全部直接上游） */
  targetNodeIds?: string[];
  /** complete/completeRework：产物列表，写入黑板 */
  artifacts?: { title: string; value: string }[];
  /** fail：失败来源（SESSION_STUCK=提醒后仍停止 / LLM_REPORTED=LLM 主动标记 / CONTROLLER_UNAVAILABLE=接续收敛 / MANUAL=人工立即失败） */
  source?: string;
  /** restart：可选的新 Agent 配置 */
  agentConfig?: {
    acpServerType: string;
    modeId?: string | null;
    modelId?: string | null;
    initNewWorktree: boolean;
  } | null;
  /** restart 阶段一透传给 onNodeRestart / onNodeRestartRetire 的旧会话与新代次 */
  retiredSessionId?: string | null;
  newExecutionEpoch?: number;
}

/** 条件转移（retryExhausted / 事件驱动 fail）的预期围栏快照 */
export interface FencedRetryPayload {
  expectedEpoch: number;
  expectedSessionId: string | null;
}

/** 一次 transition（含级联）后状态发生变化的最小变更项 */
export interface NodeTransitionChange {
  /** 指向 `instance.nodes` 内同一子文档引用（读到最终状态） */
  node: WorkflowNodeDoc;
  /** 使该节点落到最终状态的转移事件（级联节点用其级联事件） */
  event: WorkflowEvent;
}

/** 实例锁内的受限转移上下文（已持锁，调用 transition 不再取锁） */
export interface LockedTransitionContext {
  transition(nodeId: string, event: WorkflowEvent, payload?: TransitionPayload): Promise<WorkflowNodeDoc>;
}

/**
 * 引擎副作用 hook（由 Orchestrator 注册，引擎不直接 import Orchestrator，避免循环依赖）。
 * - onNodeStart：AI 节点 READY→RUNNING 前拉起会话
 * - onNodeRework：节点进入 REWORK（resume 原会话并发送打回原因）
 * - onNodeResume：REJECT→RUNNING（通知其重新获取产物）
 * - onNodeDone：节点 DONE 后结束本会话（在下游 start 之后调用）
 * - onNodeRestart：重启节点（可携带新 agentConfig 更新节点快照）
 * - onNodesTransitioned：一次 transition（含级联）最终 save 后调用一次（状态同步投影用）
 */
export interface EngineHooks {
  onNodeStart?(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc): Promise<void>;
  onNodeRework?(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc, payload: TransitionPayload): Promise<void>;
  onNodeResume?(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc): Promise<void>;
  onNodeDone?(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc): Promise<void>;
  onNodeRestart?(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    payload: TransitionPayload & { retiredSessionId?: string | null; newExecutionEpoch?: number },
  ): Promise<void>;
  /** 排队重启阶段一后仅关闭旧会话（不创建新会话） */
  onNodeRestartRetire?(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    payload: { retiredSessionId?: string | null; newExecutionEpoch: number; agentConfig?: TransitionPayload['agentConfig'] },
  ): Promise<void>;
  /**
   * 一次 transition 在落库前失败时，本次新建但未被 DB 引用的会话（best-effort 关闭，防孤儿会话）。
   * 实现方不得抛出。
   */
  onNodeSessionOrphaned?(instance: WorkflowInstanceDoc, sessionIds: string[]): Promise<void>;
  /** 实现方不得阻塞、不得抛出；GitHub I/O 不得进入转移锁 */
  onNodesTransitioned?(
    instance: WorkflowInstanceDoc,
    changes: NodeTransitionChange[],
  ): Promise<void> | void;
  onWorkflowFinished?(instance: WorkflowInstanceDoc): Promise<void>;
}

/** 显式状态转移表（event → 允许的源状态 → 目标状态） */
const TRANSITIONS: Record<WorkflowEvent, { from: string[]; to: string }> = {
  start: { from: ['INITIALIZING', 'READY'], to: 'READY' },
  complete: { from: ['RUNNING'], to: 'DONE' },
  // 返工中（REWORK）也允许再次打回：a→b→c 中 c 打回 b 后，b 可继续打回 a
  reject: { from: ['RUNNING', 'REWORK'], to: 'REJECT' },
  rework: { from: ['READY', 'RUNNING', 'DONE'], to: 'REWORK' },
  completeRework: { from: ['REWORK'], to: 'DONE' },
  resume: { from: ['REJECT'], to: 'RUNNING' },
  fail: { from: ['RUNNING', 'REWORK'], to: 'FAILED' },
  resumeFailed: { from: ['FAILED', 'RETRY_FAILED'], to: 'RUNNING' },
  // 重启节点：会话失败/卡住时人工触发，关闭旧会话并拉起全新会话重试
  restart: { from: ['RUNNING', 'REWORK', 'FAILED', 'RETRY_FAILED'], to: 'RUNNING' },
  // 中断自动重试次数用尽：人工介入前阻断流程
  retryExhausted: { from: ['RUNNING', 'REWORK'], to: 'RETRY_FAILED' },
};

const EVENT_LABEL: Record<WorkflowEvent, string> = {
  start: '启动',
  complete: '完成',
  reject: '打回',
  rework: '返工',
  completeRework: '返工完成',
  resume: '复工',
  fail: '标记失败',
  resumeFailed: '恢复运行',
  restart: '重启节点',
  retryExhausted: '重试失败',
};

/** 领域层实例锁：事件回调、GraphQL、MCP 与兜底流转共用同一把锁 */
const transitionMutex = new KeyedMutex();

interface PendingEffects {
  controllerIds: Set<string>;
  siblingDrainIds: Set<string>;
}

const logger = rootLogger.child({ component: 'workflow-engine' });

const pendingEffectsStorage = new AsyncLocalStorage<PendingEffects>();
const nodeGateHeldStorage = new AsyncLocalStorage<ReadonlySet<string>>();
const ENGINE_FENCE_RETRY_MAX = 3;

/** 节点级条件保存跟踪字段（不包含不可变模板字段） */
const NODE_FENCE_FIELDS = [
  'status',
  'sessionId',
  'executionEpoch',
  'retryCount',
  'nextRetryAt',
  'retryPhase',
  'retryDeadlineAt',
  'retryTrigger',
  'rejectInfo',
  'failInfo',
  'startedAt',
  'reworkedAt',
  'reworkCount',
  'queuedAt',
  'queueIntent',
  'queueTargetStatus',
  'queueReworkReason',
  'queueReworkFromNodeId',
  'agentConfig',
  'prefilledInput',
] as const;

const TOP_LEVEL_SIMPLE_FIELDS = [
  'currentNodeNames',
  'lastNodeName',
  'lastNodeStatus',
  'finishedAt',
  'concurrencySlotHeld',
  'concurrencySlotAcquiredAt',
  'queueControllerId',
  'queueSeq',
  'queueQueuedAt',
  'queueClaimedAt',
  'queueClaimExpiresAt',
  'queueClaimToken',
] as const;

const TOP_LEVEL_MAP_FIELDS = [
  'blackboard',
  'blackboardTrash',
  'blackboardUpdatedAt',
] as const;


export interface InstanceFenceSnapshot {
  instanceId: string;
  nodeEpochs: Map<string, number>;
  nodeFields: Map<string, Record<string, unknown>>;
  topLevel: Record<string, unknown>;
  mapEntries: {
    blackboard: Map<string, unknown>;
    blackboardTrash: Map<string, unknown>;
    blackboardUpdatedAt: Map<string, unknown>;
  };
}

export interface SaveFenceChanges {
  nodeIds?: string[];
  topLevel?: string[];
  nodeConditions?: Record<string, Record<string, unknown>>;
}

export class FenceConflictError extends Error {
  constructor(message = 'workflow instance fence conflict') {
    super(message);
    this.name = 'FenceConflictError';
  }
}

function isSessionCommandFencedError(err: unknown): boolean {
  return (
    err instanceof Error &&
    err.name === 'SessionCommandFencedError' &&
    typeof (err as { reason?: unknown }).reason === 'string'
  );
}

class FencedTransitionRejectedError extends Error {
  readonly reason: AbandonReason;
  constructor(reason: AbandonReason) {
    super(`fenced transition rejected: ${reason}`);
    this.name = 'FencedTransitionRejectedError';
    this.reason = reason;
  }
}

function normalizeComparable(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return `date:${value.getTime()}`;
  if (Array.isArray(value)) return value.map(normalizeComparable);
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown> & {
      toHexString?: () => string;
      toObject?: () => unknown;
    };
    if (typeof obj.toHexString === 'function') return `oid:${obj.toString()}`;
    if (value instanceof Map) {
      return Object.fromEntries(
        [...value.entries()]
          .sort(([a], [b]) => String(a).localeCompare(String(b)))
          .map(([k, val]) => [String(k), normalizeComparable(val)]),
      );
    }
    if (obj._bsontype === 'ObjectId' && typeof obj.toHexString === 'function') {
      return `oid:${obj.toString()}`;
    }
    if (typeof obj.toObject === 'function') return normalizeComparable(obj.toObject());
    const keys = Object.keys(obj).sort();
    return Object.fromEntries(keys.map((key) => [key, normalizeComparable(obj[key])]));
  }
  return value;
}

function toWriteValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(toWriteValue);
  if (value instanceof Map) return Object.fromEntries(value.entries());
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown> & { toObject?: () => unknown; toHexString?: () => string };
    if (typeof obj.toHexString === 'function' || obj._bsontype === 'ObjectId') return value;
    if (typeof obj.toObject === 'function') return obj.toObject();
    return { ...(value as Record<string, unknown>) };
  }
  return value;
}

function readMapEntries(value: unknown): Map<string, unknown> {
  const result = new Map<string, unknown>();
  if (!value) return result;
  if (value instanceof Map) {
    for (const [k, v] of value.entries()) result.set(String(k), v);
    return result;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) result.set(k, v);
  }
  return result;
}

function mapPathSegment(key: string): string {
  return key.replace(/\./g, '%2E').replace(/\$/g, '%24');
}

function nodeFieldWriteValue(node: WorkflowNodeDoc, field: (typeof NODE_FENCE_FIELDS)[number]): unknown {
  switch (field) {
    case 'executionEpoch':
      return normalizeExecutionEpoch(node);
    case 'sessionId':
      return node.sessionId === undefined || node.sessionId === null ? null : node.sessionId;
    case 'failInfo':
      return node.failInfo === undefined ? null : toWriteValue(node.failInfo);
    case 'rejectInfo':
      return node.rejectInfo === undefined ? null : toWriteValue(node.rejectInfo);
    case 'agentConfig':
      return node.agentConfig === undefined ? null : toWriteValue(node.agentConfig);
    default: {
      const value = (node as unknown as Record<string, unknown>)[field];
      return toWriteValue(value);
    }
  }
}

function captureNodeFieldMap(node: WorkflowNodeDoc): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const field of NODE_FENCE_FIELDS) {
    fields[field] = normalizeComparable(nodeFieldWriteValue(node, field));
  }
  return fields;
}

/** 捕获实例当前代次与字段基线（用于精准条件保存与变更 diff） */
export function captureExecutionEpochSnapshot(instance: WorkflowInstanceDoc): InstanceFenceSnapshot {
  const nodeEpochs = new Map<string, number>();
  const nodeFields = new Map<string, Record<string, unknown>>();
  for (const node of instance.nodes ?? []) {
    nodeEpochs.set(node.nodeId, normalizeExecutionEpoch(node));
    nodeFields.set(node.nodeId, captureNodeFieldMap(node));
  }
  const topLevel: Record<string, unknown> = {};
  for (const field of TOP_LEVEL_SIMPLE_FIELDS) {
    topLevel[field] = normalizeComparable((instance as unknown as Record<string, unknown>)[field]);
  }
  const mapEntries = {
    blackboard: readMapEntries(instance.blackboard),
    blackboardTrash: readMapEntries(instance.blackboardTrash),
    blackboardUpdatedAt: readMapEntries(instance.blackboardUpdatedAt),
  };
  for (const field of TOP_LEVEL_MAP_FIELDS) {
    const entries = mapEntries[field];
    const normalized: Record<string, unknown> = {};
    for (const [k, v] of [...entries.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      normalized[k] = normalizeComparable(v);
    }
    topLevel[field] = normalized;
  }
  return {
    instanceId: instance._id.toString(),
    nodeEpochs,
    nodeFields,
    topLevel,
    mapEntries,
  };
}

function changedNodeIdsFromSnapshot(
  instance: WorkflowInstanceDoc,
  snapshot: InstanceFenceSnapshot,
): string[] {
  const changed: string[] = [];
  for (const node of instance.nodes ?? []) {
    const before = snapshot.nodeFields.get(node.nodeId);
    const current = captureNodeFieldMap(node);
    if (!before || JSON.stringify(before) !== JSON.stringify(current)) {
      changed.push(node.nodeId);
    }
  }
  return changed;
}

/**
 * 精准条件保存：仅对本次实际变更节点按快照代次过滤，arrayFilters 逐项 `$set` 变更字段；
 * 顶层字段按 diff 写入（Map 字段按存储 key 精准 `$set`/`$unset` 保留未变更键）；
 * 无变更时跳过写入。`modifiedCount === 0` 由调用方按冲突处理。
 */
export async function saveInstanceWithFence(
  instance: WorkflowInstanceDoc,
  snapshot: InstanceFenceSnapshot,
  changed: SaveFenceChanges = {},
): Promise<{ modifiedCount: number; matchedCount?: number; skipped?: boolean }> {
  const updateOne = (WorkflowInstance as unknown as {
    updateOne?: (filter: Record<string, unknown>, update: Record<string, unknown>, options?: Record<string, unknown>) => Promise<{ modifiedCount?: number; matchedCount?: number } | null>;
  }).updateOne?.bind(WorkflowInstance);
  if (typeof updateOne !== 'function') {
    // 兼容旧测试 mock harness（仅提供 instance.save）
    await instance.save();
    return { modifiedCount: 1 };
  }

  const changedNodeIds =
    changed.nodeIds !== undefined
      ? changed.nodeIds.filter((id) => instance.nodes.some((n) => n.nodeId === id))
      : changedNodeIdsFromSnapshot(instance, snapshot);
  const topLevelFilter = changed.topLevel ? new Set(changed.topLevel) : null;

  const $set: Record<string, unknown> = {};
  const $unset: Record<string, unknown> = {};
  const arrayFilters: Record<string, unknown>[] = [];
  const andConditions: Record<string, unknown>[] = [];

  changedNodeIds.forEach((nodeId, index) => {
    const node = instance.nodes.find((item) => item.nodeId === nodeId);
    if (!node) return;
    const ident = `n${index}`;
    const elemMatch: Record<string, unknown> = {
      nodeId,
      executionEpoch: epochMatchFilter(snapshot.nodeEpochs.get(nodeId) ?? 0),
      ...(changed.nodeConditions?.[nodeId] ?? {}),
    };
    andConditions.push({ nodes: { $elemMatch: elemMatch } });
    arrayFilters.push({ [`${ident}.nodeId`]: nodeId });
    const before = snapshot.nodeFields.get(nodeId) ?? {};
    const current = captureNodeFieldMap(node);
    for (const field of NODE_FENCE_FIELDS) {
      if (before[field] !== current[field]) {
        $set[`nodes.$[${ident}].${field}`] = nodeFieldWriteValue(node, field);
      }
    }
  });

  const applyTopLevelField = (field: string): void => {
    if (topLevelFilter && !topLevelFilter.has(field)) return;
    const currentValue = (instance as unknown as Record<string, unknown>)[field];
    const currentComparable = normalizeComparable(currentValue);
    if (JSON.stringify(currentComparable) === JSON.stringify(snapshot.topLevel[field])) return;
    $set[field] = toWriteValue(currentValue);
  };

  for (const field of TOP_LEVEL_SIMPLE_FIELDS) applyTopLevelField(field);

  for (const mapField of TOP_LEVEL_MAP_FIELDS) {
    if (topLevelFilter && !topLevelFilter.has(mapField)) continue;
    const beforeMap = snapshot.mapEntries[mapField];
    const currentMap = readMapEntries(
      (instance as unknown as Record<string, unknown>)[mapField],
    );
    for (const [key, value] of currentMap.entries()) {
      const beforeValue = beforeMap.get(key);
      if (
        !beforeMap.has(key) ||
        JSON.stringify(normalizeComparable(beforeValue)) !== JSON.stringify(normalizeComparable(value))
      ) {
        $set[`${mapField}.${mapPathSegment(key)}`] = toWriteValue(value);
      }
    }
    for (const key of beforeMap.keys()) {
      if (!currentMap.has(key)) {
        $unset[`${mapField}.${mapPathSegment(key)}`] = 1;
      }
    }
  }

  if (andConditions.length === 0 && Object.keys($set).length === 0 && Object.keys($unset).length === 0) {
    return { modifiedCount: 1, matchedCount: 1, skipped: true };
  }

  const filter: Record<string, unknown> = {
    _id: instance._id,
    deletedAt: null,
  };
  if (andConditions.length > 0) filter.$and = andConditions;
  const update: Record<string, unknown> = {};
  const context = getWorkspaceContext();
  const instanceRecord = instance as unknown as Record<string, unknown>;
  // 存量缺少 resourceWorkspaceId 的实例：系统上下文回退解析后需受控 unscoped 读写并绑定当前系统工作区
  const needsUnscoped = Boolean(context) && (instanceRecord.resourceWorkspaceId === undefined || instanceRecord.resourceWorkspaceId === null);
  if (needsUnscoped && context) {
    $set.resourceWorkspaceId = context.id;
  }
  if (Object.keys($set).length > 0) update.$set = $set;
  if (Object.keys($unset).length > 0) update.$unset = $unset;

  const runUpdate = () =>
    updateOne(
      filter,
      update,
      arrayFilters.length > 0 ? { arrayFilters } : undefined,
    );
  let result: { modifiedCount?: number; matchedCount?: number } | null;
  if (needsUnscoped) {
    const toObjectId = (value: unknown): unknown => {
      if (typeof value === 'string' && mongoose.isValidObjectId(value)) {
        return new mongoose.Types.ObjectId(value);
      }
      return value;
    };
    if (context) {
      $set.resourceWorkspaceId = toObjectId(context.id);
    }
    // ObjectId 类型字段在绕开 Mongoose 查询转换时必须显式转换，避免 raw collection 写入 string
    filter._id = toObjectId(filter._id);
    for (const key of Object.keys($set)) {
      if (
        key === 'queueControllerId' ||
        key.endsWith('.sessionId') ||
        key.endsWith('.queueControllerId')
      ) {
        $set[key] = toObjectId($set[key]);
      }
    }
    if (update.$set) update.$set = $set;
    const collection = (WorkflowInstance as unknown as {
      collection?: {
        updateOne?: (
          filter: Record<string, unknown>,
          update: Record<string, unknown>,
          options?: Record<string, unknown>,
        ) => Promise<{ modifiedCount?: number; matchedCount?: number }>;
      };
    }).collection;
    result = collection?.updateOne
      ? await runWithWorkspace(undefined, () =>
          collection.updateOne!(
            filter,
            update,
            arrayFilters.length > 0 ? { arrayFilters } : undefined,
          ),
        )
      : await runWithWorkspace(undefined, runUpdate);
  } else {
    result = await runUpdate();
  }
  return {
    modifiedCount: result?.modifiedCount ?? 0,
    matchedCount: result?.matchedCount,
  };
}

type ActivationAttempt =
  | { kind: 'slot'; controllerId: string; acquiredAt: Date }
  | { kind: 'queue'; controllerId: string; queueSeq: number };

function recordWake(controllerId: unknown): void {
  if (!controllerId) return;
  pendingEffectsStorage.getStore()?.controllerIds.add(String(controllerId));
}

function recordSiblingDrain(instanceId: unknown): void {
  if (!instanceId) return;
  pendingEffectsStorage.getStore()?.siblingDrainIds.add(String(instanceId));
}

function syncSlotFields(
  instance: WorkflowInstanceDoc,
  result: { controllerId: string; acquiredAt: Date },
): void {
  instance.concurrencySlotHeld = true;
  instance.concurrencySlotAcquiredAt = result.acquiredAt;
}

function syncQueueFields(
  instance: WorkflowInstanceDoc,
  result: {
    controllerId: string;
    queueSeq: number;
    queueQueuedAt: Date;
    queueClaimedAt?: Date | null;
    queueClaimExpiresAt?: Date | null;
    queueClaimToken?: string | null;
  },
): void {
  instance.queueControllerId = result.controllerId;
  instance.queueSeq = result.queueSeq;
  instance.queueQueuedAt = result.queueQueuedAt;
  // 复用已有队列项（含在途 claim）时保留 claim 字段；仅本次新入队（结果为 null）才清空
  instance.queueClaimedAt = result.queueClaimedAt ?? null;
  instance.queueClaimExpiresAt = result.queueClaimExpiresAt ?? null;
  instance.queueClaimToken = result.queueClaimToken ?? null;
}

interface TransitionRunContext {
  snapshot: InstanceFenceSnapshot;
  attempts: ActivationAttempt[];
  eventByNode: Map<string, WorkflowEvent>;
  sessionsBefore: Set<string>;
  committed: boolean;
  advanced: Set<string>;
}

/** 引擎内部可信读：受控 unscoped 按 _id 读取（返回 Mongoose 文档以支持 Map/字段修改与条件保存），兼容存量缺失 resourceWorkspaceId 的团队实例 */
async function findWorkflowInstanceUnscoped(instanceId: string): Promise<WorkflowInstanceDoc | null> {
  return runWithWorkspace(undefined, async () => {
    const queryOrValue = (WorkflowInstance as any).findById(instanceId);
    if (queryOrValue && typeof queryOrValue.then === 'function') {
      return ((await queryOrValue) ?? null) as WorkflowInstanceDoc | null;
    }
    return (queryOrValue ?? null) as WorkflowInstanceDoc | null;
  });
}

class WorkflowEngine {
  /** 按 hook 名追加监听列表（保持注册顺序；不再覆盖式浅合并） */
  private hookListeners: Record<string, Array<(...args: any[]) => unknown>> = {};

  /** 注册副作用 hook（追加监听，同 hook 多次注册按序全部调用） */
  registerHooks(hooks: EngineHooks): void {
    for (const [key, fn] of Object.entries(hooks)) {
      if (typeof fn !== 'function') continue;
      const list = (this.hookListeners[key] ??= []);
      const listener = fn as (...args: any[]) => unknown;
      if (!list.includes(listener)) list.push(listener);
    }
  }

  /** 清空全部 hook 监听（仅供测试隔离；生产不调用） */
  clearHooks(): void {
    this.hookListeners = {};
  }

  private async runHookSequential(
    key: keyof EngineHooks,
    args: unknown[],
    swallowErrors = false,
  ): Promise<void> {
    const listeners = this.hookListeners[String(key)] ?? [];
    let firstError: unknown;
    for (const listener of listeners) {
      try {
        await listener(...args);
      } catch (err) {
        if (firstError === undefined) firstError = err;
        logger.warn({ component: 'workflow-engine', hook: String(key), err }, 'workflow hook failed');
      }
    }
    if (firstError !== undefined && !swallowErrors) throw firstError;
  }

  /**
   * 唯一状态转移入口：所有路径（GraphQL mutation / MCP 工具 / 事件回调 / 兜底逻辑）统一走此入口。
   *
   * R-9：按 `instanceId` 在领域层串行化（findById → mutate → save 读改写），
   * 覆盖事件驱动与人工/MCP 流转，避免并发互覆节点更新或双触发级联。
   * 进程内锁，假设 agent-api 单实例部署（与 KeyedMutex 注释同口径）。
   */
  async transition(
    instanceId: string,
    nodeId: string,
    event: WorkflowEvent,
    payload: TransitionPayload = {},
  ): Promise<WorkflowNodeDoc> {
    return this.withInstanceLock(instanceId, (ctx) => ctx.transition(nodeId, event, payload));
  }

  /**
   * 条件转移入口（retryExhausted / 事件驱动 fail）：在实例锁内校验 expectedEpoch/expectedSessionId，
   * 失配零写返回 `{ applied:false, reason }`（不抛出）；命中后正常转移并推进代次。
   */
  async transitionFenced(
    instanceId: string,
    nodeId: string,
    event: 'fail' | 'retryExhausted',
    payload: TransitionPayload & FencedRetryPayload,
  ): Promise<{ applied: true; node: WorkflowNodeDoc } | { applied: false; reason: AbandonReason }> {
    return this.withInstanceLock(instanceId, async () => {
      try {
        const node = await this.transitionUnlocked(instanceId, nodeId, event, payload, {
          executionEpoch: payload.expectedEpoch,
          sessionId: payload.expectedSessionId,
          statuses: ['RUNNING', 'REWORK'],
        }, event === 'retryExhausted' ? 'retry_exhausted' : 'event_fail');
        return { applied: true as const, node };
      } catch (err) {
        if (err instanceof FencedTransitionRejectedError) {
          return { applied: false as const, reason: err.reason };
        }
        throw err;
      }
    });
  }

  private async withNodeGate<T>(
    instanceId: string,
    nodeId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    return this.withNodeGates(instanceId, [nodeId], task);
  }

  /**
   * 按稳定顺序（nodeId 字典序）获取多个节点会话闸门；同一转移的 hook/fence/保存整段持闸门，
   * 避免级联节点在预保存 hook 与条件保存之间被自动重试/受控 ended 取消改写代次。
   * 已由外层持有时（ALS held 集合）跳过重复获取，保证 hook 内复用不重入。
   */
  private async withNodeGates<T>(
    instanceId: string,
    nodeIds: string[],
    task: () => Promise<T>,
  ): Promise<T> {
    const sorted = [...new Set(nodeIds)].sort((a, b) => a.localeCompare(b));
    const held = nodeGateHeldStorage.getStore();
    const allKeys = sorted.map((id) => `${instanceId}:${id}`);
    const missing = sorted.filter((_, index) => !held?.has(allKeys[index]));
    if (missing.length === 0) {
      const next = new Set(held ?? []);
      for (const key of allKeys) next.add(key);
      return nodeGateHeldStorage.run(next, task);
    }
    const next = new Set(held ?? []);
    for (const key of allKeys) next.add(key);
    const acquire = (index: number): Promise<T> => {
      if (index >= missing.length) return nodeGateHeldStorage.run(next, task);
      return nodeSessionGate.runExclusive(instanceId, missing[index], () =>
        acquire(index + 1),
      );
    };
    return acquire(0);
  }

  /**
   * 计算本次转移可能实际修改/级联的节点集合（目标 + 下游级联/上游打回级联），
   * 在读取/应用前稳定排序纳入 nodeSessionGate。
   */
  private collectTransitionGateNodeIds(
    instance: WorkflowInstanceDoc,
    nodeId: string,
    event: WorkflowEvent,
    _payload: TransitionPayload,
  ): string[] {
    const ids = new Set<string>([nodeId]);
    const nodesById = new Map(instance.nodes.map((node) => [node.nodeId, node]));
    const addDownstreamClosure = (startId: string): void => {
      const stack = [startId];
      const visited = new Set<string>([startId]);
      while (stack.length > 0) {
        const current = stack.pop()!;
        for (const candidate of instance.nodes) {
          if (!(candidate.dependsOn ?? []).includes(current)) continue;
          if (visited.has(candidate.nodeId)) continue;
          visited.add(candidate.nodeId);
          ids.add(candidate.nodeId);
          stack.push(candidate.nodeId);
        }
      }
    };
    const addUpstreamClosure = (startId: string): void => {
      const stack = [startId];
      const visited = new Set<string>([startId]);
      while (stack.length > 0) {
        const currentId = stack.pop()!;
        const current = nodesById.get(currentId);
        if (!current) continue;
        for (const upstreamId of current.dependsOn ?? []) {
          if (visited.has(upstreamId)) continue;
          const upstream = nodesById.get(upstreamId);
          if (!upstream) continue;
          visited.add(upstreamId);
          ids.add(upstream.nodeId);
          stack.push(upstream.nodeId);
        }
      }
    };
    // complete / completeRework / start（含 FLAG 透传）会沿下游 advanceDownstreams 级联
    if (event === 'complete' || event === 'completeRework' || event === 'start') {
      addDownstreamClosure(nodeId);
    }
    // reject 会向上游真实节点级联 rework（穿透 FLAG）
    if (event === 'reject') {
      addUpstreamClosure(nodeId);
    }
    return [...ids].sort((a, b) => a.localeCompare(b));
  }

  private async runNodeHook<K extends keyof EngineHooks>(
    key: K,
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    args: unknown[],
    swallowErrors = false,
  ): Promise<void> {
    await this.withNodeGate(instance._id.toString(), node.nodeId, () =>
      this.runHookSequential(key, args, swallowErrors),
    );
  }

  private finalizeNodeEpochs(
    instance: WorkflowInstanceDoc,
    snapshot: InstanceFenceSnapshot,
    advanced: Set<string>,
  ): void {
    const changedIds = changedNodeIdsFromSnapshot(instance, snapshot);
    for (const id of changedIds) {
      if (advanced.has(id)) continue;
      const node = instance.nodes.find((n) => n.nodeId === id);
      if (!node) continue;
      const oldSessionId = normalizeSessionId(node.sessionId);
      const oldEpoch = normalizeExecutionEpoch(node);
      if (oldSessionId) {
        cancelSessionIdleWaiters({ sessionId: oldSessionId, executionEpoch: oldEpoch });
      }
      advanceExecutionEpoch(node);
      advanced.add(id);
      logger.debug(
        {
          component: 'workflow-engine',
          event: 'execution-fence-advanced',
          workflowInstanceId: instance._id.toString(),
          nodeId: id,
          newExecutionEpoch: normalizeExecutionEpoch(node),
          cause: 'workflow-transition',
        },
        'node execution epoch advanced',
      );
    }
  }

  /**
   * 在同一把实例锁内执行多步转移（人工节点 READY→RUNNING→DONE 等），
   * 避免两步之间被并发写插入（接续/删除/其他转移）。
   */
  async transitionSequence(
    instanceId: string,
    steps: { nodeId: string; event: WorkflowEvent; payload?: TransitionPayload }[],
  ): Promise<WorkflowNodeDoc[]> {
    return this.withInstanceLock(instanceId, async (ctx) => {
      const results: WorkflowNodeDoc[] = [];
      for (const step of steps) {
        results.push(await ctx.transition(step.nodeId, step.event, step.payload ?? {}));
      }
      return results;
    });
  }

  /**
   * 在实例转移锁内执行自定义任务（删除实例 / 接续换绑 / 黑板写操作）。
   * 任务内的状态转移必须使用注入的 `ctx.transition`（已持锁，不能再调用 `transition`）。
   */
  async withInstanceLock<T>(
    instanceId: string,
    task: (ctx: LockedTransitionContext) => Promise<T>,
  ): Promise<T> {
    const effects: PendingEffects = {
      controllerIds: new Set<string>(),
      siblingDrainIds: new Set<string>(),
    };
    try {
      const result = await transitionMutex.runExclusive(instanceId, () =>
        pendingEffectsStorage.run(effects, () =>
          task({
            transition: (nodeId, event, payload = {}) =>
              this.transitionUnlocked(instanceId, nodeId, event, payload),
          }),
        ),
      );
      this.flushEffects(effects);
      return result;
    } catch (err) {
      this.flushEffects(effects);
      throw err;
    }
  }

  /** 锁外统一 flush：wake 只捕获 controllerId 并重新脱离上下文；兄弟排空异步触发。 */
  private flushEffects(effects: PendingEffects): void {
    for (const controllerId of effects.controllerIds) {
      workflowConcurrencyScheduler.wake(controllerId);
    }
    for (const instanceId of effects.siblingDrainIds) {
      workflowConcurrencyScheduler.scheduleSiblingDrain(instanceId);
    }
    effects.controllerIds.clear();
    effects.siblingDrainIds.clear();
  }

  /** 评估并释放槽位（幂等）：无 RUNNING/REWORK 受控节点且无内部排空标记时释放并记录 wake。 */
  private evaluateSlotRelease(instance: WorkflowInstanceDoc): void {
    if (instance.concurrencySlotHeld !== true) return;
    if (hasActiveControlledNode(instance.nodes)) return;
    if (hasQueuedNode(instance.nodes)) {
      // resumeFailed 内部继承排空窗口：保留槽位，待兄弟节点排空
      recordSiblingDrain(instance._id.toString());
      return;
    }
    const oldController = instance.controllerId
      ? String(instance.controllerId)
      : instance.queueControllerId
        ? String(instance.queueControllerId)
        : null;
    instance.concurrencySlotHeld = false;
    instance.concurrencySlotAcquiredAt = null;
    // 释放槽位时同步清理可能残留的队列/预约字段，避免幽灵队列项
    instance.queueControllerId = null;
    instance.queueSeq = null;
    instance.queueQueuedAt = null;
    instance.queueClaimedAt = null;
    instance.queueClaimExpiresAt = null;
    instance.queueClaimToken = null;
    if (oldController) recordWake(oldController);
    logger.info(
      {
        component: 'workflow-engine',
        event: 'slot.released',
        workflowInstanceId: instance._id.toString(),
        controllerId: oldController,
      },
      'workflow concurrency slot released',
    );
  }

  /**
   * 在实例转移锁的调用上下文之外执行延迟任务（仅限从锁内 hook 延迟调度，N-4/N-8）。
   *
   * 只做 ALS 逃逸并**等待当前持有者释放**（默认 30s，可传 timeoutMs），**不预取锁**；
   * 任务内部的 transition 会自行取锁，因此不会出现「提前占锁 → 任务内 transition 必 re-entrant」的自锁。
   * 延迟回调继承的过期 held 视图不会被误判为仍持锁（N-10）；持锁任务内 await 本方法会在超时后
   * 抛结构化错误而非永久死锁（N-9/N-11）。
   */
  runOutsideTransitionLock<T>(instanceId: string, task: () => Promise<T>): Promise<T> {
    return transitionMutex.runDetached(instanceId, task);
  }

  private async transitionUnlocked(
    instanceId: string,
    nodeId: string,
    event: WorkflowEvent,
    payload: TransitionPayload = {},
    fenceExpectation?: FenceExpectation,
    fenceStage?: string,
  ): Promise<WorkflowNodeDoc> {
    if (event === 'restart') {
      return this.transitionRestartUnlocked(instanceId, nodeId, payload);
    }
    // 仅级联事件需要预读拓扑以计算受影响节点集合（实例锁内拓扑稳定，自动重试不改拓扑/状态）；
    // 随后按稳定顺序获取目标+级联节点闸门，再在闸门内重读最新实例执行完整读-改-存。
    const mayCascade =
      event === 'complete' || event === 'completeRework' || event === 'start' || event === 'reject';
    let gateNodeIds = [nodeId];
    if (mayCascade) {
      const preInstance = await findWorkflowInstanceUnscoped(instanceId);
      if (preInstance) {
        gateNodeIds = this.collectTransitionGateNodeIds(preInstance, nodeId, event, payload);
      }
    }
    // 整个读-改-存（读最新实例→fence→apply/级联/hook→finalize→条件保存）在受影响节点闸门内完成，
    // 串行化自动重试 schedule/claim/cancel/受控 ended 取消与人工转移，避免 TOCTOU；
    // 锁序 transitionMutex → nodeSessionGate（多节点按 nodeId 稳定排序）→ sessionCommandMutex。
    return this.withNodeGates(instanceId, gateNodeIds, async () => {
    let lastError: unknown;
    for (let attempt = 0; attempt < ENGINE_FENCE_RETRY_MAX; attempt += 1) {
      const instance = await findWorkflowInstanceUnscoped(instanceId);
      if (!instance) {
        if (fenceExpectation) {
          const missing = evaluateNodeFence({ instance: null, nodeId, expectation: fenceExpectation });
          if (!missing.ok) {
            logger.info(
              {
                component: 'workflow-engine',
                event: 'retry-abandoned-fenced',
                workflowInstanceId: instanceId,
                nodeId,
                sessionId: normalizeSessionId(fenceExpectation.sessionId),
                executionEpoch: fenceExpectation.executionEpoch,
                stage: fenceStage ?? 'fenced',
                reason: missing.reason,
              },
              'fenced transition abandoned by execution fence',
            );
            throw new FencedTransitionRejectedError(missing.reason);
          }
        }
        throw new Error(`工作流实例不存在：${instanceId}`);
      }
      if (fenceExpectation) {
        const fence = evaluateNodeFence({ instance, nodeId, expectation: fenceExpectation });
        if (!fence.ok) {
          logger.info(
            {
              component: 'workflow-engine',
              event: 'retry-abandoned-fenced',
              workflowInstanceId: instanceId,
              nodeId,
              sessionId: normalizeSessionId(fenceExpectation.sessionId),
              executionEpoch: fenceExpectation.executionEpoch,
              stage: fenceStage ?? 'fenced',
              reason: fence.reason,
            },
            'fenced transition abandoned by execution fence',
          );
          if (
            (fence.reason === 'epoch_mismatch' || fence.reason === 'session_changed') &&
            fence.currentEpoch !== undefined &&
            fence.currentEpoch !== fenceExpectation.executionEpoch
          ) {
            logger.info(
              {
                component: 'workflow-engine',
                event: 'retry-abandoned-manual-takeover',
                workflowInstanceId: instanceId,
                nodeId,
                sessionId: normalizeSessionId(fenceExpectation.sessionId),
                executionEpoch: fenceExpectation.executionEpoch,
                newExecutionEpoch: fence.currentEpoch,
                stage: fenceStage ?? 'fenced',
                reason: fence.reason,
              },
              'fenced transition invalidated by manual takeover/new epoch',
            );
          }
          throw new FencedTransitionRejectedError(fence.reason);
        }
      }
      if (instance.deletedAt) {
        throw new Error('工作流实例已删除，无法继续流转');
      }
      const node = instance.nodes.find((n) => n.nodeId === nodeId);
      if (!node) {
        throw new Error(`工作流实例中不存在节点：${nodeId}`);
      }
      // 变更集合以「apply 前快照 vs 最终落库状态」的 diff 为准（含级联）
      const statusBefore = new Map(instance.nodes.map((n) => [n.nodeId, n.status]));
      const snapshot = captureExecutionEpochSnapshot(instance);
      const sessionsBefore = new Set(collectSessionIds(instance));
      const finishedBefore = Boolean(instance.finishedAt);
      const ctx: TransitionRunContext = {
        snapshot,
        attempts: [],
        eventByNode: new Map<string, WorkflowEvent>(),
        sessionsBefore,
        committed: false,
        advanced: new Set<string>(),
      };

      try {
        await this.apply(instance, node, event, payload, ctx);
      } catch (err) {
        const retryableFenceConflict =
          err instanceof FenceConflictError || isSessionCommandFencedError(err);
        const newSessionIds = collectNewSessionIds(instance, sessionsBefore);
        if (!ctx.committed) {
          await this.rollbackActivationAttempts(instance, ctx.attempts);
          if (newSessionIds.length === 0 || !retryableFenceConflict) {
            await this.cleanupOrphanSessions(instance, sessionsBefore);
          } else {
            // 非幂等 hook 已创建新会话：禁止 cleanupOrphanSessions 后整段重放导致重复 acp:start/幽灵会话
            logger.warn(
              {
                component: 'workflow-engine',
                event: 'non-idempotent-transition-conflict',
                workflowInstanceId: instanceId,
                nodeId,
                attempt,
                retainedSessionIds: newSessionIds,
                stage: 'apply',
              },
              'fence conflict after new session creation: retain session and skip hook replay',
            );
          }
        }
        if (
          retryableFenceConflict &&
          !ctx.committed &&
          newSessionIds.length === 0 &&
          attempt < ENGINE_FENCE_RETRY_MAX - 1
        ) {
          lastError = err instanceof FenceConflictError ? err : new FenceConflictError((err as Error).message);
          continue;
        }
        if (retryableFenceConflict && !ctx.committed && newSessionIds.length > 0) {
          throw new FenceConflictError(
            '工作流转移在创建新会话后发生并发围栏冲突，已保留新会话且不会重复执行转移 hook，请刷新状态后重试',
          );
        }
        throw err;
      }

      let changes: NodeTransitionChange[];
      let finishedNow: boolean;
      try {
        this.refreshCurrentNodeNames(instance);
        // 工作流完成判定：外层 transition 一次性置位，避免递归级联重复触发
        finishedNow =
          !finishedBefore &&
          instance.nodes.length > 0 &&
          instance.nodes.every((n) => n.status === 'DONE');
        if (finishedNow && !instance.finishedAt) {
          instance.finishedAt = new Date();
        }
        this.evaluateSlotRelease(instance);
        this.finalizeNodeEpochs(instance, ctx.snapshot, ctx.advanced);
        let saved = await saveInstanceWithFence(instance, ctx.snapshot, {});
        if (saved.modifiedCount === 0) {
          const newSessionIds = collectNewSessionIds(instance, sessionsBefore);
          if (newSessionIds.length > 0) {
            // 复用已创建的新会话仅重试一次条件绑定（绝不重放 apply/hook，不产生第二次 acp:start）
            saved = await saveInstanceWithFence(instance, ctx.snapshot, {});
            if (saved.modifiedCount === 0) {
              throw new FenceConflictError(
                '工作流转移最终保存条件冲突：已创建新会话已保留，不重复执行转移 hook，请刷新状态后重试',
              );
            }
          } else {
            if (!ctx.committed) {
              await this.rollbackActivationAttempts(instance, ctx.attempts);
              await this.cleanupOrphanSessions(instance, sessionsBefore);
              if (attempt < ENGINE_FENCE_RETRY_MAX - 1) {
                lastError = new FenceConflictError();
                continue;
              }
            }
            throw new FenceConflictError();
          }
        }
        ctx.committed = true;
        changes = instance.nodes
          .filter((n) => statusBefore.get(n.nodeId) !== n.status)
          .map((n) => ({ node: n, event: ctx.eventByNode.get(n.nodeId) ?? event }));
      } catch (err) {
        const retryableFenceConflict =
          err instanceof FenceConflictError || isSessionCommandFencedError(err);
        const newSessionIds = collectNewSessionIds(instance, sessionsBefore);
        if (
          retryableFenceConflict &&
          !ctx.committed &&
          newSessionIds.length === 0 &&
          attempt < ENGINE_FENCE_RETRY_MAX - 1
        ) {
          lastError = err instanceof FenceConflictError ? err : new FenceConflictError((err as Error).message);
          continue;
        }
        if (!ctx.committed) {
          await this.rollbackActivationAttempts(instance, ctx.attempts);
          if (newSessionIds.length === 0 || !retryableFenceConflict) {
            await this.cleanupOrphanSessions(instance, sessionsBefore);
          } else {
            logger.warn(
              {
                component: 'workflow-engine',
                event: 'non-idempotent-transition-conflict',
                workflowInstanceId: instanceId,
                nodeId,
                attempt,
                retainedSessionIds: newSessionIds,
                stage: 'final-save',
              },
              'final save fence conflict after new session creation: retain session and skip hook replay',
            );
          }
        }
        if (retryableFenceConflict && !ctx.committed && newSessionIds.length > 0) {
          throw new FenceConflictError(
            '工作流转移最终保存条件冲突：已创建新会话已保留，不重复执行转移 hook，请刷新状态后重试',
          );
        }
        throw err;
      }

      if (changes.length > 0) {
        // 这里同步发起 hook，但快照捕获实际发生在 syncNodeStatus 的首个 await（findByNode）之后；
        // 保证来自「findOne 查询先于 onWorkflowFinished 的 deleteMany 发出」——旧登记行仍能被读到。
        // 随后 fire-and-forget：不 await、不进 transitionMutex，失败只告警，绝不回流工作流流转。
        for (const listener of this.hookListeners.onNodesTransitioned ?? []) {
          try {
            const pending = listener(instance, changes);
            void Promise.resolve(pending).catch((err: unknown) => {
              logger.warn({ component: 'workflow-engine', err }, 'onNodesTransitioned failed');
            });
          } catch (err) {
            logger.warn({ component: 'workflow-engine', err }, 'onNodesTransitioned failed');
          }
        }
      }

      if (finishedNow) {
        await this.runHookSequential('onWorkflowFinished', [instance], true);
      }
      return node;
    }
    throw lastError instanceof Error ? lastError : new FenceConflictError();
    });
  }

  /** 两阶段手动重启（先持久化作废围栏，再关闭旧会话并绑定新会话） */
  private async transitionRestartUnlocked(
    instanceId: string,
    nodeId: string,
    payload: TransitionPayload,
    attempt = 0,
  ): Promise<WorkflowNodeDoc> {
    return this.withNodeGate(instanceId, nodeId, async () => {
      // 闸门内重读最新文档（受控 unscoped 按 _id，兼容存量缺失 resourceWorkspaceId 实例）
      const instance = await findWorkflowInstanceUnscoped(instanceId);
      if (!instance) throw new Error(`工作流实例不存在：${instanceId}`);
      if (instance.deletedAt) throw new Error('工作流实例已删除，无法继续流转');
      const node = instance.nodes.find((n) => n.nodeId === nodeId);
      if (!node) throw new Error(`工作流实例中不存在节点：${nodeId}`);
      const rule = TRANSITIONS.restart;
      if (!rule.from.includes(node.status)) {
        throw new Error(
          `节点「${node.name}」当前状态为 ${node.status}，不允许执行「${EVENT_LABEL.restart}」（restart）`,
        );
      }

      const statusBefore = new Map(instance.nodes.map((n) => [n.nodeId, n.status]));
      const sessionsBefore = new Set(collectSessionIds(instance));
      const snapshotBefore = captureExecutionEpochSnapshot(instance);
      const attempts: ActivationAttempt[] = [];
      const oldSessionId = node.sessionId ? String(node.sessionId) : null;
      const oldEpoch = normalizeExecutionEpoch(node);
      const newExecutionEpoch = oldEpoch + 1;
      const targetStatus = resolveRestartTargetStatus(
        instance as never,
        node as never,
      ) as QueueTargetStatus;

      let outcome: 'INHERIT' | 'ACQUIRED' | 'QUEUED' = 'INHERIT';
      let queuedAt: Date | null = null;
      if (isControlledNode(node) && node.type === 'AI') {
        const gate = await this.gateControlledNode(
          instance,
          node,
          'RESTART',
          targetStatus,
          undefined,
          attempts,
        );
        outcome = gate.outcome;
        if (gate.outcome === 'QUEUED') queuedAt = gate.queuedAt;
      }

      // 阶段一：内存在 hook 前更新为作废围栏状态（代次 newExecutionEpoch、清 retry*、unbind sessionId）
      node.failInfo = null;
      node.rejectInfo = null;
      this.resetRetryState(node);
      if (payload.agentConfig) node.agentConfig = payload.agentConfig;
      if (outcome === 'QUEUED') {
        node.status = 'QUEUED';
        node.queuedAt = queuedAt ?? new Date();
        node.queueIntent = 'RESTART';
        node.queueTargetStatus = targetStatus;
        node.queueReworkReason = null;
        node.queueReworkFromNodeId = null;
      } else {
        clearNodeQueueFields(node);
        node.status = targetStatus;
      }
      node.sessionId = undefined;
      node.executionEpoch = newExecutionEpoch;
      this.markLastNode(instance, node);
      this.refreshCurrentNodeNames(instance);

      // 阶段一条件落库：校验 oldEpoch 并写入 newExecutionEpoch
      const phase1 = await saveInstanceWithFence(instance, snapshotBefore, {
        nodeIds: [nodeId],
      });
      if (phase1.modifiedCount === 0) {
        await this.rollbackActivationAttempts(instance, attempts);
        if (attempt >= ENGINE_FENCE_RETRY_MAX - 1) {
          throw new FenceConflictError('重启节点阶段一条件落库冲突，请重试');
        }
        // 有界重评估：并发自动重试 claim 已推进代次时，重新读取按最新状态执行人工重启优先
        return this.transitionRestartUnlocked(instanceId, nodeId, payload, attempt + 1);
      }
      // 阶段一成功后才取消旧代次等待器
      if (oldSessionId) {
        cancelSessionIdleWaiters({ sessionId: oldSessionId, executionEpoch: oldEpoch });
      }
      logger.info(
        {
          component: 'workflow-engine',
          event: 'retry-abandoned-manual-takeover',
          workflowInstanceId: instanceId,
          nodeId,
          sessionId: oldSessionId,
          executionEpoch: oldEpoch,
          newExecutionEpoch,
          stage: 'restart-phase1',
          reason: 'manual_restart',
        },
        'manual restart invalidated interrupt retry execution',
      );

      const restartPayload: TransitionPayload = {
        ...payload,
        retiredSessionId: oldSessionId,
        newExecutionEpoch,
      };
      const snapshotAfterPhase1 = captureExecutionEpochSnapshot(instance);

      if (outcome === 'QUEUED') {
        await this.runNodeHook(
          'onNodeRestartRetire',
          instance,
          node,
          [
            instance,
            node,
            { retiredSessionId: oldSessionId, newExecutionEpoch, agentConfig: payload.agentConfig },
          ],
          true,
        );
        this.fireNodesTransitioned(instance, statusBefore, nodeId);
        return node;
      }

      if (node.type !== 'AI') {
        // HUMAN/FLAG 无会话副作用
        this.fireNodesTransitioned(instance, statusBefore, nodeId);
        return node;
      }

      try {
        await this.runNodeHook('onNodeRestart', instance, node, [instance, node, restartPayload], false);
      } catch (err) {
        const failedEpoch = newExecutionEpoch;
        logger.warn(
          {
            component: 'workflow-engine',
            event: 'restart-session-start-failed',
            workflowInstanceId: instanceId,
            nodeId,
            newExecutionEpoch: failedEpoch,
            err,
          },
          'restart phase2 new session start failed, converging node to FAILED',
        );
        // 先直接清理本次新建孤儿会话（阶段一 DB 已解绑该节点 sessionId，新会话必未被引用）
        const orphanIds = collectSessionIds(instance).filter((id) => !sessionsBefore.has(id));
        if (orphanIds.length > 0) {
          await this.runHookSequential('onNodeSessionOrphaned', [instance, orphanIds], true);
        }
        node.sessionId = undefined;
        node.status = 'FAILED';
        node.failInfo = {
          reason: sanitizeActivationFailureReason(err),
          source: 'SESSION_START_FAILED',
          at: new Date(),
        };
        node.rejectInfo = null;
        node.retryCount = 0;
        this.clearRetrySchedule(node);
        clearNodeQueueFields(node);
        this.markLastNode(instance, node);
        this.refreshCurrentNodeNames(instance);
        this.evaluateSlotRelease(instance);
        // 不回退旧代次/旧会话：以阶段一后的新代次条件落库 FAILED
        const failedSave = await saveInstanceWithFence(instance, snapshotAfterPhase1, {
          nodeIds: [nodeId],
        });
        if (failedSave.modifiedCount > 0) {
          this.fireNodesTransitioned(instance, statusBefore, nodeId);
        } else {
          logger.warn(
            {
              component: 'workflow-engine',
              event: 'restart-phase2-failed-converge-conflict',
              workflowInstanceId: instanceId,
              nodeId,
              newExecutionEpoch: failedEpoch,
            },
            'restart phase2 failure convergence save conflicted',
          );
        }
        throw err;
      }

      // 阶段二：仅在新代次 + 已解绑（sessionId=null）+ 目标态条件下绑定新 sessionId
      const phase2 = await saveInstanceWithFence(instance, snapshotAfterPhase1, {
        nodeIds: [nodeId],
        nodeConditions: {
          [nodeId]: { sessionId: null, status: targetStatus },
        },
      });
      if (phase2.modifiedCount === 0) {
        const newSessionId = node.sessionId ? String(node.sessionId) : null;
        if (newSessionId) {
          await this.runHookSequential('onNodeSessionOrphaned', [instance, [newSessionId]], true);
        }
        node.sessionId = undefined;
        // C2：阶段二绑定冲突收敛：回滚本次 attempts、释放/清理槽位队列并条件落库后再抛可读冲突
        await this.rollbackActivationAttempts(instance, attempts);
        node.status = 'FAILED';
        node.failInfo = {
          reason: '重启节点会话绑定条件冲突（代次或状态已变化），请刷新后重试',
          source: 'SESSION_START_FAILED',
          at: new Date(),
        };
        node.rejectInfo = null;
        node.retryCount = 0;
        this.clearRetrySchedule(node);
        clearNodeQueueFields(node);
        this.markLastNode(instance, node);
        this.refreshCurrentNodeNames(instance);
        this.evaluateSlotRelease(instance);
        const converged = await saveInstanceWithFence(instance, snapshotAfterPhase1, {
          nodeIds: [nodeId],
        });
        if (converged.modifiedCount > 0) {
          this.fireNodesTransitioned(instance, statusBefore, nodeId);
        } else {
          logger.warn(
            {
              component: 'workflow-engine',
              event: 'restart-phase2-bind-conflict-converge-skipped',
              workflowInstanceId: instanceId,
              nodeId,
              newExecutionEpoch,
            },
            'restart phase2 bind conflict convergence skipped by newer state',
          );
        }
        throw new Error('重启节点会话绑定条件冲突（代次或状态已变化），请刷新后重试');
      }
      this.fireNodesTransitioned(instance, statusBefore, nodeId);
      return node;
    });
  }

  private fireNodesTransitioned(
    instance: WorkflowInstanceDoc,
    statusBefore: Map<string, string>,
    eventNodeId?: string,
  ): void {
    const changes: NodeTransitionChange[] = instance.nodes
      .filter((n) => statusBefore.get(n.nodeId) !== n.status)
      .map((n) => ({
        node: n,
        event: (n.nodeId === eventNodeId ? 'restart' : 'restart') as WorkflowEvent,
      }));
    if (changes.length === 0) return;
    for (const listener of this.hookListeners.onNodesTransitioned ?? []) {
      try {
        const pending = listener(instance, changes);
        void Promise.resolve(pending).catch((err: unknown) => {
          logger.warn({ component: 'workflow-engine', err }, 'onNodesTransitioned failed');
        });
      } catch (err) {
        logger.warn({ component: 'workflow-engine', err }, 'onNodesTransitioned failed');
      }
    }
  }

  /** 转移失败补偿：条件回滚本次新增占位/队列项，同步清理内存字段；槽位回滚触发 wake。 */
  private async rollbackActivationAttempts(
    instance: WorkflowInstanceDoc,
    attempts: ActivationAttempt[],
  ): Promise<void> {
    for (const attempt of attempts.reverse()) {
      if (attempt.kind === 'queue') {
        const rolledBack = await workflowConcurrencyScheduler.rollbackAttemptedQueue(
          instance._id.toString(),
          attempt.queueSeq,
        );
        if (rolledBack && instance.queueSeq === attempt.queueSeq) {
          instance.queueControllerId = null;
          instance.queueSeq = null;
          instance.queueQueuedAt = null;
        }
      } else {
        const rolledBack = await workflowConcurrencyScheduler.rollbackAttemptedSlot(
          instance._id.toString(),
          attempt.acquiredAt,
        );
        if (rolledBack) {
          instance.concurrencySlotHeld = false;
          instance.concurrencySlotAcquiredAt = null;
          recordWake(attempt.controllerId);
        }
      }
    }
  }

  /**
   * 转移未落库前失败时 best-effort 关闭本次新建的会话。
   * 只清理 DB 中确实未被引用的会话，避免误伤「中间 save 已生效」的节点会话。
   */
  private async cleanupOrphanSessions(
    instance: WorkflowInstanceDoc,
    sessionsBefore: Set<string>,
  ): Promise<void> {
    const created = collectSessionIds(instance).filter((id) => !sessionsBefore.has(id));
    if (created.length === 0) return;
    try {
      let persisted = new Set<string>();
      try {
        const fresh = await findWorkflowInstanceUnscoped(instance._id.toString());
        persisted = new Set(collectSessionIds(fresh));
      } catch {
        // DB 复核失败：按未落库处理（转移失败场景下新建会话大概率未持久化）
      }
      const orphans = created.filter((id) => !persisted.has(id));
      if (orphans.length === 0) return;
      await this.runHookSequential('onNodeSessionOrphaned', [instance, orphans], true);
      logger.warn(
        { component: 'workflow-engine', instanceId: instance._id.toString(), sessionIds: orphans },
        'orphan sessions cleaned after failed transition',
      );
    } catch (err) {
      logger.warn({ component: 'workflow-engine', err }, 'cleanup orphan sessions failed');
    }
  }

  /** 全部节点 DONE 时标记完成时间（必须在 onNodeDone 关闭会话前落库） */
  private markFinishedIfNeeded(instance: WorkflowInstanceDoc): void {
    if (instance.finishedAt) return;
    if (instance.nodes.length === 0) return;
    if (!instance.nodes.every((n) => n.status === 'DONE')) return;
    instance.finishedAt = new Date();
  }

  private async apply(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    event: WorkflowEvent,
    payload: TransitionPayload,
    ctx: TransitionRunContext,
  ): Promise<void> {
    const rule = TRANSITIONS[event];
    if (!rule.from.includes(node.status)) {
      throw new Error(
        `节点「${node.name}」当前状态为 ${node.status}，不允许执行「${EVENT_LABEL[event]}」（${event}）`,
      );
    }
    const eventByNode = ctx.eventByNode;
    const attempts = ctx.attempts;
    eventByNode.set(node.nodeId, event);
    // 预保存 hook/推进代次前取消旧代次等待器（旧重试等待器立即 cancelled 释放节点锁）
    const oldSessionId = normalizeSessionId(node.sessionId);
    const oldEpoch = normalizeExecutionEpoch(node.executionEpoch);
    if (oldSessionId) {
      cancelSessionIdleWaiters({ sessionId: oldSessionId, executionEpoch: oldEpoch });
    }

    switch (event) {
      case 'start': {
        node.status = 'READY';
        await this.maybeActivate(instance, node, ctx);
        // FLAG 透传已在 maybeActivate 内按时间序记录，避免覆盖下游
        if (node.type !== 'FLAG') this.markLastNode(instance, node);
        break;
      }
      case 'complete': {
        this.resetRetryState(node);
        this.writeArtifacts(instance, node, payload.artifacts);
        node.prefilledInput = null;
        node.status = 'DONE';
        this.markLastNode(instance, node);
        // 先推进下游再结束本会话：REJECT 且全部上游就绪 → resume；未激活 → start。
        // 已激活的兄弟下游（RUNNING/DONE 等）直接跳过，避免对非 READY 节点重复 start。
        await this.advanceDownstreams(instance, node, ctx);
        // 先落库再结束本会话：onNodeDone 关闭会话会触发兜底检查（读取 DB 节点状态），
        // 若此时新状态未持久化，兜底逻辑会误读节点仍为 RUNNING 而错误 resume 会话。
        // finishedAt 必须在此处一并持久化：onNodeDone 仅 best-effort，失败不得回滚完成语义。
        this.refreshCurrentNodeNames(instance);
        this.markFinishedIfNeeded(instance);
        this.evaluateSlotRelease(instance);
        await this.saveMidwayInApply(instance, ctx);
        try {
          await this.runNodeHook('onNodeDone', instance, node, [instance, node], true);
        } catch (err) {
          logger.warn(
            { component: 'workflow-engine', instanceId: instance._id.toString(), nodeId: node.nodeId, err },
            'onNodeDone failed (best-effort, transition kept)',
          );
        }
        break;
      }
      case 'reject': {
        const upstreams = this.upstreamsOf(instance, node);
        if (upstreams.length === 0) {
          throw new Error(`节点「${node.name}」是首节点，没有上游节点可打回`);
        }
        // 打回穿透 FLAG：FLAG 无会话/无完成 API，必须追溯到其真实非 FLAG 上游，
        // 否则 FLAG 永久停在 REWORK，打回方永久停在 REJECT（死锁）。
        const targets = payload.targetNodeIds ? new Set(payload.targetNodeIds) : null;
        const reworkTargets = new Map<string, WorkflowNodeDoc>();
        const flagNodes = new Map<string, WorkflowNodeDoc>();
        for (const upstream of upstreams) {
          if (targets && !targets.has(upstream.nodeId)) continue;
          this.collectReworkTargets(instance, upstream, reworkTargets, flagNodes);
        }
        if (reworkTargets.size === 0) {
          throw new Error(
            `节点「${node.name}」打回的上游链路中没有可返工的真实上游节点（FLAG 节点无法自行返工）`,
          );
        }
        node.status = 'REJECT';
        node.rejectInfo = { reason: payload.reason ?? '', fromNodeId: payload.fromNodeId ?? null, at: new Date() };
        this.resetRetryState(node);
        this.markLastNode(instance, node);
        // 打回记录随本次转移统一落库（save: false），避免 hook 失败留下半提交脏状态
        await addRejectRecord(instance, node.nodeId, payload.reason ?? '', payload.fromNodeId, { save: false });
        // 路径上的 FLAG 复位为 INITIALIZING：真实上游返工完成后再次透传激活打回方。
        for (const flag of flagNodes.values()) {
          flag.status = 'INITIALIZING';
        }
        // 触发真实上游 REWORK（可通过 targetNodeIds 限定范围）
        for (const upstream of reworkTargets.values()) {
          if (upstream.status === 'QUEUED' && upstream.queueIntent === 'REWORK') {
            // 排队返工中再次被并行下游打回：保留原排队位/时间，仅覆盖最新上下文，不重复计数
            upstream.queueReworkReason = payload.reason ?? '';
            upstream.queueReworkFromNodeId = node.nodeId;
            eventByNode?.set(upstream.nodeId, 'rework');
            workflowConcurrencyScheduler.logReworkContextUpdated({
              controllerId: instance.queueControllerId
                ? String(instance.queueControllerId)
                : String(instance.controllerId),
              workflowInstanceId: instance._id.toString(),
              nodeId: upstream.nodeId,
              queueSeq: instance.queueSeq ?? null,
            });
            continue;
          }
          if (TRANSITIONS.rework.from.includes(upstream.status)) {
            await this.apply(
              instance,
              upstream,
              'rework',
              { reason: payload.reason, fromNodeId: node.nodeId },
              ctx,
            );
          }
        }
        break;
      }
      case 'rework': {
        if (isControlledNode(node) && node.type === 'AI') {
          const gate = await this.gateControlledNode(
            instance,
            node,
            'REWORK',
            'REWORK',
            { reason: payload.reason ?? '', fromNodeId: payload.fromNodeId ?? null },
            attempts,
          );
          if (gate.outcome === 'QUEUED') {
            node.status = 'QUEUED';
            node.queuedAt = gate.queuedAt;
            node.queueIntent = 'REWORK';
            node.queueTargetStatus = 'REWORK';
            node.queueReworkReason = payload.reason ?? '';
            node.queueReworkFromNodeId = payload.fromNodeId ?? null;
            this.markLastNode(instance, node);
            this.resetRetryState(node);
            break;
          }
        }
        clearNodeQueueFields(node);
        node.status = 'REWORK';
        this.markLastNode(instance, node);
        this.resetRetryState(node);
        node.reworkCount = (node.reworkCount ?? 0) + 1;
        node.reworkedAt = new Date();
        await this.runNodeHook('onNodeRework', instance, node, [instance, node, payload]);
        break;
      }
      case 'completeRework': {
        this.resetRetryState(node);
        // 重置产物：旧产物 key 挪入垃圾桶（save: false，统一随本次转移落库）
        for (const key of getArtifactKeys(instance, node.nodeId, node.name)) {
          await removeKey(instance, key, { save: false });
        }
        this.writeArtifacts(instance, node, payload.artifacts);
        node.prefilledInput = null;
        node.status = 'DONE';
        this.markLastNode(instance, node);
        // 下游 REJECT 且全部上游就绪 → 复工；扇入场景下仍有其他上游在返工时保持 REJECT，
        // 等最后一个上游完成返工再统一唤醒，避免用旧产物提前恢复。
        // 同时唤醒因扇出等待本节点而停在 READY 的下游。
        await this.advanceDownstreams(instance, node, ctx);
        this.refreshCurrentNodeNames(instance);
        this.markFinishedIfNeeded(instance);
        this.evaluateSlotRelease(instance);
        await this.saveMidwayInApply(instance, ctx);
        try {
          await this.runNodeHook('onNodeDone', instance, node, [instance, node], true);
        } catch (err) {
          logger.warn(
            { component: 'workflow-engine', instanceId: instance._id.toString(), nodeId: node.nodeId, err },
            'onNodeDone failed (best-effort, transition kept)',
          );
        }
        break;
      }
      case 'resume': {
        if (isControlledNode(node)) {
          const gate = await this.gateControlledNode(
            instance,
            node,
            'RESUME',
            'RUNNING',
            undefined,
            attempts,
          );
          if (gate.outcome === 'QUEUED') {
            node.status = 'QUEUED';
            node.queuedAt = gate.queuedAt;
            node.queueIntent = 'RESUME';
            node.queueTargetStatus = 'RUNNING';
            node.queueReworkReason = null;
            node.queueReworkFromNodeId = null;
            this.markLastNode(instance, node);
            this.resetRetryState(node);
            break;
          }
        }
        clearNodeQueueFields(node);
        node.status = 'RUNNING';
        this.markLastNode(instance, node);
        this.resetRetryState(node);
        await this.runNodeHook('onNodeResume', instance, node, [instance, node]);
        break;
      }
      case 'fail': {
        // 失败：阻断流程（非 DONE 下游永不激活），等待人工介入；不触发会话 hook
        // （SESSION_STUCK 来源会话已 ended；LLM_REPORTED 来源会话保留供人类对话介入；
        //  MANUAL（人工「立即失败」）来源由服务层在转移落库后中断会话）
        node.status = 'FAILED';
        this.markLastNode(instance, node);
        // 保留 retryCount（展示与排查），只清调度字段
        this.clearRetrySchedule(node);
        node.failInfo = {
          reason: payload.reason ?? '',
          source: payload.source ?? 'LLM_REPORTED',
          at: new Date(),
        };
        break;
      }
      case 'retryExhausted': {
        // 中断自动重试次数用尽：与 fail 同为阻断语义，但来源固定并保留 retryCount
        node.status = 'RETRY_FAILED';
        this.markLastNode(instance, node);
        this.clearRetrySchedule(node);
        node.failInfo = {
          reason: payload.reason ?? '',
          source: 'RETRY_EXHAUSTED',
          at: new Date(),
        };
        break;
      }
      case 'resumeFailed': {
        // 人工在节点会话中给出指示后由 LLM 调用恢复；会话仍在，无需 hook。
        // 返工周期内的故障恢复必须回到 REWORK（而非 RUNNING），否则只能走 complete，
        // 无法完成返工（completeRework 要求 REWORK），返工态下游永远等不到复工。
        // 并发：不排队、不阻塞 MCP 回执；未持槽时温和超额占用（保留同实例排队项作为内部排空标记）。
        node.status = this.restoreRunningStatus(instance, node);
        this.markLastNode(instance, node);
        this.resetRetryState(node);
        node.failInfo = null;
        if (isControlledNode(node)) {
          if (instance.concurrencySlotHeld !== true) {
            instance.concurrencySlotHeld = true;
            instance.concurrencySlotAcquiredAt = new Date();
          }
          if (hasQueuedNode(instance.nodes)) {
            recordSiblingDrain(instance._id);
          }
        }
        break;
      }
      case 'restart': {
        // 会话失败/卡住时人工重启：清失败/打回标记与重试状态，关闭旧会话拉起全新会话。
        // 返工周期内（存在 REJECT 下游）恢复为 REWORK，保留「待完成返工」语义。
        const targetStatus = resolveRestartTargetStatus(
          instance as never,
          node as never,
        ) as QueueTargetStatus;
        node.failInfo = null;
        node.rejectInfo = null;
        this.resetRetryState(node);
        // 如果提供了新 agentConfig，更新节点快照（入队也需持久化）
        if (payload.agentConfig) {
          node.agentConfig = payload.agentConfig;
        }
        if (isControlledNode(node)) {
          const gate = await this.gateControlledNode(
            instance,
            node,
            'RESTART',
            targetStatus,
            undefined,
            attempts,
          );
          if (gate.outcome === 'QUEUED') {
            node.status = 'QUEUED';
            node.queuedAt = gate.queuedAt;
            node.queueIntent = 'RESTART';
            node.queueTargetStatus = targetStatus;
            node.queueReworkReason = null;
            node.queueReworkFromNodeId = null;
            this.markLastNode(instance, node);
            break;
          }
          clearNodeQueueFields(node);
          node.status = targetStatus;
          this.markLastNode(instance, node);
          await this.runHookSequential('onNodeRestart', [instance, node, payload]);
          break;
        }
        clearNodeQueueFields(node);
        node.status = targetStatus;
        this.markLastNode(instance, node);
        await this.runHookSequential('onNodeRestart', [instance, node, payload]);
        break;
      }
    }
  }

  /**
   * 出队激活 / 同实例兄弟 QUEUED 节点排空（调用方必须已持有实例锁）。
   * 同一实例一次保存：按 queueIntent/queueTargetStatus 恢复目标态并执行对应 hook；
   * 单节点 hook 失败转 FAILED(SESSION_START_FAILED) 并继续其余节点；全部失败则清队列释放槽位。
   */
  async activateQueuedNodesLocked(
    instance: WorkflowInstanceDoc,
    options: {
      mode: 'dequeue' | 'sibling';
      controllerId?: string;
      queueSeq?: number;
      claimToken?: string;
      now?: Date;
    },
  ): Promise<{
    activated: number;
    failed: number;
    released: boolean;
    remainingQueued: number;
    skippedClaimMismatch?: boolean;
  }> {
    const now = options.now ?? new Date();
    const instanceId = instance._id.toString();
    if (options.mode === 'dequeue') {
      const matchesClaim =
        instance.queueClaimedAt != null &&
        (instance.queueClaimExpiresAt == null || new Date(instance.queueClaimExpiresAt).getTime() > now.getTime()) &&
        String(instance.queueControllerId ?? '') === String(options.controllerId ?? '') &&
        instance.queueSeq === options.queueSeq &&
        instance.queueClaimToken === options.claimToken;
      if (!matchesClaim) {
        return { activated: 0, failed: 0, released: false, remainingQueued: 0, skippedClaimMismatch: true };
      }
    }

    const snapshot = captureExecutionEpochSnapshot(instance);
    const advanced = new Set<string>();
    const eligible = instance.nodes.filter((node) =>
      isQueueEligibleNode(instance as never, node as never),
    );
    let activated = 0;
    let failed = 0;

    for (const node of eligible) {
      const sessionBefore = node.sessionId ? String(node.sessionId) : null;
      const oldEpoch = normalizeExecutionEpoch(node);
      const intent = (node.queueIntent ?? 'START') as QueueIntent;
      const targetStatus = (node.queueTargetStatus ?? 'RUNNING') as QueueTargetStatus;
      const reworkReason = node.queueReworkReason ?? '';
      const reworkFromNodeId = node.queueReworkFromNodeId ?? null;
      const agentConfig = node.agentConfig ?? null;
      if (sessionBefore) {
        cancelSessionIdleWaiters({ sessionId: sessionBefore, executionEpoch: oldEpoch });
      }
      await this.withNodeGate(instanceId, node.nodeId, async () => {
        clearNodeQueueFields(node);
        try {
          if (intent === 'REWORK') {
            node.status = 'REWORK';
            node.reworkCount = (node.reworkCount ?? 0) + 1;
            node.reworkedAt = now;
            this.resetRetryState(node);
            this.markLastNode(instance, node);
            await this.runNodeHook('onNodeRework', instance, node, [
              instance,
              node,
              { reason: reworkReason, fromNodeId: reworkFromNodeId },
            ]);
          } else if (intent === 'RESUME') {
            node.status = 'RUNNING';
            this.resetRetryState(node);
            this.markLastNode(instance, node);
            await this.runNodeHook('onNodeResume', instance, node, [instance, node]);
          } else if (intent === 'RESTART') {
            const target: QueueTargetStatus = targetStatus === 'REWORK' ? 'REWORK' : 'RUNNING';
            node.status = target;
            node.failInfo = null;
            node.rejectInfo = null;
            this.resetRetryState(node);
            if (agentConfig) node.agentConfig = agentConfig;
            this.markLastNode(instance, node);
            const restartPayload = {
              agentConfig,
              ...(sessionBefore ? { retiredSessionId: sessionBefore } : {}),
              newExecutionEpoch: oldEpoch,
            };
            await this.runNodeHook('onNodeRestart', instance, node, [
              instance,
              node,
              restartPayload,
            ]);
          } else {
            node.status = 'RUNNING';
            node.startedAt = node.startedAt ?? now;
            this.resetRetryState(node);
            this.markLastNode(instance, node);
            await this.runNodeHook('onNodeStart', instance, node, [instance, node]);
          }
          activated += 1;
        } catch (err) {
          failed += 1;
          clearNodeQueueFields(node);
          node.status = 'FAILED';
          node.failInfo = {
            reason: sanitizeActivationFailureReason(err),
            source: 'SESSION_START_FAILED',
            at: now,
          };
          this.resetRetryState(node);
          this.markLastNode(instance, node);
          const newSessionId = node.sessionId ? String(node.sessionId) : null;
          if (newSessionId && newSessionId !== sessionBefore) {
            await this.runHookSequential('onNodeSessionOrphaned', [instance, [newSessionId]], true);
            node.sessionId = undefined;
          }
          workflowConcurrencyScheduler.logActivationFailed({
            controllerId: options.controllerId ?? (instance.controllerId ? String(instance.controllerId) : undefined),
            workflowInstanceId: instanceId,
            nodeId: node.nodeId,
            queueSeq: options.queueSeq ?? instance.queueSeq ?? null,
            reason: sanitizeActivationFailureReason(err),
          });
        }
        // hook 完成后统一推进代次（预保存 hook 期间保持 DB 持久化值 E 供 retire fence 校验）
        advanceExecutionEpoch(node);
        advanced.add(node.nodeId);
      });
    }

    this.refreshCurrentNodeNames(instance);
    const remainingQueued = instance.nodes.filter((node) => node.status === 'QUEUED').length;
    let wakeControllerId: string | null = null;
    let scheduleSibling = false;
    let released = false;

    if (options.mode === 'dequeue') {
      const active = hasActiveControlledNode(instance.nodes);
      instance.queueClaimedAt = null;
      instance.queueClaimExpiresAt = null;
      instance.queueClaimToken = null;
      if (activated > 0 || active) {
        instance.concurrencySlotHeld = true;
        instance.concurrencySlotAcquiredAt = instance.concurrencySlotAcquiredAt ?? now;
        if (remainingQueued > 0) {
          scheduleSibling = true;
        } else {
          instance.queueControllerId = null;
          instance.queueSeq = null;
          instance.queueQueuedAt = null;
        }
      } else {
        const controllerId =
          options.controllerId ??
          (instance.controllerId ? String(instance.controllerId) : null);
        instance.concurrencySlotHeld = false;
        instance.concurrencySlotAcquiredAt = null;
        instance.queueControllerId = null;
        instance.queueSeq = null;
        instance.queueQueuedAt = null;
        released = true;
        wakeControllerId = controllerId;
      }
    } else {
      // sibling drain
      if (remainingQueued > 0) {
        // 保留队列项作为内部继承排空标记
        instance.queueClaimedAt = null;
        instance.queueClaimExpiresAt = null;
        instance.queueClaimToken = null;
      } else {
        instance.queueControllerId = null;
        instance.queueSeq = null;
        instance.queueQueuedAt = null;
        instance.queueClaimedAt = null;
        instance.queueClaimExpiresAt = null;
        instance.queueClaimToken = null;
      }
      if (!hasActiveControlledNode(instance.nodes) && instance.concurrencySlotHeld === true) {
        instance.concurrencySlotHeld = false;
        instance.concurrencySlotAcquiredAt = null;
        released = true;
        wakeControllerId = instance.controllerId ? String(instance.controllerId) : null;
      }
    }

    // 激活后仅对变更节点做精准条件保存（过滤依据激活前快照 epoch，即使 mock 无 updateOne 也推进内存代次）
    const saved = await saveInstanceWithFence(instance, snapshot, {});
    if (saved.modifiedCount === 0) {
      throw new FenceConflictError('队列激活条件落库冲突');
    }
    void advanced;

    if (wakeControllerId) recordWake(wakeControllerId);
    if (scheduleSibling) recordSiblingDrain(instanceId);
    if (activated > 0) {
      logger.info(
        {
          component: 'workflow-engine',
          event: 'queue.dequeued.activated',
          workflowInstanceId: instanceId,
          mode: options.mode,
          activated,
          failed,
          remainingQueued,
        },
        'queued workflow nodes activated',
      );
    }
    return { activated, failed, released, remainingQueued };
  }

  /** 记录最后执行过的节点（实例对外状态展示用；级联转移时后调用者覆盖先调用者） */
  private markLastNode(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc): void {
    instance.lastNodeName = node.name;
    instance.lastNodeStatus = node.status;
  }

  /**
   * 复位本 episode 的全部重试字段（推进/人工操作时调用）。
   * 只有推进或人工干预才结束「中断 episode」，重试成功发送提示词不复位（D1 防死循环）。
   */
  private resetRetryState(node: WorkflowNodeDoc): void {
    node.retryCount = 0;
    this.clearRetrySchedule(node);
  }

  /** 只清调度字段，保留 retryCount（fail / retryExhausted 保留展示与排查） */
  private clearRetrySchedule(node: WorkflowNodeDoc): void {
    node.nextRetryAt = null;
    node.retryPhase = null;
    node.retryDeadlineAt = null;
    node.retryTrigger = null;
  }

  /** 受控节点激活门控：返回 INHERIT/ACQUIRED/QUEUED，并同步实例内存槽位/队列字段与补偿记录。 */
  private async gateControlledNode(
    instance: WorkflowInstanceDoc,
    _node: WorkflowNodeDoc,
    intent: QueueIntent,
    targetStatus: QueueTargetStatus,
    reworkContext: QueueReworkContext | undefined,
    attempts: ActivationAttempt[],
  ) {
    const result = await workflowConcurrencyScheduler.gateControlledActivation({
      instance: instance as never,
      node: _node as never,
      intent,
      targetStatus,
      reworkContext,
    });
    if (result.outcome === 'ACQUIRED') {
      syncSlotFields(instance, result);
      attempts.push({
        kind: 'slot',
        controllerId: result.controllerId,
        acquiredAt: result.acquiredAt,
      });
    } else if (result.outcome === 'QUEUED') {
      syncQueueFields(instance, result);
      if (!result.reuseExisting) {
        attempts.push({
          kind: 'queue',
          controllerId: result.controllerId,
          queueSeq: result.queueSeq,
        });
      }
    }
    return result;
  }

  private async saveMidwayInApply(
    instance: WorkflowInstanceDoc,
    ctx: TransitionRunContext,
  ): Promise<void> {
    this.finalizeNodeEpochs(instance, ctx.snapshot, ctx.advanced);
    let saved = await saveInstanceWithFence(instance, ctx.snapshot, {});
    if (saved.modifiedCount === 0) {
      const newSessionIds = collectNewSessionIds(instance, ctx.sessionsBefore);
      if (newSessionIds.length > 0) {
        // 复用已创建会话仅重试一次条件绑定，不重放预保存 hook
        saved = await saveInstanceWithFence(instance, ctx.snapshot, {});
        if (saved.modifiedCount === 0) {
          throw new FenceConflictError(
            '工作流实例在中间保存时代次已变化：已创建新会话已保留，不重复执行转移 hook',
          );
        }
      } else {
        throw new FenceConflictError('工作流实例在中间保存时代次已变化');
      }
    }
    // 刷新持久化基线：最终保存仅包含上次保存后真正再次变化的节点/顶层字段
    ctx.snapshot = captureExecutionEpochSnapshot(instance);
    ctx.committed = true;
  }

  /** READY 节点的激活评估：上游全部 DONE 后按类型推进 */
  private async maybeActivate(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    ctx: TransitionRunContext,
  ): Promise<void> {
    if (node.status !== 'READY') return;
    if (!this.upstreamsAllDone(instance, node)) return;

    if (node.type === 'FLAG') {
      // FLAG 节点透传：自身 DONE，不产生会话，直接接力下游。
      // 下游可能是被打回后等待上游返工完成的 REJECT 节点，此时应 resume 而非 start。
      node.status = 'DONE';
      this.markLastNode(instance, node);
      await this.advanceDownstreams(instance, node, ctx);
      return;
    }

    if (node.type === 'AI') {
      const gate = await this.gateControlledNode(
        instance,
        node,
        'START',
        'RUNNING',
        undefined,
        ctx.attempts,
      );
      if (gate.outcome === 'QUEUED') {
        node.status = 'QUEUED';
        node.queuedAt = gate.queuedAt;
        node.queueIntent = 'START';
        node.queueTargetStatus = 'RUNNING';
        node.queueReworkReason = null;
        node.queueReworkFromNodeId = null;
        this.markLastNode(instance, node);
        return;
      }
      clearNodeQueueFields(node);
      await this.runNodeHook('onNodeStart', instance, node, [instance, node]);
    } else {
      clearNodeQueueFields(node);
    }
    node.status = 'RUNNING';
    node.startedAt = node.startedAt ?? new Date();
  }

  private upstreamsOf(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc): WorkflowNodeDoc[] {
    const upstreamIds = new Set(node.dependsOn ?? []);
    return instance.nodes.filter((n) => upstreamIds.has(n.nodeId));
  }

  private downstreamsOf(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc): WorkflowNodeDoc[] {
    return instance.nodes.filter((n) => (n.dependsOn ?? []).includes(node.nodeId));
  }

  private upstreamsAllDone(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc): boolean {
    return this.upstreamsOf(instance, node).every((n) => n.status === 'DONE');
  }

  /**
   * 推进下游（complete / completeRework / FLAG 透传共用）：
   * - REJECT：仅当全部上游 DONE 时 resume（多上游返工必须等齐，否则会用旧产物提前复工）
   * - INITIALIZING / READY：start（未满足上游条件时由 maybeActivate 保持 READY）
   * - RUNNING / DONE / REWORK / FAILED 等已激活或被阻断的兄弟下游：保持原状
   */
  private async advanceDownstreams(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    ctx: TransitionRunContext,
  ): Promise<void> {
    for (const downstream of this.downstreamsOf(instance, node)) {
      if (downstream.status === 'REJECT') {
        if (this.upstreamsAllDone(instance, downstream)) {
          await this.apply(instance, downstream, 'resume', {}, ctx);
        }
        continue;
      }
      if (downstream.status === 'INITIALIZING' || downstream.status === 'READY') {
        await this.apply(instance, downstream, 'start', {}, ctx);
      }
    }
  }

  /** 打回目标解析：FLAG 自动穿透到真实非 FLAG 上游（与 start 的 FLAG 透传语义对称） */
  private collectReworkTargets(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    targets: Map<string, WorkflowNodeDoc>,
    flagNodes: Map<string, WorkflowNodeDoc>,
  ): void {
    if (node.type !== 'FLAG') {
      targets.set(node.nodeId, node);
      return;
    }
    flagNodes.set(node.nodeId, node);
    for (const upstream of this.upstreamsOf(instance, node)) {
      this.collectReworkTargets(instance, upstream, targets, flagNodes);
    }
  }

  /**
   * 故障恢复（restart / resumeFailed）后的运行状态：
   * 直接或穿透 FLAG 后存在 REJECT 下游说明节点处于返工周期，必须回到 REWORK 才能通过
   * completeRework 闭环；否则维持既有行为回到 RUNNING。
   * 与 collectReworkTargets 的向上穿透对称：A→FLAG→B 中 B 打回后，A 的直接下游只有 FLAG，
   * 必须继续穿透 FLAG 才能发现 B=REJECT（多级 FLAG 链同样生效）。
   */
  private restoreRunningStatus(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc): string {
    const visited = new Set<string>([node.nodeId]);
    return this.hasRejectThroughFlags(instance, node, visited) ? 'REWORK' : 'RUNNING';
  }

  /** 递归穿透 FLAG 下游查找 REJECT；visited 防御脏数据成环 */
  private hasRejectThroughFlags(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    visited: Set<string>,
  ): boolean {
    for (const downstream of this.downstreamsOf(instance, node)) {
      if (downstream.status === 'REJECT') return true;
      if (downstream.type !== 'FLAG' || visited.has(downstream.nodeId)) continue;
      visited.add(downstream.nodeId);
      if (this.hasRejectThroughFlags(instance, downstream, visited)) return true;
    }
    return false;
  }

  private writeArtifacts(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    artifacts?: { title: string; value: string }[],
  ): void {
    for (const artifact of artifacts ?? []) {
      // putValue 负责 Mongoose Map 不兼容字符（`.` / `$`）的编码
      putValue(instance, artifactKey(node.nodeId, node.name, artifact.title), artifact.value);
    }
  }

  /** 实例对外状态 = 全部 RUNNING 节点名 */
  private refreshCurrentNodeNames(instance: WorkflowInstanceDoc): void {
    const names = instance.nodes.filter((n) => n.status === 'RUNNING').map((n) => n.name);
    instance.currentNodeNames.splice(0, instance.currentNodeNames.length, ...names);
  }
}

export const workflowEngine = new WorkflowEngine();

/** 收集实例节点当前绑定的会话 id（用于识别一次转移期间新建的会话） */
function collectNewSessionIds(
  instance: WorkflowInstanceDoc | null,
  sessionsBefore: Set<string>,
): string[] {
  return collectSessionIds(instance).filter((id) => !sessionsBefore.has(id));
}

function collectSessionIds(instance: WorkflowInstanceDoc | null): string[] {
  if (!instance) return [];
  const ids: string[] = [];
  for (const node of instance.nodes ?? []) {
    if (node.sessionId) ids.push(String(node.sessionId));
  }
  return ids;
}


function sanitizeActivationFailureReason(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '节点启动失败';
  return raw.replace(/\s+/g, ' ').trim().slice(0, 300) || '节点启动失败';
}
