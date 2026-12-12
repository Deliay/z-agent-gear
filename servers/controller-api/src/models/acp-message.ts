import mongoose from 'mongoose';

const acpMessageSchema = new mongoose.Schema({
  sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
  direction: { type: String, enum: ['input', 'output'], required: true },
  type: { type: String, enum: ['text', 'image', 'tool_call', 'tool_result', 'plan', 'error', 'compaction', 'notice', 'permission_request'], required: true },
  content: { type: mongoose.Schema.Types.Mixed, required: true },
  metadata: { type: mongoose.Schema.Types.Mixed },
  messageId: { type: String, index: true },
  /** 归属子会话 id；null = 主会话流（单归属，一经写入不迁移） */
  subagentId: { type: String, default: null, index: true },
  /** 归属节点层级路径（根→自身，与 SubagentNode.path 同口径） */
  subagentPath: { type: [String], default: [] },
}, { timestamps: true });

acpMessageSchema.index({ sessionId: 1, createdAt: 1 });
acpMessageSchema.index({ sessionId: 1, messageId: 1 });
acpMessageSchema.index({ sessionId: 1, subagentId: 1, createdAt: 1 });
// Token 用量聚合（与 agent-api 模型同构；生产索引由 agent-api 迁移 040 统一创建）
acpMessageSchema.index(
  { sessionId: 1, _id: -1 },
  {
    name: 'acp_usage_session_id_desc',
    partialFilterExpression: { 'content.sessionUpdate': 'usage_update' },
  },
);

export const AcpMessage = mongoose.model('AcpMessage', acpMessageSchema);
export type IAcpMessage = mongoose.InferSchemaType<typeof acpMessageSchema>;
