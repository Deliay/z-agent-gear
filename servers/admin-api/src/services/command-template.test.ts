import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { validateCommandTemplate, validateHookEnvName } from './command-template.js';

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'),
) as { validation: { tuiAttach: Record<string, string[][]>; ptyCli: Record<string, string[][]> } };

describe('command-template 校验（保存期）', () => {
  it('共享 fixture 的合法向量通过', () => {
    for (const argv of fixture.validation.tuiAttach.valid) {
      expect(validateCommandTemplate(argv, 'tui_attach')).toEqual(argv);
    }
    for (const argv of fixture.validation.ptyCli.valid) {
      expect(validateCommandTemplate(argv, 'pty_cli')).toEqual(argv);
    }
  });

  it('元字符/解释器/非法占位符/空项逐字错误', () => {
    expect(() => validateCommandTemplate(fixture.validation.tuiAttach.metacharacter, 'tui_attach')).toThrow('command contains shell metacharacters');
    expect(() => validateCommandTemplate(fixture.validation.tuiAttach.interpreter, 'tui_attach')).toThrow('shell interpreter invocation is not allowed');
    expect(() => validateCommandTemplate(fixture.validation.tuiAttach.childInterpreter, 'tui_attach')).toThrow('shell interpreter invocation is not allowed');
    expect(() => validateCommandTemplate(fixture.validation.tuiAttach.unknownPlaceholder, 'tui_attach')).toThrow('invalid placeholder in tui attach command');
    expect(() => validateCommandTemplate(fixture.validation.tuiAttach.malformedPlaceholder, 'tui_attach')).toThrow('invalid placeholder in tui attach command');
    expect(() => validateCommandTemplate(fixture.validation.tuiAttach.emptyItem, 'tui_attach')).toThrow('invalid tui attach command');
    expect(() => validateCommandTemplate(fixture.validation.ptyCli.unknownPlaceholder, 'pty_cli')).toThrow('invalid placeholder in pty cli command');
    expect(() => validateCommandTemplate(fixture.validation.ptyCli.metacharacter, 'pty_cli')).toThrow('command contains shell metacharacters');
    for (const key of ['metacharacter','interpreter','childInterpreter','unknownPlaceholder','malformedPlaceholder','emptyItem']) {
      expect(() => validateCommandTemplate(fixture.validation.tuiAttach[key], 'tui_attach')).toThrow();
    }
  });

  it('长度/数量边界与源码级非法值', () => {
    expect(() => validateCommandTemplate([], 'tui_attach')).toThrow('invalid tui attach command');
    expect(() => validateCommandTemplate(Array(21).fill('a'), 'pty_cli')).toThrow('invalid pty cli command');
    expect(() => validateCommandTemplate(['a'.repeat(257)], 'pty_cli')).toThrow('invalid pty cli command');
    expect(() => validateCommandTemplate(['node', 'a'.repeat(129)], 'pty_cli')).toThrow('invalid pty cli command');
    expect(() => validateCommandTemplate(['node', 'a\nb'], 'pty_cli')).toThrow('invalid pty cli command');
    expect(() => validateCommandTemplate(['node', 'a\u0000b'], 'pty_cli')).toThrow('invalid pty cli command');
  });

  it('hookEnvName 正则与保留名', () => {
    expect(validateHookEnvName('MY_CLI_HOOK')).toBe('MY_CLI_HOOK');
    expect(validateHookEnvName(null)).toBeNull();
    for (const bad of ['bad-name', 'ZAG_HOOK_TOKEN', 'ZAG_HOOK_ENDPOINT', '__proto__', 'a', 'A'.repeat(65)]) {
      expect(() => validateHookEnvName(bad)).toThrow('invalid hook env name');
    }
  });
});
