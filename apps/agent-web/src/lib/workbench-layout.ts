/**
 * 多窗格工作台布局状态机（提案 §5.1 / 实现方案 F5）。
 *
 * 纯函数 reducer + 版本化本地持久化 + 视口无损折叠投影：
 * - 对话叶固定隐含；预览窗格最多 2 个；
 * - git/pr/app 全局单例；review 按 reviewId 幂等且序号会话级共享；
 * - file 未固定预览标签全工作台至多一个；terminal 跨窗格合计最多 2 个；
 * - 折叠/投影不修改已保存布局；终端连接/PTY 令牌不落持久化。
 */
import { logger } from './logger';

export type PaneId = string;
export type SplitDirection = 'horizontal' | 'vertical';
export type PresetId = 'coding' | 'frontend' | 'review' | 'focus';

export const MAX_PREVIEW_PANES = 2;
export const MAX_TERMINALS = 2;
export const ROOT_RATIO_MIN = 0.25;
export const ROOT_RATIO_MAX = 0.65;
export const ROOT_RATIO_DEFAULT = 0.4;
export const PREVIEW_SPLIT_RATIO_MIN = 0.25;
export const PREVIEW_SPLIT_RATIO_MAX = 0.75;
export const PREVIEW_SPLIT_RATIO_DEFAULT = 0.5;

export const WORKBENCH_VIEWPORT_FULL = 1280;
export const WORKBENCH_VIEWPORT_SINGLE_PREVIEW = 1024;
export const WORKBENCH_VIEWPORT_SINGLE_COLUMN = 768;

export const WORKBENCH_LAYOUT_KEY_PREFIX = 'zag:workbench-layout:v1';

export interface PreviewFileTab {
  id: string;
  kind: 'file';
  filePath: string;
  pinned: boolean;
  focusLine?: number;
  diff?: { oldText: string | null; newText: string };
  /** 每次 openFile 更新 +1：驱动内容组件重取（同文件重复读取内容刷新） */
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
  id: 'tab-git';
  kind: 'git';
}

export interface PreviewPrTab {
  id: 'tab-pr';
  kind: 'pr';
}

export interface PreviewTerminalTab {
  id: string;
  kind: 'terminal';
  ptyId: string;
  title: string;
}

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

export interface PreviewPaneState {
  id: PaneId;
  tabs: PreviewTab[];
  activeTabId: string | null;
  /** 显式拆分产生的空窗格保留放置区；其他空窗格自动回收 */
  explicitEmpty?: boolean;
}

export interface PreviewSplitState {
  direction: SplitDirection;
  ratio: number;
  firstPaneId: PaneId;
}

export interface WorkbenchLayoutState {
  version: 1;
  rootDirection: SplitDirection;
  chatRatio: number;
  previewSplit: PreviewSplitState | null;
  panes: PreviewPaneState[];
  activePaneId: PaneId | null;
  presetId: PresetId | null;
  nextReviewOrdinal: number;
  reviewOrdinals: Record<string, number>;
  live: boolean;
}

export interface OpenFileInput {
  filePath: string;
  pinned: boolean;
  focusLine?: number;
  diff?: { oldText: string | null; newText: string };
  activate?: boolean;
  paneId?: PaneId;
}

export interface OpenAppPreviewInput {
  controllerId: string;
  gatewayName?: string | null;
  path?: string;
  paneId?: PaneId;
}

export interface UpdateAppPreviewPatch {
  gatewayName?: string | null;
  path?: string;
}

export type WorkbenchAction =
  | { type: 'openFile'; input: OpenFileInput }
  | { type: 'openReview'; reviewId: string; paneId?: PaneId }
  | { type: 'openGit'; paneId?: PaneId }
  | { type: 'openPr'; paneId?: PaneId }
  | { type: 'openTerminal'; ptyId: string; title?: string; paneId?: PaneId }
  | { type: 'updateTerminalPtyId'; id: string; ptyId: string }
  | { type: 'openAppPreview'; input: OpenAppPreviewInput }
  | { type: 'updateAppPreview'; patch: UpdateAppPreviewPatch }
  | { type: 'closeTab'; id: string; paneId?: PaneId }
  | { type: 'setActive'; id: string; paneId?: PaneId }
  | { type: 'setActivePane'; paneId: PaneId }
  | { type: 'setLive'; live: boolean }
  | { type: 'moveTab'; tabId: string; targetPaneId: PaneId; index?: number }
  | { type: 'splitTab'; tabId: string; direction: 'right' | 'down' }
  | { type: 'closePane'; paneId: PaneId }
  | { type: 'resizeRoot'; ratio: number }
  | { type: 'resizePreviewSplit'; ratio: number }
  | { type: 'applyPreset'; presetId: PresetId }
  | { type: 'setPreset'; presetId: PresetId | null }
  | { type: 'setFocusMode'; focus: boolean }
  | { type: 'setRootDirection'; direction: SplitDirection };

export interface EffectiveWorkbenchLayout {
  mode: 'full' | 'single-preview' | 'single-column' | 'mobile';
  showPreview: boolean;
  rootDirection: SplitDirection;
  chatRatio: number;
  previewSplit: PreviewSplitState | null;
  panes: PreviewPaneState[];
  allPaneIds: PaneId[];
  activePaneId: PaneId | null;
  folded: boolean;
  foldedHint: string | null;
  canSwitchPane: boolean;
}

export interface TabDescriptor {
  kind: PreviewTab['kind'];
  filePath?: string;
  pinned?: boolean;
  focusLine?: number;
  reviewId?: string;
  controllerId?: string;
  gatewayName?: string | null;
  path?: string;
}

export interface LayoutSnapshot {
  rootDirection: SplitDirection;
  chatRatio: number;
  previewSplit: PreviewSplitState | null;
  paneIds: PaneId[];
  activePaneId: PaneId | null;
  presetId: PresetId | null;
  nextReviewOrdinal: number;
  reviewOrdinals: Record<string, number>;
  activeTabIndexes: Array<number | null>;
  /** 稳定 descriptor key（跨过滤/忽略 terminal 后仍能定位激活项） */
  activeTabKeys?: Array<string | null>;
  /** 显式拆分空窗格标记（保持空放置区不自动回收） */
  explicitEmpty?: boolean[];
  hadTerminalTabs?: boolean;
}

export interface PersistedWorkbenchLayout {
  version: 1;
  layout: LayoutSnapshot;
  tabs: TabDescriptor[][];
}

let idSeq = 0;
export function nextId(prefix = 'tab'): string {
  idSeq += 1;
  return `${prefix}-${Date.now()}-${idSeq}`;
}

