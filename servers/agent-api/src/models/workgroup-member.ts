import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

/** 成员类型（契约 WorkgroupMemberKind） */
export const WORKGROUP_MEMBER_KINDS = ['ORCHESTRATOR', 'MEMBER', 'HUMAN'] as const;
export type WorkgroupMemberKind = (typeof WORKGROUP_MEMBER_KINDS)[number];

/** 成员状态机（提案 §4.1）；HUMAN 恒 ACTIVE，不参与状态机 */
export const WORKGROUP_MEMBER_STATES = ['CREATING', 'ACTIVE', 'DESTROYED', 'FAILED'] as const;
export type WorkgroupMemberState = (typeof WORKGROUP_MEMBER_STATES)[number];

/** 默认编排者 slug 常量 */
export const ORCHESTRATOR_SLUG = 'orchestrator';

/** 人类参与者保留 slug（建组自动生成、不可销毁、不可占用、无会话） */
export const HUMAN_SLUG = 'human';

/** 成员 worktree 清理状态机（Issue #648 / 契约 WorkgroupWorktreeCleanupState） */
export const WORKGROUP_WORKTREE_CLEANUP_STATES = ['NONE', 'PENDING', 'FAILED', 'REMOVED'] as const;
export type WorkgroupWorktreeCleanupState = (typeof WORKGROUP_WORKTREE_CLEANUP_STATES)[number];

/** 成员级 Worktree 覆盖请求（契约 WorkgroupMemberWorktreeMode；缺省 INHERIT） */
export const WORKGROUP_MEMBER_WORKTREE_MODES = [
  'INHERIT',
  'ISOLATED',
  'WORKING_DIRECTORY',
  // @deprecated 兼容窗口旧值：读侧归一为 WORKING_DIRECTORY，写侧按开关兼容
  'WORKSPACE',
] as const;
export type WorkgroupMemberWorktreeMode = (typeof WORKGROUP_MEMBER_WORKTREE_MODES)[number];

/** 成员 Worktree 生效范围（契约 WorkgroupWorktreeScope；null = 不持有副本） */
export const WORKGROUP_WORKTREE_SCOPES = ['GROUP_SHARED', 'MEMBER_ISOLATED'] as const;
export type WorkgroupWorktreeScope = (typeof WORKGROUP_WORKTREE_SCOPES)[number];

/**
 * 成员级 harness/模式/模型快照（Issue #648）：创建时冻结，三项全有或全无。
 *
 * 整体缺失 = 完整继承 Workgroup.agentConfig（`null` 在 GraphQL 表示「继承」）；
 * `modeId/modelId` 为 `''` = 沿用该 harness 默认（不覆盖）。
 */
export const workgroupMemberAgentConfigSchema = new mongoose.Schema(
  {
    acpServerType: { type: String, required: true },
    modeId: { type: String },
    modelId: { type: String },
  },
  { _id: false },
);

const workgroupMemberSchema = new mongoose.Schema(
  {
    // 内部集合的归属人统一为工作组创建人（D6：userId + tenantId 租户作用域口径）
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    workgroupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workgroup',
      required: true,
      index: true,
    },
    // 工作组内唯一；orchestrator 恒为 "orchestrator"
    slug: { type: String, required: true },
    kind: { type: String, enum: WORKGROUP_MEMBER_KINDS, default: 'MEMBER' },
    subject: { type: String, required: true },
    // 初始提示词（销毁后保留供追溯；@人类 无会话为空串）
    initialPrompt: { type: String, default: '' },
    state: { type: String, enum: WORKGROUP_MEMBER_STATES, default: 'CREATING' },
    // 当前会话；销毁后保留供只读回看
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', default: null },
    statusSubject: { type: String, default: null },
    statusDescription: { type: String, default: null },
    statusUpdatedAt: { type: Date, default: null },
    // 停滞周期审计字段（Issue #761）：0..2，CAS `$lt:2` 是唯一生效点；零迁移（缺字段按 0/null）
    idleActionCount: { type: Number, default: 0 },
    idleActionAt: { type: Date, default: null },
    destroyedAt: { type: Date, default: null },
    failReason: { type: String, default: null },
    // 成员级 harness 快照（Issue #648）：未赋值即继承组配置，读取侧归一为 null。
    agentConfig: { type: workgroupMemberAgentConfigSchema, default: undefined },
    // 成员级 Worktree 覆盖请求（Issue #760）：创建角色时冻结；HUMAN 不适用
    worktreeMode: {
      type: String,
      enum: WORKGROUP_MEMBER_WORKTREE_MODES,
      default: 'INHERIT',
    },
    // 生效范围物化：启动会话时冻结；null = 不持有 Worktree（直接工作目录目录）
    worktreeScope: { type: String, enum: WORKGROUP_WORKTREE_SCOPES, default: null },
    // worktree 登记与清理状态机（Issue #648；会话创建成功后回写，存量由迁移 033 补登记）
    worktreePath: { type: String, default: null },
    worktreeBranch: { type: String, default: null },
    worktreeCleanupState: {
      type: String,
      enum: WORKGROUP_WORKTREE_CLEANUP_STATES,
      default: 'NONE',
    },
    worktreeCleanupError: { type: String, default: null },
    worktreeCleanupAttemptedAt: { type: Date, default: null },
    worktreeRemovedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// 唯一约束 + 列表口径（生产 autoIndex=false：由迁移 030 幂等创建）
workgroupMemberSchema.index({ workgroupId: 1, slug: 1 }, { unique: true });
workgroupMemberSchema.index({ workgroupId: 1, state: 1 });

applyTenantScope(workgroupMemberSchema);

export const WorkgroupMember = mongoose.model('WorkgroupMember', workgroupMemberSchema);
export type IWorkgroupMember = mongoose.InferSchemaType<typeof workgroupMemberSchema>;
