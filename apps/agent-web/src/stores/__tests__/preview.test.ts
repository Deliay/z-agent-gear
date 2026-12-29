// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest';
import {
  reduceTabs,
  emptyPreviewState,
  getPreviewStore,
  destroyPreviewStore,
  type PreviewState,
} from '../preview.js';
import { getPromptComposer, destroyPromptComposer } from '../prompt-composer.js';

function open(state: PreviewState, filePath: string, pinned: boolean, extra: Record<string, unknown> = {}): PreviewState {
  return reduceTabs(state, { type: 'openFile', input: { filePath, pinned, ...extra } });
}

describe('reduceTabs（T-TABS1~6）', () => {
  it('T-TABS1 读→替换共享 tab（至多一个非 pinned file tab）', () => {
    let state = open(emptyPreviewState, 'a.ts', false);
    state = open(state, 'b.ts', false);
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toMatchObject({ kind: 'file', filePath: 'b.ts', pinned: false });
    expect(state.activeTabId).toBe(state.tabs[0].id);
  });

  it('T-TABS2 写→常开就地更新（同 filePath 不新开）', () => {
    let state = open(emptyPreviewState, 'a.ts', true, { diff: { oldText: null, newText: 'x' } });
    state = open(state, 'a.ts', true, { diff: { oldText: 'x', newText: 'y' }, focusLine: 3 });
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toMatchObject({ pinned: true, focusLine: 3, diff: { oldText: 'x', newText: 'y' } });
  });

  it('T-TABS3 读后写并存 / T-TABS4 写后读并存', () => {
    let state = open(emptyPreviewState, 'a.ts', false);
    state = open(state, 'b.ts', true);
    expect(state.tabs.map((tab) => (tab.kind === 'file' ? tab.filePath : ''))).toEqual(['a.ts', 'b.ts']);

    let state2 = open(emptyPreviewState, 'c.ts', true);
    state2 = open(state2, 'd.ts', false);
    expect(state2.tabs.map((tab) => (tab.kind === 'file' ? `${tab.filePath}:${tab.pinned}` : ''))).toEqual([
      'c.ts:true',
      'd.ts:false',
    ]);
  });

  it('T-TABS5 关闭激活回退邻近 tab', () => {
    let state = open(emptyPreviewState, 'a.ts', true);
    state = open(state, 'b.ts', true);
    state = open(state, 'c.ts', true);
    const midId = state.tabs[1].id;
    state = reduceTabs(state, { type: 'setActive', id: midId });
    state = reduceTabs(state, { type: 'closeTab', id: midId });
    // 右侧邻近优先
    expect(state.activeTabId).toBe(state.tabs[1].id);

    state = reduceTabs(state, { type: 'closeTab', id: state.tabs[1].id });
    expect(state.activeTabId).toBe(state.tabs[0].id);

    state = reduceTabs(state, { type: 'closeTab', id: state.tabs[0].id });
    expect(state.activeTabId).toBeNull();
    expect(state.tabs).toHaveLength(0);
  });

  it('T-TABS6 review 幂等打开', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openReview', reviewId: 'rev-1' });
    state = reduceTabs(state, { type: 'openReview', reviewId: 'rev-1' });
    expect(state.tabs).toHaveLength(1);
    state = reduceTabs(state, { type: 'openReview', reviewId: 'rev-2' });
    expect(state.tabs).toHaveLength(2);
    expect(state.activeTabId).toBe(state.tabs[1].id);
    // 关闭激活 review tab 回退
    state = reduceTabs(state, { type: 'closeTab', id: state.tabs[1].id });
    expect(state.activeTabId).toBe(state.tabs[0].id);
  });
});

