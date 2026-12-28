import { config } from '../../config/index.js';
import { NotificationOutbox } from '../../models/notification-outbox.js';
import type { NotificationCategory } from '../../models/notification-preferences.js';
import { TenantMember } from '../../models/tenant-member.js';
import { evaluateAutomationActorPermission } from '../automation/actor-permission.js';
import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { injectTraceparent } from '../../observability/trace.js';
import {
  elicitationKey,
  permissionKey,
  reviewKey,
  workgroupStalledKey,
} from '../needs-you/keys.js';
import {
  NOTIFICATION_DISPATCH_STREAM,
  NOTIFICATION_EVENT_TYPES,
  type NotificationEventEnvelope,
  type NotificationEventInput,
  type NotificationEventType,
} from './types.js';

const log = rootLogger.child({ component: 'notification-outbox' });

const SUMMARY_MAX_LENGTH = 200;
const TITLE_MAX_LENGTH = 80;

/** todo.type → NotificationCategory（10 类中的 4 类待办） */
export const TODO_TYPE_TO_CATEGORY: Record<string, NotificationCategory> = {
  permission_request: 'PERMISSION_REQUEST',
  elicitation_request: 'ELICITATION_REQUEST',
  harness_login_request: 'HARNESS_LOGIN_REQUEST',
  workflow_intervention: 'WORKFLOW_INTERVENTION',
  cli_attention_request: 'CLI_ATTENTION_REQUEST',
};

const CATEGORY_TITLES: Record<NotificationCategory, string> = {
  PERMISSION_REQUEST: '权限审批待处理',
  ELICITATION_REQUEST: 'Agent 请求输入',
  HARNESS_LOGIN_REQUEST: 'Harness 需要登录',
  WORKFLOW_INTERVENTION: '工作流需要人工介入',
  WORKGROUP_INTERVENTION: '工作组需要人工介入',
  SESSION_COMPLETED: '会话已完成',
  SESSION_FAILED: '会话失败',
  SESSION_DISCONNECTED: '会话连接已断开',
  SESSION_REVIEW_REQUESTED: '评审请求待处理',
  AUTOMATION_FAILED: '自动化触发失败',
  CLI_ATTENTION_REQUEST: '终端 CLI 需要关注',
};

const AUTOMATION_ERROR_DESCRIPTIONS: Record<string, string> = {
  TARGET_CONTROLLER_OFFLINE: '目标控制器离线',
  TARGET_RESOURCE_NOT_FOUND: '目标资源不存在或已失效',
  BOT_RUNTIME_UNAVAILABLE: '常驻 Bot 运行时不可用',
  AUTOMATION_ACTOR_PERMISSION_DENIED: '创建者权限已失效',
  WEBHOOK_INVALID_JSON: 'Webhook 请求体 JSON 非法',
  AUTOMATION_DISPATCH_FAILED: '目标派发失败',
};

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

function sessionLabel(title: string | null | undefined): string | null {
  if (!title) return null;
  return truncate(title, TITLE_MAX_LENGTH);
}

export interface NotificationScopeInput {
  tenantId?: string | null;
  workspaceId?: string | null;
  sessionTitle?: string | null;
  /** 覆盖默认深链（工作流人工介入指向 `/workflows/<instanceId>`） */
  deepLink?: string;
  /** 工作流元数据透传（AI 失败介入 todo.created 写 workflowNodeType='AI'） */
  workflowInstanceId?: string | null;
  nodeId?: string | null;
  workflowNodeType?: 'HUMAN' | 'AI' | 'FLAG' | null;
}

interface TodoLike {
  _id?: unknown;
  id?: unknown;
  type?: string;
  title?: string;
  description?: string;
  data?: { sessionId?: unknown; requestId?: string; toolCall?: { title?: string; toolCallId?: string } };
  elicitationData?: { sessionId?: unknown; requestId?: string };
  harnessLoginData?: { sessionId?: unknown; requestId?: string };
  cliAttentionData?: { sessionId?: unknown; attentionSeq?: number; message?: string };
}

interface ReviewLike {
  id?: unknown;
  _id?: unknown;
  sessionId?: unknown;
  userId?: unknown;
  summary?: string | null;
  files?: unknown[];
}

function stringifyId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

/**
 * 通知事件唯一入站入口（`NotificationEventPublisher.enqueue`）。
 *
 * 铁律（提案 §5.1 / 实现计划 D18）：
 * 1. `eventId` 由调用方给出且确定性（`todo:<id>` / `review:<id>` / `session:<id>:<status>:<seq>`）；
 * 2. 先写 Outbox（撞 E11000 唯一索引 → 回读忽略），再 `XADD` 唤醒；
 * 3. `XADD` 失败仅 warn（Mongo 为事实源，30s tick 兜底）；
 * 4. 全链路 try/catch 吞异常：通知旁路绝不影响审批 / 会话 / 评审主流程。
 */
