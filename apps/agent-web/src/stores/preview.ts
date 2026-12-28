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

type InternalPreviewStoreApi = PreviewStoreApi & {
  bindUser: (userId: string) => void;
  isDestroyed: () => boolean;
};

const stores = new Map<string, InternalPreviewStoreApi>();

function storeKey(sessionId: string, userId?: string): string {
  return userId ? `${userId}:${sessionId}` : sessionId;
}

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

function createStore(sessionId: string, userId?: string): InternalPreviewStoreApi {
  let boundUserId = userId;
  let destroyed = false;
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
    const userIdForWrite = boundUserId;
    if (!userIdForWrite || destroyed) return;
    writeStoredWorkbenchLayout(userIdForWrite, sessionId, layout);
  };

  const schedulePersist = (): void => {
    if (!boundUserId || destroyed) return;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      const userIdForWrite = boundUserId;
      if (destroyed || !userIdForWrite) return;
      writeStoredWorkbenchLayout(userIdForWrite, sessionId, layout);
    }, 100);
  };

  const emit = (next: WorkbenchLayoutState, options: { persist?: boolean; liveOnly?: boolean } = {}): void => {
    if (destroyed) return;
    layout = next;
    snapshot = { ...derivePreviewState(next), droppedTerminal };
    if (options.persist !== false && !options.liveOnly) schedulePersist();
    for (const listener of Array.from(listeners)) listener();
  };

  const dispatch = (action: WorkbenchAction, options?: { persist?: boolean; liveOnly?: boolean }): void => {
    if (destroyed) return;
    const next = reduceWorkbenchLayout(layout, action);
    if (next === layout) return;
    emit(next, options);
  };

  return {
    subscribe(listener) {
      if (destroyed) return () => undefined;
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
    bindUser(nextUserId: string) {
      if (destroyed || !nextUserId || boundUserId === nextUserId) return;
      boundUserId = nextUserId;
      schedulePersist();
    },
    isDestroyed: () => destroyed,
    destroy() {
      if (destroyed) return;
      persistNow();
      destroyed = true;
      listeners.clear();
      droppedTerminal = false;
      logger.debug({ sessionId }, 'preview store destroyed');
    },
  };
}

/** 读取当前登录用户 id：所有预览 store 调用点统一传入，避免同会话跨用户共享/匿名不持久化。 */
export function readCurrentPreviewUserId(): string | undefined {
  if (typeof localStorage === 'undefined') return undefined;
  try {
    const raw = localStorage.getItem('auth_user');
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as { id?: unknown };
    return typeof parsed.id === 'string' && parsed.id ? parsed.id : undefined;
  } catch {
    return undefined;
  }
}

/** 按 userId+sessionId 获取（或创建）预览 store；无 userId 的匿名 store 首次绑定用户时原地迁移并启用持久化 */
export function getPreviewStore(sessionId: string, userId?: string): PreviewStoreApi {
  if (userId) {
    const key = storeKey(sessionId, userId);
    const existing = stores.get(key);
    if (existing && !existing.isDestroyed()) return existing;
    if (existing) stores.delete(key);
    // 兼容先无 userId 调用：迁移同一实例而非新建，避免标签丢失/永不持久化
    const anonymous = stores.get(sessionId);
    if (anonymous && !anonymous.isDestroyed()) {
      stores.delete(sessionId);
      anonymous.bindUser(userId);
      stores.set(key, anonymous);
      return anonymous;
    }
    const store = createStore(sessionId, userId);
    stores.set(key, store);
    return store;
  }
  let store = stores.get(sessionId);
  if (!store || store.isDestroyed()) {
    if (store) stores.delete(sessionId);
    store = createStore(sessionId);
    stores.set(sessionId, store);
  }
  return store;
}

/** SessionView 卸载清理（仅清理订阅与内存，不主动删除布局存储）；指定 userId 仅清理该用户实例，未指定清理该会话全部实例 */
export function destroyPreviewStore(sessionId: string, userId?: string): void {
  if (userId) {
    const key = storeKey(sessionId, userId);
    const store = stores.get(key);
    if (store) {
      store.destroy();
      stores.delete(key);
    }
    return;
  }
  for (const [key, store] of Array.from(stores.entries())) {
    if (key === sessionId || key.endsWith(`:${sessionId}`)) {
      store.destroy();
      stores.delete(key);
    }
  }
}

const EMPTY_SNAPSHOT: PreviewStoreSnapshot = { ...emptyPreviewState, droppedTerminal: false };

/** React hook：按 sessionId（及可选用户）隔离的预览工作台 store */
export function usePreviewStore(sessionId: string, userId?: string): PreviewStoreApi & PreviewStoreSnapshot {
  const store = getPreviewStore(sessionId, userId);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, () => EMPTY_SNAPSHOT);
  return { ...snapshot, ...store };
}
