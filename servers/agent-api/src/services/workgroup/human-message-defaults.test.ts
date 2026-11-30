import { describe, expect, it } from 'vitest';
import { deriveHumanMessageDefaults } from './human-message-defaults.js';

describe('人类消息缺省兜底（T-WGO4a）', () => {
  it('slug 格式稳定且合法，subject/description 从正文单行化截取', () => {
    const body = `第一行\n\n第二行  ${'x'.repeat(300)}`;
    const defaults = deriveHumanMessageDefaults(body, { now: 1_700_000_000_000, shortId: 'abc123' });
    expect(defaults.slug).toBe('human-1700000000000-abc123');
    expect(defaults.slug).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(defaults.subject.startsWith('第一行 第二行')).toBe(true);
    expect(defaults.subject.length).toBe(80);
    expect(defaults.description.length).toBe(200);
    expect(defaults.description).not.toContain('\n');
  });

  it('不足上限时取实际长度', () => {
    expect(deriveHumanMessageDefaults('短消息', { now: 1, shortId: 'x1' })).toEqual({
      slug: 'human-1-x1',
      subject: '短消息',
      description: '短消息',
    });
  });

  it('空正文拒绝', () => {
    expect(() => deriveHumanMessageDefaults('   ')).toThrow(/body/);
  });
});