function defaultPane(): PreviewPaneState {
  return { id: 'pane-1', tabs: [], activeTabId: null };
}

export function createDefaultLayout(overrides: Partial<WorkbenchLayoutState> = {}): WorkbenchLayoutState {
  return {
    version: 1,
    rootDirection: 'horizontal',
    chatRatio: ROOT_RATIO_DEFAULT,
    previewSplit: null,
    panes: [defaultPane()],
    activePaneId: 'pane-1',
    presetId: null,
    nextReviewOrdinal: 1,
    reviewOrdinals: {},
    live: false,
    ...overrides,
  };
}

export function clampRootRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return ROOT_RATIO_DEFAULT;
  return Math.min(ROOT_RATIO_MAX, Math.max(ROOT_RATIO_MIN, Math.round(ratio * 1000) / 1000));
}

export function clampPreviewSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return PREVIEW_SPLIT_RATIO_DEFAULT;
  return Math.min(
    PREVIEW_SPLIT_RATIO_MAX,
    Math.max(PREVIEW_SPLIT_RATIO_MIN, Math.round(ratio * 1000) / 1000),
  );
}

export function allTabs(layout: Pick<WorkbenchLayoutState, 'panes'>): PreviewTab[] {
  return layout.panes.flatMap((pane) => pane.tabs);
}

export function findTab(
  layout: Pick<WorkbenchLayoutState, 'panes'>,
  tabId: string,
): { paneIndex: number; tabIndex: number; pane: PreviewPaneState; tab: PreviewTab } | null {
  for (let paneIndex = 0; paneIndex < layout.panes.length; paneIndex += 1) {
    const pane = layout.panes[paneIndex];
    const tabIndex = pane.tabs.findIndex((tab) => tab.id === tabId);
    if (tabIndex >= 0) return { paneIndex, tabIndex, pane, tab: pane.tabs[tabIndex] };
  }
  return null;
}

function findPaneIndex(layout: Pick<WorkbenchLayoutState, 'panes' | 'activePaneId'>, paneId: PaneId | undefined): number {
  if (paneId) {
    const index = layout.panes.findIndex((pane) => pane.id === paneId);
    if (index >= 0) return index;
  }
  if (layout.activePaneId) {
    const active = layout.panes.findIndex((pane) => pane.id === layout.activePaneId);
    if (active >= 0) return active;
  }
  return layout.panes.length > 0 ? 0 : -1;
}

/** 目标窗格：显式 paneId 存在则用之；否则活动窗格；无窗格时创建首个窗格。 */
function ensureTargetPane(
  state: WorkbenchLayoutState,
  paneId?: PaneId,
): { state: WorkbenchLayoutState; paneIndex: number; created: boolean } {
  const existing = findPaneIndex(state, paneId);
  if (existing >= 0) return { state, paneIndex: existing, created: false };
  // 已达最大窗格数（2）：绝不追加第 3 个；显式 paneId 失效时回退 active/已有窗格
  if (state.panes.length >= MAX_PREVIEW_PANES) {
    const fallback = findPaneIndex(state, undefined);
    return { state, paneIndex: fallback, created: false };
  }
  const pane: PreviewPaneState = {
    id: paneId && paneId.trim().length > 0 ? paneId : nextPaneId(state),
    tabs: [],
    activeTabId: null,
  };
  const panes = [...state.panes, pane];
  return {
    state: { ...state, panes, activePaneId: state.activePaneId ?? pane.id },
    paneIndex: panes.length - 1,
    created: true,
  };
}

function nextPaneId(layout: Pick<WorkbenchLayoutState, 'panes'>): PaneId {
  const used = new Set(layout.panes.map((pane) => pane.id));
  let index = 1;
  while (used.has(`pane-${index}`)) index += 1;
  return `pane-${index}`;
}

function replacePane(
  state: WorkbenchLayoutState,
  paneIndex: number,
  pane: PreviewPaneState,
): WorkbenchLayoutState {
  return {
    ...state,
    panes: state.panes.map((item, index) => (index === paneIndex ? pane : item)),
  };
}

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

function removeTabFromPane(
  state: WorkbenchLayoutState,
  paneIndex: number,
  tabId: string,
): { state: WorkbenchLayoutState; neighborId: string | null } {
  const pane = state.panes[paneIndex];
  const index = pane.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return { state, neighborId: pane.activeTabId };
  const tabs = pane.tabs.filter((tab) => tab.id !== tabId);
  let activeTabId = pane.activeTabId;
  if (pane.activeTabId === tabId) {
    activeTabId = (tabs[index] ?? tabs[index - 1])?.id ?? null;
  }
  let next = replacePane(state, paneIndex, { ...pane, tabs, activeTabId });
  // 空窗格自动回收（显式拆分空窗格保留；唯一窗格保留为空放置区）
  if (tabs.length === 0 && !pane.explicitEmpty && next.panes.length > 1) {
    next = removePane(next, paneIndex);
  }
  return { state: next, neighborId: activeTabId };
}

function removePane(state: WorkbenchLayoutState, paneIndex: number): WorkbenchLayoutState {
  const removed = state.panes[paneIndex];
  if (!removed) return state;
  const panes = state.panes.filter((_, index) => index !== paneIndex);
  let previewSplit = state.previewSplit;
  if (previewSplit && previewSplit.firstPaneId === removed.id) {
    previewSplit = null;
  }
  if (panes.length < 2) previewSplit = null;
  let activePaneId = state.activePaneId;
  if (activePaneId === removed.id || !panes.some((pane) => pane.id === activePaneId)) {
    activePaneId = panes[Math.min(paneIndex, panes.length - 1)]?.id ?? null;
  }
  return { ...state, panes, previewSplit, activePaneId };
}

function activateLocation(
  state: WorkbenchLayoutState,
  paneIndex: number,
  tabId: string,
): WorkbenchLayoutState {
  const pane = state.panes[paneIndex];
  return {
    ...replacePane(state, paneIndex, { ...pane, activeTabId: tabId }),
    activePaneId: pane.id,
  };
}

function appendTabToTarget(
  state: WorkbenchLayoutState,
  paneIndex: number,
  tab: PreviewTab,
  activate: boolean,
): WorkbenchLayoutState {
  const pane = state.panes[paneIndex];
  const nextPane: PreviewPaneState = {
    ...pane,
    tabs: [...pane.tabs, tab],
    activeTabId: activate ? tab.id : pane.activeTabId,
    explicitEmpty: undefined,
  };
  let next = replacePane(state, paneIndex, nextPane);
  if (activate) next = { ...next, activePaneId: pane.id };
  return next;
}

