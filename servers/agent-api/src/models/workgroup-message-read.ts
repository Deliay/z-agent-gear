import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

/**
 * 消息已读记录：`(messageId, memberSlug)` 唯一。
 *
 * 未读 = `receiverSlugs` 含本人 slug（或空数组广播）且无本集合记录（提案 5.2 实现点 3）。
 */
const workgroupMessageReadSchema = new mongoose.Schema(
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
    messageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WorkgroupMessage',
      required: true,
    },
    memberSlug: { type: String, required: true },
    readAt: { type: Date, required: true },
  },
  { timestamps: true },
);

// 唯一约束（生产 autoIndex=false：由迁移 030 幂等创建）
workgroupMessageReadSchema.index({ messageId: 1, memberSlug: 1 }, { unique: true });

applyTenantScope(workgroupMessageReadSchema);

export const WorkgroupMessageRead = mongoose.model(
  'WorkgroupMessageRead',
  workgroupMessageReadSchema,
);
export type IWorkgroupMessageRead = mongoose.InferSchemaType<typeof workgroupMessageReadSchema>;
