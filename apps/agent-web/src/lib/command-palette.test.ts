import { describe, expect, it } from 'vitest';
import {
  COMMAND_ACTIONS,
  formatQuickJumpUpdatedAt,
  highlightSegments,
  optionDomId,
  isSameOriginRoute,
  matchCommandActions,
  resolveQuickJumpItem,
  shouldAcceptWorkspaceResult,
  shouldIgnoreComposition,
} from './command-palette';

describe('command-palette 纯函数（F15）', () => {
  it('六个快捷动作元数据完整，空查询返回全部动作', () => {
    expect(COMMAND_ACTIONS.map((action) => action.id)).toEqual([
      'new-session',
      'instantiate-workflow',
      'open-terminal',
      'open-app-preview',
      'switch-workspace',
      'toggle-theme',
    ]);
    expect(matchCommandActions('')).toHaveLength(6);
    expect(matchCommandActions('   ')).toHaveLength(6);
  });

  it('动作匹配支持中文/大小写/多 token，并优先 label 命中', () => {
    expect(matchCommandActions('终端').map((action) => action.id)).toContain('open-terminal');
    expect(matchCommandActions('TERMINAL').map((action) => action.id)).toContain('open-terminal');
    expect(matchCommandActions('打开 应用').map((action) => action.id)).toContain('open-app-preview');
    expect(matchCommandActions('切换主题').map((action) => action.id)).toContain('toggle-theme');
    expect(matchCommandActions('zzz-no-match')).toEqual([]);
    const labelHit = matchCommandActions('新建会话');
    expect(labelHit[0].id).toBe('new-session');
  });

  it('高亮分段为纯文本且仅标记命中 token，不解析 HTML', () => {
    const segments = highlightSegments('重构会话需求', '会话');
    expect(segments).toEqual([
      { text: '重构', match: false },
      { text: '会话', match: true },
      { text: '需求', match: false },
    ]);
    const multiple = highlightSegments('Alpha Beta', 'beta alpha');
    expect(multiple.filter((segment) => segment.match).map((segment) => segment.text).sort()).toEqual(['Alpha', 'Beta']);
    expect(highlightSegments('<b>x</b>', '<b>')).toEqual([
      { text: '<b>', match: true },
      { text: 'x</b>', match: false },
    ]);
    expect(highlightSegments('', 'x')).toEqual([]);
  });

  it('站内路由校验拒绝外链、协议与协议相对 URL；结果校验过滤非法项', () => {
    expect(isSameOriginRoute('/sessions/1')).toBe(true);
    expect(isSameOriginRoute('/knowledge-bases/kb/a%20b')).toBe(true);
    for (const bad of ['https://evil.example', '//evil.example', 'javascript:alert(1)', 'data:text/html,x', '/a\\b', '']) {
      expect(isSameOriginRoute(bad)).toBe(false);
    }
    const base = { id: 's1', kind: 'SESSION' as const, title: '会话', subtitle: null, route: '/sessions/s1', workspaceId: 'w1', updatedAt: null };
    expect(resolveQuickJumpItem(base)).toEqual(base);
    expect(resolveQuickJumpItem({ ...base, route: 'https://evil.example' })).toBeNull();
    expect(resolveQuickJumpItem({ ...base, kind: 'NOPE' as never })).toBeNull();
    expect(resolveQuickJumpItem({ ...base, title: '   ' })).toBeNull();
  });

  it('工作区结果接受规则：非空必须匹配当前工作区；null 仅在当前工作区未确定时接受', () => {
    expect(shouldAcceptWorkspaceResult('w1', 'w1')).toBe(true);
    expect(shouldAcceptWorkspaceResult('w2', 'w1')).toBe(false);
    expect(shouldAcceptWorkspaceResult('w1', null)).toBe(false);
    expect(shouldAcceptWorkspaceResult(null, 'w1')).toBe(false);
    expect(shouldAcceptWorkspaceResult(null, null)).toBe(true);
    expect(shouldAcceptWorkspaceResult(undefined, undefined)).toBe(true);
  });

  it('输入法组合态判定忽略 isComposing / keyCode 229 / Process', () => {
    expect(shouldIgnoreComposition({ isComposing: true })).toBe(true);
    expect(shouldIgnoreComposition({ keyCode: 229 })).toBe(true);
    expect(shouldIgnoreComposition({ key: 'Process' })).toBe(true);
    expect(shouldIgnoreComposition({ key: 'k', isComposing: false, keyCode: 75 })).toBe(false);
  });
});

describe('command-palette optionDomId / updatedAt / 动作匹配口径（P1-11/P1-17）', () => {
  it('optionDomId 对 KB/空格/斜杠 key 生成合法且稳定的 DOM id', () => {
    const id = optionDomId('KNOWLEDGE_BASE_DOCUMENT:kb1:/a b/c');
    expect(id).toMatch(/^command-palette-option-[a-zA-Z0-9_-]+$/);
    expect(id).not.toContain('/');
    expect(id).not.toContain(' ');
    expect(id).toBe(optionDomId('KNOWLEDGE_BASE_DOCUMENT:kb1:/a b/c'));
    expect(id).not.toBe(optionDomId('KNOWLEDGE_BASE_DOCUMENT:kb1:/a_c'));
  });

  it('formatQuickJumpUpdatedAt 格式化有效时间并忽略无效值', () => {
    expect(formatQuickJumpUpdatedAt('2026-12-25T03:04:00Z')).toMatch(/^\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(formatQuickJumpUpdatedAt(null)).toBeNull();
    expect(formatQuickJumpUpdatedAt('not-a-date')).toBeNull();
  });

  it('动作匹配不再包含 description：仅描述命中的词不返回动作', () => {
    expect(matchCommandActions('Harness')).toEqual([]);
    expect(matchCommandActions('选择控制器')).toEqual([]);
    expect(matchCommandActions('新建会话').map((a) => a.id)).toContain('new-session');
  });
});
