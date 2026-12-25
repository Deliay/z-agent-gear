import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import NeedsYouPage from '../NeedsYouPage';
import type { NeedsYouItemData } from '../../graphql/types';
import { resetWorkspaceStore, selectWorkspace, syncWorkspaceContext, getWorkspaceState } from '../../stores/workspace';

const state = vi.hoisted(() => ({
  hook: {
    items: [] as NeedsYouItemData[],
    totalCount: 0,
    truncated: false,
    partial: false,
    loading: false,
    error: null as Error | null,
    refetch: vi.fn().mockResolvedValue(undefined),
    removeItem: vi.fn(),
    markResolved: vi.fn(),
  },
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
  client: { resetStore: vi.fn().mockResolvedValue(undefined), cache: { evict: vi.fn(), gc: vi.fn() } },
}));

vi.mock('@apollo/client/react', () => ({
  useApolloClient: () => state.client,
}));

vi.mock('../../hooks/useNeedsYouInbox', () => ({
  useNeedsYouInbox: () => state.hook,
}));
vi.mock('sonner', () => ({ toast: state.toast }));
vi.mock('../../components/needs-you/PermissionCard', () => ({
  PermissionCard: ({ item, focused, removing, onResolved }: { item: NeedsYouItemData; focused?: boolean; removing?: boolean; onResolved: (key: string, info?: { alreadyResolved?: boolean }) => void }) => (
    <div id={`needs-you-card-${item.key}`} data-testid={`card-${item.key}`} data-focused={focused} data-removing={removing}>
      {item.title}
      <button type="button" onClick={() => onResolved(item.key)}>处理</button>
      <button type="button" onClick={() => onResolved(item.key, { alreadyResolved: true })}>已处理冲突</button>
    </div>
  ),
}));
vi.mock('../../components/needs-you/ElicitationCard', () => ({
  ElicitationCard: ({ item, focused, removing }: { item: NeedsYouItemData; focused?: boolean; removing?: boolean }) => (
    <div id={`needs-you-card-${item.key}`} data-testid={`card-${item.key}`} data-focused={focused} data-removing={removing}>{item.title}</div>
  ),
}));
vi.mock('../../components/needs-you/SessionReviewCard', () => ({
  SessionReviewCard: ({ item, focused, removing }: { item: NeedsYouItemData; focused?: boolean; removing?: boolean }) => (
    <div id={`needs-you-card-${item.key}`} data-testid={`card-${item.key}`} data-focused={focused} data-removing={removing}>{item.title}</div>
  ),
}));
vi.mock('../../components/needs-you/WorkflowHumanNodeCard', () => ({
  WorkflowHumanNodeCard: ({ item, focused, removing }: { item: NeedsYouItemData; focused?: boolean; removing?: boolean }) => (
    <div id={`needs-you-card-${item.key}`} data-testid={`card-${item.key}`} data-focused={focused} data-removing={removing}>{item.title}</div>
  ),
}));
vi.mock('../../components/needs-you/WorkgroupStalledCard', () => ({
  WorkgroupStalledCard: ({ item, focused, removing }: { item: NeedsYouItemData; focused?: boolean; removing?: boolean }) => (
    <div id={`needs-you-card-${item.key}`} data-testid={`card-${item.key}`} data-focused={focused} data-removing={removing}>{item.title}</div>
  ),
}));

