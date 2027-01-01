import { describe, it, expect } from 'vitest';
import {
  hasNextLinkHeader,
  normalizeRepoLabelColor,
  normalizeRepoLabelDescription,
  normalizeRepoLabelList,
  TRACKER_LABEL_DESCRIPTION_MAX_CHARS,
  TRACKER_LABEL_DESCRIPTION_TRUNCATED_MARKER,
  TRACKER_LABEL_LIST_LIMIT,
} from './github-tracker-labels.js';

describe('github-tracker-labels 纯归一', () => {
  it('颜色归一：可选 # 前缀、6 位十六进制转小写、非法返回 null', () => {
    expect(normalizeRepoLabelColor('#ABCDEF')).toBe('abcdef');
    expect(normalizeRepoLabelColor('abcdef')).toBe('abcdef');
    expect(normalizeRepoLabelColor('  #00AAFF ')).toBe('00aaff');
    expect(normalizeRepoLabelColor('red')).toBeNull();
    expect(normalizeRepoLabelColor('12345')).toBeNull();
    expect(normalizeRepoLabelColor('abcdef0')).toBeNull();
    expect(normalizeRepoLabelColor('')).toBeNull();
    expect(normalizeRepoLabelColor(null)).toBeNull();
    expect(normalizeRepoLabelColor(123456)).toBeNull();
  });

  it('描述归一：trim/空→null，超过 200 code point 截断并带标记、总长 ≤200 且不切裂 emoji', () => {
    expect(normalizeRepoLabelDescription('  hello  ')).toBe('hello');
    expect(normalizeRepoLabelDescription('   ')).toBeNull();
    expect(normalizeRepoLabelDescription(null)).toBeNull();
    expect(normalizeRepoLabelDescription(123)).toBeNull();

    const exact = '😀'.repeat(TRACKER_LABEL_DESCRIPTION_MAX_CHARS);
    expect(Array.from(normalizeRepoLabelDescription(exact)!).length).toBe(200);
    expect(normalizeRepoLabelDescription(exact)).toBe(exact);

    const longer = `${'长'.repeat(205)}😀`;
    const truncated = normalizeRepoLabelDescription(longer)!;
    expect(Array.from(truncated).length).toBeLessThanOrEqual(TRACKER_LABEL_DESCRIPTION_MAX_CHARS);
    expect(truncated.endsWith(TRACKER_LABEL_DESCRIPTION_TRUNCATED_MARKER)).toBe(true);
    expect(truncated).not.toContain('\uFFFD');
    expect(Array.from(truncated).some((char) => char === '😀')).toBe(false);
  });

  it('列表归一：过滤非法项、名称 50 Unicode 字符边界、去重保留首次、升序稳定、500 上限与 truncated', () => {
    const name50 = '😀'.repeat(50);
    const name51 = '😀'.repeat(51);
    const result = normalizeRepoLabelList([
      { name: ' beta ', color: '#00AAFF', description: ' 描述B ' },
      { name: 'Alpha', color: 'd73a4a', description: '   ' },
      { name: 'alpha', color: 'FFFFFF', description: '重复同名' },
      { name: '   ', color: '123456', description: '空名' },
      { name: 'x'.repeat(51), color: '123456', description: '超长名' },
      { name: 'gamma', color: 'red', description: 'bar' },
      { name: 'no-desc', color: null, description: null },
      { name: name50, color: 'ABCDEF', description: 'ok' },
      { name: name51, color: 'ABCDEF', description: 'too long' },
      null,
      'not-object',
      { name: 123, color: '111111' },
    ]);
    expect(result.truncated).toBe(false);
    expect(result.items.map((item) => item.name)).toEqual([
      'Alpha',
      'beta',
      'gamma',
      'no-desc',
      name50,
    ]);
    expect(result.items[0]).toEqual({ name: 'Alpha', color: 'd73a4a', description: null });
    expect(result.items[1]).toEqual({ name: 'beta', color: '00aaff', description: '描述B' });
    expect(result.items[2]).toEqual({ name: 'gamma', color: null, description: 'bar' });
    expect(result.items[3]).toEqual({ name: 'no-desc', color: null, description: null });
  });

  it('超过 500 项切片 500 且 truncated=true；truncatedHint 透传', () => {
    const many = Array.from({ length: 501 }, (_, index) => ({
      name: `label-${String(index).padStart(3, '0')}`,
      color: 'd73a4a',
      description: null,
    }));
    const result = normalizeRepoLabelList(many);
    expect(result.items).toHaveLength(TRACKER_LABEL_LIST_LIMIT);
    expect(result.truncated).toBe(true);
    expect(result.items[0].name).toBe('label-000');
    expect(result.items.at(-1)?.name).toBe('label-499');

    const hint = normalizeRepoLabelList([{ name: 'a' }], true);
    expect(hint.truncated).toBe(true);
    expect(normalizeRepoLabelList(null)).toEqual({ items: [], truncated: false });
    expect(normalizeRepoLabelList('bad')).toEqual({ items: [], truncated: false });
  });

  it('hasNextLinkHeader 解析单段/多段/大小写/rel=next', () => {
    expect(
      hasNextLinkHeader('<https://api.github.com/repositories/1/labels?page=2>; rel="next"'),
    ).toBe(true);
    expect(
      hasNextLinkHeader(
        '<https://api.github.com/repositories/1/labels?page=1>; rel="prev", <https://api.github.com/repositories/1/labels?page=3>; rel="next", <https://api.github.com/repositories/1/labels?page=9>; rel="last"',
      ),
    ).toBe(true);
    expect(hasNextLinkHeader('<https://api.github.com/repositories/1/labels?page=2>; rel=next')).toBe(true);
    expect(hasNextLinkHeader('<https://api.github.com/repositories/1/labels?page=2>; REL="NEXT"')).toBe(true);
    expect(hasNextLinkHeader('<https://api.github.com/repositories/1/labels?page=1>; rel="prev"')).toBe(false);
    expect(hasNextLinkHeader('')).toBe(false);
    expect(hasNextLinkHeader(null)).toBe(false);
    expect(hasNextLinkHeader(undefined)).toBe(false);
  });
});
