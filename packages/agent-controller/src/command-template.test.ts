import { describe, it, expect } from 'vitest';
import { validateControlledArgv } from './command-template.js';

describe('agent-gear 执行期 argv 复核', () => {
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
