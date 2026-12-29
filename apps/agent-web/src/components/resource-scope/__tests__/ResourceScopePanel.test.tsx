import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ResourceScopeData } from '@/graphql/workflow';

const mocks = vi.hoisted(() => ({
  release: vi.fn(),
  retry: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  mutationOptions: [] as Array<{ name: string; options?: Record<string, unknown> }>,
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: (
    doc: { definitions?: Array<{ name?: { value?: string } }> },
    options?: Record<string, unknown>,
  ) => {
    const name = doc?.definitions?.[0]?.name?.value ?? '';
    mocks.mutationOptions.push({ name, options });
    if (name === 'ReleaseResourceScope') return [mocks.release];
    return [mocks.retry];
  },
}));

vi.mock('sonner', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError },
}));

const { default: ResourceScopePanel } = await import('../ResourceScopePanel');

function makeScope(overrides: Partial<ResourceScopeData> = {}): ResourceScopeData {
  return {
    id: 'scope-1',
    rootKind: 'WORKFLOW',
    rootId: 'wf-1',
    rootName: '根流程',
    controllerId: 'ctrl-1',
    isolationMode: 'SUB_WORKER',
    status: 'ACTIVE',
    degradeReason: null,
    releaseError: null,
    activeSessionCount: 3,
    children: [{ kind: 'WORKGROUP', id: 'wg-child', name: '子工作组' }],
    gateways: [
      {
        id: 'gw-1',
        controllerId: 'ctrl-1',
        name: 'web',
        port: 3000,
        status: 'active',
        createdAt: '',
        endpoint: 'https://host.example/api/gateway/ctrl-1/web/',
        resourceScopeId: 'scope-1',
      },
    ],
    staleBindings: [],
    canRelease: true,
    canRetryRelease: false,
    resourceUnreleased: true,
    runtime: { cgroupV2: true, dockerProxy: false },
    releasedAt: null,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  };
}

function renderPanel(scope: ResourceScopeData | null, props: Partial<Parameters<typeof ResourceScopePanel>[0]> = {}) {
  return render(
    <MemoryRouter>
      <ResourceScopePanel rootKind="WORKFLOW" rootId="wf-1" scope={scope} {...props} />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mutationOptions.length = 0;
});