function singletonTab(
  layout: Pick<WorkbenchLayoutState, 'panes'>,
  predicate: (tab: PreviewTab) => boolean,
): { paneIndex: number; tabIndex: number; tab: PreviewTab } | null {
  for (let paneIndex = 0; paneIndex < layout.panes.length; paneIndex += 1) {
    const tabIndex = layout.panes[paneIndex].tabs.findIndex(predicate);
    if (tabIndex >= 0) {
      return { paneIndex, tabIndex, tab: layout.panes[paneIndex].tabs[tabIndex] };
    }
  }
  return null;
}

export function reduceWorkbenchLayout(
  state: WorkbenchLayoutState,
  action: WorkbenchAction,
): WorkbenchLayoutState {
  switch (action.type) {
    case 'openFile': {
      const { input } = action;
      const activate = input.activate !== false;
      const prepared = ensureTargetPane(state, input.paneId);
      let next = prepared.state;
      const targetIndex = prepared.paneIndex;
      const targetPaneId = prepared.state.panes[targetIndex]?.id;
      if (targetIndex < 0) return state;
      if (input.pinned) {
        const existing = singletonTab(
          next,
          (tab) => tab.kind === 'file' && tab.pinned && tab.filePath === input.filePath,
        );
        if (existing) {
          const updated: PreviewFileTab = {
            ...(existing.tab as PreviewFileTab),
            focusLine: input.focusLine ?? (existing.tab as PreviewFileTab).focusLine,
            diff: input.diff ?? (existing.tab as PreviewFileTab).diff,
            nonce: ((existing.tab as PreviewFileTab).nonce ?? 0) + 1,
          };
          const pane = next.panes[existing.paneIndex];
          next = replacePane(next, existing.paneIndex, {
            ...pane,
            tabs: pane.tabs.map((tab) => (tab.id === updated.id ? updated : tab)),
            activeTabId: activate ? updated.id : pane.activeTabId,
          });
          if (activate) next = { ...next, activePaneId: pane.id };
          return next;
        }
        const tab: PreviewFileTab = {
          id: nextId('tab'),
          kind: 'file',
          filePath: input.filePath,
          pinned: true,
          focusLine: input.focusLine,
          diff: input.diff,
        };
        return appendTabToTarget(next, targetIndex, tab, activate);
      }
      // 读文件：跨全工作台至多一个共享预览标签；已存在则更新并移动到目标窗格
      const existing = singletonTab(next, (tab) => tab.kind === 'file' && !tab.pinned);
      if (existing) {
        const updated: PreviewFileTab = {
          ...(existing.tab as PreviewFileTab),
          filePath: input.filePath,
          focusLine: input.focusLine,
          diff: input.diff,
          nonce: ((existing.tab as PreviewFileTab).nonce ?? 0) + 1,
        };
        if (existing.paneIndex === targetIndex) {
          const pane = next.panes[targetIndex];
          next = replacePane(next, targetIndex, {
            ...pane,
            tabs: pane.tabs.map((tab) => (tab.id === updated.id ? updated : tab)),
            activeTabId: activate ? updated.id : pane.activeTabId,
          });
          return activate ? { ...next, activePaneId: pane.id } : next;
        }
        // 跨窗格移动共享预览标签
        const removed = removeTabFromPane(next, existing.paneIndex, existing.tab.id);
        next = removed.state;
        // 使用移除后在 next 中的同一 paneId 重新定位（源窗格回收时索引会变化）
        let target = targetPaneId ? next.panes.findIndex((pane) => pane.id === targetPaneId) : -1;
        if (target < 0) target = findPaneIndex(next, input.paneId);
        if (target < 0) target = ensureTargetPane(next, input.paneId).paneIndex;
        if (target < 0) return state;
        return appendTabToTarget(next, target, updated, activate);
      }
      const tab: PreviewFileTab = {
        id: nextId('tab'),
        kind: 'file',
        filePath: input.filePath,
        pinned: false,
        focusLine: input.focusLine,
        diff: input.diff,
      };
      return appendTabToTarget(next, targetIndex, tab, activate);
    }

    case 'openReview': {
      const existing = singletonTab(
        state,
        (tab) => tab.kind === 'review' && tab.reviewId === action.reviewId,
      );
      if (existing) {
        const pane = state.panes[existing.paneIndex];
        return activateLocation(state, existing.paneIndex, pane.tabs[existing.tabIndex].id);
      }
      const prepared = ensureTargetPane(state, action.paneId);
      const next = prepared.state;
      const reusedOrdinal = next.reviewOrdinals[action.reviewId];
      const reviewOrdinal = reusedOrdinal ?? next.nextReviewOrdinal;
      const tab: PreviewReviewTab = {
        id: nextId('tab'),
        kind: 'review',
        reviewId: action.reviewId,
        reviewOrdinal,
      };
      const withTab = appendTabToTarget(next, prepared.paneIndex, tab, true);
      return {
        ...withTab,
        nextReviewOrdinal: reusedOrdinal ? withTab.nextReviewOrdinal : withTab.nextReviewOrdinal + 1,
        reviewOrdinals: reusedOrdinal
          ? withTab.reviewOrdinals
          : { ...withTab.reviewOrdinals, [action.reviewId]: reviewOrdinal },
      };
    }

    case 'openGit': {
      const existing = singletonTab(state, (tab) => tab.kind === 'git');
      if (existing) {
        return activateLocation(state, existing.paneIndex, state.panes[existing.paneIndex].tabs[existing.tabIndex].id);
      }
      const prepared = ensureTargetPane(state, action.paneId);
      const tab: PreviewGitTab = { id: 'tab-git', kind: 'git' };
      return appendTabToTarget(prepared.state, prepared.paneIndex, tab, true);
    }

    case 'openPr': {
      const existing = singletonTab(state, (tab) => tab.kind === 'pr');
      if (existing) {
        return activateLocation(state, existing.paneIndex, state.panes[existing.paneIndex].tabs[existing.tabIndex].id);
      }
      const prepared = ensureTargetPane(state, action.paneId);
      const tab: PreviewPrTab = { id: 'tab-pr', kind: 'pr' };
      return appendTabToTarget(prepared.state, prepared.paneIndex, tab, true);
    }

    case 'openTerminal': {
      const tabs = allTabs(state);
      if (tabs.filter((tab) => tab.kind === 'terminal').length >= MAX_TERMINALS) return state;
      const prepared = ensureTargetPane(state, action.paneId);
      const tab: PreviewTerminalTab = {
        id: nextId('tab'),
        kind: 'terminal',
        ptyId: action.ptyId,
        title: action.title ?? nextTerminalTitle(tabs),
      };
      return appendTabToTarget(prepared.state, prepared.paneIndex, tab, true);
    }

    case 'updateTerminalPtyId': {
      const located = findTab(state, action.id);
      if (!located || located.tab.kind !== 'terminal') return state;
      const pane = state.panes[located.paneIndex];
      return replacePane(state, located.paneIndex, {
        ...pane,
        tabs: pane.tabs.map((tab) =>
          tab.id === action.id && tab.kind === 'terminal' ? { ...tab, ptyId: action.ptyId } : tab,
        ),
      });
    }

    case 'openAppPreview': {
      const existing = singletonTab(state, (tab) => tab.kind === 'app');
      if (existing) {
        const current = existing.tab as PreviewAppTab;
        const controllerChanged = current.controllerId !== action.input.controllerId;
        const gatewayName = controllerChanged
          ? action.input.gatewayName ?? null
          : action.input.gatewayName !== undefined
            ? action.input.gatewayName
            : current.gatewayName;
        const path = action.input.path !== undefined
          ? action.input.path
          : controllerChanged
            ? '/'
            : current.path;
        const updated: PreviewAppTab = {
          ...current,
          controllerId: action.input.controllerId,
          gatewayName,
          path,
        };
        const pane = state.panes[existing.paneIndex];
        const next = replacePane(state, existing.paneIndex, {
          ...pane,
          tabs: pane.tabs.map((tab) => (tab.id === current.id ? updated : tab)),
        });
        return activateLocation(next, existing.paneIndex, updated.id);
      }
      const prepared = ensureTargetPane(state, action.input.paneId);
      const tab: PreviewAppTab = {
        id: 'tab-app',
        kind: 'app',
        controllerId: action.input.controllerId,
        gatewayName: action.input.gatewayName ?? null,
        path: action.input.path ?? '/',
      };
      return appendTabToTarget(prepared.state, prepared.paneIndex, tab, true);
    }

    case 'updateAppPreview': {
      const existing = singletonTab(state, (tab) => tab.kind === 'app');
      if (!existing) return state;
      const current = existing.tab as PreviewAppTab;
      const nextGatewayName = action.patch.gatewayName !== undefined
        ? action.patch.gatewayName
        : current.gatewayName;
      const nextPath = action.patch.path !== undefined ? action.patch.path : current.path;
      if (nextGatewayName === current.gatewayName && nextPath === current.path) return state;
      const updated: PreviewAppTab = { ...current, gatewayName: nextGatewayName, path: nextPath };
      const pane = state.panes[existing.paneIndex];
      return replacePane(state, existing.paneIndex, {
        ...pane,
        tabs: pane.tabs.map((tab) => (tab.id === current.id ? updated : tab)),
      });
    }

    case 'closeTab': {
      const located = findTab(state, action.id);
      if (!located) return state;
      return removeTabFromPane(state, located.paneIndex, action.id).state;
    }

    case 'setActive': {
      const located = findTab(state, action.id);
      if (!located) return state;
      return activateLocation(state, located.paneIndex, action.id);
    }

    case 'setActivePane': {
      if (!state.panes.some((pane) => pane.id === action.paneId)) return state;
      return { ...state, activePaneId: action.paneId };
    }

    case 'setLive': {
      return { ...state, live: action.live };
    }

    case 'moveTab': {
      const located = findTab(state, action.tabId);
      if (!located) return state;
      if (!state.panes.some((pane) => pane.id === action.targetPaneId)) return state;
      const targetPane = state.panes.find((pane) => pane.id === action.targetPaneId)!;
      const tab = located.tab;
      if (located.pane.id === targetPane.id) {
        // 同窗格调整顺序
        const tabs = [...located.pane.tabs];
        const [moved] = tabs.splice(located.tabIndex, 1);
        const index = action.index === undefined
          ? tabs.length
          : Math.max(0, Math.min(action.index, tabs.length));
        tabs.splice(index, 0, moved);
        return replacePane(state, located.paneIndex, { ...located.pane, tabs, activeTabId: moved.id });
      }
      const conflict = targetPane.tabs.some(
        (item) =>
          (item.kind === 'git' && tab.kind === 'git') ||
          (item.kind === 'pr' && tab.kind === 'pr') ||
          (item.kind === 'app' && tab.kind === 'app') ||
          (item.kind === 'review' && tab.kind === 'review' && item.reviewId === tab.reviewId) ||
          (item.kind === 'file' &&
            tab.kind === 'file' &&
            item.pinned === tab.pinned &&
            (tab.pinned ? item.filePath === tab.filePath : true)),
      );
      if (conflict) return state;
      const removed = removeTabFromPane(state, located.paneIndex, tab.id);
      let next = removed.state;
      const targetIndex = next.panes.findIndex((pane) => pane.id === action.targetPaneId);
      if (targetIndex < 0) return state;
      const target = next.panes[targetIndex];
      const tabs = [...target.tabs];
      const index = action.index === undefined
        ? tabs.length
        : Math.max(0, Math.min(action.index, tabs.length));
      tabs.splice(index, 0, tab);
      next = replacePane(next, targetIndex, {
        ...target,
        tabs,
        activeTabId: tab.id,
        explicitEmpty: undefined,
      });
      return { ...next, activePaneId: target.id };
    }

    case 'splitTab': {
      const located = findTab(state, action.tabId);
      if (!located) return state;
      const direction: SplitDirection = action.direction === 'down' ? 'vertical' : 'horizontal';
      const tab = located.tab;
      if (state.panes.length === 1) {
        const source = state.panes[0];
        if (state.panes.length >= MAX_PREVIEW_PANES) return state;
        const newPaneId = nextPaneId(state);
        const sourceTabs = source.tabs.filter((item) => item.id !== tab.id);
        const sourcePane: PreviewPaneState = {
          ...source,
          tabs: sourceTabs,
          activeTabId: source.activeTabId === tab.id ? (sourceTabs[0]?.id ?? null) : source.activeTabId,
          explicitEmpty: sourceTabs.length === 0 ? true : source.explicitEmpty,
        };
        const newPane: PreviewPaneState = {
          id: newPaneId,
          tabs: [tab],
          activeTabId: tab.id,
        };
        return {
          ...state,
          panes: [sourcePane, newPane],
          previewSplit: { direction, ratio: PREVIEW_SPLIT_RATIO_DEFAULT, firstPaneId: source.id },
          activePaneId: newPaneId,
        };
      }
      // 已有 2 个窗格：仅切换拆分方向并移动到另一窗格（不创建第 3 个）
      if (located.paneIndex === 0 && state.panes[1].tabs.some((item) => item.id === tab.id)) {
        return state;
      }
      const otherIndex = located.paneIndex === 0 ? 1 : 0;
      const firstPaneId = state.panes[0].id;
      const withDirection: WorkbenchLayoutState = {
        ...state,
        previewSplit: {
          direction,
          ratio: state.previewSplit?.ratio ?? PREVIEW_SPLIT_RATIO_DEFAULT,
          firstPaneId,
        },
      };
      if (located.paneIndex === otherIndex) return withDirection;
      const otherPane = withDirection.panes[otherIndex];
      const conflict = otherPane.tabs.some(
        (item) =>
          (item.kind === 'git' && tab.kind === 'git') ||
          (item.kind === 'pr' && tab.kind === 'pr') ||
          (item.kind === 'app' && tab.kind === 'app'),
      );
      if (conflict) return withDirection;
      const preservedSource: WorkbenchLayoutState = {
        ...withDirection,
        panes: withDirection.panes.map((pane, index) =>
          index === located.paneIndex ? { ...pane, explicitEmpty: true } : pane,
        ),
      };
      const removed = removeTabFromPane(preservedSource, located.paneIndex, tab.id);
      let next = removed.state;
      const target = next.panes[otherIndex];
      if (!target) return withDirection;
      next = replacePane(next, otherIndex, {
        ...target,
        tabs: [...target.tabs, tab],
        activeTabId: tab.id,
        explicitEmpty: undefined,
      });
      return {
        ...next,
        activePaneId: target.id,
        previewSplit: { ...withDirection.previewSplit!, firstPaneId: next.panes[0].id },
      };
    }

    case 'closePane': {
      const paneIndex = state.panes.findIndex((pane) => pane.id === action.paneId);
      if (paneIndex < 0) return state;
      if (state.panes.length === 1) {
        return {
          ...state,
          panes: [],
          activePaneId: null,
          previewSplit: null,
          presetId: 'focus',
        };
      }
      const closed = state.panes[paneIndex];
      const remainingIndex = paneIndex === 0 ? 1 : 0;
      const remaining = state.panes[remainingIndex];
      const tabs = [...remaining.tabs];
      for (const tab of closed.tabs) {
        const duplicate = tabs.some(
          (item) =>
            item.id === tab.id ||
            (item.kind === 'git' && tab.kind === 'git') ||
            (item.kind === 'pr' && tab.kind === 'pr') ||
            (item.kind === 'app' && tab.kind === 'app') ||
            (item.kind === 'review' && tab.kind === 'review' && item.reviewId === tab.reviewId),
        );
        if (!duplicate) tabs.push(tab);
      }
      let activeTabId = remaining.activeTabId;
      if (!activeTabId || !tabs.some((tab) => tab.id === activeTabId)) {
        activeTabId = closed.activeTabId && tabs.some((tab) => tab.id === closed.activeTabId)
          ? closed.activeTabId
          : tabs[0]?.id ?? null;
      }
      return {
        ...state,
        panes: [{ ...remaining, tabs, activeTabId }],
        previewSplit: null,
        activePaneId: remaining.id,
      };
    }

    case 'resizeRoot':
      return { ...state, chatRatio: clampRootRatio(action.ratio) };

    case 'resizePreviewSplit': {
      if (!state.previewSplit) return state;
      return {
        ...state,
        previewSplit: { ...state.previewSplit, ratio: clampPreviewSplitRatio(action.ratio) },
      };
    }

    case 'setPreset':
      return { ...state, presetId: action.presetId };

    case 'applyPreset': {
      if (action.presetId === 'focus') {
        return { ...state, presetId: 'focus' };
      }
      const tabs = allTabs(state);
      const previousActive = state.activePaneId
        ? state.panes.find((pane) => pane.id === state.activePaneId)?.activeTabId ?? null
        : null;
      const existingPaneIds = state.panes.map((pane) => pane.id);
      const paneAId = existingPaneIds[0] ?? nextPaneId(state);
      const needTwo = action.presetId === 'frontend' || action.presetId === 'review';
      const paneBId = needTwo
        ? existingPaneIds[1] ?? (() => {
            const used = new Set([paneAId, ...existingPaneIds]);
            let index = 2;
            while (used.has(`pane-${index}`)) index += 1;
            return `pane-${index}`;
          })()
        : null;
      const aTabs: PreviewTab[] = [];
      const bTabs: PreviewTab[] = [];
      if (action.presetId === 'coding') {
        aTabs.push(...tabs);
      } else if (action.presetId === 'frontend') {
        for (const tab of tabs) {
          if (tab.kind === 'app') aTabs.push(tab);
          else if (tab.kind === 'terminal') bTabs.push(tab);
          else aTabs.push(tab);
        }
      } else {
        for (const tab of tabs) {
          if (tab.kind === 'file' || tab.kind === 'app') bTabs.push(tab);
          else aTabs.push(tab);
        }
      }
      const activeIn = (list: PreviewTab[]): string | null => {
        if (previousActive && list.some((tab) => tab.id === previousActive)) return previousActive;
        return list[0]?.id ?? null;
      };
      const paneA: PreviewPaneState = {
        id: paneAId,
        tabs: aTabs,
        activeTabId: activeIn(aTabs),
        explicitEmpty: aTabs.length === 0 ? true : undefined,
      };
      const panes = [paneA];
      if (needTwo && paneBId) {
        panes.push({
          id: paneBId,
          tabs: bTabs,
          activeTabId: activeIn(bTabs),
          explicitEmpty: bTabs.length === 0 ? true : undefined,
        });
      }
      let activePaneId = paneAId;
      if (previousActive && bTabs.some((tab) => tab.id === previousActive) && paneBId) {
        activePaneId = paneBId;
      } else if (paneBId && state.activePaneId === paneBId) {
        activePaneId = paneBId;
      }
      const presetConfig =
        action.presetId === 'coding'
          ? { rootDirection: 'horizontal' as const, chatRatio: 0.38, previewSplit: null }
          : action.presetId === 'frontend'
            ? {
                rootDirection: 'horizontal' as const,
                chatRatio: 0.38,
                previewSplit: {
                  direction: 'vertical' as const,
                  ratio: PREVIEW_SPLIT_RATIO_DEFAULT,
                  firstPaneId: paneAId,
                },
              }
            : {
                rootDirection: 'horizontal' as const,
                chatRatio: 0.32,
                previewSplit: {
                  direction: 'horizontal' as const,
                  ratio: 0.53,
                  firstPaneId: paneAId,
                },
              };
      return {
        ...state,
        ...presetConfig,
        panes,
        activePaneId,
        presetId: action.presetId,
      };
    }

    case 'setFocusMode': {
      if (action.focus) return { ...state, presetId: 'focus' };
      return state.presetId === 'focus' ? { ...state, presetId: null } : state;
    }

    case 'setRootDirection': {
      if (state.rootDirection === action.direction && state.presetId !== 'focus') return state;
      return {
        ...state,
        rootDirection: action.direction,
        presetId: state.presetId === 'focus' ? null : state.presetId,
      };
    }

    default:
      return state;
  }
}

