import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';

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

export function normalizeSessionRuntimeKind(raw: unknown): SessionRuntimeKind {
  return raw === 'HOSTED_TOOL_LOOP' ? 'HOSTED_TOOL_LOOP' : 'ACP_CONTROLLER';
}

const sessionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
  // 多租户二期：租户工作区归属（创建时继承其控制器/云容器；引擎建节点会话继承 instance）
  workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: false, default: null, index: true },
  // 常驻 Bot 双运行时（Issue #889）：存量缺失读侧归一 ACP_CONTROLLER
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
  // 会话内单调状态迁移序号（controller-api 唯一写方，本服务只读镜像）；
  // 随 `session:status` 信封下发，用于跨副本稳定拼装通知幂等键。
  statusSeq: { type: Number, default: 0 },
  title: { type: String, default: 'New Session' },
  externalSessionId: { type: String },
  cwd: { type: String },
  worktreePath: { type: String },
  /** 附加工作目录（创建时下发；回滚热重建按全量运行时配置重下发） */
  additionalDirectories: { type: [String], default: [] },
  worktreeBranch: { type: String },
  endedAt: { type: Date },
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
  permissionTimeoutAction: { type: String, enum: ['use_global', 'allow_once', 'reject', 'cancel'], default: 'use_global' },
  // 工作流打标（引擎内部创建节点会话时写入；GraphQL CreateSessionInput 不暴露）
  workflowInstanceId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkflowInstance' },
  workflowNodeId: { type: String },
  // 工作组打标（workgroup-service 创建角色会话时写入；CreateSessionInput 不暴露，Session 输出只读透出）
  workgroupInstanceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workgroup' },
  workgroupMemberId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkgroupMember' },
  // 归档时间（对齐 WorkflowInstance.archivedAt：null=未归档；仅分组展示差异，不影响进程与消息）
  archivedAt: { type: Date, default: null },
  // 工作目录归属（create/import 落库；旧数据兼容读 controllerWorkspaceId 回退匹配）
  workingDirectoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkingDirectory', default: null },
  // @deprecated 兼容窗口旧字段：双写同值，清理阶段 048 移除
  controllerWorkspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'ControllerWorkspace', default: null },
  // 分叉来源会话（分叉会话才有；部分索引仅覆盖非空值，避免显式 null 入索引）
  forkedFromSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', default: null },
  // 接力来源会话（跨 Harness 会话接力产生的新会话才有；与分叉血缘并列独立）
  handedOffFromSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', default: null },
  // 创建时系统提示词快照（≤32,000 字符；内容禁入日志明文，仅记长度）
  systemPrompt: { type: String, default: null },
  // 资源进程域绑定（工作流节点/工作组成员会话继承；普通/分叉/接力会话 null）
  resourceScopeId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ResourceScope',
    default: null,
  },
}, { timestamps: true });

sessionSchema.index({ userId: 1, createdAt: -1 });
sessionSchema.index({ controllerId: 1, status: 1 });
sessionSchema.index({ tenantId: 1, workspaceId: 1 });
sessionSchema.index(
  { resourceScopeId: 1, status: 1 },
  { name: 'session_resource_scope_status' },
);
// 会话归档列表（活跃/已归档双口径）
sessionSchema.index({ userId: 1, archivedAt: 1, createdAt: -1 });
// 删除工作目录连带归档的精确匹配（新索引；旧索引保留至清理阶段 048）
sessionSchema.index({ controllerId: 1, workingDirectoryId: 1 }, { name: 'session_controller_working_directory' });
sessionSchema.index({ controllerId: 1, controllerWorkspaceId: 1 });
// 分叉来源查询（仅索引非空 ObjectId；显式 null 不入索引，避免 sparse+unique 类陷阱）
sessionSchema.index(
  { forkedFromSessionId: 1 },
  { partialFilterExpression: { forkedFromSessionId: { $type: 'objectId' } } },
);
// 接力来源查询（仅索引非空 ObjectId；显式 null 不入索引）
sessionSchema.index(
  { handedOffFromSessionId: 1 },
  { partialFilterExpression: { handedOffFromSessionId: { $type: 'objectId' } } },
);
// Bot 会话状态与个人归属复用查询（Issue #889；与迁移 052 同名同键）
sessionSchema.index(
  { botId: 1, status: 1 },
  { name: 'session_bot_status', partialFilterExpression: { botId: { $type: 'objectId' } } },
);
sessionSchema.index(
  { userId: 1, workspaceId: 1, botId: 1, createdAt: -1 },
  { name: 'session_user_workspace_bot_created' },
);
sessionSchema.index(
  { terminalTakeoverActive: 1, terminalTakeoverLeaseExpiresAt: 1 },
  { name: 'session_takeover_sweep', partialFilterExpression: { terminalTakeoverActive: true } },
);
sessionSchema.index({ protocolMode: 1, status: 1 }, { name: 'session_protocol_mode' });

applyTenantScope(sessionSchema);
applyWorkspaceScope(sessionSchema);

export const Session = mongoose.model('Session', sessionSchema);
export type ISession = mongoose.InferSchemaType<typeof sessionSchema>;