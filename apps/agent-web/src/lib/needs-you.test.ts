import { describe, expect, it } from 'vitest';
import {
  canSwitchWorkspaceForFocus,
  classifyNeedsYouActionError,
  findFocusItem,
  formatCountdown,
  formatWaitDuration,
  isExpired,
  MOBILE_COUNT_LABEL,
  needsYouKindLabel,
  needsYouRoute,
  needsYouSourceContext,
  nextFocusKey,
  parseNeedsYouDeepLink,
} from './needs-you';
import type { NeedsYouItemData, WorkspaceData } from '../graphql/types';

function item(key: string, overrides: Partial<NeedsYouItemData> = {}): NeedsYouItemData {
  return {
    key,
    kind: 'PERMISSION',
    sourceId: 'src',
    title: key,
    subtitle: null,
    route: `/sessions/s?focus=${key}`,
    createdAt: '2026-12-25T00:00:00.000Z',
    expiresAt: null,
    sessionId: 's1',
    permission: { requestId: 'r', toolCall: null, options: [] },
    elicitation: null,
    review: null,
    workflowHumanNode: null,
    workgroupStalled: null,
    ...overrides,
  };
}

const workspace = (id: string): WorkspaceData => ({
  id,
  name: id,
  type: 'normal',
  tenant: { id: 't1', name: 'T', type: 'team', memberCount: 1 },
  memberCount: 1,
  myRole: 'developer',
  readOnly: false,
  createdAt: '',
});

describe('needs-you 纯函数（F19）', () => {
  it('parseNeedsYouDeepLink 安全解析 focus/workspaceId，过滤空值与超长值', () => {
    expect(parseNeedsYouDeepLink('?focus=permission%3Aabc&workspaceId=w1')).toEqual({
      focus: 'permission:abc',
      workspaceId: 'w1',
    });
    expect(parseNeedsYouDeepLink('?focus=%20&workspaceId=')).toEqual({ focus: null, workspaceId: null });
    expect(parseNeedsYouDeepLink(`?focus=${'x'.repeat(600)}`)).toEqual({ focus: null, workspaceId: null });
    expect(parseNeedsYouDeepLink('')).toEqual({ focus: null, workspaceId: null });
  });

  it('findFocusItem / nextFocusKey 支持连续消解切换与全部完成', () => {
    const list = [item('a'), item('b'), item('c')];
    expect(findFocusItem(list, 'b')?.key).toBe('b');
    expect(findFocusItem(list, 'missing')).toBeNull();
    expect(nextFocusKey(list, 'a')).toBe('b');
    expect(nextFocusKey(list, 'c')).toBe('b');
    expect(nextFocusKey(list, 'missing')).toBe('a');
    expect(nextFocusKey([item('only')], 'only')).toBeNull();
    expect(nextFocusKey([], null)).toBeNull();
  });

  it('formatCountdown 按 expiresAt 计算 mm:ss 并在过期归零；isExpired', () => {
    const now = Date.parse('2026-12-25T00:00:00.000Z');
    expect(formatCountdown('2026-12-25T00:15:00.000Z', now)).toBe('15:00');
    expect(formatCountdown('2026-12-25T00:00:01.400Z', now)).toBe('00:02');
    expect(formatCountdown('2026-12-24T23:59:00.000Z', now)).toBe('00:00');
    expect(formatCountdown(null, now)).toBeNull();
    expect(isExpired('2026-12-24T23:59:00.000Z', now)).toBe(true);
    expect(isExpired('2026-12-25T00:01:00.000Z', now)).toBe(false);
    expect(isExpired(null, now)).toBe(false);
  });

  it('formatWaitDuration 展示等待时长', () => {
    const now = Date.parse('2026-12-25T02:30:00.000Z');
    expect(formatWaitDuration('2026-12-25T02:29:40.000Z', now)).toBe('刚刚');
    expect(formatWaitDuration('2026-12-25T02:00:00.000Z', now)).toBe('已等待 30 分钟');
    expect(formatWaitDuration('2026-12-24T23:00:00.000Z', now)).toBe('已等待 3 小时');
    expect(formatWaitDuration('2026-12-19T23:00:00.000Z', now)).toBe('已等待 5 天');
  });

  it('错误归类映射既有服务端文案与错误码', () => {
    expect(classifyNeedsYouActionError(new Error('Todo item not found or already handled'))).toBe('already_resolved');
    expect(classifyNeedsYouActionError(new Error('Review not found or already resolved'))).toBe('already_resolved');
    expect(classifyNeedsYouActionError(new Error('工作流实例不可用（控制器离线或已删除）'))).toBe('unavailable');
    expect(
      classifyNeedsYouActionError({ errors: [{ message: 'x', extensions: { code: 'INVALID_STATE' } }] }),
    ).toBe('unavailable');
    expect(
      classifyNeedsYouActionError({ errors: [{ message: 'x', extensions: { code: 'NOT_FOUND' } }] }),
    ).toBe('unavailable');
    expect(
      classifyNeedsYouActionError({ errors: [{ message: 'bad', extensions: { code: 'BAD_USER_INPUT' } }] }),
    ).toBe('validation');
    expect(classifyNeedsYouActionError(new Error('Not authenticated'))).toBe('auth');
    expect(classifyNeedsYouActionError(new Error('network down'))).toBe('retryable');
  });

  it('canSwitchWorkspaceForFocus 仅在 myWorkspaces 命中且不同于当前时切换', () => {
    const list = [workspace('w1'), workspace('w2')];
    expect(canSwitchWorkspaceForFocus('w2', 'w1', list)).toBe(true);
    expect(canSwitchWorkspaceForFocus('w1', 'w1', list)).toBe(false);
    expect(canSwitchWorkspaceForFocus('w9', 'w1', list)).toBe(false);
    expect(canSwitchWorkspaceForFocus(null, 'w1', list)).toBe(false);
    expect(canSwitchWorkspaceForFocus('w2', null, list)).toBe(true);
  });

  it('标签/来源/数量文案与站内路由校验', () => {
    expect(needsYouKindLabel('PERMISSION')).toBe('权限审批');
    expect(needsYouKindLabel('ELICITATION')).toBe('问询');
    expect(needsYouKindLabel('SESSION_REVIEW')).toBe('变更评审');
    expect(needsYouKindLabel('WORKFLOW_HUMAN_NODE')).toBe('工作流人类节点');
    expect(needsYouKindLabel('WORKGROUP_STALLED')).toBe('工作群组停滞');
    expect(needsYouSourceContext(item('x', { subtitle: '目录 A' }))).toBe('目录 A');
    expect(needsYouSourceContext(item('x'))).toBe('会话权限审批');
    expect(needsYouRoute(item('x'))).toBe('/sessions/s?focus=x');
    expect(needsYouRoute(item('x', { route: 'https://evil.example' }))).toBeNull();
    expect(needsYouRoute('javascript:alert(1)')).toBeNull();
    expect(needsYouRoute('/sessions/s1?review=r1')).toBe('/sessions/s1?review=r1');
    expect(MOBILE_COUNT_LABEL(0)).toBe('');
    expect(MOBILE_COUNT_LABEL(42)).toBe('42');
    expect(MOBILE_COUNT_LABEL(120)).toBe('99+');
  });
});
