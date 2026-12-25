/**
 * 应用预览 URL 构造与基础常量（纯函数，便于单测与组件解耦）。
 *
 * - iframe 同源预览 URL 由服务端下发的 `basePath` + 相对路由拼装；
 * - 「新窗口打开」消费服务端 `endpoint` + 相对路由，不含任何 `__zag_*` 内部参数。
 */

export const APP_READY_TIMEOUT_MS = 2500;

export function normalizeAppRoutePath(raw: string | null | undefined): string {
  const value = (raw ?? '').trim();
  if (value === '') return '/';
  if (value.startsWith('/')) return value;
  if (value.startsWith('?')) return `/${value}`;
  return `/${value}`;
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
