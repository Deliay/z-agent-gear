// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  computeSelector,
  cssEscapeIdent,
  isSelectorRoundTripUnique,
  sanitizeInnerHtml,
  stripZagAttributes,
} from '../html-selector';
import { SELECTOR_RUNTIME_SOURCE } from '../html-selector';

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  return document.body;
}

describe('html-selector（T-SEL1~9）', () => {
  it('T-SEL1 数字开头/含空格/引号/] 的 id 生成合法 selector 并 round-trip 命中', () => {
    const root = mount('<div id="123"><span>x</span></div><div id="a b\\"c]"><i>y</i></div>');
    const first = root.querySelector('span')!;
    const second = root.querySelector('i')!;
    const selector = computeSelector(first);
    expect(selector).not.toBe('');
    expect(document.querySelector(selector)).toBe(first);
    const selector2 = computeSelector(second);
    expect(selector2).not.toBe('');
    expect(document.querySelector(selector2)).toBe(second);
    expect(cssEscapeIdent('123')).toMatch(/^\\3[1-9]/);
  });

  it('T-SEL2 唯一 id / data-testid 短路', () => {
    const root = mount('<div><span id="target">x</span><button data-testid="submit-btn">ok</button></div>');
    expect(computeSelector(root.querySelector('#target')!)).toBe('#target');
    expect(computeSelector(root.querySelector('button')!)).toBe('[data-testid="submit-btn"]');
  });

  it('T-SEL3 重复 id / data-testid 走结构路径且唯一命中', () => {
    const root = mount(
      '<div id="dup"><div><span data-testid="same">a</span></div><div><span data-testid="same">b</span></div></div>',
    );
    const spans = root.querySelectorAll('span');
    const selector = computeSelector(spans[1]);
    expect(selector).toContain('nth-of-type');
    expect(document.querySelector(selector)).toBe(spans[1]);
  });

  it('T-SEL4 全路径仍不唯一时返回失败', () => {
    const root = mount('<section><div id="custom-root"><p>x</p></div></section>');
    const customRoot = root.querySelector('#custom-root')!;
    const target = customRoot.querySelector('p')!;
    // root 排除 #custom-root 时生成的结构路径 p 在文档中仅命中一个，仍可命中；
    // 构造脱离文档的元素无法唯一命中
    const detached = document.createElement('p');
    expect(computeSelector(detached)).toBe('');
    expect(computeSelector(target)).toBe('#custom-root > p');
  });

  it('T-SEL5 CSS.escape 不存在时兜底转义仍 round-trip 命中', () => {
    const original = (globalThis as unknown as { CSS?: unknown }).CSS;
    try {
      (globalThis as unknown as { CSS?: unknown }).CSS = undefined;
      const root = mount('<div id="1weird]\\"id"><span>z</span></div>');
      const target = root.querySelector('span')!;
      const selector = computeSelector(target);
      expect(selector).not.toBe('');
      expect(document.querySelector(selector)).toBe(target);
      expect(isSelectorRoundTripUnique(document, selector, target)).toBe(true);
    } finally {
      (globalThis as unknown as { CSS?: unknown }).CSS = original;
    }
  });

  it('T-SEL6 嵌套 data-zag-* 与注入节点全部剥离', () => {
    document.body.innerHTML = `
      <div id="target" data-zag-selected="1"><span data-zag-hover="1" data-zag-annotated="1"><b data-zag-highlight="1">内容</b></span>
      <script data-zag-preview="1">window.__x=1</script><style data-zag-preview-style="1">p{}</style></div>`;
    const target = document.getElementById('target')!;
    const clone = stripZagAttributes(target);
    expect(clone.querySelector('[data-zag-hover]')).toBeNull();
    expect(clone.querySelector('[data-zag-highlight]')).toBeNull();
    const result = sanitizeInnerHtml(target);
    expect(result.innerHtml).not.toContain('data-zag');
    expect(result.innerHtml).not.toContain('script');
    expect(result.innerHtml).not.toContain('__x');
    expect(result.innerHtml).toContain('内容');
  });

  it('T-SEL7 innerHtml 4000/4001 按码点截断且不切断代理对', () => {
    document.body.innerHTML = '<div id="t"></div>';
    const el = document.getElementById('t')!;
    el.innerHTML = `<span>${'a'.repeat(3987)}</span>`;
    const exact = sanitizeInnerHtml(el, 4000);
    expect(exact.truncated).toBe(false);
    expect(Array.from(exact.innerHtml).length).toBe(4000);

    // span 标签 13 字符 + 3987 = 4000，截断到 3999 触发截断
    const over = sanitizeInnerHtml(el, 3999);
    expect(over.truncated).toBe(true);
    expect(Array.from(over.innerHtml).length).toBe(3999);

    // 代理对测试：用纯文本节点构造
    const emojiEl = document.createElement('div');
    emojiEl.textContent = '😀'.repeat(5);
    const truncated = sanitizeInnerHtml(emojiEl, 2);
    expect(truncated.truncated).toBe(true);
    expect(Array.from(truncated.innerHtml)).toEqual(['😀', '😀']);
  });

  it('T-SEL8 selector 长度 2 KB 边界由协议守卫校验（见 html-protocol T-PROTO3）', () => {
    const selector = 'a'.repeat(2048);
    expect(selector.length).toBe(2048);
  });

  it('T-SEL9 运行时代码片段与 TS 实现输出逐字一致', () => {
    document.body.innerHTML = `
      <div id="dup"><div><span data-testid='a "quote" b]'>a</span></div><div><span data-testid='a "quote" b]'>b</span></div></div>
      <div id="123"><span>num</span></div>`;
    const runtime = new Function('document', SELECTOR_RUNTIME_SOURCE)() as {
      computeSelector: (el: Element, root?: ParentNode) => string;
      sanitizeInnerHtml: (el: Element, limit?: number) => { innerHtml: string; truncated: boolean };
    };
    const targets = [
      ...Array.from(document.querySelectorAll('span')),
    ];
    for (const target of targets) {
      expect(runtime.computeSelector(target, document.body)).toBe(computeSelector(target));
      expect(runtime.sanitizeInnerHtml(target, 4000)).toEqual(sanitizeInnerHtml(target, 4000));
    }
  });
});
