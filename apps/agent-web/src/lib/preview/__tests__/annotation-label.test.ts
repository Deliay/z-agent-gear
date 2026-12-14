import { describe, expect, it } from 'vitest';
import { annotationAnchorLabel, annotationAnchorTitle } from '../annotation-label';

describe('annotation-label（T-RVDP22）', () => {
  it('code 行号范围摘要', () => {
    expect(annotationAnchorLabel({ kind: 'code', filePath: 'a.ts', startLine: 3, endLine: 3 })).toBe('L3');
    expect(annotationAnchorLabel({ kind: 'code', filePath: 'a.ts', startLine: 3, endLine: 8 })).toBe('L3-L8');
  });

  it('html selector 与 markdown 文本摘要', () => {
    expect(annotationAnchorLabel({ kind: 'html', selector: '#main > button', innerHtml: '' })).toBe('#main > button');
    expect(annotationAnchorLabel({ kind: 'markdown', text: '  hello\nworld ', startOffset: 0, endOffset: 5 })).toBe('hello world');
  });

  it('长值截断 + 完整 title；空文本降级', () => {
    const long = 'a'.repeat(60);
    expect(annotationAnchorLabel({ kind: 'markdown', text: long, startOffset: 0, endOffset: 60 })).toBe(`${'a'.repeat(40)}…`);
    expect(annotationAnchorTitle({ kind: 'markdown', text: long, startOffset: 0, endOffset: 60 })).toBe(long);
    expect(annotationAnchorLabel({ kind: 'markdown', text: '   ', startOffset: 0, endOffset: 0 })).toBe('文本片段');
    expect(annotationAnchorLabel({ kind: 'html', selector: '', innerHtml: '' })).toBe('页面元素');
  });

  it('未知 / 空锚点降级为「位置」', () => {
    expect(annotationAnchorLabel(null)).toBe('位置');
    expect(annotationAnchorLabel({ kind: 'unknown' } as never)).toBe('位置');
  });
});
