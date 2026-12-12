/**
 * Harness（ACP Server）类型 → 展示名映射。
 * 自 `SessionHeader.acpServerTypeLabels` 逐字迁移，供会话头、工作流节点卡片等共用；
 * 未识别的类型回退原值（不隐藏）。
 */
export const HARNESS_LABELS: Record<string, string> = {
  opencode: 'OpenCode',
  github_copilot: 'GitHub Copilot',
  claude_code: 'Claude Code',
  gemini_cli: 'Gemini CLI',
  codex: 'Codex',
  mimo_code: 'MiMo Code',
  kimi_code: 'Kimi Code',
  deepseek_harness: 'DeepSeek Harness',
}

export function harnessLabel(type?: string | null): string {
  if (!type) return ''
  return HARNESS_LABELS[type] ?? type
}

/** `harnessOptions` 的最小展示字段（避免 lib 依赖 GraphQL 类型）。 */
export interface HarnessLabelOption {
  harnessKey: string
  displayName?: string | null
}

/**
 * 优先使用 Harness 定义里的显示名称；缺失/空白时回退静态映射（再回退 key）。
 * 自定义 Harness 的显示名由后台配置，静态表只服务内置 key 与历史数据。
 */
export function harnessLabelFromOption(
  key: string | null | undefined,
  options: HarnessLabelOption[] = [],
): string {
  if (!key) return ''
  const displayName = options.find((option) => option.harnessKey === key)?.displayName?.trim()
  if (displayName) return displayName
  return harnessLabel(key)
}