export function moveTab(
  state: WorkbenchLayoutState,
  tabId: string,
  targetPaneId: PaneId,
  index?: number,
): WorkbenchLayoutState {
  return reduceWorkbenchLayout(state, { type: 'moveTab', tabId, targetPaneId, index });
}

export function splitTab(
  state: WorkbenchLayoutState,
  tabId: string,
  direction: 'right' | 'down',
): WorkbenchLayoutState {
  return reduceWorkbenchLayout(state, { type: 'splitTab', tabId, direction });
}

export function closePane(state: WorkbenchLayoutState, paneId: PaneId): WorkbenchLayoutState {
  return reduceWorkbenchLayout(state, { type: 'closePane', paneId });
}

export function applyPreset(state: WorkbenchLayoutState, presetId: PresetId): WorkbenchLayoutState {
  return reduceWorkbenchLayout(state, { type: 'applyPreset', presetId });
}

export function resizeRoot(state: WorkbenchLayoutState, ratio: number): WorkbenchLayoutState {
  return reduceWorkbenchLayout(state, { type: 'resizeRoot', ratio });
}

export function resizePreviewSplit(state: WorkbenchLayoutState, ratio: number): WorkbenchLayoutState {
  return reduceWorkbenchLayout(state, { type: 'resizePreviewSplit', ratio });
}

