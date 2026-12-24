import mongoose from 'mongoose';

/** 本次启动最终执行计划条目（与 cloud-controller 写方严格对齐；只读镜像）。 */
const workloadPlanItemSchema = new mongoose.Schema(
  {
    workloadId: { type: mongoose.Schema.Types.ObjectId, required: true },
    params: { type: mongoose.Schema.Types.Mixed, default: {} },
    implicit: { type: Boolean, default: false },
    required: { type: Boolean, default: false },
  },
  { _id: false },
);

/**
 * `cloudcontainers` 只读模型（写方为 cloud-controller）。
 * agent-api 仅用于按 hostId 查询容器状态/关联 ID，不写。
 *
 * 只读镜像纪律（提案 §4.1）：显式 `autoIndex: false`、不声明任何索引/唯一约束、
 * `timestamps: true` 与写入方时间字段对齐、`strict: false` 容忍未来追加字段。
 */
const cloudContainerSchema = new mongoose.Schema(
  {
    name: { type: String, default: null },
    namespace: { type: String, default: null },
    refId: { type: String, default: null },
    image: { type: String, default: null },
    hostId: { type: String, default: null },
    controllerKeyId: { type: String, default: null },
    containerApiKeyId: { type: String, default: null },
    userId: { type: String, default: null },
    // 与 cloud-controller 写方同步演进（多租户一期）：tenantId 与 userId 同值。
    tenantId: { type: String, default: null },
    // 与 cloud-controller 写方同步演进（多租户二期）：租户工作区 id（String 口径，startHarness 下发）
    workspaceId: { type: String, default: null },
    purpose: {
      type: String,
      enum: ['idle', 'harness', 'admin-task', 'workflow', 'session'],
      default: 'idle',
    },
    status: {
      type: String,
      enum: ['creating', 'connecting', 'initializing', 'online', 'destroying', 'exited', 'failed'],
      default: 'creating',
    },
    harnessTypes: { type: [String], default: [] },
    // 云容器最低 agent-gear 版本（写方 cloud-controller；历史行 null 容忍）
    agentGearMinVersion: { type: String, default: null },
    // 与 cloud-controller 写方同步演进（#551）：worker register 上报的 agent-gear 版本（只读镜像）
    agentGearVersion: { type: String, default: null },
    expiresAt: { type: Date, default: null },
    hostName: { type: String, default: null },
    exitReason: { type: String, default: null },
    connectedAt: { type: Date, default: null },
    exitedAt: { type: Date, default: null },
    // 必须工作负载失败标记（cloud-controller 写方既有字段；对账终态映射只读证据）。
    mustFailure: { type: Boolean, default: false },
    billingAccountId: { type: String, default: null },
    billingStartedAt: { type: Date, default: null },
    currentWorkloadName: { type: String, default: null },
    workloadIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    workloadPlan: { type: [workloadPlanItemSchema], default: [] },
    // 容器规格快照（与 cloud-controller 写方对齐；历史行 null 容忍）
    specId: { type: String, default: null },
    specName: { type: String, default: null },
    specCpu: { type: Number, default: null },
    specMemoryGi: { type: Number, default: null },
    specEphemeralStorageGi: { type: Number, default: null },
    // 当前初始化批次来源与起始初始化收口时间（只读镜像）
    initTrigger: { type: String, enum: ['start', 'runtime', null], default: null },
    initCompletedAt: { type: Date, default: null },
    installedWorkloads: { type: [mongoose.Schema.Types.Mixed], default: [] },
    // 云存储挂载（写方 cloud-controller；历史行 null 容忍）
    storageId: { type: String, default: null },
    storagePvcName: { type: String, default: null },
    storageSizeGi: { type: Number, default: null },
    storageWorkspaceId: { type: String, default: null },
    storageStorageClass: { type: String, default: null },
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
  },
  { collection: 'cloudcontainers', autoIndex: false, timestamps: true, strict: false },
);

export const CloudContainer = mongoose.model('CloudContainer', cloudContainerSchema);
