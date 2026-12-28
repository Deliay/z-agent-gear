import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

const resourceScopeCapabilitiesSchema = new mongoose.Schema({
  supported: { type: Boolean, default: false },
  cgroupV2: { type: Boolean, default: false },
  dockerProxy: { type: Boolean, default: false },
  platform: { type: String, default: null },
}, { _id: false });

const ptyFeaturesSchema = new mongoose.Schema({
  tuiAttach: { type: Boolean, default: false },
  ptyCliHook: { type: Boolean, default: false },
}, { _id: false });

const controllerSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  // 多租户二期：租户工作区归属（注册时从 ControllerKey 继承）
  workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', default: null, index: true },
  name: { type: String, default: '' },
  hostname: { type: String, required: true },
  type: { type: String, enum: ['local', 'cloud', 'github'], required: true },
  status: { type: String, enum: ['online', 'offline', 'registering', 'unbound'], default: 'registering' },
  keyId: { type: mongoose.Schema.Types.ObjectId, ref: 'ControllerKey', required: true, unique: true },
  version: { type: String, required: true },
  homeDir: { type: String },
  platform: { type: String },
  // 交互式 PTY 终端能力（agent-gear register 上报，白名单归一化写入；缺省 false）
  ptyAvailable: { type: Boolean, default: false },
  ptyFeatures: { type: ptyFeaturesSchema, default: () => ({ tuiAttach: false, ptyCliHook: false }) },
  // 资源进程域能力（agent-gear register 上报，白名单归一化写入；旧版/非法为 null）
  resourceScopeCapabilities: { type: resourceScopeCapabilitiesSchema, default: null },
  lastHeartbeatAt: { type: Date },
  lastIp: { type: String },
}, { timestamps: true });

controllerSchema.index({ userId: 1, status: 1 });
controllerSchema.index({ keyId: 1 }, { unique: true });

applyTenantScope(controllerSchema);

export const Controller = mongoose.model('Controller', controllerSchema);
export type IController = mongoose.InferSchemaType<typeof controllerSchema>;
