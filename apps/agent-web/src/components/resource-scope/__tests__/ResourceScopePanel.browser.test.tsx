import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import {
  expectElementWithinViewport,
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';
import type { ResourceScopeData } from '@/graphql/workflow';
import ResourceScopePanel from '../ResourceScopePanel';
import ReleaseResourceScopeDialog from '../ReleaseResourceScopeDialog';
import WorkgroupArchiveDialog from '../../workgroup/WorkgroupArchiveDialog';

const mocks = vi.hoisted(() => ({
  release: vi.fn(async () => ({ data: {} })),
  retry: vi.fn(async () => ({ data: {} })),
  useQuery: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: (doc: { definitions?: Array<{ name?: { value?: string } }> }) => {
    const name = doc?.definitions?.[0]?.name?.value;
    if (name === 'ReleaseResourceScope') return [mocks.release];
    return [mocks.retry];
  },
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
}));

const LONG_TEXT = '超长无空格错误信息'.repeat(16) + 'x'.repeat(80);

function makeScope(overrides: Partial<ResourceScopeData> = {}): ResourceScopeData {
  return {
    id: 'scope-1',
    rootKind: 'WORKFLOW',
    rootId: 'wf-1',
    rootName: LONG_TEXT,
    controllerId: 'ctrl-1',
    isolationMode: 'SUB_WORKER',
    status: 'DEGRADED',
    degradeReason: LONG_TEXT,
    releaseError: null,
    activeSessionCount: 12,
    children: [
      { kind: 'WORKFLOW', id: 'wf-child', name: LONG_TEXT },
      { kind: 'WORKGROUP', id: 'wg-child', name: '子工作组' },
    ],
    gateways: [
      {
        id: 'gw-1',
        controllerId: 'ctrl-1',
        name: 'very-long-gateway-name-without-spaces-0123456789',
        port: 3000,
        status: 'active',
        createdAt: '',
        endpoint: `https://host.example/api/gateway/ctrl-1/${'long-path-segment-'.repeat(8)}/`,
        resourceScopeId: 'scope-1',
      },
    ],
    staleBindings: [
      {
        controllerId: 'ctrl-old',
        controllerName: '旧控制器超长名称'.repeat(4),
        status: 'RELEASE_FAILED',
        error: LONG_TEXT,
        recordedAt: '2026-12-14T00:00:00Z',
      },
      {
        controllerId: 'ctrl-old-2',
        controllerName: '旧控制器历史',
        status: 'RELEASED',
        error: null,
        recordedAt: '2026-12-13T00:00:00Z',
      },
    ],
    canRelease: true,
    canRetryRelease: true,
    resourceUnreleased: true,
    runtime: { cgroupV2: true, dockerProxy: false },
    releasedAt: null,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useQuery.mockReturnValue({
    data: { workgroupWorktrees: [], workgroupSharedWorktree: null },
    loading: false,
    error: undefined,
  });
});

describe('资源进程域与归档提醒 L2 真实浏览器（T-WFRS-WEB-B1）', () => {
  it('375px 资源面板：长文本换行、无横向溢出、按钮位于视口内', async () => {
    await setViewport({ width: 375, height: 812 });
    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <ResourceScopePanel rootKind="WORKFLOW" rootId="wf-1" scope={makeScope()} />
      </div>,
      { withToaster: false },
    );

    await expect.element(screen.getByTestId('resource-scope-panel')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    const releaseButton = screen.getByTestId('resource-scope-release-button');
    await expect.element(releaseButton).toBeVisible();
    expectElementWithinViewport(releaseButton.element() as HTMLElement);
    const retryStaleButton = screen.getByTestId('resource-scope-retry-stale-button');
    await expect.element(retryStaleButton).toBeVisible();
    expectElementWithinViewport(retryStaleButton.element() as HTMLElement);
  });

  it('375px drawer 变体：紧凑摘要与长文本展开明细无横向溢出、按钮在视口内、键盘 Enter/Space 切换', async () => {
    await setViewport({ width: 375, height: 812 });
    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <ResourceScopePanel variant="drawer" rootKind="WORKFLOW" rootId="wf-1" scope={makeScope()} />
      </div>,
      { withToaster: false },
    );

    const panel = screen.getByTestId('resource-scope-panel');
    await expect.element(panel).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expect(panel.element().innerHTML).not.toMatch(/text-\[(?:[1-9]|1[01])px\]/);

    const toggle = screen.getByTestId('resource-scope-details-toggle');
    await expect.element(toggle).toBeVisible();
    expect(toggle.element()).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('[data-testid="resource-scope-details"]')).toBeNull();
    expectNoHorizontalOverflow(document.documentElement);

    const releaseButton = screen.getByTestId('resource-scope-release-button');
    await expect.element(releaseButton).toBeVisible();
    expectElementWithinViewport(releaseButton.element() as HTMLElement);
    const retryStaleButton = screen.getByTestId('resource-scope-retry-stale-button');
    await expect.element(retryStaleButton).toBeVisible();
    expectElementWithinViewport(retryStaleButton.element() as HTMLElement);

    toggle.element().focus();
    expect(document.activeElement).toBe(toggle.element());
    await userEvent.keyboard('{Enter}');
    expect(toggle.element()).toHaveAttribute('aria-expanded', 'true');
    const details = screen.getByTestId('resource-scope-details');
    await expect.element(details).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(panel.element() as HTMLElement);
    expect(panel.element().querySelector('details')).toBeNull();
    expect(panel.element().innerHTML).not.toMatch(/text-\[(?:[1-9]|1[01])px\]/);
    await expect.element(screen.getByTestId('resource-scope-child-wf-child')).toBeVisible();
    await expect.element(screen.getByTestId('resource-scope-gateway-gw-1')).toBeVisible();
    expectElementWithinViewport(releaseButton.element() as HTMLElement);
    expectElementWithinViewport(retryStaleButton.element() as HTMLElement);

    toggle.element().focus();
    await userEvent.keyboard(' ');
    expect(toggle.element()).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('[data-testid="resource-scope-details"]')).toBeNull();
  });

  it('375px 工作流归档提醒弹窗：可操作且无横向溢出', async () => {
    await setViewport({ width: 375, height: 812 });
    const quickRelease = vi.fn();
    const onConfirm = vi.fn();
    await renderWithProviders(
      <ReleaseResourceScopeDialog
        open
        onOpenChange={vi.fn()}
        resourceName={LONG_TEXT}
        resourceUnreleased
        onReleaseResource={quickRelease}
        onConfirm={onConfirm}
      />,
      { withToaster: false },
    );

    await expect.element(page.getByTestId('archive-resource-unreleased-reminder')).toBeVisible();
    const dialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(dialog);

    const quick = page.getByTestId('archive-quick-release');
    const quickElement = quick.element() as HTMLElement;
    expectElementWithinViewport(quickElement);
    quickElement.focus();
    expect(document.activeElement).toBe(quickElement);
    await userEvent.keyboard('{Tab}');
    expect(dialog.contains(document.activeElement)).toBe(true);
    quickElement.focus();
    await userEvent.keyboard('{Enter}');
    expect(quickRelease).toHaveBeenCalledTimes(1);
  });

  it('375px 工作组归档提醒弹窗：提醒可见、可点击快捷释放且无横向溢出', async () => {
    await setViewport({ width: 375, height: 812 });
    const quickRelease = vi.fn();
    await renderWithProviders(
      <WorkgroupArchiveDialog
        open
        onOpenChange={vi.fn()}
        mode="archive"
        workgroupId="wg-1"
        workgroupName={LONG_TEXT}
        resourceUnreleased
        onReleaseResource={quickRelease}
        onConfirm={vi.fn()}
      />,
      { withToaster: false },
    );

    await expect.element(page.getByTestId('workgroup-archive-resource-reminder')).toBeVisible();
    const dialog = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
    expect(dialog).not.toBeNull();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(dialog);

    const quick = page.getByTestId('workgroup-archive-quick-release');
    const quickElement = quick.element() as HTMLElement;
    expectElementWithinViewport(quickElement);
    quickElement.focus();
    expect(document.activeElement).toBe(quickElement);
    await userEvent.keyboard('{Tab}');
    expect(dialog.contains(document.activeElement)).toBe(true);
    quickElement.focus();
    await userEvent.keyboard('{Enter}');
    expect(quickRelease).toHaveBeenCalledTimes(1);
  });
});
