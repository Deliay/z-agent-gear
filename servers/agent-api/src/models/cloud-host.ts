import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';

export {
  HARNESS_TYPES,
  HARNESS_ACP_TYPES,
  HARNESS_TYPE_FOR_ACP_SERVER,
  BUILTIN_HARNESS_KEYS,
  isBuiltinHarnessKey,
  projectBuiltinHarnessTypes,
  harnessKeysFromLegacyTypes,
} from './harness-keys.js';
export type { HarnessType, BuiltinHarnessKey } from './harness-keys.js';

export const CLOUD_HOST_STATUSES = [
  'STARTING',
  'RUNNING',
  'STOPPING',
  'STOPPED',
  'FAILED',
] as const;

export type CloudHostStatus = (typeof CLOUD_HOST_STATUSES)[number];

/**
 * 前台云容器（集合 `cloudhosts`；代码标识 CloudHost 保持不变）。
 *
 * 生命周期：创建即启动 → 停止即销毁。`status` 是云容器生命周期的唯一事实源；
 * `STARTING/RUNNING/STOPPING` 为活跃态，`STOPPED/FAILED` 为终态。数量无限制（PRD v1.0）。
 * `deletedAt` 非空表示软删除（列表隐藏，Controller/会话/消息留档）。
 */
const cloudHostSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    name: { type: String, required: true, trim: true },
    // canonical Harness key 集合（含自定义，小写 slug）
    harnessKeys: {
      type: [String],
      default: [],
    },
    // 历史字段（deprecated）：仅保留旧读取方/回滚兼容，新写入只投影内置 key
    harnessTypes: {
      type: [String],
      default: [],
    },
    status: {
      type: String,
      enum: CLOUD_HOST_STATUSES,
      default: 'STARTING',
      index: true,
    },
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', required: true, index: true },
    keyId: { type: mongoose.Schema.Types.ObjectId, ref: 'ControllerKey', required: true },
    workingDirectoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WorkingDirectory',
      required: false,
      default: null,
    },
    // @deprecated 兼容窗口旧字段（原工作目录引用）：双写同值，读取 fallback
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ControllerWorkspace',
      required: false,
      default: null,
    },
    // 多租户二期：租户工作区维度使用 `resourceWorkspaceId`；
    // 契约 `CloudHost.workspaceId` 由 resolver 映射本字段。
    resourceWorkspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workspace',
      required: false,
      default: null,
      index: true,
    },
    containerId: { type: String, default: null },
    // 创建时挂载的云存储；null=未挂载（缺省时创建报文与历史完全一致）
    storageId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'CloudStorage',
      required: false,
      default: null,
      index: true,
    },
    defaultSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', default: null },
    // 锁定的 Github 帐号；null=未选定（创建时可选定，或首次 Git 项目设置时 CAS 绑定一次）
    githubAccountId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'GitHubAccount',
      required: false,
      default: null,
    },
    // D1：创建时是否由 ready 回调自动建默认会话；历史行缺省视为 true（零迁移）
    createDefaultSession: { type: Boolean, default: true },
    startedAt: { type: Date, default: null },
    readyAt: { type: Date, default: null },
    stoppedAt: { type: Date, default: null },
    failureReason: { type: String, default: null },
    deletedAt: { type: Date, default: null },
    // 常驻项目 Bot 休眠唤醒内部生命周期字段（Issue #889；存量 everReady 读侧按 readyAt != null 归一）
    everReady: { type: Boolean, default: false },
    wakeCount: { type: Number, default: 0 },
    wakeStartedAt: { type: Date, default: null },
    wakeStorageFrom: { type: String, enum: ['IDLE', 'ARCHIVED', null], default: null },
    // 创建时规格快照（零迁移，可缺省）：旧数据全 null = 旧版云容器（分钟计费）。
    // 规格修改/删除只影响后续创建；展示与计费均以本快照为准，不回查规格表。
    specId: { type: String, default: null },
    specName: { type: String, default: null },
    specCpu: { type: Number, default: null },
    specMemoryGi: { type: Number, default: null },
    specEphemeralStorageGi: { type: Number, default: null },
    // 创建时容器基础镜像快照（零迁移，历史行全 null 读侧回退 ubuntu-container / Ubuntu）
    containerWorkloadId: { type: mongoose.Schema.Types.ObjectId, default: null },
    containerKey: { type: String, default: null },
    containerDisplayName: { type: String, default: null },
    containerImage: { type: String, default: null },
  },
  { collection: 'cloudhosts', timestamps: true },
);

cloudHostSchema.pre('validate', function preValidate(this: {
  workingDirectoryId?: mongoose.Types.ObjectId | null;
  workspaceId?: mongoose.Types.ObjectId | null;
}) {
  if (this.workingDirectoryId && !this.workspaceId) this.workspaceId = this.workingDirectoryId;
  if (this.workspaceId && !this.workingDirectoryId) this.workingDirectoryId = this.workspaceId;
});

cloudHostSchema.index({ userId: 1, status: 1 });
cloudHostSchema.index(
  { resourceWorkspaceId: 1, deletedAt: 1, createdAt: -1 },
  { name: 'cloud_host_workspace_deleted_created' },
);
cloudHostSchema.index({ status: 1, deletedAt: 1 }, { name: 'cloud_host_status_deleted' });
// A-5（PRD v1.0）：数量无限制；活跃唯一索引 uniq_active_cloud_host_per_user
// 已由迁移 011 下线（迁移 005 只读不回改），此处不得再声明。

applyTenantScope(cloudHostSchema);
// 多租户二期：独占型资源，租户工作区维度为 `resourceWorkspaceId`（计划期裁决，对齐 F1）
applyWorkspaceScope(cloudHostSchema, { workspaceField: 'resourceWorkspaceId' });

export const CloudHost = mongoose.model('CloudHost', cloudHostSchema);
export type ICloudHost = mongoose.InferSchemaType<typeof cloudHostSchema>;

/** 存量缺失 everReady 的读侧归一：历史行只要 readyAt 非空即视为曾经就绪过。 */
export function normalizeCloudHostEverReady(host: { everReady?: boolean | null; readyAt?: Date | string | null }): boolean {
  if (typeof host.everReady === 'boolean') return host.everReady;
  return host.readyAt != null;
}
