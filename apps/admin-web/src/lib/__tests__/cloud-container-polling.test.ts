import { describe, it, expect } from 'vitest';
import {
  CLOUD_CONTAINERS_POLL_INTERVAL_MS,
  WORKLOAD_LOGS_POLL_INTERVAL_MS,
  TERMINAL_CONTAINER_STATUSES,
  isTerminalContainerStatus,
  hasUnsettledWorkloadLogs,
  deriveContainersPollInterval,
  deriveWorkloadLogsPollInterval,
  getRefreshErrorMessage,
} from '@/lib/cloud-container-polling';
import type { CloudContainerStatus, CloudWorkloadLogStatus } from '@/graphql/types';

describe('cloud-container-polling helpers (T-CCT-HELPER)', () => {
  it('T-CCT-HELPER1: terminal container statuses are exactly EXITED/FAILED/DESTROYING', () => {
    expect([...TERMINAL_CONTAINER_STATUSES].sort()).toEqual(
      ['DESTROYING', 'EXITED', 'FAILED'],
    );
    const terminal: CloudContainerStatus[] = ['EXITED', 'FAILED', 'DESTROYING'];
    const active: CloudContainerStatus[] = ['CREATING', 'CONNECTING', 'INITIALIZING', 'ONLINE'];
    for (const status of terminal) expect(isTerminalContainerStatus(status)).toBe(true);
    for (const status of active) expect(isTerminalContainerStatus(status)).toBe(false);
  });

  it('T-CCT-HELPER2: unsettled workload logs are PENDING/RUNNING', () => {
    const unsettled: CloudWorkloadLogStatus[] = ['PENDING', 'RUNNING'];
    const settled: CloudWorkloadLogStatus[] = ['SUCCESS', 'FAILED', 'TIMEOUT'];
    for (const status of unsettled) expect(hasUnsettledWorkloadLogs([{ status }])).toBe(true);
    for (const status of settled) expect(hasUnsettledWorkloadLogs([{ status }])).toBe(false);
    expect(hasUnsettledWorkloadLogs([])).toBe(false);
    expect(hasUnsettledWorkloadLogs(undefined)).toBe(false);
    expect(
      hasUnsettledWorkloadLogs([{ status: 'SUCCESS' }, { status: 'RUNNING' }]),
    ).toBe(true);
  });

  it('T-CCT-HELPER3: containers poll interval pauses when hidden and resumes at 10s', () => {
    expect(CLOUD_CONTAINERS_POLL_INTERVAL_MS).toBe(10000);
    expect(deriveContainersPollInterval(true)).toBe(0);
    expect(deriveContainersPollInterval(false)).toBe(10000);
  });

  it('T-CCT-HELPER4: workload logs poll only when visible, non-terminal and unsettled', () => {
    expect(WORKLOAD_LOGS_POLL_INTERVAL_MS).toBe(5000);
    expect(
      deriveWorkloadLogsPollInterval({
        hidden: false,
        containerStatus: 'ONLINE',
        logs: [{ status: 'PENDING' }],
      }),
    ).toBe(5000);
    expect(
      deriveWorkloadLogsPollInterval({
        hidden: false,
        containerStatus: 'INITIALIZING',
        logs: [{ status: 'RUNNING' }],
      }),
    ).toBe(5000);
  });

  it('T-CCT-HELPER5: workload logs poll stops for hidden, terminal container, settled/empty logs or missing status', () => {
    const activeLogs = [{ status: 'RUNNING' as const }];
    expect(
      deriveWorkloadLogsPollInterval({ hidden: true, containerStatus: 'ONLINE', logs: activeLogs }),
    ).toBe(0);
    for (const containerStatus of ['EXITED', 'FAILED', 'DESTROYING'] as CloudContainerStatus[]) {
      expect(
        deriveWorkloadLogsPollInterval({
          hidden: false,
          containerStatus,
          logs: activeLogs,
        }),
      ).toBe(0);
    }
    expect(
      deriveWorkloadLogsPollInterval({
        hidden: false,
        containerStatus: 'ONLINE',
        logs: [{ status: 'SUCCESS' }, { status: 'FAILED' }, { status: 'TIMEOUT' }],
      }),
    ).toBe(0);
    expect(
      deriveWorkloadLogsPollInterval({ hidden: false, containerStatus: 'ONLINE', logs: [] }),
    ).toBe(0);
    expect(
      deriveWorkloadLogsPollInterval({ hidden: false, containerStatus: 'ONLINE', logs: undefined }),
    ).toBe(0);
    expect(deriveWorkloadLogsPollInterval({ hidden: false, logs: activeLogs })).toBe(5000);
    expect(
      deriveWorkloadLogsPollInterval({
        hidden: false,
        logs: [{ status: 'SUCCESS' }],
      }),
    ).toBe(0);
  });

  it('T-CCT-HELPER6: refresh error message falls back to generic text', () => {
    expect(getRefreshErrorMessage(new Error('poll failed'))).toBe('poll failed');
    expect(getRefreshErrorMessage(new Error('   '))).toBe('数据刷新失败');
    expect(getRefreshErrorMessage(undefined)).toBe('数据刷新失败');
    expect(getRefreshErrorMessage({})).toBe('数据刷新失败');
  });
});
