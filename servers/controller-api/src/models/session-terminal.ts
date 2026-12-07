import mongoose from 'mongoose';

/**
 * 只读终端流聚合（`sessionterminals`，Issue #682）。
 *
 * 唯一写方 controller-api（AcpPersistenceService），agent-api 只读镜像；
 * 无 userId / tenantId，访问控制完全继承会话归属（与 `acpmessages` 同口径）。
 * 终端事件不写 `acpmessages`。
 */
const sessionTerminalSchema = new mongoose.Schema(
  {
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
    terminalId: { type: String, required: true },
    toolCallId: { type: String, default: null },
    command: { type: String, default: null, maxlength: 2000 },
    cwd: { type: String, default: null, maxlength: 2048 },
    size: {
      cols: { type: Number, default: null },
      rows: { type: Number, default: null },
    },
    status: { type: String, enum: ['running', 'exited'], default: 'running' },
    exitCode: { type: Number, default: null },
    signal: { type: String, default: null, maxlength: 64 },
    cancelState: {
      type: String,
      enum: ['none', 'pending', 'accepted', 'failed'],
      default: 'none',
    },
    cancelable: { type: Boolean, default: false },
    outputSnapshot: { type: String, default: '' },
    outputTruncated: { type: Boolean, default: false },
    outputBytes: { type: Number, default: 0 },
    seq: { type: Number, default: 0 },
  },
  { timestamps: true },
);

sessionTerminalSchema.index({ sessionId: 1, createdAt: 1 });
sessionTerminalSchema.index({ sessionId: 1, terminalId: 1 }, { unique: true });

export const SessionTerminal = mongoose.model('SessionTerminal', sessionTerminalSchema);
export type ISessionTerminal = mongoose.InferSchemaType<typeof sessionTerminalSchema>;
