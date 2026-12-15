export type ResourceScopePlatform = 'linux' | 'darwin' | 'win32';

export interface ResourceScopeCapabilities {
  supported: boolean;
  cgroupV2: boolean;
  dockerProxy: boolean;
  platform: ResourceScopePlatform;
}

const ALLOWED_PLATFORMS = new Set<string>(['linux', 'darwin', 'win32']);

/**
 * 控制器 `register.resourceScopeCapabilities` 不可信载荷白名单归一化：
 * - 非普通对象 / 缺省 / 旧版 → `null`（平台按不支持处理）；
 * - 布尔严格 `=== true`，其余一律 `false`；
 * - `platform` 仅允许 `linux | darwin | win32`，缺失/超长/对象/非法 → 整个子对象归一 `null`；
 * - 仅保留白名单字段，丢弃其余未知字段。
 */
export function normalizeResourceScopeCapabilities(payload: unknown): ResourceScopeCapabilities | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const platform = record.platform;
  if (typeof platform !== 'string' || !ALLOWED_PLATFORMS.has(platform)) return null;
  return {
    supported: record.supported === true,
    cgroupV2: record.cgroupV2 === true,
    dockerProxy: record.dockerProxy === true,
    platform: platform as ResourceScopePlatform,
  };
}