export function setActivePane(state: WorkbenchLayoutState, paneId: PaneId): WorkbenchLayoutState {
  return reduceWorkbenchLayout(state, { type: 'setActivePane', paneId });
}

export function setPreset(state: WorkbenchLayoutState, presetId: PresetId | null): WorkbenchLayoutState {
  return reduceWorkbenchLayout(state, { type: 'setPreset', presetId });
}

export function setFocusMode(state: WorkbenchLayoutState, focus: boolean): WorkbenchLayoutState {
  return reduceWorkbenchLayout(state, { type: 'setFocusMode', focus });
}

export function setRootDirection(
  state: WorkbenchLayoutState,
  direction: SplitDirection,
): WorkbenchLayoutState {
  return reduceWorkbenchLayout(state, { type: 'setRootDirection', direction });
}

/**
 * 响应式无损折叠投影：仅影响渲染，不写回持久化 layout。
 */
export function projectEffectiveLayout(
  layout: WorkbenchLayoutState,
  viewportWidth: number,
): EffectiveWorkbenchLayout {
  const focused = layout.presetId === 'focus';
  const activePane =
    layout.panes.find((pane) => pane.id === layout.activePaneId) ?? layout.panes[0] ?? null;
  const allPaneIds = layout.panes.map((pane) => pane.id);
  if (viewportWidth < WORKBENCH_VIEWPORT_SINGLE_COLUMN) {
    return {
      mode: 'mobile',
      showPreview: false,
      rootDirection: layout.rootDirection,
      chatRatio: layout.chatRatio,
      previewSplit: null,
      panes: [],
      allPaneIds,
      activePaneId: activePane?.id ?? null,
      folded: layout.panes.length > 1,
      foldedHint: layout.panes.length > 1 ? '布局已保留，窗口变宽自动恢复' : null,
      canSwitchPane: false,
    };
  }
  if (viewportWidth < WORKBENCH_VIEWPORT_SINGLE_PREVIEW) {
    return {
      mode: 'single-column',
      showPreview: !focused && Boolean(activePane),
      rootDirection: layout.rootDirection,
      chatRatio: layout.chatRatio,
      previewSplit: null,
      panes: activePane ? [activePane] : [],
      allPaneIds,
      activePaneId: activePane?.id ?? null,
      folded: layout.panes.length > 1,
      foldedHint: layout.panes.length > 1 ? '布局已保留，窗口变宽自动恢复' : null,
      canSwitchPane: false,
    };
  }
  if (viewportWidth < WORKBENCH_VIEWPORT_FULL) {
    return {
      mode: 'single-preview',
      showPreview: !focused && Boolean(activePane),
      rootDirection: layout.rootDirection,
      chatRatio: layout.chatRatio,
      previewSplit: null,
      panes: activePane ? [activePane] : [],
      allPaneIds,
      activePaneId: activePane?.id ?? null,
      folded: layout.panes.length > 1,
      foldedHint: layout.panes.length > 1 ? '布局已保留，窗口变宽自动恢复' : null,
      canSwitchPane: layout.panes.length > 1,
    };
  }
  return {
    mode: 'full',
    showPreview: !focused && layout.panes.length > 0,
    rootDirection: layout.rootDirection,
    chatRatio: layout.chatRatio,
    previewSplit: layout.panes.length > 1 ? layout.previewSplit : null,
    panes: layout.panes,
    allPaneIds,
    activePaneId: activePane?.id ?? null,
    folded: false,
    foldedHint: null,
    canSwitchPane: layout.panes.length > 1,
  };
}

