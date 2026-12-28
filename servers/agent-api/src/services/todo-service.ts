import mongoose from 'mongoose';
import { TodoItem } from '../models/todo-item.js';
import { Session } from '../models/session.js';
import { User } from '../models/user.js';
import { Workspace } from '../models/workspace.js';
import { actorFilter } from './workspace-context.js';
import { config } from '../config/index.js';
import { notificationEventPublisher } from './notification/event-publisher.js';
import { resolveSessionScope } from './notification/session-scope.js';
import { logger as rootLogger } from '../observability/logger.js';

const log = rootLogger.child({ component: 'notification-outbox' });

async function safeEnqueueTodoCreated(
  todo: unknown,
  context: {
    sessionId?: string | null;
    tenantId?: string | null;
    workspaceId?: string | null;
    sessionTitle?: string | null;
    deepLink?: string;
    workflowInstanceId?: string | null;
    nodeId?: string | null;
    workflowNodeType?: 'HUMAN' | 'AI' | 'FLAG' | null;
  },
): Promise<void> {
  try {
    const scope = context.sessionId ? await resolveSessionScope(context.sessionId) : null;
    await notificationEventPublisher.enqueueTodoCreated(todo as never, {
      tenantId: context.tenantId ?? scope?.tenantId ?? null,
      workspaceId: context.workspaceId ?? scope?.workspaceId ?? null,
      sessionTitle: context.sessionTitle ?? scope?.title ?? null,
      ...(context.deepLink ? { deepLink: context.deepLink } : {}),
      ...(context.workflowInstanceId
        ? {
            workflowInstanceId: context.workflowInstanceId,
            nodeId: context.nodeId ?? null,
            workflowNodeType: context.workflowNodeType ?? null,
          }
        : {}),
    });
  } catch (err) {
    // 旁路不变量：即使会话查询或实现层抛出，也不影响待办创建返回
    log.error({ err }, 'enqueue todo notification failed');
  }
}

interface PermissionOption {
  optionId: string;
  name: string;
  kind: string;
}

interface PermissionToolCall {
  toolCallId: string;
  title?: string;
  kind?: string;
  rawInput?: unknown;
  locations?: Array<{ path: string; line?: number }>;
}

interface PermissionRequestData {
  requestId: string;
  controllerId: string;
  sessionId: string;
  userId: string;
  toolCall: PermissionToolCall;
  options: PermissionOption[];
}

interface ElicitationRequestData {
  requestId: string;
  controllerId: string;
  sessionId: string;
  userId: string;
  mode: 'form' | 'url';
  message: string;
  toolCallId?: string;
  requestedSchema?: { title?: string } & Record<string, unknown>;
  elicitationId?: string;
  url?: string;
}

const SUMMARY_MAX_LENGTH = 200;

export type ElicitationResolution = 'accepted' | 'declined' | 'cancelled' | 'expired' | 'failed';

/** harness 登录引导：required 事件（controller-api 经 Redis 透传，userId 已注入） */
export interface HarnessLoginRequestData {
  requestId: string;
  controllerId: string;
  userId: string;
  sessionId?: string;
  serverType: string;
  trigger: string;
  url: string;
  userCode: string;
  expiresInSeconds?: number;
}

const HARNESS_LOGIN_DEFAULT_EXPIRES_SECONDS = 1800;

/** 终态写入的归属目标：userId 必填（租户隔离），requestId 缺失时用 sessionId 会话级兜底 */
export interface ElicitationResolvedTarget {
  userId: string;
  sessionId?: string;
}

