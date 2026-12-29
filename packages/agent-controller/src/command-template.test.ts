import { describe, it, expect } from 'vitest';
import { validateControlledArgv } from './command-template.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('agent-gear 执行期 argv 复核', () => {
  it('共享 native-tui-protocol fixture 校验向量实际通过/拒绝', () => {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));
    for (const argv of fixture.validation.tuiAttach.valid) {
      const rendered = argv.map((item: string) =>
        item.replaceAll('{{acpSessionId}}', 'ext-1').replaceAll('{{cwd}}', '/repo'),
      );
      expect(validateControlledArgv(rendered, 'tui_attach')).toEqual(rendered);
    }
    for (const argv of fixture.validation.ptyCli.valid) {
      const rendered = argv.map((item: string) => item.replaceAll('{{cwd}}', '/repo'));
      expect(validateControlledArgv(rendered, 'pty_cli')).toEqual(rendered);
    }
    for (const key of ['metacharacter', 'interpreter', 'childInterpreter', 'unknownPlaceholder', 'malformedPlaceholder', 'emptyItem']) {
      expect(() => validateControlledArgv(fixture.validation.tuiAttach[key], 'tui_attach')).toThrow('COMMAND_INVALID');
    }
    expect(() => validateControlledArgv(fixture.validation.ptyCli.unknownPlaceholder, 'pty_cli')).toThrow('COMMAND_INVALID');
    expect(() => validateControlledArgv(fixture.validation.ptyCli.metacharacter, 'pty_cli')).toThrow('COMMAND_INVALID');
    expect(fixture.ptyClose.serverCloseCommand.ackIfMissing).toBe(true);
    expect(fixture.harnessSpecs.result.applied).toBe(true);
  });

  it('合法 argv 通过；残留占位符/元字符/解释器统一 COMMAND_INVALID', () => {
    expect(validateControlledArgv(['fake-cli', '--cwd=/repo'], 'pty_cli')).toEqual(['fake-cli', '--cwd=/repo']);
    for (const [argv, kind] of [
      [['cli', '{{cwd}}'], 'pty_cli'],
      [['bash', '-c', 'echo hi'], 'tui_attach'],
      [['cli', 'a;b'], 'pty_cli'],
      [[], 'tui_attach'],
    ] as const) {
      expect(() => validateControlledArgv(argv, kind)).toThrow('COMMAND_INVALID');
    }
  });
});