export class NotificationEventPublisher {
  private frontendBase(): string {
    return config.frontendUrl.replace(/\/+$/, '');
  }

  private async publishWakeup(outboxId: string, eventId: string): Promise<void> {
    try {
      const meta = JSON.stringify(injectTraceparent({}));
      await getRedisClient().xadd(
        NOTIFICATION_DISPATCH_STREAM,
        '*',
        'outboxId',
        outboxId,
        'eventId',
        eventId,
        '_meta',
        meta,
      );
    } catch (err) {
      log.warn({ err, eventId }, 'notification dispatch wakeup failed; relying on tick scan');
    }
  }

  async enqueue(input: NotificationEventInput): Promise<void> {
    try {
      const tenantId = input.tenantId || input.userId;
      const envelope: NotificationEventEnvelope = {
        eventId: input.eventId,
        eventType: input.eventType,
        category: input.category,
        occurredAt: new Date().toISOString(),
        tenantId,
        workspaceId: input.workspaceId ?? null,
        userId: input.userId,
        title: truncate(input.title, TITLE_MAX_LENGTH),
        summary: truncate(input.summary, SUMMARY_MAX_LENGTH),
        deepLink: input.deepLink,
        data: {
          sessionId: input.data?.sessionId ?? null,
          todoId: input.data?.todoId ?? null,
          interactionId: input.data?.interactionId ?? null,
          reviewId: input.data?.reviewId ?? null,
          workgroupId: input.data?.workgroupId ?? null,
          memberSlug: input.data?.memberSlug ?? null,
          automationTriggerId: input.data?.automationTriggerId ?? null,
          automationRunId: input.data?.automationRunId ?? null,
          workflowInstanceId: input.data?.workflowInstanceId ?? null,
          nodeId: input.data?.nodeId ?? null,
          workflowNodeType: input.data?.workflowNodeType ?? null,
          needsYouKey: input.data?.needsYouKey ?? null,
        },
      };

      let outbox;
      try {
        outbox = await NotificationOutbox.create({
          eventId: envelope.eventId,
          tenantId,
          workspaceId: envelope.workspaceId,
          userId: input.userId,
          eventType: envelope.eventType,
          category: envelope.category,
          payload: envelope,
          status: 'PENDING',
          attempts: 0,
          // enqueue 即到期，Worker 可立即处理（顺延/抑制在派发时刻判定）
          nextRetryAt: new Date(),
        });
      } catch (err) {
        if ((err as { code?: number }).code === 11000) {
          log.debug({ eventId: envelope.eventId }, 'duplicate notification event ignored');
          return;
        }
        throw err;
      }

      await this.publishWakeup(String(outbox._id), envelope.eventId);
    } catch (err) {
      // 旁路不变量：通知异常绝不影响主链路
      log.error({ err, eventId: input.eventId }, 'enqueue notification event failed');
    }
  }

