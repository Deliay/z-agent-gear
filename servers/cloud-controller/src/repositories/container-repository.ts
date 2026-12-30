import crypto from 'node:crypto';
import mongoose from 'mongoose';
import {
  CloudContainer,
  type CloudContainerPurpose,
  type CloudContainerStatus,
  type InstalledWorkloadEntry,
  type WorkloadPlanEntry,
} from '../models/cloud-container.js';

/**
 * 与持久化解耦的领域实体，供 token 校验/状态机/HTTP 序列化使用。
 */
export interface CloudContainerEntity {
  id: string;
  name: string;
  namespace: string;
  status: CloudContainerStatus;
  purpose: CloudContainerPurpose;
  refId: string | null;
  userId: string | null;
  /** 租户归属（多租户一期）：personal 期恒等于 userId；历史行/未携带时为 null。 */
  tenantId: string | null;
  /** 租户工作区归属（多租户二期）：String 口径（= workspaces._id.toString()）；历史行/未携带时为 null。 */
  workspaceId: string | null;
  /** 云容器 ID（purpose=harness）；历史记录为 null。 */
  hostId: string | null;
  /** 云容器用户命名（purpose=harness）。 */
  hostName: string | null;
  /** harness 类型（purpose=harness，缺省 []）。 */
  harnessTypes: string[];
  /** 标准连接使用的 ControllerKey ID。 */
  controllerKeyId: string | null;
  /** 运行专用模型 Key ID。 */
  containerApiKeyId: string | null;
  /** 云容器最低 agent-gear 版本（已按 max(常量, 请求值) 收敛）；普通容器为 null。 */
  agentGearMinVersion: string | null;
  /** worker `register` 上报的 agent-gear 版本（门禁通过后刷新）；未注册过为 null。 */
  agentGearVersion: string | null;
  /** 容器 TTL 到期时间；历史记录为 null。 */
  expiresAt: Date | null;
  tokenHash: string | null;
  image: string;
  containerKey?: string | null;
  connectedAt: Date | null;
  exitedAt: Date | null;
  exitReason: string | null;
  /** 启动时挂载的工作负载 ID（按选择顺序，去重）。 */
  workloadIds: string[];
  /** 本次启动最终执行计划（顺序即执行顺序）；历史容器为 []。 */
  workloadPlan: WorkloadPlanEntry[];
  /**
   * 必须工作负载失败标记（工作负载三期）：置位后容器不得被收口为 online/connecting；
   * 注销未完成时由看门狗重试强制注销。
   */
  mustFailure: boolean;
  /** 初始化中当前正在执行的工作负载脚本名称；非初始化中为 null。 */
  currentWorkloadName: string | null;
  /** 容器内已安装工作负载（只增不删）；历史容器为 []。 */
  installedWorkloads: InstalledWorkloadEntry[];
  /** 当前初始化批次来源；非初始化中为 null。 */
  initTrigger: 'start' | 'runtime' | null;
  /** 起始初始化已收口（首次 online）时间；非空后断线重连不再执行 init 批次。 */
  initCompletedAt: Date | null;
  /** 计费账户 ID；null 表示不计费（费用中心）。 */
  billingAccountId: string | null;
  /** 就绪计费起点（首次进入 online）；null 表示未就绪/不计费。 */
  billingStartedAt: Date | null;
  // ---- 云容器规格快照（历史行 null 容忍） ----
  specId: string | null;
  specName: string | null;
  specCpu: number | null;
  specMemoryGi: number | null;
  specEphemeralStorageGi: number | null;
  // ---- 云存储（历史行 null 容忍） ----
  storageId: string | null;
  storagePvcName: string | null;
  storageSizeGi: number | null;
  storageWorkspaceId: string | null;
  storageStorageClass: string | null;
  storageRestorePath: string | null;
  storageArchiveStatus: 'pending' | 'running' | 'succeeded' | 'failed' | null;
  storageArchiveId: string | null;
  storageArchiveFileName: string | null;
  storageArchiveUsageBytes: number | null;
  storageArchiveStartedAt: Date | null;
  storageArchiveFinishedAt: Date | null;
  storageArchiveFailure: string | null;
  /** 本次销毁显式跳过归档（destroy `storageArchive:false`）；历史行 null。 */
  storageArchiveSkipped: boolean | null;
  /** 容器级归档终态回调送达时间；null = 尚未送达。 */
  storageArchiveCallbackDeliveredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateContainerInput {
  name: string;
  namespace: string;
  purpose: CloudContainerPurpose;
  image: string;
  containerKey?: string | null;
  refId?: string | null;
  userId?: string | null;
  tenantId?: string | null;
  workspaceId?: string | null;
  hostId?: string | null;
  hostName?: string | null;
  harnessTypes?: string[];
  controllerKeyId?: string | null;
  containerApiKeyId?: string | null;
  agentGearMinVersion?: string | null;
  agentGearVersion?: string | null;
  expiresAt?: Date | null;
  status?: CloudContainerStatus;
  tokenHash?: string | null;
  connectedAt?: Date | null;
  exitedAt?: Date | null;
  exitReason?: string | null;
  workloadIds?: string[];
  workloadPlan?: WorkloadPlanEntry[];
  mustFailure?: boolean;
  currentWorkloadName?: string | null;
  installedWorkloads?: InstalledWorkloadEntry[];
  initTrigger?: 'start' | 'runtime' | null;
  initCompletedAt?: Date | null;
  billingAccountId?: string | null;
  billingStartedAt?: Date | null;
  specId?: string | null;
  specName?: string | null;
  specCpu?: number | null;
  specMemoryGi?: number | null;
  specEphemeralStorageGi?: number | null;
  storageId?: string | null;
  storagePvcName?: string | null;
  storageSizeGi?: number | null;
  storageWorkspaceId?: string | null;
  storageStorageClass?: string | null;
  storageRestorePath?: string | null;
  storageArchiveStatus?: 'pending' | 'running' | 'succeeded' | 'failed' | null;
  storageArchiveId?: string | null;
  storageArchiveFileName?: string | null;
  storageArchiveUsageBytes?: number | null;
  storageArchiveStartedAt?: Date | null;
  storageArchiveFinishedAt?: Date | null;
  storageArchiveFailure?: string | null;
  storageArchiveSkipped?: boolean | null;
  storageArchiveCallbackDeliveredAt?: Date | null;
  /** 仅测试用途：显式指定时间戳，便于超时巡检确定性测试。 */
  createdAt?: Date;
  updatedAt?: Date;
}

export type UpdateContainerInput = Partial<
  Omit<CloudContainerEntity, 'id' | 'createdAt'>
>;

/**
 * 条件更新选项（乐观并发/CAS）：仅当当前状态落在 `fromStatuses` 内才执行写入，
 * 否则返回 `null`。调用方在失败时应重新读取记录，避免用陈旧状态覆写。
 */
export interface UpdateContainerOptions {
  fromStatuses?: CloudContainerStatus[];
  /** 仅当这些字段当前为 null/缺失时才更新（原子「首次写入」语义）。 */
  requireNullFields?: string[];
  /** 字段等值前置条件（原子 CAS，如 `storageArchiveStatus: 'failed'`）。 */
  matchFields?: Record<string, unknown>;
}

export interface ContainerRepository {
  create(input: CreateContainerInput): Promise<CloudContainerEntity>;
  findById(id: string): Promise<CloudContainerEntity | null>;
  findByName(name: string): Promise<CloudContainerEntity | null>;
  findAll(): Promise<CloudContainerEntity[]>;
  update(
    id: string,
    patch: UpdateContainerInput,
    options?: UpdateContainerOptions,
  ): Promise<CloudContainerEntity | null>;
  /**
   * 原子追加 harness 类型（`$addToSet`，去重）：运行期成功安装 harness 负载后由 dispatcher
   * 回填。写点在 cloud-controller（agent-api 的 cloudcontainers 为只读镜像）。
   */
  addHarnessType(id: string, harnessType: string): Promise<void>;
  /** 按状态集合查询（空集合短路）；按 `updatedAt:1,_id:1` 稳定排序。 */
  findByStatuses(statuses: CloudContainerStatus[]): Promise<CloudContainerEntity[]>;
  /**
   * 按本轮活跃 Job 的 `containerId` / `name` 引用定点查询已有记录。
   * 两侧有效集合均为空时短路返回 `[]`；仅一侧为空时只查该侧。
   */
  findExistingJobReferences(
    containerIds: string[],
    names: string[],
  ): Promise<CloudContainerEntity[]>;
  /** 指定存储上的活跃容器（排除 `exited` / `failed`）。 */
  findActiveByStorageId(storageId: string): Promise<CloudContainerEntity[]>;
  /** 指定存储上进行中的容器级归档（`pending` / `running`），取首条或 null。 */
  findInflightArchiveByStorageId(storageId: string): Promise<CloudContainerEntity | null>;
  /** 进行中的容器级归档（`storageId` 非空字符串且状态 `pending` / `running`）。 */
  findInflightArchives(limit: number): Promise<CloudContainerEntity[]>;
  /** 待启动归档候选（与 `maybeStartArchive` 入口条件对齐），`updatedAt` 升序取前 limit 条。 */
  findArchiveStartCandidates(limit: number): Promise<CloudContainerEntity[]>;
  /** 未送达的容器级归档终态回调记录，`updatedAt` 升序取前 limit 条。 */
  findUndeliveredArchiveCallbacks(limit: number): Promise<CloudContainerEntity[]>;
  /**
   * 归档回调送达 CAS：仅当容器终态、归档终态、未送达且 `storageArchiveId` 匹配时才写入
   * `storageArchiveCallbackDeliveredAt`。空/空白 `archiveId` 直接返回 false 且不查库。
   */
  markArchiveCallbackDelivered(
    containerId: string,
    archiveId: string | null | undefined,
    at: Date,
  ): Promise<boolean>;
}

interface RawDoc {
  _id: unknown;
  name: string;
  namespace: string;
  status: CloudContainerStatus;
  purpose: CloudContainerPurpose;
  refId?: string | null;
  userId?: string | null;
  tenantId?: string | null;
  workspaceId?: string | null;
  hostId?: string | null;
  hostName?: string | null;
  harnessTypes?: string[] | null;
  controllerKeyId?: string | null;
  containerApiKeyId?: string | null;
  agentGearMinVersion?: string | null;
  agentGearVersion?: string | null;
  expiresAt?: Date | null;
  tokenHash?: string | null;
  image: string;
  containerKey?: string | null;
  connectedAt?: Date | null;
  exitedAt?: Date | null;
  exitReason?: string | null;
  workloadIds?: unknown[] | null;
  workloadPlan?: Array<{ workloadId: unknown; params?: unknown; implicit?: unknown; required?: unknown }> | null;
  mustFailure?: boolean | null;
  currentWorkloadName?: string | null;
  installedWorkloads?: Array<{
    workloadId: unknown;
    name?: unknown;
    installedAt?: unknown;
    source?: unknown;
  }> | null;
  initTrigger?: string | null;
  initCompletedAt?: Date | null;
  billingAccountId?: string | null;
  billingStartedAt?: Date | null;
  specId?: string | null;
  specName?: string | null;
  specCpu?: number | null;
  specMemoryGi?: number | null;
  specEphemeralStorageGi?: number | null;
  storageId?: string | null;
  storagePvcName?: string | null;
  storageSizeGi?: number | null;
  storageWorkspaceId?: string | null;
  storageStorageClass?: string | null;
  storageRestorePath?: string | null;
  storageArchiveStatus?: string | null;
  storageArchiveId?: string | null;
  storageArchiveFileName?: string | null;
  storageArchiveUsageBytes?: number | null;
  storageArchiveStartedAt?: Date | null;
  storageArchiveFinishedAt?: Date | null;
  storageArchiveFailure?: string | null;
  storageArchiveSkipped?: boolean | null;
  storageArchiveCallbackDeliveredAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** 归一化计划条目：`workloadId` 转字符串、`params` 缺省 `{}`、`implicit`/`required` 缺省 false。 */
function normalizePlanEntry(entry: {
  workloadId: unknown;
  params?: unknown;
  implicit?: unknown;
  required?: unknown;
}): WorkloadPlanEntry {
  return {
    workloadId: String(entry.workloadId),
    params:
      entry.params && typeof entry.params === 'object' && !Array.isArray(entry.params)
        ? ({ ...(entry.params as Record<string, unknown>) })
        : {},
    implicit: entry.implicit === true,
    required: entry.required === true,
  };
}

/** 深拷贝计划，避免内存仓储的调用方共享同一数组/对象引用。 */
function clonePlan(
  plan:
    | readonly { workloadId: unknown; params?: unknown; implicit?: unknown; required?: unknown }[]
    | undefined,
): WorkloadPlanEntry[] {
  return (plan ?? []).map((entry) => normalizePlanEntry(entry));
}

function cloneInstalledWorkloads(
  entries:
    | readonly {
        workloadId: unknown;
        name?: unknown;
        installedAt?: unknown;
        source?: unknown;
      }[]
    | null
    | undefined,
): InstalledWorkloadEntry[] {
  return (entries ?? []).map((entry) => ({
    workloadId: String(entry.workloadId),
    name: String(entry.name ?? ''),
    installedAt:
      entry.installedAt instanceof Date ? new Date(entry.installedAt) : new Date(0),
    source:
      entry.source === 'start' || entry.source === 'user' || entry.source === 'mcp'
        ? entry.source
        : 'start',
  }));
}

function toEntity(doc: RawDoc): CloudContainerEntity {
  return {
    id: String(doc._id),
    name: doc.name,
    namespace: doc.namespace,
    status: doc.status,
    purpose: doc.purpose,
    refId: doc.refId ?? null,
    userId: doc.userId ?? null,
    tenantId: doc.tenantId ?? null,
    workspaceId: doc.workspaceId ?? null,
    hostId: doc.hostId ?? null,
    hostName: doc.hostName ?? null,
    harnessTypes: (doc.harnessTypes ?? []).map((value) => String(value)),
    controllerKeyId: doc.controllerKeyId ?? null,
    containerApiKeyId: doc.containerApiKeyId ?? null,
    agentGearMinVersion: doc.agentGearMinVersion ?? null,
    agentGearVersion: doc.agentGearVersion ?? null,
    expiresAt: doc.expiresAt ?? null,
    tokenHash: doc.tokenHash ?? null,
    image: doc.image,
    containerKey: doc.containerKey ?? null,
    connectedAt: doc.connectedAt ?? null,
    exitedAt: doc.exitedAt ?? null,
    exitReason: doc.exitReason ?? null,
    workloadIds: (doc.workloadIds ?? []).map((value) => String(value)),
    workloadPlan: clonePlan(doc.workloadPlan ?? []),
    mustFailure: doc.mustFailure === true,
    currentWorkloadName: doc.currentWorkloadName ?? null,
    installedWorkloads: cloneInstalledWorkloads(doc.installedWorkloads),
    initTrigger:
      doc.initTrigger === 'start' || doc.initTrigger === 'runtime' ? doc.initTrigger : null,
    initCompletedAt: doc.initCompletedAt ?? null,
    billingAccountId: doc.billingAccountId ?? null,
    billingStartedAt: doc.billingStartedAt ?? null,
    specId: doc.specId ?? null,
    specName: doc.specName ?? null,
    specCpu: doc.specCpu ?? null,
    specMemoryGi: doc.specMemoryGi ?? null,
    specEphemeralStorageGi: doc.specEphemeralStorageGi ?? null,
    storageId: doc.storageId ?? null,
    storagePvcName: doc.storagePvcName ?? null,
    storageSizeGi: doc.storageSizeGi ?? null,
    storageWorkspaceId: doc.storageWorkspaceId ?? null,
    storageStorageClass: doc.storageStorageClass ?? null,
    storageRestorePath: doc.storageRestorePath ?? null,
    storageArchiveStatus: normalizeArchiveStatus(doc.storageArchiveStatus),
    storageArchiveId: doc.storageArchiveId ?? null,
    storageArchiveFileName: doc.storageArchiveFileName ?? null,
    storageArchiveUsageBytes: doc.storageArchiveUsageBytes ?? null,
    storageArchiveStartedAt: doc.storageArchiveStartedAt ?? null,
    storageArchiveFinishedAt: doc.storageArchiveFinishedAt ?? null,
    storageArchiveFailure: doc.storageArchiveFailure ?? null,
    storageArchiveSkipped:
      doc.storageArchiveSkipped === true
        ? true
        : doc.storageArchiveSkipped === false
          ? false
          : null,
    storageArchiveCallbackDeliveredAt: doc.storageArchiveCallbackDeliveredAt ?? null,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

function normalizeArchiveStatus(
  value: string | null | undefined,
): 'pending' | 'running' | 'succeeded' | 'failed' | null {
  return value === 'pending' ||
    value === 'running' ||
    value === 'succeeded' ||
    value === 'failed'
    ? value
    : null;
}

export class MongoContainerRepository implements ContainerRepository {
  async create(input: CreateContainerInput): Promise<CloudContainerEntity> {
    const doc = await CloudContainer.create({
      name: input.name,
      namespace: input.namespace,
      purpose: input.purpose,
      image: input.image,
      containerKey: input.containerKey ?? null,
      status: input.status ?? 'creating',
      refId: input.refId ?? null,
      userId: input.userId ?? null,
      tenantId: input.tenantId ?? null,
      workspaceId: input.workspaceId ?? null,
      hostId: input.hostId ?? null,
      hostName: input.hostName ?? null,
      harnessTypes: input.harnessTypes ?? [],
      controllerKeyId: input.controllerKeyId ?? null,
      containerApiKeyId: input.containerApiKeyId ?? null,
      agentGearMinVersion: input.agentGearMinVersion ?? null,
      agentGearVersion: input.agentGearVersion ?? null,
      expiresAt: input.expiresAt ?? null,
      tokenHash: input.tokenHash ?? null,
      connectedAt: input.connectedAt ?? null,
      exitedAt: input.exitedAt ?? null,
      exitReason: input.exitReason ?? null,
      workloadIds: input.workloadIds ?? [],
      workloadPlan: clonePlan(input.workloadPlan),
      mustFailure: input.mustFailure ?? false,
      currentWorkloadName: input.currentWorkloadName ?? null,
      installedWorkloads: cloneInstalledWorkloads(input.installedWorkloads),
      initTrigger: input.initTrigger ?? null,
      initCompletedAt: input.initCompletedAt ?? null,
      billingAccountId: input.billingAccountId ?? null,
      billingStartedAt: input.billingStartedAt ?? null,
      specId: input.specId ?? null,
      specName: input.specName ?? null,
      specCpu: input.specCpu ?? null,
      specMemoryGi: input.specMemoryGi ?? null,
      specEphemeralStorageGi: input.specEphemeralStorageGi ?? null,
      storageId: input.storageId ?? null,
      storagePvcName: input.storagePvcName ?? null,
      storageSizeGi: input.storageSizeGi ?? null,
      storageWorkspaceId: input.storageWorkspaceId ?? null,
      storageStorageClass: input.storageStorageClass ?? null,
      storageRestorePath: input.storageRestorePath ?? null,
      storageArchiveStatus: input.storageArchiveStatus ?? null,
      storageArchiveId: input.storageArchiveId ?? null,
      storageArchiveFileName: input.storageArchiveFileName ?? null,
      storageArchiveUsageBytes: input.storageArchiveUsageBytes ?? null,
      storageArchiveStartedAt: input.storageArchiveStartedAt ?? null,
      storageArchiveFinishedAt: input.storageArchiveFinishedAt ?? null,
      storageArchiveFailure: input.storageArchiveFailure ?? null,
      storageArchiveSkipped: input.storageArchiveSkipped ?? null,
      storageArchiveCallbackDeliveredAt: input.storageArchiveCallbackDeliveredAt ?? null,
    });
    return toEntity(doc.toObject() as unknown as RawDoc);
  }

  async findById(id: string): Promise<CloudContainerEntity | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    const doc = await CloudContainer.findById(id).lean<RawDoc | null>();
    return doc ? toEntity(doc) : null;
  }

  async findByName(name: string): Promise<CloudContainerEntity | null> {
    const doc = await CloudContainer.findOne({ name }).lean<RawDoc | null>();
    return doc ? toEntity(doc) : null;
  }

  async findAll(): Promise<CloudContainerEntity[]> {
    const docs = await CloudContainer.find().sort({ createdAt: -1 }).lean<RawDoc[]>();
    return docs.map(toEntity);
  }

  async update(
    id: string,
    patch: UpdateContainerInput,
    options?: UpdateContainerOptions,
  ): Promise<CloudContainerEntity | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    const filter: Record<string, unknown> = { _id: id };
    if (options?.fromStatuses && options.fromStatuses.length > 0) {
      filter.status = { $in: options.fromStatuses };
    }
    for (const field of options?.requireNullFields ?? []) {
      filter[field] = null;
    }
    for (const [field, value] of Object.entries(options?.matchFields ?? {})) {
      filter[field] = value;
    }
    const doc = await CloudContainer.findOneAndUpdate(
      filter,
      { $set: patch },
      { returnDocument: 'after' },
    ).lean<RawDoc | null>();
    return doc ? toEntity(doc) : null;
  }

  async addHarnessType(id: string, harnessType: string): Promise<void> {
    if (!mongoose.isValidObjectId(id)) return;
    await CloudContainer.updateOne({ _id: id }, { $addToSet: { harnessTypes: harnessType } });
  }

  async findByStatuses(statuses: CloudContainerStatus[]): Promise<CloudContainerEntity[]> {
    if (statuses.length === 0) return [];
    const docs = await CloudContainer.find({ status: { $in: statuses } })
      .sort({ updatedAt: 1, _id: 1 })
      .lean<RawDoc[]>();
    return docs.map(toEntity);
  }

  async findExistingJobReferences(
    containerIds: string[],
    names: string[],
  ): Promise<CloudContainerEntity[]> {
    const validIds = [...new Set(containerIds.filter((id) => mongoose.isValidObjectId(id)))];
    const uniqueNames = [
      ...new Set(names.filter((name) => typeof name === 'string' && name.length > 0)),
    ];
    if (validIds.length === 0 && uniqueNames.length === 0) return [];

    let filter: Record<string, unknown>;
    if (validIds.length > 0 && uniqueNames.length > 0) {
      filter = { $or: [{ _id: { $in: validIds } }, { name: { $in: uniqueNames } }] };
    } else if (validIds.length > 0) {
      filter = { _id: { $in: validIds } };
    } else {
      filter = { name: { $in: uniqueNames } };
    }

    const docs = await CloudContainer.find(filter)
      .sort({ updatedAt: 1, _id: 1 })
      .lean<RawDoc[]>();
    return docs.map(toEntity);
  }

  async findActiveByStorageId(storageId: string): Promise<CloudContainerEntity[]> {
    const docs = await CloudContainer.find({
      storageId,
      status: { $nin: ['exited', 'failed'] },
    })
      .sort({ updatedAt: 1, _id: 1 })
      .lean<RawDoc[]>();
    return docs.map(toEntity);
  }

  async findInflightArchiveByStorageId(
    storageId: string,
  ): Promise<CloudContainerEntity | null> {
    const doc = await CloudContainer.findOne({
      storageId,
      storageArchiveStatus: { $in: ['pending', 'running'] },
    })
      .sort({ updatedAt: 1, _id: 1 })
      .lean<RawDoc | null>();
    return doc ? toEntity(doc) : null;
  }

  async findInflightArchives(limit: number): Promise<CloudContainerEntity[]> {
    const docs = await CloudContainer.find({
      storageId: { $type: 'string', $ne: '' },
      storageArchiveStatus: { $in: ['pending', 'running'] },
    })
      .sort({ updatedAt: 1, _id: 1 })
      .limit(limit)
      .lean<RawDoc[]>();
    return docs.map(toEntity);
  }

  async findArchiveStartCandidates(limit: number): Promise<CloudContainerEntity[]> {
    const docs = await CloudContainer.find({
      status: { $in: ['exited', 'failed'] },
      storageId: { $type: 'string', $ne: '' },
      storageArchiveStatus: null,
      storagePvcName: { $type: 'string', $ne: '' },
      connectedAt: { $type: 'date' },
      storageArchiveSkipped: { $ne: true },
    })
      .sort({ updatedAt: 1, _id: 1 })
      .limit(limit)
      .lean<RawDoc[]>();
    return docs.map(toEntity);
  }

  async findUndeliveredArchiveCallbacks(limit: number): Promise<CloudContainerEntity[]> {
    const docs = await CloudContainer.find({
      storageId: { $type: 'string', $ne: '' },
      storageArchiveStatus: { $in: ['succeeded', 'failed'] },
      storageArchiveId: { $type: 'string', $ne: '' },
      status: { $in: ['exited', 'failed'] },
      storageArchiveCallbackDeliveredAt: null,
    })
      .sort({ updatedAt: 1, _id: 1 })
      .limit(limit)
      .lean<RawDoc[]>();
    return docs.map(toEntity);
  }

  async markArchiveCallbackDelivered(
    containerId: string,
    archiveId: string | null | undefined,
    at: Date,
  ): Promise<boolean> {
    if (typeof archiveId !== 'string' || archiveId.trim().length === 0) return false;
    if (!mongoose.isValidObjectId(containerId)) return false;
    const result = await CloudContainer.updateOne(
      {
        _id: containerId,
        status: { $in: ['exited', 'failed'] },
        storageArchiveStatus: { $in: ['succeeded', 'failed'] },
        storageArchiveCallbackDeliveredAt: null,
        storageArchiveId: archiveId,
      },
      { $set: { storageArchiveCallbackDeliveredAt: at } },
    );
    return result.modifiedCount > 0;
  }
}

/**
 * 本地/测试用内存仓储：不依赖 Mongo，便于单测与 mock 链路。
 */
export class InMemoryContainerRepository implements ContainerRepository {
  private readonly store = new Map<string, CloudContainerEntity>();

