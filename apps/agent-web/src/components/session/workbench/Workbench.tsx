import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Columns2, LayoutPanelLeft, Rows2, X } from 'lucide-react';
import {
  projectEffectiveLayout,
  ROOT_RATIO_DEFAULT,
  PREVIEW_SPLIT_RATIO_DEFAULT,
  type PaneId,
  type PresetId,
  type PreviewPaneState,
  type PreviewTab,
} from '../../../lib/workbench-layout';
import { usePreviewStore } from '../../../stores/preview';
import type { PreviewPaneProps } from '../preview/PreviewPane';
import { PreviewTabBar } from '../preview/PreviewTabBar';
import { TabContentHost } from './TabContentHost';

export interface WorkbenchProps extends PreviewPaneProps {
  userId?: string;
  /** 对话区节点（根布局中与预览区并排/上下拆分） */
  chat?: ReactNode;
  /** 预设应用后的会话级副作用（如打开缺失的 Git/应用预览标签） */
  onApplyPreset?: (presetId: PresetId) => void;
}

const PRESET_LABELS: Array<{ id: PresetId; label: string }> = [
  { id: 'coding', label: '编码' },
  { id: 'frontend', label: '前端调试' },
  { id: 'review', label: 'Review' },
  { id: 'focus', label: '专注对话' },
];

interface ContextMenuState {
  tab: PreviewTab;
  paneId: PaneId;
  x: number;
  y: number;
  returnFocus: HTMLElement | null;
}

function useViewportWidth(): number {
  const [width, setWidth] = useState(() =>
    typeof window === 'undefined' ? 1440 : window.innerWidth,
  );
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const update = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        setWidth(window.innerWidth);
      }, 40);
    };
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      if (timer) clearTimeout(timer);
    };
  }, []);
  return width;
}

function tabsConflict(tab: PreviewTab, pane: PreviewPaneState): boolean {
  return pane.tabs.some(
    (item) =>
      (item.kind === 'git' && tab.kind === 'git') ||
      (item.kind === 'pr' && tab.kind === 'pr') ||
      (item.kind === 'app' && tab.kind === 'app') ||
      (item.kind === 'review' && tab.kind === 'review' && item.reviewId === tab.reviewId) ||
      (item.kind === 'file' && tab.kind === 'file' && item.pinned === tab.pinned && tab.pinned && item.filePath === tab.filePath),
  );
}

/**
 * 多窗格工作台视图（提案 §5.1 / 实现方案 F8）：
 * - 桌面宽屏渲染 1~2 个预览窗格（水平三列 / 右侧上下）；
 * - 标签拖拽跨窗格移动、右键菜单拆分/移动/关闭、预设模板；
 * - role=separator 分隔条鼠标拖拽 + 键盘调整（±5%、Home/End、Enter 重置）；
 * - 1024/768 断点无损折叠提示与紧凑窗格切换；
 * - 内容由 TabContentHost 单实例 Portal 承载，保活终端/应用预览。
 */
