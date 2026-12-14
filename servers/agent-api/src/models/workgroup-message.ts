import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

/**
 * 工作组消息（追加式不可变：无 update/delete 服务入口，提案 6.1 / 计划 D9）。
 *
 * `receiverSlugs` 空数组 = 全员广播；Graph 依赖边以其为唯一来源。
 */
export const WORKGROUP_MESSAGE_DELIVERIES = ['QUEUE', 'INTERRUPT'] as const;
export type WorkgroupMessageDelivery = (typeof WORKGROUP_MESSAGE_DELIVERIES)[number];

const workgroupMessageSchema = new mongoose.Schema(
  {
    // 内部集合的归属人统一为工作组创建人（D6）
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    workgroupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workgroup',
      required: true,
      index: true,
    },
    // 工作组内唯一（消息标识）
    slug: { type: String, required: true },
    subject: { type: String, required: true },
    description: { type: String, required: true },
    body: { type: String, required: true },
    // 发送者角色 slug
    senderSlug: { type: String, required: true },
    // 接收者角色 slug；空 = 全员广播
    receiverSlugs: { type: [String], default: [] },
    // 投递方式（发送期意图，随消息冻结；历史行缺字段读取时按 QUEUE 兜底）。
    // 不参与查询条件，因此不新增索引。
    delivery: { type: String, enum: WORKGROUP_MESSAGE_DELIVERIES, default: 'QUEUE' },
  },
  { timestamps: true },
);

// 唯一约束 + 列表口径（生产 autoIndex=false：由迁移 030 幂等创建）
workgroupMessageSchema.index({ workgroupId: 1, slug: 1 }, { unique: true });
workgroupMessageSchema.index({ workgroupId: 1, createdAt: 1 });

applyTenantScope(workgroupMessageSchema);

export const WorkgroupMessage = mongoose.model('WorkgroupMessage', workgroupMessageSchema);
export type IWorkgroupMessage = mongoose.InferSchemaType<typeof workgroupMessageSchema>;