  /** 记录操作序列（测试用于断言落库顺序）。 */
  readonly operations: string[] = [];

  async create(input: CreateContainerInput): Promise<CloudContainerEntity> {
    const now = new Date();
    const entity: CloudContainerEntity = {
      id: crypto.randomUUID(),
      name: input.name,
      namespace: input.namespace,
      status: input.status ?? 'creating',
      purpose: input.purpose,
      refId: input.refId ?? null,
      userId: input.userId ?? null,
      tenantId: input.tenantId ?? null,
      workspaceId: input.workspaceId ?? null,
      hostId: input.hostId ?? null,
      hostName: input.hostName ?? null,
      harnessTypes: [...(input.harnessTypes ?? [])],
      controllerKeyId: input.controllerKeyId ?? null,
      containerApiKeyId: input.containerApiKeyId ?? null,
      agentGearMinVersion: input.agentGearMinVersion ?? null,
      agentGearVersion: input.agentGearVersion ?? null,
      expiresAt: input.expiresAt ?? null,
      tokenHash: input.tokenHash ?? null,
      image: input.image,
      containerKey: input.containerKey ?? null,
      connectedAt: input.connectedAt ?? null,
      exitedAt: input.exitedAt ?? null,
      exitReason: input.exitReason ?? null,
      workloadIds: [...(input.workloadIds ?? [])],
      workloadPlan: clonePlan(input.workloadPlan),
      mustFailure: input.mustFailure ?? false,
      currentWorkloadName: input.currentWorkloadName ?? null,
      installedWorkloads: cloneInstalledWorkloads(input.installedWorkloads),
      initTrigger: input.initTrigger ?? null,
      initCompletedAt: input.initCompletedAt ?? null,
      billingAccountId: input.billingAccountId ?? null,
      billingStartedAt: input.billingStartedAt ?? null,
      specId: input.specId ?? null,
      specName: input.specName ?? null,
      specCpu: input.specCpu ?? null,
      specMemoryGi: input.specMemoryGi ?? null,
      specEphemeralStorageGi: input.specEphemeralStorageGi ?? null,
      storageId: input.storageId ?? null,
      storagePvcName: input.storagePvcName ?? null,
      storageSizeGi: input.storageSizeGi ?? null,
      storageWorkspaceId: input.storageWorkspaceId ?? null,
      storageStorageClass: input.storageStorageClass ?? null,
      storageRestorePath: input.storageRestorePath ?? null,
      storageArchiveStatus: input.storageArchiveStatus ?? null,
      storageArchiveId: input.storageArchiveId ?? null,
      storageArchiveFileName: input.storageArchiveFileName ?? null,
      storageArchiveUsageBytes: input.storageArchiveUsageBytes ?? null,
      storageArchiveStartedAt: input.storageArchiveStartedAt ?? null,
      storageArchiveFinishedAt: input.storageArchiveFinishedAt ?? null,
      storageArchiveFailure: input.storageArchiveFailure ?? null,
      storageArchiveSkipped: input.storageArchiveSkipped ?? null,
      storageArchiveCallbackDeliveredAt: input.storageArchiveCallbackDeliveredAt ?? null,
      createdAt: input.createdAt ?? now,
      updatedAt: input.updatedAt ?? input.createdAt ?? now,
    };
    this.store.set(entity.id, entity);
    this.operations.push(`create:${entity.status}`);
    return { ...entity, workloadPlan: clonePlan(entity.workloadPlan) };
  }

