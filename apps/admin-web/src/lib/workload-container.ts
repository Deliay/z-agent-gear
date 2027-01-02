// 容器镜像工作负载与基础镜像兼容性的共享纯函数（无 React 依赖）。
//
// 说明：服务端 admin-api 是唯一校验边界；这里的校验与兼容判定仅用于管理后台
// 表单/启动对话框的前置引导，口径与契约及服务端保持一致。

import type { CloudWorkloadData } from '@/graphql/types';
import { isContainerWorkloadKind } from '@/lib/workload-plan';

/** 容器镜像标识：小写字母开头，仅含小写字母/数字/下划线/连字符，长度 1~32。 */
export const CONTAINER_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
export const CONTAINER_IMAGE_MAX_LENGTH = 512;
export const DISPLAY_NAME_MAX_LENGTH = 64;

export const CONTAINER_KEY_REQUIRED_MESSAGE = '镜像标识必填';
export const CONTAINER_KEY_INVALID_MESSAGE =
  '镜像标识格式无效：需以小写字母开头，仅含小写字母、数字、下划线与连字符，长度 1~32';
export const CONTAINER_IMAGE_REQUIRED_MESSAGE = '容器镜像地址必填';
export const CONTAINER_IMAGE_INVALID_MESSAGE =
  '容器镜像地址格式无效：长度 1~512 且不能包含空白或控制字符';
export const CONTAINER_DISPLAY_NAME_TOO_LONG_MESSAGE = '显示名称最多 64 个字符';

/** 校验镜像标识（必填且格式合法）；合法返回 null。 */
export function validateContainerKey(raw: string): string | null {
  const key = raw.trim();
  if (!key) return CONTAINER_KEY_REQUIRED_MESSAGE;
  if (!CONTAINER_KEY_PATTERN.test(key)) return CONTAINER_KEY_INVALID_MESSAGE;
  return null;
}

/** 是否包含空白或 ASCII 控制字符（与服务端同口径，避免控制字符正则触发 lint）。 */
function hasWhitespaceOrControlChar(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || /\s/u.test(char)) return true;
  }
  return false;
}

/** 校验容器镜像地址（trim 后 1~512 且不含空白/控制字符）；合法返回 null。 */
export function validateContainerImage(raw: string): string | null {
  const value = raw.trim();
  if (!value) return CONTAINER_IMAGE_REQUIRED_MESSAGE;
  if (value.length > CONTAINER_IMAGE_MAX_LENGTH || hasWhitespaceOrControlChar(value)) {
    return CONTAINER_IMAGE_INVALID_MESSAGE;
  }
  return null;
}

/** 校验显示名称（trim 后最多 64 字符，可空）；合法返回 null。 */
export function validateContainerDisplayName(raw: string): string | null {
  return raw.trim().length > DISPLAY_NAME_MAX_LENGTH
    ? CONTAINER_DISPLAY_NAME_TOO_LONG_MESSAGE
    : null;
}

export interface BaseImageCatalogItem {
  key: string;
  name: string;
  image: string;
}

/** 从已加载工作负载中提取可用基础镜像目录（保持加载顺序）。 */
export function extractBaseImageCatalog(
  workloads: ReadonlyArray<CloudWorkloadData>,
): BaseImageCatalogItem[] {
  const catalog: BaseImageCatalogItem[] = [];
  for (const workload of workloads) {
    if (!isContainerWorkloadKind(workload.workloadKind)) continue;
    const key = (workload.containerKey ?? '').trim();
    const image = (workload.containerImage ?? '').trim();
    if (!key || !image) continue;
    const displayName = (workload.displayName ?? '').trim();
    catalog.push({ key, name: displayName || workload.name, image });
  }
  return catalog;
}

/** 默认基础镜像：优先 ubuntu-container，否则首个可用项；空目录返回 null。 */
export function resolveDefaultContainerKey(
  catalog: ReadonlyArray<BaseImageCatalogItem>,
): string | null {
  if (catalog.length === 0) return null;
  const ubuntu = catalog.find((item) => item.key === 'ubuntu-container');
  return ubuntu ? ubuntu.key : catalog[0].key;
}

export interface WorkloadContainerDefinition {
  id: string;
  name: string;
  workloadKind?: string | null;
  containerKey?: string | null;
  dependsOnWorkloadIds: string[];
}

/** 收集某工作负载直接/传递可达的 CONTAINER 节点（DFS + visited 防环）。 */
export function collectReachableContainerNodes(
  workloadId: string,
  definitions: ReadonlyArray<WorkloadContainerDefinition>,
): WorkloadContainerDefinition[] {
  const byId = new Map(definitions.map((def) => [def.id, def]));
  const visited = new Set<string>();
  const result: WorkloadContainerDefinition[] = [];

  const visit = (id: string): void => {
    if (visited.has(id)) return;
    visited.add(id);
    const def = byId.get(id);
    if (!def) return;
    if (isContainerWorkloadKind(def.workloadKind)) {
      result.push(def);
    }
    for (const depId of def.dependsOnWorkloadIds ?? []) {
      visit(depId);
    }
  };

  visit(workloadId);
  return result;
}