function descriptorForTab(tab: PreviewTab): TabDescriptor {
  switch (tab.kind) {
    case 'file':
      return {
        kind: 'file',
        filePath: tab.filePath,
        pinned: tab.pinned,
        focusLine: tab.focusLine,
      };
    case 'review':
      return { kind: 'review', reviewId: tab.reviewId };
    case 'app':
      return {
        kind: 'app',
        controllerId: tab.controllerId,
        gatewayName: tab.gatewayName,
        path: tab.path,
      };
    case 'terminal':
      // 仅保留类型占位用于恢复提示；标题/PTY 令牌/连接不落存储
      return { kind: 'terminal' };
    default:
      return { kind: tab.kind };
  }
}

function descriptorKey(descriptor: TabDescriptor): string {
  switch (descriptor.kind) {
    case 'file':
      return `file:${descriptor.pinned ? 'pinned' : 'preview'}:${descriptor.filePath}`;
    case 'review':
      return `review:${descriptor.reviewId}`;
    case 'app':
      return `app:${descriptor.controllerId}`;
    case 'git':
      return 'git';
    case 'pr':
      return 'pr';
    case 'terminal':
      return 'terminal';
    default:
      return String(descriptor.kind);
  }
}

/** 序列化为版本化本地存储结构（不存 PTY 令牌/临时 diff 正文/终端标题）。 */
export function serializeWorkbenchLayout(layout: WorkbenchLayoutState): PersistedWorkbenchLayout {
  const all = allTabs(layout);
  const layoutSnapshot: LayoutSnapshot = {
    rootDirection: layout.rootDirection,
    chatRatio: clampRootRatio(layout.chatRatio),
    previewSplit: layout.previewSplit
      ? {
          direction: layout.previewSplit.direction,
          ratio: clampPreviewSplitRatio(layout.previewSplit.ratio),
          firstPaneId: layout.previewSplit.firstPaneId,
        }
      : null,
    paneIds: layout.panes.map((pane) => pane.id),
    activePaneId: layout.activePaneId,
    presetId: layout.presetId,
    nextReviewOrdinal: layout.nextReviewOrdinal,
    reviewOrdinals: layout.reviewOrdinals,
    activeTabIndexes: layout.panes.map((pane) => {
      if (!pane.activeTabId) return null;
      const index = pane.tabs.findIndex((tab) => tab.id === pane.activeTabId);
      return index >= 0 ? index : null;
    }),
    activeTabKeys: layout.panes.map((pane) => {
      if (!pane.activeTabId) return null;
      const tab = pane.tabs.find((item) => item.id === pane.activeTabId);
      return tab ? descriptorKey(descriptorForTab(tab)) : null;
    }),
    explicitEmpty: layout.panes.map((pane) => pane.explicitEmpty === true),
    hadTerminalTabs: all.some((tab) => tab.kind === 'terminal') || undefined,
  };
  return {
    version: 1,
    layout: layoutSnapshot,
    tabs: layout.panes.map((pane) => pane.tabs.map(descriptorForTab)),
  };
}