  async findById(id: string): Promise<CloudContainerEntity | null> {
    const found = this.store.get(id);
    return found
      ? { ...found, harnessTypes: [...found.harnessTypes], workloadPlan: clonePlan(found.workloadPlan) }
      : null;
  }

  async findByName(name: string): Promise<CloudContainerEntity | null> {
    for (const entity of this.store.values()) {
      if (entity.name === name) {
        return {
          ...entity,
          harnessTypes: [...entity.harnessTypes],
          workloadPlan: clonePlan(entity.workloadPlan),
        };
      }
    }
    return null;
  }

  async findAll(): Promise<CloudContainerEntity[]> {
    return [...this.store.values()]
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((e) => ({ ...e, harnessTypes: [...e.harnessTypes], workloadPlan: clonePlan(e.workloadPlan) }));
  }

  async update(
    id: string,
    patch: UpdateContainerInput,
    options?: UpdateContainerOptions,
  ): Promise<CloudContainerEntity | null> {
    const found = this.store.get(id);
    if (!found) return null;
    if (options?.fromStatuses && !options.fromStatuses.includes(found.status)) {
      return null;
    }
    for (const field of options?.requireNullFields ?? []) {
      const value = (found as unknown as Record<string, unknown>)[field];
      if (value !== null && value !== undefined) return null;
    }
    for (const [field, value] of Object.entries(options?.matchFields ?? {})) {
      const current = (found as unknown as Record<string, unknown>)[field];
      if (current !== value) return null;
    }
    const updated: CloudContainerEntity = {
      ...found,
      ...patch,
      id: found.id,
      workloadPlan: patch.workloadPlan ? clonePlan(patch.workloadPlan) : clonePlan(found.workloadPlan),
      updatedAt: patch.updatedAt ?? new Date(),
    };
    this.store.set(id, updated);
    this.operations.push(`update:${updated.status}`);
    return { ...updated, workloadPlan: clonePlan(updated.workloadPlan) };
  }

