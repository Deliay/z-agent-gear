import { sessionService } from '../session.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { withSpan } from '../../observability/trace.js';
import { todoService } from '../todo-service.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { McpServer } from '../../models/mcp-server.js';
import {
  workflowEngine,
  type WorkflowInstanceDoc,
  type WorkflowNodeDoc,
  type TransitionPayload,
} from './engine.js';
import { getArtifactKeys, getValue } from './blackboard.js';
import { PLATFORM_SERVER_NAME } from './tool-handlers.js';
import { ADMIN_PLATFORM_SERVER_NAME, ensureAdminToolsServer } from './admin-tools.js';
import { initialModeModel, loadNodeConfig } from './node-config.js';
import { cancelInterruptionRetry, scheduleInterruptionRetry } from './interrupt-retry.js';
import { compactCoordinator } from './compact.js';
import { isReentrantLockError } from '../keyed-mutex.js';
import { workflowStageBranchSuffix } from './worktree-utils.js';
import { WORKFLOW_SYSTEM_PROMPT, FALLBACK_PROMPT, IDLE_NUDGE_PROMPT, RESUME_CONTINUE_PROMPT, buildReworkSection } from './prompts.js';
import { runWithWorkspace } from '../workspace-context.js';
import { runWithInstanceSystemWorkspace } from './workflow-system-workspace.js';
import { normalizeExecutionEpoch, normalizeSessionId } from './execution-fence.js';
import { cancelSessionIdleWaiters } from '../session-idle-waiter.js';

const logger = rootLogger.child({ component: 'workflow-orchestrator' });

// 提示词常量从 prompts.ts 统一导出（interrupt-retry 复用，避免循环依赖）；此处重导出保持既有引用口径
export { WORKFLOW_SYSTEM_PROMPT, FALLBACK_PROMPT, IDLE_NUDGE_PROMPT };

/** N-4：锁内兜底回环的延迟重试上限与退避基数（100ms/200ms/400ms） */
const FALLBACK_RETRY_MAX = 3;
const FALLBACK_RETRY_BASE_MS = 100;

async function resolveLean<T>(queryOrValue: unknown): Promise<T | null> {
  let resolved = queryOrValue;
  if (resolved && typeof (resolved as { lean?: unknown }).lean === 'function') {
    resolved = await (resolved as { lean: () => Promise<T | null> }).lean();
  } else if (resolved && typeof (resolved as PromiseLike<unknown>).then === 'function') {
    resolved = await (resolved as PromiseLike<unknown>);
    if (resolved && typeof (resolved as { lean?: unknown }).lean === 'function') {
      resolved = await (resolved as { lean: () => Promise<T | null> }).lean();
    }
  }
  return (resolved ?? null) as T | null;
}

class WorkflowOrchestrator {
  private engineHooks?: Parameters<typeof workflowEngine.registerHooks>[0];

  /** 注册为引擎 hook + 会话结束兜底回调（服务启动时调用一次） */
  register(): void {
    if (!this.engineHooks) {
      this.engineHooks = {
        onNodeStart: (instance, node) => this.startNodeSession(instance, node),
        onNodeRework: (instance, node, payload) => this.reworkNodeSession(instance, node, payload),
        onNodeResume: (instance, node) => this.resumeNodeSession(instance, node),
        onNodeDone: (instance, node) => this.endNodeSession(instance, node),
        onNodeRestart: (instance, node, payload) => this.restartNodeSession(instance, node, payload),
        onNodeRestartRetire: (instance, node, payload) => this.retireNodeRestartSession(instance, node, payload),
        onNodeSessionOrphaned: (instance, sessionIds) => this.closeOrphanedSessions(instance, sessionIds),
      };
    }
    workflowEngine.registerHooks(this.engineHooks);
    sessionService.onSessionEnded((sessionId) => this.handleSessionEnded(sessionId));
    sessionService.onSessionRemoved((sessionId) => this.handleSessionRemoved(sessionId));
    sessionService.onSessionIdled((sessionId) => this.handleSessionIdled(sessionId));
    // 控制器上报的 `session:status` 全量事件：`ended` 是「Agent 进程异常退出 / 控制器失败 / 断连超时」
    // 等意外结束的唯一来源（controller-api 直接写库并 publish，不经过 agent-api 的 close/updateStatus）。
    // 与 close() 回调、stop ack、重试管线自身 close 产生的 ended 由排期 CAS（retryCount 快照 +
    // retryPhase 预期值）与前置过滤天然去重。
    sessionService.onSessionStatus((event) => this.handleSessionStatusEvent(event));
  }

