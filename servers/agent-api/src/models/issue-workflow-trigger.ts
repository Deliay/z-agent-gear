import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

/** 触发记录状态机：工作区准备 → 实例化 → 等待并完成首个人类节点 → 完成/失败。 */
export const ISSUE_TRIGGER_STATUSES = [
  'PENDING_WORKSPACE',
  'PENDING_INSTANTIATE',
  'PENDING_HUMAN_NODE',
  'COMPLETED',
  'FAILED',
] as const;
export type IssueTriggerStatus = (typeof ISSUE_TRIGGER_STATUSES)[number];

/**
 * Issue 触发记录（集合 `issue_workflow_triggers`）。
 *
 * 唯一索引 `(controllerId, repoFullName, labelName, issueId, linkageId)` 是
 * 「这个 Issue 对这条联动配置未曾创建过工作流」的权威幂等闸（#613 追加 linkageId：
 * 同控制器不同工作区复用同标签时各配置独立触发；迁移 032 同名替换）。
 * 快照字段保证配置删除后仍可继续推进/留档。
 */
const issueWorkflowTriggerSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', required: true },
    /** 命中配置引用（配置删除后留档） */
    linkageId: { type: mongoose.Schema.Types.ObjectId, default: null },
    configuredWorkflowId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ConfiguredWorkflow',
      required: true,
    },
    labelName: { type: String, required: true },
    repoFullName: { type: String, required: true },
    /** GitHub issue 数字 ID（字符串落库，幂等键组成部分） */
    issueId: { type: String, required: true },
    issueNumber: { type: Number, required: true },
    issueTitle: { type: String, required: true },
    issueUrl: { type: String, default: null },
    issueAuthor: { type: String, default: null },
    /** 触发人（GitHub `sender`，即添加触发标签者）快照 */
    triggerSenderId: { type: Number, default: null },
    triggerSenderLogin: { type: String, default: null },
    /** 触发人经 `GitHubAccount.githubUserId` 匹配到的平台成员（未匹配为 null） */
    triggerUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    /** Issue 正文快照（首个人类节点输入用；≤64000） */
    issueBody: { type: String, default: null },
    status: { type: String, enum: ISSUE_TRIGGER_STATUSES, default: 'PENDING_WORKSPACE' },
    workingDirectoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkingDirectory', default: null },
    // @deprecated 兼容窗口旧字段：双写同值
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'ControllerWorkspace', default: null },
    setupOperationId: { type: mongoose.Schema.Types.ObjectId, default: null },
    workflowInstanceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WorkflowInstance',
      default: null,
    },
    /** 待自动完成的首个人类节点 */
    humanNodeId: { type: String, default: null },
    /** 已完成的首个人类节点 */
    completedNodeId: { type: String, default: null },
    commentId: { type: Number, default: null },
    /** 回评尝试次数（失败后仅补偿一次） */
    commentAttempts: { type: Number, default: 0 },
    /** 回评失败原因（不阻断推进） */
    commentError: { type: String, default: null },
    failureReason: { type: String, default: null },
  },
  { collection: 'issue_workflow_triggers', timestamps: true },
);

// 幂等闸：同一 Issue 对同一（控制器 × 仓库 × 标签 × 联动配置）只触发一次。
// 联动配置维度（linkageId）承载本地「同控制器不同工作区复用同标签」语义（#613）：
// 两条配置各自幂等，互不吞并；云容器因标签唯一性天然一条。
issueWorkflowTriggerSchema.index(
  { controllerId: 1, repoFullName: 1, labelName: 1, issueId: 1, linkageId: 1 },
  { unique: true, name: 'uniq_issue_workflow_trigger' },
);
// 启动扫描 / 定时恢复
issueWorkflowTriggerSchema.index({ controllerId: 1, status: 1 });
issueWorkflowTriggerSchema.index({ status: 1, updatedAt: -1 });

applyTenantScope(issueWorkflowTriggerSchema);

export const IssueWorkflowTrigger = mongoose.model('IssueWorkflowTrigger', issueWorkflowTriggerSchema);
export type IIssueWorkflowTrigger = mongoose.InferSchemaType<typeof issueWorkflowTriggerSchema>;