describe('reduceTabs terminal（T-PTYW3 多标签独立）', () => {
  it('openTerminal 生成独立标签与「终端 N」最小未占用序号', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openTerminal', ptyId: 'sess:pty-1' });
    state = reduceTabs(state, { type: 'openTerminal', ptyId: 'sess:pty-2' });
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs.map((tab) => (tab.kind === 'terminal' ? `${tab.ptyId}:${tab.title}` : ''))).toEqual([
      'sess:pty-1:终端 1',
      'sess:pty-2:终端 2',
    ]);
    // 每个 Terminal Tab 独立 ptyId，激活最新打开
    expect(state.activeTabId).toBe(state.tabs[1].id);
  });

  it('关闭终端后复用空出的序号；关闭激活 Tab 回退邻近', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openTerminal', ptyId: 'p1' });
    state = reduceTabs(state, { type: 'openTerminal', ptyId: 'p2' });
    const firstId = state.tabs[0].id;
    state = reduceTabs(state, { type: 'closeTab', id: firstId });
    expect(state.tabs).toHaveLength(1);
    // 关闭的是非激活 Tab：激活态保持
    expect(state.activeTabId).toBe(state.tabs[0].id);

    state = reduceTabs(state, { type: 'openTerminal', ptyId: 'p3' });
    expect(state.tabs.map((tab) => (tab.kind === 'terminal' ? tab.title : ''))).toEqual(['终端 2', '终端 1']);

    // 关闭激活（终端 1，右侧无邻居 → 左侧）
    state = reduceTabs(state, { type: 'closeTab', id: state.tabs[1].id });
    expect(state.activeTabId).toBe(state.tabs[0].id);
  });

  it('终端与文件 / Review 标签共存互不影响', () => {    let state = reduceTabs(emptyPreviewState, { type: 'openTerminal', ptyId: 'p1' });
    state = reduceTabs(state, { type: 'openFile', input: { filePath: 'src/a.ts', pinned: true } });
    state = reduceTabs(state, { type: 'openReview', reviewId: 'rev-1' });
    expect(state.tabs.map((tab) => tab.kind)).toEqual(['terminal', 'file', 'review']);
    // 关闭终端不影响其它标签
    state = reduceTabs(state, { type: 'closeTab', id: state.tabs[0].id });
    expect(state.tabs.map((tab) => tab.kind)).toEqual(['file', 'review']);
  });

  it('updateTerminalPtyId 回写令牌补签后的 ptyId（tab 身份与连接单源）', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openTerminal', ptyId: 'sess:old' });
    const tabId = state.tabs[0].id;
    state = reduceTabs(state, { type: 'updateTerminalPtyId', id: tabId, ptyId: 'sess:new' });
    expect(state.tabs[0]).toMatchObject({ kind: 'terminal', ptyId: 'sess:new', title: '终端 1' });
    // 不存在的 tab 幂等
    expect(reduceTabs(state, { type: 'updateTerminalPtyId', id: 'missing', ptyId: 'x' })).toEqual(state);
  });
});

describe('preview store 工厂（裁决 1）', () => {
  beforeEach(() => {
    destroyPreviewStore('sess-1');
    destroyPromptComposer('sess-1');
  });

  it('按 sessionId 隔离 + destroy 清理', () => {    const storeA = getPreviewStore('sess-a');
    const storeB = getPreviewStore('sess-b');
    expect(storeA).not.toBe(storeB);
    storeA.openFile({ filePath: 'a.ts', pinned: true });
    expect(storeB.getSnapshot().tabs).toHaveLength(0);

    destroyPreviewStore('sess-a');
    expect(getPreviewStore('sess-a').getSnapshot().tabs).toHaveLength(0);
  });

  it('prompt-composer：appendPart/removePart/clear（origin 标注）', () => {
    const composer = getPromptComposer('sess-1');
    composer.appendPart({ id: 'p1', type: 'text', text: 'hi', origin: { target: { source: 'code' }, comments: [] } });
    composer.appendPart({ id: 'p2', type: 'image', data: 'IMG', mimeType: 'image/png' });
    expect(composer.getSnapshot().parts).toHaveLength(2);
    composer.removePart('p1');
    expect(composer.getSnapshot().parts.map((part) => part.id)).toEqual(['p2']);
    composer.clear();
    expect(composer.getSnapshot().parts).toHaveLength(0);
    destroyPromptComposer('sess-1');
    expect(getPromptComposer('sess-1').getSnapshot().parts).toHaveLength(0);
  });
});

