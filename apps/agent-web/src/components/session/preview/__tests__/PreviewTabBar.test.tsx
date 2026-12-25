// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { PreviewTabBar, REVIEW_STATUS_CLASSES } from '../PreviewTabBar';
import type { PreviewTab } from '../../../../stores/preview';

const tabs: PreviewTab[] = [
  { id: 't1', kind: 'file', filePath: 'src/a.ts', pinned: true },
  { id: 't2', kind: 'file', filePath: 'src/b.ts', pinned: false },
  { id: 't3', kind: 'review', reviewId: 'rev-1', reviewOrdinal: 1 },
];

describe('PreviewTabBar（T-TABBAR / 返工 A2 状态色）', () => {
  it('A2 四态色：data-review-status 逐态映射（PENDING warning / APPROVED success / REJECTED destructive / COMMENTED·CANCELLED muted）', () => {
    expect(REVIEW_STATUS_CLASSES.PENDING).toContain('warning');
    expect(REVIEW_STATUS_CLASSES.APPROVED).toContain('success');
    expect(REVIEW_STATUS_CLASSES.REJECTED).toContain('destructive');
    expect(REVIEW_STATUS_CLASSES.COMMENTED).toContain('muted');
    expect(REVIEW_STATUS_CLASSES.CANCELLED).toContain('italic');

    render(
      <PreviewTabBar
        tabs={tabs}
        activeTabId="t1"
        reviewStatuses={{ 'rev-1': 'APPROVED' }}
        onActivate={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('review-tab-status')).toHaveAttribute('data-review-status', 'APPROVED');
  });

  it('常开/共享预览标识与激活态', () => {
    render(
      <PreviewTabBar tabs={tabs} activeTabId="t2" reviewStatuses={{}} onActivate={vi.fn()} onClose={vi.fn()} />,
    );
    const items = screen.getAllByTestId('preview-tab');
    expect(items[0]).toHaveAttribute('data-active', 'false');
    expect(items[0].textContent).toContain('常开');
    expect(items[1]).toHaveAttribute('data-active', 'true');
    expect(items[1].textContent).toContain('预览');
    expect(items[2]).toHaveAttribute('data-tab-kind', 'review');
  });

  it('点击标签激活 / 关闭', () => {
    const onActivate = vi.fn();
    const onClose = vi.fn();
    render(<PreviewTabBar tabs={tabs} activeTabId="t1" reviewStatuses={{}} onActivate={onActivate} onClose={onClose} />);
    fireEvent.click(screen.getAllByTestId('preview-tab')[1].querySelector('button')!);
    expect(onActivate).toHaveBeenCalledWith('t2');
    fireEvent.click(screen.getAllByTestId('preview-tab-close')[1]);
    expect(onClose).toHaveBeenCalledWith('t2');
  });

  it('T-D04: 文件预览 Tab 与「变更审查」Review Tab 并存（Stitch 形态）', () => {
    render(
      <PreviewTabBar tabs={tabs} activeTabId="t1" reviewStatuses={{}} onActivate={vi.fn()} onClose={vi.fn()} />,
    );
    const items = screen.getAllByTestId('preview-tab');
    expect(items[0].textContent).toContain('a.ts');
    expect(items[0].textContent).toContain('常开');
    expect(items[1].textContent).toContain('预览');
    expect(items[2].textContent).toContain('变更审查 #1');
  });

  it('T-RXP-WEB3 多评审标签按稳定序号区分，关闭 #1 后 #2 仍为 #2', () => {
    const reviewTabs: PreviewTab[] = [
      { id: 'r1', kind: 'review', reviewId: 'rev-1', reviewOrdinal: 1 },
      { id: 'r2', kind: 'review', reviewId: 'rev-2', reviewOrdinal: 2 },
    ];
    const { rerender } = render(
      <PreviewTabBar tabs={reviewTabs} activeTabId="r1" reviewStatuses={{}} onActivate={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getAllByTestId('preview-tab')[0].textContent).toContain('变更审查 #1');
    expect(screen.getAllByTestId('preview-tab')[1].textContent).toContain('变更审查 #2');

    rerender(
      <PreviewTabBar tabs={reviewTabs.slice(1)} activeTabId="r2" reviewStatuses={{}} onActivate={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getAllByTestId('preview-tab')).toHaveLength(1);
    expect(screen.getAllByTestId('preview-tab')[0].textContent).toContain('变更审查 #2');
  });

  it('空标签不渲染', () => {
    render(<PreviewTabBar tabs={[]} activeTabId={null} reviewStatuses={{}} onActivate={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByTestId('preview-tab-bar')).toBeNull();
    cleanup();
  });

  it('终端 Tab 使用序号标题，关闭按钮 aria-label 带上文（可访问性返工）', () => {
    const terminalTabs: PreviewTab[] = [
      { id: 'term-1', kind: 'terminal', ptyId: 's:1', title: '终端 1' },
    ];
    render(
      <PreviewTabBar tabs={terminalTabs} activeTabId="term-1" reviewStatuses={{}} onActivate={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getByText('终端 1')).toBeTruthy();
    expect(screen.getByTestId('preview-tab-close')).toHaveAttribute('aria-label', '关闭终端 1');
  });

  it('新建终端入口仅在存在终端 Tab 时渲染，达到 2 个上限时 aria-disabled 且不回调', () => {
    const onNewTerminal = vi.fn();
    const terminalTabs: PreviewTab[] = [
      { id: 'term-1', kind: 'terminal', ptyId: 's:1', title: '终端 1' },
      { id: 'term-2', kind: 'terminal', ptyId: 's:2', title: '终端 2' },
    ];
    render(
      <PreviewTabBar
        tabs={terminalTabs}
        activeTabId="term-1"
        reviewStatuses={{}}
        onActivate={vi.fn()}
        onClose={vi.fn()}
        onNewTerminal={onNewTerminal}
        terminalLimitReached
      />,
    );
    const button = screen.getByTestId('preview-new-terminal');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('title', '当前会话最多同时开启 2 个终端');
    fireEvent.click(button);
    expect(onNewTerminal).not.toHaveBeenCalled();
  });

  it('未达上限时点击新建终端触发回调', () => {
    const onNewTerminal = vi.fn();
    const terminalTabs: PreviewTab[] = [{ id: 'term-1', kind: 'terminal', ptyId: 's:1', title: '终端 1' }];
    render(
      <PreviewTabBar
        tabs={terminalTabs}
        activeTabId="term-1"
        reviewStatuses={{}}
        onActivate={vi.fn()}
        onClose={vi.fn()}
        onNewTerminal={onNewTerminal}
      />,
    );
    fireEvent.click(screen.getByTestId('preview-new-terminal'));
    expect(onNewTerminal).toHaveBeenCalledTimes(1);
  });

  it('PR Tab 标签/图标/关闭无障碍名（单例）', () => {
    const prTabs: PreviewTab[] = [
      { id: 'term-1', kind: 'terminal', ptyId: 's:1', title: '终端 1' },
      { id: 'tab-pr', kind: 'pr' },
    ];
    render(
      <PreviewTabBar tabs={prTabs} activeTabId="term-1" reviewStatuses={{}} onActivate={vi.fn()} onClose={vi.fn()} />,
    );
    const items = screen.getAllByTestId('preview-tab');
    expect(items[1]).toHaveAttribute('data-tab-kind', 'pr');
    expect(items[1]).toHaveTextContent('PR');
    expect(items[1].querySelector('svg')).not.toBeNull();
    expect(screen.getAllByTestId('preview-tab-close')[1]).toHaveAttribute('aria-label', '关闭PR');
    expect(screen.queryByTestId('review-tab-status')).toBeNull();
  });

  it('无终端 Tab 时不渲染新建终端入口', () => {
    render(
      <PreviewTabBar tabs={tabs} activeTabId="t1" reviewStatuses={{}} onActivate={vi.fn()} onClose={vi.fn()} onNewTerminal={vi.fn()} />,
    );
    expect(screen.queryByTestId('preview-new-terminal')).toBeNull();
  });

  it('应用预览 Tab 展示「应用预览 · 网关名」与图标，关闭 aria-label 带上文', () => {
    const appTabs: PreviewTab[] = [
      { id: 'tab-app', kind: 'app', controllerId: 'ctrl-1', gatewayName: 'app-main', path: '/' },
    ];
    render(
      <PreviewTabBar tabs={appTabs} activeTabId="tab-app" reviewStatuses={{}} onActivate={vi.fn()} onClose={vi.fn()} />,
    );
    const item = screen.getByTestId('preview-tab');
    expect(item.getAttribute('data-tab-kind')).toBe('app');
    expect(item.textContent).toContain('应用预览 · app-main');
    expect(screen.getByTestId('preview-tab-close')).toHaveAttribute('aria-label', '关闭应用预览 · app-main');
  });

  it('应用预览未选择网关时展示「应用预览」', () => {
    const appTabs: PreviewTab[] = [
      { id: 'tab-app', kind: 'app', controllerId: 'ctrl-1', gatewayName: null, path: '/' },
    ];
    render(
      <PreviewTabBar tabs={appTabs} activeTabId="tab-app" reviewStatuses={{}} onActivate={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getByTestId('preview-tab').textContent).toContain('应用预览');
  });
});
