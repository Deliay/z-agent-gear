import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';
import { WORKFLOW_NODE_TYPES, WORKFLOW_CREATED_BY, WORKFLOW_NODE_SESSION_BEHAVIORS } from './workflow-template.js';

/** 已配置工作流优先执行模式（配置级默认偏好，非实例最终模式） */
export const WORKFLOW_ISOLATION_PREFERENCES = ['SUB_WORKER_PREFERRED', 'SHARED'] as const;
export type WorkflowIsolationPreference = (typeof WORKFLOW_ISOLATION_PREFERENCES)[number];
export const DEFAULT_WORKFLOW_ISOLATION_PREFERENCE: WorkflowIsolationPreference = 'SUB_WORKER_PREFERRED';

/**
 * 读侧归一：仅显式 `SHARED` 保持共享偏好，其余（缺失/null/未知）一律按默认
 * `SUB_WORKER_PREFERRED`，保证存量记录无需迁移即可读取非空字段。
 */
export function normalizeWorkflowIsolationPreference(raw: unknown): WorkflowIsolationPreference {
  return raw === 'SHARED' ? 'SHARED' : DEFAULT_WORKFLOW_ISOLATION_PREFERENCE;
}

// 注意：agentConfig 使用独立子 Schema 声明，避免内联嵌套对象被 Mongoose 物化为 {}
//（HUMAN/FLAG 节点的 agentConfig 必须保持为 null/undefined）
const agentNodeConfigSchema = new mongoose.Schema(
  {
    acpServerType: { type: String, required: true },
    modeId: { type: String },
    modelId: { type: String },
    initNewWorktree: { type: Boolean, default: false },
  },
  { _id: false },
);

const configuredNodeSchema = new mongoose.Schema(
  {
    nodeKey: { type: String, required: true },
    type: { type: String, enum: WORKFLOW_NODE_TYPES, required: true },
    name: { type: String, required: true },
    description: { type: String },
    stage: { type: String, required: true },
    prompts: { type: [String], default: undefined },
    artifactTitles: { type: [String], default: undefined },
    dependsOn: { type: [String], default: [] },
    requiresWorktree: { type: Boolean, default: false },
    // 人类节点：是否联动上游 Pull Request（仅 HUMAN 可为 true）
    linkUpstreamPullRequest: { type: Boolean, default: false },
    // ---- 会话行为（仅 AI 节点有意义；HUMAN/FLAG 恒 null，读取侧按默认值归一） ----
    // 返工时行为：缺省 ORIGINAL_SESSION（=现状）
    reworkSessionBehavior: {
      type: String,
      enum: WORKFLOW_NODE_SESSION_BEHAVIORS,
      default: undefined,
    },
    // 返工时=原始会话时是否先压缩上下文
    reworkCompactOriginalContext: { type: Boolean, default: undefined },
    // 打回后行为：缺省 NEW_SESSION（=现状）
    resumeSessionBehavior: {
      type: String,
      enum: WORKFLOW_NODE_SESSION_BEHAVIORS,
      default: undefined,
    },
    // 打回后=原始会话时是否先压缩上下文
    resumeCompactOriginalContext: { type: Boolean, default: undefined },
    // AI 节点必填；HUMAN/FLAG 节点为 null
    agentConfig: { type: agentNodeConfigSchema, default: undefined },
    // 展示顺序（仅影响 UI 排列，不影响执行顺序）
    sortOrder: { type: Number, default: undefined },
  },
  { _id: false },
);

const configuredWorkflowSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', required: true },
    // 多租户二期（F1）：租户工作区维度（跟随其控制器的工作区，服务端推导）
    resourceWorkspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workspace',
      required: false,
      default: null,
      index: true,
    },
    name: { type: String, required: true },
    // 配置级优先执行模式：缺省 SUB_WORKER_PREFERRED；存量缺失/null 读取侧归一
    preferredIsolationMode: {
      type: String,
      enum: WORKFLOW_ISOLATION_PREFERENCES,
      default: DEFAULT_WORKFLOW_ISOLATION_PREFERENCE,
    },
    // 复制来源（仅展示用，无强关联；模板后续更新不影响本副本）
    sourceTemplateId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkflowTemplate' },
    sourceTemplateVersion: { type: Number },
    // 来源：PLATFORM（默认，平台模板/空白创建）/ REPO（项目仓库模板）；存量行缺省读取侧归一为 PLATFORM
    sourceKind: { type: String, enum: ['PLATFORM', 'REPO'], default: 'PLATFORM' },
    // REPO 来源：模板文件相对仓库根的路径（.zag/workflow/templates/<fileName>）；PLATFORM 恒 null
    sourceRepoPath: { type: String, default: null },
    // REPO 来源：模板所在工作目录（WorkingDirectory）
    sourceWorkingDirectoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WorkingDirectory',
      default: null,
    },
    // @deprecated 兼容窗口旧字段：双写同值
    sourceWorkspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ControllerWorkspace',
      default: null,
    },
    nodes: { type: [configuredNodeSchema], default: [] },
    // 资源归属：HUMAN（默认，界面创建）/ AI（工作流管理工具集创建）
    createdBy: { type: String, enum: WORKFLOW_CREATED_BY, default: 'HUMAN' },
    createdBySessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', default: null },
  },
  { timestamps: true },
);

configuredWorkflowSchema.index({ userId: 1, controllerId: 1 });

applyTenantScope(configuredWorkflowSchema);
applyWorkspaceScope(configuredWorkflowSchema, { workspaceField: 'resourceWorkspaceId' });

export const ConfiguredWorkflow = mongoose.model('ConfiguredWorkflow', configuredWorkflowSchema);
export type IConfiguredWorkflow = mongoose.InferSchemaType<typeof configuredWorkflowSchema>;