describe('reduceTabs · Review 稳定序号（T-RXP-WEB2）', () => {
  it('nextReviewOrdinal 单调递增；幂等打开不新增；关闭最大序号后新 id 继续递增（不回落 #1）', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openReview', reviewId: 'rev-1' });
    expect(state.tabs[0]).toMatchObject({ kind: 'review', reviewId: 'rev-1', reviewOrdinal: 1 });
    expect(state.nextReviewOrdinal).toBe(2);

    // 幂等打开不新增、不消耗序号
    state = reduceTabs(state, { type: 'openReview', reviewId: 'rev-1' });
    expect(state.tabs.filter((tab) => tab.kind === 'review')).toHaveLength(1);
    expect(state.nextReviewOrdinal).toBe(2);

    state = reduceTabs(state, { type: 'openReview', reviewId: 'rev-2' });
    expect(state.tabs.find((tab) => tab.kind === 'review' && tab.reviewId === 'rev-2')).toMatchObject({
      reviewOrdinal: 2,
    });
    expect(state.nextReviewOrdinal).toBe(3);

    // 关闭最大序号后新 id 继续递增（禁止 max(ordinal)+1 回落）
    state = reduceTabs(state, { type: 'closeTab', id: state.tabs[1].id });
    state = reduceTabs(state, { type: 'openReview', reviewId: 'rev-3' });
    expect(state.tabs.find((tab) => tab.kind === 'review' && tab.reviewId === 'rev-3')).toMatchObject({
      reviewOrdinal: 3,
    });
    expect(state.nextReviewOrdinal).toBe(4);
  });

  it('关闭后重开同一 reviewId 复用原号且不消耗新序号', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openReview', reviewId: 'rev-1' });
    const firstId = state.tabs[0].id;
    state = reduceTabs(state, { type: 'closeTab', id: firstId });
    expect(state.reviewOrdinals['rev-1']).toBe(1);
    expect(state.nextReviewOrdinal).toBe(2);

    state = reduceTabs(state, { type: 'openReview', reviewId: 'rev-1' });
    expect(state.tabs[0]).toMatchObject({ reviewId: 'rev-1', reviewOrdinal: 1 });
    expect(state.nextReviewOrdinal).toBe(2);
  });

  it('按 session store 隔离序号', () => {
    const a = getPreviewStore('sess-ord-a');
    const b = getPreviewStore('sess-ord-b');
    a.openReview('rev-a1');
    a.openReview('rev-a2');
    b.openReview('rev-b1');
    expect(a.getSnapshot().nextReviewOrdinal).toBe(3);
    expect(b.getSnapshot().nextReviewOrdinal).toBe(2);
    expect(b.getSnapshot().tabs[0]).toMatchObject({ reviewOrdinal: 1 });
    destroyPreviewStore('sess-ord-a');
    destroyPreviewStore('sess-ord-b');
  });
});

describe('reduceTabs · Git 变更页签（T-GDCW1）', () => {
  it('openGit 打开单例页签并激活', () => {
    const state = reduceTabs(emptyPreviewState, { type: 'openGit' });
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toEqual({ id: 'tab-git', kind: 'git' });
    expect(state.activeTabId).toBe('tab-git');
  });

  it('重复 openGit 仅激活既有页签，不重复创建', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openGit' });
    state = open(state, 'a.ts', false);
    expect(state.activeTabId).not.toBe('tab-git');
    state = reduceTabs(state, { type: 'openGit' });
    expect(state.tabs.filter((tab) => tab.kind === 'git')).toHaveLength(1);
    expect(state.activeTabId).toBe('tab-git');
  });

  it('关闭激活的 Git 页签回退邻近页签', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openGit' });
    state = open(state, 'a.ts', true);
    state = reduceTabs(state, { type: 'setActive', id: 'tab-git' });
    state = reduceTabs(state, { type: 'closeTab', id: 'tab-git' });
    expect(state.tabs.map((tab) => tab.kind)).toEqual(['file']);
    expect(state.activeTabId).toBe(state.tabs[0].id);
  });
});

