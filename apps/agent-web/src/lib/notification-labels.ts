import type {
  NotificationCategoryValue,
  SuppressionModeValue,
  WebhookDeliveryStatusValue,
  WebhookScopeValue,
} from '@/graphql/types';

/** 通知类别展示顺序（与契约/服务端 11 类常量保持一致）。 */
export const NOTIFICATION_CATEGORY_ORDER: readonly NotificationCategoryValue[] = [
  'PERMISSION_REQUEST',
  'ELICITATION_REQUEST',
  'HARNESS_LOGIN_REQUEST',
  'WORKFLOW_INTERVENTION',
  'WORKGROUP_INTERVENTION',
  'SESSION_COMPLETED',
  'SESSION_FAILED',
  'SESSION_DISCONNECTED',
  'SESSION_REVIEW_REQUESTED',
  'AUTOMATION_FAILED',
  'CLI_ATTENTION_REQUEST',
];

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategoryValue, string> = {
  PERMISSION_REQUEST: '权限审批',
  ELICITATION_REQUEST: '提问',
  HARNESS_LOGIN_REQUEST: 'Harness 登录',
  WORKFLOW_INTERVENTION: '工作流人工介入',
  WORKGROUP_INTERVENTION: '工作组干预',
  SESSION_COMPLETED: '会话完成',
  SESSION_FAILED: '会话失败',
  SESSION_DISCONNECTED: '会话断连',
  SESSION_REVIEW_REQUESTED: '评审挂起',
  AUTOMATION_FAILED: '自动化触发失败',
  CLI_ATTENTION_REQUEST: '终端 CLI 需要关注',
};

export const NOTIFICATION_CATEGORY_HINTS: Record<NotificationCategoryValue, string> = {
  PERMISSION_REQUEST: 'Agent 请求工具权限时提醒',
  ELICITATION_REQUEST: 'Agent 等待你补充信息时提醒',
  HARNESS_LOGIN_REQUEST: '需要完成 Harness 设备登录时提醒',
  WORKFLOW_INTERVENTION: '工作流运行到人工节点时提醒',
  WORKGROUP_INTERVENTION: '成员非预期停滞时提醒',
  SESSION_COMPLETED: '长任务完成时提醒',
  SESSION_FAILED: '长任务失败时提醒',
  SESSION_DISCONNECTED: '会话与控制器断连时提醒',
  SESSION_REVIEW_REQUESTED: '有评审等待处理时提醒',
  AUTOMATION_FAILED: '定时或 Webhook 自动化执行失败时提醒',
  CLI_ATTENTION_REQUEST: '终端 CLI 等待人工确认或输入时提醒',
};

export const SUPPRESSION_MODE_LABELS: Record<SuppressionModeValue, string> = {
  OFF: '关闭',
  DELAY: '延迟',
  SUPPRESS: '抑制',
};

export const WEBHOOK_SCOPE_LABELS: Record<WebhookScopeValue, string> = {
  USER: '个人',
  WORKSPACE: '工作区',
};

export const WEBHOOK_DELIVERY_STATUS_LABELS: Record<WebhookDeliveryStatusValue, string> = {
  PENDING: '待投递',
  DELIVERED: '成功',
  FAILED: '失败',
  SKIPPED: '跳过',
  DEAD_LETTER: '死信',
};

export const WEBHOOK_DELIVERY_STATUS_TONE: Record<
  WebhookDeliveryStatusValue,
  'secondary' | 'success' | 'destructive' | 'warning'
> = {
  PENDING: 'secondary',
  DELIVERED: 'success',
  FAILED: 'destructive',
  SKIPPED: 'secondary',
  DEAD_LETTER: 'warning',
};