export class TodoService {
  /**
   * 待办通知的租户归属：跟随会话所在租户工作区的租户。
   *
   * 订阅/引擎链路没有 ALS 上下文，缺省时 tenant-scope 会把 `tenantId` 写成
   * `userId`（个人租户），导致团队工作区查询不到待办、切到个人工作区反而可见。
   */
  async resolveSessionTenantId(sessionId?: string | null): Promise<string | null> {
    if (!sessionId || !mongoose.isValidObjectId(sessionId)) return null;
    const session = (await Session.findById(sessionId).select('workspaceId').lean()) as
      | { workspaceId?: unknown }
      | null;
    if (!session?.workspaceId) return null;
    const workspace = (await Workspace.findById(session.workspaceId).select('tenantId').lean()) as
      | { tenantId?: unknown }
      | null;
    return workspace?.tenantId ? String(workspace.tenantId) : null;
  }

  async createPermissionTodo(data: PermissionRequestData): Promise<InstanceType<typeof TodoItem>> {
    const tenantId = await this.resolveSessionTenantId(data.sessionId);
    const todo = await TodoItem.create({
      userId: data.userId,
      ...(tenantId ? { tenantId } : {}),
      type: 'permission_request',
      priority: 'immediate',
      title: `Agent请求权限：${data.toolCall.title || data.toolCall.toolCallId}`,
      description: this.summarizeToolCall(data.toolCall),
      data: {
        requestId: data.requestId,
        sessionId: data.sessionId,
        toolCallId: data.toolCall.toolCallId,
        toolCall: data.toolCall,
        options: data.options,
      },
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });

    await safeEnqueueTodoCreated(todo, { sessionId: data.sessionId, tenantId });

    return todo;
  }

  private summarizeToolCall(toolCall: PermissionToolCall): string {
    const rawInput = (toolCall.rawInput ?? {}) as Record<string, unknown>;
    const parts: string[] = [];

    if (toolCall.kind === 'execute' && typeof rawInput.command === 'string') {
      parts.push(`执行命令：${rawInput.command}`);
    } else if (['read', 'edit', 'write', 'delete', 'move'].includes(toolCall.kind ?? '') && typeof rawInput.path === 'string') {
      parts.push(`操作文件：${rawInput.path}`);
    }

    if (toolCall.locations && toolCall.locations.length > 0) {
      parts.push(`涉及位置：${toolCall.locations.map((loc) => loc.path).join('、')}`);
    }

    if (parts.length === 0) {
      parts.push(`工具调用 ${toolCall.title || toolCall.toolCallId} 请求权限`);
    }

    const summary = parts.join('；');
    return summary.length > SUMMARY_MAX_LENGTH
      ? `${summary.slice(0, SUMMARY_MAX_LENGTH - 3)}...`
      : summary;
  }

  /**
   * 工作流节点人工介入待办（强提醒）：节点会话停滞升级为 FAILED 时创建。
   * immediate 优先级 + 未读，待办列表与全局提醒立即可见。
   */
  async createWorkflowInterventionTodo(data: {
    userId: string;
    instanceId: string;
    instanceName: string;
    nodeId: string;
    nodeName: string;
    sessionId: string;
    reason: string;
  }): Promise<InstanceType<typeof TodoItem>> {
    const tenantId = await this.resolveSessionTenantId(data.sessionId);
    const todo = await TodoItem.create({
      userId: data.userId,
      ...(tenantId ? { tenantId } : {}),
      type: 'workflow_intervention',
      priority: 'immediate',
      title: `工作流节点「${data.nodeName}」需要人工介入`,
      description: `实例「${data.instanceName}」：${data.reason}。请打开工作流实例查看并处理（重启节点或在会话中给出指示）。`,
    });

    await safeEnqueueTodoCreated(todo, {
      sessionId: data.sessionId,
      tenantId,
      deepLink: `${config.frontendUrl.replace(/\/+$/, '')}/workflows/${data.instanceId}`,
      workflowInstanceId: data.instanceId,
      nodeId: data.nodeId,
      workflowNodeType: 'AI',
    });

    return todo;
  }