  /** 通用状态通道分流：ended → 中断自动重试排期；running/裸 idling → 压缩流程观察/兜底重置 */
  private async handleSessionStatusEvent(event: { sessionId: string; status: string; promptCompleted?: boolean; requiresAction?: boolean; reason?: string }): Promise<void> {
    if (event.status === 'running') {
      const workflowInstanceId = compactCoordinator.getWorkflowInstanceIdForSession?.(event.sessionId) ?? null;
      try {
        compactCoordinator.onSessionStatusEvent(event);
      } catch (err) {
        logger.warn(
          {
            event: 'compact-session-status-handle-failed',
            workflowInstanceId,
            sessionId: event.sessionId,
            status: event.status,
            err,
          },
          'handle compact session status event failed',
        );
      }
      return;
    }
    if (event.status === 'idling') {
      if (event.promptCompleted !== true) {
        const workflowInstanceId = compactCoordinator.getWorkflowInstanceIdForSession?.(event.sessionId) ?? null;
        try {
          compactCoordinator.onSessionStatusEvent(event);
        } catch (err) {
          logger.warn(
            {
              event: 'compact-session-status-handle-failed',
              workflowInstanceId,
              sessionId: event.sessionId,
              status: event.status,
              err,
            },
            'handle compact session status event failed',
          );
        }
      }
      return;
    }
    if (event.status !== 'ended') return;
    const controlled =
      event.reason === 'resource_scope_release' ||
      sessionService.isControlledStop?.(event.sessionId) === true;
    if (controlled) {
      try {
        await this.cancelControlledSessionRetry(event.sessionId);
      } catch (err) {
        logger.warn(
          { event: 'controlled-session-ended-handle-failed', sessionId: event.sessionId, err },
          'handle controlled session ended failed',
        );
      }
      return;
    }
    void this.handleSessionEnded(event.sessionId).catch((err) => {
      logger.warn({ event: 'session-ended-handle-failed', sessionId: event.sessionId, err }, 'handle ended session failed');
    });
  }

  /** 无请求 ALS 的跨实例会话查找（不注入 workspace/tenant 过滤），仅取实例 id 后还原系统工作区 */
  private async findInstanceIdBySession(sessionId: string): Promise<string | null> {
    const instance = await runWithWorkspace(undefined, async () =>
      await resolveLean<{ _id?: unknown }>(
        WorkflowInstance.findOne({ 'nodes.sessionId': sessionId, deletedAt: null }),
      ),
    );
    const id = instance?._id;
    return id ? String(id) : null;
  }

  /**
   * 在目标实例持久化系统工作区/租户上下文内执行会话事件处理。
   * 先全局定位实例 id，再还原其系统上下文；回调内按当前绑定重新查询并过滤。
   */
  private async withSessionInstance(
    sessionId: string,
    fn: (instance: WorkflowInstanceDoc, node: WorkflowNodeDoc) => Promise<void>,
  ): Promise<void> {
    const instanceId = await this.findInstanceIdBySession(sessionId);
    if (!instanceId) return;
    await runWithInstanceSystemWorkspace(instanceId, async () => {
      // 受控 unscoped 读：存量缺失 resourceWorkspaceId 实例在系统上下文回退后仍按 _id 读取；
      // 回调内会话服务/引擎/待办仍在目标实例系统工作区上下文执行
      const instance = await runWithWorkspace(undefined, async () =>
        await resolveLean<WorkflowInstanceDoc>(
          WorkflowInstance.findOne({
            _id: instanceId,
            'nodes.sessionId': sessionId,
            deletedAt: null,
          }),
        ),
      );
      if (!instance) return;
      const node = instance.nodes.find((n) => n.sessionId?.toString() === sessionId);
      if (!node) return;
      await fn(instance, node);
    });
  }

  /** 受控关闭（资源域释放/子组收敛）引起的 ended：清除该会话绑定的自动重试排期并复位 retryCount。 */
  private async cancelControlledSessionRetry(sessionId: string): Promise<void> {
    const workflowInstanceId = compactCoordinator.getWorkflowInstanceIdForSession?.(sessionId) ?? null;
    try {
      compactCoordinator.onControlledStop(sessionId);
    } catch (err) {
      logger.warn(
        { event: 'compact-controlled-stop-cleanup-failed', workflowInstanceId, sessionId, err },
        'cleanup compact flow on controlled stop failed',
      );
    }
    await this.withSessionInstance(sessionId, async (instance, node) => {
      const expectedEpoch = normalizeExecutionEpoch(node);
      // 等待器取消不写库；仅清理旧等待器，避免引擎预保存 hook/转移窗口被外部 ended 事件推进 epoch
      cancelSessionIdleWaiters({ sessionId });
      const statusActive = node.status === 'RUNNING' || node.status === 'REWORK';
      const phaseActive = node.retryPhase === 'SCHEDULED' || node.retryPhase === 'RECONNECTING';
      if (!statusActive || !phaseActive) {
        logger.info(
          {
            event: 'retry-cancel-skipped',
            workflowInstanceId: instance._id.toString(),
            nodeId: node.nodeId,
            sessionId,
            executionEpoch: expectedEpoch,
            reason: 'not_active_retry',
            stage: 'controlled-session-ended',
          },
          'controlled session ended ignored: node not in active retry',
        );
        return;
      }
      await cancelInterruptionRetry({
        instanceId: instance._id.toString(),
        nodeId: node.nodeId,
        sessionId,
        executionEpoch: expectedEpoch,
      });
    });
  }

