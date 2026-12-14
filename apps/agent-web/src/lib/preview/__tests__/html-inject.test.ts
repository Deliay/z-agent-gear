// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { buildSelectionScript, injectSelectionScript } from '../html-inject';

const html = '<html><body><button id="go">Go</button></body></html>';

describe('html-inject · 只读定位协议（T-RVDP25 / FE-09）', () => {
  it('annotate=false && locate=true：仍注入定位脚本，但不绑定选择事件', () => {
    const out = injectSelectionScript(html, { annotate: false, locate: true, token: 'tok' });
    expect(out).toContain('zag:locate');
    expect(out).toContain('locate-result');
    expect(out).toContain('var TOKEN = "tok"');
    expect(out).toContain('data-zag-highlight');
    expect(out).not.toContain("document.addEventListener('click'");
    expect(out).not.toContain("type: 'select'");
    expect(out).not.toContain("document.addEventListener('mouseover'");
  });

  it('annotate=false && locate=false：原样返回（预览零开销）', () => {
    expect(injectSelectionScript(html, { annotate: false, token: 'tok' })).toBe(html);
    expect(injectSelectionScript(html, { annotate: false, locate: false, token: 'tok' })).toBe(html);
  });

  it('annotate=true：保留选择能力与令牌校验；locate 能力同时存在', () => {
    const out = injectSelectionScript(html, { annotate: true, locate: true, token: 'tok' });
    expect(out).toContain("document.addEventListener('click'");
    expect(out).toContain("type: 'select'");
    expect(out).toContain("data.token !== TOKEN");
    expect(out).toContain('zag:locate');
    expect(out.indexOf('data-zag-preview')).toBeLessThan(out.indexOf('</body>'));
  });

  it('buildSelectionScript 令牌逐字编码，防止脚本注入', () => {
    const script = buildSelectionScript('a"b\\c', true);
    expect(script).toContain('var TOKEN = "a\\"b\\\\c"');
    expect(script).toContain('data.token !== TOKEN');
  });

  it('zag:locate 处理包含 selector 查询、高亮清理与 located/not-found 回执', () => {
    const script = buildSelectionScript('tok', false);
    expect(script).toContain("document.querySelector(selector)");
    expect(script).toContain("removeAttribute('data-zag-highlight')");
    expect(script).toContain("status: 'not-found'");
    expect(script).toContain("status: 'located'");
    expect(script).toContain('scrollIntoView');
  });
});
