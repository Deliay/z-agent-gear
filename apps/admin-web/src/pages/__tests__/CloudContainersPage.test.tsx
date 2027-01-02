import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import CloudContainersPage from '@/pages/CloudContainersPage';

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  start: vi.fn(),
  destroy: vi.fn(),
  refetch: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => mocks.toastError(...args),
    success: vi.fn(),
  },
}));

vi.mock('@apollo/client', () => ({
  gql: (strings: TemplateStringsArray) => strings.join(''),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
  useMutation: (doc: unknown) => {
    const source = String(doc);
    if (source.includes('AdminStartCloudContainer')) return [mocks.start, { loading: false }];
    if (source.includes('AdminDestroyCloudContainer')) return [mocks.destroy, { loading: false }];
    return [vi.fn(), { loading: false }];
  },
}));

function container(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    name: 'zag-worker-abc123',
    status: 'ONLINE',
    purpose: 'IDLE',
    refId: null,
    createdAt: '2026-10-14T10:00:00Z',
    connectedAt: '2026-10-14T10:00:30Z',
    exitedAt: null,
    exitReason: null,
    workloads: [],
    currentWorkloadName: null,
    containerKey: null,
    image: null,
    ...overrides,
  };
}

function workload(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name,
    initScript: `echo ${name}`,
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    ...overrides,
  };
}

function workloadLog(overrides: Record<string, unknown> = {}) {
  return {
    id: 'l1',
    containerId: 'c1',
    workloadId: 'w1',
    workloadName: 'setup-node',
    phase: 'INIT',
    status: 'SUCCESS',
    script: 'echo "hello"',
    params: {},
    exitCode: 0,
    log: 'hello\n',
    startedAt: '2026-10-14T10:00:35Z',
    finishedAt: '2026-10-14T10:00:40Z',
    ...overrides,
  };
}

interface SetupOptions {
  containers?: unknown[];
  controlPlane?: { online: boolean; message: string | null };
  workloads?: unknown[];
  logs?: unknown[];
  /** 工作负载查询首次加载失败文案（模拟控制面不可达等）。 */
  workloadsError?: string;
  /** 工作负载查询首次加载中。 */
  workloadsLoading?: boolean;
}

// 按查询文档分派响应（页面同时发起容器/工作负载/日志三类查询）
function setupData(opts: SetupOptions = {}) {
  const containers = opts.containers ?? [];
  const controlPlane = opts.controlPlane ?? { online: true, message: null };
  const workloads = opts.workloads ?? [];
  const logs = opts.logs ?? [];
  mocks.useQuery.mockImplementation((doc: unknown) => {
    const source = String(doc);
    if (source.includes('AdminCloudContainerWorkloadLogs')) {
      return {
        data: { adminCloudContainerWorkloadLogs: logs },
        loading: false,
        error: undefined,
        refetch: mocks.refetch,
      };
    }
    if (source.includes('AdminCloudWorkloads')) {
      if (opts.workloadsLoading) {
        return { data: undefined, loading: true, error: undefined, refetch: mocks.refetch };
      }
      if (opts.workloadsError) {
        return {
          data: undefined,
          loading: false,
          error: new Error(opts.workloadsError),
          refetch: mocks.refetch,
        };
      }
      return {
        data: { adminCloudWorkloads: workloads },
        loading: false,
        error: undefined,
        refetch: mocks.refetch,
      };
    }
    return {
      data: { adminCloudContainers: containers, adminCloudContainerControlPlane: controlPlane },
      loading: false,
      error: undefined,
      refetch: mocks.refetch,
    };
  });
}

function setupContainers(
  containers: unknown[],
  controlPlane: Record<string, unknown> = { online: true, message: null },
) {
  mocks.useQuery.mockReturnValue({
    data: { adminCloudContainers: containers, adminCloudContainerControlPlane: controlPlane },
    loading: false,
    error: undefined,
    refetch: mocks.refetch,
  });
}

const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
function setHidden(value: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => value });
}

function mainQueryOptions() {
  const calls = mocks.useQuery.mock.calls.filter(
    (call) => !String(call[0]).includes('AdminCloudContainerWorkloadLogs') && !String(call[0]).includes('AdminCloudWorkloads'),
  );
  return calls.at(-1)?.[1] as { pollInterval?: number } | undefined;
}

function logsQueryOptions() {
  const calls = mocks.useQuery.mock.calls.filter((call) =>
    String(call[0]).includes('AdminCloudContainerWorkloadLogs'),
  );
  return calls.at(-1)?.[1] as { pollInterval?: number; skip?: boolean } | undefined;
}