describe('reduceTabs · 应用预览页签（T-APV-STORE）', () => {
  it('openAppPreview 单例幂等打开并激活，首次默认路径 /', () => {
    let state = reduceTabs(emptyPreviewState, {
      type: 'openAppPreview',
      input: { controllerId: 'ctrl-1', gatewayName: 'app-main' },
    });
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toEqual({
      id: 'tab-app',
      kind: 'app',
      controllerId: 'ctrl-1',
      gatewayName: 'app-main',
      path: '/',
    });
    expect(state.activeTabId).toBe('tab-app');

    state = reduceTabs(state, { type: 'openFile', input: { filePath: 'a.ts', pinned: false } });
    expect(state.activeTabId).not.toBe('tab-app');
    state = reduceTabs(state, { type: 'openAppPreview', input: { controllerId: 'ctrl-1' } });
    expect(state.tabs.filter((tab) => tab.kind === 'app')).toHaveLength(1);
    expect(state.activeTabId).toBe('tab-app');
    expect(state.tabs.find((tab) => tab.kind === 'app')).toMatchObject({ gatewayName: 'app-main', path: '/' });
  });

  it('切换控制器更新归属与显式网关/路径；同控制器未显式参数保留当前状态', () => {
    let state = reduceTabs(emptyPreviewState, {
      type: 'openAppPreview',
      input: { controllerId: 'ctrl-1', gatewayName: 'app-main', path: '/orders?status=open' },
    });
    state = reduceTabs(state, { type: 'updateAppPreview', patch: { path: '/detail' } });
    expect(state.tabs[0]).toMatchObject({ gatewayName: 'app-main', path: '/detail' });

    state = reduceTabs(state, { type: 'openAppPreview', input: { controllerId: 'ctrl-1' } });
    expect(state.tabs[0]).toMatchObject({ controllerId: 'ctrl-1', gatewayName: 'app-main', path: '/detail' });

    state = reduceTabs(state, {
      type: 'openAppPreview',
      input: { controllerId: 'ctrl-2', gatewayName: 'other-app' },
    });
    expect(state.tabs[0]).toMatchObject({ controllerId: 'ctrl-2', gatewayName: 'other-app', path: '/' });
  });

  it('updateAppPreview 不改 id；closeTab 清理 app 页签并回退邻近 tab', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openGit' });
    state = reduceTabs(state, { type: 'openAppPreview', input: { controllerId: 'ctrl-1' } });
    const before = state.tabs.find((tab) => tab.kind === 'app');
    state = reduceTabs(state, { type: 'updateAppPreview', patch: { gatewayName: 'gw-2', path: '/x' } });
    const after = state.tabs.find((tab) => tab.kind === 'app');
    expect(after?.id).toBe(before?.id);
    expect(after).toMatchObject({ gatewayName: 'gw-2', path: '/x' });

    state = reduceTabs(state, { type: 'closeTab', id: 'tab-app' });
    expect(state.tabs.map((tab) => tab.kind)).toEqual(['git']);
    expect(state.activeTabId).toBe('tab-git');

    // 无 app 页签时 update 幂等
    expect(reduceTabs(state, { type: 'updateAppPreview', patch: { path: '/noop' } })).toEqual(state);
  });

  it('store API openAppPreview / updateAppPreview 驱动快照', () => {
    const store = getPreviewStore('sess-app-store');
    store.openAppPreview({ controllerId: 'ctrl-1', gatewayName: 'gw-1' });
    expect(store.getSnapshot().activeTabId).toBe('tab-app');
    store.updateAppPreview({ path: '/orders?status=open' });
    expect(store.getSnapshot().tabs[0]).toMatchObject({ kind: 'app', path: '/orders?status=open' });
    store.closeTab('tab-app');
    expect(store.getSnapshot().tabs).toHaveLength(0);
    destroyPreviewStore('sess-app-store');
  });
});

describe('reduceTabs · PR 页签单例（T-PR-WEB）', () => {
  it('openPr 打开单例页签并激活', () => {
    const state = reduceTabs(emptyPreviewState, { type: 'openPr' });
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]).toEqual({ id: 'tab-pr', kind: 'pr' });
    expect(state.activeTabId).toBe('tab-pr');
  });

  it('重复 openPr 仅激活已有页签，不重复创建', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openPr' });
    state = open(state, 'a.ts', true);
    expect(state.activeTabId).not.toBe('tab-pr');
    state = reduceTabs(state, { type: 'openPr' });
    expect(state.tabs.filter((tab) => tab.kind === 'pr')).toHaveLength(1);
    expect(state.activeTabId).toBe('tab-pr');
  });

  it('关闭 PR 页签后回退邻近并可再次打开', () => {
    let state = reduceTabs(emptyPreviewState, { type: 'openPr' });
    state = open(state, 'a.ts', true);
    state = reduceTabs(state, { type: 'setActive', id: 'tab-pr' });
    state = reduceTabs(state, { type: 'closeTab', id: 'tab-pr' });
    expect(state.tabs.map((tab) => tab.kind)).toEqual(['file']);
    expect(state.activeTabId).toBe(state.tabs[0].id);
    state = reduceTabs(state, { type: 'openPr' });
    expect(state.tabs.map((tab) => tab.kind)).toEqual(['file', 'pr']);
    expect(state.activeTabId).toBe('tab-pr');
  });

  it('store openPr 与 destroy 清理', () => {
    destroyPreviewStore('sess-pr');
    const store = getPreviewStore('sess-pr');
    store.openPr();
    store.openPr();
    expect(store.getSnapshot().tabs).toHaveLength(1);
    expect(store.getSnapshot().activeTabId).toBe('tab-pr');
    destroyPreviewStore('sess-pr');
    expect(getPreviewStore('sess-pr').getSnapshot().tabs).toHaveLength(0);
  });
});
