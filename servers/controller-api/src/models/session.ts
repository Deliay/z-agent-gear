import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

const configOptionSchema = new mongoose.Schema({
  id: String,
  name: String,
  description: String,
  category: String,
  type: String,
  currentValue: mongoose.Schema.Types.Mixed,
  options: [{ value: String, name: String }],
}, { _id: false });

export const SESSION_RUNTIME_KINDS = ['ACP_CONTROLLER', 'HOSTED_TOOL_LOOP'] as const;
export type SessionRuntimeKind = (typeof SESSION_RUNTIME_KINDS)[number];

const sessionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  // 常驻 Bot 双运行时镜像字段（Issue #889；索引由 agent-api 迁移 052 创建）
  runtimeKind: { type: String, enum: SESSION_RUNTIME_KINDS, default: 'ACP_CONTROLLER', index: true },
  botId: { type: mongoose.Schema.Types.ObjectId, ref: 'Bot', default: null },
  controllerId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Controller',
    required: function requireControllerId(this: { runtimeKind?: string }) {
      return this.runtimeKind !== 'HOSTED_TOOL_LOOP';
    },
    default: null,
    index: true,
  },
  controllerName: {
    type: String,
    required: function requireControllerName(this: { runtimeKind?: string }) {
      return this.runtimeKind !== 'HOSTED_TOOL_LOOP';
    },
    default: null,
  },
  // Harness key（小写 slug，= ACP server type）；自定义 Harness 无法穷举，去枚举 + 格式约束；托管会话为 null
  acpServerType: {
    type: String,
    required: function requireAcpServerType(this: { runtimeKind?: string }) {
      return this.runtimeKind !== 'HOSTED_TOOL_LOOP';
    },
    default: null,
    match: /^[a-z][a-z0-9_-]{0,31}$/,
  },
  status: { type: String, enum: ['creating', 'connecting', 'idling', 'running', 'disconnected', 'ended'], default: 'creating' },
  protocolMode: { type: String, enum: ['ACP', 'PTY_CLI'], default: 'ACP' },
  terminalTakeoverActive: { type: Boolean, default: false },
  terminalTakeoverStartedAt: { type: Date, default: null },
  terminalTakeoverLeaseExpiresAt: { type: Date, default: null },
  terminalTakeoverPtyId: { type: String, default: null },
  activePtyId: { type: String, default: null },
  cliAttentionActive: { type: Boolean, default: false },
  cliAttentionSeq: { type: Number, default: 0 },
  cliAttentionMessage: { type: String, default: null },
  // 会话内单调状态迁移序号：仅 controller-api 在发布 session:status 前 `$inc` 分配，
  // agent-api 只读镜像。用于跨副本稳定拼装 `session:<id>:<status>:<statusSeq>` 幂等键。
  statusSeq: { type: Number, default: 0 },
  requiresAction: { type: Boolean, default: false },
  title: { type: String, default: 'New Session' },
  externalSessionId: { type: String },
  cwd: { type: String },
  endedAt: { type: Date },
  disconnectedAt: { type: Date },
  modes: { type: [{ id: String, name: String, description: String }], default: [] },
  currentModeId: { type: String },
  currentModel: { type: { id: String, name: String, provider: String } },
  currentModelId: { type: String },
  availableModels: { type: [{ id: String, name: String, provider: String }], default: [] },
  configOptions: { type: [configOptionSchema], default: [] },
  promptCapabilities: { type: { image: Boolean, audio: Boolean, embeddedContext: Boolean } },
  agentInfo: { type: { name: String, version: String } },
  authMethods: { type: [{ id: String, kind: String, name: String, description: String, url: String }], default: [] },
  authRequired: { type: Boolean, default: false },
  supportsAdditionalDirectories: { type: Boolean, default: false },
  // 能力快照（controller 上报原文；旧 controller 不上报时为 null）
  agentCapabilities: { type: mongoose.Schema.Types.Mixed },
  // 模型接入方式（controller-api 唯一写方；旧会话 null）
  modelAccessMode: { type: String, enum: ['protocol', 'file-sync', 'fallback'], default: null },
  // 初始 mode/model 应用确认失败记录（acp:initial-config:result，全部 applied 时 $unset）
  initialConfigError: { type: { modeId: String, modelId: String, error: String, at: Date } },
  // 工作流打标（与 agent-api 同步的副本字段，两服务共享 Mongo）
  workflowInstanceId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkflowInstance' },
  workflowNodeId: { type: String },
}, { timestamps: true });

sessionSchema.index({ userId: 1, createdAt: -1 });
sessionSchema.index({ controllerId: 1, status: 1 });
sessionSchema.index(
  { botId: 1, status: 1 },
  { name: 'session_bot_status', partialFilterExpression: { botId: { $type: 'objectId' } } },
);

applyTenantScope(sessionSchema);

export const Session = mongoose.model('Session', sessionSchema);
export type ISession = mongoose.InferSchemaType<typeof sessionSchema>;