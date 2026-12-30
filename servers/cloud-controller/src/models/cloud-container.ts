import mongoose from 'mongoose';

export const CONTAINER_STATUSES = [
  'creating',
  'connecting',
  'initializing',
  'online',
  'exited',
  'destroying',
  'failed',
] as const;

export type CloudContainerStatus = (typeof CONTAINER_STATUSES)[number];

export const CONTAINER_PURPOSES = [
  'idle',
  'harness',
  'admin-task',
  'workflow',
  'session',
] as const;

/** 可被 `/internal/containers` 启动的用途白名单（契约 A.2.2）。 */
export const STARTABLE_PURPOSES = ['idle', 'harness'] as const;

/** 本期支持的 harness 类型白名单已下线（D13）；harnessTypes 语义改为 harnessKey 集合。 */

export type CloudContainerPurpose = (typeof CONTAINER_PURPOSES)[number];

/**
 * 终态集合：进入这些状态后一次性 token 作废（契约 §3.1）。
 */
export const TERMINAL_STATUSES: readonly CloudContainerStatus[] = [
  'exited',
  'destroying',
  'failed',
];

export function isTerminalStatus(status: CloudContainerStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

/**
 * 本次启动最终执行计划的一条：数组顺序即执行顺序（契约 A.2.2 / 提案 §4.1）。
 * `params` 为已归一（含默认值）的参数快照，`implicit` 标识该条是否为隐式依赖。
 */
export interface WorkloadPlanEntry {
  workloadId: string;
  params: Record<string, unknown>;
  implicit: boolean;
  /** 本次启动该条是否为「必须」；缺省 false（历史记录/旧调用）。 */
  required: boolean;
}

const workloadPlanEntrySchema = new mongoose.Schema(
  {
    workloadId: { type: mongoose.Schema.Types.ObjectId, required: true },
    params: { type: mongoose.Schema.Types.Mixed, default: {} },
    implicit: { type: Boolean, default: false },
    required: { type: Boolean, default: false },
  },
  { _id: false },
);

/** 容器内已安装工作负载（只增不删，按 workloadId 去重并保留首次记录）。 */
export interface InstalledWorkloadEntry {
  workloadId: string;
  name: string;
  installedAt: Date;
  source: 'start' | 'user' | 'mcp';
}

const installedWorkloadSchema = new mongoose.Schema(
  {
    workloadId: { type: mongoose.Schema.Types.ObjectId, required: true },
    name: { type: String, required: true },
    installedAt: { type: Date, required: true },
    source: { type: String, enum: ['start', 'user', 'mcp'], required: true },
  },
  { _id: false },
);


const cloudContainerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true },
    namespace: { type: String, required: true },
    status: {
      type: String,
      enum: CONTAINER_STATUSES,
      default: 'creating',
      index: true,
    },
    purpose: { type: String, enum: CONTAINER_PURPOSES, required: true },
    refId: { type: String, default: null },
    userId: { type: String, default: null },
    // 租户归属（多租户一期）：复制新增字段，personal 期恒等于 userId（迁移 001 回填存量行）；
    // default null 兼容历史行与未携带归属的 idle 容器（仅 harness 写入）。
    tenantId: { type: String, default: null, index: true },
    // 租户工作区归属（多租户二期）：复制新增字段，String 口径（= workspaces._id.toString()，F8）。
    // 写入口径与 tenantId 并列（仅 harness 写入）：请求显式下发优先，缺失时按 tenantId 解析
    // 同库 workspaces{type:'global'} 回退，解析不到置 null（迁移 002 回填存量行）。
    workspaceId: { type: String, default: null, index: true },
    // 云容器（purpose=harness）关联字段；历史记录缺失时读取层容忍为 null/[]
    hostId: { type: String, default: null, index: true },
    hostName: { type: String, default: null },
    harnessTypes: { type: [String], default: [] },
    controllerKeyId: { type: String, default: null },
    containerApiKeyId: { type: String, default: null },
    /** 云容器最低 agent-gear 版本（max(服务端常量, 请求值)）；普通容器为 null。 */
    agentGearMinVersion: { type: String, default: null },
    /**
     * worker `register` 上报的 agent-gear 版本（每次成功注册在门禁通过后刷新；未注册过为 null）。
     * 复制新增字段：零迁移、不建索引、历史行 null 容忍（契约 A.3 / 提案 §4.1）。
     */
    agentGearVersion: { type: String, default: null },
    /** 容器 TTL 到期时间（仅落库留存，供计费凭证到期等业务使用；不再映射 Job 硬截止）；历史记录为 null。 */
    expiresAt: { type: Date, default: null },
    tokenHash: { type: String, default: null },
    image: { type: String, required: true },
    containerKey: { type: String, default: null },
    connectedAt: { type: Date, default: null },
    exitedAt: { type: Date, default: null },
    exitReason: { type: String, default: null },
    workloadIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    workloadPlan: { type: [workloadPlanEntrySchema], default: [] },
    // 必须工作负载失败标记（工作负载三期）：置位后容器不得被收口为 online/connecting，
    // 且在注销未完成（forceDestroy 失败/在途）时由看门狗重试强制注销。
    mustFailure: { type: Boolean, default: false },
    // 计费归属（费用中心）：为空表示不计费（存量/未接入计费调用方）
    billingAccountId: { type: String, default: null },
    // 就绪计费起点：首次 markOnline 写入；重复 markOnline 不重置
    billingStartedAt: { type: Date, default: null },
    // 初始化中当前正在执行的工作负载脚本名称；非初始化中为 null
    currentWorkloadName: { type: String, default: null },
    // 容器内已安装工作负载（runtime 安装/起始 init 成功回填）；历史容器为空
    installedWorkloads: { type: [installedWorkloadSchema], default: [] },
    // 云容器规格快照（零迁移、可缺省）：仅在 harness 请求携带 spec 时写入；
    // 历史容器/旧链路全 null = 现状资源口径。
    specId: { type: String, default: null },
    specName: { type: String, default: null },
    specCpu: { type: Number, default: null },
    specMemoryGi: { type: Number, default: null },
    specEphemeralStorageGi: { type: Number, default: null },
    // 当前初始化批次来源：start（创建启动）/ runtime（在线安装）；用于收口判定与重连防重放
    initTrigger: { type: String, enum: ['start', 'runtime', null], default: null },
    // 起始初始化已收口（首次 online）时间：非空后断线重连不得再次执行 init 批次（工作流只初始化一次）
    initCompletedAt: { type: Date, default: null },
    // ---- 云存储（云容器挂载；历史行 null 容忍，契约 A.3 / 提案 §4.2） ----
    /** 挂载的云存储 ID。 */
    storageId: { type: String, default: null, index: true },
    /** 源 PVC 名称（`zag-storage-<storageId>`）。 */
    storagePvcName: { type: String, default: null },
    /** 存储容量（Gi）。 */
    storageSizeGi: { type: Number, default: null },
    /** 存储归属工作区（归档卷按工作区复用）。 */
    storageWorkspaceId: { type: String, default: null },
    /** 创建时 StorageClass 快照（已归档重建时沿用，裁决 4）。 */
    storageStorageClass: { type: String, default: null },
    /** 本次启动恢复的归档路径；全新挂载为 null。 */
    storageRestorePath: { type: String, default: null },
    /** 归档状态：pending/running/succeeded/failed；null = 未触发。 */
    storageArchiveStatus: {
      type: String,
      enum: ['pending', 'running', 'succeeded', 'failed', null],
      default: null,
    },
    /** 最近一次归档 ID。 */
    storageArchiveId: { type: String, default: null },
    /** 最近一次归档文件名（ASCII 安全化）。 */
    storageArchiveFileName: { type: String, default: null },
    /** 归档时采集的实际占用（字节）。 */
    storageArchiveUsageBytes: { type: Number, default: null },
    /** 归档开始/结束时间。 */
    storageArchiveStartedAt: { type: Date, default: null },
    storageArchiveFinishedAt: { type: Date, default: null },
    /** 归档失败原因。 */
    storageArchiveFailure: { type: String, default: null },
    /**
     * 本次销毁显式跳过归档（destroy body `storageArchive:false`）：
     * 在 `destroying` CAS 的同一次写入落库；`maybeStartArchive` / 巡检收口尊重该标记。
     * 历史行 null 容忍；显式 `startArchive`（手动重试）不受其限制。
     */
    storageArchiveSkipped: { type: Boolean, default: null },
    /** 容器级归档终态回调成功送达时间；null = 尚未送达（新归档尝试进入 pending 时重置）。 */
    storageArchiveCallbackDeliveredAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'cloudcontainers' },
);

