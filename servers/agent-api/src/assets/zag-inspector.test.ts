import { describe, expect, it, beforeEach } from 'vitest';
import { ZAG_INSPECTOR_SCRIPT, ZAG_INSPECTOR_VERSION } from './zag-inspector.js';

interface FakeAttr {
  name: string;
  value: string;
}

function makeElement(tagName: string, doc: Record<string, unknown>, init: {
  id?: string;
  className?: string;
  textContent?: string;
  attrs?: Record<string, string>;
} = {}) {
  const attrs = new Map<string, string>(Object.entries(init.attrs ?? {}));
  const classList = (init.className ?? '').split(/\s+/).filter(Boolean);
  const el: Record<string, any> = {
    tagName: tagName.toUpperCase(),
    ownerDocument: doc,
    id: init.id ?? '',
    classList,
    textContent: init.textContent ?? '',
    parentNode: null,
    parentElement: null,
    children: [] as Array<Record<string, any>>,
    style: { cssText: '' },
    getAttribute: (name: string) => (attrs.has(name) ? attrs.get(name)! : null),
    hasAttribute: (name: string) => attrs.has(name),
    setAttribute: (name: string, value: string) => { attrs.set(name, String(value)); },
    removeAttribute: (name: string) => { attrs.delete(name); },
    get attributes(): FakeAttr[] {
      return [...attrs.entries()].map(([name, value]) => ({ name, value }));
    },
    appendChild(child: Record<string, any>) {
      child.parentNode = el;
      child.parentElement = el;
      el.children.push(child);
      return child;
    },
    removeChild(child: Record<string, any>) {
      const idx = el.children.indexOf(child);
      if (idx >= 0) el.children.splice(idx, 1);
      return child;
    },
    cloneNode(_deep?: boolean) {
      const clone = makeElement(tagName, doc, { id: init.id, className: classList.join(' '), textContent: init.textContent });
      for (const [name, value] of attrs.entries()) clone.setAttribute(name, value);
      clone.children = [];
      clone.parentNode = null;
      clone.parentElement = null;
      return clone;
    },
    get outerHTML() {
      const attrsText = [...attrs.entries()].map(([name, value]) => ` ${name}="${value}"`).join('');
      return `<${tagName.toLowerCase()}${attrsText}>${init.textContent ?? ''}</${tagName.toLowerCase()}>`;
    },
    get innerHTML() {
      return init.textContent ?? '';
    },
    getBoundingClientRect: () => ({ x: 10, y: 20, width: 120, height: 36 }),
    scrollIntoView: () => {},
    hasShadow: false,
    attachShadow() {
      const container: Record<string, any> = { children: [] as Array<Record<string, any>> };
      container.appendChild = (child: Record<string, any>) => {
        child.parentNode = container;
        container.children.push(child);
        return child;
      };
      return container;
    },
  };
  if (!classList.length && init.className) classList.push(...init.className.split(/\s+/));
  return el;
}