function isValidRouteString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 2000;
}

/**
 * 恢复校验：结构/版本/范围合法性；忽略 terminal/未知 kind；非法整体返回 null。
 */
export function restoreWorkbenchLayout(
  payload: unknown,
): { layout: WorkbenchLayoutState; droppedTerminal: boolean } | null {
  if (!payload || typeof payload !== 'object') return null;
  const raw = payload as Partial<PersistedWorkbenchLayout>;
  if (raw.version !== 1) return null;
  if (!raw.layout || typeof raw.layout !== 'object' || !Array.isArray(raw.tabs)) return null;
  const snapshot = raw.layout as Partial<LayoutSnapshot>;
  const paneIds = snapshot.paneIds;
  if (!Array.isArray(paneIds) || paneIds.length === 0 || paneIds.length > MAX_PREVIEW_PANES) return null;
  if (!paneIds.every((id) => typeof id === 'string' && id.length > 0)) return null;
  if (new Set(paneIds).size !== paneIds.length) return null;
  if (!Array.isArray(raw.tabs) || raw.tabs.length !== paneIds.length) return null;
  const rootDirection = snapshot.rootDirection === 'vertical' ? 'vertical' : 'horizontal';
  const chatRatio = clampRootRatio(typeof snapshot.chatRatio === 'number' ? snapshot.chatRatio : ROOT_RATIO_DEFAULT);
  const presetId = snapshot.presetId === 'coding' || snapshot.presetId === 'frontend' || snapshot.presetId === 'review' || snapshot.presetId === 'focus'
    ? snapshot.presetId
    : null;
  const nextReviewOrdinal = Number.isInteger(snapshot.nextReviewOrdinal) && (snapshot.nextReviewOrdinal as number) >= 1
    ? (snapshot.nextReviewOrdinal as number)
    : 1;
  const reviewOrdinals: Record<string, number> = {};
  if (snapshot.reviewOrdinals && typeof snapshot.reviewOrdinals === 'object') {
    for (const [key, value] of Object.entries(snapshot.reviewOrdinals)) {
      if (typeof value === 'number' && Number.isInteger(value) && value >= 1) reviewOrdinals[key] = value;
    }
  }
  let droppedTerminal = false;
  const panes: PreviewPaneState[] = [];
  let maxOrdinal = nextReviewOrdinal - 1;
  for (let paneIndex = 0; paneIndex < paneIds.length; paneIndex += 1) {
    const paneId = paneIds[paneIndex];
    const descriptors = raw.tabs[paneIndex];
    if (!Array.isArray(descriptors)) return null;
    const kept: Array<{ tab: PreviewTab; key: string; originalIndex: number }> = [];
    const pushKept = (tab: PreviewTab, key: string, originalIndex: number): void => {
      kept.push({ tab, key, originalIndex });
    };
    for (let originalIndex = 0; originalIndex < descriptors.length; originalIndex += 1) {
      const descriptor = descriptors[originalIndex];
      if (!descriptor || typeof descriptor !== 'object') continue;
      const kind = (descriptor as TabDescriptor).kind;
      const key = descriptorKey(descriptor as TabDescriptor);
      if (kind === 'terminal') {
        droppedTerminal = true;
        continue;
      }
      if (kind === 'file') {
        const filePath = (descriptor as TabDescriptor).filePath;
        if (typeof filePath !== 'string' || filePath.length === 0) continue;
        const pinned = (descriptor as TabDescriptor).pinned === true;
        const exists = allTabs({ panes }).some((tab) =>
          tab.kind === 'file' && tab.pinned === pinned && (pinned ? tab.filePath === filePath : !tab.pinned),
        ) || kept.some(({ tab }) =>
          tab.kind === 'file' && tab.pinned === pinned && (pinned ? tab.filePath === filePath : !tab.pinned),
        );
        if (exists) continue;
        pushKept({
          id: nextId('tab'),
          kind: 'file',
          filePath,
          pinned,
          focusLine: typeof (descriptor as TabDescriptor).focusLine === 'number' ? (descriptor as TabDescriptor).focusLine : undefined,
        }, key, originalIndex);
      } else if (kind === 'review') {
        const reviewId = (descriptor as TabDescriptor).reviewId;
        if (typeof reviewId !== 'string' || reviewId.length === 0) continue;
        const exists = allTabs({ panes }).some((tab) => tab.kind === 'review' && tab.reviewId === reviewId) ||
          kept.some(({ tab }) => tab.kind === 'review' && tab.reviewId === reviewId);
        if (exists) continue;
        const ordinal = reviewOrdinals[reviewId];
        if (ordinal === undefined) continue;
        maxOrdinal = Math.max(maxOrdinal, ordinal);
        pushKept({ id: nextId('tab'), kind: 'review', reviewId, reviewOrdinal: ordinal }, key, originalIndex);
      } else if (kind === 'git') {
        if (allTabs({ panes }).some((tab) => tab.kind === 'git') || kept.some(({ tab }) => tab.kind === 'git')) continue;
        pushKept({ id: 'tab-git', kind: 'git' }, key, originalIndex);
      } else if (kind === 'pr') {
        if (allTabs({ panes }).some((tab) => tab.kind === 'pr') || kept.some(({ tab }) => tab.kind === 'pr')) continue;
        pushKept({ id: 'tab-pr', kind: 'pr' }, key, originalIndex);
      } else if (kind === 'app') {
        const controllerId = (descriptor as TabDescriptor).controllerId;
        if (typeof controllerId !== 'string' || controllerId.length === 0) continue;
        if (allTabs({ panes }).some((tab) => tab.kind === 'app') || kept.some(({ tab }) => tab.kind === 'app')) continue;
        const path = (descriptor as TabDescriptor).path;
        pushKept({
          id: 'tab-app',
          kind: 'app',
          controllerId,
          gatewayName: (descriptor as TabDescriptor).gatewayName ?? null,
          path: typeof path === 'string' && path.startsWith('/') ? path : '/',
        }, key, originalIndex);
      }
    }
    const tabs = kept.map((entry) => entry.tab);
    const activeKey = snapshot.activeTabKeys?.[paneIndex];
    const activeIndex = snapshot.activeTabIndexes?.[paneIndex];
    let activeTabId: string | null = null;
    if (typeof activeKey === 'string') {
      activeTabId = kept.find((entry) => entry.key === activeKey)?.tab.id ?? null;
    }
    if (!activeTabId && typeof activeKey === 'string') {
      const targetOriginalIndex = descriptors.findIndex(
        (descriptor) => descriptor && typeof descriptor === 'object' && descriptorKey(descriptor as TabDescriptor) === activeKey,
      );
      if (targetOriginalIndex >= 0) {
        const nextKept = kept.find((entry) => entry.originalIndex > targetOriginalIndex)
          ?? [...kept].reverse().find((entry) => entry.originalIndex < targetOriginalIndex)
          ?? kept[0];
        activeTabId = nextKept?.tab.id ?? null;
      }
    }
    if (!activeTabId && typeof activeIndex === 'number') {
      const exact = kept.find((entry) => entry.originalIndex === activeIndex);
      if (exact) activeTabId = exact.tab.id;
      else {
        const nextKept = kept.find((entry) => entry.originalIndex > activeIndex)
          ?? [...kept].reverse().find((entry) => entry.originalIndex < activeIndex)
          ?? kept[0];
        activeTabId = nextKept?.tab.id ?? null;
      }
    }
    if (!activeTabId) activeTabId = kept[0]?.tab.id ?? null;
    const explicitEmpty = snapshot.explicitEmpty?.[paneIndex] === true ? true : undefined;
    panes.push({ id: paneId, tabs, activeTabId, explicitEmpty });
  }
  const activePaneId = typeof snapshot.activePaneId === 'string' && panes.some((pane) => pane.id === snapshot.activePaneId)
    ? snapshot.activePaneId
    : panes[0]?.id ?? null;
  let previewSplit: PreviewSplitState | null = null;
  if (panes.length === 2) {
    const rawSplit = snapshot.previewSplit;
    previewSplit = rawSplit && typeof rawSplit === 'object'
      ? {
          direction: rawSplit.direction === 'vertical' ? 'vertical' : 'horizontal',
          ratio: clampPreviewSplitRatio(typeof rawSplit.ratio === 'number' ? rawSplit.ratio : PREVIEW_SPLIT_RATIO_DEFAULT),
          firstPaneId: panes.some((pane) => pane.id === rawSplit.firstPaneId) ? rawSplit.firstPaneId : panes[0].id,
        }
      : { direction: 'horizontal', ratio: PREVIEW_SPLIT_RATIO_DEFAULT, firstPaneId: panes[0].id };
  }
  return {
    layout: {
      version: 1,
      rootDirection,
      chatRatio,
      previewSplit,
      panes,
      activePaneId,
      presetId,
      nextReviewOrdinal: Math.max(nextReviewOrdinal, maxOrdinal + 1),
      reviewOrdinals,
      live: false,
    },
    droppedTerminal,
  };
}