describe('CloudContainersPage', () => {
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

  it('T-W1: lists container fields and polls every 10s', () => {
    setupContainers([container()]);
    render(<CloudContainersPage />);

    expect(screen.getByText('zag-worker-abc123')).toBeDefined();
    expect(screen.getByText('在线')).toBeDefined();
    expect(screen.getByText('idle')).toBeDefined();
    expect(screen.getAllByText('-').length).toBeGreaterThan(0); // 关联对象/工作负载为空
    expect(mocks.useQuery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ pollInterval: 10000 }),
    );
  });

  it('T-W1: keeps the list and open dialog across a polling refresh', () => {
    setupData({ containers: [container()] });
    const { rerender } = render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    expect(screen.getByText('启动容器运行时实例')).toBeDefined();

    // 轮询期间 loading=true 但已有 data，不应卸载列表/对话框
    mocks.useQuery.mockImplementation((doc: unknown) => {
      const source = String(doc);
      if (source.includes('AdminCloudContainerWorkloadLogs')) return { data: undefined, loading: true };
      if (source.includes('AdminCloudWorkloads')) return { data: undefined, loading: true };
      return { data: { adminCloudContainers: [container()] }, loading: true };
    });
    rerender(<CloudContainersPage />);

    expect(screen.getByText('zag-worker-abc123')).toBeDefined();
    expect(screen.getByText('启动容器运行时实例')).toBeDefined();
    // 页面级加载分支未被触发（列表仍在，未回落到空态）
    expect(screen.queryByText('暂无容器运行时实例')).toBeNull();
  });

  it('T-W2: start dialog defaults to idle and emits adminStartCloudContainer(IDLE)', async () => {
    setupContainers([]);
    mocks.start.mockResolvedValue({});
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    expect(screen.getByText('启动容器运行时实例')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));

    await waitFor(() =>
      expect(mocks.start).toHaveBeenCalledWith(
        expect.objectContaining({ variables: { purpose: 'IDLE', workloads: [] } }),
      ),
    );
  });

  it('T-W3: destroy requires confirmation before mutating', async () => {
    setupContainers([container()]);
    mocks.destroy.mockResolvedValue({});
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '强制销毁 zag-worker-abc123' }));
    expect(screen.getByText('强制销毁容器运行时实例')).toBeDefined();
    expect(mocks.destroy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '强制销毁' }));

    await waitFor(() =>
      expect(mocks.destroy).toHaveBeenCalledWith(
        expect.objectContaining({ variables: { id: 'c1' } }),
      ),
    );
  });

  it('T-W4: maps every status badge and computes online duration (verdict 15)', () => {
    setupContainers([
      container({ id: 'c-on', status: 'ONLINE', connectedAt: '2026-10-14T10:00:00Z' }),
      container({
        id: 'c-ex',
        name: 'zag-worker-exited',
        status: 'EXITED',
        connectedAt: '2026-10-14T10:00:00Z',
        exitedAt: '2026-10-14T12:05:00Z',
        exitReason: 'OOMKilled',
      }),
      container({ id: 'c-fail', name: 'zag-worker-failed', status: 'FAILED', connectedAt: null }),
    ]);
    render(<CloudContainersPage />);

    expect(screen.getByText('在线')).toBeDefined();
    expect(screen.getByText('已退出')).toBeDefined();
    expect(screen.getByText('失败')).toBeDefined();
    // exitedAt - connectedAt = 2小时5分
    expect(screen.getByText('2小时5分')).toBeDefined();
    // 未回连 => '-'
    expect(screen.getAllByText('-').length).toBeGreaterThan(0);
  });

  it('T-W5: shows a control-plane offline banner (via contract field) while keeping degraded data', () => {
    setupContainers(
      [container({ containerKey: 'nixos-container', image: 'nixos:latest' })],
      { online: false, message: '控制面离线' },
    );
    render(<CloudContainersPage />);

    expect(screen.getByText(/控制面离线/)).toBeDefined();
    expect(screen.getByText('zag-worker-abc123')).toBeDefined();
    // 离线降级数据同样展示基础镜像字段
    expect(screen.getByText('nixos-container')).toBeDefined();
    expect(screen.getByText('nixos:latest')).toBeDefined();
  });

  it('T-W6: shows empty state with start guidance', () => {
    setupContainers([]);
    render(<CloudContainersPage />);

    expect(screen.getByText('暂无容器运行时实例')).toBeDefined();
    expect(screen.getByRole('button', { name: '启动' })).toBeDefined();
  });

  it('T-W6: renders an error state with retry instead of the empty state', () => {
    mocks.useQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: new Error('cloudContainers boom'),
      refetch: mocks.refetch,
    });
    render(<CloudContainersPage />);

    expect(screen.getByRole('alert').textContent).toContain('cloudContainers boom');
    expect(screen.queryByText('暂无容器运行时实例')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(mocks.refetch).toHaveBeenCalled();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it('T-W6: keeps degraded data (no full-page error) when a poll fails after data loaded', () => {
    mocks.useQuery.mockReturnValue({
      data: {
        adminCloudContainers: [container()],
        adminCloudContainerControlPlane: { online: true, message: null },
      },
      loading: false,
      error: new Error('poll failed'),
      refetch: mocks.refetch,
    });
    render(<CloudContainersPage />);

    expect(screen.getByText('zag-worker-abc123')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(mocks.toastError).toHaveBeenCalledWith('poll failed');
  });

  it('T-FW4: multi-selects workloads preserving chosen order and submits ids', async () => {
    setupData({
      containers: [],
      workloads: [workload('w1', 'load-a'), workload('w2', 'load-b')],
    });
    mocks.start.mockResolvedValue({});
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));

    const a = screen.getByRole('checkbox', { name: 'load-a' });
    const b = screen.getByRole('checkbox', { name: 'load-b' });
    // 默认不选
    expect(a).not.toBeChecked();
    expect(b).not.toBeChecked();

    fireEvent.click(b);
    fireEvent.click(a);
    expect(b).toBeChecked();
    expect(a).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));

    await waitFor(() =>
      expect(mocks.start).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            purpose: 'IDLE',
            workloads: [
              { workloadId: 'w2', params: {} },
              { workloadId: 'w1', params: {} },
            ],
          },
        }),
      ),
    );
  });

  it('T-ADM-WEB1/WEB2: 工作负载按 kind 分组，仅 standard 时不渲染 harness 标题', () => {
    setupData({
      containers: [],
      workloads: [
        workload('w1', 'Aspire', { workloadKind: 'STANDARD', dependsOnWorkloadIds: ['w2'] }),
        workload('w2', 'Docker', { workloadKind: 'STANDARD' }),
      ],
    });
    const { unmount } = render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));

    expect(screen.getByText('运行环境（standard）')).toBeDefined();
    expect(screen.queryByText('Harness（harness）')).toBeNull();
    expect(screen.queryByText('容器运行时实例（harness）')).toBeNull();
    unmount();
  });

  it('T-ADM-WEB1: 混合 kind 时两组标题均可见且项归属正确', () => {
    setupData({
      containers: [],
      workloads: [
        workload('w1', 'Docker', { workloadKind: 'STANDARD' }),
        workload('w2', 'OpenCode', { workloadKind: 'HARNESS', harnessType: 'opencode' }),
      ],
    });
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));

    expect(screen.getByText('运行环境（standard）')).toBeDefined();
    expect(screen.getByText('Harness（harness）')).toBeDefined();
    expect(screen.getByRole('checkbox', { name: 'Docker' })).toBeDefined();
    expect(screen.getByRole('checkbox', { name: 'OpenCode' })).toBeDefined();
  });

  it('T-FW4: closing the dialog without confirming does not start', () => {
    setupData({ containers: [], workloads: [workload('w1', 'load-a')] });
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'load-a' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('T-FW4: shows an empty hint when no workloads are available', () => {
    setupData({ containers: [], workloads: [] });
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    expect(screen.getByText('暂无可用工作负载')).toBeDefined();
  });

  it('T-FW4: surfaces a workloads load error with retry instead of an empty hint', () => {
    setupData({ containers: [], workloadsError: 'workloads boom' });
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    // 查询失败必须提示错误，而不是伪装成「暂无可用工作负载」（否则管理员会漏挂载）
    expect(screen.getByRole('alert').textContent).toContain('workloads boom');
    expect(screen.queryByText('暂无可用工作负载')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(mocks.refetch).toHaveBeenCalled();
  });

  it('T-FW4: shows a loading hint while the workloads query is in flight', () => {
    setupData({ containers: [], workloadsLoading: true });
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    expect(screen.getByText('加载中...')).toBeDefined();
    expect(screen.queryByText('暂无可用工作负载')).toBeNull();
  });

  it('T-FW4: caps workload selection at the contract limit (10)', () => {
    const many = Array.from({ length: 12 }, (_, i) => workload(`w${i}`, `load-${i}`));
    setupData({ containers: [], workloads: many });
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    for (let i = 0; i < 10; i += 1) {
      fireEvent.click(screen.getByRole('checkbox', { name: `load-${i}` }));
    }

    // 已达上限：未选项禁用且点击不生效，已选项仍可取消
    const extra = screen.getByRole('checkbox', { name: 'load-10' });
    expect(extra).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(extra);
    expect(extra).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'load-0' })).not.toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it('T-FW5: shows the initializing badge with the current workload name', () => {
    setupData({
      containers: [
        container({ status: 'INITIALIZING', connectedAt: null, currentWorkloadName: 'setup-node' }),
      ],
    });
    render(<CloudContainersPage />);

    expect(screen.getByText('初始化中')).toBeDefined();
    expect(screen.getByText('setup-node')).toBeDefined();
  });

  it('T-FW6: shows mounted workload names and a placeholder when none', () => {
    setupData({
      containers: [
        container({
          workloads: [workload('w1', 'setup-node'), workload('w2', 'install-deps')],
        }),
        container({ id: 'c2', name: 'zag-worker-two', workloads: [] }),
      ],
    });
    render(<CloudContainersPage />);

    expect(screen.getByText('setup-node')).toBeDefined();
    expect(screen.getByText('install-deps')).toBeDefined();
    expect(screen.getAllByText('-').length).toBeGreaterThanOrEqual(2);
  });

  it('T-FW7: opens the workload logs dialog showing snapshot and output without overflow', () => {
    setupData({
      containers: [container()],
      logs: [workloadLog()],
    });
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '工作负载日志 zag-worker-abc123' }));

    expect(screen.getByText('工作负载执行日志')).toBeDefined();
    // 记录列表：工作负载/阶段/状态
    expect(screen.getByText('setup-node')).toBeDefined();
    expect(screen.getByText('初始化')).toBeDefined();
    expect(screen.getByText('成功')).toBeDefined();

    // 选中项：脚本快照与输出日志
    const script = screen.getByText('echo "hello"');
    expect(script.className).toContain('whitespace-pre-wrap');
    expect(script.className).toContain('break-all');
    expect(script.scrollWidth - script.clientWidth).toBeLessThanOrEqual(1);
    expect(screen.getByText('hello')).toBeDefined();
  });

  it('T-FW7b: polls workload logs and shows a running record advancing to its terminal status', () => {
    setupData({
      containers: [container()],
      logs: [workloadLog({ id: 'l1', status: 'RUNNING', log: '', finishedAt: null })],
    });
    const { rerender } = render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '工作负载日志 zag-worker-abc123' }));
    expect(screen.getByText('执行中')).toBeDefined();
    // 执行记录查询带轮询间隔（PRD 功能点 5：执行中记录实时可刷新）
    expect(mocks.useQuery).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ pollInterval: 5000 }),
    );

    // 模拟下一次轮询返回终态：状态由「执行中」推进为「成功」，选中项不变
    setupData({
      containers: [container()],
      logs: [workloadLog({ id: 'l1', status: 'SUCCESS', log: 'done\n' })],
    });
    rerender(<CloudContainersPage />);

    expect(screen.getByText('成功')).toBeDefined();
    expect(screen.queryByText('执行中')).toBeNull();
    expect(screen.getByText('done')).toBeDefined();
  });

  it('T-FW7c: a refresh button refetches workload logs', () => {
    setupData({ containers: [container()], logs: [workloadLog()] });
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '工作负载日志 zag-worker-abc123' }));
    mocks.refetch.mockClear();

    fireEvent.click(screen.getByRole('button', { name: '刷新工作负载日志' }));
    expect(mocks.refetch).toHaveBeenCalled();
  });

  it('T-FW8: keeps the open logs dialog across a 10s polling refresh', () => {
    setupData({ containers: [container()], logs: [workloadLog()] });
    const { rerender } = render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '工作负载日志 zag-worker-abc123' }));
    expect(screen.getByText('工作负载执行日志')).toBeDefined();

    // 轮询刷新（loading=true 且已有 data）不得关闭用户正在操作的日志对话框
    mocks.useQuery.mockImplementation((doc: unknown) => {
      const source = String(doc);
      if (source.includes('AdminCloudContainerWorkloadLogs')) {
        return { data: { adminCloudContainerWorkloadLogs: [workloadLog()] }, loading: true };
      }
      if (source.includes('AdminCloudWorkloads')) return { data: undefined, loading: true };
      return {
        data: {
          adminCloudContainers: [container()],
          adminCloudContainerControlPlane: { online: true, message: null },
        },
        loading: true,
      };
    });
    rerender(<CloudContainersPage />);

    expect(screen.getByText('工作负载执行日志')).toBeDefined();
    expect(screen.getAllByText('zag-worker-abc123').length).toBeGreaterThanOrEqual(1);
  });

  it('T-FP5: expands the param form with defaults and submits params in workloads[]', async () => {
    setupData({
      containers: [],
      workloads: [
        workload('w1', 'node-env', {
          paramSchema: [
            { key: 'version', label: '版本', type: 'TEXT', options: [], defaultValue: '22' },
            {
              key: 'package_manager',
              label: '包管理器',
              type: 'MULTI_SELECT',
              options: ['npm', 'pnpm'],
              defaultValue: ['npm'],
            },
          ],
        }),
      ],
    });
    mocks.start.mockResolvedValue({});
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'node-env' }));

    expect((screen.getByLabelText('版本') as HTMLInputElement).value).toBe('22');
    expect(screen.getByRole('checkbox', { name: 'npm' })).toBeChecked();

    fireEvent.change(screen.getByLabelText('版本'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));

    await waitFor(() =>
      expect(mocks.start).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            purpose: 'IDLE',
            workloads: [
              {
                workloadId: 'w1',
                params: { version: '20', package_manager: ['npm'] },
              },
            ],
          },
        }),
      ),
    );
  });

  it('T-FP6: hints implicit dependencies and previews the init order', () => {
    setupData({
      containers: [],
      workloads: [
        workload('d1', 'Docker'),
        workload('d2', '.NET'),
        workload('d3', 'Aspire', { dependsOnWorkloadIds: ['d1', 'd2'] }),
      ],
    });
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Aspire' }));

    expect(screen.getByText('将自动初始化 Docker、.NET（默认参数）')).toBeDefined();
    expect(screen.getByText('初始化顺序预览')).toBeDefined();
  });

  it('T-FP10: keeps the open start dialog and its param input across a 10s poll', () => {
    const workloads = [
      workload('w1', 'node-env', {
        paramSchema: [{ key: 'version', label: '版本', type: 'TEXT', options: [], defaultValue: '22' }],
      }),
    ];
    setupData({ containers: [], workloads });
    const { rerender } = render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'node-env' }));
    fireEvent.change(screen.getByLabelText('版本'), { target: { value: '20' } });

    // 容器轮询刷新（loading=true 且已有 data）；工作负载查询不轮询，缓存仍在
    mocks.useQuery.mockImplementation((doc: unknown) => {
      const source = String(doc);
      if (source.includes('AdminCloudContainerWorkloadLogs')) {
        return { data: undefined, loading: true };
      }
      if (source.includes('AdminCloudWorkloads')) {
        return { data: { adminCloudWorkloads: workloads }, loading: true };
      }
      return { data: { adminCloudContainers: [], adminCloudContainerControlPlane: { online: true, message: null } }, loading: true };
    });
    rerender(<CloudContainersPage />);

    expect(screen.getByText('启动容器运行时实例')).toBeDefined();
    expect((screen.getByLabelText('版本') as HTMLInputElement).value).toBe('20');
  });

  it('T-CCT-PAGE1: pauses 10s polling while hidden and refetches once when visible again', () => {
    setupData({ containers: [container()] });
    render(<CloudContainersPage />);
    expect(mainQueryOptions()).toMatchObject({ pollInterval: 10000 });

    mocks.refetch.mockClear();
    setHidden(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(mainQueryOptions()).toMatchObject({ pollInterval: 0 });
    expect(mocks.refetch).not.toHaveBeenCalled();

    setHidden(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(mainQueryOptions()).toMatchObject({ pollInterval: 10000 });
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
  });

  it('T-CCT-PAGE2: dedupes refresh failure toasts, allows new errors and resets after success', () => {
    let mainState = {
      data: {
        adminCloudContainers: [container()],
        adminCloudContainerControlPlane: { online: true, message: null },
      },
      loading: false,
      error: new Error('poll failed') as Error | undefined,
      refetch: mocks.refetch,
    };
    mocks.useQuery.mockImplementation((doc: unknown) => {
      const source = String(doc);
      if (source.includes('AdminCloudContainerWorkloadLogs')) {
        return { data: { adminCloudContainerWorkloadLogs: [] }, loading: false, error: undefined, refetch: mocks.refetch };
      }
      if (source.includes('AdminCloudWorkloads')) {
        return { data: { adminCloudWorkloads: [] }, loading: false, error: undefined, refetch: mocks.refetch };
      }
      return mainState;
    });
    const { rerender } = render(<CloudContainersPage />);
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.toastError).toHaveBeenLastCalledWith('poll failed');
    expect(screen.getByText('zag-worker-abc123')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();

    // 同一错误跨轮询刷新（新 data 引用）不重复提示
    mainState = {
      ...mainState,
      data: {
        adminCloudContainers: [container()],
        adminCloudContainerControlPlane: { online: true, message: null },
      },
    };
    rerender(<CloudContainersPage />);
    expect(mocks.toastError).toHaveBeenCalledTimes(1);

    // 不同错误可提示
    mainState = { ...mainState, error: new Error('network down') };
    rerender(<CloudContainersPage />);
    expect(mocks.toastError).toHaveBeenCalledTimes(2);
    expect(mocks.toastError).toHaveBeenLastCalledWith('network down');

    // 成功刷新（error 清除）后重置节流
    mainState = { ...mainState, error: undefined };
    rerender(<CloudContainersPage />);
    mainState = { ...mainState, error: new Error('poll failed') };
    rerender(<CloudContainersPage />);
    expect(mocks.toastError).toHaveBeenCalledTimes(3);
    expect(mocks.toastError).toHaveBeenLastCalledWith('poll failed');
  });

  it('T-CCT-PAGE3: falls back to the generic refresh failure message when error.message is empty', () => {
    mocks.useQuery.mockReturnValue({
      data: {
        adminCloudContainers: [container()],
        adminCloudContainerControlPlane: { online: true, message: null },
      },
      loading: false,
      error: new Error('   '),
      refetch: mocks.refetch,
    });
    render(<CloudContainersPage />);
    expect(mocks.toastError).toHaveBeenCalledWith('数据刷新失败');
  });

  it('T-CCT-PAGE4: disables force destroy for terminal containers but keeps logs accessible', () => {
    setupData({
      containers: [
        container({ id: 'c-ex', name: 'exited-one', status: 'EXITED' }),
        container({ id: 'c-fail', name: 'failed-one', status: 'FAILED' }),
        container({ id: 'c-des', name: 'destroying-one', status: 'DESTROYING' }),
      ],
      logs: [workloadLog({ containerId: 'c-ex' })],
    });
    render(<CloudContainersPage />);

    for (const name of ['exited-one', 'failed-one', 'destroying-one']) {
      const button = screen.getByRole('button', { name: `强制销毁 ${name}` });
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(screen.queryByText('强制销毁容器运行时实例')).toBeNull();
    expect(mocks.destroy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '工作负载日志 exited-one' }));
    expect(screen.getByText('工作负载执行日志')).toBeDefined();
  });

  it('T-CCT-PAGE5: keeps force destroy available for all non-terminal statuses', async () => {
    mocks.destroy.mockResolvedValue({});
    for (const status of ['CREATING', 'CONNECTING', 'INITIALIZING', 'ONLINE'] as const) {
      setupData({ containers: [container({ status })] });
      const { unmount } = render(<CloudContainersPage />);
      const button = screen.getByRole('button', { name: '强制销毁 zag-worker-abc123' });
      expect(button).not.toBeDisabled();
      fireEvent.click(button);
      expect(screen.getByText('强制销毁容器运行时实例')).toBeDefined();
      fireEvent.click(screen.getByRole('button', { name: '强制销毁' }));
      await waitFor(() =>
        expect(mocks.destroy).toHaveBeenCalledWith(expect.objectContaining({ variables: { id: 'c1' } })),
      );
      mocks.destroy.mockClear();
      unmount();
    }
  });

  it('T-CCT-PAGE6: passes the latest container status into the logs dialog so polling stops on terminal status', () => {
    setupData({
      containers: [container({ status: 'ONLINE' })],
      logs: [workloadLog({ status: 'RUNNING' })],
    });
    const { rerender } = render(<CloudContainersPage />);
    fireEvent.click(screen.getByRole('button', { name: '工作负载日志 zag-worker-abc123' }));
    expect(logsQueryOptions()).toMatchObject({ pollInterval: 5000, skip: false });

    setupData({
      containers: [container({ status: 'EXITED', exitedAt: '2026-10-14T12:00:00Z' })],
      logs: [workloadLog({ status: 'RUNNING' })],
    });
    rerender(<CloudContainersPage />);
    expect(logsQueryOptions()).toMatchObject({ pollInterval: 0, skip: false });
  });

  it('T-CCT-PAGE7: closes the destroy confirmation and blocks submission when the container becomes terminal', () => {
    setupData({ containers: [container({ status: 'ONLINE' })] });
    const { rerender } = render(<CloudContainersPage />);
    fireEvent.click(screen.getByRole('button', { name: '强制销毁 zag-worker-abc123' }));
    expect(screen.getByText('强制销毁容器运行时实例')).toBeDefined();

    setupData({ containers: [container({ status: 'DESTROYING' })] });
    rerender(<CloudContainersPage />);
    expect(screen.queryByText('强制销毁容器运行时实例')).toBeNull();
    expect(mocks.destroy).not.toHaveBeenCalled();
  });

  it('T-CPSA-WEB1: HARNESS 用途展示为 Harness，其余用途文案保持现状', () => {
    setupContainers([
      container({ id: 'c-harness', name: 'zag-worker-harness', purpose: 'HARNESS' }),
      container({ id: 'c-idle', name: 'zag-worker-idle', purpose: 'IDLE' }),
      container({ id: 'c-admin', name: 'zag-worker-admin', purpose: 'ADMIN_TASK' }),
      container({ id: 'c-workflow', name: 'zag-worker-workflow', purpose: 'WORKFLOW' }),
      container({ id: 'c-session', name: 'zag-worker-session', purpose: 'SESSION' }),
    ]);
    render(<CloudContainersPage />);

    const harnessRow = screen.getByText('zag-worker-harness').closest('tr') as HTMLElement;
    expect(within(harnessRow).getByText('Harness')).toBeDefined();
    expect(within(harnessRow).queryByText('idle')).toBeNull();

    expect(
      within(screen.getByText('zag-worker-idle').closest('tr') as HTMLElement).getByText('idle'),
    ).toBeDefined();
    expect(
      within(screen.getByText('zag-worker-admin').closest('tr') as HTMLElement).getByText('后台任务'),
    ).toBeDefined();
    expect(
      within(screen.getByText('zag-worker-workflow').closest('tr') as HTMLElement).getByText('工作流'),
    ).toBeDefined();
    expect(
      within(screen.getByText('zag-worker-session').closest('tr') as HTMLElement).getByText('独立会话'),
    ).toBeDefined();
  });

  it('T-CPSA-WEB2: 控制面离线降级视图仍将 HARNESS 展示为 Harness 并保留离线提示', () => {
    setupContainers(
      [container({ id: 'c-harness', name: 'zag-worker-harness', purpose: 'HARNESS' })],
      { online: false, message: '控制面离线' },
    );
    render(<CloudContainersPage />);

    expect(screen.getByText(/控制面离线/)).toBeDefined();
    const harnessRow = screen.getByText('zag-worker-harness').closest('tr') as HTMLElement;
    expect(within(harnessRow).getByText('Harness')).toBeDefined();
    expect(within(harnessRow).queryByText('idle')).toBeNull();
  });


  it('T-AWCI-PAGE1: 表格展示基础镜像徽标与地址，历史空值回退 Ubuntu 语义、缺失地址显示 -', () => {
    setupData({
      containers: [
        container({
          id: 'c-nixos',
          name: 'zag-worker-nixos',
          containerKey: 'nixos-container',
          image: 'registry.example.com/zero-tools/worker-nixos:latest',
        }),
        container({ id: 'c-legacy', name: 'zag-worker-legacy', containerKey: null, image: null }),
        container({
          id: 'c-custom',
          name: 'zag-worker-custom',
          containerKey: 'custom-container',
          image: 'custom:v1',
        }),
      ],
      workloads: [
        workload('img-u', 'ubuntu-container', {
          workloadKind: 'CONTAINER',
          containerKey: 'ubuntu-container',
          containerImage: 'ubuntu:22.04',
          displayName: 'Ubuntu 22.04',
          initScript: null,
        }),
        workload('img-n', 'nixos-container', {
          workloadKind: 'CONTAINER',
          containerKey: 'nixos-container',
          containerImage: 'nixos:latest',
          displayName: 'NixOS',
          initScript: null,
        }),
      ],
    });
    render(<CloudContainersPage />);

    const nixosRow = screen.getByText('zag-worker-nixos').closest('tr') as HTMLElement;
    expect(within(nixosRow).getByText('NixOS')).toBeDefined();
    expect(within(nixosRow).getByText('nixos-container')).toBeDefined();
    expect(
      within(nixosRow).getByText('registry.example.com/zero-tools/worker-nixos:latest'),
    ).toBeDefined();

    const legacyRow = screen.getByText('zag-worker-legacy').closest('tr') as HTMLElement;
    expect(within(legacyRow).getByText('Ubuntu 22.04')).toBeDefined();
    expect(within(legacyRow).getByText('ubuntu-container')).toBeDefined();
    expect(within(legacyRow).getAllByText('-').length).toBeGreaterThanOrEqual(1);

    const customRow = screen.getByText('zag-worker-custom').closest('tr') as HTMLElement;
    expect(within(customRow).getByText('custom-container')).toBeDefined();
    expect(within(customRow).getByText('custom:v1')).toBeDefined();
  });

  it('T-AWCI-PAGE2: 有基础镜像目录时启动 mutation variables 携带所选 containerKey，且可切换镜像', async () => {
    setupData({
      containers: [],
      workloads: [
        workload('img-u', 'ubuntu-container', {
          workloadKind: 'CONTAINER',
          containerKey: 'ubuntu-container',
          containerImage: 'ubuntu:22.04',
          displayName: 'Ubuntu 22.04',
          initScript: null,
        }),
        workload('img-n', 'nixos-container', {
          workloadKind: 'CONTAINER',
          containerKey: 'nixos-container',
          containerImage: 'nixos:latest',
          displayName: 'NixOS',
          initScript: null,
        }),
        workload('w1', 'generic-load'),
      ],
    });
    mocks.start.mockResolvedValue({});
    render(<CloudContainersPage />);

    fireEvent.click(screen.getByRole('button', { name: '启动' }));
    expect(screen.getByLabelText('基础镜像').textContent).toContain('Ubuntu 22.04');
    // 切换基础镜像为 NixOS
    fireEvent.click(screen.getByLabelText('基础镜像'));
    const nixosOption = await screen.findByRole('option', { name: /NixOS/ });
    fireEvent.pointerDown(nixosOption, { pointerType: 'mouse' });
    fireEvent.click(nixosOption);
    expect(screen.getByLabelText('基础镜像').textContent).toContain('NixOS');
    fireEvent.click(screen.getByRole('checkbox', { name: 'generic-load' }));
    fireEvent.click(screen.getByRole('button', { name: '确认启动' }));

    await waitFor(() =>
      expect(mocks.start).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            purpose: 'IDLE',
            workloads: [{ workloadId: 'w1', params: {} }],
            containerKey: 'nixos-container',
          },
        }),
      ),
    );
  });

  it('T-AWCI-PAGE3: 容器刷新错误与销毁失败经共享错误映射为中文', async () => {
    setupData({
      containers: [container()],
      workloads: [],
    });
    mocks.destroy.mockRejectedValue(
      new Error('container image is not available: nixos-container'),
    );
    const { rerender } = render(<CloudContainersPage />);

    // 刷新错误映射
    mocks.useQuery.mockImplementation((doc: unknown) => {
      const source = String(doc);
      if (source.includes('AdminCloudContainerWorkloadLogs')) {
        return { data: { adminCloudContainerWorkloadLogs: [] }, loading: false };
      }
      if (source.includes('AdminCloudWorkloads')) {
        return { data: { adminCloudWorkloads: [] }, loading: false };
      }
      return {
        data: {
          adminCloudContainers: [container()],
          adminCloudContainerControlPlane: { online: true, message: null },
        },
        loading: false,
        error: new Error('workload cannot depend on multiple containers'),
        refetch: mocks.refetch,
      };
    });
    rerender(<CloudContainersPage />);
    expect(mocks.toastError).toHaveBeenCalledWith('工作负载不能同时依赖多个容器镜像');

    // 销毁失败映射
    mocks.useQuery.mockImplementation(() => ({
      data: {
        adminCloudContainers: [container()],
        adminCloudContainerControlPlane: { online: true, message: null },
      },
      loading: false,
      error: undefined,
      refetch: mocks.refetch,
    }));
    fireEvent.click(screen.getByRole('button', { name: '强制销毁 zag-worker-abc123' }));
    fireEvent.click(screen.getByRole('button', { name: '强制销毁' }));
    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith('容器镜像不可用：nixos-container'),
    );
  });

  it('T-AWCI-PAGE4: 初始加载错误经共享错误映射展示', () => {
    mocks.useQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: new Error('container key already exists'),
      refetch: mocks.refetch,
    });
    render(<CloudContainersPage />);
    expect(screen.getByRole('alert').textContent).toContain('镜像标识已存在');
  });
});
