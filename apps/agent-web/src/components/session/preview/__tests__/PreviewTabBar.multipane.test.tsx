import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { PreviewTabBar } from '../PreviewTabBar';
import type { PreviewTab } from '../../../../stores/preview';

const tabs: PreviewTab[] = [
  { id: 't1', kind: 'file', filePath: 'src/a.ts', pinned: true },
  { id: 't2', kind: 'git' } as PreviewTab,
];
const workspaceTabs: PreviewTab[] = [
  { id: 'term-1', kind: 'terminal', ptyId: 'p', title: '终端 1' },
];

describe('PreviewTabBar 多窗格扩展（F9）', () => {
  it('输出 paneId/tabId、右键菜单回调与拖拽数据，保留既有 testid', () => {
    const onContextMenu = vi.fn();
    const onDragStart = vi.fn();
    render(
      <PreviewTabBar
        tabs={tabs}
        activeTabId="t1"
        reviewStatuses={{}}
        onActivate={vi.fn()}
        onClose={vi.fn()}
        paneId="pane-2"
        onTabContextMenu={onContextMenu}
        onTabDragStart={onDragStart}
      />,
    );
    const first = screen.getAllByTestId('preview-tab')[0];
    expect(first).toHaveAttribute('data-pane-id', 'pane-2');
    expect(first).toHaveAttribute('data-tab-id', 't1');
    expect(first).toHaveAttribute('draggable', 'true');
    fireEvent.contextMenu(first, { clientX: 10, clientY: 20 });
    expect(onContextMenu).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }), expect.anything(), first);
    const dataTransfer = {
      data: '',
      effectAllowed: '',
      setData: vi.fn((_type: string, value: string) => {
        dataTransfer.data = value;
      }),
    };
    fireEvent.dragStart(first, { dataTransfer });
    expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', 't1');
    expect(onDragStart).toHaveBeenCalled();
  });

  it('alwaysRender 允许空窗格保留标签栏放置区', () => {
    render(
      <PreviewTabBar
        tabs={[]}
        activeTabId={null}
        reviewStatuses={{}}
        onActivate={vi.fn()}
        onClose={vi.fn()}
        paneId="pane-1"
        alwaysRender
      />,
    );
    expect(screen.getByTestId('preview-tab-bar')).toHaveAttribute('data-pane-id', 'pane-1');
    expect(screen.queryAllByTestId('preview-tab')).toHaveLength(0);
  });

  it('存在终端标签时渲染新建终端入口并保持既有上限提示', () => {
    render(
      <PreviewTabBar
        tabs={workspaceTabs}
        activeTabId="term-1"
        reviewStatuses={{}}
        onActivate={vi.fn()}
        onClose={vi.fn()}
        onNewTerminal={vi.fn()}
        paneId="pane-1"
      />,
    );
    expect(screen.getByTestId('preview-new-terminal')).toHaveAttribute('aria-label', '新建终端');
  });
});

describe('PreviewTabBar 未知标签类型兜底（P1-7）', () => {
  it('未知 kind 不因 filePath 缺失崩溃，显示未知标签与菜单 aria', () => {
    const unknownTab = { id: 'future-tab', kind: 'future-kind' } as unknown as PreviewTab;
    render(
      <PreviewTabBar
        tabs={[unknownTab]}
        activeTabId="future-tab"
        reviewStatuses={{}}
        onActivate={vi.fn()}
        onClose={vi.fn()}
        onTabContextMenu={vi.fn()}
      />,
    );
    expect(screen.getByText('未知标签（future-kind）')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /关闭未知标签/ })).toBeInTheDocument();
    expect(screen.getByTestId('preview-tab').querySelector('button')).toHaveAttribute('aria-haspopup', 'menu');
  });
});
