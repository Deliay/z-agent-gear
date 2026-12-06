import mongoose from 'mongoose';

const subagentHistorySchema = new mongoose.Schema(
  {
    state: { type: String, required: true },
    at: { type: Date, required: true },
    detail: { type: String },
  },
  { _id: false },
);

/**
 * 原生 Subagent 子会话节点快照（写方唯一 controller-api）。
 *
 * 字段口径见技术方案 §4.1：patch 语义（缺省不变 / null 清除 / 具体值替换）；
 * `{sessionId, subagentId}` 唯一，`path` 为根→自身的 subagentId 链（含自身）。
 */
const subagentNodeSchema = new mongoose.Schema(
  {
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
    subagentId: { type: String, required: true },
    parentSubagentId: { type: String, default: null },
    path: { type: [String], default: [] },
    title: { type: String, default: null },
    description: { type: String, default: null },
    state: { type: String, enum: ['running', 'requires_action', 'idle'], default: null },
    stopReason: { type: String, default: null },
    cancelSupported: { type: Boolean, default: false },
    toolCallId: { type: String, default: null },
    cwd: { type: String, default: null },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date, default: null },
    stateChangedAt: { type: Date, default: null },
    history: { type: [subagentHistorySchema], default: [] },
  },
  { timestamps: true },
);

subagentNodeSchema.index({ sessionId: 1, subagentId: 1 }, { unique: true });
subagentNodeSchema.index({ sessionId: 1, path: 1 });
subagentNodeSchema.index({ sessionId: 1, createdAt: 1 });
subagentNodeSchema.index({ sessionId: 1, toolCallId: 1 });

export const SubagentNode = mongoose.model('SubagentNode', subagentNodeSchema);
export type ISubagentNode = mongoose.InferSchemaType<typeof subagentNodeSchema>;
