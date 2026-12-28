// 对齐 contracts/notification.graphql（双写守卫见 ./notification.test.ts 逐字比对，禁止单边修改）
export const notificationTypeDefs = `#graphql
  enum NotificationCategory {
    PERMISSION_REQUEST
    ELICITATION_REQUEST
    HARNESS_LOGIN_REQUEST
    WORKFLOW_INTERVENTION
    WORKGROUP_INTERVENTION
    SESSION_COMPLETED
    SESSION_FAILED
    SESSION_DISCONNECTED
    SESSION_REVIEW_REQUESTED
    AUTOMATION_FAILED
    CLI_ATTENTION_REQUEST
  }

  enum NotificationChannelKind {
    WEB_PUSH
    WEBHOOK
    SLACK
    FEISHU
    QQ
    WECHAT
    WECOM
  }

  enum WebhookScope {
    USER
    WORKSPACE
  }

  enum WebhookDeliveryStatus {
    PENDING
    DELIVERED
    FAILED
    SKIPPED
    DEAD_LETTER
  }

  enum SuppressionMode {
    OFF
    DELAY
    SUPPRESS
  }

  type NotificationCategorySetting {
    category: NotificationCategory!
    enabled: Boolean!
  }

  type QuietHours {
    enabled: Boolean!
    startTime: String!
    endTime: String!
    timezone: String!
  }

  type WebActiveSuppression {
    mode: SuppressionMode!
    delaySeconds: Int!
  }

  type NotificationPreferences {
    categories: [NotificationCategorySetting!]!
    quietHours: QuietHours!
    webActiveSuppression: WebActiveSuppression!
  }

  type PushSubscriptionInfo {
    id: ID!
    userAgent: String
    createdAt: String!
    lastUsedAt: String
  }

  type PushStatus {
    enabled: Boolean!
    vapidPublicKey: String
    subscriptions: [PushSubscriptionInfo!]!
  }

  type WebhookEndpoint {
    id: ID!
    scope: WebhookScope!
    name: String!
    url: String!
    eventCategories: [NotificationCategory!]!
    enabled: Boolean!
    createdAt: String!
    lastDeliveryAt: String
    lastDeliveryStatus: WebhookDeliveryStatus
    secretSet: Boolean!
  }

  type WebhookTestResult {
    success: Boolean!
    statusCode: Int
    error: String
    durationMs: Int!
  }

  type NotificationSettings {
    preferences: NotificationPreferences!
    push: PushStatus!
    webhooks: [WebhookEndpoint!]!
  }

  extend type Query {
    "通知设置聚合（偏好 + 推送状态 + Webhook 列表；分支独立、按需查询）"
    notificationSettings: NotificationSettings!
  }

  input PushSubscriptionKeysInput {
    p256dh: String!
    auth: String!
  }

  input RegisterPushSubscriptionInput {
    endpoint: String!
    keys: PushSubscriptionKeysInput!
    expirationTime: String
  }

  input NotificationCategorySettingInput {
    category: NotificationCategory!
    enabled: Boolean!
  }

  input QuietHoursInput {
    enabled: Boolean!
    startTime: String!
    endTime: String!
    timezone: String!
  }

  input WebActiveSuppressionInput {
    mode: SuppressionMode!
    delaySeconds: Int!
  }

  input NotificationPreferencesInput {
    categories: [NotificationCategorySettingInput!]!
    quietHours: QuietHoursInput!
    webActiveSuppression: WebActiveSuppressionInput!
  }

  input CreateWebhookEndpointInput {
    scope: WebhookScope!
    name: String!
    url: String!
    secret: String!
    eventCategories: [NotificationCategory!]!
  }

  input UpdateWebhookEndpointInput {
    name: String
    url: String
    secret: String
    eventCategories: [NotificationCategory!]
    enabled: Boolean
  }

  extend type Mutation {
    "注册/更新浏览器推送订阅（endpoint 唯一；重复注册幂等覆盖；endpoint 已归属他人时归属迁移——同一浏览器端点仅属于当前登录并显式开启推送的用户）"
    registerPushSubscription(input: RegisterPushSubscriptionInput!): PushSubscriptionInfo!
    "注销推送订阅（按 endpoint 归属校验）"
    unregisterPushSubscription(endpoint: String!): Boolean!
    "向本人全部有效订阅发送测试推送"
    testPushNotification: Boolean!
    "全量更新通知偏好（事件开关 / 免打扰时段 / 在线抑制）"
    updateNotificationPreferences(input: NotificationPreferencesInput!): NotificationPreferences!
    "在线活跃心跳（页面可见 + SSE 连接时上报；visible=false 立即失效）"
    touchNotificationActivity(visible: Boolean!): Boolean!
    "创建 Webhook（用户级或工作区级；工作区级需当前工作区写权限）"
    createWebhookEndpoint(input: CreateWebhookEndpointInput!): WebhookEndpoint!
    updateWebhookEndpoint(id: ID!, input: UpdateWebhookEndpointInput!): WebhookEndpoint!
    deleteWebhookEndpoint(id: ID!): Boolean!
    "发送测试事件（即时验证连通性与验签载荷）"
    testWebhookEndpoint(id: ID!): WebhookTestResult!
  }
`;
