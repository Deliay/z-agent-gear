import { useEffect, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { PreviewTab, WorkbenchLayoutState } from '../../../../lib/workbench-layout';
import { createDefaultLayout } from '../../../../lib/workbench-layout';
import { TabContentHost } from '../TabContentHost';

const mountState = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));

vi.mock('../../preview/PreviewPane', () => ({
  PreviewTabContent: ({ tab, hidden, active }: { tab: PreviewTab; hidden?: boolean; active?: boolean }) => {
    useEffect(() => {
      mountState.mounts += 1;
      return () => {
        mountState.unmounts += 1;
      };
    }, []);
    return (
      <div data-testid={`content-${tab.id}`} data-hidden={hidden} data-active={active}>
        {tab.kind}
      </div>
    );
  },
}));

function HostHarness({
  layout,
  visiblePaneIds,
}: {
  layout: WorkbenchLayoutState;
  visiblePaneIds: string[];
}) {
  const [slots, setSlots] = useState<Record<string, HTMLElement | undefined>>({});
  return (
    <div>
      {layout.panes.map((pane) => (
        <div
          key={pane.id}
          data-testid={`slot-${pane.id}`}
          ref={(el) => {
            if (el) setSlots((prev) => (prev[pane.id] === el ? prev : { ...prev, [pane.id]: el }));
          }}
        />
      ))}
      <TabContentHost
        sessionId="s1"
        onAnnotation={vi.fn()}
        panes={layout.panes}
        slots={slots}
        visiblePaneIds={visiblePaneIds}
      />
    </div>
  );
}

describe('TabContentHost 单实例 Portal 内容宿主（F7）', () => {
  it('标签跨窗格移动 Portal 目标变化但组件实例不卸载；隐藏窗格保活', async () => {
    mountState.mounts = 0;
    mountState.unmounts = 0;
    let layout = createDefaultLayout();
    layout = {
      ...layout,
      panes: [
        { id: 'pane-1', tabs: [{ id: 'tab-file', kind: 'file', filePath: 'a.ts', pinned: true }], activeTabId: 'tab-file' },
        { id: 'pane-2', tabs: [], activeTabId: null },
      ],
      activePaneId: 'pane-1',
      previewSplit: { direction: 'horizontal', ratio: 0.5, firstPaneId: 'pane-1' },
    };
    const { rerender } = render(<HostHarness layout={layout} visiblePaneIds={['pane-1', 'pane-2']} />);
    expect(await screen.findByTestId('content-tab-file')).toBeInTheDocument();
    expect(screen.getByTestId('slot-pane-1').querySelector('[data-testid="content-tab-file"]')).toBeTruthy();
    expect(mountState.mounts).toBe(1);
    expect(screen.getByTestId('content-tab-file')).toHaveAttribute('data-hidden', 'false');
    expect(screen.getByTestId('content-tab-file')).toHaveAttribute('data-active', 'true');

    // 移动到另一窗格：Portal 目标变化，实例保持同一 DOM/挂载计数
    layout = {
      ...layout,
      panes: [
        { id: 'pane-1', tabs: [], activeTabId: null, explicitEmpty: true },
        { id: 'pane-2', tabs: [{ id: 'tab-file', kind: 'file', filePath: 'a.ts', pinned: true }], activeTabId: 'tab-file' },
      ],
      activePaneId: 'pane-2',
    };
    rerender(<HostHarness layout={layout} visiblePaneIds={['pane-1', 'pane-2']} />);
    expect(screen.getByTestId('slot-pane-2').querySelector('[data-testid="content-tab-file"]')).toBeTruthy();
    expect(mountState.mounts).toBe(1);
    expect(mountState.unmounts).toBe(0);

    // 折叠隐藏窗格：只切隐藏态不卸载
    rerender(<HostHarness layout={layout} visiblePaneIds={['pane-2']} />);
    expect(screen.getByTestId('content-tab-file')).toHaveAttribute('data-hidden', 'false');
    // panel pane-1 隐藏不包含内容；将可见集合限定为 pane-1 时，内容隐藏但实例仍在
    rerender(<HostHarness layout={layout} visiblePaneIds={['pane-1']} />);
    expect(screen.getByTestId('content-tab-file')).toHaveAttribute('data-hidden', 'true');
    expect(mountState.mounts).toBe(1);
    expect(mountState.unmounts).toBe(0);
  });

  it('关闭标签（从 panes 移除）才卸载实例', () => {
    mountState.mounts = 0;
    mountState.unmounts = 0;
    let layout = createDefaultLayout();
    layout = {
      ...layout,
      panes: [{ id: 'pane-1', tabs: [{ id: 'tab-git', kind: 'git' }], activeTabId: 'tab-git' }],
      activePaneId: 'pane-1',
    };
    const { rerender } = render(<HostHarness layout={layout} visiblePaneIds={['pane-1']} />);
    expect(screen.getByTestId('content-tab-git')).toBeInTheDocument();
    expect(mountState.mounts).toBe(1);
    layout = { ...layout, panes: [{ id: 'pane-1', tabs: [], activeTabId: null }] };
    rerender(<HostHarness layout={layout} visiblePaneIds={['pane-1']} />);
    expect(screen.queryByTestId('content-tab-git')).toBeNull();
    expect(mountState.unmounts).toBe(1);
  });
});