describe('ResourceScopePanel（T-WFRS-WEB5）', () => {
  it('无 scope 时不渲染（普通共享/旧数据不阻断）', () => {
    const { container } = renderPanel(null);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('resource-scope-panel')).not.toBeInTheDocument();
  });

  it('7 态均按状态矩阵展示文案与语义徽标', () => {
    const labels: Array<[ResourceScopeData['status'], string]> = [
      ['NONE', '未启用'],
      ['PROVISIONING', '创建中'],
      ['ACTIVE', '生效中'],
      ['DEGRADED', '已降级'],
      ['RELEASING', '释放中'],
      ['RELEASED', '已释放'],
      ['RELEASE_FAILED', '释放失败'],
    ];
    for (const [status, label] of labels) {
      const { unmount } = renderPanel(
        makeScope({ status, canRelease: status === 'ACTIVE' || status === 'DEGRADED' }),
      );
      const badge = screen.getByTestId('resource-scope-status-badge');
      expect(badge).toHaveTextContent(label);
      expect(badge).toHaveAttribute('data-status', status);
      unmount();
    }
  });

  it('展示活跃资源摘要、关联子流程与端口映射（地址来自服务端 endpoint）', () => {
    renderPanel(makeScope());

    expect(screen.getByTestId('resource-scope-active-sessions')).toHaveTextContent('3');
    expect(screen.getByTestId('resource-scope-children-count')).toHaveTextContent('1');
    expect(screen.getByTestId('resource-scope-gateways-count')).toHaveTextContent('1');
    expect(screen.getByTestId('resource-scope-child-wg-child')).toHaveTextContent('子工作组');
    expect(screen.getByRole('link', { name: '子工作组' })).toHaveAttribute(
      'href',
      '/workgroups/wg-child',
    );
    const gateway = screen.getByTestId('resource-scope-gateway-gw-1');
    expect(gateway).toHaveTextContent('web');
    expect(gateway).toHaveTextContent('端口 3000');
    expect(gateway).toHaveTextContent('https://host.example/api/gateway/ctrl-1/web/');
    expect(screen.getByTestId('resource-scope-unreleased-badge')).toHaveTextContent('资源未释放');
  });

  it('resourceUnreleased=false 不展示未释放徽标', () => {
    renderPanel(makeScope(), { resourceUnreleased: false });
    expect(screen.queryByTestId('resource-scope-unreleased-badge')).not.toBeInTheDocument();
  });

  it('DEGRADED 展示降级原因与仅回收平台侧资源提示', () => {
    renderPanel(
      makeScope({
        status: 'DEGRADED',
        degradeReason: '控制器不支持 cgroup v2',
        canRelease: true,
        canRetryRelease: false,
      }),
    );
    const reason = screen.getByTestId('resource-scope-degrade-reason');
    expect(reason).toHaveTextContent('当前控制器不支持进程域隔离，仅回收平台侧资源（会话 / 端口映射）');
    expect(reason).toHaveTextContent('控制器不支持 cgroup v2');
    expect(screen.getByTestId('resource-scope-release-button')).toBeInTheDocument();
  });

  it('RELEASE_FAILED 展示失败原因与「重试释放」，不展示「立即释放资源」', () => {
    renderPanel(
      makeScope({
        status: 'RELEASE_FAILED',
        releaseError: '控制器离线，清理超时',
        canRelease: false,
        canRetryRelease: true,
      }),
    );
    expect(screen.getByTestId('resource-scope-release-error')).toHaveTextContent(
      '释放失败：控制器离线，清理超时',
    );
    expect(screen.getByTestId('resource-scope-retry-button')).toBeInTheDocument();
    expect(screen.queryByTestId('resource-scope-release-button')).not.toBeInTheDocument();
  });

  it('ACTIVE/DEGRADED 有失败旧绑定时展示残留提示与「重试清理旧控制器残留」', () => {
    const scope = makeScope({
      status: 'ACTIVE',
      canRelease: true,
      canRetryRelease: true,
      staleBindings: [
        {
          controllerId: 'ctrl-old',
          controllerName: null,
          status: 'RELEASE_FAILED',
          error: '旧控制器离线',
          recordedAt: '2026-12-14T00:00:00Z',
        },
      ],
    });
    renderPanel(scope);

    const stale = screen.getByTestId('resource-scope-stale-bindings');
    expect(stale).toHaveTextContent('旧控制器残留进程域');
    expect(stale).toHaveTextContent('ctrl-old');
    expect(stale).toHaveTextContent('旧控制器离线');
    expect(screen.getByTestId('resource-scope-release-button')).toBeInTheDocument();
    expect(screen.getByTestId('resource-scope-retry-stale-button')).toHaveTextContent(
      '重试清理旧控制器残留',
    );
    expect(screen.queryByTestId('resource-scope-retry-button')).not.toBeInTheDocument();
  });

  it('成功旧绑定折叠展示历史', () => {
    renderPanel(
      makeScope({
        staleBindings: [
          {
            controllerId: 'ctrl-old',
            controllerName: '旧云容器',
            status: 'RELEASED',
            error: null,
            recordedAt: '2026-12-14T00:00:00Z',
          },
        ],
      }),
    );
    const history = screen.getByTestId('resource-scope-stale-history');
    expect(history).toHaveTextContent('已清理的旧控制器记录（1）');
    expect(history).toHaveTextContent('旧云容器');
  });

  it('点击立即释放调用 releaseResourceScope，mutation 返回最新状态即时收敛并回调 onScopeUpdated', async () => {
    const updated = makeScope({
      status: 'RELEASED',
      canRelease: false,
      canRetryRelease: false,
      resourceUnreleased: false,
      activeSessionCount: 0,
      children: [],
      gateways: [],
    });
    mocks.release.mockResolvedValue({ data: { releaseResourceScope: updated } });
    const onScopeUpdated = vi.fn();
    renderPanel(makeScope(), { onScopeUpdated });

    fireEvent.click(screen.getByTestId('resource-scope-release-button'));

    await waitFor(() =>
      expect(mocks.release).toHaveBeenCalledWith({
        variables: { rootKind: 'WORKFLOW', rootId: 'wf-1' },
      }),
    );
    await waitFor(() => expect(screen.getByTestId('resource-scope-status-badge')).toHaveTextContent('已释放'));
    expect(screen.queryByTestId('resource-scope-release-button')).not.toBeInTheDocument();
    expect(onScopeUpdated).toHaveBeenCalledWith(updated);
    expect(mocks.toastSuccess).toHaveBeenCalledWith('已提交资源释放');
  });

  it('点击重试清理旧控制器残留调用 retryReleaseResourceScope（不销毁当前域）', async () => {
    const updated = makeScope({
      status: 'ACTIVE',
      canRelease: true,
      canRetryRelease: false,
      staleBindings: [
        {
          controllerId: 'ctrl-old',
          controllerName: '旧主机',
          status: 'RELEASED',
          error: null,
          recordedAt: '2026-12-14T00:00:00Z',
        },
      ],
    });
    mocks.retry.mockResolvedValue({ data: { retryReleaseResourceScope: updated } });
    renderPanel(
      makeScope({
        status: 'ACTIVE',
        canRetryRelease: true,
        staleBindings: [
          {
            controllerId: 'ctrl-old',
            controllerName: '旧主机',
            status: 'RELEASE_FAILED',
            error: 'offline',
            recordedAt: '2026-12-14T00:00:00Z',
          },
        ],
      }),
    );

    fireEvent.click(screen.getByTestId('resource-scope-retry-stale-button'));
    await waitFor(() =>
      expect(mocks.retry).toHaveBeenCalledWith({
        variables: { rootKind: 'WORKFLOW', rootId: 'wf-1' },
      }),
    );
    await waitFor(() => expect(screen.getByTestId('resource-scope-status-badge')).toHaveTextContent('生效中'));
    expect(screen.queryByTestId('resource-scope-stale-bindings')).not.toBeInTheDocument();
    expect(screen.getByTestId('resource-scope-stale-history')).toHaveTextContent(
      '已清理的旧控制器记录（1）',
    );
  });

  it('操作失败就地提示并保留可重试按钮', async () => {
    mocks.release.mockRejectedValue(new Error('global workspace is read-only'));
    renderPanel(makeScope());

    fireEvent.click(screen.getByTestId('resource-scope-release-button'));
    expect(await screen.findByTestId('resource-scope-action-error')).toHaveTextContent(
      'global workspace is read-only',
    );
    expect(mocks.toastError).toHaveBeenCalledWith('global workspace is read-only');
    expect(screen.getByTestId('resource-scope-release-button')).toBeEnabled();
    expect(screen.getByTestId('resource-scope-panel')).toHaveTextContent('生效中');
  });
});

