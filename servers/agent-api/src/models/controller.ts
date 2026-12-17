import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';

const controllerSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  // 多租户二期：租户工作区归属（控制器注册从 ControllerKey 继承；云容器控制器继承云容器）
  workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: false, default: null, index: true },
  name: { type: String, default: '' },
  hostname: { type: String, required: true },
  type: { type: String, enum: ['local', 'cloud', 'github'], required: true },
  status: { type: String, enum: ['online', 'offline', 'registering', 'unbound'], default: 'registering' },
  keyId: { type: mongoose.Schema.Types.ObjectId, ref: 'ControllerKey', required: true, unique: true },
  version: { type: String, required: true },
  lastHeartbeatAt: { type: Date },
  lastIp: { type: String },
  worktreeDir: { type: String },
  homeDir: { type: String },
  platform: { type: String },
  // 交互式 PTY 终端能力（agent-gear register 上报，controller-api 白名单归一化写入；缺省 false）
  ptyAvailable: { type: Boolean, default: false },
  // 资源进程域能力（agent-gear register 上报，controller-api 白名单归一化写入；旧版/缺省 null）
  resourceScopeCapabilities: {
    type: new mongoose.Schema(
      {
        supported: { type: Boolean, default: false },
        cgroupV2: { type: Boolean, default: false },
        dockerProxy: { type: Boolean, default: false },
        platform: { type: String, default: null },
      },
      { _id: false },
    ),
    default: null,
  },
  // 新建会话默认注入的 MCP；历史行缺失该字段时由 resolver 归一为
  // { useAllEnabled: true, serverIds: [], customMcpServerIds: [] }
  defaultMcp: {
    useAllEnabled: { type: Boolean, default: true },
    serverIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'McpServer' }],
    // 工作区级自定义 MCP：独立于 useAllEnabled（无启用开关，仅显式列表）
    customMcpServerIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'CustomMcpServer' }],
  },
}, { timestamps: true });

controllerSchema.index({ userId: 1, status: 1 });
controllerSchema.index({ keyId: 1 }, { unique: true });

applyTenantScope(controllerSchema);
applyWorkspaceScope(controllerSchema);

export const Controller = mongoose.model('Controller', controllerSchema);
export type IController = mongoose.InferSchemaType<typeof controllerSchema>;
