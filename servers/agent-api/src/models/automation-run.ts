import mongoose from 'mongoose';
import { applyWorkspaceScope } from '../services/workspace-scope.js';
import {
  AUTOMATION_RUN_SOURCES,
  AUTOMATION_RUN_STATUSES,
} from './automation-trigger.js';

export const AUTOMATION_CREATED_RESOURCE_TYPES = [
  'WORKFLOW_INSTANCE',
  'SESSION',
  'WORKGROUP',
  'BOT_SESSION',
] as const;
export type AutomationCreatedResourceType = (typeof AUTOMATION_CREATED_RESOURCE_TYPES)[number];

/**
 * 自动化执行审计账本（集合 `automationruns`；仅追加不可变记录）。
 *
 * - 无 `userId` 工作区级集合：仅挂 `applyWorkspaceScope`（独占型）+ 服务层显式 `tenantId`。
 * - `sourceSummary` / `error` 严禁含原始报文、请求头、密钥或提示词全文。
 * - 30 天 TTL 自动清理（`idx_automation_runs_ttl`）。
 */
const automationRunSchema = new mongoose.Schema(
  {
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true },
    triggerId: { type: mongoose.Schema.Types.ObjectId, ref: 'AutomationTrigger', required: true },
    source: { type: String, enum: AUTOMATION_RUN_SOURCES, required: true },
    status: { type: String, enum: AUTOMATION_RUN_STATUSES, required: true },
    sourceSummary: { type: String, required: true, maxlength: 200 },
    dedupeKey: { type: String, default: null },
    createdResourceType: {
      type: String,
      enum: AUTOMATION_CREATED_RESOURCE_TYPES,
      default: null,
    },
    createdResourceId: { type: mongoose.Schema.Types.ObjectId, default: null },
    errorCode: { type: String, default: null },
    error: { type: String, default: null, maxlength: 500 },
    durationMs: { type: Number, default: null },
    createdAt: { type: Date, default: () => new Date() },
  },
  { collection: 'automationruns', timestamps: { createdAt: false, updatedAt: false } },
);

automationRunSchema.index(
  { tenantId: 1, workspaceId: 1, triggerId: 1, createdAt: -1, _id: -1 },
  { name: 'idx_automation_runs_trigger_page' },
);
automationRunSchema.index(
  { createdAt: 1 },
  { name: 'idx_automation_runs_ttl', expireAfterSeconds: 2_592_000 },
);

applyWorkspaceScope(automationRunSchema);

export const AutomationRun = mongoose.model('AutomationRun', automationRunSchema);
export type IAutomationRun = mongoose.InferSchemaType<typeof automationRunSchema>;
