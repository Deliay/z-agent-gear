import { describe, expect, it } from 'vitest'
import {
  COMMAND_SHELL_METACHARACTER_MESSAGE,
  COMMAND_TEMPLATE_ARG_MAX_LENGTH,
  COMMAND_TEMPLATE_FIRST_MAX_LENGTH,
  COMMAND_TEMPLATE_MAX_ITEMS,
  HARNESS_PROTOCOL_MODE_LABELS,
  HOOK_ENV_NAME_INVALID_MESSAGE,
  HOOK_ENV_NAME_RESERVED_MESSAGE,
  PTY_CLI_PLACEHOLDER_MESSAGE,
  SHELL_INTERPRETER_MESSAGE,
  TUI_ATTACH_COMMAND_INVALID_MESSAGE,
  TUI_ATTACH_PLACEHOLDER_MESSAGE,
  mapHarnessConfigError,
  normalizeArgv,
  validateCompactCommand,
  validateHookEnvName,
  validatePtyCliCommand,
  validateTuiAttachCommand,
} from '../harness-config'

describe('harness-config 命令模板与 Hook 环境变量校验', () => {
  it('T-HC-LIB1: TUI 接管命令合法向量与空数组（不支持接管）', () => {
    expect(validateTuiAttachCommand([])).toBeNull()
    expect(
      validateTuiAttachCommand([
        'claude-agent-acp',
        '--resume={{acpSessionId}}',
        '--cwd={{cwd}}',
      ]),
    ).toBeNull()
    expect(validateTuiAttachCommand([' node ', ' --eval ', 'process.exit(0) '])).toBeNull()
    expect(validateTuiAttachCommand(['cmd/bin', '--resume={{acpSessionId}}'])).toBeNull()
  })

  it('T-HC-LIB1: TUI 接管命令项数/长度/空项/换行/NUL 校验', () => {
    expect(validateTuiAttachCommand([''])).toBe(TUI_ATTACH_COMMAND_INVALID_MESSAGE)
    expect(validateTuiAttachCommand(['   '])).toBe(TUI_ATTACH_COMMAND_INVALID_MESSAGE)
    expect(validateTuiAttachCommand(['a', ''])).toBe(TUI_ATTACH_COMMAND_INVALID_MESSAGE)
    expect(
      validateTuiAttachCommand(Array.from({ length: COMMAND_TEMPLATE_MAX_ITEMS + 1 }, () => 'a')),
    ).toBe(TUI_ATTACH_COMMAND_INVALID_MESSAGE)
    expect(validateTuiAttachCommand(['a'.repeat(COMMAND_TEMPLATE_FIRST_MAX_LENGTH + 1)])).toBe(
      TUI_ATTACH_COMMAND_INVALID_MESSAGE,
    )
    expect(validateTuiAttachCommand(['ok', 'a'.repeat(COMMAND_TEMPLATE_ARG_MAX_LENGTH + 1)])).toBe(
      TUI_ATTACH_COMMAND_INVALID_MESSAGE,
    )
    expect(validateTuiAttachCommand(['ok', 'line1\nline2'])).toBe(
      TUI_ATTACH_COMMAND_INVALID_MESSAGE,
    )
    expect(validateTuiAttachCommand(['ok', 'nul\u0000value'])).toBe(
      TUI_ATTACH_COMMAND_INVALID_MESSAGE,
    )
  })

  it('T-HC-LIB1: shell 元字符与解释器调用校验', () => {
    for (const metachar of ['a;b', 'a|b', 'a&b', 'a$b', 'a`b', 'a>b', 'a<b']) {
      expect(validateTuiAttachCommand(['ok', metachar])).toBe(
        COMMAND_SHELL_METACHARACTER_MESSAGE,
      )
      expect(validatePtyCliCommand(['ok', metachar])).toBe(
        COMMAND_SHELL_METACHARACTER_MESSAGE,
      )
    }
    expect(validateTuiAttachCommand(['bash', '-c', 'echo hi'])).toBe(
      SHELL_INTERPRETER_MESSAGE,
    )
    expect(validateTuiAttachCommand(['cmd', '/c', 'echo hi'])).toBe(SHELL_INTERPRETER_MESSAGE)
    expect(validatePtyCliCommand(['sh', '-c', 'echo hi'])).toBe(SHELL_INTERPRETER_MESSAGE)
    expect(validatePtyCliCommand(['powershell', '/C', 'dir'])).toBe(SHELL_INTERPRETER_MESSAGE)
  })

  it('T-HC-LIB1: 占位符白名单/畸形/嵌套/残留校验', () => {
    expect(validateTuiAttachCommand(['node', '{{shell}}'])).toBe(
      TUI_ATTACH_PLACEHOLDER_MESSAGE,
    )
    expect(validateTuiAttachCommand(['node', '{{acpSessionId'])).toBe(
      TUI_ATTACH_PLACEHOLDER_MESSAGE,
    )
    expect(validateTuiAttachCommand(['node', '{{cwd}}', '{{'])).toBe(
      TUI_ATTACH_PLACEHOLDER_MESSAGE,
    )
    expect(validateTuiAttachCommand(['node', '{{{{cwd}}}}'])).toBe(
      TUI_ATTACH_PLACEHOLDER_MESSAGE,
    )
    expect(validateTuiAttachCommand(['node', '{cwd}'])).toBe(TUI_ATTACH_PLACEHOLDER_MESSAGE)
    expect(validateTuiAttachCommand(['node', 'abc}'])).toBe(TUI_ATTACH_PLACEHOLDER_MESSAGE)

    expect(validatePtyCliCommand(['fake-cli', '--cwd={{cwd}}'])).toBeNull()
    expect(validatePtyCliCommand(['fake-cli', '{{acpSessionId}}'])).toBe(
      PTY_CLI_PLACEHOLDER_MESSAGE,
    )
    expect(validatePtyCliCommand(['fake-cli', '{{shell}}'])).toBe(PTY_CLI_PLACEHOLDER_MESSAGE)
  })

  it('T-HC-LIB1: PTY_CLI 命令必填与 normalizeArgv 保留内部空格', () => {
    expect(validatePtyCliCommand([])).toBe('终端 CLI 启动命令必填')
    expect(normalizeArgv(['  fake-cli  ', '  --flag  value  '])).toEqual([
      'fake-cli',
      '--flag  value',
    ])
  })

  it('T-HC-LIB2: Hook 环境变量名正则/保留名/空值', () => {
    expect(validateHookEnvName('')).toBeNull()
    expect(validateHookEnvName('   ')).toBeNull()
    expect(validateHookEnvName(null)).toBeNull()
    expect(validateHookEnvName(undefined)).toBeNull()
    expect(validateHookEnvName('MY_CLI_HOOK')).toBeNull()
    expect(validateHookEnvName('A')).toBeNull()
    expect(validateHookEnvName(' A1_B2 ')).toBeNull()

    expect(validateHookEnvName('my_hook')).toBe(HOOK_ENV_NAME_INVALID_MESSAGE)
    expect(validateHookEnvName('1HOOK')).toBe(HOOK_ENV_NAME_INVALID_MESSAGE)
    expect(validateHookEnvName('HOOK-NAME')).toBe(HOOK_ENV_NAME_INVALID_MESSAGE)
    expect(validateHookEnvName(`A${'B'.repeat(64)}`)).toBe(HOOK_ENV_NAME_INVALID_MESSAGE)

    for (const reserved of [
      'ZAG_HOOK_TOKEN',
      'ZAG_HOOK_ENDPOINT',
      'ZAG_CONTROLLER_KEY',
      'ZAG_MODEL_API_KEY',
      'INTERNAL_API_TOKEN',
    ]) {
      expect(validateHookEnvName(reserved)).toBe(HOOK_ENV_NAME_RESERVED_MESSAGE)
    }
  })

  it('T-HC-LIB3: mapHarnessConfigError 覆盖全部新增服务端错误文案', () => {
    const cases: Array<[string, string]> = [
      ['invalid tui attach command', TUI_ATTACH_COMMAND_INVALID_MESSAGE],
      [
        'invalid pty cli command',
        '终端 CLI 启动命令格式无效：需 1~20 项，第 1 项 1~256 字符，其余项最多 128 字符，且不能为空项或包含换行',
      ],
      ['command contains shell metacharacters', COMMAND_SHELL_METACHARACTER_MESSAGE],
      ['invalid placeholder in tui attach command', TUI_ATTACH_PLACEHOLDER_MESSAGE],
      ['invalid placeholder in pty cli command', PTY_CLI_PLACEHOLDER_MESSAGE],
      ['shell interpreter invocation is not allowed', SHELL_INTERPRETER_MESSAGE],
      ['invalid hook env name', HOOK_ENV_NAME_INVALID_MESSAGE],
      ['pty cli command is required', '终端 CLI 启动命令必填'],
      ['acp command is required', 'ACP 启动命令必填'],
      [
        'pty cli command is not allowed for acp mode',
        '结构化会话（ACP）形态不允许配置终端 CLI 启动命令',
      ],
      [
        'hook env name is only allowed for pty cli mode',
        '仅终端 CLI（PTY_CLI）形态允许配置 Hook 环境变量名',
      ],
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
    ]
    for (const [raw, expected] of cases) {
      const mapped = mapHarnessConfigError(raw)
      expect(mapped).toBe(expected)
      expect(mapped).not.toBe(raw)
    }
    expect(mapHarnessConfigError('invalid compact command')).toBe('指令需以 / 开头且长度 1~64')
    expect(mapHarnessConfigError('invalid harness key')).toBe('Harness 标识无效或不存在')
    expect(mapHarnessConfigError('Not authenticated')).toBe('Not authenticated')
  })

  it('T-HC-LIB4: 协议形态展示文案与压缩指令校验保持既有口径', () => {
    expect(HARNESS_PROTOCOL_MODE_LABELS).toEqual({ ACP: '结构化会话', PTY_CLI: '终端 CLI' })
    expect(validateCompactCommand('/compact')).toBe(true)
    expect(validateCompactCommand('compact')).toBe(false)
  })
})
