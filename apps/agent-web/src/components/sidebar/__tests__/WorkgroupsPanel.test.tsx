import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GET_WORKGROUP_SUMMARIES } from '@/graphql/workgroup';

const { mockUseQuery } = vi.hoisted(() => ({ mockUseQuery: vi.fn() }));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn(), { loading: false }],
  useApolloClient: () => ({ refetchQueries: vi.fn() }),
}));

const { default: WorkgroupsPanel } = await import('../WorkgroupsPanel');

/** 汇总读模型最小响应形状（#763）：不含 members / messages 明细 */
function activeWorkgroup(overrides: Record<string, unknown> = {}) {
  return {
    id: 'wg-1',
    name: 'Alpha',
    status: 'ACTIVE',
    createdAt: '2026-11-29T00:00:00.000Z',
    unreadForHuman: 2,
    memberCount: 2,
    ...overrides,
  };
}

function archivedWorkgroup(overrides: Record<string, unknown> = {}) {
  return activeWorkgroup({
    id: 'wg-archived',
    name: '已归档组',
    status: 'ARCHIVED',
    unreadForHuman: 5,
    memberCount: 1,
    ...overrides,
  });
}

const refetchActive = vi.fn();
const refetchArchived = vi.fn();

interface QueryState {
  activeLoading?: boolean;
  activeError?: boolean;
  activeData?: unknown[];
  archivedLoading?: boolean;
  archivedError?: boolean;
  archivedData?: unknown[];
}

function installQueries(state: QueryState = {}) {
  mockUseQuery.mockImplementation(
    (_doc: unknown, options?: { variables?: { archived?: boolean }; skip?: boolean }) => {
      if (options?.variables?.archived === true) {
        if (options.skip) {
          return { data: undefined, loading: false, error: undefined, refetch: refetchArchived };
        }
        const archivedHasData =
          state.archivedData !== undefined || (!state.archivedLoading && !state.archivedError);
        return {
          data: archivedHasData
            ? { workgroupSummaries: state.archivedData ?? [archivedWorkgroup()] }
            : undefined,
          loading: state.archivedLoading ?? false,
          error: state.archivedError ? new Error('boom') : undefined,
          refetch: refetchArchived,
        };
      }
      const activeHasData =
        state.activeData !== undefined || (!state.activeLoading && !state.activeError);
      return {
        data: activeHasData
          ? { workgroupSummaries: state.activeData ?? [activeWorkgroup()] }
          : undefined,
        loading: state.activeLoading ?? false,
        error: state.activeError ? new Error('boom') : undefined,
        refetch: refetchActive,
      };
    },
  );
}

function renderPanel() {
  return render(
    <MemoryRouter initialEntries={['/workgroups/wg-1']}>
      <WorkgroupsPanel />
    </MemoryRouter>,
  );
}

function archivedToggle() {
  return screen.getByRole('button', { name: /已归档/ });
}

beforeEach(() => {
  vi.clearAllMocks();
  installQueries();
});

