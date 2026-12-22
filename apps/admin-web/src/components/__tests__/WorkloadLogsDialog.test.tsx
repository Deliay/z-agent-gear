import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import WorkloadLogsDialog from '@/components/cloud-containers/WorkloadLogsDialog';
import { formatParams } from '@/lib/workload-params';

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  refetch: vi.fn(),
}));

vi.mock('@apollo/client', () => ({
  gql: (strings: TemplateStringsArray) => strings.join(''),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
}));

function log(overrides: Record<string, unknown> = {}) {
  return {
    id: 'l1',
    containerId: 'c1',
    workloadId: 'w1',
    workloadName: 'setup-node',
    phase: 'INIT',
    status: 'SUCCESS',
    script: 'echo "hello"',
    params: {},
    required: false,
    exitCode: 0,
    log: 'hello\n',
    startedAt: '2026-10-14T10:00:35Z',
    finishedAt: '2026-10-14T10:00:40Z',
    ...overrides,
  };
}

function setup(logs: unknown[]) {
  mocks.useQuery.mockReturnValue({
    data: { adminCloudContainerWorkloadLogs: logs },
    loading: false,
    error: undefined,
    refetch: mocks.refetch,
  });
}

function lastQueryOptions() {
  const call = mocks.useQuery.mock.calls.at(-1);
  return call?.[1] as { pollInterval?: number; skip?: boolean } | undefined;
}

const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
function setHidden(value: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
}