/**
 * 工作负载与所选基础镜像兼容性：
 * 0 个容器 = 通用兼容；1 个 = key 匹配；>1 个 = 非法不兼容。
 */
export function isWorkloadCompatibleWithContainer(
  workload: WorkloadContainerDefinition,
  definitions: ReadonlyArray<WorkloadContainerDefinition>,
  selectedKey: string,
): boolean {
  const merged = definitions.some((def) => def.id === workload.id)
    ? definitions
    : [...definitions, workload];
  const containers = collectReachableContainerNodes(workload.id, merged);
  if (containers.length === 0) return true;
  if (containers.length > 1) return false;
  return (containers[0].containerKey ?? '').trim() === selectedKey.trim();
}

/**
 * 过滤可执行工作负载（仅 STANDARD/HARNESS）：
 * - selectedKey 为空（无可用基础镜像目录）时返回全部可执行项；
 * - 否则仅保留与所选基础镜像兼容的项。
 */
export function filterExecutableWorkloads(
  workloads: ReadonlyArray<CloudWorkloadData>,
  selectedKey: string | null | undefined,
): CloudWorkloadData[] {
  const executable = workloads.filter((workload) => {
    const kind = (workload.workloadKind ?? 'STANDARD').trim().toUpperCase();
    return kind === 'STANDARD' || kind === 'HARNESS';
  });
  const key = (selectedKey ?? '').trim();
  if (!key) return executable;

  const definitions: WorkloadContainerDefinition[] = workloads.map((workload) => ({
    id: workload.id,
    name: workload.name,
    workloadKind: workload.workloadKind,
    containerKey: workload.containerKey,
    dependsOnWorkloadIds: workload.dependsOnWorkloadIds ?? [],
  }));
  return executable.filter((workload) =>
    isWorkloadCompatibleWithContainer(
      {
        id: workload.id,
        name: workload.name,
        workloadKind: workload.workloadKind,
        containerKey: workload.containerKey,
        dependsOnWorkloadIds: workload.dependsOnWorkloadIds ?? [],
      },
      definitions,
      key,
    ),
  );
}

export interface MultiContainerConflict {
  workloadId: string;
  workloadName: string;
  containerNames: string[];
}

/**
 * 候选图受影响集合多容器冲突检测：
 * 现有定义 + 当前节点候选依赖；受影响集合 = 当前节点 + 候选图反向可达上游节点；
 * 任一节点直接/传递可达的 CONTAINER 数量 > 1 即冲突。无关历史脏节点不阻断。
 */
export function findAffectedMultiContainerConflicts(
  workloadId: string | null,
  candidateDepIds: string[],
  definitions: ReadonlyArray<WorkloadContainerDefinition>,
): MultiContainerConflict[] {
  const currentId = workloadId ?? '__new_workload__';
  const existing = definitions.find((def) => def.id === currentId);
  const candidateDefs: WorkloadContainerDefinition[] = definitions.map((def) =>
    def.id === currentId ? { ...def, dependsOnWorkloadIds: [...candidateDepIds] } : def,
  );
  if (!existing) {
    candidateDefs.push({
      id: currentId,
      name: workloadId ?? '当前工作负载',
      dependsOnWorkloadIds: [...candidateDepIds],
    });
  }

  const reverse = new Map<string, string[]>();
  for (const def of candidateDefs) {
    for (const depId of def.dependsOnWorkloadIds ?? []) {
      const list = reverse.get(depId);
      if (list) list.push(def.id);
      else reverse.set(depId, [def.id]);
    }
  }

  const affected: string[] = [];
  const seen = new Set<string>([currentId]);
  const queue = [currentId];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    affected.push(id);
    for (const upstreamId of reverse.get(id) ?? []) {
      if (!seen.has(upstreamId)) {
        seen.add(upstreamId);
        queue.push(upstreamId);
      }
    }
  }

  const byId = new Map(candidateDefs.map((def) => [def.id, def]));
  const conflicts: MultiContainerConflict[] = [];
  for (const id of affected) {
    const def = byId.get(id);
    if (!def) continue;
    const containers = collectReachableContainerNodes(id, candidateDefs);
    if (containers.length > 1) {
      conflicts.push({
        workloadId: def.id,
        workloadName: def.name,
        containerNames: containers.map((container) => container.name),
      });
    }
  }
  return conflicts;
}
