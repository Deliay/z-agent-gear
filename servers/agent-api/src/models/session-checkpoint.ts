import mongoose from 'mongoose';

/**
 * 会话轮次级代码快照（`sessioncheckpoints`，Issue #721）。
 *
 * **唯一写方 agent-api**：agent-gear 捕获上报 / controller-api 回执转述后落库；
 * controller-api / agent-gear 不读不写。对齐 `acpmessages` 口径：无 `userId` / `tenantId` /
 * `workspaceId`，不挂 tenant-scope / workspace-scope 插件，访问控制完全经会话归属链继承。
 *
 * 快照内容仅存控制器本地 Git 私有引用；本集合只存元数据。
 */
const sessionCheckpointSchema = new mongoose.Schema(
  {
    sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
    /** 对应轮次 input 消息；pre-revert 保护快照为 null */
    turnMessageId: { type: mongoose.Schema.Types.ObjectId, ref: 'AcpMessage', default: null },
    /** 会话内单调递增轮次序号（私有引用命名与保留上限排序用） */
    turnSeq: { type: Number, required: true },
    commitSha: { type: String, required: true },
    treeSha: { type: String, required: true },
    baseHeadSha: { type: String, default: null },
    changedFilesCount: { type: Number, default: 0 },
    /** 存在超限跳过文件（还原不覆盖/不删除被跳过文件） */
    partial: { type: Boolean, default: false },
    /** 被跳过文件相对路径（平台侧 ≤100 条截断，仅供展示；完整清单在控制器 commit trailer） */
    skippedPaths: { type: [String], default: [] },
    /** 回滚前保护快照（「撤销回滚」还原点） */
    isPreRevert: { type: Boolean, default: false },
    revertMode: { type: String, enum: ['CODE_ONLY', 'CODE_AND_CONVERSATION'], default: null },
    /** 撤销消费时间（被 undo 消费后置位；撤销窗口据此判定） */
    undoneAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// 幂等落库唯一约束（多副本重复上报唯一键冲突忽略）+ 列表排序
sessionCheckpointSchema.index({ sessionId: 1, turnSeq: -1 }, { unique: true });
sessionCheckpointSchema.index({ sessionId: 1, turnMessageId: 1 });

export const SessionCheckpoint = mongoose.model('SessionCheckpoint', sessionCheckpointSchema);
export type ISessionCheckpoint = mongoose.InferSchemaType<typeof sessionCheckpointSchema>;
