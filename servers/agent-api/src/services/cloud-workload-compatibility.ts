import { DEFAULT_CONTAINER_KEY } from './cloud-workload-catalog.js';

export interface HostContainerKeySource {
  containerKey?: unknown;
}

export interface CompatibilityWorkload {
  id: string;
  name: string;
}

/**
 * 解析云容器基础镜像 key：非空 trim 字符串原样返回，否则回退历史默认 `ubuntu-container`。
 * 与 `CloudHostWorkloadService` / `CloudHostGithubService` 共用，避免规则漂移。
 */
export function resolveHostContainerKey(host: HostContainerKeySource): string {
  return typeof host?.containerKey === 'string' && host.containerKey.trim()
    ? host.containerKey.trim()
    : DEFAULT_CONTAINER_KEY;
}

/**
 * 校验工作负载与当前云容器基础镜像兼容。
 * `containerKeyMap` 来自 `resolveWorkloadContainerKeyMap(listAllUnfiltered())`；
 * 派生镜像为 `null`（通用负载）或等于 host key 则通过，否则抛出与安装校验逐字一致的错误。
 */
export function assertWorkloadCompatibleWithContainer(options: {
  workload: CompatibilityWorkload;
  containerKeyMap: Map<string, string | null>;
  hostContainerKey: string;
}): void {
  const { workload, containerKeyMap, hostContainerKey } = options;
  const workloadContainerKey = containerKeyMap.get(workload.id) ?? null;
  if (workloadContainerKey !== null && workloadContainerKey !== hostContainerKey) {
    throw new Error(`workload is incompatible with selected container: ${workload.name}`);
  }
}