const makeItem = (key: string, kind: NeedsYouItemData['kind'], title = key): NeedsYouItemData => ({
  key,
  kind,
  sourceId: 'src',
  title,
  subtitle: '上下文',
  route: '/sessions/s1',
  createdAt: '2026-12-25T00:00:00.000Z',
  expiresAt: null,
  sessionId: 's1',
  permission: kind === 'PERMISSION' ? { requestId: 'r', toolCall: null, options: [] } : null,
  elicitation: kind === 'ELICITATION' ? { requestId: 'r', mode: 'form', message: '问', requestedSchema: null, url: null } : null,
  review: kind === 'SESSION_REVIEW' ? { reviewId: 'r', files: [], summary: null } : null,
  workflowHumanNode:
    kind === 'WORKFLOW_HUMAN_NODE'
      ? { instanceId: 'i', nodeId: 'n', instanceName: 'W', nodeName: 'N', nodeStatus: 'READY', canReject: true, unavailableReason: null }
      : null,
  workgroupStalled:
    kind === 'WORKGROUP_STALLED'
      ? { workgroupId: 'g', workgroupName: 'G', memberId: 'm', memberSlug: 'dev' }
      : null,
});

const workspace = (id: string, name: string) => ({
  id,
  name,
  type: 'normal' as const,
  tenant: { id: 't', name: 'T', type: 'team' as const, memberCount: 2 },
  memberCount: 2,
  myRole: 'admin' as const,
  readOnly: false,
  createdAt: '',
  workflow: undefined,
});

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-probe">{location.search}</div>;
}

function pageElement(initialEntry = '/needs-you') {
  return (
    <MemoryRouter initialEntries={[initialEntry]}>
      <NeedsYouPage />
      <LocationProbe />
    </MemoryRouter>
  );
}

function renderPage(initialEntry = '/needs-you') {
  return render(pageElement(initialEntry));
}

