import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';
import {
  WORKGROUP_WORKTREE_CLEANUP_STATES,
  type WorkgroupWorktreeCleanupState,
} from './workgroup-member.js';

/** 工作组状态（契约 WorkgroupStatus） */
export const WORKGROUP_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type WorkgroupStatus = (typeof WORKGROUP_STATUSES)[number];

/** 组级 Worktree 三态策略（契约 WorktreeMode；创建时冻结） */
export const WORKTREE_MODES = ['NONE', 'GROUP_SHARED', 'PER_MEMBER'] as const;
export type WorktreeMode = (typeof WORKTREE_MODES)[number];

/**
 * 成员会话统一 Agent 配置快照（同 AgentNodeConfig 口径）。
 *
 * `workgroup_create` 从调用会话快照推导：`acpServerType` + `currentModeId/currentModelId`
 * 映射 `modeId/modelId`（计划 D7/F10）；`initNewWorktree` 为兼容镜像，恒等于
 * `worktreeMode === 'PER_MEMBER'`（Issue #760），不再作为独立事实源。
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
    // 工作目录（成员会话的 WorkingDirectory，原 ControllerWorkspace）
    workingDirectoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WorkingDirectory',
      required: false,
      default: null,
    },
    // @deprecated 兼容窗口旧字段：双写同值；窗口期不设 required（旧文档可安全 .save()）
    controllerWorkspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ControllerWorkspace',
      required: false,
      default: null,
    },
    name: { type: String, required: true },
    goal: { type: String, required: true },
    // 成员会话运行位置与统一 Agent 配置快照
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', required: true },
    agentConfig: { type: workgroupAgentConfigSchema, required: true },
    // Worktree 三态策略（Issue #760）：创建时冻结；存量 null 由派生函数按 initNewWorktree 解释
    worktreeMode: { type: String, enum: WORKTREE_MODES, default: null },
    // 组级共享 Worktree（仅 GROUP_SHARED；清理后保留快照供追溯）
    worktreePath: { type: String, default: null },
    worktreeBranch: { type: String, default: null },
    // 组级清理状态机（与成员级同语义；默认 NONE）
    worktreeCleanupState: {
      type: String,
      enum: WORKGROUP_WORKTREE_CLEANUP_STATES,
      default: 'NONE',
    },
    worktreeCleanupError: { type: String, default: null },
    worktreeCleanupAttemptedAt: { type: Date, default: null },
    worktreeRemovedAt: { type: Date, default: null },
    status: { type: String, enum: WORKGROUP_STATUSES, default: 'ACTIVE' },
    // 默认角色 @orchestrator 引用
    orchestratorMemberId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WorkgroupMember',
      default: null,
    },
    archivedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    // 资源进程域绑定（Issue #829；普通共享/历史数据为 null）
    resourceScopeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ResourceScope',
      default: null,
    },
    resourceScopeRelation: {
      type: String,
      enum: ['OWNED', 'INHERITED'],
      default: null,
    },
    isolationMode: {
      type: String,
      enum: ['SUB_WORKER', 'SHARED'],
      default: null,
    },
  },
  { timestamps: true },
);

workgroupSchema.pre('validate', function normalizeWorkingDirectory(this: {
  workingDirectoryId?: mongoose.Types.ObjectId | null;
  controllerWorkspaceId?: mongoose.Types.ObjectId | null;
  invalidate?: (path: string, err: Error) => void;
}) {
  if (this.workingDirectoryId && !this.controllerWorkspaceId) this.controllerWorkspaceId = this.workingDirectoryId;
  if (this.controllerWorkspaceId && !this.workingDirectoryId) this.workingDirectoryId = this.controllerWorkspaceId;
  if (!this.workingDirectoryId && !this.controllerWorkspaceId) {
    this.invalidate?.('workingDirectoryId', new mongoose.Error.ValidationError());
  }
});

// 列表口径（生产 autoIndex=false：由迁移 030 幂等创建）
workgroupSchema.index({ tenantId: 1, createdAt: -1 });
workgroupSchema.index({ resourceScopeId: 1 }, { name: 'workgroup_resource_scope' });

applyTenantScope(workgroupSchema);
applyWorkspaceScope(workgroupSchema);

export const Workgroup = mongoose.model('Workgroup', workgroupSchema);
export type IWorkgroup = mongoose.InferSchemaType<typeof workgroupSchema>;
