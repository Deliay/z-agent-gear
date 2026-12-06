import mongoose from 'mongoose';

/**
 * 会话计划只读镜像（`sessionplans`）。
 *
 * 写方唯一为 controller-api（`plan_update`/`plan_removed` 归一持久化）；
 * agent-api 仅经 GraphQL `Session.plans` 投影读取，并在会话删除时级联清理。
 * 计划不进入消息流（`acpmessages` 不再新增 `plan` 文档）。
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
