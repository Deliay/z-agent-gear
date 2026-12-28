import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';

export const DEFAULT_MAX_CONCURRENT_WORKFLOWS = 2;
export const MIN_MAX_CONCURRENT_WORKFLOWS = 1;
export const MAX_MAX_CONCURRENT_WORKFLOWS = 100;

/** 读侧归一：仅合法整数 1..100 原样返回，缺失/非法/历史脏值统一归一为默认 2。 */
export function normalizeMaxConcurrentWorkflows(raw: unknown): number {
  if (
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw >= MIN_MAX_CONCURRENT_WORKFLOWS &&
    raw <= MAX_MAX_CONCURRENT_WORKFLOWS
  ) {
    return raw;
  }
  return DEFAULT_MAX_CONCURRENT_WORKFLOWS;
}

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
  // 单个控制器最大同时执行工作流数（默认 2；1..100 整数；存量缺失/非法读侧归一 2）
  maxConcurrentWorkflows: {
    type: Number,
    default: DEFAULT_MAX_CONCURRENT_WORKFLOWS,
    min: MIN_MAX_CONCURRENT_WORKFLOWS,
    max: MAX_MAX_CONCURRENT_WORKFLOWS,
  },
  lastHeartbeatAt: { type: Date },
  lastIp: { type: String },
  worktreeDir: { type: String },
  homeDir: { type: String },
  platform: { type: String },
  // 交互式 PTY 终端能力（agent-gear register 上报，controller-api 白名单归一化写入；缺省 false）
  ptyAvailable: { type: Boolean, default: false },
  ptyFeatures: {
    type: new mongoose.Schema(
      {
        tuiAttach: { type: Boolean, default: false },
        ptyCliHook: { type: Boolean, default: false },
      },
      { _id: false },
    ),
    default: () => ({ tuiAttach: false, ptyCliHook: false }),
  },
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
