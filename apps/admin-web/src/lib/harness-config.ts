/** Harness 运行配置校验与服务端错误映射（与服务端同口径，服务端仍是唯一事实源）。 */

export const COMPACT_COMMAND_MAX_LENGTH = 64

export const COMPACT_COMMAND_RULE_MESSAGE = '指令需以 / 开头且长度 1~64'

export const INVALID_HARNESS_KEY_MESSAGE = 'Harness 标识无效或不存在'

// ---------- 命令模板（argv）校验 ----------

export type CommandTemplateKind = 'tui_attach' | 'pty_cli'

export type HarnessProtocolModeLabelKey = 'ACP' | 'PTY_CLI'

export const HARNESS_PROTOCOL_MODE_LABELS: Record<HarnessProtocolModeLabelKey, string> = {
  ACP: '结构化会话',
  PTY_CLI: '终端 CLI',
}

export const COMMAND_TEMPLATE_MAX_ITEMS = 20
export const COMMAND_TEMPLATE_FIRST_MAX_LENGTH = 256
export const COMMAND_TEMPLATE_ARG_MAX_LENGTH = 128

export const TUI_ATTACH_ALLOWED_PLACEHOLDERS = ['acpSessionId', 'cwd'] as const
export const PTY_CLI_ALLOWED_PLACEHOLDERS = ['cwd'] as const

export const TUI_ATTACH_COMMAND_INVALID_MESSAGE =
  '原生终端接管命令格式无效：需 1~20 项，第 1 项 1~256 字符，其余项最多 128 字符，且不能为空项或包含换行'
export const PTY_CLI_COMMAND_INVALID_MESSAGE =
  '终端 CLI 启动命令格式无效：需 1~20 项，第 1 项 1~256 字符，其余项最多 128 字符，且不能为空项或包含换行'
export const COMMAND_SHELL_METACHARACTER_MESSAGE =
  '命令不能包含 shell 元字符（; | & $ ` > <）'
export const TUI_ATTACH_PLACEHOLDER_MESSAGE =
  '原生终端接管命令占位符仅支持 {{acpSessionId}} 与 {{cwd}}，且不能畸形或嵌套'
export const PTY_CLI_PLACEHOLDER_MESSAGE =
  '终端 CLI 启动命令占位符仅支持 {{cwd}}，且不能畸形或嵌套'
export const SHELL_INTERPRETER_MESSAGE =
  '不允许通过 shell 解释器（如 bash -c / cmd /c）间接执行命令'
export const PTY_CLI_COMMAND_REQUIRED_MESSAGE = '终端 CLI 启动命令必填'

// ---------- Hook 环境变量名校验 ----------

export const HOOK_ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/

/** 保留环境变量名（契约保留项 + SECRET_ENV_KEYS，与服务端同源）。 */
export const RESERVED_HOOK_ENV_NAMES: readonly string[] = [
  'ZAG_HOOK_TOKEN',
  'ZAG_HOOK_ENDPOINT',
  'ZAG_CONTROLLER_KEY',
  'ZAG_MODEL_API_KEY',
  'ZAG_HOST_KEY',
  'INTERNAL_API_TOKEN',
]

export const HOOK_ENV_NAME_INVALID_MESSAGE =
  'Hook 环境变量名需以大写字母开头，仅含大写字母/数字/下划线，长度 1~64'
export const HOOK_ENV_NAME_RESERVED_MESSAGE =
  'Hook 环境变量名不能使用保留变量名（如 ZAG_HOOK_TOKEN、ZAG_HOOK_ENDPOINT）'