describe('WorkgroupsPanel 已归档折叠区（T-WGAR-WEB1~3）', () => {
  it('T-WGAR-WEB1: 默认收起、无计数、首屏只请求活跃列表（archived:false）', () => {
    renderPanel();

    expect(screen.getByTestId('workgroup-unread-wg-1')).toHaveTextContent('2');
    expect(screen.getByText('2 名成员')).toBeInTheDocument();

    expect(archivedToggle()).toHaveAttribute('aria-expanded', 'false');
    expect(archivedToggle()).not.toHaveTextContent(/\d/);
    expect(screen.queryByTestId('sidebar-archived-workgroup-list')).not.toBeInTheDocument();
    expect(screen.queryByText('已归档组')).not.toBeInTheDocument();

    const calls = mockUseQuery.mock.calls as Array<
      [unknown, { variables?: { archived?: boolean }; skip?: boolean }]
    >;
    expect(calls.some(([, options]) => options.variables?.archived === false)).toBe(true);
    const archivedCall = calls.find(([, options]) => options.variables?.archived === true);
    expect(archivedCall?.[1].skip).toBe(true);
  });

  it('T-WGAR-WEB2: 首次展开才加载归档，已归档条目置灰且不显示未读徽标', () => {
    renderPanel();

    fireEvent.click(archivedToggle());

    expect(archivedToggle()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('sidebar-archived-workgroup-list')).toBeInTheDocument();
    const archivedLink = screen.getByTestId('workgroup-link-wg-archived');
    expect(archivedLink).toHaveTextContent('已归档组');
    expect(archivedLink.className).toContain('opacity-60');
    expect(screen.queryByTestId('workgroup-unread-wg-archived')).not.toBeInTheDocument();

    const calls = mockUseQuery.mock.calls as Array<
      [unknown, { variables?: { archived?: boolean }; skip?: boolean }]
    >;
    expect(
      calls.some(
        ([, options]) => options.variables?.archived === true && options.skip === false,
      ),
    ).toBe(true);

    // 展开 / 收起不丢当前选中（活跃列表与路由选中态仍在）
    fireEvent.click(archivedToggle());
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByTestId('workgroup-link-wg-1')).toHaveAttribute('aria-current', 'page');

    // 收起后归档查询保持订阅（skip 不回退为 true），因此不会重复请求
    const lastArchivedCall = calls
      .filter(([, options]) => options.variables?.archived === true)
      .at(-1);
    expect(lastArchivedCall?.[1].skip).toBe(false);
  });

  it('T-WGAR-WEB3: 归档区就地展示加载中 / 失败重试 / 暂无归档三态', () => {
    installQueries({ archivedLoading: true });
    const { unmount } = renderPanel();
    fireEvent.click(archivedToggle());
    expect(screen.getByText('加载中…')).toBeInTheDocument();
    unmount();

    installQueries({ archivedError: true });
    const errorRender = renderPanel();
    fireEvent.click(archivedToggle());
    expect(screen.getByText('加载失败')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(refetchArchived).toHaveBeenCalledTimes(1);
    errorRender.unmount();

    installQueries({ archivedData: [] });
    renderPanel();
    fireEvent.click(archivedToggle());
    expect(screen.getByText('暂无归档')).toBeInTheDocument();
  });

  it('T-WGSTB-WEB3: 只发汇总查询、按 createdAt desc + id 稳定排序，不请求成员与消息明细', () => {
    installQueries({
      activeData: [
        activeWorkgroup({ id: 'wg-b', name: '较早', createdAt: '2026-11-01T00:00:00.000Z' }),
        activeWorkgroup({ id: 'wg-a', name: '较晚', createdAt: '2026-11-30T00:00:00.000Z' }),
        activeWorkgroup({
          id: 'wg-c',
          name: '同刻',
          createdAt: '2026-11-30T00:00:00.000Z',
          unreadForHuman: 0,
          memberCount: 3,
        }),
      ],
    });
    renderPanel();

    const list = screen.getByRole('list');
    const names = within(list)
      .getAllByText(/较晚|同刻|较早|Alpha/)
      .map((node) => node.textContent);
    // createdAt desc；同一时刻按 id asc 稳定排序
    expect(names).toEqual(['较晚', '同刻', '较早']);

    expect(screen.getByText('3 名成员')).toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-unread-wg-c')).not.toBeInTheDocument();

    const calls = mockUseQuery.mock.calls as Array<[unknown]>;
    // 只使用汇总查询，不再触碰全量 workgroups 查询
    expect(calls.every(([doc]) => doc === GET_WORKGROUP_SUMMARIES)).toBe(true);
    const operation = (GET_WORKGROUP_SUMMARIES.definitions.find(
      (definition) => definition.kind === 'OperationDefinition',
    ) as { selectionSet?: { selections?: Array<{ name?: { value?: string } }> } } | undefined)
      ?.selectionSet?.selections?.[0];
    expect(operation?.name?.value).toBe('workgroupSummaries');
  });

  it('T-WGSTB-WEB3b: 已有数据时刷新失败保留列表，就地展示重试（活跃段与归档段）', () => {
    installQueries({
      activeError: true,
      activeData: [activeWorkgroup()],
      archivedError: true,
      archivedData: [archivedWorkgroup()],
    });
    renderPanel();

    // 活跃段：不清空已有条目
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByTestId('workgroup-active-refresh-error')).toHaveTextContent('刷新失败');
    fireEvent.click(within(screen.getByTestId('workgroup-active-refresh-error')).getByRole('button', { name: '重试' }));
    expect(refetchActive).toHaveBeenCalledTimes(1);

    // 归档段：首次展开后同样保留列表
    fireEvent.click(archivedToggle());
    expect(screen.getByTestId('sidebar-archived-workgroup-list')).toBeInTheDocument();
    expect(screen.getByTestId('workgroup-archived-refresh-error')).toHaveTextContent('刷新失败');
    fireEvent.click(
      within(screen.getByTestId('workgroup-archived-refresh-error')).getByRole('button', {
        name: '重试',
      }),
    );
    expect(refetchArchived).toHaveBeenCalledTimes(1);
  });
});
