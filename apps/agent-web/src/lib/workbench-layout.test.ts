import { describe, expect, it, beforeEach } from 'vitest';
import {
  applyPreset,
  createDefaultLayout,
  closePane,
  findTab,
  moveTab,
  projectEffectiveLayout,
  readStoredWorkbenchLayout,
  reduceWorkbenchLayout,
  resizePreviewSplit,
  resizeRoot,
  serializeWorkbenchLayout,
  restoreWorkbenchLayout,
  splitTab,
  writeStoredWorkbenchLayout,
  workbenchLayoutKey,
  type WorkbenchLayoutState,
} from './workbench-layout';

function openGit(state: WorkbenchLayoutState, paneId?: string) {
  return reduceWorkbenchLayout(state, { type: 'openGit', paneId });
}

describe('workbench-layout 多窗格状态机（F5）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('默认布局为单窗格、横向、比例默认，版本为 1', () => {
    const layout = createDefaultLayout();
    expect(layout.version).toBe(1);
    expect(layout.rootDirection).toBe('horizontal');
    expect(layout.panes).toHaveLength(1);
    expect(layout.activePaneId).toBe(layout.panes[0].id);
    expect(layout.chatRatio).toBe(0.4);
  });

  it('单例标签 git/pr/app 跨窗格唯一，重复打开激活已有窗格而不是新建', () => {
    let layout = createDefaultLayout();
    layout = openGit(layout);
    const paneA = layout.panes[0].id;
    layout = splitTab(layout, 'tab-git', 'right');
    expect(layout.panes).toHaveLength(2);
    // git 已移动到 B 窗格
    expect(layout.panes[0].tabs).toHaveLength(0);
    expect(layout.panes[1].tabs.map((tab) => tab.kind)).toEqual(['git']);
    layout = reduceWorkbenchLayout(layout, { type: 'setActivePane', paneId: paneA });
    layout = openGit(layout);
    expect(layout.panes.flatMap((pane) => pane.tabs).filter((tab) => tab.kind === 'git')).toHaveLength(1);
    expect(layout.activePaneId).toBe(layout.panes[1].id);
    expect(layout.panes[1].activeTabId).toBe('tab-git');
  });

  it('未固定文件预览全工作台至多一个；固定文件同路径就地更新', () => {
    let layout = createDefaultLayout();
    layout = reduceWorkbenchLayout(layout, { type: 'openFile', input: { filePath: 'a.ts', pinned: false } });
    const previewId = layout.panes[0].tabs[0].id;
    layout = splitTab(layout, previewId, 'right');
    layout = reduceWorkbenchLayout(layout, { type: 'setActivePane', paneId: layout.panes[0].id });
    layout = reduceWorkbenchLayout(layout, { type: 'openFile', input: { filePath: 'b.ts', pinned: false } });
    expect(layout.panes.flatMap((pane) => pane.tabs).filter((tab) => tab.kind === 'file' && !tab.pinned)).toHaveLength(1);
    expect(layout.panes.flatMap((pane) => pane.tabs).find((tab) => tab.kind === 'file' && !tab.pinned)).toMatchObject({
      filePath: 'b.ts',
      nonce: 1,
    });
    layout = reduceWorkbenchLayout(layout, { type: 'openFile', input: { filePath: 'pinned.ts', pinned: true } });
    layout = reduceWorkbenchLayout(layout, {
      type: 'openFile',
      input: { filePath: 'pinned.ts', pinned: true, focusLine: 9 },
    });
    const pinned = layout.panes.flatMap((pane) => pane.tabs).filter((tab) => tab.kind === 'file' && tab.pinned);
    expect(pinned).toHaveLength(1);
    expect(pinned[0]).toMatchObject({ focusLine: 9, nonce: 1 });
  });

  it('终端跨窗格全局上限 2 个，关闭后序号复用', () => {
    let layout = createDefaultLayout();
    layout = reduceWorkbenchLayout(layout, { type: 'openTerminal', ptyId: 'p1' });
    layout = splitTab(layout, layout.panes[0].tabs[0].id, 'down');
    layout = reduceWorkbenchLayout(layout, { type: 'setActivePane', paneId: layout.panes[0].id });
    layout = reduceWorkbenchLayout(layout, { type: 'openTerminal', ptyId: 'p2' });
    layout = reduceWorkbenchLayout(layout, { type: 'openTerminal', ptyId: 'p3' });
    expect(layout.panes.flatMap((pane) => pane.tabs).filter((tab) => tab.kind === 'terminal')).toHaveLength(2);
    const firstTerminal = layout.panes
      .flatMap((pane) => pane.tabs)
      .find((tab) => tab.kind === 'terminal' && tab.ptyId === 'p1')!;
    layout = reduceWorkbenchLayout(layout, { type: 'closeTab', id: firstTerminal.id });
    layout = reduceWorkbenchLayout(layout, { type: 'openTerminal', ptyId: 'p4' });
    const terminals = layout.panes
      .flatMap((pane) => pane.tabs)
      .filter((tab) => tab.kind === 'terminal')
      .map((tab) => (tab.kind === 'terminal' ? tab.title : ''));
    expect(terminals.sort()).toEqual(['终端 1', '终端 2']);
  });

  it('Review 按 reviewId 幂等且序号会话级共享', () => {
    let layout = createDefaultLayout();
    layout = reduceWorkbenchLayout(layout, { type: 'openReview', reviewId: 'r1' });
    layout = reduceWorkbenchLayout(layout, { type: 'openReview', reviewId: 'r1' });
    expect(layout.panes.flatMap((pane) => pane.tabs)).toHaveLength(1);
    layout = reduceWorkbenchLayout(layout, { type: 'openReview', reviewId: 'r2' });
    layout = reduceWorkbenchLayout(layout, { type: 'openReview', reviewId: 'r3' });
    expect(layout.reviewOrdinals).toEqual({ r1: 1, r2: 2, r3: 3 });
    expect(layout.nextReviewOrdinal).toBe(4);
    const r2 = layout.panes.flatMap((pane) => pane.tabs).find((tab) => tab.kind === 'review' && tab.reviewId === 'r2')!;
    layout = reduceWorkbenchLayout(layout, { type: 'closeTab', id: r2.id });
    layout = reduceWorkbenchLayout(layout, { type: 'openReview', reviewId: 'r2' });
    expect(
      layout.panes.flatMap((pane) => pane.tabs).find((tab) => tab.kind === 'review' && tab.reviewId === 'r2'),
    ).toMatchObject({ reviewOrdinal: 2 });
    expect(layout.nextReviewOrdinal).toBe(4);
  });

  it('splitTab 最多创建 2 个预览窗格；right/down 映射水平/垂直拆分方向', () => {
    let layout = createDefaultLayout();
    layout = openGit(layout);
    layout = reduceWorkbenchLayout(layout, { type: 'openFile', input: { filePath: 'a.ts', pinned: true } });
    const fileId = layout.panes[0].tabs.find((tab) => tab.kind === 'file')!.id;
    layout = splitTab(layout, fileId, 'right');
    expect(layout.panes).toHaveLength(2);
    expect(layout.previewSplit).toMatchObject({ direction: 'horizontal', firstPaneId: layout.panes[0].id });
    // 已有 2 窗格：仅切换方向并移动标签，不创建第 3 个
    layout = splitTab(layout, 'tab-git', 'down');
    expect(layout.panes).toHaveLength(2);
    expect(layout.previewSplit?.direction).toBe('vertical');
    expect(layout.panes.flatMap((pane) => pane.tabs)).toHaveLength(2);
  });

  it('moveTab 跨窗格保留标签身份与顺序，单例冲突时拒绝', () => {
    let layout = createDefaultLayout();
    layout = openGit(layout);
    layout = reduceWorkbenchLayout(layout, { type: 'openFile', input: { filePath: 'a.ts', pinned: true } });
    const fileId = layout.panes[0].tabs.find((tab) => tab.kind === 'file')!.id;
    layout = splitTab(layout, fileId, 'right');
    layout = moveTab(layout, fileId, layout.panes[0].id);
    expect(findTab(layout, fileId)?.pane.id).toBe(layout.panes[0].id);
    expect(layout.panes.flatMap((pane) => pane.tabs)).toHaveLength(2);
    const conflictLayout: WorkbenchLayoutState = {
      ...createDefaultLayout(),
      panes: [
        {
          id: 'pane-1',
          tabs: [{ id: 'file-a', kind: 'file', filePath: 'a.ts', pinned: true }],
          activeTabId: 'file-a',
        },
        {
          id: 'pane-2',
          tabs: [
            { id: 'file-b', kind: 'file', filePath: 'a.ts', pinned: true },
            { id: 'tab-pr', kind: 'pr' },
          ],
          activeTabId: 'file-b',
        },
      ],
      previewSplit: { direction: 'horizontal', ratio: 0.5, firstPaneId: 'pane-1' },
      activePaneId: 'pane-2',
    };
    expect(moveTab(conflictLayout, 'file-a', 'pane-2')).toBe(conflictLayout);
  });

  it('closePane 合并标签到另一窗格；关闭唯一窗格进入专注空态', () => {
    let layout = createDefaultLayout();
    layout = openGit(layout);
    layout = reduceWorkbenchLayout(layout, { type: 'openFile', input: { filePath: 'a.ts', pinned: true } });
    const fileId = layout.panes[0].tabs.find((tab) => tab.kind === 'file')!.id;
    layout = splitTab(layout, fileId, 'right');
    const closingPaneId = layout.panes[1].id;
    layout = closePane(layout, closingPaneId);
    expect(layout.panes).toHaveLength(1);
    expect(layout.panes[0].tabs.map((tab) => tab.kind).sort()).toEqual(['file', 'git']);
    const onlyPaneId = layout.panes[0].id;
    layout = closePane(layout, onlyPaneId);
    expect(layout.panes).toHaveLength(0);
    expect(layout.activePaneId).toBeNull();
    expect(layout.presetId).toBe('focus');
  });

  it('预设 coding/frontend/review 不丢标签；frontend/review 分配到双窗格；focus 保留原布局', () => {
    let layout = createDefaultLayout();
    layout = reduceWorkbenchLayout(layout, { type: 'openAppPreview', input: { controllerId: 'c1' } });
    layout = reduceWorkbenchLayout(layout, { type: 'openTerminal', ptyId: 'p1' });
    layout = reduceWorkbenchLayout(layout, { type: 'openReview', reviewId: 'r1' });
    layout = reduceWorkbenchLayout(layout, { type: 'openFile', input: { filePath: 'f.ts', pinned: true } });
    layout = reduceWorkbenchLayout(layout, { type: 'openGit' });
    const beforeKinds = layout.panes.flatMap((pane) => pane.tabs).map((tab) => tab.kind).sort();
    const frontend = applyPreset(layout, 'frontend');
    expect(frontend.panes).toHaveLength(2);
    expect(frontend.previewSplit).toMatchObject({ direction: 'vertical', ratio: 0.5 });
    expect(frontend.panes[0].tabs.some((tab) => tab.kind === 'app')).toBe(true);
    expect(frontend.panes[1].tabs.every((tab) => tab.kind === 'terminal')).toBe(true);
    expect(frontend.panes.flatMap((pane) => pane.tabs)).toHaveLength(beforeKinds.length);

    const review = applyPreset(layout, 'review');
    expect(review.panes).toHaveLength(2);
    expect(review.previewSplit?.direction).toBe('horizontal');
    expect(review.panes[0].tabs.some((tab) => tab.kind === 'review')).toBe(true);
    expect(review.panes[1].tabs.some((tab) => tab.kind === 'file')).toBe(true);
    expect(review.panes[1].tabs.some((tab) => tab.kind === 'app')).toBe(true);
    expect(review.panes.flatMap((pane) => pane.tabs)).toHaveLength(beforeKinds.length);

    const coding = applyPreset(layout, 'coding');
    expect(coding.panes).toHaveLength(1);
    expect(coding.chatRatio).toBe(0.38);
    expect(coding.panes[0].tabs).toHaveLength(beforeKinds.length);

    const focus = applyPreset(layout, 'focus');
    expect(focus.presetId).toBe('focus');
    expect(focus.panes).toHaveLength(layout.panes.length);
    const exited = reduceWorkbenchLayout(focus, { type: 'setFocusMode', focus: false });
    expect(exited.presetId).toBeNull();
    expect(exited.panes).toEqual(focus.panes);
  });

  it('resizeRoot / resizePreviewSplit 钳制到安全比例范围', () => {
    let layout = createDefaultLayout();
    expect(resizeRoot(layout, 0.01).chatRatio).toBe(0.25);
    expect(resizeRoot(layout, 0.99).chatRatio).toBe(0.65);
    expect(resizeRoot(layout, Number.NaN).chatRatio).toBe(0.4);
    layout = openGit(layout);
    layout = splitTab(layout, 'tab-git', 'right');
    expect(resizePreviewSplit(layout, 0).previewSplit?.ratio).toBe(0.25);
    expect(resizePreviewSplit(layout, 1).previewSplit?.ratio).toBe(0.75);
    expect(resizePreviewSplit(layout, 0.62).previewSplit?.ratio).toBe(0.62);
  });

  it('projectEffectiveLayout 断点投影：>=1280 完整、1024 单预览、768 单栏、<768 移动；focus 不丢布局', () => {
    let layout = createDefaultLayout();
    layout = openGit(layout);
    layout = reduceWorkbenchLayout(layout, { type: 'openReview', reviewId: 'r1' });
    const reviewId = layout.panes[0].tabs.find((tab) => tab.kind === 'review')!.id;
    layout = splitTab(layout, reviewId, 'right');
    const full = projectEffectiveLayout(layout, 1440);
    expect(full.mode).toBe('full');
    expect(full.panes).toHaveLength(2);
    expect(full.folded).toBe(false);
    expect(full.foldedHint).toBeNull();
    const single = projectEffectiveLayout(layout, 1100);
    expect(single.mode).toBe('single-preview');
    expect(single.panes).toHaveLength(1);
    expect(single.folded).toBe(true);
    expect(single.foldedHint).toContain('布局已保留');
    expect(single.canSwitchPane).toBe(true);
    const column = projectEffectiveLayout(layout, 800);
    expect(column.mode).toBe('single-column');
    expect(column.canSwitchPane).toBe(false);
    expect(column.panes).toHaveLength(1);
    const mobile = projectEffectiveLayout(layout, 390);
    expect(mobile.mode).toBe('mobile');
    expect(mobile.panes).toHaveLength(0);
    expect(mobile.showPreview).toBe(false);
    const focus = applyPreset(layout, 'focus');
    const focused = projectEffectiveLayout(focus, 1440);
    expect(focused.showPreview).toBe(false);
    expect(focused.panes).toHaveLength(2);
    // 投影与折叠不写回
    expect(layout.panes).toHaveLength(2);
  });

  it('持久化序列化/恢复：按用户+会话 key，终端不恢复并提示，非法/旧版本安全回退', () => {
    let layout = createDefaultLayout({ rootDirection: 'vertical', chatRatio: 0.5 });
    layout = openGit(layout);
    layout = reduceWorkbenchLayout(layout, { type: 'openReview', reviewId: 'r1' });
    layout = reduceWorkbenchLayout(layout, { type: 'openTerminal', ptyId: 'secret-pty' });
    layout = reduceWorkbenchLayout(layout, { type: 'openAppPreview', input: { controllerId: 'c1', path: '/x' } });
    const payload = serializeWorkbenchLayout(layout);
    expect(JSON.stringify(payload)).not.toContain('secret-pty');
    expect(payload.layout.hadTerminalTabs).toBe(true);
    const restored = restoreWorkbenchLayout(payload)!;
    expect(restored.droppedTerminal).toBe(true);
    expect(restored.layout.panes.flatMap((pane) => pane.tabs.map((tab) => tab.kind)).sort()).toEqual(['app', 'git', 'review']);
    expect(restored.layout.rootDirection).toBe('vertical');
    expect(restored.layout.chatRatio).toBe(0.5);
    // 未知 kind 忽略、比例钳制
    const unknown = {
      version: 1,
      layout: {
        rootDirection: 'horizontal',
        chatRatio: 100,
        previewSplit: null,
        paneIds: ['pane-1'],
        activePaneId: 'pane-1',
        presetId: 'coding',
        nextReviewOrdinal: 2,
        reviewOrdinals: { r1: 1 },
        activeTabIndexes: [0],
      },
      tabs: [[{ kind: 'tui' }, { kind: 'git' }]],
    };
    const restoredUnknown = restoreWorkbenchLayout(unknown)!;
    expect(restoredUnknown.layout.chatRatio).toBe(0.65);
    expect(restoredUnknown.layout.panes[0].tabs.map((tab) => tab.kind)).toEqual(['git']);
    // 非法/旧版本
    expect(restoreWorkbenchLayout({ version: 2, layout: {}, tabs: [] })).toBeNull();
    expect(restoreWorkbenchLayout({ version: 1, layout: { paneIds: ['a', 'b', 'c'], activePaneId: 'a', activeTabIndexes: [] }, tabs: [[], [], []] })).toBeNull();

    const key = workbenchLayoutKey('u1', 's1');
    expect(key).toBe('zag:workbench-layout:v1:u1:s1');
    writeStoredWorkbenchLayout('u1', 's1', layout);
    const stored = readStoredWorkbenchLayout('u1', 's1')!;
    expect(stored.layout.panes[0].tabs.length).toBeGreaterThan(0);
    // 非法 JSON 清理并返回 null
    localStorage.setItem(key, '{not-json');
    expect(readStoredWorkbenchLayout('u1', 's1')).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
  });
});

