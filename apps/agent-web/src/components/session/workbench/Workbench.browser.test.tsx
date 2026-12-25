import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import {
  expectNoHorizontalOverflow,
  setViewport,
  VIEWPORTS,
} from '@/test/browser';
import Workbench from './Workbench';
import { destroyPreviewStore, getPreviewStore } from '../../../stores/preview';

vi.mock('@/components/session/preview/PreviewPane', () => ({
  PreviewTabContent: ({ tab, hidden }: { tab: { id: string; kind: string }; hidden?: boolean }) => (
    <div
      data-testid={`browser-tab-${tab.id}`}
      data-hidden={hidden}
      className={hidden ? 'hidden' : 'h-full min-h-0 min-w-0 overflow-auto p-3 text-sm'}
    >
      {tab.kind} 内容
    </div>
  ),
}));

describe('Workbench 多窗格真实浏览器布局（F8）', () => {
  beforeEach(async () => {
    localStorage.clear();
    destroyPreviewStore('wb-browser');
    await setViewport(VIEWPORTS.DESKTOP_WIDE);
  });

  it('双窗格水平/上下拆分与预设切换在宽屏无横向溢出，窄屏折叠提示且拉宽恢复', async () => {
    const store = getPreviewStore('wb-browser');
    store.setFocusMode(false);
    store.openGit();
    store.openFile({ filePath: 'src/very/long/path/with/a/very/long/file-name-without-spaces-abcdefghijklmnopqrstuvwxyz.ts', pinned: true });
    render(
      <div className="h-[720px] w-full min-w-0">
        <Workbench sessionId="wb-browser" onAnnotation={vi.fn()} reviewStatuses={{}} />
      </div>,
    );
    await expect.element(page.getByTestId('preview-tab-bar')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    // 前端调试预设：右侧上下两个窗格，分隔条可见
    await page.getByTestId('workbench-preset-frontend').click();
    await expect.element(page.getByTestId('workbench-preview-separator')).toBeVisible();
    expect(document.querySelector('[data-testid="workbench-panes"]')?.getAttribute('data-split-direction')).toBe('vertical');
    expectNoHorizontalOverflow(document.documentElement);

    // Review 预设：水平三列，仍无溢出
    await page.getByTestId('workbench-preset-review').click();
    expect(document.querySelector('[data-testid="workbench-panes"]')?.getAttribute('data-split-direction')).toBe('horizontal');
    expectNoHorizontalOverflow(document.documentElement);

    // 缩放至 1100：折叠为单预览并提示布局保留
    await setViewport({ width: 1100, height: 800 });
    await expect.poll(() => document.querySelector('[data-testid="workbench"]')?.getAttribute('data-effective-mode')).toBe('single-preview');
    await expect.element(page.getByTestId('workbench-folded-hint')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    // 缩放至 800：单栏隐藏编排控件
    await setViewport(VIEWPORTS.TABLET);
    await expect.poll(() => document.querySelector('[data-testid="workbench"]')?.getAttribute('data-effective-mode')).toBe('single-column');
    expect(document.querySelector('[data-testid="workbench-presets"]')).toBeNull();
    expectNoHorizontalOverflow(document.documentElement);

    // 重新拉宽：恢复双窗格原布局
    await setViewport(VIEWPORTS.DESKTOP_WIDE);
    await expect.poll(() => document.querySelector('[data-testid="workbench"]')?.getAttribute('data-effective-mode')).toBe('full');
    expect(document.querySelector('[data-testid="workbench-folded-hint"]')).toBeNull();
    expect(document.querySelectorAll('[data-testid^="workbench-pane-pane-"]').length).toBe(2);
  });

  it('键盘可操作的右键菜单与分隔条，移动端视图不溢出', async () => {
    const store = getPreviewStore('wb-browser');
    store.setFocusMode(false);
    store.openGit();
    store.openFile({ filePath: 'src/a.ts', pinned: false });
    render(
      <div className="h-[720px] w-full min-w-0">
        <Workbench sessionId="wb-browser" onAnnotation={vi.fn()} reviewStatuses={{}} />
      </div>,
    );
    await expect.element(page.getByTestId('preview-tab').first()).toBeVisible();
    expect(document.querySelectorAll('[data-testid="preview-tab"]').length).toBe(2);
    await page.getByTestId('preview-tab').first().click({ button: 'right' });
    await expect.element(page.getByTestId('workbench-tab-context-menu')).toBeVisible();
    await userEvent.keyboard('{Escape}');

    await setViewport({ width: 360, height: 800 });
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('真实浏览器键盘菜单：Shift+F10 打开并聚焦首项、ArrowDown/Esc 关闭恢复焦点', async () => {
    const store = getPreviewStore('wb-browser');
    store.setFocusMode(false);
    store.openGit();
    render(
      <div className="h-[720px] w-full min-w-0">
        <Workbench sessionId="wb-browser" onAnnotation={vi.fn()} reviewStatuses={{}} />
      </div>,
    );
    await expect.element(page.getByTestId('preview-tab').first()).toBeVisible();
    const tabButton = document.querySelector('[data-testid="preview-tab"] button') as HTMLButtonElement;
    tabButton.focus();
    await userEvent.keyboard('{Shift>}{F10}{/Shift}');
    await expect.element(page.getByTestId('workbench-tab-context-menu')).toBeVisible();
    await expect.poll(() => document.activeElement?.getAttribute('data-testid')).toBe('workbench-context-split-right');
    await userEvent.keyboard('{ArrowDown}');
    await expect.poll(() => document.activeElement?.getAttribute('data-testid')).toBe('workbench-context-split-down');
    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByTestId('workbench-tab-context-menu')).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement === tabButton).toBe(true);
  });

});
