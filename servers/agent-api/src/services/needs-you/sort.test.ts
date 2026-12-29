import { describe, it, expect } from 'vitest';
import { compareNeedsYouItems, isExpired, urgencyRank } from './sort.js';
import type { NeedsYouItem } from './types.js';

function item(overrides: Partial<NeedsYouItem> & { key: string }): NeedsYouItem {
  return {
    kind: 'SESSION_REVIEW',
    sourceId: 'src',
    title: 't',
    subtitle: null,
    route: '/x',
    createdAt: '2026-01-01T00:00:00.000Z',
    expiresAt: null,
    sessionId: null,
    permission: null,
    elicitation: null,
    review: null,
    workflowHumanNode: null,
    workgroupStalled: null,
    ...overrides,
  };
}

describe('needs-you sort', () => {
  it('isExpired 过滤 expiresAt <= now 与非法时间；无截止不算过期', () => {
    const now = new Date('2026-01-01T12:00:00.000Z');
    expect(isExpired(item({ key: 'a', expiresAt: '2026-01-01T12:00:00.000Z' }), now)).toBe(true);
    expect(isExpired(item({ key: 'b', expiresAt: '2026-01-01T12:00:01.000Z' }), now)).toBe(false);
    expect(isExpired(item({ key: 'c', expiresAt: null }), now)).toBe(false);
    expect(isExpired(item({ key: 'd', expiresAt: 'not-a-date' }), now)).toBe(true);
    expect(isExpired(item({ key: 'e', expiresAt: '' }), now)).toBe(false);
  });

  it('紧迫度：WORKGROUP_STALLED > WORKFLOW_HUMAN_NODE > SESSION_REVIEW', () => {
    expect(urgencyRank('WORKGROUP_STALLED')).toBeLessThan(urgencyRank('WORKFLOW_HUMAN_NODE'));
    expect(urgencyRank('WORKFLOW_HUMAN_NODE')).toBeLessThan(urgencyRank('SESSION_REVIEW'));
    expect(urgencyRank('PERMISSION')).toBeGreaterThan(urgencyRank('SESSION_REVIEW'));
  });

  it('有截止组在前按 expiresAt 升序；无截止组按紧迫度 → createdAt 升序 → key 升序', () => {
    const items = [
      item({ key: 'wg-b', kind: 'WORKGROUP_STALLED', createdAt: '2026-01-02T00:00:00.000Z' }),
      item({ key: 'wg-a', kind: 'WORKGROUP_STALLED', createdAt: '2026-01-02T00:00:00.000Z' }),
      item({ key: 'rev', kind: 'SESSION_REVIEW', createdAt: '2026-01-01T00:00:00.000Z' }),
      item({ key: 'wf', kind: 'WORKFLOW_HUMAN_NODE', createdAt: '2026-01-01T00:00:00.000Z' }),
      item({ key: 'perm-late', kind: 'PERMISSION', expiresAt: '2026-01-01T13:00:00.000Z' }),
      item({ key: 'rev-exp', kind: 'SESSION_REVIEW', expiresAt: '2026-01-01T12:30:00.000Z' }),
      item({ key: 'perm-early', kind: 'PERMISSION', expiresAt: '2026-01-01T12:10:00.000Z' }),
    ];
    const sorted = [...items].sort(compareNeedsYouItems);
    expect(sorted.map((entry) => entry.key)).toEqual([
      'perm-early',
      'rev-exp',
      'perm-late',
      'wg-a',
      'wg-b',
      'wf',
      'rev',
    ]);
  });

  it('非法/缺失 createdAt 排在后面且同紧迫度稳定；比较器对相同项返回 0', () => {
    const a = item({ key: 'b', kind: 'WORKFLOW_HUMAN_NODE', createdAt: 'bad-date' });
    const b = item({ key: 'a', kind: 'WORKFLOW_HUMAN_NODE', createdAt: '2026-01-01T00:00:00.000Z' });
    expect([a, b].sort(compareNeedsYouItems).map((entry) => entry.key)).toEqual(['a', 'b']);
    const same = item({ key: 'same', kind: 'WORKFLOW_HUMAN_NODE' });
    expect(compareNeedsYouItems(same, { ...same })).toBe(0);
  });
});
