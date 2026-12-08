import mongoose from 'mongoose';

/**
 * 会话待发队列聚合（`sessionqueuedprompts`，Issue #720）。
 *
 * **唯一写方 agent-api**：controller-api / agent-gear 不读不写；持久化队列是唯一事实源，
 * agent-gear `bridge.inputQueue` 仅保留并发防重入职责，严禁双端排队。
 *
 * 对齐 `acpmessages` / `sessionterminals` 口径：无 `userId` / `tenantId` / `workspaceId`，
 * 不挂 tenant-scope / workspace-scope 插件，访问控制完全经会话归属链继承。
 *
 * 状态机（CAS 单调）：PENDING → DISPATCHING（派发认领）→ 成功删除 / 失败回退 PENDING /
 * 连续失败 ≥3 终态 CANCELLED；PENDING → CANCELLED（用户删除软取消）。
 */
const sessionQueuedPromptSchema = new mongoose.Schema(
  {
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
    /** QUEUE 排队按 FIFO 消费；STEER 立即纠偏（必要时安全中断当前轮次后优先续发） */
    mode: { type: String, enum: ['QUEUE', 'STEER'], default: 'QUEUE' },
    status: { type: String, enum: ['PENDING', 'DISPATCHING', 'CANCELLED'], default: 'PENDING' },
    /** 合并文本（多片段文本拼接，与 AcpMessage.content 口径一致；纯非文本片段时为 ''） */
    content: { type: String, default: '' },
    /** 有序全量片段 JSON（含 image 等非文本块，与 AcpMessage.metadata.parts 口径一致） */
    parts: { type: mongoose.Schema.Types.Mixed, default: [] },
    /** 连续派发失败计数（≥3 → CANCELLED 终态） */
    attempts: { type: Number, default: 0 },
    /** 派发连续失败终态原因（截断 ≤500；用户删除为 null） */
    error: { type: String, default: null, maxlength: 500 },
  },
  { timestamps: true },
);

// 派发取队首 + 上限计数共用（schema 声明 + 迁移 035 兜底，生产 autoIndex=false 纪律）
sessionQueuedPromptSchema.index({ sessionId: 1, status: 1, createdAt: 1 });

export const SessionQueuedPrompt = mongoose.model('SessionQueuedPrompt', sessionQueuedPromptSchema);
export type ISessionQueuedPrompt = mongoose.InferSchemaType<typeof sessionQueuedPromptSchema>;
