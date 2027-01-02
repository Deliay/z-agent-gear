import { CloudWorkload } from '../models/cloud-workload.js';
import { visibleFilter } from './workload-visibility.js';

export interface WorkloadParamField {
  key: string;
  label: string;
  type: string;
  options?: string[];
  defaultValue: unknown;
}

export const DEFAULT_CONTAINER_KEY = 'ubuntu-container';
export const NIXOS_CONTAINER_KEY = 'nixos-container';

export interface CloudWorkloadCatalogItem {
  id: string;
  name: string;
  /** 展示名称；缺省回退 name。 */
  displayName: string;
  paramSchema: WorkloadParamField[];
  dependsOnWorkloadIds: string[];
  isPreset: boolean;
  workloadKind: string;
  /** 历史 harness 类型（deprecated）；standard 为 null。 */
  harnessType?: string | null;
  /** Harness 标识（小写 slug）；standard 为 null。 */
  harnessKey?: string | null;
  /** 容器基础镜像标识（仅 container 有值）。 */
  containerKey?: string | null;
  /** 容器 OCI 镜像地址（仅 container 有值）。 */
  containerImage?: string | null;
  /** 派生：预制播种键（仅 preset 行有值；自定义/普通项为 null）。 */
  presetKey?: string | null;
  acpCommand?: string | null;
  acpArgs?: string[];
  probeCommand?: string | null;
  initScript: string | null;
}

/**
 * 纯函数：为全部工作负载计算其直接或传递依赖的容器基础镜像 slug（`string | null`）。
 * - `container` 自身返回其 `containerKey`；
 * - 无容器依赖返回 `null`（不限镜像通用负载）。
 */
export function resolveWorkloadContainerKeyMap(
  items: readonly CloudWorkloadCatalogItem[],
): Map<string, string | null> {
  const byId = new Map(items.map((item) => [item.id, item]));
  const memo = new Map<string, string | null>();

  const resolveOne = (id: string, visiting = new Set<string>()): string | null => {
    if (memo.has(id)) return memo.get(id) ?? null;
    if (visiting.has(id)) return null;
    const item = byId.get(id);
    if (!item) return null;
    if (item.workloadKind.toLowerCase() === 'container') {
      const key = item.containerKey ?? null;
      memo.set(id, key);
      return key;
    }
    visiting.add(id);
    let found: string | null = null;
    for (const depId of item.dependsOnWorkloadIds ?? []) {
      const depKey = resolveOne(depId, visiting);
      if (depKey) {
        found = depKey;
        break;
      }
    }
    visiting.delete(id);
    memo.set(id, found);
    return found;
  };

  for (const item of items) {
    resolveOne(item.id);
  }
  return memo;
}

/**
 * `cloudworkloads` 只读目录（写方 admin-api）：runtime 安装与 Github 预制项查询。
 *
 * 前台可见性（standard / harness）统一经 `workload-visibility.visibleFilter(tenantId)`；
 * `tenantId` 缺省表示无租户上下文，返回空集合（不降级为全量）。
 */
export class CloudWorkloadCatalog {
  /** 全量可见目录（standard + harness，不含 container）：设置-工作负载与 MCP `workload_list` 使用。 */
  async listAll(tenantId?: string | null): Promise<CloudWorkloadCatalogItem[]> {
    const docs = await CloudWorkload.find({
      workloadKind: { $ne: 'container' },
      ...visibleFilter(tenantId),
    }).lean();
    return docs.map((doc) => this.map(doc as Record<string, unknown>));
  }

  /** 全量目录（不叠加可见性，含 container）：用于依赖链解析与容器镜像兼容判定。 */
  async listAllUnfiltered(): Promise<CloudWorkloadCatalogItem[]> {
    const docs = await CloudWorkload.find({}).lean();
    return docs.map((doc) => this.map(doc as Record<string, unknown>));
  }

  /** 可见容器基础镜像目录（workloadKind='container'），ubuntu-container 优先排序。 */
  async listContainers(tenantId?: string | null): Promise<CloudWorkloadCatalogItem[]> {
    const docs = await CloudWorkload.find({
      workloadKind: 'container',
      ...visibleFilter(tenantId),
    }).lean();
    const items = docs.map((doc) => this.map(doc as Record<string, unknown>));
    return items.sort((a, b) => {
      if (a.containerKey === DEFAULT_CONTAINER_KEY) return -1;
      if (b.containerKey === DEFAULT_CONTAINER_KEY) return 1;
      return a.displayName.localeCompare(b.displayName);
    });
  }