describe('ResourceScopePanel 列表/摘要缓存刷新配置（T-WFRS-WEB7/8）', () => {
  it('refetchQueries 透传到释放与重试 mutation，确保列表/归档摘要同步收敛', () => {
    const refetchQuery = { kind: 'Document', definitions: [] };
    renderPanel(makeScope(), {
      refetchQueries: [refetchQuery as never],
    });
    const options = mocks.mutationOptions.filter(
      (item) => item.name === 'ReleaseResourceScope' || item.name === 'RetryReleaseResourceScope',
    );
    expect(options).toHaveLength(2);
    for (const item of options) {
      expect(item.options?.refetchQueries).toEqual([refetchQuery]);
    }
  });
});

describe('ResourceScopePanel drawer 变体（T-WFNR-WEB1~3）', () => {
  const releasedBinding = {
    controllerId: 'ctrl-old',
    controllerName: '旧云容器',
    status: 'RELEASED' as const,
    error: null,
    recordedAt: '2026-12-14T00:00:00Z',
  };
  const failedBinding = {
    controllerId: 'ctrl-old',
    controllerName: null,
    status: 'RELEASE_FAILED' as const,
    error: '旧控制器离线',
    recordedAt: '2026-12-14T00:00:00Z',
  };

  function renderDrawerPanel(
    scope: ResourceScopeData | null,
    props: Partial<Parameters<typeof ResourceScopePanel>[0]> = {},
  ) {
    return renderPanel(scope, { variant: 'drawer', ...props });
  }

  it('full 为缺省变体：保留执行模式标签、常显子流程/端口映射与独立历史 details', () => {
    const { container } = renderPanel(makeScope({ staleBindings: [releasedBinding] }));
    const panel = screen.getByTestId('resource-scope-panel');
    expect(panel).toHaveTextContent('子工作隔离模式');
    expect(panel).toHaveTextContent('关联子流程');
    expect(panel).toHaveTextContent('端口映射');
    expect(screen.getByTestId('resource-scope-child-wg-child')).toBeInTheDocument();
    expect(screen.getByTestId('resource-scope-gateway-gw-1')).toBeInTheDocument();
    expect(container.querySelector('details[data-testid="resource-scope-stale-history"]')).not.toBeNull();
    expect(screen.queryByTestId('resource-scope-details-toggle')).not.toBeInTheDocument();
  });

  it('drawer 紧凑摘要保留计数与 tabular-nums，资源明细默认收起且点击展开全部低关注度分组', () => {
    renderDrawerPanel(makeScope({ staleBindings: [releasedBinding] }));
    const panel = screen.getByTestId('resource-scope-panel');
    expect(panel).toHaveTextContent('资源进程域');
    expect(panel).not.toHaveTextContent('子工作隔离模式');
    expect(screen.getByTestId('resource-scope-unreleased-badge')).toHaveTextContent('资源未释放');

    const sessions = screen.getByTestId('resource-scope-active-sessions');
    const children = screen.getByTestId('resource-scope-children-count');
    const gateways = screen.getByTestId('resource-scope-gateways-count');
    expect(sessions).toHaveTextContent('3');
    expect(children).toHaveTextContent('1');
    expect(gateways).toHaveTextContent('1');
    expect(sessions.className).toContain('tabular-nums');
    expect(children.className).toContain('tabular-nums');
    expect(gateways.className).toContain('tabular-nums');
    expect(sessions.closest('.grid')).toBeNull();

    const toggle = screen.getByTestId('resource-scope-details-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    const controlsId = toggle.getAttribute('aria-controls');
    expect(controlsId).toBeTruthy();
    expect(document.getElementById(controlsId!)).toBeNull();
    expect(screen.queryByTestId('resource-scope-details')).not.toBeInTheDocument();
    expect(screen.queryByTestId('resource-scope-child-wg-child')).not.toBeInTheDocument();
    expect(screen.queryByTestId('resource-scope-gateway-gw-1')).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const details = screen.getByTestId('resource-scope-details');
    expect(document.getElementById(controlsId!)).toBe(details);
    expect(details).toHaveTextContent('子工作隔离模式');
    expect(details).toHaveTextContent('为流程建立独立进程域');
    expect(within(details).getByTestId('resource-scope-child-wg-child')).toHaveTextContent('子工作组');
    expect(within(details).getByTestId('resource-scope-gateway-gw-1')).toHaveTextContent(
      'https://host.example/api/gateway/ctrl-1/web/',
    );
    expect(details).toHaveTextContent('已清理的旧控制器记录（1）');
    expect(details).toHaveTextContent('旧云容器');
    expect(panel.querySelector('details')).toBeNull();
    expect(panel.querySelector('[data-testid="resource-scope-stale-history"]')).toBeNull();
  });

  it('drawer 空子流程/空端口映射/空已清理历史不渲染对应分组标题', () => {
    renderDrawerPanel(makeScope({ children: [], gateways: [], staleBindings: [] }));
    fireEvent.click(screen.getByTestId('resource-scope-details-toggle'));
    const details = screen.getByTestId('resource-scope-details');
    expect(details).toHaveTextContent('子工作隔离模式');
    expect(within(details).queryByText('关联子流程')).not.toBeInTheDocument();
    expect(within(details).queryByText('端口映射')).not.toBeInTheDocument();
    expect(within(details).queryByText(/已清理的旧控制器记录/)).not.toBeInTheDocument();
  });

  it('drawer 默认收起时降级原因、释放失败原因、失败旧绑定与操作按钮仍常显', () => {
    const { unmount } = renderDrawerPanel(
      makeScope({
        status: 'DEGRADED',
        degradeReason: '控制器不支持 cgroup v2',
        canRelease: true,
        canRetryRelease: true,
        staleBindings: [failedBinding],
      }),
    );
    expect(screen.getByTestId('resource-scope-details-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('resource-scope-details')).not.toBeInTheDocument();
    expect(screen.getByTestId('resource-scope-degrade-reason')).toHaveTextContent(
      '控制器不支持 cgroup v2',
    );
    const stale = screen.getByTestId('resource-scope-stale-bindings');
    expect(stale).toHaveTextContent('ctrl-old');
    expect(stale).toHaveTextContent('旧控制器离线');
    expect(screen.getByTestId('resource-scope-release-button')).toBeInTheDocument();
    expect(screen.getByTestId('resource-scope-retry-stale-button')).toHaveTextContent(
      '重试清理旧控制器残留',
    );
    unmount();

    renderDrawerPanel(
      makeScope({
        status: 'RELEASE_FAILED',
        releaseError: '控制器离线，清理超时',
        canRelease: false,
        canRetryRelease: true,
      }),
    );
    expect(screen.queryByTestId('resource-scope-details')).not.toBeInTheDocument();
    expect(screen.getByTestId('resource-scope-release-error')).toHaveTextContent(
      '释放失败：控制器离线，清理超时',
    );
    expect(screen.getByTestId('resource-scope-retry-button')).toHaveTextContent('重试释放');
  });

  it('drawer 展开态在 scope prop 刷新/轮询 rerender 后不重置', () => {
    const { rerender } = renderPanel(makeScope(), { variant: 'drawer' });
    fireEvent.click(screen.getByTestId('resource-scope-details-toggle'));
    expect(screen.getByTestId('resource-scope-details')).toBeInTheDocument();

    rerender(
      <MemoryRouter>
        <ResourceScopePanel
          variant="drawer"
          rootKind="WORKFLOW"
          rootId="wf-1"
          scope={makeScope({ activeSessionCount: 9 })}
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('resource-scope-details-toggle')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('resource-scope-details')).toBeInTheDocument();
    expect(screen.getByTestId('resource-scope-active-sessions')).toHaveTextContent('9');
  });

  it('drawer 释放成功即时收敛、回调 onScopeUpdated 并透传 refetchQueries', async () => {
    const refetchQuery = { kind: 'Document', definitions: [] };
    const updated = makeScope({
      status: 'RELEASED',
      canRelease: false,
      canRetryRelease: false,
      resourceUnreleased: false,
      activeSessionCount: 0,
      children: [],
      gateways: [],
    });
    mocks.release.mockResolvedValue({ data: { releaseResourceScope: updated } });
    const onScopeUpdated = vi.fn();
    renderDrawerPanel(makeScope(), {
      onScopeUpdated,
      refetchQueries: [refetchQuery as never],
    });
    const options = mocks.mutationOptions.filter(
      (item) => item.name === 'ReleaseResourceScope' || item.name === 'RetryReleaseResourceScope',
    );
    expect(options).toHaveLength(2);
    for (const item of options) {
      expect(item.options?.refetchQueries).toEqual([refetchQuery]);
    }

    fireEvent.click(screen.getByTestId('resource-scope-release-button'));
    await waitFor(() =>
      expect(mocks.release).toHaveBeenCalledWith({
        variables: { rootKind: 'WORKFLOW', rootId: 'wf-1' },
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId('resource-scope-status-badge')).toHaveTextContent('已释放'),
    );
    expect(onScopeUpdated).toHaveBeenCalledWith(updated);
    expect(screen.queryByTestId('resource-scope-release-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('resource-scope-unreleased-badge')).not.toBeInTheDocument();
  });

  it('drawer 操作失败就地展示错误且不展开资源明细', async () => {
    mocks.release.mockRejectedValue(new Error('global workspace is read-only'));
    renderDrawerPanel(makeScope());
    fireEvent.click(screen.getByTestId('resource-scope-release-button'));
    expect(await screen.findByTestId('resource-scope-action-error')).toHaveTextContent(
      'global workspace is read-only',
    );
    expect(screen.getByTestId('resource-scope-details-toggle')).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('resource-scope-details')).not.toBeInTheDocument();
    expect(screen.getByTestId('resource-scope-release-button')).toBeEnabled();
  });

  it('drawer 无 scope 时同样返回空', () => {
    const { container } = renderDrawerPanel(null);
    expect(container).toBeEmptyDOMElement();
  });
});
