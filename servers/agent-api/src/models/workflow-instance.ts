import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';
import { WORKFLOW_NODE_TYPES, WORKFLOW_CREATED_BY, WORKFLOW_NODE_SESSION_BEHAVIORS } from './workflow-template.js';

export const WORKFLOW_NODE_DEFAULT_EXECUTION_EPOCH = 0;

export const WORKFLOW_NODE_STATUSES = [
  'INITIALIZING',
  'READY',
  'QUEUED',
  'RUNNING',
  'DONE',
  'REJECT',
  'REWORK',
  'FAILED',
  // 中断自动重试 10 次用尽：阻断流程，需人工介入
  'RETRY_FAILED',
] as const;
export type WorkflowNodeStatus = (typeof WORKFLOW_NODE_STATUSES)[number];

export const WORKFLOW_NODE_QUEUE_INTENTS = ['START', 'REWORK', 'RESUME', 'RESTART'] as const;
export type WorkflowNodeQueueIntent = (typeof WORKFLOW_NODE_QUEUE_INTENTS)[number];
export const WORKFLOW_NODE_QUEUE_TARGET_STATUSES = ['RUNNING', 'REWORK'] as const;
export type WorkflowNodeQueueTargetStatus = (typeof WORKFLOW_NODE_QUEUE_TARGET_STATUSES)[number];

const agentNodeConfigSchema = new mongoose.Schema(
  {
    acpServerType: { type: String, required: true },
    modeId: { type: String },
    modelId: { type: String },
    initNewWorktree: { type: Boolean, default: false },
  },
  { _id: false },
);

const rejectInfoSchema = new mongoose.Schema(
  {
    reason: { type: String, required: true },
    // 发起打回的节点 nodeId
    fromNodeId: { type: String },
    at: { type: Date, required: true },
  },
  { _id: false },
);

const failInfoSchema = new mongoose.Schema(
  {
    reason: { type: String, required: true },
    // 失败来源：SESSION_STUCK / LLM_REPORTED / SESSION_START_FAILED / RETRY_EXHAUSTED（中断自动重试用尽）/
    // CONTROLLER_UNAVAILABLE（实例接续时收敛原控制器上不可达的进行中节点）/
    // MANUAL（人工「立即失败」）/ RESOURCE_SCOPE_RELEASED（根进程域释放时收敛运行中子流程节点）
    source: { type: String, required: true },
    at: { type: Date, required: true },
  },
  { _id: false },
);

// 工作流实例接续记录（接续成功时 $push 追加；时间升序）
const workflowContinuationSchema = new mongoose.Schema(
  {
    fromControllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller' },
    fromWorkingDirectoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkingDirectory' },
    // @deprecated 兼容窗口旧字段：双写同值
    fromWorkspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'ControllerWorkspace' },
    toControllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller' },
    toWorkingDirectoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkingDirectory' },
    // @deprecated 兼容窗口旧字段：双写同值
    toWorkspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'ControllerWorkspace' },
    at: { type: Date, required: true },
  },
  { _id: false },
);
workflowContinuationSchema.pre('validate', function normalizeContinuation(this: {
  fromWorkingDirectoryId?: unknown; fromWorkspaceId?: unknown;
  toWorkingDirectoryId?: unknown; toWorkspaceId?: unknown;
}) {
  if (this.fromWorkingDirectoryId && !this.fromWorkspaceId) this.fromWorkspaceId = this.fromWorkingDirectoryId;
  if (this.fromWorkspaceId && !this.fromWorkingDirectoryId) this.fromWorkingDirectoryId = this.fromWorkspaceId;
  if (this.toWorkingDirectoryId && !this.toWorkspaceId) this.toWorkspaceId = this.toWorkingDirectoryId;
  if (this.toWorkspaceId && !this.toWorkingDirectoryId) this.toWorkingDirectoryId = this.toWorkspaceId;
});

