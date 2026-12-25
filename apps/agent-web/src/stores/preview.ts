import { useSyncExternalStore } from 'react';
import {
  allTabs,
  createDefaultLayout,
  reduceWorkbenchLayout,
  readStoredWorkbenchLayout,
  writeStoredWorkbenchLayout,
  type OpenAppPreviewInput,
  type OpenFileInput,
  type PaneId,
  type PresetId,
  type PreviewTab,
  type SplitDirection,
  type UpdateAppPreviewPatch,
  type WorkbenchAction,
  type WorkbenchLayoutState,
} from '../lib/workbench-layout';
import { getSplitMode, type SplitMode } from '../lib/split-prefs';
import { logger } from '../lib/logger';

export type {
  OpenAppPreviewInput,
  OpenFileInput,
  PaneId,
  PreviewAppTab,
  PreviewFileTab,
  PreviewGitTab,
  PreviewPaneState,
  PreviewPrTab,
  PreviewReviewTab,
  PreviewSplitState,
  PreviewTab,
  PreviewTerminalTab,
  UpdateAppPreviewPatch,
  WorkbenchLayoutState,
} from '../lib/workbench-layout';

/**
 * 预览区标签/多窗格 store（提案 §5.1 / 实现方案 F5-F6）。
 *
 * 手写 `useSyncExternalStore` store，按 sessionId 隔离；内部使用
 * `lib/workbench-layout.ts` 的纯 reducer，对既有调用方保留 `tabs` /
 * `activeTabId` 等兼容字段与动作方法，并新增多窗格动作。
 */

export interface PreviewState extends WorkbenchLayoutState {
  tabs: PreviewTab[];
  activeTabId: string | null;
}

export type PreviewAction =
  | { type: 'openFile'; input: OpenFileInput }
  | { type: 'openReview'; reviewId: string; paneId?: PaneId }
  | { type: 'openGit'; paneId?: PaneId }
  | { type: 'openPr'; paneId?: PaneId }
  | { type: 'openTerminal'; ptyId: string; title?: string; paneId?: PaneId }
  | { type: 'updateTerminalPtyId'; id: string; ptyId: string }
  | { type: 'openAppPreview'; input: OpenAppPreviewInput }
  | { type: 'updateAppPreview'; patch: UpdateAppPreviewPatch }
  | { type: 'closeTab'; id: string; paneId?: PaneId }
  | { type: 'setActive'; id: string; paneId?: PaneId };

export function derivePreviewState(layout: WorkbenchLayoutState): PreviewState {
  const tabs = allTabs(layout);
  const activePane =
    layout.panes.find((pane) => pane.id === layout.activePaneId) ?? layout.panes[0] ?? null;
  return {
    ...layout,
    tabs,
    activeTabId: activePane?.activeTabId ?? null,
  };
}

export const emptyPreviewState: PreviewState = derivePreviewState(createDefaultLayout());

function toLayout(state: PreviewState | WorkbenchLayoutState): WorkbenchLayoutState {
  const source = state as PreviewState;
  const {
    tabs: _tabs,
    activeTabId: _activeTabId,
    ...layout
  } = source;
  return layout as WorkbenchLayoutState;
}

export function previewStateToLayout(state: PreviewState | WorkbenchLayoutState): WorkbenchLayoutState {
  return toLayout(state);
}

/** 标签页状态迁移纯函数（保留既有 T-TABS 语义矩阵 + 多窗格动作扩展） */
export function reduceTabs(state: PreviewState, action: PreviewAction): PreviewState {
  const next = reduceWorkbenchLayout(toLayout(state), action as WorkbenchAction);
  return derivePreviewState(next);
}

export interface PreviewStoreSnapshot extends PreviewState {
  /** 刷新恢复时发现持久化布局含终端标签：终端连接不恢复，提示可重新开启 */
  droppedTerminal: boolean;
}

export interface PreviewStoreApi {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => PreviewStoreSnapshot;
  openFile: (input: OpenFileInput) => void;
  openReview: (reviewId: string, paneId?: PaneId) => void;
  openGit: (paneId?: PaneId) => void;
  openPr: (paneId?: PaneId) => void;
  openTerminal: (ptyId: string, title?: string, paneId?: PaneId) => void;
  updateTerminalPtyId: (id: string, ptyId: string) => void;
  openAppPreview: (input: OpenAppPreviewInput) => void;
  updateAppPreview: (patch: UpdateAppPreviewPatch) => void;
  closeTab: (id: string, paneId?: PaneId) => void;
  setActive: (id: string, paneId?: PaneId) => void;
  setLive: (live: boolean) => void;
  moveTab: (tabId: string, targetPaneId: PaneId, index?: number) => void;
  splitTab: (tabId: string, direction: 'right' | 'down') => void;
  closePane: (paneId: PaneId) => void;
  resizeRoot: (ratio: number) => void;
  resizePreviewSplit: (ratio: number) => void;
  applyPreset: (presetId: PresetId) => void;
  setActivePane: (paneId: PaneId) => void;
  setPreset: (presetId: PresetId | null) => void;
  setFocusMode: (focus: boolean) => void;
  setRootDirection: (direction: SplitDirection) => void;
  destroy: () => void;
}

const stores = new Map<string, PreviewStoreApi>();