function createSandbox(locationInit: { pathname: string; search: string; hash?: string }) {
  const posts: Array<{ message: any; targetOrigin: string }> = [];
  const historyCalls: Array<{ type: string; url: string }> = [];
  const location: Record<string, any> = {
    origin: 'https://zag.example',
    pathname: locationInit.pathname,
    search: locationInit.search,
    hash: locationInit.hash ?? '',
  };
  function maybeMessage(..._args: unknown[]) { /* overloaded below */ }
  const parent = {
    postMessage(message: unknown, targetOrigin: string) {
      posts.push({ message, targetOrigin });
    },
  };
  const winListeners = new Map<string, Function[]>();
  const docListeners = new Map<string, Function[]>();
  const windowObj: Record<string, any> = {
    location,
    parent,
    getComputedStyle: () => ({
      display: 'flex',
      position: 'static',
      width: '120px',
      height: '36px',
      margin: '0px',
      padding: '4px',
      border: '1px solid rgb(0,0,0)',
      borderRadius: '4px',
      boxSizing: 'border-box',
      fontFamily: 'Inter',
      fontSize: '14px',
      fontWeight: '600',
      lineHeight: '20px',
      textAlign: 'center',
      color: 'rgb(0,0,0)',
      backgroundColor: 'rgb(255,255,255)',
      opacity: '1',
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: '8px',
      gridTemplateColumns: 'none',
      gridTemplateRows: 'none',
    }),
    addEventListener(type: string, fn: Function) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener() {},
  };

  const styleEls: Record<string, any>[] = [];
  const allElements: Record<string, any>[] = [];

  function applyUrl(url: string) {
    const parsed = new URL(url, `https://zag.example${location.pathname}${location.search}`);
    location.pathname = parsed.pathname;
    location.search = parsed.search;
    location.hash = parsed.hash;
  }

  const originalPushState = (state: unknown, _title: string, url?: string) => {
    historyCalls.push({ type: 'pushState', url: String(url ?? '') });
    if (url) applyUrl(url);
  };
  const originalReplaceState = (state: unknown, _title: string, url?: string) => {
    historyCalls.push({ type: 'replaceState', url: String(url ?? '') });
    if (url) applyUrl(url);
  };
  const historyObj = { state: {}, pushState: originalPushState, replaceState: originalReplaceState };

  const currentScript = {
    getAttribute(name: string) {
      if (name === 'data-zag-token') return 'nonce-abc123';
      if (name === 'data-zag-base-path') return '/api/gateway/ctrl1/app-main/';
      return null;
    },
  };

  const doc: Record<string, any> = {
    currentScript,
    createElement(tag: string) {
      const el = makeElement(tag, doc);
      if (tag === 'style') {
        styleEls.push(el);
        allElements.push(el);
      }
      return el;
    },
    querySelectorAll(selector: string) {
      if (selector === 'button') return allElements.filter((el) => el.tagName === 'BUTTON');
      if (selector === 'style[data-zag-preview-style]') {
        return styleEls.filter((el) => el.hasAttribute('data-zag-preview-style'));
      }
      if (selector === '[data-zag-annotated]') {
        return allElements.filter((el) => el.hasAttribute('data-zag-annotated'));
      }
      if (selector === '[data-zag-highlight]') {
        return allElements.filter((el) => el.hasAttribute('data-zag-highlight'));
      }
      if (selector === '[data-zag-selected]') {
        return allElements.filter((el) => el.hasAttribute('data-zag-selected'));
      }
      return allElements.filter((el) => el.matchesSelector ? el.matchesSelector(selector) : false);
    },
    querySelector(selector: string) {
      return doc.querySelectorAll(selector)[0] ?? null;
    },
    addEventListener(type: string, fn: Function) {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Function) {
      const list = docListeners.get(type) ?? [];
      docListeners.set(type, list.filter((item) => item !== fn));
    },
  };
  const body = makeElement('body', doc);
  const documentElement = makeElement('html', doc);
  body.appendChild(documentElement);
  (doc as Record<string, any>).body = body;
  (doc as Record<string, any>).documentElement = documentElement;
  (doc as Record<string, any>).head = makeElement('head', doc);
  // top-level container children aren't linked to body; query mapping handles document-level elements
  doc.appendChild = (child: Record<string, any>) => child;

  function run() {
    const fn = new Function(
      'window',
      'document',
      'history',
      'location',
      'setTimeout',
      'clearTimeout',
      'requestAnimationFrame',
      ZAG_INSPECTOR_SCRIPT,
    );
    fn(
      windowObj,
      doc,
      historyObj,
      location,
      (cb: Function) => setTimeout(cb, 0),
      clearTimeout,
      (cb: Function) => setTimeout(cb, 0),
    );
  }

  return {
    run,
    posts,
    historyCalls,
    location,
    windowObj,
    doc,
    body,
    allElements,
    winListeners,
    docListeners,
    historyObj,
    emitWindowMessage(data: any, opts: { origin?: string; source?: unknown } = {}) {
      const event = {
        data,
        origin: opts.origin ?? location.origin,
        source: opts.source ?? parent,
      };
      for (const fn of winListeners.get('message') ?? []) fn(event);
    },
    triggerDocument(type: string, event: Record<string, unknown>) {
      for (const fn of docListeners.get(type) ?? []) fn(event);
    },
  };
}