describe('NeedsYouPage（F22）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    localStorage.clear();
    localStorage.setItem('auth_user', JSON.stringify({ id: 'u1', name: 'Tester' }));
    resetWorkspaceStore();
    syncWorkspaceContext({
      userId: 'u1',
      tenants: [{ tenant: { id: 't', name: 'T', type: 'team', memberCount: 2 }, role: 'admin' }],
      workspaces: [workspace('w1', '工作区一'), workspace('w2', '工作区二')],
    });
    selectWorkspace('w1');
    state.hook.items = [
      makeItem('permission:p1', 'PERMISSION', '权限待审批'),
      makeItem('review:r1', 'SESSION_REVIEW', '评审待处理'),
      makeItem('workflow:i:n', 'WORKFLOW_HUMAN_NODE', '人工节点'),
      makeItem('workgroup:g:dev', 'WORKGROUP_STALLED', '停滞成员'),
      makeItem('elicitation:e1', 'ELICITATION', '问询回复'),
    ];
    state.hook.totalCount = 5;
    state.hook.truncated = false;
    state.hook.partial = false;
    state.hook.loading = false;
    state.hook.error = null;
    state.hook.refetch.mockResolvedValue(undefined);
    state.client.resetStore.mockReset();
    state.client.resetStore.mockResolvedValue(undefined);
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: true,
        media: '',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
  });

  it('五类卡片同屏、计数、部分/截断提示与刷新按钮', () => {
    state.hook.partial = true;
    state.hook.truncated = true;
    renderPage();
    expect(screen.getByTestId('needs-you-page')).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-total-count')).toHaveTextContent('5 项');
    expect(screen.getByTestId('needs-you-partial-notice')).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-truncated-notice')).toHaveTextContent('仅显示前 5 条');
    expect(screen.getByTestId('needs-you-list').querySelectorAll('[data-testid^="card-"]')).toHaveLength(5);
    fireEvent.click(screen.getByTestId('needs-you-refresh'));
    expect(state.hook.refetch).toHaveBeenCalledTimes(1);
  });

  it('加载骨架、空态、错误重试', () => {
    state.hook.loading = true;
    renderPage();
    expect(screen.getByTestId('needs-you-loading')).toBeInTheDocument();
    cleanup();

    state.hook.loading = false;
    state.hook.items = [];
    state.hook.totalCount = 0;
    renderPage();
    expect(screen.getByTestId('needs-you-empty')).toHaveTextContent('暂无待处理');
    cleanup();

    state.hook.error = new Error('网络错误');
    renderPage();
    expect(screen.getByTestId('needs-you-error')).toHaveTextContent('网络错误');
    fireEvent.click(screen.getByTestId('needs-you-error').querySelector('button')!);
    expect(state.hook.refetch).toHaveBeenCalled();
  });

  it('深链 focus 命中聚焦高亮；未命中提示并聚焦首项；focus 缺失安全展示', async () => {
    renderPage('/needs-you?focus=review:r1');
    await waitFor(() => expect(screen.getByTestId('card-review:r1')).toHaveAttribute('data-focused', 'true'));
    expect(screen.queryByTestId('needs-you-focus-notice')).toBeNull();
    cleanup();

    renderPage('/needs-you?focus=missing:key');
    await waitFor(() => expect(screen.getByTestId('needs-you-focus-notice')).toHaveTextContent(
      '当前工作区未找到该待办（可能已处理、已过期或位于其他工作区）',
    ));
    expect(screen.getByTestId('card-permission:p1')).toHaveAttribute('data-focused', 'true');
  });

  it('深链指向可见其他工作区时自动切换并等待刷新后定位；不可见工作区不切换', async () => {
    state.hook.refetch.mockImplementation(async () => {
      expect(getWorkspaceState().current?.id).toBe('w2');
    });
    renderPage('/needs-you?focus=review:r1&workspaceId=w2');
    await waitFor(() => expect(getWorkspaceState().current?.id).toBe('w2'));
    await waitFor(() => expect(screen.getByTestId('card-review:r1')).toHaveAttribute('data-focused', 'true'));
    expect(state.hook.refetch).toHaveBeenCalled();
    expect(state.client.resetStore).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('location-probe')).toHaveTextContent('');
    cleanup();

    selectWorkspace('w1');
    state.hook.refetch.mockResolvedValue(undefined);
    state.client.resetStore.mockReset();
    state.client.resetStore.mockResolvedValue(undefined);
    renderPage('/needs-you?focus=review:r1&workspaceId=w3');
    await waitFor(() => expect(screen.getByTestId('needs-you-focus-notice')).toBeInTheDocument());
    expect(getWorkspaceState().current?.id).toBe('w1');
  });

  it('连续消解：成功即时移除、焦点移到下一条并播报；冲突按已消解并提示', async () => {
    renderPage('/needs-you?focus=permission:p1');
    await waitFor(() => expect(screen.getByTestId('card-permission:p1')).toHaveAttribute('data-focused', 'true'));
    fireEvent.click(screen.getByText('处理'));
    await waitFor(() => expect(state.hook.removeItem).toHaveBeenCalledWith('permission:p1'));
    expect(state.toast.success).toHaveBeenCalledWith('已处理');
    expect(screen.getByTestId('needs-you-announcement')).toHaveTextContent('已处理，已切换到下一条待办');
    await waitFor(() => expect(screen.getByTestId('card-review:r1')).toHaveAttribute('data-focused', 'true'));
    expect(screen.getByTestId('card-permission:p1')).toHaveAttribute('data-removing', 'false');

    fireEvent.click(screen.getByText('已处理冲突'));
    await waitFor(() =>
      expect(state.hook.removeItem).toHaveBeenCalledWith('permission:p1'),
    );
    expect(state.toast.info).toHaveBeenCalledWith('该待办已处理或已过期，已自动消解');
  });

  it('深链参数只消费一次并清理；消费后用户手动切换工作区不被拉回', async () => {
    renderPage('/needs-you?focus=review:r1&workspaceId=w2');
    await waitFor(() => expect(getWorkspaceState().current?.id).toBe('w2'));
    await waitFor(() => expect(screen.getByTestId('card-review:r1')).toHaveAttribute('data-focused', 'true'));
    await waitFor(() => expect(screen.getByTestId('location-probe')).toHaveTextContent(''));
    selectWorkspace('w1');
    await waitFor(() => expect(getWorkspaceState().current?.id).toBe('w1'));
    // 等若干渲染周期确认没有被拉回 w2
    await waitFor(() => expect(getWorkspaceState().current?.id).toBe('w1'));
    expect(screen.getByTestId('card-review:r1')).toHaveAttribute('data-focused', 'true');
  });

  it('不可见工作区分支先等待 loading/error 就绪，列表到达后再聚焦首项；不提前 finalize', async () => {
    state.hook.loading = true;
    state.hook.items = [];
    state.hook.totalCount = 0;
    const view = renderPage('/needs-you?focus=review:r1&workspaceId=w3');
    await waitFor(() => expect(screen.getByTestId('needs-you-loading')).toBeInTheDocument());
    expect(screen.queryByTestId('needs-you-focus-notice')).toBeNull();
    state.hook.loading = false;
    state.hook.items = [makeItem('permission:p1', 'PERMISSION', '首项'), makeItem('review:r1', 'SESSION_REVIEW', '待办')];
    state.hook.totalCount = 2;
    view.rerender(pageElement('/needs-you?focus=review:r1&workspaceId=w3'));
    await waitFor(() => expect(screen.getByTestId('needs-you-focus-notice')).toHaveTextContent('当前工作区未找到该待办'));
    expect(screen.getByTestId('card-permission:p1')).toHaveAttribute('data-focused', 'true');
  });

  it('轮询刷新 items 新数组不重复触发 scrollIntoView，仅 focusedKey 变化滚动', async () => {
    const scrollSpy = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollSpy });
    const view = renderPage('/needs-you?focus=review:r1');
    await waitFor(() => expect(screen.getByTestId('card-review:r1')).toHaveAttribute('data-focused', 'true'));
    await waitFor(() => expect(scrollSpy.mock.calls.length).toBeGreaterThanOrEqual(1));
    scrollSpy.mockClear();
    state.hook.items = state.hook.items.map((item) => ({ ...item }));
    view.rerender(pageElement('/needs-you?focus=review:r1'));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  it('最后一张消解后焦点落到列表容器（tabIndex=-1）', async () => {
    state.hook.items = [makeItem('permission:only', 'PERMISSION', '唯一待办')];
    state.hook.totalCount = 1;
    renderPage();
    fireEvent.click(screen.getByText('处理'));
    await waitFor(() => expect(state.hook.removeItem).toHaveBeenCalledWith('permission:only'));
    await waitFor(() => expect(screen.getByTestId('needs-you-list')).toHaveFocus());
    expect(screen.getByTestId('needs-you-list')).toHaveAttribute('tabindex', '-1');
  });


  it('深链切工作区期间隐藏旧工作区卡片，待重置/刷新完成后再展示并定位新工作区', async () => {
    let resolveRefetch!: () => void;
    state.hook.refetch.mockReturnValueOnce(new Promise<void>((resolve) => {
      resolveRefetch = resolve;
    }));
    renderPage('/needs-you?focus=review:r1&workspaceId=w2');
    await waitFor(() => expect(getWorkspaceState().current?.id).toBe('w2'));
    await waitFor(() => expect(screen.getByTestId('needs-you-loading')).toBeInTheDocument());
    expect(screen.queryByTestId('card-permission:p1')).toBeNull();
    expect(screen.queryByTestId('needs-you-list')).toBeNull();
    expect(state.client.resetStore).toHaveBeenCalledTimes(1);
    // 新工作区结果到达
    state.hook.items = [makeItem('review:r1', 'SESSION_REVIEW', '新工作区评审')];
    state.hook.totalCount = 1;
    resolveRefetch();
    await waitFor(() => expect(screen.getByTestId('card-review:r1')).toHaveAttribute('data-focused', 'true'));
    expect(screen.queryByTestId('card-permission:p1')).toBeNull();
    expect(screen.queryByTestId('needs-you-loading')).toBeNull();
  });

});