  /**
   * `todo.created` 入站（TodoService 四创建点统一调用）。
   *
   * 摘要**只写固定短语 + 会话标题 + 工具名**，不写工具入参原文（权限类 description 含
   * 命令 / 文件路径，禁止复用）。
   */
  async enqueueTodoCreated(todo: TodoLike, scope: NotificationScopeInput = {}): Promise<void> {
    try {
      const category = TODO_TYPE_TO_CATEGORY[todo.type ?? ''];
      if (!category) return;
      const todoId = stringifyId(todo._id ?? todo.id);
      if (!todoId) return;

      const userId = (todo as { userId?: unknown }).userId;
      if (!userId) return;

      const sessionId =
        stringifyId(todo.data?.sessionId) ??
        stringifyId(todo.elicitationData?.sessionId) ??
        stringifyId(todo.harnessLoginData?.sessionId) ??
        stringifyId(todo.cliAttentionData?.sessionId);
      const interactionId =
        todo.data?.requestId ??
        todo.elicitationData?.requestId ??
        todo.harnessLoginData?.requestId ??
        null;

      const title = sessionLabel(scope.sessionTitle);
      const toolName = todo.data?.toolCall?.title || todo.data?.toolCall?.toolCallId || null;
      let summary: string;
      switch (category) {
        case 'PERMISSION_REQUEST':
          summary = title
            ? `会话「${title}」请求调用 ${toolName ?? '工具'} 的执行权限`
            : `请求调用 ${toolName ?? '工具'} 的执行权限`;
          break;
        case 'ELICITATION_REQUEST':
          summary = title ? `会话「${title}」发起了输入请求` : 'Agent 发起了输入请求';
          break;
        case 'HARNESS_LOGIN_REQUEST':
          summary = title ? `会话「${title}」需要完成 Harness 登录` : 'Harness 需要完成登录';
          break;
        case 'WORKFLOW_INTERVENTION':
          summary = todo.title ? truncate(todo.title, SUMMARY_MAX_LENGTH) : '工作流节点需要人工介入';
          break;
        case 'CLI_ATTENTION_REQUEST': {
          const clean = (todo.cliAttentionData?.message ?? '')
            .replace(/[\u0000-\u001f\u007f]/g, ' ')
            .trim();
          summary = truncate(clean || CATEGORY_TITLES[category], SUMMARY_MAX_LENGTH);
          break;
        }
        default:
          summary = todo.title ? truncate(todo.title, SUMMARY_MAX_LENGTH) : CATEGORY_TITLES[category];
      }

      const deepLink =
        scope.deepLink ??
        (sessionId
          ? category === 'CLI_ATTENTION_REQUEST' || !interactionId
            ? `${this.frontendBase()}/sessions/${sessionId}`
            : `${this.frontendBase()}/sessions/${sessionId}#interaction-${interactionId}`
          : `${this.frontendBase()}/`);

      const needsYouKey =
        category === 'PERMISSION_REQUEST' && interactionId
          ? permissionKey(interactionId)
          : category === 'ELICITATION_REQUEST' && interactionId
            ? elicitationKey(interactionId)
            : null;

      await this.enqueue({
        eventId: `todo:${todoId}`,
        eventType: NOTIFICATION_EVENT_TYPES.todoCreated,
        category,
        tenantId: scope.tenantId ?? String(userId),
        workspaceId: scope.workspaceId ?? null,
        userId: String(userId),
        title: CATEGORY_TITLES[category],
        summary,
        deepLink,
        data:
          category === 'CLI_ATTENTION_REQUEST'
            ? { sessionId, todoId }
            : {
                sessionId,
                todoId,
                interactionId,
                reviewId: null,
                needsYouKey,
                ...(scope.workflowInstanceId
                  ? {
                      workflowInstanceId: scope.workflowInstanceId,
                      nodeId: scope.nodeId ?? null,
                      workflowNodeType: scope.workflowNodeType ?? null,
                    }
                  : {}),
              },
      });
    } catch (err) {
      log.error({ err }, 'enqueue todo notification failed');
    }
  }

  /** `session.review.requested` 入站（SessionReviewService.createForMcp） */
  async enqueueReviewRequested(review: ReviewLike, scope: NotificationScopeInput = {}): Promise<void> {
    try {
      const reviewId = stringifyId(review._id ?? review.id);
      const sessionId = stringifyId(review.sessionId);
      const userId = (review as { userId?: unknown }).userId;
      if (!reviewId || !sessionId || !userId) return;

      const title = sessionLabel(scope.sessionTitle);
      const count = Array.isArray(review.files) ? review.files.length : 0;
      const summary = title
        ? `会话「${title}」请求评审 ${count} 个文件`
        : `请求评审 ${count} 个文件`;

      await this.enqueue({
        eventId: `review:${reviewId}`,
        eventType: NOTIFICATION_EVENT_TYPES.reviewRequested,
        category: 'SESSION_REVIEW_REQUESTED',
        tenantId: scope.tenantId ?? String(userId),
        workspaceId: scope.workspaceId ?? null,
        userId: String(userId),
        title: CATEGORY_TITLES.SESSION_REVIEW_REQUESTED,
        summary,
        deepLink: `${this.frontendBase()}/sessions/${sessionId}?review=${reviewId}`,
        data: { sessionId, todoId: null, interactionId: null, reviewId, needsYouKey: reviewKey(reviewId) },
      });
    } catch (err) {
      log.error({ err }, 'enqueue review notification failed');
    }
  }

