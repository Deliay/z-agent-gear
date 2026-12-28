import mongoose from 'mongoose';
import {
  CloudWorkload,
  type WorkloadParamField,
} from '../models/cloud-workload.js';

/**
 * 与持久化解耦的工作负载实体（供 dispatcher 读取脚本、供兜底展开读取参数/依赖）。
 * `paramSchema`/`dependsOnWorkloadIds` 为可选：历史记录/旧测试夹具可能缺省，读取方按空处理。
 */
export interface CloudWorkloadEntity {
  id: string;
  name: string;
  initScript: string | null;
  postScript: string | null;
  paramSchema?: WorkloadParamField[];
  dependsOnWorkloadIds?: string[];
  /** 负载类别（`standard` / `harness`）；历史夹具缺省按 standard。 */
  workloadKind?: string | null;
  /** 历史 harness 类型（deprecated）；standard 为 null。 */
  harnessType?: string | null;
  /** Harness 标识（小写 slug，= ACP server type）。 */
  harnessKey?: string | null;
  /** 展示名称（缺省回退 name）。 */
  displayName?: string | null;
  acpCommand?: string | null;
  acpArgs?: string[];
  protocolMode?: string | null;
  ptyCliCommand?: string[];
  hookEnvName?: string | null;
  probeCommand?: string | null;
  /** 可见性（cloud-controller 只读镜像，仅用于内部展示/审计，不做前台过滤）。 */
  visibility?: string | null;
  visibleTenantIds?: string[];
  createdAt: Date;
  updatedAt: Date;
}

interface RawDoc {
  _id: unknown;
  name: string;
  initScript?: string | null;
  postScript?: string | null;
  paramSchema?: WorkloadParamField[] | null;
  dependsOnWorkloadIds?: unknown[] | null;
  workloadKind?: string | null;
  harnessType?: string | null;
  harnessKey?: string | null;
  displayName?: string | null;
  acpCommand?: string | null;
  acpArgs?: string[] | null;
  protocolMode?: string | null;
  ptyCliCommand?: string[] | null;
  hookEnvName?: string | null;
  probeCommand?: string | null;
  visibility?: string | null;
  visibleTenantIds?: unknown[] | null;
  createdAt: Date;
  updatedAt: Date;
}

function toEntity(doc: RawDoc): CloudWorkloadEntity {
  return {
    id: String(doc._id),
    name: doc.name,
    initScript: doc.initScript ?? null,
    postScript: doc.postScript ?? null,
    paramSchema: (doc.paramSchema ?? []).map((field) => ({
      key: field.key,
      label: field.label,
      type: field.type,
      options: [...(field.options ?? [])],
      defaultValue: field.defaultValue,
    })),
    dependsOnWorkloadIds: (doc.dependsOnWorkloadIds ?? []).map((value) => String(value)),
    workloadKind: doc.workloadKind ?? 'standard',
    harnessType: doc.harnessType ?? null,
    harnessKey: doc.harnessKey ?? null,
    displayName: doc.displayName ?? null,
    acpCommand: doc.acpCommand ?? null,
    acpArgs: Array.isArray(doc.acpArgs) ? doc.acpArgs.map(String) : [],
    protocolMode: doc.protocolMode ?? 'ACP',
    ptyCliCommand: Array.isArray(doc.ptyCliCommand) ? doc.ptyCliCommand.map(String) : [],
    hookEnvName: doc.hookEnvName ?? null,
    probeCommand: doc.probeCommand ?? null,
    visibility: doc.visibility ?? 'public',
    visibleTenantIds: Array.isArray(doc.visibleTenantIds)
      ? doc.visibleTenantIds.map(String)
      : [],
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/**
 * 工作负载只读仓储：cloud-controller 侧仅用于按 `workloadIds` 读取脚本。
 */
export interface WorkloadRepository {
  /** 按给定 ID 查询（保持入参顺序，缺失项直接省略）。 */
  findByIds(ids: string[]): Promise<CloudWorkloadEntity[]>;
  findById(id: string): Promise<CloudWorkloadEntity | null>;
  /** 按 harnessKey 批量查询（保持入参顺序，缺失项省略）。 */
  findByHarnessKeys(keys: string[]): Promise<CloudWorkloadEntity[]>;
}

export class MongoWorkloadRepository implements WorkloadRepository {
  async findByIds(ids: string[]): Promise<CloudWorkloadEntity[]> {
    const validIds = ids.filter((id) => mongoose.isValidObjectId(id));
    if (validIds.length === 0) return [];
    const docs = await CloudWorkload.find({ _id: { $in: validIds } }).lean<RawDoc[]>();
    const byId = new Map(docs.map((doc) => [String(doc._id), toEntity(doc)]));
    return ids
      .map((id) => byId.get(id))
      .filter((entity): entity is CloudWorkloadEntity => entity !== undefined);
  }

  async findById(id: string): Promise<CloudWorkloadEntity | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    const doc = await CloudWorkload.findById(id).lean<RawDoc | null>();
    return doc ? toEntity(doc) : null;
  }

  async findByHarnessKeys(keys: string[]): Promise<CloudWorkloadEntity[]> {
    if (keys.length === 0) return [];
    const docs = await CloudWorkload.find({ harnessKey: { $in: keys } }).lean<RawDoc[]>();
    const byKey = new Map(docs.map((doc) => [String(doc.harnessKey ?? ''), toEntity(doc)]));
    return keys
      .map((key) => byKey.get(key))
      .filter((entity): entity is CloudWorkloadEntity => entity !== undefined);
  }
}

/**
 * 本地/测试用内存仓储：不依赖 Mongo。
 */
export class InMemoryWorkloadRepository implements WorkloadRepository {
  private readonly store = new Map<string, CloudWorkloadEntity>();

  constructor(initial: CloudWorkloadEntity[] = []) {
    for (const workload of initial) {
      this.store.set(workload.id, { ...workload });
    }
  }

  add(workload: CloudWorkloadEntity): CloudWorkloadEntity {
    this.store.set(workload.id, { ...workload });
    return { ...workload };
  }

  async findByIds(ids: string[]): Promise<CloudWorkloadEntity[]> {
    return ids
      .map((id) => this.store.get(id))
      .filter((entity): entity is CloudWorkloadEntity => entity !== undefined)
      .map((entity) => ({ ...entity }));
  }

  async findById(id: string): Promise<CloudWorkloadEntity | null> {
    const found = this.store.get(id);
    return found ? { ...found } : null;
  }

  async findByHarnessKeys(keys: string[]): Promise<CloudWorkloadEntity[]> {
    const byKey = new Map<string, CloudWorkloadEntity>();
    for (const entity of this.store.values()) {
      if (typeof entity.harnessKey === 'string') byKey.set(entity.harnessKey, entity);
    }
    return keys
      .map((key) => byKey.get(key))
      .filter((entity): entity is CloudWorkloadEntity => entity !== undefined)
      .map((entity) => ({ ...entity }));
  }
}