  /**
   * 空闲停滞检测：工作流节点会话 turn 结束（promptCompleted→idling）但节点未推进时触发。
   * 典型场景：权限审批超时 → harness 取消当前 turn → 会话空闲，节点停在 RUNNING。
   * 统一走中断自动重试排期（10 次预算 + 指数退避），超限后由 retryExhausted 转 RETRY_FAILED。
   */
  async handleSessionIdled(
    sessionId: string,
    _attempt = 0,
    expectedSnapshot?: { executionEpoch: number; sessionId: string },
  ): Promise<void> {
    if (sessionService.isControlledStop?.(sessionId) === true) {
      await this.cancelControlledSessionRetry(sessionId);
      return;
    }
    // 压缩流程路由先于无锁 DB 守卫：极快压缩 idling 可能早于引擎落库，由协调器经
    // NodeSessionGate 等待后复核最新状态；压缩轮次空闲返回 true 直接消费不排期。
    const consumedByCompact = await compactCoordinator.handleSessionIdled(sessionId);
    if (consumedByCompact) return;
    await this.withSessionInstance(sessionId, async (instance, node) => {
      if (node.status !== 'RUNNING' && node.status !== 'REWORK') return;

      await scheduleInterruptionRetry({
        instanceId: instance._id.toString(),
        nodeId: node.nodeId,
        sessionId,
        trigger: 'IDLED',
        executionEpoch: expectedSnapshot?.executionEpoch ?? normalizeExecutionEpoch(node),
      });
    });
  }

  /**
   * 会话被移除（start/resume 失败清理）：节点仍 RUNNING/REWORK 时升级 FAILED。
   */
  async handleSessionRemoved(
    sessionId: string,
    attempt = 0,
    expectedSnapshot?: { executionEpoch: number; sessionId: string },
  ): Promise<void> {
    const workflowInstanceId = compactCoordinator.getWorkflowInstanceIdForSession?.(sessionId) ?? null;
    try {
      compactCoordinator.onSessionRemoved(sessionId);
    } catch (err) {
      logger.warn(
        { event: 'compact-session-removed-cleanup-failed', workflowInstanceId, sessionId, err },
        'cleanup compact flow on session removed failed',
      );
    }
    await this.withSessionInstance(sessionId, async (instance, node) => {
      if (node.status !== 'RUNNING' && node.status !== 'REWORK') return;
      const expectedEpoch = expectedSnapshot?.executionEpoch ?? normalizeExecutionEpoch(node);
      await this.transitionOrDefer(
        'removed',
        sessionId,
        instance,
        node,
        'fail',
        {
          reason: '节点会话启动失败或运行中被移除，请人工介入后重启节点',
          source: 'SESSION_START_FAILED',
        },
        attempt,
        { executionEpoch: expectedEpoch, sessionId },
      );
    });
  }

  /** AI 节点 READY→RUNNING：组装提示词 → 创建打标会话（按阶段 worktree）→ 发送提示词 */
  async startNodeSession(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    options?: { extraPromptSections?: string[] },
  ): Promise<void> {
    return withSpan(
      'workflow.node.advance',
      { workflowInstanceId: instance._id.toString(), nodeId: node.nodeId },
      () => this.startNodeSessionInner(instance, node, options),
    );
  }

