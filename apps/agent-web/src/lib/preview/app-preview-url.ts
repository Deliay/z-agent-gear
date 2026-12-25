/**
 * 应用预览 URL 构造与基础常量（纯函数，便于单测与组件解耦）。
 *
 * - iframe 同源预览 URL 由服务端下发的 `basePath` + 相对路由拼装；
 * - 「新窗口打开」消费服务端 `endpoint` + 相对路由，不含任何 `__zag_*` 内部参数。
 */

import type { GatewayPreviewTokenData } from '../../graphql/types';

export const APP_READY_TIMEOUT_MS = 2500;
export const PREVIEW_TOKEN_REFRESH_LEAD_MS = 60_000;
export const PREVIEW_TOKEN_RETRY_DELAY_MS = 30_000;

export function normalizeAppRoutePath(raw: string | null | undefined): string {
  const value = (raw ?? '').trim();
  if (value === '') return '/';
  if (value.startsWith('/')) return value;
  if (value.startsWith('?')) return `/${value}`;
  return `/${value}`;
}

export function isPreviewTokenUsable(
  token: Pick<GatewayPreviewTokenData, 'expiresAt'> | null | undefined,
  leadMs = 10_000,
): boolean {
  if (!token) return false;
  const expiresAt = Date.parse(token.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt > Date.now() + leadMs;
}

function stripInternalQuery(search: string): string {
  const raw = (search || '').replace(/^\?/, '');
  if (!raw) return '';
  const kept: string[] = [];
  for (const segment of raw.split('&')) {
    if (!segment) continue;
    const eq = segment.indexOf('=');
    const rawKey = eq >= 0 ? segment.slice(0, eq) : segment;
    let key: string;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
    } catch {
      key = rawKey;
    }
    if (key.startsWith('__zag_')) continue;
    kept.push(segment);
  }
  return kept.length > 0 ? `?${kept.join('&')}` : '';
}

function splitRoutePath(routePath: string): { pathPart: string; query: string; hash: string } {
  const normalized = normalizeAppRoutePath(routePath);
  const hashIndex = normalized.indexOf('#');
  const hash = hashIndex >= 0 ? normalized.slice(hashIndex) : '';
  const beforeHash = hashIndex >= 0 ? normalized.slice(0, hashIndex) : normalized;
  const queryIndex = beforeHash.indexOf('?');
  const pathPart = queryIndex >= 0 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const query = queryIndex >= 0 ? beforeHash.slice(queryIndex + 1) : '';
  return { pathPart, query, hash };
}

/** 同源代理预览 URL：`{basePath}{path}?__zag_preview=1&__zag_pt={token}`（保留业务 query/hash） */
export function buildGatewayPreviewUrl(basePath: string, routePath: string, token: string): string {
  const base = basePath.endsWith('/') ? basePath : `${basePath}/`;
  const { pathPart, query, hash } = splitRoutePath(routePath);
  const relative = pathPart.replace(/^\/+/, '');
  const previewParams = `__zag_preview=1&__zag_pt=${encodeURIComponent(token)}`;
  return `${base}${relative}?${query ? `${query}&${previewParams}` : previewParams}${hash}`;
}

/** 「新窗口打开」纯净地址：服务端 `endpoint` + 当前相对路由，不含任何 `__zag_*` 内部参数 */
export function buildGatewayExternalUrl(endpoint: string, routePath: string): string {
  const base = endpoint.endsWith('/') ? endpoint : `${endpoint}/`;
  const { pathPart, query, hash } = splitRoutePath(routePath);
  const relative = pathPart.replace(/^\/+/, '');
  return `${base}${relative}${query ? `?${query}` : ''}${hash}`;
}

/**
 * 从同源 iframe 实际 location 还原应用相对路由（全页跳转 / 服务端重定向后同步路由栏）：
 * 先剥离服务端 `basePath` 前缀，再剥离 `__zag_*` 内部 query 参数，保留业务 query 与 hash。
 */
export function extractAppRouteFromIframeLocation(
  location: { pathname: string; search?: string; hash?: string },
  basePath?: string | null,
): string {
  let pathname = location.pathname || '/';
  // 仅真实 HTTP(S) 同源页面路径以 / 开头；about:blank / blob 等测试或特殊 URL 归为根路径
  if (!pathname.startsWith('/')) {
    return normalizeAppRoutePath(location.hash || '/');
  }
  const base = (basePath || '').replace(/\/+$/, '');
  if (base) {
    if (pathname === base || pathname === `${base}/`) {
      pathname = '/';
    } else if (pathname.startsWith(`${base}/`)) {
      pathname = pathname.slice(base.length);
    }
  }
  const cleanSearch = stripInternalQuery(location.search ?? '');
  return normalizeAppRoutePath(`${pathname || '/'}${cleanSearch}${location.hash ?? ''}`);
}