export default function Workbench({
  sessionId,
  userId,
  chat: _chat,
  onApplyPreset,
  ...previewProps
}: WorkbenchProps) {
  const store = usePreviewStore(sessionId, userId);
  const snapshot = store;
  const hosted = Boolean(previewProps.hosted);
  const viewportWidth = useViewportWidth();
  const displayPanes = useMemo<PreviewPaneState[]>(() => {
    if (!hosted) return snapshot.panes;
    const filtered: PreviewPaneState[] = [];
    for (const pane of snapshot.panes) {
      const tabs = pane.tabs.filter((tab) => tab.kind === 'review');
      if (tabs.length === 0) continue;
      const activeTabId = tabs.some((tab) => tab.id === pane.activeTabId)
        ? pane.activeTabId
        : tabs[tabs.length - 1].id;
      filtered.push({ ...pane, tabs, activeTabId, explicitEmpty: undefined });
    }
    return filtered;
  }, [hosted, snapshot.panes]);
  const viewLayout = useMemo(
    () => ({
      ...snapshot,
      panes: displayPanes,
      activePaneId: displayPanes.some((pane) => pane.id === snapshot.activePaneId)
        ? snapshot.activePaneId
        : displayPanes[0]?.id ?? null,
      previewSplit: displayPanes.length > 1 ? snapshot.previewSplit : null,
    }),
    [displayPanes, snapshot],
  );
  const effective = useMemo(
    () => projectEffectiveLayout(viewLayout, viewportWidth),
    [viewLayout, viewportWidth],
  );

  const [slots, setSlots] = useState<Record<string, HTMLElement | undefined>>({});
  const registerSlot = useCallback((paneId: PaneId, element: HTMLDivElement | null) => {
    if (!element) return;
    setSlots((prev) => (prev[paneId] === element ? prev : { ...prev, [paneId]: element }));
  }, []);

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dragOverPaneId, setDragOverPaneId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const previewRootRef = useRef<HTMLDivElement | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice(null);
    }, 3000);
  }, []);
  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, []);

  const closeContextMenu = useCallback((restoreFocus = false) => {
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    setContextMenu(null);
    if (restoreFocus && target && typeof document !== 'undefined' && document.contains(target)) {
      target.focus?.();
    }
  }, []);

  // 右键菜单点击外部/Esc 关闭；打开后聚焦首个菜单项（键盘可操作）
  useEffect(() => {
    if (!contextMenu) return;
    const first = contextMenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
    first?.focus();
    const onMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-testid="workbench-tab-context-menu"]')) return;
      closeContextMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeContextMenu(true);
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [closeContextMenu, contextMenu]);

  const visiblePaneIds = useMemo(
    () => new Set(effective.panes.map((pane) => pane.id)),
    [effective.panes],
  );

  const terminalCount = displayPanes.flatMap((pane) => pane.tabs).filter((tab) => tab.kind === 'terminal').length;

  const openContextMenu = useCallback((paneId: PaneId, tab: PreviewTab, x: number, y: number, anchor?: HTMLElement | null) => {
    const returnFocus = anchor ?? (typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null);
    returnFocusRef.current = returnFocus;
    setContextMenu({
      tab,
      paneId,
      x: Math.max(0, Math.min(x, window.innerWidth - 220)),
      y: Math.max(0, Math.min(y, window.innerHeight - 200)),
      returnFocus,
    });
  }, []);

  const applyPresetFromWorkbench = (presetId: PresetId) => {
    // 有会话级回调时由 SessionView 单点执行 applyPreset + 副作用，避免重复套用导致 activePane 漂移
    if (onApplyPreset) {
      onApplyPreset(presetId);
      return;
    }
    store.applyPreset(presetId);
  };

  const handleMoveFromContext = () => {
    if (!contextMenu) return;
    const other = displayPanes.find((pane) => pane.id !== contextMenu.paneId);
    const menu = contextMenu;
    closeContextMenu(true);
    if (!other) return;
    if (tabsConflict(menu.tab, other)) {
      showNotice('目标窗格已有同类型单例标签，无法移动');
      return;
    }
    store.moveTab(menu.tab.id, other.id);
  };

  const handleSplitFromContext = (direction: 'right' | 'down') => {
    if (!contextMenu) return;
    const menu = contextMenu;
    const paneCount = displayPanes.length;
    closeContextMenu(true);
    store.splitTab(menu.tab.id, direction);
    if (paneCount >= 2) showNotice('最多 2 个预览窗格，已切换拆分方向并移动标签');
  };

  const handleContextMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const menuEl = contextMenuRef.current;
    if (!menuEl) return;
    const items = Array.from(menuEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'));
    if (items.length === 0) return;
    const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(activeIndex + 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(activeIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeContextMenu(true);
    }
  };

  // 根分隔条（对话 / 预览区）拖拽与键盘
  const startRootResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const grid = previewRootRef.current?.parentElement?.parentElement;
    if (!grid) return;
    event.preventDefault();
    const rect = grid.getBoundingClientRect();
    const horizontal = snapshot.rootDirection === 'horizontal';
    const move = (moveEvent: PointerEvent) => {
      if (horizontal) {
        if (rect.width <= 0) return;
        store.resizeRoot((moveEvent.clientX - rect.left) / rect.width);
      } else {
        if (rect.height <= 0) return;
        store.resizeRoot((moveEvent.clientY - rect.top) / rect.height);
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const handleRootSeparatorKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const horizontal = snapshot.rootDirection === 'horizontal';
    const step = 0.05;
    if (event.key === 'ArrowLeft' && horizontal) {
      event.preventDefault();
      store.resizeRoot(snapshot.chatRatio - step);
    } else if (event.key === 'ArrowRight' && horizontal) {
      event.preventDefault();
      store.resizeRoot(snapshot.chatRatio + step);
    } else if (event.key === 'ArrowUp' && !horizontal) {
      event.preventDefault();
      store.resizeRoot(snapshot.chatRatio - step);
    } else if (event.key === 'ArrowDown' && !horizontal) {
      event.preventDefault();
      store.resizeRoot(snapshot.chatRatio + step);
    } else if (event.key === 'Home') {
      event.preventDefault();
      store.resizeRoot(0.25);
    } else if (event.key === 'End') {
      event.preventDefault();
      store.resizeRoot(0.65);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      store.resizeRoot(ROOT_RATIO_DEFAULT);
    }
  };

  // 预览窗格间分隔条拖拽与键盘
  const startPreviewResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const container = containerRef.current;
    if (!container || !snapshot.previewSplit) return;
    event.preventDefault();
    const rect = container.getBoundingClientRect();
    const direction = snapshot.previewSplit.direction;
    const move = (moveEvent: PointerEvent) => {
      if (direction === 'horizontal') {
        if (rect.width <= 0) return;
        store.resizePreviewSplit((moveEvent.clientX - rect.left) / rect.width);
      } else {
        if (rect.height <= 0) return;
        store.resizePreviewSplit((moveEvent.clientY - rect.top) / rect.height);
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const handlePreviewSeparatorKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!snapshot.previewSplit) return;
    const direction = snapshot.previewSplit.direction;
    const step = 0.05;
    const ratio = snapshot.previewSplit.ratio;
    if (event.key === 'ArrowLeft' && direction === 'horizontal') {
      event.preventDefault();
      store.resizePreviewSplit(ratio - step);
    } else if (event.key === 'ArrowRight' && direction === 'horizontal') {
      event.preventDefault();
      store.resizePreviewSplit(ratio + step);
    } else if (event.key === 'ArrowUp' && direction === 'vertical') {
      event.preventDefault();
      store.resizePreviewSplit(ratio - step);
    } else if (event.key === 'ArrowDown' && direction === 'vertical') {
      event.preventDefault();
      store.resizePreviewSplit(ratio + step);
    } else if (event.key === 'Home') {
      event.preventDefault();
      store.resizePreviewSplit(0.25);
    } else if (event.key === 'End') {
      event.preventDefault();
      store.resizePreviewSplit(0.75);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      store.resizePreviewSplit(PREVIEW_SPLIT_RATIO_DEFAULT);
    }
  };

  const handleDropOnPane = (paneId: PaneId, event: React.DragEvent) => {
    event.preventDefault();
    setDragOverPaneId(null);
    let tabId = '';
    try {
      tabId = event.dataTransfer?.getData('text/plain') || '';
    } catch {
      // 忽略 dataTransfer 异常
    }
    // 空 dataTransfer（外部拖入/取消残留）不得回退旧标签状态移动标签
    if (!tabId) return;
    const target = displayPanes.find((pane) => pane.id === paneId);
    const located = displayPanes
      .flatMap((pane) => pane.tabs.map((tab) => ({ paneId: pane.id, tab })))
      .find((entry) => entry.tab.id === tabId);
    if (!target || !located) return;
    if (located.paneId === paneId) return;
    if (tabsConflict(located.tab, target)) {
      showNotice('目标窗格已有同类型单例标签，无法移动');
      return;
    }
    store.moveTab(tabId, paneId);
  };

  const renderPane = (pane: PreviewPaneState, visible: boolean): ReactNode => {
    const isDropTarget = dragOverPaneId === pane.id;
    const showClosePane = snapshot.panes.length > 1 && effective.mode === 'full';
    return (
      <section
        key={pane.id}
        data-testid={`workbench-pane-${pane.id}`}
        data-pane-id={pane.id}
        data-active-pane={pane.id === effective.activePaneId}
        data-drop-target={isDropTarget || undefined}
        aria-label={`预览窗格 ${pane.id === snapshot.panes[0]?.id ? 'A' : 'B'}`}
        className={`${visible ? 'flex' : 'hidden'} h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-md border transition-colors ${
          isDropTarget ? 'border-primary bg-primary/5' : 'border-border bg-card/30'
        } ${pane.id === effective.activePaneId && effective.canSwitchPane ? 'ring-1 ring-primary/30' : ''}`}
        onDragOver={(event) => {
          event.preventDefault();
          if (dragOverPaneId !== pane.id) setDragOverPaneId(pane.id);
        }}
        onDragLeave={(event) => {
          if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
          if (dragOverPaneId === pane.id) setDragOverPaneId(null);
        }}
        onDrop={(event) => handleDropOnPane(pane.id, event)}
        onClick={() => {
          if (pane.id !== effective.activePaneId) store.setActivePane(pane.id);
        }}
      >
        <div className="flex min-w-0 shrink-0 items-center gap-1 border-b border-border bg-card/60 px-2 py-1">
          <span className="shrink-0 text-xs font-medium text-muted-foreground">
            {pane.id === snapshot.panes[0]?.id ? '窗格 A' : '窗格 B'}
          </span>
          <div className="min-w-0 flex-1">
            <PreviewTabBar
              tabs={pane.tabs}
              activeTabId={pane.activeTabId}
              reviewStatuses={previewProps.reviewStatuses ?? {}}
              onActivate={(id) => {
                store.setActivePane(pane.id);
                store.setActive(id, pane.id);
              }}
              onClose={(id) => store.closeTab(id, pane.id)}
              onNewTerminal={previewProps.hosted ? undefined : previewProps.onNewTerminal}
              terminalLimitReached={terminalCount >= 2}
              paneId={pane.id}
              onTabContextMenu={(tab, event, anchor) => {
                if ('clientX' in event && event.type === 'contextmenu') {
                  openContextMenu(pane.id, tab, event.clientX, event.clientY, anchor ?? null);
                } else {
                  const rect = anchor?.getBoundingClientRect?.();
                  openContextMenu(pane.id, tab, rect?.left ?? 0, (rect?.bottom ?? 0) + 4, anchor ?? null);
                }
              }}
              onTabDragStart={() => undefined}
              onTabDragEnd={() => {
                setDragOverPaneId(null);
              }}
              alwaysRender
            />
          </div>
          {showClosePane && (
            <button
              type="button"
              aria-label="关闭窗格"
              title="关闭窗格（合并标签到另一窗格）"
              data-testid={`workbench-close-pane-${pane.id}`}
              onClick={(event) => {
                event.stopPropagation();
                store.closePane(pane.id);
              }}
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        <div
          ref={(element) => registerSlot(pane.id, element)}
          data-testid={`workbench-pane-content-${pane.id}`}
          className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
        >
          {pane.tabs.length === 0 && (
            <div
              data-testid="workbench-empty-pane"
              className="flex h-full min-h-0 items-center justify-center p-4 text-center text-sm text-muted-foreground"
            >
              <span data-testid="preview-empty">{pane.explicitEmpty ? '拖拽标签到此窗格' : '暂无预览内容'}</span>
            </div>
          )}
        </div>
      </section>
    );
  };

  const panesToRender = view_panes(effective.panes, displayPanes, visiblePaneIds, effective.mode === 'full' ? 'full' : 'single');
  const allPanes = displayPanes.length > 0 ? displayPanes : panesToRender;
  const fullTwoSplit = Boolean(
    effective.mode === 'full' &&
      effective.showPreview &&
      allPanes.length === 2 &&
      effective.previewSplit,
  );
  const previewGridStyle: React.CSSProperties = fullTwoSplit && effective.previewSplit
    ? effective.previewSplit.direction === 'horizontal'
      ? { gridTemplateColumns: `${effective.previewSplit.ratio}fr 6px ${1 - effective.previewSplit.ratio}fr` }
      : { gridTemplateRows: `${effective.previewSplit.ratio}fr 6px ${1 - effective.previewSplit.ratio}fr` }
    : { gridTemplateColumns: 'minmax(0, 1fr)' };

  const previewArea = (
    <div ref={containerRef} data-testid="preview-pane" className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
      {effective.foldedHint && (
        <div
          role="status"
          data-testid="workbench-folded-hint"
          className="shrink-0 border-b border-info/30 bg-info/10 px-3 py-1.5 text-xs text-info-text"
        >
          {effective.foldedHint}
        </div>
      )}
      {snapshot.droppedTerminal && (
        <div
          role="status"
          data-testid="workbench-terminal-restore-notice"
          className="shrink-0 border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-xs text-warning-text"
        >
          刷新后未恢复旧终端连接，请在会话中重新开启终端。
        </div>
      )}
      {notice && (
        <div
          role="status"
          data-testid="workbench-layout-notice"
          className="absolute left-1/2 top-2 z-20 -translate-x-1/2 rounded-md border border-warning/30 bg-warning/15 px-3 py-1.5 text-xs text-warning-text shadow-sm"
        >
          {notice}
        </div>
      )}

      {effective.mode !== 'mobile' && !hosted && (effective.mode === 'full' || effective.canSwitchPane) && (
        <div
          className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-border bg-card/40 px-2 py-1"
          data-testid="workbench-toolbar"
        >
          {effective.mode === 'full' && (
            <div className="flex min-w-0 flex-wrap items-center gap-1" data-testid="workbench-presets">
              {PRESET_LABELS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`workbench-preset-${preset.id}`}
                  aria-pressed={snapshot.presetId === preset.id}
                  onClick={() => applyPresetFromWorkbench(preset.id)}
                  className={`min-h-7 shrink-0 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    snapshot.presetId === preset.id
                      ? 'bg-primary/12 text-primary'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}
          {effective.canSwitchPane && snapshot.panes.length > 1 && (
            <div className="ml-auto flex min-w-0 items-center gap-1" data-testid="workbench-pane-switcher">
              <span className="shrink-0 text-xs text-muted-foreground">窗格</span>
              {snapshot.panes.map((pane, index) => (
                <button
                  key={pane.id}
                  type="button"
                  data-testid={`workbench-switch-pane-${pane.id}`}
                  aria-pressed={pane.id === effective.activePaneId}
                  onClick={() => store.setActivePane(pane.id)}
                  className={`min-h-7 shrink-0 rounded-md px-2 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    pane.id === effective.activePaneId
                      ? 'bg-primary/12 text-primary'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  {index === 0 ? 'A' : 'B'}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {effective.showPreview && allPanes.length === 0 ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 items-center justify-center p-4 text-sm text-muted-foreground" data-testid="workbench-collapsed">
          暂无预览内容；使用顶栏入口或预设打开预览。
        </div>
      ) : (
        <div
          className={`${effective.showPreview && allPanes.length > 0 ? 'grid' : 'hidden'} h-full min-h-0 min-w-0 flex-1 gap-0`}
          data-testid="workbench-panes"
          data-split-direction={fullTwoSplit && effective.previewSplit ? effective.previewSplit.direction : 'single'}
          style={previewGridStyle}
        >
          {allPanes.map((pane, index) => {
            const paneVisible = Boolean(
              effective.showPreview && effective.panes.some((visiblePane) => visiblePane.id === pane.id),
            );
            return (
              <Fragment key={pane.id}>
                {fullTwoSplit && index === 1 && effective.previewSplit && (
                  <div
                    role="separator"
                    tabIndex={0}
                    aria-orientation={effective.previewSplit.direction === 'horizontal' ? 'vertical' : 'horizontal'}
                    aria-label="调整预览窗格比例"
                    aria-valuemin={25}
                    aria-valuemax={75}
                    aria-valuenow={Math.round(effective.previewSplit.ratio * 100)}
                    data-testid="workbench-preview-separator"
                    onPointerDown={startPreviewResize}
                    onDoubleClick={() => store.resizePreviewSplit(PREVIEW_SPLIT_RATIO_DEFAULT)}
                    onKeyDown={handlePreviewSeparatorKeyDown}
                    className={`flex touch-none items-center justify-center bg-border/60 transition-colors hover:bg-primary/40 focus-visible:bg-primary/50 focus-visible:outline-none ${
                      effective.previewSplit.direction === 'horizontal' ? 'cursor-col-resize' : 'cursor-row-resize'
                    }`}
                  >
                    {effective.previewSplit.direction === 'horizontal' ? (
                      <Columns2 className="size-3 text-muted-foreground" aria-hidden="true" />
                    ) : (
                      <Rows2 className="size-3 text-muted-foreground" aria-hidden="true" />
                    )}
                  </div>
                )}
                {renderPane(pane, paneVisible)}
              </Fragment>
            );
          })}
        </div>
      )}

      {!effective.showPreview && (
        <div className="flex h-full min-h-0 min-w-0 flex-1 items-center justify-center p-4 text-sm text-muted-foreground" data-testid="workbench-collapsed">
          预览区已收起；点击顶栏分栏入口或使用预设恢复。
        </div>
      )}

      {effective.showPreview && allPanes.length > 0 && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation={snapshot.rootDirection === 'horizontal' ? 'vertical' : 'horizontal'}
          aria-label="调整对话与预览区比例"
          aria-valuemin={25}
          aria-valuemax={65}
          aria-valuenow={Math.round(snapshot.chatRatio * 100)}
          data-testid="workbench-root-separator"
          onPointerDown={startRootResize}
          onDoubleClick={() => store.resizeRoot(ROOT_RATIO_DEFAULT)}
          onKeyDown={handleRootSeparatorKeyDown}
          className={`absolute z-10 touch-none bg-transparent hover:bg-primary/20 focus-visible:bg-primary/30 focus-visible:outline-none ${
            snapshot.rootDirection === 'horizontal'
              ? '-left-1 top-0 bottom-0 w-2 cursor-col-resize'
              : '-top-1 left-0 right-0 h-2 cursor-row-resize'
          }`}
        />
      )}
    </div>
  );

  return (
    <div
      ref={previewRootRef}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
      data-testid="workbench"
      data-effective-mode={effective.mode}
      data-folded={effective.folded}
      data-show-preview={effective.showPreview}
    >
      {previewArea}
      <TabContentHost
        {...previewProps}
        sessionId={sessionId}
        panes={allPanes}
        slots={slots}
        visiblePaneIds={effective.showPreview ? effective.panes.map((pane) => pane.id) : []}
        onAnnotation={previewProps.onAnnotation}
        onUpdateAppPreview={(patch) => store.updateAppPreview(patch)}
        onOpenPrDetails={() => store.openPr()}
        onTerminalPtyIdChange={(tabId, nextPtyId) => store.updateTerminalPtyId(tabId, nextPtyId)}
      />

      {contextMenu && (
        <div
          ref={contextMenuRef}
          role="menu"
          data-testid="workbench-tab-context-menu"
          aria-label="标签操作"
          onKeyDown={handleContextMenuKeyDown}
          className="fixed z-50 min-w-44 rounded-lg border border-border bg-popover p-1 text-sm text-popover-foreground shadow-md"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          {snapshot.panes.length > 1 && (
            <button
              type="button"
              role="menuitem"
              data-testid="workbench-context-move"
              onClick={handleMoveFromContext}
              className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <LayoutPanelLeft className="size-3.5" aria-hidden="true" />
              移动到另一窗格
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            data-testid="workbench-context-split-right"
            onClick={() => handleSplitFromContext('right')}
            className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Columns2 className="size-3.5" aria-hidden="true" />
            向右拆分
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="workbench-context-split-down"
            onClick={() => handleSplitFromContext('down')}
            className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Rows2 className="size-3.5" aria-hidden="true" />
            向下拆分
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="workbench-context-close"
            onClick={() => {
              store.closeTab(contextMenu.tab.id, contextMenu.paneId);
              closeContextMenu(false);
            }}
            className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-destructive-text hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-3.5" aria-hidden="true" />
            关闭标签
          </button>
        </div>
      )}
    </div>
  );
}

function view_panes(
  effectivePanes: PreviewPaneState[],
  allPanes: PreviewPaneState[],
  visibleIds: Set<string>,
  view: 'full' | 'single',
): PreviewPaneState[] {
  if (view === 'full') return effectivePanes;
  // 单预览投影：只展示当前生效窗格（来自最新 store 快照）
  if (effectivePanes.length === 0) return [];
  const effectiveIds = new Set(effectivePanes.map((pane) => pane.id));
  return allPanes.filter((pane) => effectiveIds.has(pane.id) && visibleIds.has(pane.id)).slice(0, 1);
}
