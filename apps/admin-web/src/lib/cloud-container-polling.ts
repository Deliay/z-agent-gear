import type { CloudContainerStatus, CloudWorkloadLogStatus } from '@/graphql/types';

/** 容器运行时实例列表自动轮询间隔。 */
export const CLOUD_CONTAINERS_POLL_INTERVAL_MS = 10000;
/** 工作负载执行日志自动轮询间隔。 */
export const WORKLOAD_LOGS_POLL_INTERVAL_MS = 5000;

/** 终态容器状态：已退出 / 失败 / 销毁中（与 cloud-controller 终态集合对齐）。 */
export const TERMINAL_CONTAINER_STATUSES: readonly CloudContainerStatus[] = [
  'EXITED',
  'FAILED',
  'DESTROYING',
];

/** 未收敛的日志状态：等待中 / 执行中；其余状态（含空记录）视为已收敛。 */
const UNSETTLED_LOG_STATUSES: readonly CloudWorkloadLogStatus[] = ['PENDING', 'RUNNING'];

export function isTerminalContainerStatus(
  status: CloudContainerStatus | null | undefined,
): boolean {
  return status ? TERMINAL_CONTAINER_STATUSES.includes(status) : false;
}

export function hasUnsettledWorkloadLogs(
  logs: ReadonlyArray<{ status: CloudWorkloadLogStatus }> | null | undefined,
): boolean {
  if (!logs || logs.length === 0) return false;
  return logs.some((log) => UNSETTLED_LOG_STATUSES.includes(log.status));
}

export function deriveContainersPollInterval(hidden: boolean): number {
  return hidden ? 0 : CLOUD_CONTAINERS_POLL_INTERVAL_MS;
}

export interface WorkloadLogsPollOptions {
  hidden: boolean;
  containerStatus?: CloudContainerStatus | null;
  logs?: ReadonlyArray<{ status: CloudWorkloadLogStatus }> | null;
}

export function deriveWorkloadLogsPollInterval({
  hidden,
  containerStatus,
  logs,
}: WorkloadLogsPollOptions): number {
  if (hidden) return 0;
  if (isTerminalContainerStatus(containerStatus)) return 0;
  if (!hasUnsettledWorkloadLogs(logs)) return 0;
  return WORKLOAD_LOGS_POLL_INTERVAL_MS;
}

export function getRefreshErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : '';
  return message || '数据刷新失败';
}