const instanceNodeSchema = new mongoose.Schema(
  {
    nodeId: { type: String, required: true },
    nodeKey: { type: String, required: true },
    type: { type: String, enum: WORKFLOW_NODE_TYPES, required: true },
    name: { type: String, required: true },
    description: { type: String },
    stage: { type: String, required: true },
    status: { type: String, enum: WORKFLOW_NODE_STATUSES, default: 'INITIALIZING' },
    // 上游实例节点 nodeId 列表（实例化时由 configuredWorkflow 的 nodeKey 依赖映射生成）
    dependsOn: { type: [String], default: [] },
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session' },
    createdAt: { type: Date, default: Date.now },
    startedAt: { type: Date },
    reworkedAt: { type: Date },
    reworkCount: { type: Number, default: 0 },
    // ---- 中断自动重试（10 次预算 + 指数退避；替代旧 fallbackSent 一次性兜底） ----
    // 当前中断 episode 已排期的重试次数（0~10）；成功重发提示词也**不**复位（防死循环），
    // 仅在推进/人工操作（complete/completeRework/reject/rework/resume/resumeFailed/restart）复位
    retryCount: { type: Number, default: 0 },
    // 下一次重试计划时间；null = 已发送/未排期
    nextRetryAt: { type: Date, default: null },
    // SCHEDULED（已排期待执行）/ RECONNECTING（已占位，close→resume→等待空闲中）
    retryPhase: { type: String, enum: ['SCHEDULED', 'RECONNECTING'], default: null },
    // RECONNECTING 的空闲等待截止（占位时间 + 5 分钟）
    retryDeadlineAt: { type: Date, default: null },
    // ENDED / IDLED：决定重发哪条提示词
    retryTrigger: { type: String, enum: ['ENDED', 'IDLED'], default: null },
    // 节点执行代次：单调递增整数；存量缺失/null/非法读取归一为 0，不暴露 GraphQL
    executionEpoch: { type: Number, default: 0, min: 0 },
    rejectInfo: { type: rejectInfoSchema, default: undefined },
    failInfo: { type: failInfoSchema, default: undefined },
    // ---- 控制器并发排队（QUEUED 节点） ----
    queuedAt: { type: Date, default: null },
    queueIntent: { type: String, enum: WORKFLOW_NODE_QUEUE_INTENTS, default: null },
    queueTargetStatus: { type: String, enum: WORKFLOW_NODE_QUEUE_TARGET_STATUSES, default: null },
    queueReworkReason: { type: String, default: null },
    queueReworkFromNodeId: { type: String, default: null },
    // ---- 实例快照字段（实例化时从最终节点图复制；旧实例缺失时由 orchestrator 回退读配置） ----
    prompts: { type: [String], default: undefined },
    artifactTitles: { type: [String], default: undefined },
    // AI 节点 Agent 配置快照（HUMAN/FLAG 节点为 null/undefined）
    agentConfig: { type: agentNodeConfigSchema, default: undefined },
    requiresWorktree: { type: Boolean, default: undefined },
    // 人类节点：是否联动上游 Pull Request（实例快照，未开始的人类节点可编辑）
    linkUpstreamPullRequest: { type: Boolean, default: false },
    // ---- 会话行为（仅 AI 节点有意义；HUMAN/FLAG 恒 null，读取侧按默认值归一） ----
    // 实例快照：实例化时从最终节点图复制；旧实例缺失时读取侧按默认值归一
    reworkSessionBehavior: {
      type: String,
      enum: WORKFLOW_NODE_SESSION_BEHAVIORS,
      default: undefined,
    },
    reworkCompactOriginalContext: { type: Boolean, default: undefined },
    resumeSessionBehavior: {
      type: String,
      enum: WORKFLOW_NODE_SESSION_BEHAVIORS,
      default: undefined,
    },
    resumeCompactOriginalContext: { type: Boolean, default: undefined },
    // 展示顺序（仅影响 UI 排列，不影响执行顺序）
    sortOrder: { type: Number, default: undefined },
    // 首个人类节点 Issue 上下文预填（仅 createWorkflowFromIssue 写入；完成时清空；旧文档读 null）
    prefilledInput: { type: String, default: null },
  },
  { _id: false },
);

const workflowInstanceSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', required: true },
    // 工作目录（WorkingDirectory，原 ControllerWorkspace）id
    workingDirectoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkingDirectory', required: false, default: null },
    // @deprecated 兼容窗口旧字段：双写同值；窗口期不设 required（旧文档/旧实例可安全 .save()）
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'ControllerWorkspace', required: false, default: null },
    // 多租户二期（F1）：租户工作区维度（继承自已配置工作流 / 实例化时当前工作区）
    resourceWorkspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workspace',
      required: false,
      default: null,
      index: true,
    },
    configuredWorkflowId: { type: mongoose.Schema.Types.ObjectId, ref: 'ConfiguredWorkflow', default: null },
    name: { type: String, required: true },
    nodes: { type: [instanceNodeSchema], default: [] },
    // 实例对外状态 = 全部 RUNNING 节点名（引擎每次转移后维护）
    currentNodeNames: { type: [String], default: [] },
    // 工作流黑板（产物 key：{nodeId}-{nodeName}-产物-{title}；打回记录 key：打回-{nodeId}-{序号}）
    blackboard: { type: Map, of: String, default: {} },
    // 黑板垃圾桶（remove 的 entry 挪入此处）
    blackboardTrash: { type: Map, of: String, default: {} },
    // 每个 key 的最后更新时间（供 BlackboardEntry.updatedAt 使用）
    blackboardUpdatedAt: { type: Map, of: Date, default: {} },
    // 工作流级追加提示词（key 去重；系统键 github-pr / github-pr-review）
    additionalPrompts: { type: Map, of: String, default: {} },
    // 工作流完成时间（全部节点 DONE 时由引擎一次性写入）
    finishedAt: { type: Date, default: null },
    // 软删除标记：删除实例时置为删除时间（实例数据保留，查询/引擎均排除）
    deletedAt: { type: Date, default: null },
    // 归档标记：归档仅移入「已归档」分组，不影响流程运转
    archivedAt: { type: Date, default: null },
    // 最后执行过的节点（实例对外状态展示；引擎每次转移按时间序更新）
    lastNodeName: { type: String, default: null },
    lastNodeStatus: { type: String, enum: WORKFLOW_NODE_STATUSES, default: null },
    // 工作流 Worktree 路径（createWorkflowWorktree=true 且 Git 工作区时存在）
    workflowWorktreePath: { type: String, default: undefined },
    // 工作流 Worktree 分支名（createWorkflowWorktree=true 且 Git 工作区时存在）
    workflowWorktreeBranch: { type: String, default: undefined },
    // Worktree 提交人快照（实例化时解析一次；null = 不下发，沿用容器级 bot）
    worktreeCommitterName: { type: String, default: null },
    worktreeCommitterEmail: { type: String, default: null },
    // 与 bot 共同提交（成员级开关在 Worktree 创建时的快照；null = 不追加共同作者）
    worktreeCoAuthorName: { type: String, default: null },
    worktreeCoAuthorEmail: { type: String, default: null },
    // Worktree 清理失败标记（deleteInstance 时清理失败，孤儿 worktree 需手动回收）
    worktreeCleanupFailed: { type: Boolean, default: false },
    // 实例接续历史（时间升序；零迁移：缺省空数组）
    continuationHistory: { type: [workflowContinuationSchema], default: [] },
    // ---- 控制器并发槽位与 FIFO 队列（Issue #882；存量缺失按 false/null 解释） ----
    concurrencySlotHeld: { type: Boolean, default: false },
    concurrencySlotAcquiredAt: { type: Date, default: null },
    queueControllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', default: null },
    queueSeq: { type: Number, default: null },
    queueQueuedAt: { type: Date, default: null },
    queueClaimedAt: { type: Date, default: null },
    queueClaimExpiresAt: { type: Date, default: null },
    queueClaimToken: { type: String, default: null },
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

workflowInstanceSchema.pre('validate', function normalizeWorkingDirectory(this: {
  workingDirectoryId?: mongoose.Types.ObjectId | null;
  workspaceId?: mongoose.Types.ObjectId | null;
  isNew?: boolean;
  invalidate?: (path: string, err: Error) => void;
}) {
  if (this.workingDirectoryId && !this.workspaceId) this.workspaceId = this.workingDirectoryId;
  if (this.workspaceId && !this.workingDirectoryId) this.workingDirectoryId = this.workspaceId;
  if (!this.workingDirectoryId && !this.workspaceId) {
    this.invalidate?.('workingDirectoryId', new mongoose.Error.ValidationError());
  }
});

