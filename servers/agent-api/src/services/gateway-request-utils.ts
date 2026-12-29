/**
 * 端口网关代理请求工具（Issue #891 返工）：
 * - 原始 query 串保真：仅按 URL 解码后的 key 过滤 `__zag_preview` / `__zag_pt` 片段，
 *   原样保留顺序、无值标志（`?import&raw`）与原始 percent-encoding（`%20` 不改 `+`）；
 * - 上游请求头净化：剔除平台凭据（`Authorization`、Cookie 中的 `token` 字段），
 *   保留目标应用自身 Cookie；预览请求强制 `accept-encoding: identity`。
 */

export function decodeQueryComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

/** 仅过滤内部预览参数片段，其余 query 片段原样保留（顺序/无值标志/编码不变）。 */
export function stripInternalQuery(rawQuery: string): string {
  if (!rawQuery) return '';
  const raw = rawQuery.startsWith('?') ? rawQuery.slice(1) : rawQuery;
  if (!raw) return '';
  const kept = raw.split('&').filter((segment) => {
    const eq = segment.indexOf('=');
    const rawKey = eq >= 0 ? segment.slice(0, eq) : segment;
    const key = decodeQueryComponent(rawKey);
    return key !== '__zag_preview' && key !== '__zag_pt';
  });
  return kept.join('&');
}

/** 从原始 query 串取首个指定 key 的解码值（无值标志返回空串；缺省返回 null）。 */
export function getRawQueryParam(rawQuery: string, name: string): string | null {
  if (!rawQuery) return null;
  const raw = rawQuery.startsWith('?') ? rawQuery.slice(1) : rawQuery;
  for (const segment of raw.split('&')) {
    if (!segment) continue;
    const eq = segment.indexOf('=');
    const rawKey = eq >= 0 ? segment.slice(0, eq) : segment;
    if (decodeQueryComponent(rawKey) !== name) continue;
    const rawValue = eq >= 0 ? segment.slice(eq + 1) : '';
    return decodeQueryComponent(rawValue);
  }
  return null;
}

export function getRawQueryString(url: string | undefined): string {
  const raw = url ?? '';
  const idx = raw.indexOf('?');
  return idx >= 0 ? raw.slice(idx + 1) : '';
}

/** 从 Cookie 头中剔除平台登录凭据 `token` 字段，保留目标应用自身 cookie。 */
export function sanitizeCookieHeaderForUpstream(cookieHeader: string): string | undefined {
  const kept = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .filter((part) => {
      const eq = part.indexOf('=');
      const key = (eq >= 0 ? part.slice(0, eq) : part).trim();
      return key !== 'token';
    });
  return kept.length > 0 ? kept.join('; ') : undefined;
}

export type HeaderValue = string | string[] | undefined;

export interface SanitizeUpstreamHeaderOptions {
  /** 预览模式：强制上游不压缩（便于按需注入） */
  preview?: boolean;
  /** WebSocket Upgrade：同时剔除握手专用头与 hop-by-hop 头 */
  websocket?: boolean;
}

const ALWAYS_STRIP = new Set([
  'host',
  'authorization',
  'x-zag-preview',
  'x-zag-preview-token',
  'x-workspace-id',
  'transfer-encoding',
]);

const WEBSOCKET_STRIP = new Set([
  'connection',
  'upgrade',
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
  'sec-websocket-protocol',
]);

export function sanitizeUpstreamHeaders(
  headers: Record<string, HeaderValue>,
  options: SanitizeUpstreamHeaderOptions = {},
): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (ALWAYS_STRIP.has(lower)) continue;
    if (options.websocket && WEBSOCKET_STRIP.has(lower)) continue;
    if (lower === 'cookie') {
      if (typeof value === 'string') {
        const filtered = sanitizeCookieHeaderForUpstream(value);
        if (filtered) result.cookie = filtered;
      } else if (Array.isArray(value)) {
        const filtered = value
          .map((item) => sanitizeCookieHeaderForUpstream(item))
          .filter((item): item is string => Boolean(item))
          .join('; ');
        if (filtered) result.cookie = filtered;
      }
      continue;
    }
    result[lower] = value;
  }
  if (options.preview) {
    result['accept-encoding'] = 'identity';
  }
  return result;
}