  private async startNodeSessionInner(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    options?: { extraPromptSections?: string[] },
  ): Promise<void> {
    const configuredNode = await loadNodeConfig(instance, node);
    const agentConfig = configuredNode.agentConfig;
    if (!agentConfig) {
      throw new Error(`节点「${node.name}」（${node.nodeKey}）缺少 Agent 配置，无法拉起会话`);
    }

    // 追加段（如新会话返工的「返工说明」）拼入首条消息，仍一次 addMessage（提案 D2）
    const extraSections = (options?.extraPromptSections ?? []).map((section) => section.trim()).filter(Boolean);
    const basePrompt = this.assemblePrompt(instance, node, configuredNode.prompts ?? []);
    const prompt = extraSections.length > 0 ? [basePrompt, ...extraSections].join('\n\n') : basePrompt;

    // 工作目录优先级：
    // 1. 节点 initNewWorktree && requiresWorktree → 维持现状建节点级 Worktree
    // 2. 实例存在 workflowWorktreePath → 以 existingWorktreePath 下发
    // 3. 否则工作区根目录
    const enableWorktree = Boolean(configuredNode.requiresWorktree && agentConfig.initNewWorktree);
    const existingWorktreePath = !enableWorktree && instance.workflowWorktreePath
      ? instance.workflowWorktreePath
      : undefined;

    // 阶段 worktree 后缀：<instance-slug>-<实例 ID 后 6 位>/<stage-slug>-<阶段短哈希>
    // 中文阶段名不再全部退化为 'stage'，同名实例也不再碰撞（见 workflowStageBranchSuffix）
    const worktreeBranchSuffix = workflowStageBranchSuffix(
      instance._id.toString(),
      instance.name,
      node.stage,
    );

    // 节点级 Worktree 复用实例初始化时的提交人快照（成员中途改设置不影响已建 Worktree）；
    // 快照缺失显式传 null，避免 session.create 回退到会话创建者的实时解析。
    const snapshot = instance as WorkflowInstanceDoc & {
      worktreeCommitterName?: string | null;
      worktreeCommitterEmail?: string | null;
      worktreeCoAuthorName?: string | null;
      worktreeCoAuthorEmail?: string | null;
    };
    const worktreeCommitter =
      snapshot.worktreeCommitterName && snapshot.worktreeCommitterEmail
        ? {
            name: snapshot.worktreeCommitterName,
            email: snapshot.worktreeCommitterEmail,
            ...(snapshot.worktreeCoAuthorName && snapshot.worktreeCoAuthorEmail
              ? {
                  coAuthorName: snapshot.worktreeCoAuthorName,
                  coAuthorEmail: snapshot.worktreeCoAuthorEmail,
                }
              : {}),
          }
        : null;

    const session = await sessionService.create(instance.userId.toString(), {
      controllerId: instance.controllerId.toString(),
      acpServerType: agentConfig.acpServerType,
      workingDirectoryId: ((instance as unknown as { workingDirectoryId?: unknown }).workingDirectoryId ?? instance.workspaceId).toString(),
      workspaceId: ((instance as unknown as { workingDirectoryId?: unknown }).workingDirectoryId ?? instance.workspaceId).toString(),
      enableWorktree,
      worktreeBranchSuffix: enableWorktree ? worktreeBranchSuffix : undefined,
      existingWorktreePath,
      worktreeCommitter,
      workflowInstanceId: instance._id.toString(),
      workflowNodeId: node.nodeId,
      ...(instance.resourceScopeId
        ? { resourceScopeId: instance.resourceScopeId.toString() }
        : {}),
      resourceWorkspaceId: instance.resourceWorkspaceId
        ? instance.resourceWorkspaceId.toString()
        : undefined,
      // 节点会话自动装配平台工作流工具服务 + 管理工作流管理工具集（AI 可通过 admin 工具集完成编排）
      mcpServerIds: [
        await this.ensureWorkflowToolsServer(instance.userId.toString()),
        await ensureAdminToolsServer(instance.userId.toString()),
      ],
      // 节点配置的 mode/model：随 acp:start 带内下发，bridge 在首条 prompt 前应用
      ...(agentConfig.modeId ? { modeId: agentConfig.modeId } : {}),
      ...(agentConfig.modelId ? { modelId: agentConfig.modelId } : {}),
    });
    node.sessionId = session.id as string;

    await sessionService.addMessage(
      node.sessionId as string,
      {
        direction: 'input',
        type: 'text',
        content: prompt,
      },
      undefined,
      { trustedWorkflowHook: true },
    );
  }

  /** 节点进入 REWORK：按 reworkSessionBehavior 分流（新会话 / 原始会话 + 可选压缩） */
  async reworkNodeSession(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    payload: TransitionPayload,
  ): Promise<void> {
    // HUMAN/FLAG 节点无会话，返工仅需引擎置 REWORK（与原行为一致）
    if (node.type !== 'AI') return;
    const configuredNode = await loadNodeConfig(instance, node);
    const behavior = configuredNode.reworkSessionBehavior ?? 'ORIGINAL_SESSION';
    const reworkPrompt =
      `你的工作流节点产出被下游节点打回，需要返工。打回原因：${payload.reason ?? '（未提供）'}。\n` +
      '请根据打回原因修订产出，通过工作流工具重新写入产物后调用 completeCurrentRework 完成返工。\n' +
      '若返工中发现问题根源在更上游（本节点无法独立修正），可调用 rejectCurrentNode 将本节点打回并触发上游返工。';

    // 新会话返工：关闭旧会话（若存在）后全新拉起，返工说明拼入首条消息
    if (behavior === 'NEW_SESSION') {
      await this.closeNodeSession(instance, node, 'workflow_node_rework');
      await this.startNodeSession(instance, node, {
        extraPromptSections: [buildReworkSection(payload.reason)],
      });
      return;
    }

    // 原始会话返工：会话缺失 → 降级新会话路径（D8）
    if (!node.sessionId) {
      logger.warn(
        { event: 'rework-session-missing', workflowInstanceId: instance._id.toString(), nodeId: node.nodeId },
        'rework original-session requested but session missing, falling back to new session',
      );
      await this.startNodeSession(instance, node, {
        extraPromptSections: [buildReworkSection(payload.reason)],
      });
      return;
    }

    const sessionId = node.sessionId.toString();
    try {
      const resumeResult = await sessionService.resume(
        sessionId,
        instance.userId.toString(),
        initialModeModel(configuredNode.agentConfig),
      );
      // 'Session is not ended' = 原会话仍存活（idling/running），无需 resume，直接继续；
      // 其余失败（会话不存在/只读等）走降级新会话路径。
      if (resumeResult && resumeResult.success === false && resumeResult.error !== 'Session is not ended') {
        throw new Error(`resume failed: ${resumeResult.error ?? 'unknown'}`);
      }
    } catch (err) {
      // resume 失败（会话不可恢复）：降级新会话路径
      logger.warn(
        {
          event: 'rework-session-resume-failed',
          workflowInstanceId: instance._id.toString(),
          nodeId: node.nodeId,
          sessionId,
          err,
        },
        'rework session resume failed, falling back to new session',
      );
      await this.closeNodeSession(instance, node, 'workflow_node_rework');
      await this.startNodeSession(instance, node, {
        extraPromptSections: [buildReworkSection(payload.reason)],
      });
      return;
    }

    if (configuredNode.reworkCompactOriginalContext && configuredNode.agentConfig) {
      // 压缩流程两阶段：登记流程并发送压缩指令；后续返工提示词由压缩轮次 idling 或短兜底异步下发
      const started = await compactCoordinator.startCompactFlow({
        sessionId,
        workflowInstanceId: instance._id.toString(),
        nodeId: node.nodeId,
        kind: 'rework',
        acpServerType: configuredNode.agentConfig.acpServerType,
        followUp: { content: reworkPrompt },
      });
      if (started) return;
      logger.warn(
        { event: 'rework-compact-degraded', workflowInstanceId: instance._id.toString(), nodeId: node.nodeId, sessionId },
        'rework compact command dispatch failed, sending rework prompt anyway',
      );
    }

    // 未开启压缩或压缩流程登记失败降级：直接下发返工指引
    await sessionService.addMessage(sessionId, {
      direction: 'input',
      type: 'text',
      content: reworkPrompt,
    });
  }

