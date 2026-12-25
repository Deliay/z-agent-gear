import { useSyncExternalStore } from 'react';

/**
 * 预览区标签页状态机（提案 §5.2 实现点 6、裁决 1）。
 *
 * 手写 `useSyncExternalStore` store（不引入 zustand），按 sessionId 隔离：
 * 模块级 `Map<sessionId, StoreApi>` 工厂 `usePreviewStore(sessionId)`，
 * `SessionView` 卸载时 `destroy(sessionId)` 清理防泄漏。
 *
 * 语义：写文件 → pinned tab 就地更新；读文件 → 至多一个共享预览 tab 替换并激活；
 * Review → 幂等打开；关闭激活回退邻近 tab。状态迁移收敛为纯函数 `reduceTabs`。
 */

export interface PreviewFileTab {
  id: string;
  kind: 'file';
  filePath: string;
  pinned: boolean;
  focusLine?: number;
  diff?: { oldText: string | null; newText: string };
  /** 每次 openFile 更新 +1：驱动内容组件重取（B5-4，同文件重复读取内容刷新） */
  nonce?: number;
}

export interface PreviewReviewTab {
  id: string;
  kind: 'review';
  reviewId: string;
  /** 会话内稳定序号（`变更审查 #N`）；关闭后重开复用原号，不重排 */
  reviewOrdinal: number;
}

export interface PreviewGitTab {
  /** Git 变更面板为单例页签，id 固定 */
  id: 'tab-git';
  kind: 'git';
}

/** 会话 PR 详情页签（单会话单例） */
export interface PreviewPrTab {
  /** 会话 PR 页签为单例页签，id 固定 */
  id: 'tab-pr';
  kind: 'pr';
}

/** 交互式 PTY 终端 Tab（每个 Tab 独立令牌/连接，关闭即回收） */
export interface PreviewTerminalTab {
  id: string;
  kind: 'terminal';
  ptyId: string;
  title: string;
}

/** 会话内「应用预览」单例页签：保留运行中 Web 应用与临时拾取/批注运行态 */
export interface PreviewAppTab {
  id: 'tab-app';
  kind: 'app';
  controllerId: string;
  gatewayName: string | null;
  path: string;
}

export type PreviewTab =
  | PreviewFileTab
  | PreviewReviewTab
  | PreviewGitTab
  | PreviewPrTab
  | PreviewTerminalTab
  | PreviewAppTab;

export interface PreviewState {
  tabs: PreviewTab[];
  activeTabId: string | null;
  /** 会话级下一个 Review 序号（初值 1，单调递增，不因关闭回落） */
  nextReviewOrdinal: number;
  /** reviewId → 会话内稳定序号（关闭不删；重开同一 reviewId 复用原号） */
  reviewOrdinals: Record<string, number>;
}

export interface OpenFileInput {
  filePath: string;
  pinned: boolean;
  focusLine?: number;
  diff?: { oldText: string | null; newText: string };
  activate?: boolean;
}

export type PreviewAction =
  | { type: 'openFile'; input: OpenFileInput }
  | { type: 'openReview'; reviewId: string }
  | { type: 'openGit' }
  | { type: 'openPr' }
  | { type: 'openTerminal'; ptyId: string; title?: string }
  | { type: 'updateTerminalPtyId'; id: string; ptyId: string }
  | { type: 'openAppPreview'; input: OpenAppPreviewInput }
  | { type: 'updateAppPreview'; patch: UpdateAppPreviewPatch }
  | { type: 'closeTab'; id: string }
  | { type: 'setActive'; id: string };

export interface OpenAppPreviewInput {
  controllerId: string;
  gatewayName?: string | null;
  path?: string;
}

export interface UpdateAppPreviewPatch {
  gatewayName?: string | null;
  path?: string;
}

export const emptyPreviewState: PreviewState = {
  tabs: [],
  activeTabId: null,
  nextReviewOrdinal: 1,
  reviewOrdinals: {},
};

