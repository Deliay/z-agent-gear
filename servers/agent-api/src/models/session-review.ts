import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

const { Schema } = mongoose;

/** 评审文件（展示相对路径 + 解析后绝对路径） */
const sessionReviewFileSchema = new Schema(
  {
    path: { type: String, required: true },
    absPath: { type: String, required: true },
  },
  { _id: false },
);

/**
 * 会话内建 Review（Agent 经平台 MCP `agent-session-preview-tools.review` 发起）。
 *
 * 状态机：PENDING →（submit CAS）APPROVED / REJECTED / COMMENTED
 *                    →（超时 / 会话结束 / 用户取消 / 停止生成 / MCP 取消 CAS）CANCELLED
 *                      cancelReason: timeout | session_closed | user_cancelled | generation_cancelled。
 * 终态迁移统一走 `SessionReviewService.cancelPendingReview`（只对 CAS 命中记录推送/唤醒）。
 *
 * 提交载荷约束（GraphQL `submitSessionReview`，服务层校验）：fileReviews 为 plain object、
 * 键域 ⊆ files（`\`→`/`、去前导 `./` 归一后）、单文件 ≤100 条 / 总计 ≤500 条、
 * 正文与总体意见 ≤10000 字符、总载荷 ≤262144 字节；落库前做白名单拷贝。
 *
 * 多租户：`tenantId` 声明 + `applyTenantScope`（裁决 11）；归属查询一律以 `userId` 为主键
 * （有请求工作区上下文时附加当前 `tenantId` 为辅，无上下文由插件注入 `tenantId=userId`），
 * 不放宽为同租户/同工作区成员互见。无唯一索引；查询索引由迁移 023 幂等创建，
 * `{status,createdAt}` 扫描索引由迁移 044 兜底创建（与下方声明同名同键）。
 */
const sessionReviewSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  sessionId: { type: Schema.Types.ObjectId, ref: 'Session', required: true, index: true },
  controllerId: { type: Schema.Types.ObjectId, ref: 'Controller', required: true },
  files: [sessionReviewFileSchema],
  summary: { type: String },
  status: {
    type: String,
    enum: ['PENDING', 'APPROVED', 'REJECTED', 'COMMENTED', 'CANCELLED'],
    default: 'PENDING',
  },
  /** { [file: string]: ReviewComment[] }，提交时写入；PENDING/CANCELLED 为 null */
  fileReviews: { type: Schema.Types.Mixed },
  comment: { type: String },
  /** timeout | session_closed | user_cancelled | generation_cancelled（status=CANCELLED 时；无枚举约束，兼容历史值） */
  cancelReason: { type: String },
  createdAt: { type: Date, default: Date.now },
  resolvedAt: { type: Date },
});

// 后台兜底扫描窗口 { status: 'PENDING', createdAt < cutoff } 的查询索引；
// 与迁移 044 同名同键（dev autoIndex 与生产迁移一致）。
sessionReviewSchema.index(
  { status: 1, createdAt: 1 },
  { name: 'session_review_status_created' },
);

applyTenantScope(sessionReviewSchema);

export const SessionReview = mongoose.model('SessionReview', sessionReviewSchema);
