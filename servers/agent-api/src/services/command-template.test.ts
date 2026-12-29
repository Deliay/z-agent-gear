import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderPtyCliArgv, renderTuiAttachArgv, validateCommandTemplate } from './command-template.js';

const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'),
) as { validation: { tuiAttach: Record<string, string[][]>; ptyCli: Record<string, string[][]> } };

describe('agent-api command-template', () => {
  it('tui_attach 占位符替换与残留复核', () => {
    expect(renderTuiAttachArgv(['cli', '--resume={{acpSessionId}}', '--cwd={{cwd}}'], { acpSessionId: 'ext-1', cwd: '/repo' }))
      .toEqual(['cli', '--resume=ext-1', '--cwd=/repo']);
    expect(() => renderTuiAttachArgv(['cli', '{{bad}}'], { acpSessionId: 'x', cwd: '/r' }))
      .toThrow('invalid placeholder in tui attach command');
  });

  it('pty_cli 替换与共享 fixture 错误矩阵一致', () => {
    expect(renderPtyCliArgv(['fake-cli', '--cwd={{cwd}}'], { cwd: '/repo' }))
      .toEqual(['fake-cli', '--cwd=/repo']);
    expect(() => validateCommandTemplate(fixture.validation.ptyCli.unknownPlaceholder, 'pty_cli'))
      .toThrow('invalid placeholder in pty cli command');
    expect(() => validateCommandTemplate(fixture.validation.tuiAttach.interpreter, 'tui_attach'))
      .toThrow('shell interpreter invocation is not allowed');
    for (const key of ['metacharacter','childInterpreter','unknownPlaceholder','malformedPlaceholder','emptyItem']) {
      expect(() => validateCommandTemplate(fixture.validation.tuiAttach[key], 'tui_attach')).toThrow();
    }
    expect(() => validateCommandTemplate(fixture.validation.ptyCli.metacharacter, 'pty_cli')).toThrow('command contains shell metacharacters');
    for (const argv of fixture.validation.ptyCli.valid) {
      expect(renderPtyCliArgv(argv, { cwd: '/repo' })).toEqual(argv.map((i) => i.replaceAll('{{cwd}}', '/repo')));
    }
    for (const argv of fixture.validation.tuiAttach.valid) {
      expect(renderTuiAttachArgv(argv, { acpSessionId: 'ext-1', cwd: '/repo' }))
        .toEqual(argv.map((i) => i.replaceAll('{{acpSessionId}}', 'ext-1').replaceAll('{{cwd}}', '/repo')));
    }
  });
});