  /**
   * `automation.run.failed` 入站（AutomationExecutor / Webhook 路由）。
   *
   * 接收人安全回退：创建者仍为租户有效成员且非权限失权错误时通知创建者；
   * 否则（移出租户 / 降权为全局只读）严禁通知原创建者，改为通知租户当前活跃 admin
   * （按 createdAt 升序上限 10 名），确定性幂等键 `automation-run:<runId>:admin:<adminUserId>`。
   * 摘要仅含触发器名称 + 脱敏错误分类，严禁携带原始报文/密钥/提示词。
   */
  async enqueueAutomationRunFailed(input: {
    runId: string;
    triggerId: string;
    triggerName: string;
    tenantId: string;
    workspaceId?: string | null;
    createdByUserId: string;
    errorCode?: string | null;
    occurredAt?: string;
  }): Promise<void> {
    const baseLink = `${this.frontendBase()}/workflows/automations?triggerId=${encodeURIComponent(input.triggerId)}&runId=${encodeURIComponent(input.runId)}`;
    const summary = truncate(
      `触发器「${truncate(input.triggerName, 60)}」执行失败：${
        AUTOMATION_ERROR_DESCRIPTIONS[input.errorCode ?? ''] ?? '执行失败'
      }`,
      SUMMARY_MAX_LENGTH,
    );
    try {
      let notifyCreator = false;
      if (input.errorCode !== 'AUTOMATION_ACTOR_PERMISSION_DENIED') {
        try {
          const permission = await evaluateAutomationActorPermission({
            tenantId: input.tenantId,
            workspaceId: input.workspaceId ?? null,
            userId: input.createdByUserId,
          });
          notifyCreator = permission.allowed;
        } catch (err) {
          log.warn({ err, runId: input.runId }, 'automation failure actor permission lookup failed');
        }
      }

      if (notifyCreator) {
        await this.enqueue({
          eventId: `automation-run:${input.runId}`,
          eventType: NOTIFICATION_EVENT_TYPES.automationRunFailed,
          category: 'AUTOMATION_FAILED',
          tenantId: input.tenantId,
          workspaceId: input.workspaceId ?? null,
          userId: input.createdByUserId,
          title: CATEGORY_TITLES.AUTOMATION_FAILED,
          summary,
          deepLink: baseLink,
          data: {
            automationTriggerId: input.triggerId,
            automationRunId: input.runId,
          },
        });
        return;
      }

      const admins = await TenantMember.find({ tenantId: input.tenantId, role: 'admin' })
        .sort({ createdAt: 1 })
        .limit(10)
        .select('userId')
        .lean();
      if (admins.length === 0) {
        log.warn({ runId: input.runId, tenantId: input.tenantId }, 'automation failure has no active tenant admin to notify');
        return;
      }
      for (const admin of admins) {
        const adminUserId = String((admin as { userId?: unknown }).userId ?? '');
        if (!adminUserId) continue;
        await this.enqueue({
          eventId: `automation-run:${input.runId}:admin:${adminUserId}`,
          eventType: NOTIFICATION_EVENT_TYPES.automationRunFailed,
          category: 'AUTOMATION_FAILED',
          tenantId: input.tenantId,
          workspaceId: input.workspaceId ?? null,
          userId: adminUserId,
          title: CATEGORY_TITLES.AUTOMATION_FAILED,
          summary,
          deepLink: baseLink,
          data: {
            automationTriggerId: input.triggerId,
            automationRunId: input.runId,
          },
        });
      }
    } catch (err) {
      log.error({ err, runId: input.runId }, 'enqueue automation failure notification failed');
    }
  }

  /**
   * `workgroup.idle.escalated` 入站（成员非预期停滞两层闭环第 2 层）。
   *
   * - `eventId` 由检测器用 CAS 写入的 `idleActionAt` 毫秒值构造，同周期幂等；
   * - 只携带工作组 / 成员标识元数据，不含会话或消息正文；
   * - 深链固定 `/workgroups/{id}`，失败只告警（通知旁路不变量）。
   */
  async enqueueWorkgroupIdleEscalated(input: {
    eventId: string;
    workgroupId: string;
    workgroupName: string;
    userId: string;
    tenantId?: string | null;
    workspaceId?: string | null;
    memberSlug: string;
    title: string;
    summary: string;
  }): Promise<void> {
    try {
      await this.enqueue({
        eventId: input.eventId,
        eventType: NOTIFICATION_EVENT_TYPES.workgroupIdleEscalated,
        category: 'WORKGROUP_INTERVENTION',
        tenantId: input.tenantId || input.userId,
        workspaceId: input.workspaceId ?? null,
        userId: input.userId,
        title: input.title,
        summary: input.summary,
        deepLink: `${this.frontendBase()}/workgroups/${input.workgroupId}`,
        data: {
          workgroupId: input.workgroupId,
          memberSlug: input.memberSlug,
          needsYouKey: workgroupStalledKey(input.workgroupId, input.memberSlug),
        },
      });
    } catch (err) {
      log.error({ err, eventId: input.eventId }, 'enqueue workgroup idle escalation failed');
    }
  }
}

export const notificationEventPublisher = new NotificationEventPublisher();
export type { NotificationEventType };