describe('zag-inspector asset', () => {
  it('is parseable, <= 25 KB, exposes version 1 and key protocol logic', () => {
    expect(ZAG_INSPECTOR_VERSION).toBe('1');
    expect(Buffer.byteLength(ZAG_INSPECTOR_SCRIPT, 'utf8')).toBeLessThanOrEqual(25 * 1024);
    expect(() => new Function(ZAG_INSPECTOR_SCRIPT)).not.toThrow();
    expect(ZAG_INSPECTOR_SCRIPT).toContain('zag:setInspectMode');
    expect(ZAG_INSPECTOR_SCRIPT).toContain('history.replaceState');
  });

  let sandbox: ReturnType<typeof createSandbox>;

  beforeEach(() => {
    sandbox = createSandbox({
      pathname: '/api/gateway/ctrl1/app-main/orders',
      search: '?tab=pending&__zag_preview=1&__zag_pt=secret#top',
      hash: '#top',
    });
  });

  it('cleans internal preview params via replaceState preserving business query/hash and posts ready', () => {
    sandbox.run();
    expect(sandbox.historyCalls[0]).toEqual({
      type: 'replaceState',
      url: '/api/gateway/ctrl1/app-main/orders?tab=pending#top',
    });
    expect(sandbox.location.search).toBe('?tab=pending');
    const ready = sandbox.posts.find((p) => p.message.type === 'zag:ready');
    expect(ready).toBeDefined();
    expect(ready!.targetOrigin).toBe('https://zag.example');
    expect(ready!.message).toMatchObject({
      zagPreview: true,
      v: 1,
      token: 'nonce-abc123',
      payload: {
        capabilities: { annotate: true, locate: true, highlight: true, inspect: true },
        routeUrl: '/orders?tab=pending#top',
      },
    });
  });

  it('preserves original query encoding/no-value flags when cleaning internal preview params', () => {
    sandbox = createSandbox({
      pathname: '/api/gateway/ctrl1/app-main/app/page',
      search: '?import&raw&q=a%20b&__zag_preview=1&__zag_pt=secret',
      hash: '#top',
    });
    sandbox.run();
    expect(sandbox.historyCalls[0]).toEqual({
      type: 'replaceState',
      url: '/api/gateway/ctrl1/app-main/app/page?import&raw&q=a%20b#top',
    });
    const ready = sandbox.posts.find((p) => p.message.type === 'zag:ready');
    expect(ready!.message.payload.routeUrl).toBe('/app/page?import&raw&q=a%20b#top');

    sandbox.historyObj.pushState({}, '', '/orders/2?import&raw&q=a%20b&__zag_preview=1');
    const routeChange = sandbox.posts.filter((p) => p.message.type === 'zag:route-change').at(-1);
    expect(routeChange!.message.payload).toEqual({
      routeUrl: '/orders/2?import&raw&q=a%20b',
    });

    sandbox.emitWindowMessage({
      zagPreview: true, v: 1, token: 'nonce-abc123', type: 'zag:ping',
    });
    const readyAgain = sandbox.posts.filter((p) => p.message.type === 'zag:ready').at(-1);
    expect(readyAgain!.message.payload.routeUrl).toBe('/orders/2?import&raw&q=a%20b');
  });

  it('ignores messages from invalid origin / source / token', () => {
    sandbox.run();
    const before = sandbox.posts.length;
    sandbox.emitWindowMessage({ zagPreview: true, v: 1, token: 'nonce-abc123', type: 'zag:ping' }, { origin: 'https://evil.example' });
    sandbox.emitWindowMessage({ zagPreview: true, v: 1, token: 'nonce-abc123', type: 'zag:ping' }, { source: {} });
    sandbox.emitWindowMessage({ zagPreview: true, v: 1, token: 'wrong', type: 'zag:ping' });
    sandbox.emitWindowMessage({ zagPreview: true, v: 2, token: 'nonce-abc123', type: 'zag:ping' });
    expect(sandbox.posts.length).toBe(before);

    sandbox.emitWindowMessage({ zagPreview: true, v: 1, token: 'nonce-abc123', type: 'zag:ping' });
    const readyPosts = sandbox.posts.filter((p) => p.message.type === 'zag:ready');
    expect(readyPosts.length).toBeGreaterThanOrEqual(2);
  });

  it('setInspectMode intercepts click and reports sanitized zag:element-picked context', () => {
    sandbox.run();
    const button = makeElement('button', sandbox.doc, {
      className: 'btn btn-primary',
      textContent: 'Pick me',
      attrs: { 'data-zag-selected': '1' },
    });
    button.parentElement = sandbox.body;
    sandbox.body.children.push(button);
    sandbox.allElements.push(button);

    sandbox.emitWindowMessage({
      zagPreview: true,
      v: 1,
      token: 'nonce-abc123',
      type: 'zag:setInspectMode',
      payload: { enabled: true },
    });
    // hover should be wired
    sandbox.triggerDocument('mousemove', { target: button });

    const prevented = { prevent: false, stopped: false };
    sandbox.triggerDocument('click', {
      target: button,
      preventDefault: () => { prevented.prevent = true; },
      stopPropagation: () => { prevented.stopped = true; },
      stopImmediatePropagation: () => {},
    });

    expect(prevented).toEqual({ prevent: true, stopped: true });
    const picked = sandbox.posts.find((p) => p.message.type === 'zag:element-picked');
    expect(picked).toBeDefined();
    expect(picked!.message.payload).toMatchObject({
      selector: 'button',
      tagName: 'button',
      classes: ['btn', 'btn-primary'],
      textSnippet: 'Pick me',
      routeUrl: '/orders?tab=pending#top',
      selected: true,
      boundingRect: { x: 10, y: 20, width: 120, height: 36 },
    });
    expect(picked!.message.payload.outerHtmlSnippet).not.toContain('data-zag-');
    expect(picked!.message.payload.computedStyles).toMatchObject({
      display: 'flex',
      color: 'rgb(0,0,0)',
      justifyContent: 'center',
    });
    expect(button.getAttribute('data-zag-selected')).toBe('1');

    // toggle off by clicking again
    sandbox.triggerDocument('click', { target: button });
    const picks = sandbox.posts.filter((p) => p.message.type === 'zag:element-picked');
    expect(picks.at(-1)!.message.payload.selected).toBe(false);
  });

  it('reports route-change on pushState and supports locate located/not-found', () => {
    sandbox.run();
    const button = makeElement('button', sandbox.doc, { id: 'pick-me' });
    button.parentElement = sandbox.body;
    sandbox.body.children.push(button);
    sandbox.allElements.push(button);

    sandbox.historyObj.pushState({}, '', '/orders/2?x=1&__zag_preview=1');
    const routeChange = sandbox.posts.filter((p) => p.message.type === 'zag:route-change').at(-1);
    expect(routeChange).toBeDefined();
    expect(routeChange!.message.payload).toEqual({ routeUrl: '/orders/2?x=1' });

    const locateNotFound = sandbox.posts.find((p) => p.message.type === 'zag:locate-result');
    expect(locateNotFound).toBeUndefined();
    sandbox.emitWindowMessage({
      zagPreview: true, v: 1, token: 'nonce-abc123', type: 'zag:locate',
      payload: { selector: 'button', requestId: 'r1' },
    });
    const located = sandbox.posts.find((p) => p.message.type === 'zag:locate-result');
    expect(located!.message.payload).toEqual({ requestId: 'r1', status: 'located' });

    sandbox.emitWindowMessage({
      zagPreview: true, v: 1, token: 'nonce-abc123', type: 'zag:locate',
      payload: { selector: '.missing', requestId: 'r2' },
    });
    const results = sandbox.posts.filter((p) => p.message.type === 'zag:locate-result');
    expect(results.at(-1)!.message.payload).toEqual({ requestId: 'r2', status: 'not-found' });
  });
});
