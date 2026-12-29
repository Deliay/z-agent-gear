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

  it('app 元素锚点：摘要优先 tagName + #id / 首类名，title 保留完整 selector', () => {
    const base = {
      kind: 'app' as const,
      selector: 'main > section#orders > button.btn-primary.foo',
      tagName: 'button',
      id: '',
      classes: ['btn-primary', 'foo'],
      textSnippet: '保存',
      outerHtmlSnippet: '<button class="btn-primary foo">保存</button>',
      computedStyles: {},
      boundingRect: null,
      routeUrl: '/orders',
    };
    expect(annotationAnchorLabel({ ...base, id: 'save' })).toBe('button#save');
    expect(annotationAnchorLabel({ ...base, id: '', classes: ['btn-primary'] })).toBe('button.btn-primary');
    expect(annotationAnchorLabel(base)).toBe('button.btn-primary');
    expect(annotationAnchorLabel({ ...base, tagName: '', classes: [], selector: '#only-selector' })).toBe('#only-selector');
    expect(annotationAnchorTitle({ ...base, id: 'save' })).toBe('main > section#orders > button.btn-primary.foo');
  });
});
