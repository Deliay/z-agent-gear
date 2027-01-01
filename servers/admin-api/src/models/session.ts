import mongoose from 'mongoose';

/**
 * `sessions` 集合只读镜像（写方：agent-api / controller-api）。
 *
 * 仅用于模型网关 `session` scope Key 的实时可用性校验：会话存在、非终态、归属校验。
 * 字段刻意保持最小集，不参与会话业务写入；与 agent-api `models/session.ts` 同步演进。
 */
const sessionSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', index: true },
    // 只读镜像既有字段：会话所属工作区（由 agent-api/controller-api 写入），供网关作用域解析
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', default: null },
    status: {
      type: String,
      enum: ['creating', 'connecting', 'idling', 'running', 'disconnected', 'ended'],
      index: true,
    },
    endedAt: { type: Date, default: null },
  },
  { collection: 'sessions', timestamps: true },
);

sessionSchema.index({ userId: 1, createdAt: -1 });

export const Session = mongoose.model('Session', sessionSchema);
export type ISession = mongoose.InferSchemaType<typeof sessionSchema>;