function initialLayoutFor(sessionId: string, userId?: string): {
  layout: WorkbenchLayoutState;
  droppedTerminal: boolean;
} {
  if (userId) {
    const restored = readStoredWorkbenchLayout(userId, sessionId);
    if (restored) return restored;
  }
  // 无 v1 布局时兼容旧 split-prefs：chat ≡ focus，horizontal/vertical 映射根方向
  const legacy: SplitMode = getSplitMode(sessionId);
  const base = createDefaultLayout({
    rootDirection: legacy === 'vertical' ? 'vertical' : 'horizontal',
    presetId: legacy === 'chat' ? 'focus' : null,
  });
  return { layout: base, droppedTerminal: false };
}

function createStore(sessionId: string, userId?: string): PreviewStoreApi {
  const initial = initialLayoutFor(sessionId, userId);
  let layout: WorkbenchLayoutState = initial.layout;
  let droppedTerminal = initial.droppedTerminal;
  let snapshot: PreviewStoreSnapshot = { ...derivePreviewState(layout), droppedTerminal };
  const listeners = new Set<() => void>();
  let persistTimer: ReturnType<typeof setTimeout> | null = null;

  const persistNow = (): void => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (!userId) return;
    writeStoredWorkbenchLayout(userId, sessionId, layout);
  };

  const schedulePersist = (): void => {
    if (!userId) return;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      writeStoredWorkbenchLayout(userId, sessionId, layout);
    }, 100);
  };

  const emit = (next: WorkbenchLayoutState, options: { persist?: boolean; liveOnly?: boolean } = {}): void => {
    layout = next;
    snapshot = { ...derivePreviewState(next), droppedTerminal };
    if (options.persist !== false && !options.liveOnly) schedulePersist();
    for (const listener of listeners) listener();
  };

  const dispatch = (action: WorkbenchAction, options?: { persist?: boolean; liveOnly?: boolean }): void => {
    const next = reduceWorkbenchLayout(layout, action);
    if (next === layout) return;
    emit(next, options);
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    openFile(input) {
      dispatch({ type: 'openFile', input });
    },
    openReview(reviewId, paneId) {
      dispatch({ type: 'openReview', reviewId, paneId });
    },
    openGit(paneId) {
      dispatch({ type: 'openGit', paneId });
    },
    openPr(paneId) {
      dispatch({ type: 'openPr', paneId });
    },
    openTerminal(ptyId, title, paneId) {
      dispatch({ type: 'openTerminal', ptyId, title, paneId });
    },
    updateTerminalPtyId(id, ptyId) {
      dispatch({ type: 'updateTerminalPtyId', id, ptyId });
    },
    openAppPreview(input) {
      dispatch({ type: 'openAppPreview', input });
    },
    updateAppPreview(patch) {
      dispatch({ type: 'updateAppPreview', patch });
    },
    closeTab(id, paneId) {
      dispatch({ type: 'closeTab', id, paneId });
    },
    setActive(id, paneId) {
      dispatch({ type: 'setActive', id, paneId });
    },
    setLive(live) {
      dispatch({ type: 'setLive', live }, { persist: false, liveOnly: true });
    },
    moveTab(tabId, targetPaneId, index) {
      dispatch({ type: 'moveTab', tabId, targetPaneId, index });
    },
    splitTab(tabId, direction) {
      dispatch({ type: 'splitTab', tabId, direction });
    },
    closePane(paneId) {
      dispatch({ type: 'closePane', paneId });
    },
    resizeRoot(ratio) {
      dispatch({ type: 'resizeRoot', ratio });
    },
    resizePreviewSplit(ratio) {
      dispatch({ type: 'resizePreviewSplit', ratio });
    },
    applyPreset(presetId) {
      dispatch({ type: 'applyPreset', presetId });
    },
    setActivePane(paneId) {
      dispatch({ type: 'setActivePane', paneId });
    },
    setPreset(presetId) {
      dispatch({ type: 'setPreset', presetId });
    },
    setFocusMode(focus) {
      dispatch({ type: 'setFocusMode', focus });
    },
    setRootDirection(direction) {
      dispatch({ type: 'setRootDirection', direction });
    },
    destroy() {
      persistNow();
      listeners.clear();
      droppedTerminal = false;
      logger.debug({ sessionId }, 'preview store destroyed');
    },
  };
}

/** 按 sessionId 获取（或创建）预览 store；userId 提供时接入按用户隔离的布局恢复与持久化 */
export function getPreviewStore(sessionId: string, userId?: string): PreviewStoreApi {
  let store = stores.get(sessionId);
  if (!store) {
    store = createStore(sessionId, userId);
    stores.set(sessionId, store);
  }
  return store;
}

/** SessionView 卸载清理（仅清理订阅与内存，不主动删除布局存储） */
export function destroyPreviewStore(sessionId: string): void {
  const store = stores.get(sessionId);
  if (store) {
    store.destroy();
    stores.delete(sessionId);
  }
}

const EMPTY_SNAPSHOT: PreviewStoreSnapshot = { ...emptyPreviewState, droppedTerminal: false };

/** React hook：按 sessionId（及可选用户）隔离的预览工作台 store */
export function usePreviewStore(sessionId: string, userId?: string): PreviewStoreApi & PreviewStoreSnapshot {
  const store = getPreviewStore(sessionId, userId);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, () => EMPTY_SNAPSHOT);
  return { ...snapshot, ...store };
}