describe('workbench-layout 返工边界（第 3 窗格 / 恢复 / 显式空窗格）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('已有 2 窗格 + 未知/失效 paneId 不创建第 3 窗格，回退 active 窗格', () => {
    let layout = createDefaultLayout();
    layout = openGit(layout);
    layout = reduceWorkbenchLayout(layout, { type: 'openFile', input: { filePath: 'a.ts', pinned: true } });
    const fileId = layout.panes[0].tabs.find((tab) => tab.kind === 'file')!.id;
    layout = splitTab(layout, fileId, 'right');
    expect(layout.panes).toHaveLength(2);
    const activeBefore = layout.activePaneId!;
    const afterReview = reduceWorkbenchLayout(layout, {
      type: 'openReview',
      reviewId: 'r-ghost',
      paneId: 'pane-ghost',
    });
    expect(afterReview.panes).toHaveLength(2);
    expect(afterReview.panes.some((pane) => pane.id === 'pane-ghost')).toBe(false);
    expect(afterReview.panes.find((pane) => pane.id === activeBefore)?.tabs.some((tab) => tab.kind === 'review' && tab.reviewId === 'r-ghost')).toBe(true);
    const afterOpenApp = reduceWorkbenchLayout(afterReview, {
      type: 'openAppPreview',
      input: { controllerId: 'c1', paneId: 'pane-unknown' },
    });
    expect(afterOpenApp.panes).toHaveLength(2);
  });

  it('共享未固定文件预览跨窗格移动且源窗格回收后在新 state 正确落位', () => {
    let layout = createDefaultLayout();
    layout = reduceWorkbenchLayout(layout, { type: 'openFile', input: { filePath: 'a.ts', pinned: false, paneId: undefined } });
    // 强制拆分为 2 窗格：paneA 仅共享预览文件，paneB git
    const fileId = layout.panes[0].tabs[0].id;
    layout = splitTab(layout, fileId, 'right');
    const fileTab = layout.panes.flatMap((pane) => pane.tabs).find((tab) => tab.kind === 'file')!;
    const targetPane = layout.panes.find((pane) => pane.id !== layout.panes.find((p) => p.tabs.some((t) => t.id === fileTab.id))?.id)!;
    const moved = reduceWorkbenchLayout(layout, {
      type: 'openFile',
      input: { filePath: 'b.ts', pinned: false, paneId: targetPane.id },
    });
    const tabs = moved.panes.flatMap((pane) => pane.tabs);
    expect(tabs.filter((tab) => tab.kind === 'file' && !tab.pinned)).toHaveLength(1);
    expect(tabs.find((tab) => tab.kind === 'file' && !tab.pinned)).toMatchObject({ filePath: 'b.ts', nonce: 1 });
    expect(moved.panes.find((pane) => pane.id === targetPane.id)?.tabs.some((tab) => tab.kind === 'file' && !tab.pinned && tab.filePath === 'b.ts')).toBe(true);
  });

  it('仅终端持久化恢复保留结构并 returned droppedTerminal；空结构预设/仅比例也可恢复', () => {
    const terminalLayout = createDefaultLayout({ presetId: 'coding' });
    const withTerminal = reduceWorkbenchLayout(terminalLayout, { type: 'openTerminal', ptyId: 'secret-pty' });
    const serializedTerminal = serializeWorkbenchLayout(withTerminal);
    expect(serializedTerminal.layout.hadTerminalTabs).toBe(true);
    const restoredTerminal = restoreWorkbenchLayout(serializedTerminal)!;
    expect(restoredTerminal).not.toBeNull();
    expect(restoredTerminal.droppedTerminal).toBe(true);
    expect(restoredTerminal.layout.panes).toHaveLength(1);
    expect(restoredTerminal.layout.panes[0].tabs).toHaveLength(0);
    expect(restoredTerminal.layout.presetId).toBe('coding');

    const emptyPreset = {
      version: 1,
      layout: {
        rootDirection: 'vertical',
        chatRatio: 0.42,
        previewSplit: { direction: 'vertical', ratio: 0.6, firstPaneId: 'pane-1' },
        paneIds: ['pane-1', 'pane-2'],
        activePaneId: 'pane-2',
        presetId: 'frontend',
        nextReviewOrdinal: 1,
        reviewOrdinals: {},
        activeTabIndexes: [null, null],
        activeTabKeys: [null, null],
        explicitEmpty: [true, true],
      },
      tabs: [[], []],
    };
    const restoredEmpty = restoreWorkbenchLayout(emptyPreset)!;
    expect(restoredEmpty).not.toBeNull();
    expect(restoredEmpty.droppedTerminal).toBe(false);
    expect(restoredEmpty.layout.panes).toHaveLength(2);
    expect(restoredEmpty.layout.panes.every((pane) => pane.tabs.length === 0 && pane.explicitEmpty === true)).toBe(true);
    expect(restoredEmpty.layout.chatRatio).toBe(0.42);
    expect(restoredEmpty.layout.presetId).toBe('frontend');
    const roundTrip = restoreWorkbenchLayout({
      version: 1,
      layout: serializeWorkbenchLayout(restoredEmpty.layout).layout,
      tabs: serializeWorkbenchLayout(restoredEmpty.layout).tabs,
    })!;
    expect(roundTrip.layout.panes.map((pane) => pane.explicitEmpty)).toEqual([true, true]);
  });

  it('activeTabIndexes 按 descriptor 原始索引映射，跳过 terminal/未知/重复不偏移；activeTabKeys 稳定匹配', () => {
    const payload = {
      version: 1,
      layout: {
        rootDirection: 'horizontal',
        chatRatio: 0.4,
        previewSplit: null,
        paneIds: ['pane-1'],
        activePaneId: 'pane-1',
        presetId: null,
        nextReviewOrdinal: 1,
        reviewOrdinals: {},
        activeTabIndexes: [2],
      },
      tabs: [
        [
          { kind: 'git' },
          { kind: 'terminal' },
          { kind: 'file', filePath: 'a.ts', pinned: true },
        ],
      ],
    };
    const restored = restoreWorkbenchLayout(payload)!;
    expect(restored.layout.panes[0].activeTabId).toBe(
      restored.layout.panes[0].tabs.find((tab) => tab.kind === 'file')!.id,
    );
    const activeSkipped = restoreWorkbenchLayout({
      ...payload,
      layout: { ...payload.layout, activeTabIndexes: [1] },
    })!;
    expect(activeSkipped.layout.panes[0].activeTabId).toBe(
      activeSkipped.layout.panes[0].tabs.find((tab) => tab.kind === 'file')!.id,
    );
    const keyed = restoreWorkbenchLayout({
      ...payload,
      layout: { ...payload.layout, activeTabIndexes: [0], activeTabKeys: ['file:pinned:a.ts'] },
    })!;
    expect(keyed.layout.panes[0].activeTabId).toBe(
      keyed.layout.panes[0].tabs.find((tab) => tab.kind === 'file')!.id,
    );
  });
});
