import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { Route, Routes } from 'react-router-dom';
import MainLayout from '../MainLayout';
import {
  renderWithProviders,
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
  expectNoDocumentVerticalScroll,
} from '@/test/browser';

const homeData = {
  homeOverview: {
    controllers: [],
    sessions: [],
    sessionTotalCount: 0,
    workspaces: [],
    workflowInstances: [],
    todos: [],
    unreadTodoCount: 0,
    needsYouCount: 0,
    sessionReviews: [],
  },
};

const queryState = vi.hoisted(() => ({
  data: undefined as typeof homeData | undefined,
  loading: false,
  error: undefined as Error | undefined,
}));

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({
      data: queryState.data,
      loading: queryState.loading,
      error: queryState.error,
      refetch: vi.fn(),
    }),
  };
});


const authState = vi.hoisted(() => ({
  loading: false,
  user: { id: 'u-1', name: 'tester' },
  token: 'token' as string | null,
}));

vi.mock('@/stores/auth', async () => {
  const actual = await vi.importActual<typeof import('@/stores/auth')>('@/stores/auth');
  return {
    ...actual,
    useAuth: () => ({
      loading: authState.loading,
      user: authState.user,
      token: authState.token,
      login: vi.fn(),
      logout: vi.fn(),
      setUser: vi.fn(),
    }),
  };
});

vi.mock('../../hooks/useUserEventStream', () => ({
  useUserEventStream: () => {},
}));

vi.mock('../../hooks/useNotificationPresence', () => ({
  useNotificationPresence: () => {},
}));

vi.mock('../../components/harness/HarnessLoginDialog', () => ({
  HarnessLoginDialog: () => null,
}));

vi.mock('../../components/command-palette/GlobalCommandPalette', () => ({
  default: () => null,
}));

function renderShell() {
  return renderWithProviders(
    <Routes>
      <Route element={<MainLayout />}>
        <Route
          index
          element={
            <div data-testid="page-content" style={{ height: 1600 }}>
              概览长内容
            </div>
          }
        />
      </Route>
    </Routes>,
    {
      initialEntries: ['/'],
      auth: { token: 'token', user: { id: 'u-1', name: 'tester' } },
    },
  );
}

describe('MainLayout（real Chromium 动态可用区外壳）', () => {
  beforeEach(() => {
    queryState.data = homeData;
    queryState.loading = false;
    queryState.error = undefined;
    authState.loading = false;
    authState.user = { id: 'u-1', name: 'tester' };
    authState.token = 'token';
  });

  it('移动端外壳消费有效视口帧，底栏落于帧内且触控高度 >= 44px，文档无纵向滚动', async () => {
    await setViewport('MOBILE');
    setAppViewportOverride({ heightPx: 640, offsetTopPx: 72 });
    await renderShell();
    await expect.element(page.getByTestId('page-content')).toBeVisible();

    expect(document.documentElement.classList.contains('app-shell-scroll-locked')).toBe(true);
    const shell = document.querySelector('.app-viewport-frame') as HTMLElement;
    expect(shell).not.toBeNull();
    expect(shell.getBoundingClientRect().top).toBeCloseTo(72, 0);
    expect(shell.getBoundingClientRect().height).toBeCloseTo(640, 0);
    expect(getComputedStyle(shell).overflowX).toBe('hidden');

    const bottomNav = document.querySelector('[data-testid="mobile-bottom-nav"]') as HTMLElement;
    expect(bottomNav).not.toBeNull();
    expectElementWithinAppViewport(bottomNav);
    for (const button of bottomNav.querySelectorAll('button')) {
      expect(button.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
      expectElementWithinAppViewport(button);
    }

    const main = document.getElementById('main-content') as HTMLElement;
    expect(getComputedStyle(main).overflowY).toBe('auto');
    expect(main.className).toContain('min-h-0');
    expectNoDocumentVerticalScroll();
    expectNoHorizontalOverflow(document.documentElement);

    setAppViewportOverride({ heightPx: 520, offsetTopPx: 40 });
    await expect.poll(() => shell.getBoundingClientRect().top).toBeCloseTo(40, 0);
    await expect.poll(() => shell.getBoundingClientRect().height).toBeCloseTo(520, 0);
    expectElementWithinAppViewport(bottomNav);
    expectNoHorizontalOverflow(document.documentElement);
  });
  it('桌面与平板视口外壳高度贴合动态可用区，三栏/导航轨/侧栏高度同步且无横向溢出', async () => {
    await setViewport('DESKTOP');
    setAppViewportOverride({ heightPx: 720, offsetTopPx: 0 });
    await renderShell();
    await expect.element(page.getByTestId('page-content')).toBeVisible();
    const grid = document.querySelector('.grid') as HTMLElement;
    expect(grid.className).toContain('h-app-viewport');
    expect(grid.getBoundingClientRect().height).toBeCloseTo(720, 0);
    const rail = document.querySelector('[data-testid="activity-rail"]') as HTMLElement;
    expect(rail.getBoundingClientRect().height).toBeCloseTo(720, 0);
    const main = document.getElementById('main-content') as HTMLElement;
    expect(getComputedStyle(main).overflowY).toBe('auto');
    expectNoDocumentVerticalScroll();
    expectNoHorizontalOverflow(document.documentElement);

    setAppViewportOverride({ heightPx: 640, offsetTopPx: 0 });
    await expect.poll(() => grid.getBoundingClientRect().height).toBeCloseTo(640, 0);
    await expect.poll(() => rail.getBoundingClientRect().height).toBeCloseTo(640, 0);

    await setViewport('TABLET');
    setAppViewportOverride({ heightPx: 1024, offsetTopPx: 0 });
    await expect.poll(() => grid.getBoundingClientRect().height).toBeCloseTo(1024, 0);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoDocumentVerticalScroll();
  });

  it('登录校验加载态与首页错误态使用动态视口高度并保持根滚动锁定', async () => {
    await setViewport('MOBILE');
    setAppViewportOverride({ heightPx: 600, offsetTopPx: 40 });
    authState.loading = true;
    queryState.data = homeData;
    queryState.loading = false;
    queryState.error = undefined;
    const loadingView = await renderShell();
    const spinner = document.querySelector('output[aria-label="加载中…"]') as HTMLElement | null;
    expect(spinner).not.toBeNull();
    expect(spinner!.className).toContain('h-app-viewport');
    expect(spinner!.className).toContain('min-h-app-viewport');
    expect(document.documentElement.classList.contains('app-shell-scroll-locked')).toBe(true);
    expectNoDocumentVerticalScroll();
    loadingView.unmount();

    authState.loading = false;
    queryState.loading = false;
    queryState.data = undefined;
    queryState.error = new Error('首页加载失败');
    const errorView = await renderShell();
    const alert = errorView.getByRole('alert');
    await expect.element(alert).toBeVisible();
    expect(alert.element().className).toContain('h-app-viewport');
    expect(errorView.getByRole('button', { name: '重试' })).toBeDefined();
    expectNoDocumentVerticalScroll();
    expectNoHorizontalOverflow(document.documentElement);
    expect(document.documentElement.classList.contains('app-shell-scroll-locked')).toBe(true);
  });
});
