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
    destroyedAt: { type: Date, default: null },
    failReason: { type: String, default: null },
  },
  { timestamps: true },
);

// 唯一约束 + 列表口径（生产 autoIndex=false：由迁移 030 幂等创建）
workgroupMemberSchema.index({ workgroupId: 1, slug: 1 }, { unique: true });
workgroupMemberSchema.index({ workgroupId: 1, state: 1 });

applyTenantScope(workgroupMemberSchema);

export const WorkgroupMember = mongoose.model('WorkgroupMember', workgroupMemberSchema);
export type IWorkgroupMember = mongoose.InferSchemaType<typeof workgroupMemberSchema>;
