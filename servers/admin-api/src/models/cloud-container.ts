import mongoose from 'mongoose';

/**
 * 本次启动最终执行计划子文档（提案 §4.1）：`workloadId`/`params`/`implicit`/`required`。
 * 与 cloud-controller 的 `cloudcontainers.workloadPlan` 严格对齐（只读模型）。
 */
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
 * 降级只读模型（裁决 12）：集合名与 cloud-controller 的 `cloudcontainers` 严格对齐。
 * admin-api 单一事实源在 cloud-controller——本模型**仅用于 find**（控制面不可达时列表降级），
 * 不创建、不更新、不删除，避免双写不一致。
 *
 * 只读镜像纪律（提案 §4.1）：显式 `autoIndex: false`、不声明任何索引/唯一约束、
 * `timestamps: true` 与写入方时间字段对齐、`strict: false` 容忍未来追加字段。
 */
const cloudContainerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    namespace: { type: String },
    status: {
      type: String,
      enum: ['creating', 'connecting', 'initializing', 'online', 'destroying', 'exited', 'failed'],
      default: 'creating',
    },
    purpose: {
      type: String,
      enum: ['idle', 'harness', 'admin-task', 'workflow', 'session'],
    },
    refId: { type: String },
    // 云容器关联字段（规格计费出账 refId 解析用；与 cloud-controller schema 对齐）
    hostId: { type: String, default: null },
    hostName: { type: String, default: null },
    // 与 cloud-controller schema 对齐（userId / tenantId / workspaceId 为 String，避免同一集合 schema 漂移）
    userId: { type: String },
    tenantId: { type: String, default: null },
    workspaceId: { type: String, default: null },
    harnessTypes: { type: [String], default: [] },
    controllerKeyId: { type: String, default: null },
    containerApiKeyId: { type: String, default: null },
    agentGearMinVersion: { type: String, default: null },
    agentGearVersion: { type: String, default: null },
    expiresAt: { type: Date, default: null },
    image: { type: String },
    connectedAt: { type: Date },
    exitedAt: { type: Date },
    exitReason: { type: String },
    // 启动时挂载的工作负载，按选择顺序保存；与 cloud-controller schema 对齐
    workloadIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    // 本次启动最终执行计划，顺序即执行顺序；与 cloud-controller schema 对齐
    workloadPlan: { type: [workloadPlanItemSchema], default: [] },
    // 初始化中当前正在执行的工作负载脚本名称；非初始化中为 null
    currentWorkloadName: { type: String, default: null },
    // 必须工作负载失败标记（工作负载三期；只读证据）
    mustFailure: { type: Boolean, default: false },
    // 当前初始化批次来源与收口时间（只读镜像）
    initTrigger: { type: String, enum: ['start', 'runtime', null], default: null },
    initCompletedAt: { type: Date, default: null },
    // 计费归属（费用中心）：与 cloud-controller schema 对齐（只读模型）
    billingAccountId: { type: String, default: null },
    billingStartedAt: { type: Date, default: null },
    // 容器规格快照（与 cloud-controller schema 对齐；只读）
    specId: { type: String, default: null },
    specName: { type: String, default: null },
    specCpu: { type: Number, default: null },
    specMemoryGi: { type: Number, default: null },
    specEphemeralStorageGi: { type: Number, default: null },
    // 云存储挂载快照（写方 cloud-controller；历史行 null 容忍）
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
    storageArchiveSkipped: { type: Boolean, default: null },
    // 容器内已安装工作负载（只增不删；只读模型）
    installedWorkloads: { type: [mongoose.Schema.Types.Mixed], default: [] },
  },
  { collection: 'cloudcontainers', timestamps: true, autoIndex: false, strict: false },
);

export const CloudContainer = mongoose.model('CloudContainer', cloudContainerSchema);

/**
 * 读取落库的容器文档（只读降级路径）。
 * 返回原始 lean 文档，由调用方经 `mapCloudContainer` 归一为契约形态，避免此处重复映射逻辑。
 */
export async function findStoredCloudContainers(): Promise<Array<Record<string, unknown>>> {
  const docs = await CloudContainer.find().sort({ createdAt: -1 }).lean();
  return docs as unknown as Array<Record<string, unknown>>;
}
