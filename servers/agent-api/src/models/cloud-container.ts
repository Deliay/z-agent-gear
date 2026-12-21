import mongoose from 'mongoose';

/**
 * `cloudcontainers` 只读模型（写方为 cloud-controller）。
 * agent-api 仅用于按 hostId 查询容器状态/关联 ID，不写。
 */
const cloudContainerSchema = new mongoose.Schema(
  {
    hostId: { type: String, default: null, index: true },
    controllerKeyId: { type: String, default: null },
    containerApiKeyId: { type: String, default: null },
    userId: { type: String, default: null },
    // 与 cloud-controller 写方同步演进（多租户一期）：tenantId 与 userId 同值。
    tenantId: { type: String, default: null, index: true },
    // 与 cloud-controller 写方同步演进（多租户二期）：租户工作区 id（String 口径，startHarness 下发）
    workspaceId: { type: String, default: null, index: true },
    purpose: { type: String, default: 'idle' },
    status: { type: String, default: 'creating' },
    harnessTypes: { type: [String], default: [] },
    // 与 cloud-controller 写方同步演进（#551）：worker register 上报的 agent-gear 版本（只读镜像）
    agentGearVersion: { type: String, default: null },
    expiresAt: { type: Date, default: null },
    hostName: { type: String, default: null },
    exitReason: { type: String, default: null },
    connectedAt: { type: Date, default: null },
    exitedAt: { type: Date, default: null },
    billingAccountId: { type: String, default: null },
    currentWorkloadName: { type: String, default: null },
    installedWorkloads: { type: [mongoose.Schema.Types.Mixed], default: [] },
    // 云存储挂载（写方 cloud-controller；历史行 null 容忍）
    storageId: { type: String, default: null },
    storagePvcName: { type: String, default: null },
    storageSizeGi: { type: Number, default: null },
    storageWorkspaceId: { type: String, default: null },
    storageRestorePath: { type: String, default: null },
    storageArchiveStatus: { type: String, default: null },
    storageArchiveId: { type: String, default: null },
    storageArchiveFileName: { type: String, default: null },
    storageArchiveUsageBytes: { type: Number, default: null },
    storageArchiveStartedAt: { type: Date, default: null },
    storageArchiveFinishedAt: { type: Date, default: null },
    storageArchiveFailure: { type: String, default: null },
    // 本次销毁显式跳过归档（与 cloud-controller 同步演进；只读镜像）。
    storageArchiveSkipped: { type: Boolean, default: null },
    // 必须工作负载失败标记（cloud-controller 写方既有字段；对账终态映射只读证据）。
    mustFailure: { type: Boolean, default: false },
  },
  { collection: 'cloudcontainers', strict: false },
);

export const CloudContainer = mongoose.model('CloudContainer', cloudContainerSchema);
