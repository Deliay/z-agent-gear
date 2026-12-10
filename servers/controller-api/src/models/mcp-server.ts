import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

const mcpServerSchema = new mongoose.Schema(
  {
    userId: { type: String, required: true, index: true },
    tenantId: { type: String, required: true, index: true },
    name: { type: String, required: true },
    transport: { type: String, enum: ['registered_proxy', 'http', 'platform'], default: 'registered_proxy' },
    source: { type: String, enum: ['proxy', 'manual', 'platform'], default: 'proxy' },
    enabled: { type: Boolean, default: true },
    command: { type: String },
    url: { type: String },
    headersEncrypted: { type: Object },
    proxyConnectionId: { type: String, index: true },
    status: { type: String, enum: ['active', 'offline', 'disabled'], default: 'active' },
    tools: [{ name: { type: String }, description: { type: String } }],
    toolsSyncedAt: { type: Date },
    lastHeartbeatAt: { type: Date },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret: Record<string, unknown>) => {
        ret.id = ret._id;
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  },
);

// 多租户一期（F6）：唯一索引与 agent-api `McpServer` 保持同构 `{tenantId,userId,name}`。
// 两服务共享同一 `mcpservers` 集合；若此处仍声明旧 `{userId,name}` 唯一索引，
// Mongoose autoIndex 会在迁移 018 删除旧索引后再次建回，导致团队租户同名服务 E11000。
mcpServerSchema.index({ tenantId: 1, userId: 1, name: 1 }, { unique: true });

applyTenantScope(mcpServerSchema);

export const McpServer = mongoose.model('McpServer', mcpServerSchema);
export type IMcpServer = mongoose.InferSchemaType<typeof mcpServerSchema>;
