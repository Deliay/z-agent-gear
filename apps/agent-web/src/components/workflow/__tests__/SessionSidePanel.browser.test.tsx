import { describe, expect, it, vi } from 'vitest';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import SessionSidePanel from '../SessionSidePanel';

vi.mock('@/components/session/SessionView', () => ({
  default: ({ sessionId }: { sessionId: string }) => <div data-testid="mock-session-view">{sessionId}</div>,
}));

async function waitPanelLayout(expected: string) {
  await expect
    .poll(() => document.querySelector('[data-slot="sheet-header"]')?.getAttribute('data-layout'))
    .toBe(expected);
}

describe('SessionSidePanel 抽屉头容器适配（browser，T-SHC-B53~55）', () => {
  it('1280 桌面（Sheet 最大约 896px → compact）：保留文字独立页面打开入口，节点名截断无溢出', async () => {
    await setViewport({ width: 1280, height: 800 });
    const longName = '超长节点名称' + 'b'.repeat(120);
    const screen = await renderWithProviders(
      <SessionSidePanel
        sessionId="sess-123"
        nodeName={longName}
        nodeStatus="RUNNING"
        onClose={vi.fn()}
      />,
      { withToaster: false },
    );
    await waitPanelLayout('compact');
    const link = screen.getByTestId('session-side-panel-open');
    expect(link.element().getAttribute('href')).toBe('/sessions/sess-123');
    await expect.element(link).toHaveTextContent('独立页面打开');
    expect(link.element().getAttribute('aria-label')).toBeNull();
    const header = document.querySelector('[data-slot="sheet-header"]') as HTMLElement;
    const title = header.querySelector('[data-slot="sheet-title"]') as HTMLElement;
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
    expectNoHorizontalOverflow(header);
  });

  it('390 窄视口（narrow）：独立页面打开图标化并保留可访问名称/title/href，节点名不挤压', async () => {
    await setViewport({ width: 390, height: 844 });
    const longName = '超长节点名称' + 'c'.repeat(120);
    const screen = await renderWithProviders(
      <SessionSidePanel
        sessionId="sess-456"
        nodeName={longName}
        nodeStatus="RUNNING"
        onClose={vi.fn()}
      />,
      { withToaster: false },
    );
    await waitPanelLayout('narrow');
    const link = screen.getByTestId('session-side-panel-open');
    expect(link.element().getAttribute('href')).toBe('/sessions/sess-456');
    expect(link.element().getAttribute('aria-label')).toBe('独立页面打开');
    expect(link.element().getAttribute('title')).toBe('独立页面打开');
    expect(link.element().textContent).not.toContain('独立页面打开');
    await expect.element(screen.getByRole('link', { name: '独立页面打开' })).toBeVisible();
    const header = document.querySelector('[data-slot="sheet-header"]') as HTMLElement;
    const title = header.querySelector('[data-slot="sheet-title"]') as HTMLElement;
    expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
    expectNoHorizontalOverflow(header);
    expect(document.querySelector('[data-testid="mock-session-view"]')?.textContent).toBe('sess-456');
  });
});