  async addHarnessType(id: string, harnessType: string): Promise<void> {
    const found = this.store.get(id);
    if (!found) return;
    if (found.harnessTypes.includes(harnessType)) return;
    this.store.set(id, { ...found, harnessTypes: [...found.harnessTypes, harnessType] });
    this.operations.push(`addHarnessType:${harnessType}`);
  }

  private static sortByUpdatedAt(
    a: CloudContainerEntity,
    b: CloudContainerEntity,
  ): number {
    const diff = a.updatedAt.getTime() - b.updatedAt.getTime();
    if (diff !== 0) return diff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  private clone(entity: CloudContainerEntity): CloudContainerEntity {
    return {
      ...entity,
      harnessTypes: [...entity.harnessTypes],
      workloadPlan: clonePlan(entity.workloadPlan),
    };
  }

  async findByStatuses(statuses: CloudContainerStatus[]): Promise<CloudContainerEntity[]> {
    if (statuses.length === 0) return [];
    const wanted = new Set(statuses);
    return [...this.store.values()]
      .filter((entity) => wanted.has(entity.status))
      .sort(InMemoryContainerRepository.sortByUpdatedAt)
      .map((entity) => this.clone(entity));
  }

  async findExistingJobReferences(
    containerIds: string[],
    names: string[],
  ): Promise<CloudContainerEntity[]> {
    const idSet = new Set(
      containerIds.filter((id) => typeof id === 'string' && id.length > 0),
    );
    const nameSet = new Set(
      names.filter((name) => typeof name === 'string' && name.length > 0),
    );
    if (idSet.size === 0 && nameSet.size === 0) return [];
    return [...this.store.values()]
      .filter((entity) => idSet.has(entity.id) || nameSet.has(entity.name))
      .sort(InMemoryContainerRepository.sortByUpdatedAt)
      .map((entity) => this.clone(entity));
  }

  async findActiveByStorageId(storageId: string): Promise<CloudContainerEntity[]> {
    return [...this.store.values()]
      .filter(
        (entity) =>
          entity.storageId === storageId &&
          entity.status !== 'exited' &&
          entity.status !== 'failed',
      )
      .sort(InMemoryContainerRepository.sortByUpdatedAt)
      .map((entity) => this.clone(entity));
  }

  async findInflightArchiveByStorageId(
    storageId: string,
  ): Promise<CloudContainerEntity | null> {
    const found = [...this.store.values()]
      .filter(
        (entity) =>
          entity.storageId === storageId &&
          (entity.storageArchiveStatus === 'pending' ||
            entity.storageArchiveStatus === 'running'),
      )
      .sort(InMemoryContainerRepository.sortByUpdatedAt)[0];
    return found ? this.clone(found) : null;
  }

  async findInflightArchives(limit: number): Promise<CloudContainerEntity[]> {
    return [...this.store.values()]
      .filter(
        (entity) =>
          typeof entity.storageId === 'string' &&
          entity.storageId.length > 0 &&
          (entity.storageArchiveStatus === 'pending' ||
            entity.storageArchiveStatus === 'running'),
      )
      .sort(InMemoryContainerRepository.sortByUpdatedAt)
      .slice(0, limit)
      .map((entity) => this.clone(entity));
  }

  async findArchiveStartCandidates(limit: number): Promise<CloudContainerEntity[]> {
    return [...this.store.values()]
      .filter(
        (entity) =>
          (entity.status === 'exited' || entity.status === 'failed') &&
          typeof entity.storageId === 'string' &&
          entity.storageId.length > 0 &&
          entity.storageArchiveStatus === null &&
          typeof entity.storagePvcName === 'string' &&
          entity.storagePvcName.length > 0 &&
          entity.connectedAt instanceof Date &&
          entity.storageArchiveSkipped !== true,
      )
      .sort(InMemoryContainerRepository.sortByUpdatedAt)
      .slice(0, limit)
      .map((entity) => this.clone(entity));
  }

  async findUndeliveredArchiveCallbacks(limit: number): Promise<CloudContainerEntity[]> {
    return [...this.store.values()]
      .filter(
        (entity) =>
          typeof entity.storageId === 'string' &&
          entity.storageId.length > 0 &&
          (entity.status === 'exited' || entity.status === 'failed') &&
          (entity.storageArchiveStatus === 'succeeded' ||
            entity.storageArchiveStatus === 'failed') &&
          typeof entity.storageArchiveId === 'string' &&
          entity.storageArchiveId.length > 0 &&
          (entity.storageArchiveCallbackDeliveredAt === null ||
            entity.storageArchiveCallbackDeliveredAt === undefined),
      )
      .sort(InMemoryContainerRepository.sortByUpdatedAt)
      .slice(0, limit)
      .map((entity) => this.clone(entity));
  }

  async markArchiveCallbackDelivered(
    containerId: string,
    archiveId: string | null | undefined,
    at: Date,
  ): Promise<boolean> {
    if (typeof archiveId !== 'string' || archiveId.trim().length === 0) return false;
    const found = this.store.get(containerId);
    if (!found) return false;
    if (found.status !== 'exited' && found.status !== 'failed') return false;
    if (found.storageArchiveStatus !== 'succeeded' && found.storageArchiveStatus !== 'failed') {
      return false;
    }
    if (found.storageArchiveCallbackDeliveredAt !== null) return false;
    if (found.storageArchiveId !== archiveId) return false;
    const updated: CloudContainerEntity = {
      ...found,
      storageArchiveCallbackDeliveredAt: at,
      updatedAt: new Date(),
    };
    this.store.set(containerId, updated);
    return true;
  }
}
