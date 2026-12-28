import { describe, it, expect } from 'vitest';
import { validateControlledArgv } from './command-template.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('agent-gear 执行期 argv 复核', () => {
  it('共享 native-tui-protocol fixture 校验向量可读取', () => {
    const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));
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
