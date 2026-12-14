import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  expectElementWithinViewport,
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';

const mocks = vi.hoisted(() => ({ useQuery: vi.fn() }));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
  useMutation: () => [vi.fn(), { loading: false }],
  useLazyQuery: () => [vi.fn(), { loading: false }],
  useApolloClient: () => ({ refetchQueries: vi.fn() }),
}));

const { default: WorkgroupsPanel } = await import('../WorkgroupsPanel');

const LONG_NAME = `超长工作组名称${'x'.repeat(120)}`;

function summary(overrides: Record<string, unknown> = {}) {
  return {
    id: 'wg-1',
    name: LONG_NAME,
    status: 'ACTIVE',
    createdAt: '2026-12-13T00:00:00.000Z',
    unreadForHuman: 12,
    memberCount: 8,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useQuery.mockImplementation(
    (_doc: unknown, options?: { variables?: { archived?: boolean } }) => ({
      data: {
        workgroupSummaries:
          options?.variables?.archived === true ? [summary({ id: 'wg-a', name: '已归档', status: 'ARCHIVED' })] : [summary()],
      },
      loading: false,
      error: undefined,
      refetch: vi.fn(),
    }),
  );
});

describe('WorkgroupsPanel 窄视口布局（T-WGSTB-WEB-B1）', () => {
  it('375px 下两行卡片 / 未读徽标不横向溢出，超长名称截断', async () => {
    await setViewport({ width: 375, height: 812 });

    const screen = await renderWithProviders(
      <div data-testid="sidebar-shell" className="w-[375px] max-w-full">
        <WorkgroupsPanel />
      </div>,
      { withToaster: false, initialEntries: ['/workgroups/wg-1'] },
    );

    await expect.element(screen.getByTestId('workgroup-link-wg-1')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(screen.getByTestId('sidebar-shell').element() as HTMLElement);

    // 未读徽标与成员数均在视口内
    expectElementWithinViewport(
      screen.getByTestId('workgroup-unread-wg-1').element() as HTMLElement,
    );
    expectElementWithinViewport(screen.getByText('8 名成员').element() as HTMLElement);

    // 超长名称使用 truncate（不撑破布局）
    const nameNode = screen.getByText(LONG_NAME).element() as HTMLElement;
    expect(nameNode.className).toContain('truncate');
    expectElementWithinViewport(nameNode);

    // 展开已归档段同样无溢出
    await screen.getByRole('button', { name: /已归档/ }).click();
    await expect.element(screen.getByTestId('sidebar-archived-workgroup-list')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });
});
