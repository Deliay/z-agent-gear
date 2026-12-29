// 与 servers/agent-api/src/models/harness-config.ts 同步演进（admin-api 为唯一写方，agent-api 只读镜像）
import mongoose from 'mongoose';

/**
 * 内置 Harness key（小写 slug，同时是 ACP server type）。
 * 全平台唯一口径；`HarnessType` 大写枚举仅作为历史/回滚别名。
 */
export const BUILTIN_HARNESS_KEYS = ['opencode', 'kimi_code', 'deepseek_harness'] as const;
export type BuiltinHarnessKey = (typeof BUILTIN_HARNESS_KEYS)[number];

/** 历史大写 Harness 枚举（deprecated；仅供旧客户端/回滚读取）。 */
export const HARNESS_CONFIG_TYPES = ['OPENCODE', 'KIMI_CODE', 'DEEPSEEK_HARNESS'] as const;
export type HarnessConfigType = (typeof HARNESS_CONFIG_TYPES)[number];

/** 大写枚举 → 小写 harnessKey 的唯一映射表。 */
export const HARNESS_TYPE_TO_KEY: Record<HarnessConfigType, BuiltinHarnessKey> = {
  OPENCODE: 'opencode',
  KIMI_CODE: 'kimi_code',
  DEEPSEEK_HARNESS: 'deepseek_harness',
};

/** 小写 harnessKey → 大写枚举（仅内置；用于冗余列回写）。 */
export const HARNESS_KEY_TO_TYPE: Record<BuiltinHarnessKey, HarnessConfigType> = {
  opencode: 'OPENCODE',
  kimi_code: 'KIMI_CODE',
  deepseek_harness: 'DEEPSEEK_HARNESS',
};

/** Harness key 格式（全平台唯一口径）。 */
export const HARNESS_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;

/**
 * 保留 Harness key：内置 3 个 + ACP 检测器已占用 key。
 * 自定义 Harness 不得占用（大小写不敏感比较）。
 */
export const RESERVED_HARNESS_KEYS: readonly string[] = [
  ...BUILTIN_HARNESS_KEYS,
  'github_copilot',
  'claude_code',
  'gemini_cli',
  'codex',
  'mimo_code',
];

export function isBuiltinHarnessKey(key: string): key is BuiltinHarnessKey {
  return (BUILTIN_HARNESS_KEYS as readonly string[]).includes(key);
}

/** 保留内置 ACP Harness key（无 cloudworkloads 行，但恒在配置列表且可配 tuiAttachCommand）。 */
export const RESERVED_ACP_HARNESS_KEYS = [
  'claude_code',
  'codex',
  'github_copilot',
  'gemini_cli',
  'mimo_code',
] as const;
export type ReservedAcpHarnessKey = (typeof RESERVED_ACP_HARNESS_KEYS)[number];

export const RESERVED_ACP_HARNESS_META: Record<
  ReservedAcpHarnessKey,
  { displayName: string }
> = {
  claude_code: { displayName: 'Claude Code' },
  codex: { displayName: 'Codex' },
  github_copilot: { displayName: 'GitHub Copilot' },
  gemini_cli: { displayName: 'Gemini CLI' },
  mimo_code: { displayName: 'MiMo Code' },
};

export const BUILTIN_HARNESS_DISPLAY_NAMES: Record<BuiltinHarnessKey, string> = {
  opencode: 'OpenCode',
  kimi_code: 'Kimi Code',
  deepseek_harness: 'DeepSeek Harness',
};

export function isReservedAcpHarnessKey(key: string): key is ReservedAcpHarnessKey {
  return (RESERVED_ACP_HARNESS_KEYS as readonly string[]).includes(key);
}

/**
 * Harness 平台配置（集合 `harnessconfigs`）。
 *
 * - **唯一写方 admin-api**（后台「Harness 配置」页）；agent-api 只读镜像（工作流返工/复工
 *   恢复原始会话时解析压缩指令），索引由 admin-api 迁移 `026-cloud-workload-harness-registry` 幂等创建。
 * - 主键口径为 `harnessKey`（小写 slug）；未落库行由 `services/harness-config.ts` 以默认
 *   `/compact` 归一返回。
 * - `harnessType` 为 deprecated 冗余列（仅内置 key 回写），供回滚旧代码读取。
 * - `compactCommand` 以 trim 后 1~64 字符且 `/` 开头为合法（服务层校验，非法抛
 *   `invalid compact command`）。
 */
const harnessConfigSchema = new mongoose.Schema(
  {
    harnessKey: { type: String, required: true, trim: true },
    harnessType: { type: String, default: null },
    compactCommand: { type: String, required: true, trim: true },
    tuiAttachCommand: { type: [String], default: [] },
  },
  { collection: 'harnessconfigs', timestamps: true },
);

// 每个 harnessKey 恰一条（新口径）
harnessConfigSchema.index({ harnessKey: 1 }, { unique: true, name: 'uniq_harness_config_key' });

export const HarnessConfig = mongoose.model('HarnessConfig', harnessConfigSchema);
export type IHarnessConfig = mongoose.InferSchemaType<typeof harnessConfigSchema>;
