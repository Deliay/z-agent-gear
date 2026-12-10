import { describe, it, expect } from 'vitest';
import { buildSshArgs, sshExec } from './transport.js';
import { parseTarget } from './target.js';
import type { CommandRunner } from '../types.js';

describe('SSH 三段传输（T-SSH4 / D5/D6）', () => {
  it('每次调用恒含 -T、目标前 --，port/identity 直传', () => {
    const target = parseTarget('user@host');
    const args = buildSshArgs({
      target,
      port: 2222,
      identity: '/home/u/.ssh/id_test',
      remoteCommand: ['node', '--version'],
    });
    expect(args.slice(0, 6)).toEqual(['-T', '-p', '2222', '-i', '/home/u/.ssh/id_test', '--']);
    expect(args[6]).toBe('user@host');
    expect(args.slice(7)).toEqual(['node', '--version']);
  });

  it('默认端口 22 不追加 -p；无 identity 不追加 -i', () => {
    const args = buildSshArgs({ target: parseTarget('alias'), remoteCommand: ['uname'] });
    expect(args).toEqual(['-T', '--', 'alias', 'uname']);
  });

  it('P2b stdin 恰为纯 Key（允许末尾换行），argv 零 Key', async () => {
    const calls: Array<{ file: string; args: string[]; input?: string }> = [];
    const runner: CommandRunner = async (file, args, options) => {
      calls.push({ file, args, ...(options?.input !== undefined ? { input: options.input } : {}) });
      return { code: 0, stdout: '', stderr: '' };
    };
    await sshExec({
      target: parseTarget('user@host'),
      remoteCommand: ['/usr/bin/node', '/g/index.js', 'service', 'install', '--server', 'http://x', '--key-stdin'],
      input: 'zag_k_1_secret\n',
      runner,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.input).toBe('zag_k_1_secret\n');
    expect(calls[0]?.args.join(' ')).not.toContain('zag_k_1_secret');
    expect(calls[0]?.args).toContain('-T');
    expect(calls[0]?.args).toContain('--');
  });
});