  /**
   * REJECT→RUNNING：按 resumeSessionBehavior 分流：
   * - NEW_SESSION（默认/现状）：关闭空闲会话后以全新会话复工；
   * - ORIGINAL_SESSION：resume 原会话（可选先压缩）后发送继续提示词。
   */
  async resumeNodeSession(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc): Promise<void> {
    // HUMAN/FLAG 节点无会话，复工仅需引擎置 RUNNING，无需拉起会话
    if (node.type !== 'AI') {
      return;
    }
    const configuredNode = await loadNodeConfig(instance, node);
    const behavior = configuredNode.resumeSessionBehavior ?? 'NEW_SESSION';
    const sessionId = node.sessionId ? node.sessionId.toString() : null;

    if (behavior === 'ORIGINAL_SESSION' && sessionId) {
      try {
        const resumeResult = await sessionService.resume(
          sessionId,
          instance.userId.toString(),
          initialModeModel(configuredNode.agentConfig),
        );
        // 'Session is not ended' = 原会话仍存活（idling/running），无需 resume，直接继续；
        // 其余失败（会话不存在/只读等）走降级新会话路径。
        if (resumeResult && resumeResult.success === false && resumeResult.error !== 'Session is not ended') {
          throw new Error(`resume failed: ${resumeResult.error ?? 'unknown'}`);
        }
        if (configuredNode.resumeCompactOriginalContext && configuredNode.agentConfig) {
          // 压缩流程两阶段（同返工链路）：后续继续提示词由压缩完成后异步下发
          const started = await compactCoordinator.startCompactFlow({
            sessionId,
            workflowInstanceId: instance._id.toString(),
            nodeId: node.nodeId,
            kind: 'resume',
            acpServerType: configuredNode.agentConfig.acpServerType,
            followUp: { content: RESUME_CONTINUE_PROMPT },
          });
          if (started) return;
          logger.warn(
            { event: 'resume-compact-degraded', workflowInstanceId: instance._id.toString(), nodeId: node.nodeId, sessionId },
            'resume compact command dispatch failed, sending continue prompt anyway',
          );
        }
        // 未开启压缩或压缩流程登记失败降级：直接下发继续提示词
        await sessionService.addMessage(sessionId, {
          direction: 'input',
          type: 'text',
          content: RESUME_CONTINUE_PROMPT,
        });
        return;
      } catch (err) {
        logger.warn(
          {
            event: 'resume-session-failed',
            workflowInstanceId: instance._id.toString(),
            nodeId: node.nodeId,
            sessionId,
            err,
          },
          'resume original session failed, falling back to new session',
        );
      }
    }

    // 现状新会话链（默认）
    await this.closeNodeSession(instance, node, 'workflow_node_resume');
    await this.startNodeSession(instance, node);
  }

  /** 关闭节点会话并清空 sessionId（无会话时安全跳过） */
  private async closeNodeSession(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    reason: 'workflow_node_rework' | 'workflow_node_resume' | 'workflow_node_restart',
  ): Promise<void> {
    if (!node.sessionId) return;
    const sessionId = node.sessionId.toString();
    await sessionService.close(sessionId, instance.userId.toString(), {
      suppressFallback: true,
      reason,
      fence: {
        mode: 'retire',
        instanceId: instance._id.toString(),
        nodeId: node.nodeId,
        oldSessionId: sessionId,
        expectedEpoch: normalizeExecutionEpoch(node),
      },
    });
    node.sessionId = undefined;
  }

