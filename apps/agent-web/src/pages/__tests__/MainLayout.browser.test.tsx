import { describe, expect, it, vi } from 'vitest';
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

vi.mock('@apollo/client/react', async () => {
  const actual = await vi.importActual<typeof import('@apollo/client/react')>('@apollo/client/react');
  return {
    ...actual,
    useQuery: () => ({ data: homeData, loading: false, error: undefined, refetch: vi.fn() }),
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
});
