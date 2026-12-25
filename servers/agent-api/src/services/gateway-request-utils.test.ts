import { describe, expect, it } from 'vitest';
import {
  getRawQueryParam,
  getRawQueryString,
  sanitizeCookieHeaderForUpstream,
  sanitizeUpstreamHeaders,
  stripInternalQuery,
} from './gateway-request-utils.js';

describe('gateway-request-utils', () => {
  it('strips only internal query fragments preserving flags/encoding/order', () => {
    expect(stripInternalQuery('import&raw&q=a%20b&__zag_preview=1&x=%2Fpath&__zag_pt=tok&__zag_preview')).toBe(
      'import&raw&q=a%20b&x=%2Fpath',
    );
    expect(stripInternalQuery('__zag_preview=1&__zag_pt=abc')).toBe('');
    expect(stripInternalQuery('?t=123&import&__zag_pt=abc&raw')).toBe('t=123&import&raw');
    expect(stripInternalQuery('a=1&&b=2')).toBe('a=1&&b=2');
    expect(stripInternalQuery('')).toBe('');
  });

  it('extracts raw query param without re-encoding', () => {
    expect(getRawQueryParam('import&raw&q=a%20b&__zag_preview=1&__zag_pt=tok', '__zag_preview')).toBe('1');
    expect(getRawQueryParam('__zag_preview&__zag_pt=tok', '__zag_preview')).toBe('');
    expect(getRawQueryParam('a=1&b=2', 'missing')).toBeNull();
    expect(getRawQueryString('http://x/a?import&raw&q=a%20b')).toBe('import&raw&q=a%20b');
  });

  it('filters platform token cookie while keeping app cookies', () => {
    expect(sanitizeCookieHeaderForUpstream('token=platform.jwt; app=1; theme=dark')).toBe('app=1; theme=dark');
    expect(sanitizeCookieHeaderForUpstream('token=platform.jwt')).toBeUndefined();
    expect(sanitizeCookieHeaderForUpstream('app=1')).toBe('app=1');
  });

  it('strips platform Authorization / token cookie / workspace and preview headers', () => {
    const out = sanitizeUpstreamHeaders(
      {
        host: 'platform.example',
        authorization: 'Bearer platform-jwt',
        cookie: 'token=platform-jwt; app=1',
        'x-workspace-id': 'ws-1',
        'x-zag-preview': '1',
        'x-zag-preview-token': 'pt',
        'transfer-encoding': 'chunked',
        'content-type': 'application/json',
        'accept-encoding': 'gzip, br',
        'x-app-header': ['a', 'b'],
      },
      { preview: true },
    );
    expect(out).toEqual({
      cookie: 'app=1',
      'content-type': 'application/json',
      'accept-encoding': 'identity',
      'x-app-header': ['a', 'b'],
    });
    expect(out.authorization).toBeUndefined();
    expect(out['x-workspace-id']).toBeUndefined();
  });

  it('websocket sanitization additionally drops handshake/hop-by-hop headers', () => {
    const out = sanitizeUpstreamHeaders(
      {
        authorization: 'Bearer jwt',
        cookie: 'token=jwt; app=1',
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-key': 'key',
        'sec-websocket-version': '13',
        'sec-websocket-extensions': 'permessage-deflate',
        'sec-websocket-protocol': 'vite-hmr',
        origin: 'http://localhost:5173',
      },
      { websocket: true },
    );
    expect(out).toEqual({ cookie: 'app=1', origin: 'http://localhost:5173' });
  });
});