  /** 重启节点：关闭旧会话（best-effort），以全新会话重启（阶段一已透传 retiredSessionId/newExecutionEpoch） */
  async restartNodeSession(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    payload: {
      agentConfig?: { acpServerType: string; modeId?: string | null; modelId?: string | null; initNewWorktree: boolean } | null;
      retiredSessionId?: string | null;
      newExecutionEpoch?: number;
    },
  ): Promise<void> {
    // HUMAN/FLAG 节点无会话，重启仅需引擎置 RUNNING，无需拉起会话
    if (node.type !== 'AI') {
      return;
    }
    const currentSessionId = normalizeSessionId(node.sessionId);
    const retiredSessionId =
      payload.retiredSessionId !== undefined
        ? normalizeSessionId(payload.retiredSessionId)
        : currentSessionId;
    for (const sid of new Set([currentSessionId, retiredSessionId].filter((id): id is string => Boolean(id)))) {
      try {
        compactCoordinator.cancelFlowBySession(sid, 'node_restart');
      } catch (err) {
        logger.warn({ event: 'compact-node-restart-cleanup-failed', workflowInstanceId: instance._id.toString(), nodeId: node.nodeId, sessionId: sid, err }, 'cleanup compact flow on node restart failed');
      }
    }
    if (retiredSessionId) {
      try {
        await sessionService.close(retiredSessionId, instance.userId.toString(), {
          suppressFallback: true,
          reason: 'workflow_node_restart',
          fence: {
            mode: 'retire',
            instanceId: instance._id.toString(),
            nodeId: node.nodeId,
            oldSessionId: retiredSessionId,
            expectedEpoch: normalizeExecutionEpoch(
              payload.newExecutionEpoch ?? node.executionEpoch,
            ),
          },
        });
      } catch (err) {
        logger.warn(
          {
            event: 'restart-old-session-close-failed',
            workflowInstanceId: instance._id.toString(),
            nodeId: node.nodeId,
            sessionId: retiredSessionId,
            err,
          },
          'restart old session close failed (best-effort)',
        );
      }
    }
    node.sessionId = undefined;
    // startNodeSession 会读取最新 node.agentConfig 创建新会话并发送首条 prompt
    await this.startNodeSession(instance, node);
  }

  /** 排队重启阶段一后仅关闭旧会话（不创建新会话）；失败 best-effort 仅告警 */
  async retireNodeRestartSession(
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    payload: {
      retiredSessionId?: string | null;
      newExecutionEpoch: number;
      agentConfig?: { acpServerType: string; modeId?: string | null; modelId?: string | null; initNewWorktree: boolean } | null;
    },
  ): Promise<void> {
    if (node.type !== 'AI') return;
    const retiredSessionId = normalizeSessionId(payload.retiredSessionId);
    if (!retiredSessionId) return;
    const currentSessionId = normalizeSessionId(node.sessionId);
    for (const sid of new Set([currentSessionId, retiredSessionId].filter((id): id is string => Boolean(id)))) {
      try {
        compactCoordinator.cancelFlowBySession(sid, 'node_restart');
      } catch (err) {
        logger.warn({ event: 'compact-node-restart-cleanup-failed', workflowInstanceId: instance._id.toString(), nodeId: node.nodeId, sessionId: sid, err }, 'cleanup compact flow on node restart failed');
      }
    }
    try {
      await sessionService.close(retiredSessionId, instance.userId.toString(), {
        suppressFallback: true,
        reason: 'workflow_node_restart',
        fence: {
          mode: 'retire',
          instanceId: instance._id.toString(),
          nodeId: node.nodeId,
          oldSessionId: retiredSessionId,
          expectedEpoch: normalizeExecutionEpoch(payload.newExecutionEpoch),
        },
      });
    } catch (err) {
      logger.warn(
        {
          event: 'restart-old-session-close-failed',
          workflowInstanceId: instance._id.toString(),
          nodeId: node.nodeId,
          sessionId: retiredSessionId,
          err,
        },
        'queued restart old session close failed (best-effort)',
      );
    }
    node.sessionId = undefined;
  }

  /** 节点 DONE：结束本会话（由引擎保证在下游 start 之后调用） */
  async endNodeSession(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc): Promise<void> {
    if (!node.sessionId) return;
    const sessionId = node.sessionId.toString();
    try {
      compactCoordinator.cancelFlowBySession(sessionId, 'node_done');
    } catch (err) {
      logger.warn({ event: 'compact-node-done-cleanup-failed', workflowInstanceId: instance._id.toString(), nodeId: node.nodeId, sessionId, err }, 'cleanup compact flow on node done failed');
    }
    await sessionService.close(sessionId, instance.userId.toString(), {
      suppressFallback: true,
      reason: 'workflow_node_done',
      fence: {
        mode: 'retire',
        instanceId: instance._id.toString(),
        nodeId: node.nodeId,
        oldSessionId: sessionId,
        expectedEpoch: normalizeExecutionEpoch(node),
      },
    });
  }

