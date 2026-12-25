// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  destroyPreviewStore,
  getPreviewStore,
  reduceTabs,
  type PreviewState,
} from '../preview';
import { getSplitMode, setSplitMode } from '../../lib/split-prefs';
import { workbenchLayoutKey } from '../../lib/workbench-layout';

describe('preview store 多窗格扩展与持久化（F6/F5）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    destroyPreviewStore('sess-multi');
    destroyPreviewStore('sess-legacy');
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('多窗格动作：splitTab/moveTab/closePane/applyPreset/resize/active 与兼容字段', () => {
    const store = getPreviewStore('sess-multi');
    store.openGit();
    store.openFile({ filePath: 'src/a.ts', pinned: true });
    const snapshot = store.getSnapshot();
    expect(snapshot.tabs.map((tab) => tab.kind)).toEqual(['git', 'file']);
    const fileTab = snapshot.tabs.find((tab) => tab.kind === 'file')!;
    store.splitTab(fileTab.id, 'right');
    expect(store.getSnapshot().panes).toHaveLength(2);
    expect(store.getSnapshot().previewSplit?.direction).toBe('horizontal');
    expect(store.getSnapshot().activePaneId).toBe(store.getSnapshot().panes[1].id);

    store.setActivePane(store.getSnapshot().panes[0].id);
    store.resizeRoot(0.1);
    expect(store.getSnapshot().chatRatio).toBe(0.25);
    store.resizePreviewSplit(0.9);
    expect(store.getSnapshot().previewSplit?.ratio).toBe(0.75);

    store.moveTab('tab-git', store.getSnapshot().panes[1].id);
    // 源窗格仅剩被移走的标签：空窗格自动回收，标签合并到目标窗格
    expect(store.getSnapshot().panes).toHaveLength(1);
    expect(store.getSnapshot().tabs.map((tab) => tab.kind).sort()).toEqual(['file', 'git']);

    store.splitTab('tab-git', 'right');
    expect(store.getSnapshot().panes).toHaveLength(2);
    store.closePane(store.getSnapshot().panes[1].id);
    expect(store.getSnapshot().panes).toHaveLength(1);
    expect(store.getSnapshot().tabs.map((tab) => tab.kind).sort()).toEqual(['file', 'git']);

    store.applyPreset('frontend');
    expect(store.getSnapshot().panes).toHaveLength(2);
    expect(store.getSnapshot().previewSplit?.direction).toBe('vertical');
    expect(store.getSnapshot().tabs).toHaveLength(2);

    store.applyPreset('focus');
    expect(getPreviewStore('sess-multi').getSnapshot().presetId).toBe('focus');
    store.setFocusMode(false);
    expect(getPreviewStore('sess-multi').getSnapshot().presetId).toBeNull();
    store.setRootDirection('vertical');
    expect(getPreviewStore('sess-multi').getSnapshot().rootDirection).toBe('vertical');
    store.setActive(store.getSnapshot().panes[0].tabs[0].id);
    expect(store.getSnapshot().activeTabId).toBe(store.getSnapshot().panes[0].activeTabId);
  });

  it('按用户+会话持久化（100ms 合并写），恢复布局与常规标签，终端不恢复并提示', () => {
    const store = getPreviewStore('sess-multi', 'u1');
    store.setFocusMode(false);
    store.openGit();
    store.openAppPreview({ controllerId: 'ctrl-1', gatewayName: 'app', path: '/orders' });
    store.openReview('rev-1');
    store.openTerminal('secret-pty');
    store.splitTab('tab-app', 'down');
    // 100ms 合并写
    expect(localStorage.getItem(workbenchLayoutKey('u1', 'sess-multi'))).toBeNull();
    vi.advanceTimersByTime(120);
    const raw = localStorage.getItem(workbenchLayoutKey('u1', 'sess-multi'))!;
    expect(raw).toContain('"version":1');
    expect(raw).not.toContain('secret-pty');
    // 另一用户隔离
    expect(localStorage.getItem(workbenchLayoutKey('u2', 'sess-multi'))).toBeNull();
    destroyPreviewStore('sess-multi');

    const restored = getPreviewStore('sess-multi', 'u1');
    const snap = restored.getSnapshot();
    expect(snap.droppedTerminal).toBe(true);
    expect(snap.panes).toHaveLength(2);
    expect(snap.previewSplit?.direction).toBe('vertical');
    expect(snap.tabs.some((tab) => tab.kind === 'terminal')).toBe(false);
    expect(snap.tabs.map((tab) => tab.kind).sort()).toEqual(['app', 'git', 'review']);
    expect(snap.reviewOrdinals).toEqual({ 'rev-1': 1 });
    expect(snap.presetId).toBeNull();

    destroyPreviewStore('sess-multi');
    // 其他用户不读取 u1 布局
    const other = getPreviewStore('sess-multi', 'u2');
    expect(other.getSnapshot().tabs).toHaveLength(0);
    destroyPreviewStore('sess-multi');
  });

  it('无 v1 布局时兼容旧 split-prefs；destroy 仅清理内存不删除存储', () => {
    setSplitMode('sess-legacy', 'vertical');
    const store = getPreviewStore('sess-legacy', 'u1');
    const snap = store.getSnapshot();
    expect(snap.rootDirection).toBe('vertical');
    expect(snap.presetId).toBeNull();
    expect(getSplitMode('sess-legacy')).toBe('vertical');
    store.openGit();
    vi.advanceTimersByTime(120);
    const key = workbenchLayoutKey('u1', 'sess-legacy');
    expect(localStorage.getItem(key)).toContain('"kind":"git"');
    destroyPreviewStore('sess-legacy');
    expect(localStorage.getItem(key)).toContain('"kind":"git"');
  });

  it('reduceTabs 新动作兼容原 Reduce 语义（openFile/openReview/setActive/closeTab）', () => {
    let state: PreviewState = { ...getPreviewStore('sess-multi').getSnapshot() };
    state = reduceTabs(state, { type: 'openReview', reviewId: 'r1' });
    state = reduceTabs(state, { type: 'openGit' });
    expect(state.tabs.map((tab) => tab.kind)).toEqual(['review', 'git']);
    const reviewId = state.tabs[0].id;
    state = reduceTabs(state, { type: 'setActive', id: reviewId });
    expect(state.activeTabId).toBe(reviewId);
    state = reduceTabs(state, { type: 'closeTab', id: reviewId });
    expect(state.tabs.map((tab) => tab.kind)).toEqual(['git']);
    expect(state.activeTabId).toBe('tab-git');
  });
});
