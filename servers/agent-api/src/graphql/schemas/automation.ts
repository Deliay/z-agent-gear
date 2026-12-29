// 对齐 contracts/automation.graphql（双写守卫见 ./automation.test.ts 逐字比对，禁止单边修改）
export const automationTypeDefs = `#graphql
# 定时自动化（Cron）与通用 Webhook 入站触发器 GraphQL 契约（Issue #890）
# 唯一契约事实源；后端手写 schema 与前端 GraphQL Codegen 均以此文件为准。

enum AutomationTriggerKind {
  CRON
  WEBHOOK
}

enum AutomationTargetKind {
  WORKFLOW
  SESSION
  WORKGROUP
  BOT
}

enum AutomationWebhookAuthMode {
  HMAC_SHA256
  BEARER_TOKEN
}

enum AutomationSignatureFormat {
  # sha256=<hex>（默认；兼容 GitHub / Agent Gear）
  SHA256_HEX_PREFIXED
  # <hex>（兼容 Linear / Jira / Sentry / Grafana）
  HEX
  # <base64>（兼容部分 HMAC Webhook 服务）
  BASE64
}

enum AutomationRunStatus {
  SUCCEEDED
  FAILED
  SKIPPED_DEDUPE
  SKIPPED_COOLDOWN
  SKIPPED_DISABLED
  SKIPPED_RATE_LIMITED
}

enum AutomationRunSource {
  CRON
  WEBHOOK
  MANUAL_TEST
}

enum AutomationCreatedResourceType {
  WORKFLOW_INSTANCE
  SESSION
  WORKGROUP
  BOT_SESSION
}

enum AutomationBotSessionStrategy {
  ALWAYS_NEW
  REUSE_LATEST
}

enum AutomationWorkgroupDelivery {
  QUEUE
  INTERRUPT
}

# ===== 目标配置读模型与输入 =====

type AutomationWorkflowTargetConfig {
  configuredWorkflowId: ID!
  workingDirectoryId: ID!
  # 只读派生展示名（目标被删时为 null）
  configuredWorkflowName: String
  workingDirectoryName: String
  instanceNameTemplate: String
  createWorkflowWorktree: Boolean!
  # 默认 true：自动以渲染后任务文本完成首 HUMAN 节点，推动 AI 节点执行并纳入 #882 并发排队
  autoCompleteFirstHumanNode: Boolean!
}

type AutomationSessionTargetConfig {
  controllerId: ID!
  workingDirectoryId: ID!
  controllerName: String
  workingDirectoryName: String
  acpServerType: String!
  modelId: String
  modeId: String
  titleTemplate: String
  initNewWorktree: Boolean!
  systemPrompt: String
}

type AutomationWorkgroupTargetConfig {
  workgroupId: ID!
  workgroupName: String
  subjectTemplate: String
  # 缺省由工作组按既定规则默认发给编排者 @orchestrator
  receiverSlugs: [String!]
  delivery: AutomationWorkgroupDelivery!
}

type AutomationBotTargetConfig {
  botId: ID!
  botName: String
  sessionStrategy: AutomationBotSessionStrategy!
}

type AutomationTargetConfig {
  workflow: AutomationWorkflowTargetConfig
  session: AutomationSessionTargetConfig
  workgroup: AutomationWorkgroupTargetConfig
  bot: AutomationBotTargetConfig
}

# ===== 核心实体 =====

type AutomationTrigger {
  id: ID!
  workspaceId: ID!
  name: String!
  description: String
  kind: AutomationTriggerKind!
  enabled: Boolean!
  targetKind: AutomationTargetKind!
  targetConfig: AutomationTargetConfig!

  # CRON 专属字段（WEBHOOK 时为 null）
  cronExpr: String
  timezone: String

  # WEBHOOK 专属字段（CRON 时为 null）
  authMode: AutomationWebhookAuthMode
  signatureHeader: String
  signatureFormat: AutomationSignatureFormat
  # 服务端拼接的完整入站端点 URL（基于 PUBLIC_BASE_URL，前端禁止自行拼接）
  webhookUrl: String
  # 密钥仅创建/轮换时返回一次明文，永不回读
  webhookSecretSet: Boolean!
  # 密钥前/后脱敏指纹（如最后 4 位或 null，便于核对是否已轮换；不含明文）
  webhookSecretHint: String
  rateLimitPerMinute: Int

  # 通用模板与防抖字段
  payloadTemplate: String
  dedupeKeyExpr: String
  dedupeWindowSec: Int!
  cooldownSec: Int!

  # 运行态摘要
  lastTriggeredAt: String
  lastRunStatus: AutomationRunStatus
  nextRunAt: String
  createdByUserId: ID!
  createdAt: String!
  updatedAt: String!
}

type AutomationRun {
  id: ID!
  triggerId: ID!
  workspaceId: ID!
  source: AutomationRunSource!
  status: AutomationRunStatus!
  # 脱敏来源摘要（例如 Cron 计划时刻、Webhook 事件头/摘要，不含密钥与原始全量载荷）
  sourceSummary: String!
  dedupeKey: String
  createdResourceType: AutomationCreatedResourceType
  createdResourceId: ID
  # 脱敏错误分类码与可读中文消息（成功/跳过时为 null）
  errorCode: String
  error: String
  durationMs: Int
  createdAt: String!
}

type AutomationRunConnection {
  items: [AutomationRun!]!
  nextCursor: String
  hasNextPage: Boolean!
}

type AutomationWebhookPreset {
  key: String!
  label: String!
  description: String!
  authMode: AutomationWebhookAuthMode!
  signatureHeader: String!
  signatureFormat: AutomationSignatureFormat
  dedupeKeyExpr: String
  dedupeWindowSec: Int!
  cooldownSec: Int!
  payloadTemplate: String!
  samplePayloadJson: String!
}

type CronSchedulePreview {
  valid: Boolean!
  error: String
  # 合法时返回目标时区下未来 count（默认 5）次带时区偏移的 ISO 8601 字符串（如 "2026-12-26T09:00:00+08:00" 或 UTC "Z"），前端按需本地化展示
  nextRuns: [String!]!
  minIntervalSeconds: Int
}

# ===== 变更载荷（密钥仅此处一次性返回） =====

type CreateAutomationTriggerPayload {
  trigger: AutomationTrigger!
  # 仅 kind=WEBHOOK 时返回一次性明文密钥；CRON 时为 null
  webhookSecret: String
}

type RotateAutomationWebhookSecretPayload {
  trigger: AutomationTrigger!
  # 轮换后的新明文密钥（仅返回一次，旧密钥立即失效）
  webhookSecret: String!
}

type TestAutomationTriggerPayload {
  # dryRun=true 时仅返回渲染预览，不产生真实资源与 AutomationRun
  dryRun: Boolean!
  renderedPrompt: String!
  truncated: Boolean!
  extractedDedupeKey: String
  # dryRun=false 时返回本次测试执行记录
  run: AutomationRun
}

# ===== 输入类型 =====

input AutomationWorkflowTargetConfigInput {
  configuredWorkflowId: ID!
  workingDirectoryId: ID!
  instanceNameTemplate: String
  createWorkflowWorktree: Boolean = false
  autoCompleteFirstHumanNode: Boolean = true
}

input AutomationSessionTargetConfigInput {
  controllerId: ID!
  workingDirectoryId: ID!
  acpServerType: String!
  modelId: String
  modeId: String
  titleTemplate: String
  initNewWorktree: Boolean = false
  systemPrompt: String
}

input AutomationWorkgroupTargetConfigInput {
  workgroupId: ID!
  subjectTemplate: String
  receiverSlugs: [String!]
  delivery: AutomationWorkgroupDelivery = QUEUE
}

input AutomationBotTargetConfigInput {
  botId: ID!
  sessionStrategy: AutomationBotSessionStrategy = ALWAYS_NEW
}

input AutomationTargetConfigInput {
  workflow: AutomationWorkflowTargetConfigInput
  session: AutomationSessionTargetConfigInput
  workgroup: AutomationWorkgroupTargetConfigInput
  bot: AutomationBotTargetConfigInput
}

input CreateAutomationTriggerInput {
  name: String!
  description: String
  kind: AutomationTriggerKind!
  enabled: Boolean = true
  targetKind: AutomationTargetKind!
  targetConfig: AutomationTargetConfigInput!

  # kind=CRON 必填
  cronExpr: String
  timezone: String

  # kind=WEBHOOK 可选：
  # - authMode=HMAC_SHA256（缺省）：signatureHeader 缺省 X-ZAG-Signature-256，signatureFormat 缺省 SHA256_HEX_PREFIXED
  # - authMode=BEARER_TOKEN：signatureHeader 缺省 Authorization，signatureFormat 忽略并置 null
  # - rateLimitPerMinute 缺省 30（1..300）
  authMode: AutomationWebhookAuthMode
  signatureHeader: String
  signatureFormat: AutomationSignatureFormat
  rateLimitPerMinute: Int

  # 通用模板与防抖（dedupeKeyExpr / dedupeWindowSec 仅 WEBHOOK 生效，CRON 写入时忽略并归一为 null / 0）
  payloadTemplate: String
  dedupeKeyExpr: String
  dedupeWindowSec: Int = 300
  cooldownSec: Int = 0
}

input UpdateAutomationTriggerInput {
  name: String
  description: String
  enabled: Boolean
  targetKind: AutomationTargetKind
  targetConfig: AutomationTargetConfigInput

  cronExpr: String
  timezone: String

  # 切换 authMode 且未显式传 signatureHeader / signatureFormat 时的自动归一规则：
  # - HMAC_SHA256 -> BEARER_TOKEN：若原 signatureHeader 为默认 X-ZAG-Signature-256 则自动切为 Authorization；signatureFormat 恒置 null
  # - BEARER_TOKEN -> HMAC_SHA256：若原 signatureHeader 为默认 Authorization 则自动切为 X-ZAG-Signature-256；signatureFormat 缺省置 SHA256_HEX_PREFIXED
  authMode: AutomationWebhookAuthMode
  signatureHeader: String
  signatureFormat: AutomationSignatureFormat
  rateLimitPerMinute: Int

  payloadTemplate: String
  dedupeKeyExpr: String
  dedupeWindowSec: Int
  cooldownSec: Int
}

input TestAutomationTriggerInput {
  # Webhook 测试样例 JSON（字符串形式，便于保留原始格式并校验 JSON 合法性）；Cron 可省略
  samplePayloadJson: String
  # 可选样例请求头（键自动转小写）
  sampleHeaders: JSON
  # true = 仅预览渲染结果与去重键，不实际触发；false = 真实执行一次测试触发
  dryRun: Boolean = true
}

# ===== 查询与变更 =====

extend type Query {
  "当前工作区自动化触发器列表（可按类型与启用态筛选）"
  automationTriggers(
    kind: AutomationTriggerKind
    enabled: Boolean
  ): [AutomationTrigger!]!

  "单条自动化触发器详情（仅当前工作区可见）"
  automationTrigger(id: ID!): AutomationTrigger

  "触发器执行历史（按 createdAt,_id 倒序稳定游标分页；first 缺省 20，最大 100）"
  automationRuns(
    triggerId: ID!
    first: Int = 20
    after: String
  ): AutomationRunConnection!

  "内置外部系统 Webhook 模板预设列表（GitLab / Linear / Jira / 监控告警）"
  automationWebhookPresets: [AutomationWebhookPreset!]!

  "实时校验 5 段 Cron 与 IANA 时区，并预览未来 count（1~10，默认 5）次运行时间"
  previewCronSchedule(
    cronExpr: String!
    timezone: String!
    count: Int = 5
  ): CronSchedulePreview!
}

extend type Mutation {
  "创建自动化触发器（工作区可写；WEBHOOK 类型一次性返回明文密钥）"
  createAutomationTrigger(input: CreateAutomationTriggerInput!): CreateAutomationTriggerPayload!

  "更新自动化触发器（工作区可写；kind 不可更改）"
  updateAutomationTrigger(id: ID!, input: UpdateAutomationTriggerInput!): AutomationTrigger!

  "软删除自动化触发器（工作区可写；立即停止调度与 Webhook 接收）"
  deleteAutomationTrigger(id: ID!): Boolean!

  "轮换 Webhook 触发器密钥（仅 kind=WEBHOOK；旧密钥即刻失效，新密钥仅返回一次）"
  rotateAutomationWebhookSecret(id: ID!): RotateAutomationWebhookSecretPayload!

  "测试自动化触发器：支持 dryRun 模板渲染预览或真实执行一次测试触发（工作区可写）"
  testAutomationTrigger(id: ID!, input: TestAutomationTriggerInput): TestAutomationTriggerPayload!
}
`;