describe('WorkloadLogsDialog (T-FP9)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setHidden(false);
  });

  afterEach(() => {
    if (originalHidden) {
      Object.defineProperty(document, 'hidden', originalHidden);
    } else {
      delete (document as unknown as Record<string, unknown>).hidden;
    }
  });

  it('shows the params snapshot alongside script and output', () => {
    setup([
      log({
        params: { version: '22', package_manager: ['npm'], enabled: false },
      }),
    ]);
    render(
      <WorkloadLogsDialog open onOpenChange={() => {}} containerId="c1" containerName="zag-worker" />,
    );

    expect(screen.getByText('参数快照')).toBeDefined();
    expect(screen.getByText(/version: 22/)).toBeDefined();
    expect(screen.getByText(/package_manager: \["npm"\]/)).toBeDefined();
    expect(screen.getByText(/enabled: false/)).toBeDefined();
  });

  it('shows "-" for historical records without params', () => {
    setup([log({ params: undefined })]);
    render(
      <WorkloadLogsDialog open onOpenChange={() => {}} containerId="c1" containerName="zag-worker" />,
    );

    expect(screen.getByText('参数快照')).toBeDefined();
    expect(screen.getByText('-')).toBeDefined();
  });

  it('formatParams renders "-" for an empty snapshot', () => {
    expect(formatParams({})).toBe('-');
    expect(formatParams(null)).toBe('-');
    expect(formatParams({ a: 'x' })).toBe('a: x');
  });

  it('T-FP15: shows a 必须 marker only for required=true records (history stays unmarked)', () => {
    setup([log({ id: 'must', workloadName: 'must-a', required: true })]);
    const { unmount } = render(
      <WorkloadLogsDialog open onOpenChange={() => {}} containerId="c1" containerName="zag-worker" />,
    );
    // 列表项 + 详情各一处标识
    expect(screen.getAllByText('必须').length).toBeGreaterThanOrEqual(1);
    unmount();

    setup([log({ id: 'hist', workloadName: 'legacy', required: false })]);
    render(
      <WorkloadLogsDialog open onOpenChange={() => {}} containerId="c1" containerName="zag-worker" />,
    );
    expect(screen.queryByText('必须')).toBeNull();
  });

  it('T-CCT-LOGS1: polls every 5s when container is active and logs contain PENDING/RUNNING', () => {
    setup([log({ status: 'PENDING' })]);
    render(
      <WorkloadLogsDialog
        open
        onOpenChange={() => {}}
        containerId="c1"
        containerName="zag-worker"
        containerStatus="ONLINE"
      />,
    );

    expect(lastQueryOptions()).toMatchObject({ pollInterval: 5000, skip: false });
  });

  it('T-CCT-LOGS2: stops polling for terminal containers even with RUNNING logs', () => {
    for (const containerStatus of ['EXITED', 'FAILED', 'DESTROYING'] as const) {
      mocks.useQuery.mockClear();
      setup([log({ status: 'RUNNING' })]);
      const { unmount } = render(
        <WorkloadLogsDialog
          open
          onOpenChange={() => {}}
          containerId="c1"
          containerName="zag-worker"
          containerStatus={containerStatus}
        />,
      );
      expect(lastQueryOptions()).toMatchObject({ pollInterval: 0 });
      unmount();
    }
  });

  it('T-CCT-LOGS3: stops polling when all logs are settled or empty', () => {
    setup([log({ status: 'SUCCESS' }), log({ id: 'l2', status: 'FAILED' }), log({ id: 'l3', status: 'TIMEOUT' })]);
    const { rerender } = render(
      <WorkloadLogsDialog
        open
        onOpenChange={() => {}}
        containerId="c1"
        containerName="zag-worker"
        containerStatus="ONLINE"
      />,
    );
    expect(lastQueryOptions()).toMatchObject({ pollInterval: 0 });

    setup([]);
    rerender(
      <WorkloadLogsDialog
        open
        onOpenChange={() => {}}
        containerId="c1"
        containerName="zag-worker"
        containerStatus="ONLINE"
      />,
    );
    expect(lastQueryOptions()).toMatchObject({ pollInterval: 0 });
    expect(screen.getByText('暂无执行记录')).toBeDefined();
  });

  it('T-CCT-LOGS4: runs the first query with pollInterval 0 and starts polling once active logs arrive', () => {
    mocks.useQuery.mockReturnValue({
      data: undefined,
      loading: true,
      error: undefined,
      refetch: mocks.refetch,
    });
    const { rerender } = render(
      <WorkloadLogsDialog
        open
        onOpenChange={() => {}}
        containerId="c1"
        containerName="zag-worker"
        containerStatus="ONLINE"
      />,
    );
    expect(lastQueryOptions()).toMatchObject({ pollInterval: 0, skip: false });

    setup([log({ status: 'RUNNING' })]);
    rerender(
      <WorkloadLogsDialog
        open
        onOpenChange={() => {}}
        containerId="c1"
        containerName="zag-worker"
        containerStatus="ONLINE"
      />,
    );
    expect(lastQueryOptions()).toMatchObject({ pollInterval: 5000 });
  });

  it('T-CCT-LOGS5: pauses polling while document is hidden and resumes when visible', () => {
    setup([log({ status: 'RUNNING' })]);
    render(
      <WorkloadLogsDialog
        open
        onOpenChange={() => {}}
        containerId="c1"
        containerName="zag-worker"
        containerStatus="ONLINE"
      />,
    );
    expect(lastQueryOptions()).toMatchObject({ pollInterval: 5000 });

    setHidden(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(lastQueryOptions()).toMatchObject({ pollInterval: 0 });

    setHidden(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(lastQueryOptions()).toMatchObject({ pollInterval: 5000 });
  });

  it('T-CCT-LOGS6: manual refresh works and keeps the selected record across updates', () => {
    setup([
      log({ id: 'l1', workloadName: 'first', script: 'echo first', status: 'RUNNING', log: '' }),
      log({ id: 'l2', workloadName: 'second', script: 'echo second', status: 'SUCCESS' }),
    ]);
    const { rerender } = render(
      <WorkloadLogsDialog
        open
        onOpenChange={() => {}}
        containerId="c1"
        containerName="zag-worker"
        containerStatus="ONLINE"
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '查看 second 初始化' }));
    expect(screen.getByText('echo second')).toBeDefined();

    setup([
      log({ id: 'l1', workloadName: 'first', script: 'echo first', status: 'SUCCESS', log: 'done' }),
      log({ id: 'l2', workloadName: 'second', script: 'echo second', status: 'SUCCESS' }),
    ]);
    rerender(
      <WorkloadLogsDialog
        open
        onOpenChange={() => {}}
        containerId="c1"
        containerName="zag-worker"
        containerStatus="ONLINE"
      />,
    );
    expect(screen.getByText('echo second')).toBeDefined();
    expect(screen.queryByText('done')).toBeNull();

    mocks.refetch.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '刷新工作负载日志' }));
    expect(mocks.refetch).toHaveBeenCalled();
  });


  it('T-CCT-LOGS7: switching container after close starts the new query with pollInterval 0 (no stale polling)', () => {
    mocks.useQuery.mockImplementation((_doc: unknown, options?: { variables?: { containerId?: string } }) => {
      if (options?.variables?.containerId === 'c1') {
        return {
          data: { adminCloudContainerWorkloadLogs: [log({ status: 'RUNNING' })] },
          loading: false,
          error: undefined,
          refetch: mocks.refetch,
        };
      }
      return { data: undefined, loading: true, error: undefined, refetch: mocks.refetch };
    });

    const { rerender } = render(
      <WorkloadLogsDialog
        open
        onOpenChange={() => {}}
        containerId="c1"
        containerName="zag-worker-1"
        containerStatus="ONLINE"
      />,
    );
    expect(lastQueryOptions()).toMatchObject({ pollInterval: 5000, skip: false });

    rerender(
      <WorkloadLogsDialog
        open={false}
        onOpenChange={() => {}}
        containerId="c1"
        containerName="zag-worker-1"
        containerStatus="ONLINE"
      />,
    );
    mocks.useQuery.mockClear();

    rerender(
      <WorkloadLogsDialog
        open
        onOpenChange={() => {}}
        containerId="c2"
        containerName="zag-worker-2"
        containerStatus="ONLINE"
      />,
    );

    const c2Calls = mocks.useQuery.mock.calls.filter(
      (call) => (call[1] as { variables?: { containerId?: string } })?.variables?.containerId === 'c2',
    );
    expect(c2Calls.length).toBeGreaterThan(0);
    for (const call of c2Calls) {
      expect(call[1]).toMatchObject({ pollInterval: 0, skip: false });
    }
  });

});
