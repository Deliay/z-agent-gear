import { WorkflowInstance } from '../../models/workflow-instance.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { KeyedMutex } from '../keyed-mutex.js';
import { artifactKey, getArtifactKeys, removeKey, addRejectRecord } from './blackboard.js';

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
  rejectInfo?: { reason: string; fromNodeId?: string | null; at: Date } | null;
  failInfo?: { reason: string; source: string; at: Date } | null;
  agentConfig?: {
    acpServerType: string;
    modeId?: string | null;
    modelId?: string | null;
    initNewWorktree: boolean;
  } | null;
}

/** 引擎可操作的最小实例结构 */
export interface WorkflowInstanceDoc {
  _id: { toString(): string };
  userId: { toString(): string };
  controllerId: { toString(): string };
  workspaceId: { toString(): string };
  /** 租户工作区 id（多租户二期；引擎建节点会话继承，显式传值绕过 ALS） */
  resourceWorkspaceId?: { toString(): string } | null;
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
  onNodeRestart?(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc, payload: TransitionPayload): Promise<void>;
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

class WorkflowEngine {
  private hooks: EngineHooks = {};

  /** 注册副作用 hook（Orchestrator 在服务启动时调用） */
  registerHooks(hooks: EngineHooks): void {
    this.hooks = { ...this.hooks, ...hooks };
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
    return transitionMutex.runExclusive(instanceId, () =>
      task({
        transition: (nodeId, event, payload = {}) =>
          this.transitionUnlocked(instanceId, nodeId, event, payload),
      }),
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
  ): Promise<WorkflowNodeDoc> {
    const instance = (await WorkflowInstance.findById(instanceId)) as unknown as WorkflowInstanceDoc | null;
    if (!instance) {
      throw new Error(`工作流实例不存在：${instanceId}`);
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
    // 记录本次转移前已绑定的会话：apply 期间新建的会话若最终未落库，需要 best-effort 清理
    const sessionsBefore = new Set(collectSessionIds(instance));
    const finishedBefore = Boolean(instance.finishedAt);
    const eventByNode = new Map<string, WorkflowEvent>();

    try {
      await this.apply(instance, node, event, payload, eventByNode);
    } catch (err) {
      await this.cleanupOrphanSessions(instance, sessionsBefore);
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
      if (finishedNow) {
        instance.finishedAt = new Date();
      }
      await instance.save();

      changes = instance.nodes
        .filter((n) => statusBefore.get(n.nodeId) !== n.status)
        .map((n) => ({ node: n, event: eventByNode.get(n.nodeId) ?? event }));
    } catch (err) {
      // 落库失败：本转移新建的会话大概率只存在于内存，best-effort 关闭避免孤儿
      await this.cleanupOrphanSessions(instance, sessionsBefore);
      throw err;
    }

    if (changes.length > 0) {
      // 这里同步发起 hook，但快照捕获实际发生在 syncNodeStatus 的首个 await（findByNode）之后；
      // 保证来自「findOne 查询先于 onWorkflowFinished 的 deleteMany 发出」——旧登记行仍能被读到。
      // 随后 fire-and-forget：不 await、不进 transitionMutex，失败只告警，绝不回流工作流流转。
      try {
        const pending = this.hooks.onNodesTransitioned?.(instance, changes);
        void Promise.resolve(pending).catch((err: unknown) => {
          rootLogger.warn({ component: 'workflow-engine', err }, 'onNodesTransitioned failed');
        });
      } catch (err) {
        rootLogger.warn({ component: 'workflow-engine', err }, 'onNodesTransitioned failed');
      }
    }

    if (finishedNow) {
      await this.hooks.onWorkflowFinished?.(instance);
    }
    return node;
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
        const fresh = (await WorkflowInstance.findById(instance._id).lean()) as unknown as
          | WorkflowInstanceDoc
          | null;
        persisted = new Set(collectSessionIds(fresh));
      } catch {
        // DB 复核失败：按未落库处理（转移失败场景下新建会话大概率未持久化）
      }
      const orphans = created.filter((id) => !persisted.has(id));
      if (orphans.length === 0) return;
      await this.hooks.onNodeSessionOrphaned?.(instance, orphans);
      rootLogger.warn(
        { component: 'workflow-engine', instanceId: instance._id.toString(), sessionIds: orphans },
        'orphan sessions cleaned after failed transition',
      );
    } catch (err) {
      rootLogger.warn({ component: 'workflow-engine', err }, 'cleanup orphan sessions failed');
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
    eventByNode?: Map<string, WorkflowEvent>,
  ): Promise<void> {
    const rule = TRANSITIONS[event];
    if (!rule.from.includes(node.status)) {
      throw new Error(
        `节点「${node.name}」当前状态为 ${node.status}，不允许执行「${EVENT_LABEL[event]}」（${event}）`,
      );
    }
    eventByNode?.set(node.nodeId, event);

    switch (event) {
      case 'start': {
        node.status = 'READY';
        await this.maybeActivate(instance, node, eventByNode);
        // FLAG 透传已在 maybeActivate 内按时间序记录，避免覆盖下游
        if (node.type !== 'FLAG') this.markLastNode(instance, node);
        break;
      }
      case 'complete': {
        this.resetRetryState(node);
        this.writeArtifacts(instance, node, payload.artifacts);
        node.status = 'DONE';
        this.markLastNode(instance, node);
        // 先推进下游再结束本会话：
        // - 下游 REJECT（链式打回场景：下游在打回更上游时自身被打回）→ resume 复工
        // - 其余 → start（新建会话/激活）
        for (const downstream of this.downstreamsOf(instance, node)) {
          if (downstream.status === 'REJECT') {
            await this.apply(instance, downstream, 'resume', {}, eventByNode);
          } else {
            await this.apply(instance, downstream, 'start', {}, eventByNode);
          }
        }
        // 先落库再结束本会话：onNodeDone 关闭会话会触发兜底检查（读取 DB 节点状态），
        // 若此时新状态未持久化，兜底逻辑会误读节点仍为 RUNNING 而错误 resume 会话。
        // finishedAt 必须在此处一并持久化：onNodeDone 仅 best-effort，失败不得回滚完成语义。
        this.refreshCurrentNodeNames(instance);
        this.markFinishedIfNeeded(instance);
        await instance.save();
        try {
          await this.hooks.onNodeDone?.(instance, node);
        } catch (err) {
          rootLogger.warn(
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
        node.status = 'REJECT';
        node.rejectInfo = { reason: payload.reason ?? '', fromNodeId: payload.fromNodeId ?? null, at: new Date() };
        this.resetRetryState(node);
        this.markLastNode(instance, node);
        // 打回记录随本次转移统一落库（save: false），避免 hook 失败留下半提交脏状态
        await addRejectRecord(instance, node.nodeId, payload.reason ?? '', payload.fromNodeId, { save: false });
        // 触发直接上游 REWORK（可通过 targetNodeIds 限定范围）
        const targets = payload.targetNodeIds ? new Set(payload.targetNodeIds) : null;
        for (const upstream of upstreams) {
          if (targets && !targets.has(upstream.nodeId)) continue;
          if (TRANSITIONS.rework.from.includes(upstream.status)) {
            await this.apply(
              instance,
              upstream,
              'rework',
              { reason: payload.reason, fromNodeId: node.nodeId },
              eventByNode,
            );
          }
        }
        break;
      }
      case 'rework': {
        node.status = 'REWORK';
        this.markLastNode(instance, node);
        this.resetRetryState(node);
        node.reworkCount = (node.reworkCount ?? 0) + 1;
        node.reworkedAt = new Date();
        await this.hooks.onNodeRework?.(instance, node, payload);
        break;
      }
      case 'completeRework': {
        this.resetRetryState(node);
        // 重置产物：旧产物 key 挪入垃圾桶（save: false，统一随本次转移落库）
        for (const key of getArtifactKeys(instance, node.nodeId, node.name)) {
          await removeKey(instance, key, { save: false });
        }
        this.writeArtifacts(instance, node, payload.artifacts);
        node.status = 'DONE';
        this.markLastNode(instance, node);
        // 通知下游 REJECT 节点复工
        for (const downstream of this.downstreamsOf(instance, node)) {
          if (downstream.status === 'REJECT') {
            await this.apply(instance, downstream, 'resume', {}, eventByNode);
          }
        }
        this.refreshCurrentNodeNames(instance);
        this.markFinishedIfNeeded(instance);
        await instance.save();
        try {
          await this.hooks.onNodeDone?.(instance, node);
        } catch (err) {
          rootLogger.warn(
            { component: 'workflow-engine', instanceId: instance._id.toString(), nodeId: node.nodeId, err },
            'onNodeDone failed (best-effort, transition kept)',
          );
        }
        break;
      }
      case 'resume': {
        node.status = 'RUNNING';
        this.markLastNode(instance, node);
        this.resetRetryState(node);
        await this.hooks.onNodeResume?.(instance, node);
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
        // 人工在节点会话中给出指示后由 LLM 调用恢复；会话仍在，无需 hook
        node.status = 'RUNNING';
        this.markLastNode(instance, node);
        this.resetRetryState(node);
        node.failInfo = null;
        break;
      }
      case 'restart': {
        // 会话失败/卡住时人工重启：清失败/打回标记与重试状态，关闭旧会话拉起全新会话
        node.status = 'RUNNING';
        node.failInfo = null;
        node.rejectInfo = null;
        this.resetRetryState(node);
        // 如果提供了新 agentConfig，更新节点快照
        if (payload.agentConfig) {
          node.agentConfig = payload.agentConfig;
        }
        this.markLastNode(instance, node);
        await this.hooks.onNodeRestart?.(instance, node, payload);
        break;
      }
    }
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

  /** READY 节点的激活评估：上游全部 DONE 后按类型推进 */
  private async maybeActivate(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    eventByNode?: Map<string, WorkflowEvent>,
  ): Promise<void> {
    if (node.status !== 'READY') return;
    if (!this.upstreamsAllDone(instance, node)) return;

    if (node.type === 'FLAG') {
      // FLAG 节点透传：自身 DONE，不产生会话，直接接力下游
      node.status = 'DONE';
      this.markLastNode(instance, node);
      for (const downstream of this.downstreamsOf(instance, node)) {
        await this.apply(instance, downstream, 'start', {}, eventByNode);
      }
      return;
    }

    if (node.type === 'AI') {
      await this.hooks.onNodeStart?.(instance, node);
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

  private writeArtifacts(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    artifacts?: { title: string; value: string }[],
  ): void {
    for (const artifact of artifacts ?? []) {
      const key = artifactKey(node.nodeId, node.name, artifact.title);
      instance.blackboard.set(key, artifact.value);
      instance.blackboardUpdatedAt.set(key, new Date());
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
function collectSessionIds(instance: WorkflowInstanceDoc | null): string[] {
  if (!instance) return [];
  const ids: string[] = [];
  for (const node of instance.nodes ?? []) {
    if (node.sessionId) ids.push(String(node.sessionId));
  }
  return ids;
}
