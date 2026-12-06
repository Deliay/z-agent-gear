import mongoose from 'mongoose';

/**
 * 会话计划写模型（`sessionplans`）——写方唯一为 controller-api。
 *
 * 计划状态独立存储（`{sessionId, planId}` 唯一），不进入消息流；
 * agent-api 只读镜像并经 `Session.plans` 投影，会话删除/启动失败时级联清理。
 */
const sessionPlanEntrySchema = new mongoose.Schema({
  content: String,
  priority: String,
  status: String,
}, { _id: false });

const sessionPlanSchema = new mongoose.Schema({
  sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
  planId: { type: String, required: true },
  planType: { type: String, enum: ['items', 'markdown', 'unknown'], default: 'items' },
  entries: { type: [sessionPlanEntrySchema], default: [] },
  content: { type: String, default: null },
  path: { type: String, default: null },
  raw: { type: mongoose.Schema.Types.Mixed },
}, { timestamps: true });

sessionPlanSchema.index({ sessionId: 1, planId: 1 }, { unique: true });

export const SessionPlan = mongoose.model('SessionPlan', sessionPlanSchema);
export type ISessionPlan = mongoose.InferSchemaType<typeof sessionPlanSchema>;