  /**
   * 转移落库前失败：best-effort 关闭本次新建的会话，避免产生孤儿会话（引擎已过滤已落库会话）。
   * 失败只告警，不回流工作流流转。
   */
  private async closeOrphanedSessions(
    instance: WorkflowInstanceDoc,
    sessionIds: string[],
  ): Promise<void> {
    for (const sessionId of sessionIds) {
      try {
        await sessionService.close(sessionId, instance.userId.toString(), {
          suppressFallback: true,
          reason: 'workflow_transition_rolled_back',
        });
      } catch (err) {
        logger.warn(
          { event: 'orphan-session-close-failed', workflowInstanceId: instance._id.toString(), sessionId, err },
          'close orphan session failed',
        );
      }
    }
  }

  /**
   * N-4：锁内 hook 同步回环兜底时的延迟调度。
   *
   * 必须经 `runOutsideTransitionLock`（KeyedMutex.runDetached）真正脱离 ALS 上下文，
   * 否则 setImmediate/setTimeout 仍携带「key 已持有」视图，重试只会无限撞 re-entrant。
   * 有上限（3 次）+ 指数退避；超限记录结构化告警，不再热循环。
   */
  private deferSessionFallback(
    kind: 'ended' | 'idled' | 'removed',
    sessionId: string,
    instanceId: string,
    attempt: number,
    expectedSnapshot?: { executionEpoch: number; sessionId: string },
  ): void {
    const nextAttempt = attempt + 1;
    if (nextAttempt > FALLBACK_RETRY_MAX) {
      logger.warn(
        { event: 'fallback-exhausted', kind, instanceId, sessionId },
        'fallback deferred retry exhausted, creating intervention todo',
      );
      void this.notifyFallbackExhausted(kind, sessionId, instanceId);
      return;
    }
    const delay = FALLBACK_RETRY_BASE_MS * 2 ** attempt;
    setTimeout(() => {
      void workflowEngine
        .runOutsideTransitionLock(instanceId, () => {
          if (kind === 'ended') return this.handleSessionEnded(sessionId, nextAttempt, expectedSnapshot);
          if (kind === 'idled') return this.handleSessionIdled(sessionId, nextAttempt, expectedSnapshot);
          return this.handleSessionRemoved(sessionId, nextAttempt, expectedSnapshot);
        })
        .catch((err) => {
          logger.warn(
            { event: 'fallback-retry-failed', kind, instanceId, sessionId, attempt: nextAttempt, err },
            'fallback deferred retry failed, rescheduling',
          );
          this.deferSessionFallback(kind, sessionId, instanceId, nextAttempt, expectedSnapshot);
        });
    }, delay);
  }

  /** 兜底重试超限：创建人工介入待办（失败只告警，不影响主流程） */
  private async notifyFallbackExhausted(
    kind: 'ended' | 'idled' | 'removed',
    sessionId: string,
    instanceId: string,
  ): Promise<void> {
    try {
      await runWithInstanceSystemWorkspace(instanceId, async () => {
        const instance = await runWithWorkspace(undefined, async () =>
          await resolveLean<WorkflowInstanceDoc>(
            WorkflowInstance.findOne({
              _id: instanceId,
              deletedAt: null,
            }),
          ),
        );
        if (!instance) {
          logger.warn(
            { event: 'fallback-todo-instance-missing', kind, instanceId, sessionId },
            'fallback exhausted todo skipped: instance not found',
          );
          return;
        }
        const node = instance.nodes.find((n) => n.sessionId?.toString() === sessionId);
        if (!node || node.sessionId?.toString() !== sessionId) {
          logger.warn(
            { event: 'fallback-todo-node-missing', kind, instanceId, sessionId },
            'fallback exhausted todo skipped: session no longer bound to node',
          );
          return;
        }
        await todoService.createWorkflowInterventionTodo({
          userId: instance.userId.toString(),
          instanceId: instance._id.toString(),
          instanceName: instance.name,
          nodeId: node.nodeId,
          nodeName: node.name,
          sessionId,
          reason: `会话兜底（${kind}）重试 ${FALLBACK_RETRY_MAX} 次后仍失败，请人工介入`,
        });
      });
    } catch (err) {
      logger.warn(
        { event: 'fallback-todo-failed', kind, instanceId, sessionId, err },
        'fallback exhausted todo failed',
      );
    }
  }

  /**
   * 执行一次条件转移；若命中同实例锁的 re-entrant，延迟到锁外重试并返回 false。
   * `{applied:false}` 表示围栏失配（已 abandon，不重试不抛错）。
   */
  private async transitionOrDefer(
    kind: 'ended' | 'idled' | 'removed',
    sessionId: string,
    instance: WorkflowInstanceDoc,
    node: WorkflowNodeDoc,
    event: 'fail' | 'retryExhausted',
    payload: { reason: string; source: string },
    attempt: number,
    expectedSnapshot: { executionEpoch: number; sessionId: string },
  ): Promise<boolean> {
    try {
      const result = await workflowEngine.transitionFenced(
        instance._id.toString(),
        node.nodeId,
        event,
        {
          ...payload,
          expectedEpoch: expectedSnapshot.executionEpoch,
          expectedSessionId: expectedSnapshot.sessionId,
        },
      );
      return result.applied;
    } catch (err) {
      if (!isReentrantLockError(err)) throw err;
      this.deferSessionFallback(
        kind,
        sessionId,
        instance._id.toString(),
        attempt,
        expectedSnapshot,
      );
      return false;
    }
  }