cloudContainerSchema.index(
  { hostId: 1, createdAt: -1 },
  { name: 'cloud_container_host_created' },
);
cloudContainerSchema.index(
  { status: 1, updatedAt: 1 },
  { name: 'cloud_container_status_updated' },
);
cloudContainerSchema.index(
  { storageArchiveStatus: 1, updatedAt: 1 },
  {
    name: 'cloud_container_archive_inflight',
    partialFilterExpression: {
      storageId: { $type: 'string' },
      storageArchiveStatus: { $in: ['pending', 'running'] },
    },
  },
);
cloudContainerSchema.index(
  { status: 1, storageArchiveStatus: 1, connectedAt: 1 },
  {
    name: 'cloud_container_archive_start',
    partialFilterExpression: {
      storageId: { $type: 'string' },
      connectedAt: { $type: 'date' },
      storagePvcName: { $type: 'string' },
    },
  },
);
cloudContainerSchema.index(
  { status: 1, storageArchiveStatus: 1, storageArchiveCallbackDeliveredAt: 1 },
  {
    name: 'cloud_container_archive_callback',
    partialFilterExpression: {
      storageId: { $type: 'string' },
      storageArchiveStatus: { $in: ['succeeded', 'failed'] },
    },
  },
);

export const CloudContainer = mongoose.model('CloudContainer', cloudContainerSchema);

export type ICloudContainer = mongoose.InferSchemaType<typeof cloudContainerSchema>;
