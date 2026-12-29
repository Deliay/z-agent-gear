import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearRecentVisits,
  MAX_RECENT_VISITS,
  normalizeRecentVisits,
  quickJumpRecentsKey,
  readRecentVisits,
  recentVisitTargetFromPath,
  recordRecentVisit,
} from './quick-jump-recents';

const visit = (id: string, overrides: Partial<Parameters<typeof recordRecentVisit>[2]> = {}) => ({
  kind: 'SESSION' as const,
  id,
  title: `会话 ${id}`,
  subtitle: null,
  route: `/sessions/${id}`,
  visitedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

describe('quick-jump-recents 最近访问存储（F14）', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('按用户+工作区隔离，最多 10 条并按 visitedAt 倒序、kind:id 去重', () => {
    expect(quickJumpRecentsKey('u1', 'w1')).toBe('zag:quick-jump-recents:v1:u1:w1');
    for (let index = 1; index <= 12; index += 1) {
      recordRecentVisit('u1', 'w1', visit(`s${index}`), new Date(2026, 0, index));
    }
    const list = readRecentVisits('u1', 'w1');
    expect(list).toHaveLength(MAX_RECENT_VISITS);
    expect(list[0].id).toBe('s12');
    expect(list.map((item) => item.id)).not.toContain('s1');
    // 重复访问去重并置顶
    const next = recordRecentVisit('u1', 'w1', visit('s5', { title: '新标题' }), new Date(2026, 1, 1));
    expect(next).toHaveLength(10);
    expect(next[0]).toMatchObject({ id: 's5', title: '新标题' });
    expect(recordRecentVisit('u1', 'w2', visit('other'))).toHaveLength(1);
    expect(readRecentVisits('u1', 'w2')[0].id).toBe('other');
    expect(readRecentVisits('u2', 'w1')).toEqual([]);
    clearRecentVisits('u1', 'w1');
    expect(readRecentVisits('u1', 'w1')).toEqual([]);
  });

  it('读取时丢弃非法 kind/route/时间/外链项，不抛出', () => {
    localStorage.setItem(
      quickJumpRecentsKey('u1', 'w1'),
      JSON.stringify([
        visit('ok1'),
        { ...visit('bad-route'), route: 'https://evil.example/sessions/x' },
        { ...visit('bad-kind'), kind: 'NOPE' },
        { ...visit('bad-time'), visitedAt: 'not-a-date' },
        { ...visit('proto'), route: 'javascript:alert(1)' },
        null,
        'string',
      ]),
    );
    expect(readRecentVisits('u1', 'w1').map((item) => item.id)).toEqual(['ok1']);
    expect(normalizeRecentVisits('bad')).toEqual([]);
    localStorage.setItem(quickJumpRecentsKey('u1', 'w1'), '{bad-json');
    expect(readRecentVisits('u1', 'w1')).toEqual([]);
  });
});

describe('RECENT_VISIT_ROUTES 可补记详情路由识别', () => {
  it('识别会话/Bot/工作流/工作组/知识库文档路由，忽略其他路由', () => {
    expect(recentVisitTargetFromPath('/sessions/s1')).toEqual({ kind: 'SESSION', id: 's1' });
    expect(recentVisitTargetFromPath('/bots/b1')).toEqual({ kind: 'BOT', id: 'b1' });
    expect(recentVisitTargetFromPath('/workflows/w1')).toEqual({ kind: 'WORKFLOW_INSTANCE', id: 'w1' });
    expect(recentVisitTargetFromPath('/workgroups/g1')).toEqual({ kind: 'WORKGROUP', id: 'g1' });
    expect(recentVisitTargetFromPath('/knowledge-bases/kb1/a%20b/c')).toMatchObject({
      kind: 'KNOWLEDGE_BASE_DOCUMENT',
      id: 'kb1:/a b/c',
    });
    expect(recentVisitTargetFromPath('/settings')).toBeNull();
    expect(recentVisitTargetFromPath('/sessions/%E0%A4%A')).toBeNull();
    expect(recentVisitTargetFromPath('/knowledge-bases/kb1/%E0%A4%A')).toBeNull();
    expect(recentVisitTargetFromPath('/sessions')).toBeNull();
  });
});
