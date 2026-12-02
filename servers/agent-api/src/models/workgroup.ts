import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';

/** 工作组状态（契约 WorkgroupStatus） */
export const WORKGROUP_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type WorkgroupStatus = (typeof WORKGROUP_STATUSES)[number];

/**
 * 成员会话统一 Agent 配置快照（同 AgentNodeConfig 口径）。
 *
 * `workgroup_create` 从调用会话快照推导：`acpServerType` + `currentModeId/currentModelId`
 * 映射 `modeId/modelId`（计划 D7/F10）；`initNewWorktree` 缺省 true，`createWorkgroup`
 * （用户入口）可显式传 false 复用现有 worktree，MCP `workgroup_create` 恒 true——
 * 并行角色共用 worktree 会互踩工作区，独立 worktree 是编排正确性前提。
 */
export const workgroupAgentConfigSchema = new mongoose.Schema(
  {
    acpServerType: { type: String, required: true },
    modeId: { type: String },
    modelId: { type: String },
    initNewWorktree: { type: Boolean, default: true },
  },
  { _id: false },
);

const workgroupSchema = new mongoose.Schema(
  {
    // =创建人（提案 createdBy 归一为 userId，计划 D6）
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    // 租户工作区（可见性/租户作用域口径）
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
    // 项目工作区（成员会话的 ControllerWorkspace：创建工作区时必须显式提供，见服务层 F 事实校正）
    controllerWorkspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ControllerWorkspace',
      required: true,
    },
    name: { type: String, required: true },
    goal: { type: String, required: true },
    // 成员会话运行位置与统一 Agent 配置快照
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', required: true },
    agentConfig: { type: workgroupAgentConfigSchema, required: true },
    status: { type: String, enum: WORKGROUP_STATUSES, default: 'ACTIVE' },
    // 默认角色 @orchestrator 引用
    orchestratorMemberId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WorkgroupMember',
      default: null,
    },
    archivedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// 列表口径（生产 autoIndex=false：由迁移 030 幂等创建）
workgroupSchema.index({ tenantId: 1, createdAt: -1 });

applyTenantScope(workgroupSchema);
applyWorkspaceScope(workgroupSchema);

export const Workgroup = mongoose.model('Workgroup', workgroupSchema);
export type IWorkgroup = mongoose.InferSchemaType<typeof workgroupSchema>;