let tabSeq = 0;
function nextTabId(): string {
  tabSeq += 1;
  return `tab-${Date.now()}-${tabSeq}`;
}

/** 终端标签序号：取最小未占用的正整数（关闭后复用，避免「终端 3」跳号） */
function nextTerminalTitle(tabs: PreviewTab[]): string {
  const used = new Set<number>();
  for (const tab of tabs) {
    if (tab.kind !== 'terminal') continue;
    const match = /^终端 (\d+)$/.exec(tab.title);
    if (match) used.add(Number(match[1]));
  }
  let index = 1;
  while (used.has(index)) index += 1;
  return `终端 ${index}`;
}

/** 标签页状态迁移纯函数（T-TABS1~6 语义矩阵） */
export function reduceTabs(state: PreviewState, action: PreviewAction): PreviewState {
  switch (action.type) {
    case 'openFile': {
      const { input } = action;
      const activate = input.activate !== false;
      if (input.pinned) {
        // 写文件：同 filePath 的 pinned tab 已存在则就地更新（不新开）
        const existing = state.tabs.find(
          (tab): tab is PreviewFileTab => tab.kind === 'file' && tab.pinned && tab.filePath === input.filePath,
        );
        if (existing) {
          const updated: PreviewFileTab = {
            ...existing,
            focusLine: input.focusLine ?? existing.focusLine,
            diff: input.diff ?? existing.diff,
            nonce: (existing.nonce ?? 0) + 1,
          };
          return {
            ...state,
            tabs: state.tabs.map((tab) => (tab.id === existing.id ? updated : tab)),
            activeTabId: activate ? existing.id : state.activeTabId,
          };
        }
        const tab: PreviewFileTab = {
          id: nextTabId(),
          kind: 'file',
          filePath: input.filePath,
          pinned: true,
          focusLine: input.focusLine,
          diff: input.diff,
        };
        return { ...state, tabs: [...state.tabs, tab], activeTabId: activate ? tab.id : state.activeTabId };
      }
      // 读文件：至多一个共享预览 tab（VSCode 预览语义），已存在则替换并激活
      const preview = state.tabs.find((tab): tab is PreviewFileTab => tab.kind === 'file' && !tab.pinned);
      if (preview) {
        const updated: PreviewFileTab = {
          ...preview,
          filePath: input.filePath,
          focusLine: input.focusLine,
          diff: input.diff,
          nonce: (preview.nonce ?? 0) + 1,
        };
        return {
          ...state,
          tabs: state.tabs.map((tab) => (tab.id === preview.id ? updated : tab)),
          activeTabId: activate ? preview.id : state.activeTabId,
        };
      }
      const tab: PreviewFileTab = {
        id: nextTabId(),
        kind: 'file',
        filePath: input.filePath,
        pinned: false,
        focusLine: input.focusLine,
        diff: input.diff,
      };
      return { ...state, tabs: [...state.tabs, tab], activeTabId: activate ? tab.id : state.activeTabId };
    }
    case 'openReview': {
      const existing = state.tabs.find(
        (tab): tab is PreviewReviewTab => tab.kind === 'review' && tab.reviewId === action.reviewId,
      );
      if (existing) {
        return { ...state, activeTabId: existing.id };
      }
      // 关闭后重开同一 reviewId 复用原号；新 reviewId 取当前游标并递增（禁止 max(ordinal)+1）
      const reusedOrdinal = state.reviewOrdinals[action.reviewId];
      const reviewOrdinal = reusedOrdinal ?? state.nextReviewOrdinal;
      const tab: PreviewReviewTab = {
        id: nextTabId(),
        kind: 'review',
        reviewId: action.reviewId,
        reviewOrdinal,
      };
      return {
        ...state,
        tabs: [...state.tabs, tab],
        activeTabId: tab.id,
        nextReviewOrdinal: reusedOrdinal ? state.nextReviewOrdinal : state.nextReviewOrdinal + 1,
        reviewOrdinals: reusedOrdinal
          ? state.reviewOrdinals
          : { ...state.reviewOrdinals, [action.reviewId]: reviewOrdinal },
      };
    }
    case 'openGit': {
      // Git 变更面板为单例页签（固定 id），重复打开仅激活
      const existing = state.tabs.find((tab): tab is PreviewGitTab => tab.kind === 'git');
      if (existing) {
        return { ...state, activeTabId: existing.id };
      }
      const tab: PreviewGitTab = { id: 'tab-git', kind: 'git' };
      return { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id };
    }
    case 'openPr': {
      // 会话 PR 页签为单例页签（固定 id），重复打开仅激活；关闭后可再次打开
      const existing = state.tabs.find((tab): tab is PreviewPrTab => tab.kind === 'pr');
      if (existing) {
        return { ...state, activeTabId: existing.id };
      }
      const tab: PreviewPrTab = { id: 'tab-pr', kind: 'pr' };
      return { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id };
    }
    case 'openTerminal': {
      // 每个终端 Tab 独立 ptyId/连接；标题按最小未占用序号生成（终端 1 / 终端 2）
      const tab: PreviewTerminalTab = {
        id: nextTabId(),
        kind: 'terminal',
        ptyId: action.ptyId,
        title: action.title ?? nextTerminalTitle(state.tabs),
      };
      return { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id };
    }
    case 'updateTerminalPtyId': {
      // 令牌自动补签/重开后回写 ptyId，保持 tab 身份与实际连接单源
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.kind === 'terminal' && tab.id === action.id ? { ...tab, ptyId: action.ptyId } : tab,
        ),
      };
    }
    case 'openAppPreview': {
      // 「应用预览」为单例页签（固定 id: tab-app），重复打开仅激活；显式新参数就地更新不重建
      const existing = state.tabs.find((tab): tab is PreviewAppTab => tab.kind === 'app');
      if (existing) {
        const controllerChanged = existing.controllerId !== action.input.controllerId;
        const gatewayName = controllerChanged
          ? action.input.gatewayName ?? null
          : action.input.gatewayName !== undefined
            ? action.input.gatewayName
            : existing.gatewayName;
        const path = action.input.path !== undefined
          ? action.input.path
          : controllerChanged
            ? '/'
            : existing.path;
        const updated: PreviewAppTab = {
          ...existing,
          controllerId: action.input.controllerId,
          gatewayName,
          path,
        };
        return {
          ...state,
          tabs: state.tabs.map((tab) => (tab.id === existing.id ? updated : tab)),
          activeTabId: existing.id,
        };
      }
      const tab: PreviewAppTab = {
        id: 'tab-app',
        kind: 'app',
        controllerId: action.input.controllerId,
        gatewayName: action.input.gatewayName ?? null,
        path: action.input.path ?? '/',
      };
      return { ...state, tabs: [...state.tabs, tab], activeTabId: tab.id };
    }
    case 'updateAppPreview': {
      const existing = state.tabs.find((tab): tab is PreviewAppTab => tab.kind === 'app');
      if (!existing) return state;
      const nextGatewayName = action.patch.gatewayName !== undefined
        ? action.patch.gatewayName
        : existing.gatewayName;
      const nextPath = action.patch.path !== undefined ? action.patch.path : existing.path;
      if (nextGatewayName === existing.gatewayName && nextPath === existing.path) return state;
      const updated: PreviewAppTab = {
        ...existing,
        gatewayName: nextGatewayName,
        path: nextPath,
      };
      return {
        ...state,
        tabs: state.tabs.map((tab) => (tab.id === existing.id ? updated : tab)),
      };
    }
    case 'closeTab': {
      const index = state.tabs.findIndex((tab) => tab.id === action.id);
      if (index < 0) return state;
      const tabs = state.tabs.filter((tab) => tab.id !== action.id);
      if (state.activeTabId !== action.id) {
        return { ...state, tabs };
      }
      // 关闭激活 tab：回退邻近（右侧优先，否则左侧）
      const neighbor = tabs[index] ?? tabs[index - 1] ?? null;
      return { ...state, tabs, activeTabId: neighbor ? neighbor.id : null };
    }
    case 'setActive': {
      if (!state.tabs.some((tab) => tab.id === action.id)) return state;
      return { ...state, activeTabId: action.id };
    }
    default:
      return state;
  }
}

