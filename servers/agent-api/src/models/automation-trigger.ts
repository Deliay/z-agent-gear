import mongoose from 'mongoose';
import { applyWorkspaceScope } from '../services/workspace-scope.js';

/** 自动化触发器类型（契约 AutomationTriggerKind）。 */
export const AUTOMATION_TRIGGER_KINDS = ['CRON', 'WEBHOOK'] as const;
export type AutomationTriggerKind = (typeof AUTOMATION_TRIGGER_KINDS)[number];

/** 自动化目标类型（契约 AutomationTargetKind）。 */
export const AUTOMATION_TARGET_KINDS = ['WORKFLOW', 'SESSION', 'WORKGROUP', 'BOT'] as const;
export type AutomationTargetKind = (typeof AUTOMATION_TARGET_KINDS)[number];

export const AUTOMATION_WEBHOOK_AUTH_MODES = ['HMAC_SHA256', 'BEARER_TOKEN'] as const;
export type AutomationWebhookAuthMode = (typeof AUTOMATION_WEBHOOK_AUTH_MODES)[number];

export const AUTOMATION_SIGNATURE_FORMATS = ['SHA256_HEX_PREFIXED', 'HEX', 'BASE64'] as const;
export type AutomationSignatureFormat = (typeof AUTOMATION_SIGNATURE_FORMATS)[number];

export const AUTOMATION_RUN_STATUSES = [
  'SUCCEEDED',
  'FAILED',
  'SKIPPED_DEDUPE',
  'SKIPPED_COOLDOWN',
  'SKIPPED_DISABLED',
  'SKIPPED_RATE_LIMITED',
] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

export const AUTOMATION_RUN_SOURCES = ['CRON', 'WEBHOOK', 'MANUAL_TEST'] as const;
export type AutomationRunSource = (typeof AUTOMATION_RUN_SOURCES)[number];

export const AUTOMATION_BOT_SESSION_STRATEGIES = ['ALWAYS_NEW', 'REUSE_LATEST'] as const;
export type AutomationBotSessionStrategy = (typeof AUTOMATION_BOT_SESSION_STRATEGIES)[number];

export const AUTOMATION_WORKGROUP_DELIVERIES = ['QUEUE', 'INTERRUPT'] as const;
export type AutomationWorkgroupDelivery = (typeof AUTOMATION_WORKGROUP_DELIVERIES)[number];

const encryptedSecretSchema = new mongoose.Schema(
  {
    iv: { type: String, required: true },
    ciphertext: { type: String, required: true },
    tag: { type: String, required: true },
  },
  { _id: false },
);

const workflowTargetSchema = new mongoose.Schema(
  {
    configuredWorkflowId: { type: mongoose.Schema.Types.ObjectId, ref: 'ConfiguredWorkflow', required: true },
    workingDirectoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkingDirectory', required: true },
    instanceNameTemplate: { type: String, default: null },
    createWorkflowWorktree: { type: Boolean, default: false },
    autoCompleteFirstHumanNode: { type: Boolean, default: true },
  },
  { _id: false },
);

const sessionTargetSchema = new mongoose.Schema(
  {
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', required: true },
    workingDirectoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkingDirectory', required: true },
    acpServerType: { type: String, required: true },
    modelId: { type: String, default: null },
    modeId: { type: String, default: null },
    titleTemplate: { type: String, default: null },
    initNewWorktree: { type: Boolean, default: false },
    systemPrompt: { type: String, default: null },
  },
  { _id: false },
);

const workgroupTargetSchema = new mongoose.Schema(
  {
    workgroupId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workgroup', required: true },
    subjectTemplate: { type: String, default: null },
    receiverSlugs: { type: [String], default: undefined },
    delivery: { type: String, enum: AUTOMATION_WORKGROUP_DELIVERIES, default: 'QUEUE' },
  },
  { _id: false },
);

const botTargetSchema = new mongoose.Schema(
  {
    botId: { type: mongoose.Schema.Types.ObjectId, required: true },
    sessionStrategy: {
      type: String,
      enum: AUTOMATION_BOT_SESSION_STRATEGIES,
      default: 'ALWAYS_NEW',
    },
  },
  { _id: false },
);

const targetConfigSchema = new mongoose.Schema(
  {
    workflow: { type: workflowTargetSchema, default: undefined },
    session: { type: sessionTargetSchema, default: undefined },
    workgroup: { type: workgroupTargetSchema, default: undefined },
    bot: { type: botTargetSchema, default: undefined },
  },
  { _id: false },
);

/**
 * 自动化触发器（集合 `automationtriggers`，agent-api 唯一写方；Issue #890）。
 *
 * - 无 `userId` 工作区级集合：仅挂 `applyWorkspaceScope`（独占型），服务层显式写入/过滤
 *   `tenantId`（不挂 `applyTenantScope`、不登记 `TENANT_ID_COLLECTIONS`）。
 * - `kind` 创建后不可变；`WEBHOOK` 密钥 AES-256-GCM 密文存库，永不回读。
 * - 索引由迁移 `052-automation-indexes.ts` 在 `autoIndex=false` 生产环境显式创建。
 */
const automationTriggerSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true },
    createdByUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    updatedByUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    name: { type: String, required: true, trim: true },
    description: { type: String, default: null },
    kind: { type: String, enum: AUTOMATION_TRIGGER_KINDS, required: true },
    enabled: { type: Boolean, default: true },
    targetKind: { type: String, enum: AUTOMATION_TARGET_KINDS, required: true },
    targetConfig: { type: targetConfigSchema, required: true },

    // CRON 专属
    cronExpr: { type: String, default: null },
    timezone: { type: String, default: null },
    nextRunAt: { type: Date, default: null },

    // WEBHOOK 专属
    authMode: { type: String, enum: AUTOMATION_WEBHOOK_AUTH_MODES, default: null },
    signatureHeader: { type: String, default: null },
    signatureFormat: { type: String, enum: AUTOMATION_SIGNATURE_FORMATS, default: null },
    webhookSecretEncrypted: { type: encryptedSecretSchema, default: null },
    webhookSecretHint: { type: String, default: null },
    rateLimitPerMinute: { type: Number, default: null },

    // 通用模板与防抖
    payloadTemplate: { type: String, default: null },
    dedupeKeyExpr: { type: String, default: null },
    dedupeWindowSec: { type: Number, default: 300 },
    cooldownSec: { type: Number, default: 0 },

    // 运行态摘要
    lastTriggeredAt: { type: Date, default: null },
    lastRunStatus: { type: String, enum: AUTOMATION_RUN_STATUSES, default: null },
    deletedAt: { type: Date, default: null },
  },
  { collection: 'automationtriggers', timestamps: true },
);

automationTriggerSchema.index(
  { tenantId: 1, workspaceId: 1, deletedAt: 1, createdAt: -1 },
  { name: 'idx_automation_triggers_workspace_list' },
);
automationTriggerSchema.index(
  { kind: 1, enabled: 1, nextRunAt: 1 },
  {
    name: 'idx_automation_triggers_cron_due',
    partialFilterExpression: { kind: 'CRON', enabled: true, deletedAt: null },
  },
);

applyWorkspaceScope(automationTriggerSchema);

export const AutomationTrigger = mongoose.model('AutomationTrigger', automationTriggerSchema);
export type IAutomationTrigger = mongoose.InferSchemaType<typeof automationTriggerSchema>;
