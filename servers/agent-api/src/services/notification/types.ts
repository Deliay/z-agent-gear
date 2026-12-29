import type { NotificationCategory } from '../../models/notification-preferences.js';

export type { NotificationCategory };

export const NOTIFICATION_DISPATCH_STREAM = 'notification:dispatch';
export const NOTIFICATION_CONSUMER_GROUP = 'notification-workers';
export const NOTIFICATION_PRESENCE_KEY_PREFIX = 'notification:presence';
export const NOTIFICATION_SSE_KEY_PREFIX = 'notification:sse';
export const PRESENCE_TTL_SECONDS = 60;

/** 重试退避（1s / 5s / 30s / 2min）；第 4 次失败后进入死信（终态） */
export const RETRY_DELAYS_MS = [1_000, 5_000, 30_000, 120_000] as const;
/** 最大投递尝试次数（首次 + 3 次重试；第 4 次失败 → DEAD_LETTER） */
export const MAX_DELIVERY_ATTEMPTS = 4;
/** 认领租约（多副本安全） */
export const LEASE_MS = 60_000;
/** 后台兜底扫描周期 */
export const WORKER_TICK_INTERVAL_MS = 30_000;
/** 单批消费上限 */
export const WORKER_BATCH_SIZE = 50;

/** SKIPPED 终态原因常量（写入 `deliveries[].lastError`，面板不展示、日志/测试需要可读原因） */
export const DELIVERY_REASONS = {
  preferenceOff: 'preference-off',
  quietHoursExpired: 'quiet-hours-expired',
  webActive: 'web-active',
  /** 内部标记：DELAY 顺延已排期（区分「初始到期」与「延迟窗口已过」） */
  webActiveDelayed: 'web-active-delayed',
  subscriptionGone: 'subscription-gone',
  endpointGone: 'endpoint-gone',
  webPushNotConfigured: 'web-push-not-configured',
  resolved: 'resolved',
  notPending: 'not-pending',
  referenceGone: 'reference-gone',
  noTargets: 'no-targets',
  imBindingGone: 'im-binding-gone',
  imConnectionDisabled: 'im-connection-disabled',
  wechatContextTokenMissing: 'wechat-context-token-missing',
  wechatContextTokenExpired: 'wechat-context-token-expired',
  qqPassiveWindowExpired: 'qq-passive-window-expired',
  qqActiveQuotaExhausted: 'qq-active-quota-exhausted',
  imPlatformRejected: 'im-platform-rejected',
} as const;

export type DeliveryReason = (typeof DELIVERY_REASONS)[keyof typeof DELIVERY_REASONS];

/** 事件时效窗口（毫秒）：免打扰顺延出时段后若已过期 → 放弃投递 */
export const INTERACTION_WINDOWS_MS: Record<NotificationCategory, number> = {
  PERMISSION_REQUEST: 15 * 60 * 1000,
  ELICITATION_REQUEST: 30 * 60 * 1000,
  HARNESS_LOGIN_REQUEST: 30 * 60 * 1000,
  WORKFLOW_INTERVENTION: 5 * 60 * 1000,
  WORKGROUP_INTERVENTION: 5 * 60 * 1000,
  SESSION_COMPLETED: 5 * 60 * 1000,
  SESSION_FAILED: 5 * 60 * 1000,
  SESSION_DISCONNECTED: 5 * 60 * 1000,
  SESSION_REVIEW_REQUESTED: 30 * 60 * 1000,
  AUTOMATION_FAILED: 5 * 60 * 1000,
  CLI_ATTENTION_REQUEST: 5 * 60 * 1000,
};

/** 交互类事件（Push urgency=high） */
export const INTERACTIVE_CATEGORIES: ReadonlySet<NotificationCategory> = new Set([
  'PERMISSION_REQUEST',
  'ELICITATION_REQUEST',
  'HARNESS_LOGIN_REQUEST',
  'WORKFLOW_INTERVENTION',
  'WORKGROUP_INTERVENTION',
  'SESSION_REVIEW_REQUESTED',
  'CLI_ATTENTION_REQUEST',
]);

export const NOTIFICATION_EVENT_TYPES = {
  todoCreated: 'todo.created',
  humanPending: 'workflow.human.pending',
  sessionStatus: 'session.status',
  reviewRequested: 'session.review.requested',
  workgroupIdleEscalated: 'workgroup.idle.escalated',
  automationRunFailed: 'automation.run.failed',
} as const;

export type NotificationEventType =
  (typeof NOTIFICATION_EVENT_TYPES)[keyof typeof NOTIFICATION_EVENT_TYPES];

/** 事件信封（Outbox `payload` 持久化形态；入站即脱敏） */
export interface NotificationEventEnvelope {
  eventId: string;
  eventType: NotificationEventType;
  category: NotificationCategory;
  occurredAt: string;
  tenantId: string;
  workspaceId: string | null;
  userId: string;
  title: string;
  summary: string;
  deepLink: string;
  data: {
    sessionId?: string | null;
    todoId?: string | null;
    interactionId?: string | null;
    reviewId?: string | null;
    /** 工作组干预事件（workgroup.idle.escalated）元数据 */
    workgroupId?: string | null;
    memberSlug?: string | null;
    /** 自动化触发失败事件（automation.run.failed）元数据 */
    automationTriggerId?: string | null;
    automationRunId?: string | null;
    /** 工作流事件元数据（workflow.human.pending 与 AI 失败介入 todo.created） */
    workflowInstanceId?: string | null;
    nodeId?: string | null;
    workflowNodeType?: 'HUMAN' | 'AI' | 'FLAG' | null;
    /** Needs You 深链稳定键（仅 Outbox payload.data 并由 WEB_PUSH 适配器消费；Webhook 不输出） */
    needsYouKey?: string | null;
  };
}

export interface NotificationEventInput {
  eventId: string;
  eventType: NotificationEventType;
  category: NotificationCategory;
  tenantId: string;
  workspaceId?: string | null;
  userId: string;
  title: string;
  summary: string;
  deepLink: string;
  data?: NotificationEventEnvelope['data'];
}

/** 渠道适配器返回结果 */
export type DeliveryOutcome =
  | { status: 'DELIVERED'; statusCode?: number; durationMs?: number }
  | { status: 'FAILED'; error: string; statusCode?: number; durationMs?: number }
  | { status: 'SKIPPED'; reason: DeliveryReason; statusCode?: number; durationMs?: number };

export const OUTBOX_DELIVERY_CHANNELS = [
  'WEB_PUSH',
  'WEBHOOK',
  'SLACK',
  'FEISHU',
  'QQ',
  'WECHAT',
  'WECOM',
] as const;
export type OutboxDeliveryChannel = (typeof OUTBOX_DELIVERY_CHANNELS)[number];

export const IM_DELIVERY_CHANNELS: ReadonlySet<string> = new Set([
  'SLACK',
  'FEISHU',
  'QQ',
  'WECHAT',
  'WECOM',
]);

export const HUMAN_NODE_WINDOW_APPLIES_TO: ReadonlySet<string> = new Set([
  'workflow.human.pending',
]);

export interface DeliveryRecipientConfig {
  channel: OutboxDeliveryChannel;
}