  async createElicitationTodo(data: ElicitationRequestData): Promise<InstanceType<typeof TodoItem>> {
    const tenantId = await this.resolveSessionTenantId(data.sessionId);
    const todo = await TodoItem.create({
      userId: data.userId,
      ...(tenantId ? { tenantId } : {}),
      type: 'elicitation_request',
      priority: 'immediate',
      title: `Agent请求输入：${data.mode === 'url' ? '打开链接授权' : (data.requestedSchema?.title || '填写信息')}`,
      description: data.message,
      elicitationData: {
        requestId: data.requestId,
        sessionId: data.sessionId,
        toolCallId: data.toolCallId,
        mode: data.mode,
        message: data.message,
        requestedSchema: data.requestedSchema,
        elicitationId: data.elicitationId,
        url: data.url,
      },
      expiresAt: new Date(Date.now() + 5 * 60 * 1000),
    });

    await safeEnqueueTodoCreated(todo, { sessionId: data.sessionId, tenantId });

    return todo;
  }

  /**
   * harness 登录引导待办（Kimi Code 需要登录）。
   *
   * 幂等：同一 `requestId + userId` 重复 required 不重复建（`$setOnInsert` upsert），
   * 返回值 `created=false` 时调用方不得重复推送 SSE。优先级 immediate（铃铛即时可见）。
   */
  async createHarnessLoginTodo(
    data: HarnessLoginRequestData,
  ): Promise<{ todo: InstanceType<typeof TodoItem>; created: boolean }> {
    const expiresInSeconds = Number.isFinite(data.expiresInSeconds) && (data.expiresInSeconds ?? 0) > 0
      ? (data.expiresInSeconds as number)
      : HARNESS_LOGIN_DEFAULT_EXPIRES_SECONDS;
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    const tenantId = await this.resolveSessionTenantId(data.sessionId);

    const result = await TodoItem.findOneAndUpdate(
      { userId: data.userId, 'harnessLoginData.requestId': data.requestId },
      {
        $setOnInsert: {
          userId: data.userId,
          ...(tenantId ? { tenantId } : {}),
          type: 'harness_login_request',
          priority: 'immediate',
          title: 'Kimi Code 需要登录',
          description: 'Kimi Code 尚未登录，完成登录后原操作会自动继续。',
          isRead: false,
          harnessLoginData: {
            requestId: data.requestId,
            controllerId: data.controllerId,
            sessionId: data.sessionId,
            serverType: data.serverType,
            trigger: data.trigger,
            url: data.url,
            userCode: data.userCode,
            expiresAt,
          },
          expiresAt,
        },
      },
      { upsert: true, returnDocument: 'after', includeResultMetadata: true },
    );

    // 幂等 upsert 后照常入站：eventId 相同自动去重，避免「首次入站失败后永远无法重试」
    await safeEnqueueTodoCreated(result.value, { sessionId: data.sessionId, tenantId });

    return {
      todo: result.value as InstanceType<typeof TodoItem>,
      created: !result.lastErrorObject?.updatedExisting,
    };
  }


  private sanitizeCliAttentionMessage(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .trim()
      .slice(0, 500);
  }

