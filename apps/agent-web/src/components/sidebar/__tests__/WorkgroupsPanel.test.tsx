import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { mockUseQuery } = vi.hoisted(() => ({ mockUseQuery: vi.fn() }));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [vi.fn(), { loading: false }],
  useApolloClient: () => ({ refetchQueries: vi.fn() }),
}));

const { default: WorkgroupsPanel } = await import('../WorkgroupsPanel');

function activeWorkgroup(overrides: Record<string, unknown> = {}) {
  return {
    id: 'wg-1',
    name: 'Alpha',
    status: 'ACTIVE',
    controllerId: 'c-1',
    workspaceId: 'w-1',
    createdAt: '2026-11-29T00:00:00.000Z',
    unreadForHuman: 2,
    members: [
      { id: 'm1', slug: 'orchestrator', kind: 'ORCHESTRATOR' },
      { id: 'm2', slug: 'dev', kind: 'MEMBER' },
      { id: 'm3', slug: 'human', kind: 'HUMAN' },
    ],
    messages: [],
    ...overrides,
  };
}

function archivedWorkgroup(overrides: Record<string, unknown> = {}) {
  return activeWorkgroup({
    id: 'wg-archived',
    name: '已归档组',
    status: 'ARCHIVED',
    unreadForHuman: 5,
    members: [
      { id: 'a1', slug: 'orchestrator', kind: 'ORCHESTRATOR' },
      { id: 'a2', slug: 'human', kind: 'HUMAN' },
    ],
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
        return {
          data:
            state.archivedLoading || state.archivedError
              ? undefined
              : { workgroups: state.archivedData ?? [archivedWorkgroup()] },
          loading: state.archivedLoading ?? false,
          error: state.archivedError ? new Error('boom') : undefined,
          refetch: refetchArchived,
        };
      }
      return {
        data:
          state.activeLoading || state.activeError
            ? undefined
            : { workgroups: state.activeData ?? [activeWorkgroup()] },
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
});
