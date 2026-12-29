import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

export type HeaderMap = Record<string, string | string[]>;

export const MAX_INJECTABLE_HTML_BYTES = 10 * 1024 * 1024;
export const INSPECTOR_VERSION = '1';

function findHeaderKey(headers: HeaderMap, name: string): string | undefined {
  const target = name.toLowerCase();
  return Object.keys(headers).find((key) => key.toLowerCase() === target);
}

export function getHeader(headers: HeaderMap, name: string): string | undefined {
  const key = findHeaderKey(headers, name);
  if (!key) return undefined;
  const value = headers[key];
  if (Array.isArray(value)) return value.length > 0 ? value[0] : undefined;
  return value;
}

function cloneAndDeleteHeader(headers: HeaderMap, name: string): HeaderMap {
  const next: HeaderMap = {};
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) continue;
    next[key] = value;
  }
  return next;
}

/**
 * 纯函数 HTML 预览注入器与响应头重写器（提案 §3.2 #1 / TD3 / §6.1）。
 * 普通访问完全旁路：仅鉴权预览请求且命中 text/html 时调用。
 */

export function isInjectableHtmlResponse(
  statusCode: number,
  headers: HeaderMap,
  bodyBytes: Buffer | number,
): boolean {
  if (statusCode === 204 || statusCode === 304) return false;
  const contentType = getHeader(headers, 'content-type') ?? '';
  if (!contentType.toLowerCase().includes('text/html')) return false;
  const length = typeof bodyBytes === 'number' ? bodyBytes : bodyBytes.byteLength;
  return length <= MAX_INJECTABLE_HTML_BYTES;
}

export interface DecodedHtmlBody {
  buffer: Buffer;
  headers: HeaderMap;
  decompressed: boolean;
}

/**
 * 上游忽略 `accept-encoding: identity` 仍返回压缩响应时解包；失败返回 null 由调用方原样透传。
 */
export function decodeHtmlBodyIfCompressed(
  headers: HeaderMap,
  bodyBuffer: Buffer,
): DecodedHtmlBody | null {
  const encoding = (getHeader(headers, 'content-encoding') ?? '').toLowerCase().trim();
  if (!encoding || encoding === 'identity') {
    return { buffer: bodyBuffer, headers: { ...headers }, decompressed: false };
  }
  const primary = encoding.split(',')[0]!.trim();
  try {
    // 输出上限防御压缩炸弹：最多只允许解压到 10 MiB（超限立即失败并回退原样透传）
    const maxOutputLength = MAX_INJECTABLE_HTML_BYTES;
    let buffer: Buffer;
    if (primary === 'gzip' || primary === 'x-gzip') {
      buffer = gunzipSync(bodyBuffer, { maxOutputLength });
    } else if (primary === 'br') {
      buffer = brotliDecompressSync(bodyBuffer, { maxOutputLength });
    } else if (primary === 'deflate') {
      buffer = inflateSync(bodyBuffer, { maxOutputLength });
    } else {
      return null;
    }
    return {
      buffer,
      headers: cloneAndDeleteHeader(headers, 'content-encoding'),
      decompressed: true,
    };
  } catch {
    return null;
  }
}

function escapeHtmlAttribute(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface InjectInspectorOptions {
  token: string;
  basePath: string;
  version?: string;
}

export function buildInspectorScriptTag(options: InjectInspectorOptions): string {
  const { token, basePath } = options;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+$/.test(token)) {
    throw new Error('Invalid inspector token');
  }
  const version = options.version ?? INSPECTOR_VERSION;
  if (!/^[A-Za-z0-9._-]+$/.test(version)) {
    throw new Error('Invalid inspector version');
  }
  return (
    `<script src="/api/gateway-assets/zag-inspector.js?v=${escapeHtmlAttribute(version)}" ` +
    `data-zag-inspector="1" ` +
    `data-zag-token="${escapeHtmlAttribute(token)}" ` +
    `data-zag-base-path="${escapeHtmlAttribute(basePath)}"></script>`
  );
}

export function injectInspectorScript(html: string, options: InjectInspectorOptions): string {
  const tag = buildInspectorScriptTag(options);
  const bodyClose = /<\/body\s*>/gi;
  let lastBody: { index: number } | null = null;
  let match: RegExpExecArray | null;
  while ((match = bodyClose.exec(html)) !== null) {
    lastBody = { index: match.index };
  }
  if (lastBody) {
    return `${html.slice(0, lastBody.index)}${tag}${html.slice(lastBody.index)}`;
  }
  const htmlClose = /<\/html\s*>/gi;
  let lastHtml: { index: number } | null = null;
  while ((match = htmlClose.exec(html)) !== null) {
    lastHtml = { index: match.index };
  }
  if (lastHtml) {
    return `${html.slice(0, lastHtml.index)}${tag}${html.slice(lastHtml.index)}`;
  }
  return `${html}${tag}`;
}

function relaxCsp(csp: string): string {
  const directives = csp
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  let replacedFrameAncestors = false;
  let sawScriptSrc = false;
  const next: string[] = [];
  for (const directive of directives) {
    const tokens = directive.split(/\s+/);
    const name = tokens[0]!.toLowerCase();
    if (name === 'frame-ancestors') {
      if (!replacedFrameAncestors) {
        next.push("frame-ancestors 'self'");
        replacedFrameAncestors = true;
      }
      continue;
    }
    if (name === 'script-src') {
      sawScriptSrc = true;
      if (!tokens.slice(1).some((token) => token === "'self'")) {
        next.push(`${directive} 'self'`);
      } else {
        next.push(directive);
      }
      continue;
    }
    next.push(directive);
  }
  if (!replacedFrameAncestors) next.push("frame-ancestors 'self'");
  if (!sawScriptSrc) next.push("script-src 'self'");
  return next.join('; ');
}

export interface RewritePreviewHeadersOptions {
  decompressed?: boolean;
}

export function rewritePreviewHeaders(
  headers: HeaderMap,
  bodyByteLength: number,
  options: RewritePreviewHeadersOptions = {},
): HeaderMap {
  const next: HeaderMap = {};
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (
      lower === 'x-frame-options' ||
      lower === 'etag' ||
      lower === 'content-length' ||
      lower === 'content-encoding' ||
      lower === 'referrer-policy' ||
      lower === 'cache-control' ||
      lower === 'content-security-policy'
    ) {
      if (lower === 'content-encoding' && !options.decompressed ) {
        next[lower] = value;
      }
      continue;
    }
    next[lower] = value;
  }

  const csp = getHeader(headers, 'content-security-policy');
  if (csp !== undefined) {
    next['content-security-policy'] = relaxCsp(csp);
  }
  next['referrer-policy'] = 'same-origin';
  next['cache-control'] = 'private, no-store';
  next['content-length'] = String(bodyByteLength);
  return next;
}