export function workbenchLayoutKey(userId: string, sessionId: string): string {
  return `${WORKBENCH_LAYOUT_KEY_PREFIX}:${userId}:${sessionId}`;
}

export function parsePersistedWorkbenchLayout(
  raw: string | null,
): { layout: WorkbenchLayoutState; droppedTerminal: boolean } | null {
  if (!raw) return null;
  try {
    return restoreWorkbenchLayout(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function readStoredWorkbenchLayout(
  userId: string,
  sessionId: string,
): { layout: WorkbenchLayoutState; droppedTerminal: boolean } | null {
  if (typeof localStorage === 'undefined') return null;
  const key = workbenchLayoutKey(userId, sessionId);
  let raw: string | null;
  try {
    raw = localStorage.getItem(key);
  } catch (error) {
    logger.warn({ err: error }, 'workbench layout read failed');
    return null;
  }
  if (!raw) return null;
  const parsed = parsePersistedWorkbenchLayout(raw);
  if (!parsed) {
    try {
      localStorage.removeItem(key);
    } catch {
      // 忽略隐私模式/配额异常
    }
    return null;
  }
  return parsed;
}

export function writeStoredWorkbenchLayout(
  userId: string,
  sessionId: string,
  layout: WorkbenchLayoutState,
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      workbenchLayoutKey(userId, sessionId),
      JSON.stringify(serializeWorkbenchLayout(layout)),
    );
  } catch (error) {
    logger.warn({ err: error }, 'workbench layout write failed');
  }
}

/** 解析工作区/会话路由 helper：供最近访问与命令面板复用。 */
export function isInternalRoute(route: string): boolean {
  if (!isValidRouteString(route)) return false;
  if (!route.startsWith('/') || route.startsWith('//')) return false;
  if (route.includes('\\')) return false;
  return !/^(?:[a-z][a-z0-9+.-]*:)/i.test(route);
}
