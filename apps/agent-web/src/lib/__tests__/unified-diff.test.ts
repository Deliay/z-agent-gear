import { describe, it, expect } from 'vitest';
import { parseUnifiedDiff } from '../unified-diff';

const PATCH = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,3 +1,4 @@',
  ' context one',
  '-old line',
  '+new line',
  '+added line',
  ' context two',
].join('\n');

describe('parseUnifiedDiff（T-GDCW2）', () => {
  it('解析 hunk 头与上下文/新增/删除行，并生成双栏行号', () => {
    const lines = parseUnifiedDiff(PATCH);

    expect(lines[0]).toMatchObject({ type: 'hunk', text: '@@ -1,3 +1,4 @@' });
    expect(lines.filter((line) => line.type !== 'hunk')).toEqual([
      { type: 'context', text: 'context one', oldLineNumber: 1, newLineNumber: 1 },
      { type: 'del', text: 'old line', oldLineNumber: 2 },
      { type: 'add', text: 'new line', newLineNumber: 2 },
      { type: 'add', text: 'added line', newLineNumber: 3 },
      { type: 'context', text: 'context two', oldLineNumber: 3, newLineNumber: 4 },
    ]);
  });

  it('忽略文件头元信息，从第一个 hunk 开始解析', () => {
    const lines = parseUnifiedDiff(PATCH);
    expect(lines.some((line) => line.text.startsWith('diff --git'))).toBe(false);
    expect(lines.some((line) => line.text.startsWith('+++'))).toBe(false);
  });

  it('兼容 CRLF 与缺失尾换行', () => {
    const crlf = PATCH.replace(/\n/g, '\r\n');
    expect(parseUnifiedDiff(crlf)).toEqual(parseUnifiedDiff(PATCH));
    expect(() => parseUnifiedDiff('@@ -1 +1 @@\n-a\n+b')).not.toThrow();
  });

  it('兼容截断尾部（hunk 头不完整 / 中间截断）', () => {
    const truncated = '@@ -1,2 +1,2 @@\n context\n+added with no trailing newline';
    expect(() => parseUnifiedDiff(truncated)).not.toThrow();
    expect(parseUnifiedDiff(truncated).at(-1)).toMatchObject({ type: 'add', text: 'added with no trailing newline' });

    const brokenHeader = '@@ -1,2 +1';
    expect(parseUnifiedDiff(brokenHeader)[0]).toMatchObject({ type: 'hunk', text: '@@ -1,2 +1' });
  });

  it('忽略 "\\ No newline at end of file" 标记', () => {
    const patch = '@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n\\ No newline at end of file';
    const lines = parseUnifiedDiff(patch);
    expect(lines.map((line) => line.type)).toEqual(['hunk', 'del', 'add']);
  });

  it('空 patch 返回空数组', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
  });
});
