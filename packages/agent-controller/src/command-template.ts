/**
 * 命令模板校验纯函数（保存期唯一规则来源副本；与 agent-api / cloud-controller /
 * agent-controller 同规则、同逐字错误文案，由共享 fixture 交叉守卫）。
 */
export type CommandTemplateKind = 'tui_attach' | 'pty_cli';

export const COMMAND_TEMPLATE_MAX_ITEMS = 20;
export const COMMAND_TEMPLATE_FIRST_MAX_LENGTH = 256;
export const COMMAND_TEMPLATE_ARG_MAX_LENGTH = 128;
export const HOOK_ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
export const RESERVED_HOOK_ENV_NAMES: readonly string[] = [
  'ZAG_HOOK_TOKEN',
  'ZAG_HOOK_ENDPOINT',
  'ZAG_CONTROLLER_KEY',
  'ZAG_MODEL_API_KEY',
  'INTERNAL_API_TOKEN',
];
const SHELL_METACHARACTERS = /[;|&$`><]/;
const PLACEHOLDER_PATTERN = /\{\{([^{}]*)\}\}/g;

function kindLabel(kind: CommandTemplateKind): string {
  return kind === 'tui_attach' ? 'tui attach' : 'pty cli';
}

function invalid(kind: CommandTemplateKind): Error {
  return new Error(`invalid ${kindLabel(kind)} command`);
}

export function allowedPlaceholders(kind: CommandTemplateKind): readonly string[] {
  return kind === 'tui_attach' ? ['acpSessionId', 'cwd'] : ['cwd'];
}

/** 校验保存期命令模板；成功返回 trim 后副本，失败抛契约逐字错误。 */
export function validateCommandTemplate(raw: unknown, kind: CommandTemplateKind): string[] {
  if (!Array.isArray(raw)) throw invalid(kind);
  if (raw.length < 1 || raw.length > COMMAND_TEMPLATE_MAX_ITEMS) throw invalid(kind);

  const allowed = new Set(allowedPlaceholders(kind));
  const result: string[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    if (typeof item !== 'string') throw invalid(kind);
    const trimmed = item.trim();
    if (!trimmed) throw invalid(kind);
    if (trimmed.includes('\u0000') || /[\r\n]/.test(trimmed)) throw invalid(kind);
    const maxLength = index === 0 ? COMMAND_TEMPLATE_FIRST_MAX_LENGTH : COMMAND_TEMPLATE_ARG_MAX_LENGTH;
    if (trimmed.length > maxLength) throw invalid(kind);
    if (SHELL_METACHARACTERS.test(trimmed)) {
      throw new Error('command contains shell metacharacters');
    }
    if (trimmed === '-c' || trimmed.toLowerCase() === '/c') {
      throw new Error('shell interpreter invocation is not allowed');
    }
    result.push(trimmed);
  }

  // 占位符：逐 token 扫描；未知、嵌套、畸形、残留花括号均拒绝。
  for (const item of result) {
    let consumed = '';
    item.replace(PLACEHOLDER_PATTERN, (match, name: string) => {
      consumed += match;
      if (/[{}]/.test(name) || !allowed.has(name)) {
        throw new Error(`invalid placeholder in ${kindLabel(kind)} command`);
      }
      return match;
    });
    const stripped = item.replace(PLACEHOLDER_PATTERN, '');
    if (stripped.includes('{{') || stripped.includes('}}') || /[{}]/.test(stripped)) {
      throw new Error(`invalid placeholder in ${kindLabel(kind)} command`);
    }
    if (consumed.length === 0 && /[{}]/.test(item)) {
      throw new Error(`invalid placeholder in ${kindLabel(kind)} command`);
    }
  }
  return result;
}

export function validateHookEnvName(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw new Error('invalid hook env name');
  const value = raw.trim();
  if (!value) return null;
  if (!HOOK_ENV_NAME_PATTERN.test(value) || RESERVED_HOOK_ENV_NAMES.includes(value)) {
    throw new Error('invalid hook env name');
  }
  return value;
}

/** 校验并替换 tui_attach 占位符（签发期使用；替换后残留再次校验）。 */
export function renderTuiAttachArgv(
  argv: readonly string[],
  vars: { acpSessionId: string; cwd: string },
): string[] {
  const validated = validateCommandTemplate([...argv], 'tui_attach');
  const rendered = validated.map((item) =>
    item
      .replaceAll('{{acpSessionId}}', vars.acpSessionId)
      .replaceAll('{{cwd}}', vars.cwd),
  );
  for (const item of rendered) {
    if (item.includes('{{') || item.includes('}}')) {
      throw new Error('invalid tui attach command');
    }
    if (SHELL_METACHARACTERS.test(item)) {
      throw new Error('command contains shell metacharacters');
    }
  }
  return rendered;
}

/** 校验并替换 pty_cli 占位符（会话创建期使用）。 */
export function renderPtyCliArgv(argv: readonly string[], vars: { cwd: string }): string[] {
  const validated = validateCommandTemplate([...argv], 'pty_cli');
  const rendered = validated.map((item) => item.replaceAll('{{cwd}}', vars.cwd));
  for (const item of rendered) {
    if (item.includes('{{') || item.includes('}}')) {
      throw new Error('invalid pty cli command');
    }
    if (SHELL_METACHARACTERS.test(item)) {
      throw new Error('command contains shell metacharacters');
    }
  }
  return rendered;
}

/** 执行期受控 argv 复核：任何非法/残留占位符统一抛 COMMAND_INVALID。 */
export function validateControlledArgv(raw: unknown, kind: CommandTemplateKind): string[] {
  try {
    const validated = validateCommandTemplate(raw, kind);
    for (const item of validated) {
      if (item.includes('{{') || item.includes('}}')) {
        throw new Error('residual_placeholder');
      }
    }
    return validated;
  } catch {
    throw new Error('COMMAND_INVALID');
  }
}