  /** 轨道 B：首次 needs_attention 创建强类型待办（不设 expiresAt；幂等唯一索引）。 */
  async createCliAttentionTodo(data: {
    userId: string;
    sessionId: string;
    attentionSeq: number;
    message?: string | null;
  }): Promise<{ todo: InstanceType<typeof TodoItem>; created: boolean }> {
    const tenantId = await this.resolveSessionTenantId(data.sessionId);
    const sessionRow = (await Session.findById(data.sessionId).select('workspaceId title').lean().catch(() => null)) as
      | { workspaceId?: unknown; title?: unknown }
      | null;
    const message = this.sanitizeCliAttentionMessage(data.message);
    try {
      const todo = await TodoItem.create({
        userId: data.userId,
        ...(tenantId ? { tenantId } : {}),
        type: 'cli_attention_request',
        priority: 'urgent',
        title: '终端 CLI 需要关注',
        description: message || '终端 CLI 需要关注',
        isRead: false,
        cliAttentionData: {
          sessionId: data.sessionId,
          attentionSeq: data.attentionSeq,
          message,
        },
      });
      await safeEnqueueTodoCreated(todo, {
        sessionId: data.sessionId,
        tenantId,
        ...(sessionRow?.workspaceId ? { workspaceId: String(sessionRow.workspaceId) } : {}),
        ...(sessionRow?.title ? { sessionTitle: String(sessionRow.title) } : {}),
      });
      return { todo, created: true };
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        const existing = await TodoItem.findOne({
          userId: data.userId,
          type: 'cli_attention_request',
          'cliAttentionData.sessionId': data.sessionId,
          'cliAttentionData.attentionSeq': data.attentionSeq,
        });
        if (existing) return { todo: existing, created: false };
      }
      throw err;
    }
  }

  /** 轨道 B：离开关注/会话结束收敛该会话未终结关注待办（仅实际迁移计数）。 */
  async resolveCliAttentionTodos(filter: {
    userId?: string;
    tenantId?: string | null;
    sessionId: string;
  }): Promise<number> {
    const query: Record<string, unknown> = {
      type: 'cli_attention_request',
      'cliAttentionData.sessionId': filter.sessionId,
      resolution: null,
    };
    if (filter.userId) query.userId = filter.userId;
    if (filter.tenantId) query.tenantId = filter.tenantId;
    const pending = await TodoItem.find(query).select('_id').lean();
    let resolved = 0;
    for (const row of pending) {
      const result = await TodoItem.updateOne(
        { _id: (row as { _id: unknown })._id, resolution: null },
        { $set: { resolution: 'accepted', resolvedAt: new Date(), isRead: true } },
      );
      resolved += result.modifiedCount ?? 0;
    }
    return resolved;
  }

  async getTodoList(userId: string): Promise<InstanceType<typeof TodoItem>[]> {
    return TodoItem.find({ userId })
      .sort({ priority: 1, createdAt: -1 })
      .limit(100);
  }

  async getUnreadTodoCount(userId: string): Promise<number> {
    return TodoItem.countDocuments({ userId, isRead: false });
  }

  async markTodoRead(userId: string, todoId: string): Promise<boolean> {
    const result = await TodoItem.updateOne(
      { _id: todoId, userId },
      { $set: { isRead: true } },
    );
    return result.modifiedCount > 0;
  }

  async markAllTodoRead(userId: string): Promise<boolean> {
    const result = await TodoItem.updateMany(
      { userId, isRead: false },
      { $set: { isRead: true } },
    );
    return result.modifiedCount > 0;
  }

  /**
   * 响应前置归属校验：确认 requestId 属于该用户且仍可响应。
   * 权限待办无 resolution 字段，只校验归属；问询必须仍未终结。
   */
  async isRespondableTodo(
    userId: string,
    requestId: string,
    type: 'permission_request' | 'elicitation_request' | 'harness_login_request',
  ): Promise<boolean> {
    if (!userId || !requestId) return false;
    let filter: Record<string, unknown>;
    if (type === 'elicitation_request') {
      filter = { userId, 'elicitationData.requestId': requestId, resolution: null };
    } else if (type === 'harness_login_request') {
      filter = { userId, 'harnessLoginData.requestId': requestId, resolution: null };
    } else {
      filter = { userId, 'data.requestId': requestId };
    }
    return (await TodoItem.countDocuments(filter)) > 0;
  }

  async markTodoAsResponded(requestId: string, userId: string): Promise<boolean> {
    // 缺 userId 时直接拒绝：Mongoose 会剥离 undefined 条件，静默退化为「匹配任意租户」
    if (!userId) return false;
    const result = await TodoItem.updateOne(
      {
        userId,
        $or: [
          { 'data.requestId': requestId },
          { 'elicitationData.requestId': requestId },
          { 'harnessLoginData.requestId': requestId },
        ],
      },
      { $set: { isRead: true } },
    );
    return (result.modifiedCount ?? 0) > 0;
  }

  async markElicitationCompleted(elicitationId: string, userId: string): Promise<boolean> {
    if (!userId) return false;
    const result = await TodoItem.updateOne(
      { 'elicitationData.elicitationId': elicitationId, userId },
      { $set: { isRead: true } },
    );
    return (result.modifiedCount ?? 0) > 0;
  }

  /**
   * 写入问询终态（用户响应 / 超时 / 取消 / 链路不支持）。
   *
   * 数据层强制两个不变量：
   * 1. 归属：必须带 userId，缺失直接拒绝写入（防止持有他人 requestId 的调用方越权改写）；
   * 2. 单调：条件 `resolution: null` 只允许「待处理 → 终态」，accepted/declined/cancelled
   *    不会被迟到的 timeout/unsupported 事件覆盖。
   *
   * requestId 缺失（旧 controller / 模式不支持的早期事件）时按 sessionId + userId 做会话级兜底收敛。
   * 找不到待办（如已被 TTL 清理）时 modifiedCount=0，幂等不抛错。
   */
  async markElicitationResolved(
    requestId: string | undefined,
    resolution: ElicitationResolution,
    target: ElicitationResolvedTarget,
  ): Promise<number> {
    if (!target.userId) return 0;

    const filter: Record<string, unknown> = {
      userId: target.userId,
      resolution: null,
    };
    if (requestId) {
      filter['elicitationData.requestId'] = requestId;
    } else if (target.sessionId) {
      filter['elicitationData.sessionId'] = target.sessionId;
    } else {
      return 0;
    }

    // 会话级兜底可能同时存在多条未终结问询：用 updateMany 全部收敛，而非只命中第一条
    const result = requestId
      ? await TodoItem.updateOne(filter, { $set: { resolution, resolvedAt: new Date(), isRead: true } })
      : await TodoItem.updateMany(filter, { $set: { resolution, resolvedAt: new Date(), isRead: true } });
    return result.modifiedCount ?? 0;
  }

  /**
   * 写入 harness 登录引导终态（登录成功 / 取消 / 超时 / 检查失败）。
   *
   * 与问询终态同口径：filter 必须同时含 `userId`（租户隔离）与 `resolution: null`（单调），
   * 迟到的 resolved 不会覆盖已终结状态；收敛时置 `isRead=true`（铃铛计数归零）。
   */
  async markHarnessLoginResolved(
    requestId: string,
    resolution: ElicitationResolution,
    target: { userId: string },
  ): Promise<number> {
    if (!target.userId || !requestId) return 0;
    const result = await TodoItem.updateOne(
      { userId: target.userId, 'harnessLoginData.requestId': requestId, resolution: null },
      { $set: { resolution, resolvedAt: new Date(), isRead: true } },
    );
    return result.modifiedCount ?? 0;
  }

  async getTimeoutAction(userId: string, sessionId?: string | null): Promise<string> {
    if (sessionId) {
      const session = await Session.findById(sessionId);
      if (session?.permissionTimeoutAction && session.permissionTimeoutAction !== 'use_global') {
        return session.permissionTimeoutAction;
      }
    }

    const user = await User.findById(userId);
    if (user?.globalPermissionTimeoutAction) {
      return user.globalPermissionTimeoutAction;
    }

    return 'allow_once';
  }

  async updatePermissionTimeout(userId: string, sessionId: string | null, timeoutAction: string): Promise<boolean> {
    if (sessionId) {
      const result = await Session.updateOne(
        { _id: sessionId, ...actorFilter(userId) },
        { $set: { permissionTimeoutAction: timeoutAction } },
      );
      return result.modifiedCount > 0;
    }
    return false;
  }

  async updateGlobalPermissionTimeout(userId: string, timeoutAction: string): Promise<boolean> {
    const result = await User.updateOne(
      { _id: userId },
      { $set: { globalPermissionTimeoutAction: timeoutAction } },
    );
    return result.modifiedCount > 0;
  }
}

export const todoService = new TodoService();
