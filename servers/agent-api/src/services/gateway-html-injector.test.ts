import { describe, expect, it } from 'vitest';
import { gzipSync, brotliCompressSync, deflateSync } from 'node:zlib';
import {
  MAX_INJECTABLE_HTML_BYTES,
  decodeHtmlBodyIfCompressed,
  getHeader,
  injectInspectorScript,
  isInjectableHtmlResponse,
  rewritePreviewHeaders,
} from './gateway-html-injector.js';

const HTML = '<!doctype html><html><head><title>x</title></head><body><main>hi</main></body></html>';
const SCRIPT = (token: string, basePath: string) =>
  `<script src="/api/gateway-assets/zag-inspector.js?v=1" data-zag-inspector="1" data-zag-token="${token}" data-zag-base-path="${basePath}"></script>`;

describe('gateway-html-injector', () => {
  it('isInjectableHtmlResponse only true for non-204/304 text/html <= 10 MiB', () => {
    expect(isInjectableHtmlResponse(200, { 'content-type': 'text/html; charset=utf-8' }, Buffer.from(HTML))).toBe(true);
    expect(isInjectableHtmlResponse(200, { 'Content-Type': ['TEXT/HTML'] }, Buffer.from(HTML))).toBe(true);
    expect(isInjectableHtmlResponse(200, { 'content-type': 'application/json' }, Buffer.from(HTML))).toBe(false);
    expect(isInjectableHtmlResponse(204, { 'content-type': 'text/html' }, Buffer.from(HTML))).toBe(false);
    expect(isInjectableHtmlResponse(304, { 'content-type': 'text/html' }, Buffer.from(HTML))).toBe(false);
    expect(
      isInjectableHtmlResponse(200, { 'content-type': 'text/html' }, Buffer.alloc(MAX_INJECTABLE_HTML_BYTES + 1)),
    ).toBe(false);
  });

  it('injects before the last </body> (case-insensitive) with whitelisted token and escaped basePath', () => {
    const out = injectInspectorScript(HTML, { token: 'abc123_-', basePath: '/api/gateway/c/app/' });
    expect(out).toContain(`<main>hi</main>${SCRIPT('abc123_-', '/api/gateway/c/app/')}</body>`);
    expect(out.indexOf('data-zag-inspector')).toBeLessThan(out.lastIndexOf('</body>'));

    const escaped = injectInspectorScript('<html><body></body></html>', {
      token: 'tok',
      basePath: '/api/gateway/c/a"b&<>/',
    });
    expect(escaped).not.toContain('a"b&<>');
    expect(escaped).toContain('data-zag-base-path="/api/gateway/c/a&quot;b&amp;&lt;&gt;/"');

    expect(() => injectInspectorScript(HTML, { token: 'bad"<script>', basePath: '/' })).toThrow();
  });

  it('falls back to last </html> when no body close, else appends at end', () => {
    const withHtml = '<!doctype html><HTML>text</HTML>';
    expect(injectInspectorScript(withHtml, { token: 't', basePath: '/' })).toContain(`${SCRIPT('t', '/')}</HTML>`);

    const fragment = '<div>fragment</div>';
    expect(injectInspectorScript(fragment, { token: 't', basePath: '/' })).toBe(
      `${fragment}${SCRIPT('t', '/')}`,
    );
  });

  it('decodes gzip / brotli / deflate HTML and removes content-encoding', () => {
    for (const [enc, body] of [
      ['gzip', gzipSync(Buffer.from(HTML))],
      ['br', brotliCompressSync(Buffer.from(HTML))],
      ['deflate', deflateSync(Buffer.from(HTML))],
    ] as const) {
      const decoded = decodeHtmlBodyIfCompressed(
        { 'content-type': 'text/html', 'content-encoding': enc },
        body,
      );
      expect(decoded).not.toBeNull();
      expect(decoded!.decompressed).toBe(true);
      expect(decoded!.buffer.toString('utf8')).toBe(HTML);
      expect(getHeader(decoded!.headers, 'content-encoding')).toBeUndefined();
    }
    expect(decodeHtmlBodyIfCompressed({ 'content-encoding': 'gzip' }, Buffer.from('not-gzip'))).toBeNull();
    const identity = decodeHtmlBodyIfCompressed({ 'content-type': 'text/html' }, Buffer.from(HTML));
    expect(identity!.decompressed).toBe(false);
  });

  it('rejects decompression bombs (> 10 MiB output) for gzip/br/deflate and returns null for passthrough', () => {
    const bomb = Buffer.alloc(MAX_INJECTABLE_HTML_BYTES + 1, 0);
    const cases: Array<[string, Buffer]> = [
      ['gzip', gzipSync(bomb)],
      ['br', brotliCompressSync(bomb)],
      ['deflate', deflateSync(bomb)],
    ];
    for (const [encoding, body] of cases) {
      expect(body.byteLength).toBeLessThan(MAX_INJECTABLE_HTML_BYTES);
      expect(
        decodeHtmlBodyIfCompressed({ 'content-type': 'text/html', 'content-encoding': encoding }, body),
      ).toBeNull();
    }
  });

  it('rewrites preview headers: remove framing/etag/caching, relax CSP, set referrer/cache/content-length', () => {
    const headers = rewritePreviewHeaders(
      {
        'content-type': 'text/html; charset=utf-8',
        'x-frame-options': 'DENY',
        etag: '"v1"',
        'cache-control': 'public, max-age=3600',
        'content-security-policy': "default-src 'self'; frame-ancestors 'none'; img-src data:",
        'content-length': '10',
        'content-encoding': 'gzip',
        'set-cookie': ['a=1', 'b=2'],
      },
      123,
      { decompressed: true },
    );
    expect(getHeader(headers, 'x-frame-options')).toBeUndefined();
    expect(getHeader(headers, 'etag')).toBeUndefined();
    expect(getHeader(headers, 'content-encoding')).toBeUndefined();
    expect(getHeader(headers, 'etag')).toBeUndefined();
    expect(getHeader(headers, 'cache-control')).toBe('private, no-store');
    expect(getHeader(headers, 'referrer-policy')).toBe('same-origin');
    expect(getHeader(headers, 'content-length')).toBe('123');
    expect(getHeader(headers, 'content-type')).toBe('text/html; charset=utf-8');
    expect(headers['set-cookie']).toEqual(['a=1', 'b=2']);

    const csp = getHeader(headers, 'content-security-policy')!;
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toContain("frame-ancestors 'none'");
    expect(csp).toContain("img-src data:");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toMatch(/script-src[^;]*'self'/);

    const noFrame = rewritePreviewHeaders({ 'content-security-policy': "script-src 'unsafe-inline'" }, 3);
    const csp2 = getHeader(noFrame, 'content-security-policy')!;
    expect(csp2).toContain("frame-ancestors 'self'");
    expect(csp2).toMatch(/script-src 'unsafe-inline' 'self'/);

    const noCsp = rewritePreviewHeaders({ 'content-type': 'text/html' }, 4);
    expect(getHeader(noCsp, 'content-security-policy')).toBeUndefined();
    // not decompressed: keep content-encoding if present
    const stillEncoded = rewritePreviewHeaders({ 'content-encoding': 'gzip' }, 4);
    expect(getHeader(stillEncoded, 'content-encoding')).toBe('gzip');
  });
});