// ---------------------------------------------------------------------------
// 手写 store 工厂（按 sessionId 隔离；useSyncExternalStore 模式对齐 stores/workspace.ts）
// ---------------------------------------------------------------------------

export interface PreviewStoreApi {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => PreviewStoreSnapshot;
  openFile: (input: OpenFileInput) => void;
  openReview: (reviewId: string) => void;
  openGit: () => void;
  openPr: () => void;
  openTerminal: (ptyId: string, title?: string) => void;
  updateTerminalPtyId: (id: string, ptyId: string) => void;
  openAppPreview: (input: OpenAppPreviewInput) => void;
  updateAppPreview: (patch: UpdateAppPreviewPatch) => void;
  closeTab: (id: string) => void;
  setActive: (id: string) => void;
  setLive: (live: boolean) => void;
  destroy: () => void;
}

export interface PreviewStoreSnapshot extends PreviewState {
  live: boolean;
}

const stores = new Map<string, PreviewStoreApi>();

function createStore(): PreviewStoreApi {
  let state: PreviewStoreSnapshot = { ...emptyPreviewState, live: false };
  const listeners = new Set<() => void>();
  const emit = (next: PreviewStoreSnapshot): void => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => state,
    openFile(input) {
      emit({ ...state, ...reduceTabs(state, { type: 'openFile', input }) });
    },
    openReview(reviewId) {
      emit({ ...state, ...reduceTabs(state, { type: 'openReview', reviewId }) });
    },
    openGit() {
      emit({ ...state, ...reduceTabs(state, { type: 'openGit' }) });
    },
    openPr() {
      emit({ ...state, ...reduceTabs(state, { type: 'openPr' }) });
    },
    openTerminal(ptyId, title) {
      emit({ ...state, ...reduceTabs(state, { type: 'openTerminal', ptyId, title }) });
    },
    updateTerminalPtyId(id, ptyId) {
      emit({ ...state, ...reduceTabs(state, { type: 'updateTerminalPtyId', id, ptyId }) });
    },
    openAppPreview(input) {
      emit({ ...state, ...reduceTabs(state, { type: 'openAppPreview', input }) });
    },
    updateAppPreview(patch) {
      emit({ ...state, ...reduceTabs(state, { type: 'updateAppPreview', patch }) });
    },
    closeTab(id) {
      emit({ ...state, ...reduceTabs(state, { type: 'closeTab', id }) });
    },
    setActive(id) {
      emit({ ...state, ...reduceTabs(state, { type: 'setActive', id }) });
    },
    setLive(live) {
      emit({ ...state, live });
    },
    destroy() {
      listeners.clear();
    },
  };
}

/** 按 sessionId 获取（或创建）预览 store */
export function getPreviewStore(sessionId: string): PreviewStoreApi {
  let store = stores.get(sessionId);
  if (!store) {
    store = createStore();
    stores.set(sessionId, store);
  }
  return store;
}

/** SessionView 卸载清理（裁决 1） */
export function destroyPreviewStore(sessionId: string): void {
  const store = stores.get(sessionId);
  if (store) {
    store.destroy();
    stores.delete(sessionId);
  }
}

const EMPTY_SNAPSHOT: PreviewStoreSnapshot = { ...emptyPreviewState, live: false };

/** React hook：按 sessionId 隔离的预览 store */
export function usePreviewStore(sessionId: string): PreviewStoreApi & PreviewStoreSnapshot {
  const store = getPreviewStore(sessionId);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, () => EMPTY_SNAPSHOT);
  return { ...snapshot, ...store };
}