  async findContainerByKey(
    containerKey: string,
    tenantId?: string | null,
    options: { skipVisibility?: boolean } = {},
  ): Promise<CloudWorkloadCatalogItem | null> {
    const doc = await CloudWorkload.findOne({
      workloadKind: 'container',
      containerKey,
      ...(options.skipVisibility ? {} : visibleFilter(tenantId)),
    }).lean();
    return doc ? this.map(doc as Record<string, unknown>) : null;
  }

  /** 仅可见 standard 目录：创建云容器时的「预装工作负载」勾选使用（harness 走 `harnessKeys`）。 */
  async listStandard(tenantId?: string | null): Promise<CloudWorkloadCatalogItem[]> {
    const docs = await CloudWorkload.find({
      workloadKind: 'standard',
      ...visibleFilter(tenantId),
    }).lean();
    return docs.map((doc) => this.map(doc as Record<string, unknown>));
  }

  /**
   * 全量 standard 目录（**不叠加可见性**）：仅用于依赖链展开。
   * 显式选择仍必须走 `listStandard(tenantId)` 校验；隐藏依赖只随依赖链执行，不单独暴露。
   */
  async listStandardAll(): Promise<CloudWorkloadCatalogItem[]> {
    const docs = await CloudWorkload.find({ workloadKind: 'standard' }).lean();
    return docs.map((doc) => this.map(doc as Record<string, unknown>));
  }

  async findById(
    id: string,
    tenantId?: string | null,
    options: { skipVisibility?: boolean } = {},
  ): Promise<CloudWorkloadCatalogItem | null> {
    const doc = await CloudWorkload.findOne({
      _id: id,
      ...(options.skipVisibility ? {} : visibleFilter(tenantId)),
    }).lean();
    return doc ? this.map(doc as Record<string, unknown>) : null;
  }

  /** 批量查询（不叠加可见性，供「本机已安装保留展示」补全）。 */
  async findByIds(ids: string[]): Promise<CloudWorkloadCatalogItem[]> {
    if (ids.length === 0) return [];
    const docs = await CloudWorkload.find({ _id: { $in: ids } }).lean();
    const byId = new Map(
      (docs as Array<Record<string, unknown>>).map((doc) => [
        String(doc._id),
        this.map(doc),
      ]),
    );
    return ids
      .map((id) => byId.get(id))
      .filter((item): item is CloudWorkloadCatalogItem => item !== undefined);
  }

  async findByPresetKey(presetKey: string): Promise<CloudWorkloadCatalogItem | null> {
    const doc = await CloudWorkload.findOne({ presetKey }).lean();
    return doc ? this.map(doc as Record<string, unknown>) : null;
  }

  async findGithubPreset(containerKey?: string | null): Promise<CloudWorkloadCatalogItem | null> {
    if (containerKey === NIXOS_CONTAINER_KEY) {
      return this.findByPresetKey('github-nixos');
    }
    return this.findByPresetKey('github');
  }

  private map(doc: Record<string, unknown>): CloudWorkloadCatalogItem {
    return {
      id: String(doc._id),
      name: String(doc.name ?? ''),
      displayName:
        typeof doc.displayName === 'string' && doc.displayName.trim()
          ? doc.displayName
          : String(doc.name ?? ''),
      paramSchema: Array.isArray(doc.paramSchema)
        ? (doc.paramSchema as WorkloadParamField[])
        : [],
      dependsOnWorkloadIds: Array.isArray(doc.dependsOnWorkloadIds)
        ? (doc.dependsOnWorkloadIds as unknown[]).map((value) => String(value))
        : [],
      isPreset: doc.isPreset === true,
      workloadKind: String(doc.workloadKind ?? 'standard'),
      harnessType: typeof doc.harnessType === 'string' && doc.harnessType ? doc.harnessType : null,
      harnessKey: typeof doc.harnessKey === 'string' && doc.harnessKey ? doc.harnessKey : null,
      containerKey:
        typeof doc.containerKey === 'string' && doc.containerKey ? doc.containerKey : null,
      containerImage:
        typeof doc.containerImage === 'string' && doc.containerImage ? doc.containerImage : null,
      presetKey: typeof doc.presetKey === 'string' && doc.presetKey ? doc.presetKey : null,
      acpCommand: typeof doc.acpCommand === 'string' && doc.acpCommand ? doc.acpCommand : null,
      acpArgs: Array.isArray(doc.acpArgs) ? (doc.acpArgs as unknown[]).map(String) : [],
      probeCommand:
        typeof doc.probeCommand === 'string' && doc.probeCommand ? doc.probeCommand : null,
      initScript: typeof doc.initScript === 'string' ? doc.initScript : null,
    };
  }
}

export const cloudWorkloadCatalog = new CloudWorkloadCatalog();
