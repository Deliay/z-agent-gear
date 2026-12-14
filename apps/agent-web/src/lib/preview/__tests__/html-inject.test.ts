// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { buildSelectionScript, injectSelectionScript } from '../html-inject';

const html = '<html><body><button id="go">Go</button></body></html>';

describe('html-inject · 协议 v1（T-INJ1~8）', () => {
  it('T-INJ1/T-INJ2 </body> 取最后一个匹配；无 body 尾部追加', () => {
    const withScript = '<html><body><script>var s = "</body>";</script><p>hi</p></body></html>';
    const out = injectSelectionScript(withScript, { token: 'tok' });
    expect(out.indexOf('data-zag-preview')).toBeLessThan(out.lastIndexOf('</body>'));
    expect(out.indexOf('data-zag-preview')).toBeGreaterThan(out.indexOf('var s = ";'));
    expect(out.endsWith('</body></html>')).toBe(true);

    const noBody = '<p>hi</p>';
    const appended = injectSelectionScript(noBody, { token: 't' });
    expect(appended.startsWith(noBody)).toBe(true);
    expect(appended).toContain('<script data-zag-preview="1">');
  });

  it('T-INJ3 初始 annotate=false：仍注入空闲运行时与样式，不包含直接 hover/click 监听', () => {
    const out = injectSelectionScript(html, { token: 'tok', initial: { annotate: false, locate: false } });
    expect(out).toContain('zag:ready');
    expect(out).toContain('data-zag-preview-style');
    expect(out).toContain('data-zag-annotated');
    expect(out).not.toContain("document.addEventListener('click'");
    expect(out).not.toContain("document.addEventListener('mouseover'");
  });

  it('T-INJ4/T-INJ5 执行脚本：启动发 ready，setMode 后事件委托开启，ping 回 ready', () => {
    document.body.innerHTML = '<div id="go">Go</div>';
    const out = injectSelectionScript(html, { token: 'tok' });
    const posted: Array<{ type: string; payload?: Record<string, unknown>; requestId?: string }> = [];
    const messageHandlers: Array<(e: MessageEvent) => void> = [];
    const fakeWindow = {
      parent: { postMessage: (message: { type: string }) => posted.push(message) },
      addEventListener: (type: string, handler: (e: MessageEvent) => void) => {
        if (type === 'message') messageHandlers.push(handler);
      },
    };
    const script = /<script data-zag-preview="1">([\s\S]*)<\/script>/.exec(out)![1];
    new Function('window', 'document', script)(fakeWindow, document);

    expect(posted.some((m) => m.type === 'zag:ready')).toBe(true);
    const send = (data: unknown) => messageHandlers.forEach((h) => h({ data } as MessageEvent));

    send({ zagPreview: true, v: 1, token: 'tok', type: 'zag:ping', payload: {} });
    expect(posted.filter((m) => m.type === 'zag:ready').length).toBeGreaterThanOrEqual(2);

    // setMode 前点击不产生 select
    const target = document.getElementById('go')!;
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(posted.some((m) => m.type === 'zag:select')).toBe(false);

    send({ zagPreview: true, v: 1, token: 'tok', type: 'zag:setMode', payload: { annotate: true, locate: true } });
    target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const select = posted.find((m) => m.type === 'zag:select') as unknown as { payload: { selector: string; innerHtml: string } };
    expect(select).toBeTruthy();
    expect(select.payload.selector).toBe('#go');
    expect(select.payload.innerHtml).toBe('Go');
    send({ zagPreview: true, v: 1, token: 'tok', type: 'zag:setMode', payload: { annotate: false, locate: false } });
  });

  it('T-INJ6 clearSelection 仅清 selected，annotated 保留；syncHighlights 双向同步', () => {
    document.body.innerHTML = '<div id="a">A</div><div id="b">B</div>';
    const out = injectSelectionScript(html, { token: 'tok' });
    const messageHandlers: Array<(e: MessageEvent) => void> = [];
    const fakeWindow = {
      parent: { postMessage: () => {} },
      addEventListener: (type: string, handler: (e: MessageEvent) => void) => {
        if (type === 'message') messageHandlers.push(handler);
      },
    };
    const script = /<script data-zag-preview="1">([\s\S]*)<\/script>/.exec(out)![1];
    new Function('window', 'document', script)(fakeWindow, document);
    const send = (data: unknown) => messageHandlers.forEach((h) => h({ data } as MessageEvent));

    send({
      zagPreview: true,
      v: 1,
      token: 'tok',
      type: 'zag:syncHighlights',
      payload: { selected: ['#a'], annotated: ['#b'] },
    });
    expect(document.getElementById('a')!.hasAttribute('data-zag-selected')).toBe(true);
    expect(document.getElementById('b')!.hasAttribute('data-zag-annotated')).toBe(true);

    send({ zagPreview: true, v: 1, token: 'tok', type: 'zag:clearSelection', payload: {} });
    expect(document.getElementById('a')!.hasAttribute('data-zag-selected')).toBe(false);
    expect(document.getElementById('b')!.hasAttribute('data-zag-annotated')).toBe(true);
  });

  it('T-INJ7 zag:locate 找不到回执 not-found 且带 requestId；命中回执 located', () => {
    document.body.innerHTML = '<div id="go">Go</div>';
    const out = injectSelectionScript(html, { token: 'tok', initial: { annotate: false, locate: true } });
    const posted: Array<{ type: string; payload: { requestId?: string; status?: string } }> = [];
    const messageHandlers: Array<(e: MessageEvent) => void> = [];
    const fakeWindow = {
      parent: { postMessage: (m: { type: string; payload: { requestId?: string; status?: string } }) => posted.push(m) },
      addEventListener: (type: string, handler: (e: MessageEvent) => void) => {
        if (type === 'message') messageHandlers.push(handler);
      },
    };
    const script = /<script data-zag-preview="1">([\s\S]*)<\/script>/.exec(out)![1];
    new Function('window', 'document', script)(fakeWindow, document);
    const send = (data: unknown) => messageHandlers.forEach((h) => h({ data } as MessageEvent));

    send({
      zagPreview: true,
      v: 1,
      token: 'tok',
      type: 'zag:locate',
      requestId: 'r1',
      payload: { selector: '#missing', requestId: 'r1' },
    });
    expect(posted.find((m) => m.type === 'zag:locate-result')?.payload).toEqual({ requestId: 'r1', status: 'not-found' });

    send({
      zagPreview: true,
      v: 1,
      token: 'tok',
      type: 'zag:locate',
      requestId: 'r2',
      payload: { selector: '#go', requestId: 'r2' },
    });
    expect(posted.filter((m) => m.type === 'zag:locate-result').at(-1)?.payload).toEqual({ requestId: 'r2', status: 'located' });
    expect(document.getElementById('go')!.hasAttribute('data-zag-highlight')).toBe(true);
  });

  it('T-INJ7b 定位高亮 2s 自动移除；重复 locate 重建定时器；clearLocate 立即清理', () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = '<div id="go">Go</div>';
      const out = injectSelectionScript(html, { token: 'tok', initial: { annotate: false, locate: true } });
      const messageHandlers: Array<(e: MessageEvent) => void> = [];
      const fakeWindow = {
        parent: { postMessage: () => {} },
        addEventListener: (type: string, handler: (e: MessageEvent) => void) => {
          if (type === 'message') messageHandlers.push(handler);
        },
      };
      const script = /<script data-zag-preview="1">([\s\S]*)<\/script>/.exec(out)![1];
      new Function('window', 'document', script)(fakeWindow, document);
      const send = (data: unknown) => messageHandlers.forEach((h) => h({ data } as MessageEvent));
      const locate = () => send({
        zagPreview: true,
        v: 1,
        token: 'tok',
        type: 'zag:locate',
        requestId: 'r',
        payload: { selector: '#go', requestId: 'r' },
      });
      const target = document.getElementById('go')!;

      locate();
      expect(target.hasAttribute('data-zag-highlight')).toBe(true);
      vi.advanceTimersByTime(1999);
      expect(target.hasAttribute('data-zag-highlight')).toBe(true);
      // 重复 locate 重建 2s 计时
      locate();
      vi.advanceTimersByTime(1500);
      expect(target.hasAttribute('data-zag-highlight')).toBe(true);
      vi.advanceTimersByTime(500);
      expect(target.hasAttribute('data-zag-highlight')).toBe(false);

      locate();
      expect(target.hasAttribute('data-zag-highlight')).toBe(true);
      send({ zagPreview: true, v: 1, token: 'tok', type: 'zag:clearLocate', payload: {} });
      expect(target.hasAttribute('data-zag-highlight')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-INJ8 选择器生成失败回执 selector-invalid 且不携带正文', () => {
    document.body.innerHTML = '<div id="go">Go</div>';
    const out = injectSelectionScript(html, { token: 'tok' });
    const posted: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const messageHandlers: Array<(e: MessageEvent) => void> = [];
    const fakeWindow = {
      parent: { postMessage: (m: { type: string; payload: Record<string, unknown> }) => posted.push(m) },
      addEventListener: (type: string, handler: (e: MessageEvent) => void) => {
        if (type === 'message') messageHandlers.push(handler);
      },
    };
    // 让 computeSelector 返回空串模拟 round-trip 失败
    const patchedScript = /<script data-zag-preview="1">([\s\S]*)<\/script>/.exec(out)![1]
      .replace(
        'function computeSelector(element, root) {',
        'function computeSelector(element, root) { return "";',
      );
    new Function('window', 'document', patchedScript)(fakeWindow, document);
    const send = (data: unknown) => messageHandlers.forEach((h) => h({ data } as MessageEvent));
    send({ zagPreview: true, v: 1, token: 'tok', type: 'zag:setMode', payload: { annotate: true, locate: false } });
    document.getElementById('go')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    const invalid = posted.find((m) => m.type === 'zag:selector-invalid');
    expect(invalid?.payload).toEqual({ reason: 'round-trip-mismatch' });
    expect(JSON.stringify(invalid)).not.toContain('Go');
    send({ zagPreview: true, v: 1, token: 'tok', type: 'zag:setMode', payload: { annotate: false, locate: false } });
  });

  it('buildSelectionScript 令牌逐字编码，防止脚本注入', () => {
    const script = buildSelectionScript('a"b\\c');
    expect(script).toContain('var TOKEN = "a\\"b\\\\c"');
    expect(script).toContain('data.token !== TOKEN');
  });
});