workflowInstanceSchema.index(
  { resourceScopeId: 1 },
  { name: 'workflow_instance_resource_scope' },
);

// 列表游标分页（createdAt DESC, _id DESC）：索引必须包含 _id 尾部键，避免内存 SORT（迁移 041）
// 无上下文请求由 tenant-scope 注入 tenantId=userId，故 userId 口径索引同时包含 tenantId 等值前缀
workflowInstanceSchema.index(
  { tenantId: 1, userId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
  { name: 'workflow_instance_user_active_created_id' },
);
workflowInstanceSchema.index(
  { tenantId: 1, userId: 1, workspaceId: 1, createdAt: -1, _id: -1 },
  { name: 'workflow_instance_user_workspace_created_id' },
);
workflowInstanceSchema.index(
  { tenantId: 1, userId: 1, controllerId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
  { name: 'workflow_instance_user_controller_active_created_id' },
);
workflowInstanceSchema.index(
  { tenantId: 1, userId: 1, createdAt: -1, _id: -1 },
  {
    name: 'workflow_instance_user_archived_created_id',
    partialFilterExpression: { archivedAt: { $type: 'date' } },
  },
);
// 真实用户请求经 workspace-scope 注入 resourceWorkspaceId（actorFilter 为空）
workflowInstanceSchema.index(
  { resourceWorkspaceId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
  { name: 'workflow_instance_resource_active_created_id' },
);
workflowInstanceSchema.index(
  { tenantId: 1, userId: 1, workingDirectoryId: 1, createdAt: -1, _id: -1 },
  { name: 'workflow_instance_user_working_directory_created_id' },
);
workflowInstanceSchema.index(
  { resourceWorkspaceId: 1, workingDirectoryId: 1, createdAt: -1, _id: -1 },
  { name: 'workflow_instance_resource_working_directory_created_id' },
);
workflowInstanceSchema.index(
  { resourceWorkspaceId: 1, workspaceId: 1, createdAt: -1, _id: -1 },
  { name: 'workflow_instance_resource_workspace_created_id' },
);
workflowInstanceSchema.index(
  { resourceWorkspaceId: 1, controllerId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
  { name: 'workflow_instance_resource_controller_active_created_id' },
);
workflowInstanceSchema.index(
  { resourceWorkspaceId: 1, createdAt: -1, _id: -1 },
  {
    name: 'workflow_instance_resource_archived_created_id',
    partialFilterExpression: { archivedAt: { $type: 'date' } },
  },
);
workflowInstanceSchema.index({ configuredWorkflowId: 1 });
// 控制器并发调度索引（Issue #882；生产 autoIndex=false，由迁移 051 创建，同名同键同 partial）
workflowInstanceSchema.index(
  { controllerId: 1, concurrencySlotHeld: 1, deletedAt: 1 },
  { name: 'workflow_instance_controller_slot' },
);
workflowInstanceSchema.index(
  { queueControllerId: 1, queueSeq: 1 },
  {
    name: 'workflow_instance_controller_queue',
    partialFilterExpression: { queueSeq: { $type: 'number' } },
  },
);
workflowInstanceSchema.index(
  { queueClaimExpiresAt: 1 },
  {
    name: 'workflow_instance_controller_claim_expiry',
    partialFilterExpression: { queueClaimExpiresAt: { $type: 'date' } },
  },
);
// 中断自动重试调度扫描（30s 周期）：只索引存在排期的节点（部分索引，生产 autoIndex=false 由迁移 021 兜底）
workflowInstanceSchema.index(
  { 'nodes.nextRetryAt': 1 },
  { partialFilterExpression: { 'nodes.nextRetryAt': { $exists: true } } },
);

applyTenantScope(workflowInstanceSchema);
applyWorkspaceScope(workflowInstanceSchema, { workspaceField: 'resourceWorkspaceId' });

export const WorkflowInstance = mongoose.model('WorkflowInstance', workflowInstanceSchema);
export type IWorkflowInstance = mongoose.InferSchemaType<typeof workflowInstanceSchema>;