  /**
   * 会话兜底：会话 ended 且绑定节点仍 RUNNING 时进入中断自动重试排期。
   */
  async handleSessionEnded(
    sessionId: string,
    _attempt = 0,
    expectedSnapshot?: { executionEpoch: number; sessionId: string },
  ): Promise<void> {
    if (sessionService.isControlledStop?.(sessionId) === true) {
      await this.cancelControlledSessionRetry(sessionId);
      return;
    }
    const workflowInstanceId = compactCoordinator.getWorkflowInstanceIdForSession?.(sessionId) ?? null;
    try {
      compactCoordinator.onSessionEnded(sessionId);
    } catch (err) {
      logger.warn(
        { event: 'compact-session-ended-cleanup-failed', workflowInstanceId, sessionId, err },
        'cleanup compact flow on session ended failed',
      );
    }
    await this.withSessionInstance(sessionId, async (instance, node) => {
      // REWORK 与 RUNNING 同等对待：返工期间会话异常结束同样必须进入自动重试
      if (node.status !== 'RUNNING' && node.status !== 'REWORK') return;

      await scheduleInterruptionRetry({
        instanceId: instance._id.toString(),
        nodeId: node.nodeId,
        sessionId,
        trigger: 'ENDED',
        executionEpoch: expectedSnapshot?.executionEpoch ?? normalizeExecutionEpoch(node),
      });
    });
  }

  /** 提示词组装：工作流系统提示 + 节点提示词数组 + 全部上游产物 */
  assemblePrompt(instance: WorkflowInstanceDoc, node: WorkflowNodeDoc, prompts: string[]): string {
    const parts: string[] = [WORKFLOW_SYSTEM_PROMPT, '', `## 当前节点：${node.name}`, ''];
    if (node.description) {
      parts.push(node.description, '');
    }
    for (const prompt of prompts) {
      parts.push(`- ${prompt}`);
    }

    const upstreamIds = new Set(node.dependsOn ?? []);
    const artifactLines: string[] = [];
    for (const upstream of instance.nodes.filter((n) => upstreamIds.has(n.nodeId))) {
      for (const key of getArtifactKeys(instance, upstream.nodeId, upstream.name)) {
        artifactLines.push(`### ${key}`, getValue(instance, key) ?? '', '');
      }
    }
    if (artifactLines.length > 0) {
      parts.push('', '## 上游产物', '', ...artifactLines);
    }

    // 工作流追加提示词：按 key 升序、每个 key 一段（Map 天然去重，同 key 只插入一次）
    const promptsMap = this.readAdditionalPrompts(instance);
    const keys = [...promptsMap.keys()].sort();
    if (keys.length > 0) {
      parts.push('', '## 追加提示词');
      for (const key of keys) {
        parts.push('', `### ${key}`, promptsMap.get(key) ?? '');
      }
    }
    return parts.join('\n').trim();
  }

  /** 追加提示词归一化：兼容 Mongoose Map 与 lean 普通对象 */
  private readAdditionalPrompts(instance: WorkflowInstanceDoc): Map<string, string> {
    const raw = instance.additionalPrompts;
    if (!raw) return new Map();
    if (raw instanceof Map) {
      const result = new Map<string, string>();
      for (const [key, value] of raw.entries()) {
        if (typeof value === 'string') result.set(key, value);
      }
      return result;
    }
    const result = new Map<string, string>();
    for (const [key, value] of Object.entries(raw)) {
      if (typeof value === 'string') result.set(key, value);
    }
    return result;
  }

  /** 幂等 upsert 平台工作流工具服务（transport/source: platform），返回其 _id */
  private async ensureWorkflowToolsServer(userId: string): Promise<string> {
    try {
      const server = await McpServer.findOneAndUpdate(
        { userId, name: PLATFORM_SERVER_NAME },
        {
          $setOnInsert: {
            userId,
            name: PLATFORM_SERVER_NAME,
            transport: 'platform',
            source: 'platform',
            enabled: true,
          },
        },
        { upsert: true, returnDocument: 'after' },
      );
      return server._id.toString();
    } catch (err: unknown) {
      // E11000 duplicate key error — race condition: another request inserted first
      if (err && typeof err === 'object' && 'code' in err && (err as { code: number }).code === 11000) {
        const existing = await McpServer.findOne({ userId, name: PLATFORM_SERVER_NAME }).lean();
        if (existing) return existing._id.toString();
      }
      throw err;
    }
  }
}

export const workflowOrchestrator = new WorkflowOrchestrator();