/** 通知文案集中常量（单一来源，避免各卡片散落字符串）。 */
export const NOTIFICATION_COPY = {
  sectionTitle: '通知设置',
  sectionDescription: '浏览器推送、事件偏好、免打扰时段与 Webhook 回调',

  pushTitle: '浏览器推送',
  pushDescription: '标签页切走或关闭后，通过系统通知直达待办现场。',
  pushEnable: '开启浏览器推送',
  pushUnavailable: '当前浏览器不支持 Web Push',
  pushServerUnconfigured: '服务端未配置 Web Push',
  pushPermissionDenied: '浏览器通知权限已被拒绝，请在浏览器设置中允许本站通知后重试。',
  pushPermissionPrompt: '开启时将请求浏览器通知权限。',
  pushIosHint: 'iOS 需先「添加到主屏幕」，之后才能接收推送。',
  pushSubscriptions: '已订阅设备',
  pushNoSubscriptions: '尚未订阅任何设备',
  pushTest: '发送测试通知',
  pushTestSuccess: '测试通知已发送',
  pushTestFailure: '测试通知发送失败',
  pushTestNotDelivered: '测试通知未成功投递，请检查浏览器权限或重新开启推送',
  pushEnabledToast: '浏览器推送已开启',
  pushDisabledToast: '浏览器推送已关闭',
  pushNotSubscribed: '当前浏览器未订阅推送，无需关闭',
  pushPerBrowserHint: '此开关仅控制当前浏览器；其他设备需分别开启。',
  pushRegisterFailed: '开启推送失败，请检查浏览器权限',

  preferencesTitle: '事件偏好与免打扰',
  preferencesDescription: '按事件类型开关外部提醒；免打扰与在线抑制仅作用于浏览器推送。',
  categoriesLabel: '事件订阅',
  quietHoursTitle: '免打扰时段',
  quietHoursEnable: '启用免打扰',
  quietHoursStart: '开始时间',
  quietHoursEnd: '结束时间',
  quietHoursTimezone: '时区',
  quietHoursHint: '按所选时区判定；支持跨零点（如 22:00 → 08:00）。',
  timezoneInvalid: '时区必须是合法的 IANA 时区（如 Asia/Shanghai）',
  quietTimesInvalid: '免打扰时间格式需为 HH:mm',
  suppressionTitle: '在线抑制',
  suppressionHint: '页面可见且实时连接活跃时，延迟或抑制浏览器推送，避免与站内提醒重复。',
  suppressionMode: '抑制模式',
  delaySeconds: '延迟秒数',
  delayInvalid: '延迟秒数需在 10~600 之间',
  savePreferences: '保存通知偏好',
  saveSuccess: '通知偏好已保存',
  saveFailure: '通知偏好保存失败',

  webhookTitle: 'Webhook 回调',
  webhookDescription: '按契约签名外发事件摘要；密钥仅写入不回显。',
  webhookCreate: '新建 Webhook',
  webhookEdit: '编辑',
  webhookDelete: '删除',
  webhookSave: '保存',
  webhookTest: '发送测试事件',
  webhookEmpty: '尚未配置 Webhook，新建一个回调地址即可把平台事件接入自有系统。',
  webhookReadOnly: '当前工作区为只读，工作区级 Webhook 不可编辑；个人 Webhook 不受影响。',
  webhookName: 'Webhook 名称',
  webhookNamePlaceholder: '如：运维告警机器人',
  webhookUrl: '回调地址',
  webhookUrlPlaceholder: 'https://example.com/hooks/zag',
  webhookSecret: '共享密钥',
  webhookSecretPlaceholder: '6~128 字符，仅创建/轮换时写入',
  webhookSecretKeepHint: '留空表示不轮换密钥。',
  webhookScope: '作用域',
  webhookCategories: '订阅事件',
  webhookEnabled: '启用',
  webhookLastDelivery: '最近投递',
  webhookNoDelivery: '暂无投递记录',
  webhookCreated: 'Webhook 已创建',
  webhookUpdated: 'Webhook 已更新',
  webhookDeleted: 'Webhook 已删除',
  webhookDeleteTitle: '删除 Webhook',
  webhookDeleteDescription: '删除后该回调地址将不再接收任何事件，且无法恢复。',
  webhookNoCategory: '请至少选择一个订阅事件',
  webhookUrlInvalid: '回调地址必须是 http(s) URL',
  webhookSecretInvalid: '共享密钥长度需为 6~128 字符',
  webhookNameInvalid: '请填写 Webhook 名称',
  loadFailure: '通知设置加载失败，请稍后重试',
} as const;

/** 类别标签（未知值原样返回，避免契约扩展时显示空白）。 */
export function categoryLabel(category: string): string {
  return NOTIFICATION_CATEGORY_LABELS[category as NotificationCategoryValue] ?? category;
}

export function scopeLabel(scope: string): string {
  return WEBHOOK_SCOPE_LABELS[scope as WebhookScopeValue] ?? scope;
}

export function deliveryStatusLabel(status: string | null | undefined): string {
  if (!status) return '';
  return WEBHOOK_DELIVERY_STATUS_LABELS[status as WebhookDeliveryStatusValue] ?? status;
}
