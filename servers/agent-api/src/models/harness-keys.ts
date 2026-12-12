/**
 * Harness 标识与内置映射（纯模块，不依赖 Mongoose）。
 *
 * `harnessKey`（小写 slug）是全平台 canonical 标识，同时是 ACP server type；
 * `HarnessType` 大写枚举仅作为历史/回滚别名。
 */

export const HARNESS_TYPES = ['OPENCODE', 'KIMI_CODE', 'DEEPSEEK_HARNESS'] as const;
export type HarnessType = (typeof HARNESS_TYPES)[number];

/** 内置 Harness key（小写 slug）。 */
export const BUILTIN_HARNESS_KEYS = ['opencode', 'kimi_code', 'deepseek_harness'] as const;
export type BuiltinHarnessKey = (typeof BUILTIN_HARNESS_KEYS)[number];

export function isBuiltinHarnessKey(key: unknown): key is BuiltinHarnessKey {
  return typeof key === 'string' && (BUILTIN_HARNESS_KEYS as readonly string[]).includes(key);
}

/** HarnessType → ACP Server 类型（= harnessKey）映射（唯一事实来源）。 */
export const HARNESS_ACP_TYPES: Record<HarnessType, string> = {
  OPENCODE: 'opencode',
  KIMI_CODE: 'kimi_code',
  DEEPSEEK_HARNESS: 'deepseek_harness',
};

/** 反向映射（harnessKey → HarnessType），仅内置 key。 */
export const HARNESS_TYPE_FOR_ACP_SERVER: Record<string, HarnessType> = Object.fromEntries(
  Object.entries(HARNESS_ACP_TYPES).map(([harnessType, acpType]) => [
    acpType,
    harnessType as HarnessType,
  ]),
) as Record<string, HarnessType>;

/**
 * 将 canonical `harnessKeys` 投影为历史大写 `harnessTypes`（仅内置 key）：
 * 自定义 key 一律过滤，避免 GraphQL `[HarnessType!]!` 序列化失败。
 */
export function projectBuiltinHarnessTypes(keys: readonly unknown[]): HarnessType[] {
  const result: HarnessType[] = [];
  for (const key of keys) {
    const type = HARNESS_TYPE_FOR_ACP_SERVER[String(key)];
    if (type && !result.includes(type)) result.push(type);
  }
  return result;
}

/** 历史 uppercase HarnessType → 小写 key（去重保序）；未知类型忽略。 */
export function harnessKeysFromLegacyTypes(types: readonly unknown[]): string[] {
  const result: string[] = [];
  for (const type of types) {
    const key = HARNESS_ACP_TYPES[String(type) as HarnessType];
    if (key && !result.includes(key)) result.push(key);
  }
  return result;
}

/**
 * 读取云电脑 canonical Harness key 集合（全链路唯一口径）：
 * `harnessKeys` 非空优先；缺失/空时回退 deprecated uppercase `harnessTypes`。
 */
export function resolveHarnessKeysFromHost(host: {
  harnessKeys?: unknown;
  harnessTypes?: unknown;
} | null | undefined): string[] {
  const keys = Array.isArray(host?.harnessKeys)
    ? (host!.harnessKeys as unknown[]).map(String).filter(Boolean)
    : [];
  if (keys.length > 0) return keys;
  return harnessKeysFromLegacyTypes(
    Array.isArray(host?.harnessTypes) ? (host!.harnessTypes as unknown[]) : [],
  );
}
