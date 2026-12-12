import mongoose from 'mongoose';

const acpMessageSchema = new mongoose.Schema({
  sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
  direction: { type: String, enum: ['input', 'output'], required: true },
  type: { type: String, enum: ['text', 'image', 'tool_call', 'tool_result', 'plan', 'error', 'compaction', 'notice', 'permission_request'], required: true },
  content: { type: mongoose.Schema.Types.Mixed, required: true },
  metadata: { type: mongoose.Schema.Types.Mixed },
  messageId: { type: String, index: true },
  /** 归属子会话 id；null = 主会话流（与 controller-api 逐字段同构） */
  subagentId: { type: String, default: null, index: true },
  /** 归属节点层级路径（根→自身） */
  subagentPath: { type: [String], default: [] },
  /** 该 input 消息执行前创建的轮次快照（其余消息恒 null） */
  checkpointId: { type: mongoose.Schema.Types.ObjectId, ref: 'SessionCheckpoint', default: null },
  /** 已被「回滚代码与对话」标记折叠（不物理删除） */
  reverted: { type: Boolean, default: false },
}, { timestamps: true });

acpMessageSchema.index({ sessionId: 1, createdAt: 1 });
acpMessageSchema.index({ sessionId: 1, messageId: 1 });
acpMessageSchema.index({ sessionId: 1, subagentId: 1, createdAt: 1 });
// Token 用量聚合（生产 autoIndex=false，由 agent-api 迁移 040 兜底）：
// {sessionId:1,_id:-1} 只覆盖 usage_update 事件，按会话内倒序取最新一条
acpMessageSchema.index(
  { sessionId: 1, _id: -1 },
  {
    name: 'acp_usage_session_id_desc',
    partialFilterExpression: { 'content.sessionUpdate': 'usage_update' },
  },
);

export const AcpMessage = mongoose.model('AcpMessage', acpMessageSchema);
export type IAcpMessage = mongoose.InferSchemaType<typeof acpMessageSchema>;
