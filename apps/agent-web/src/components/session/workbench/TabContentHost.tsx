import { useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PreviewPaneState, PreviewTab } from '../../../lib/workbench-layout';
import { PreviewTabContent, type PreviewPaneProps } from '../preview/PreviewPane';

export interface TabContentSlot {
  paneId: string;
  element: HTMLElement;
}

export interface TabContentHostProps extends Omit<PreviewPaneProps, 'onAnnotation'> {
  onAnnotation: PreviewPaneProps['onAnnotation'];
  onUpdateAppPreview?: (patch: { gatewayName?: string | null; path?: string }) => void;
  onOpenPrDetails?: () => void;
  panes: PreviewPaneState[];
  /** paneId -> DOM 内容槽 */
  slots: Record<string, HTMLElement | undefined>;
  /** 当前生效投影中可见/展示的窗格 id 列表 */
  visiblePaneIds: string[];
}

/**
 * 单实例内容宿主注册表（提案 §5.1.4 / 实现方案 F7）。
 *
 * 每个标签的渲染节点只按 `tabId` 创建一次，通过 React Portal 挂载到当前所属窗格
 * 内容槽；跨窗格移动/拆分/预设/折叠只更新 Portal 目标与隐藏态，不卸载组件实例
 * （终端 PTY 与应用预览 iframe 连接不重建）。关闭标签才移除宿主节点并释放实例。
 */
export function TabContentHost({
  panes,
  slots,
  visiblePaneIds,
  hosted = false,
  ...contentProps
}: TabContentHostProps) {
  const visiblePaneSet = new Set(visiblePaneIds);
  const hostedFilter = Boolean(hosted);
  const [containers] = useState(() => new Map<string, HTMLDivElement>());
  const ensureContainer = (tabId: string): HTMLDivElement => {
    let container = containers.get(tabId);
    if (!container) {
      container = document.createElement('div');
      container.className = 'h-full min-h-0 w-full';
      container.dataset.tabContentContainer = tabId;
      containers.set(tabId, container);
    }
    return container;
  };

  const nodes: React.ReactNode[] = [];
  for (const pane of panes) {
    const paneVisible = visiblePaneSet.has(pane.id);
    for (const tab of pane.tabs) {
      if (hostedFilter && tab.kind !== 'review') continue;
      const hidden = !paneVisible || pane.activeTabId !== tab.id;
      nodes.push(
        createPortal(
          <TabContentContent
            key={tab.id}
            tab={tab}
            hidden={hidden}
            active={!hidden}
            hosted={hostedFilter}
            {...contentProps}
          />,
          ensureContainer(tab.id),
          tab.id,
        ),
      );
    }
  }

  // Portal 容器自身是稳定 DOM 容器：跨窗格/折叠只移动容器节点到当前窗格槽，
  // 不改变 Portal 目标（React 对 container 变化会重挂载，因此移动容器而非重建 Portal）。
  useLayoutEffect(() => {
    const activeIds = new Set<string>();
    for (const pane of panes) {
      const slot = slots[pane.id];
      for (const tab of pane.tabs) {
        if (hostedFilter && tab.kind !== 'review') continue;
        activeIds.add(tab.id);
        const container = containers.get(tab.id);
        if (!container) continue;
        container.dataset.paneId = pane.id;
        if (slot && container.parentElement !== slot) {
          slot.appendChild(container);
        }
      }
    }
    for (const [tabId, container] of Array.from(containers.entries())) {
      if (activeIds.has(tabId)) continue;
      container.remove();
      containers.delete(tabId);
    }
  }, [containers, hostedFilter, panes, slots]);

  return <>{nodes}</>;
}

function TabContentContent({
  tab,
  hidden,
  active,
  ...contentProps
}: Omit<TabContentHostProps, 'panes' | 'slots' | 'visiblePaneIds'> & {
  tab: PreviewTab;
  hidden: boolean;
  active: boolean;
}) {
  return <PreviewTabContent tab={tab} hidden={hidden} active={active} {...contentProps} />;
}