const SHELL_METACHARACTERS = /[;|&$`><]/
const PLACEHOLDER_PATTERN = /\{\{([^{}]*)\}\}/g

function invalidMessage(kind: CommandTemplateKind): string {
  return kind === 'tui_attach'
    ? TUI_ATTACH_COMMAND_INVALID_MESSAGE
    : PTY_CLI_COMMAND_INVALID_MESSAGE
}

function placeholderMessage(kind: CommandTemplateKind): string {
  return kind === 'tui_attach' ? TUI_ATTACH_PLACEHOLDER_MESSAGE : PTY_CLI_PLACEHOLDER_MESSAGE
}

function hasInvalidPlaceholder(item: string, allowed: ReadonlySet<string>): boolean {
  let matched = false
  let invalid = false
  const stripped = item.replace(PLACEHOLDER_PATTERN, (_match, name: string) => {
    matched = true
    if (/[{}]/.test(name) || !allowed.has(name)) invalid = true
    return ''
  })
  if (invalid) return true
  if (stripped.includes('{{') || stripped.includes('}}') || /[{}]/.test(stripped)) return true
  if (!matched && /[{}]/.test(item)) return true
  return false
}

function validateArgvTemplate(
  argv: string[],
  kind: CommandTemplateKind,
  allowEmpty: boolean,
): string | null {
  if (!Array.isArray(argv)) return invalidMessage(kind)
  if (argv.length === 0) {
    return allowEmpty ? null : PTY_CLI_COMMAND_REQUIRED_MESSAGE
  }
  if (argv.length > COMMAND_TEMPLATE_MAX_ITEMS) return invalidMessage(kind)

  const trimmedItems: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]
    if (typeof item !== 'string') return invalidMessage(kind)
    const trimmed = item.trim()
    if (!trimmed) return invalidMessage(kind)
    if (trimmed.includes('\u0000') || /[\r\n]/.test(trimmed)) return invalidMessage(kind)
    const maxLength =
      index === 0 ? COMMAND_TEMPLATE_FIRST_MAX_LENGTH : COMMAND_TEMPLATE_ARG_MAX_LENGTH
    if (trimmed.length > maxLength) return invalidMessage(kind)
    if (SHELL_METACHARACTERS.test(trimmed)) return COMMAND_SHELL_METACHARACTER_MESSAGE
    if (trimmed === '-c' || trimmed.toLowerCase() === '/c') return SHELL_INTERPRETER_MESSAGE
    trimmedItems.push(trimmed)
  }

  const allowed = new Set<string>(
    kind === 'tui_attach' ? TUI_ATTACH_ALLOWED_PLACEHOLDERS : PTY_CLI_ALLOWED_PLACEHOLDERS,
  )
  for (const item of trimmedItems) {
    if (hasInvalidPlaceholder(item, allowed)) return placeholderMessage(kind)
  }
  return null
}

/**
 * 校验原生 TUI 接管命令模板；合法返回 null，非法返回中文提示。
 * 空数组表示「不支持终端接管」，视为合法。
 */
export function validateTuiAttachCommand(argv: string[]): string | null {
  return validateArgvTemplate(argv, 'tui_attach', true)
}

/**
 * 校验 PTY CLI 启动命令模板；合法返回 null，非法返回中文提示。
 * 空数组按必填错误处理。
 */
export function validatePtyCliCommand(argv: string[]): string | null {
  return validateArgvTemplate(argv, 'pty_cli', false)
}

/** 校验 Hook 环境变量名；空/空白表示未配置（合法）。返回中文提示或 null。 */
export function validateHookEnvName(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string') return HOOK_ENV_NAME_INVALID_MESSAGE
  const value = raw.trim()
  if (!value) return null
  if (!HOOK_ENV_NAME_PATTERN.test(value)) return HOOK_ENV_NAME_INVALID_MESSAGE
  if (RESERVED_HOOK_ENV_NAMES.includes(value)) return HOOK_ENV_NAME_RESERVED_MESSAGE
  return null
}

/** 将 argv 每项 trim（不改变项内部空格），用于提交与校验前的归一化。 */
export function normalizeArgv(argv: string[]): string[] {
  return argv.map((item) => item.trim())
}

/** trim 后 1~64 字符且以 `/` 开头。 */
export function validateCompactCommand(raw: string): boolean {
  const value = raw.trim()
  return value.length > 0 && value.length <= COMPACT_COMMAND_MAX_LENGTH && value.startsWith('/')
}

const ERROR_MESSAGE_MAP: Array<[string, string]> = [
  ['invalid compact command', COMPACT_COMMAND_RULE_MESSAGE],
  ['invalid harness key', INVALID_HARNESS_KEY_MESSAGE],
  ['invalid tui attach command', TUI_ATTACH_COMMAND_INVALID_MESSAGE],
  ['invalid pty cli command', PTY_CLI_COMMAND_INVALID_MESSAGE],
  ['command contains shell metacharacters', COMMAND_SHELL_METACHARACTER_MESSAGE],
  ['invalid placeholder in tui attach command', TUI_ATTACH_PLACEHOLDER_MESSAGE],
  ['invalid placeholder in pty cli command', PTY_CLI_PLACEHOLDER_MESSAGE],
  ['shell interpreter invocation is not allowed', SHELL_INTERPRETER_MESSAGE],
  ['invalid hook env name', HOOK_ENV_NAME_INVALID_MESSAGE],
  ['pty cli command is required', PTY_CLI_COMMAND_REQUIRED_MESSAGE],
  ['acp command is required', 'ACP 启动命令必填'],
  [
    'pty cli command is not allowed for acp mode',
    '结构化会话（ACP）形态不允许配置终端 CLI 启动命令',
  ],
  ['hook env name is only allowed for pty cli mode', '仅终端 CLI（PTY_CLI）形态允许配置 Hook 环境变量名'],
  [
    'tui attach command is not allowed for pty cli mode',
    '终端 CLI（PTY_CLI）形态不支持配置原生终端接管命令',
  ],
  [
    'preset harness protocol mode is immutable',
    '内置 Harness 的运行形态固定为结构化会话（ACP），不可修改',
  ],
  [
    'harness protocol config is only allowed for harness workload',
    '仅 Harness 类型工作负载允许配置运行形态相关字段',
  ],
  ['harness key is immutable', 'Harness 标识创建后不可修改'],
  ['invalid harness protocol mode', '运行形态无效'],
  ['invalid acp command', 'ACP 启动命令格式无效'],
  ['invalid acp args', 'ACP 参数格式无效：最多 20 项，单项最多 128 字符'],
  ['invalid probe command', '探测命令格式无效或超过长度上限'],
  ['harness key is reserved', '该 Harness 标识为保留标识，不可使用'],
  ['harness key already exists', 'Harness 标识已存在'],
]

/** 服务端错误映射为中文提示，其余错误原样透出。 */
export function mapHarnessConfigError(message: string): string {
  for (const [token, translated] of ERROR_MESSAGE_MAP) {
    if (message.includes(token)) return translated
  }
  return message
}
