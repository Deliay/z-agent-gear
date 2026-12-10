import { describe, it, expect } from 'vitest';
import { probeRemote, parseNodeInfo, parsePosixProbe, classifyProbeFailure } from './probe.js';
import { parseTarget } from './target.js';
import type { CommandResult, CommandRunner } from '../types.js';

function seqRunner(results: CommandResult[]): { runner: CommandRunner; calls: string[][] } {
  const calls: string[][] = [];
  let index = 0;
  const runner: CommandRunner = async (_file, args) => {
    calls.push(args);
    const result = results[index] ?? results[results.length - 1] ?? { code: 1, stdout: '', stderr: '' };
    index += 1;
    return result;
  };
  return { runner, calls };
}

describe('P1 多形态探针（T-SSH2 / D7）', () => {
  it('POSIX：uname -s + node/npm 单次探针成功', async () => {
    const { runner, calls } = seqRunner([{ code: 0, stdout: 'Linux\nv20.11.1\n10.2.4\n', stderr: '' }]);
    const result = await probeRemote({ target: parseTarget('user@host'), runner });
    expect(result).toMatchObject({ os: 'linux', shell: 'POSIX', nodeVersion: 'v20.11.1', nodeMissing: false, npmAvailable: true });
    expect(calls).toHaveLength(1);
  });

  it('macOS 判别为 macos', async () => {
    const { runner } = seqRunner([{ code: 0, stdout: 'Darwin\nv22.1.0\n10.0.0\n', stderr: '' }]);
    const result = await probeRemote({ target: parseTarget('mac'), runner });
    expect(result.os).toBe('macos');
  });

  it('POSIX 已识别但缺 node（退出码 127）→ NODE_MISSING，不误判 OS 不支持', async () => {
    const { runner, calls } = seqRunner([
      { code: 127, stdout: 'Linux\nnode: command not found\nnpm: command not found\n', stderr: '' },
    ]);
    const result = await probeRemote({ target: parseTarget('user@host'), runner });
    expect(result).toMatchObject({ os: 'linux', shell: 'POSIX', nodeMissing: true });
    expect(calls).toHaveLength(1);
  });

  it('CMD 已识别但缺 node（退出码非 0）→ shell=CMD, nodeMissing=true', async () => {
    const { runner } = seqRunner([
      { code: 255, stdout: '', stderr: 'posix fail' },
      { code: 1, stdout: 'Microsoft Windows [Version 10.0.19045.3803]\r\n\'node\' is not recognized\r\n', stderr: '' },
    ]);
    const result = await probeRemote({ target: parseTarget('win'), runner });
    expect(result).toMatchObject({ os: 'windows', shell: 'CMD', nodeMissing: true });
  });

  it('POSIX 失败 → CMD 判别', async () => {
    const { runner, calls } = seqRunner([
      { code: 255, stdout: '', stderr: 'posix fail' },
      { code: 0, stdout: 'Microsoft Windows [Version 10.0.19045.3693]\nv20.10.0\n10.2.0\n', stderr: '' },
    ]);
    const result = await probeRemote({ target: parseTarget('win'), runner });
    expect(result).toMatchObject({ os: 'windows', shell: 'CMD', nodeVersion: 'v20.10.0' });
    expect(calls).toHaveLength(2);
  });

  it('POSIX/CMD 失败 → PowerShell 判别', async () => {
    const { runner, calls } = seqRunner([
      { code: 255, stdout: '', stderr: '' },
      { code: 1, stdout: '', stderr: '' },
      { code: 0, stdout: 'v20.9.0\n10.1.0\nZAG_PS_OK\n', stderr: '' },
    ]);
    const result = await probeRemote({ target: parseTarget('win'), runner });
    expect(result).toMatchObject({ os: 'windows', shell: 'PowerShell', nodeVersion: 'v20.9.0' });
    expect(calls).toHaveLength(3);
  });

  it('三种形态均失败（非连接错误）→ REMOTE_OS_UNSUPPORTED', async () => {
    const { runner } = seqRunner([
      { code: 1, stdout: 'unknown shell', stderr: 'sh: 1: uname: not found' },
      { code: 1, stdout: 'not windows', stderr: 'cmd not found' },
      { code: 1, stdout: 'nope', stderr: 'powershell not found' },
    ]);
    await expect(probeRemote({ target: parseTarget('x'), runner })).rejects.toMatchObject({
      code: 'REMOTE_OS_UNSUPPORTED',
      exitCode: 5,
    });
  });

  it('SSH 连接/认证失败 → SSH_CONNECT_FAILED（不误报远端不支持）', async () => {
    const { runner } = seqRunner([
      { code: 255, stdout: '', stderr: 'Permission denied (publickey).' },
      { code: 255, stdout: '', stderr: 'Permission denied (publickey).' },
      { code: 255, stdout: '', stderr: 'Permission denied (publickey).' },
    ]);
    await expect(probeRemote({ target: parseTarget('x'), runner })).rejects.toMatchObject({
      code: 'SSH_CONNECT_FAILED',
      exitCode: 5,
    });
  });

  it('Node 缺失/过低解析', () => {
    expect(parseNodeInfo('Linux\nnode: command not found\n').nodeMissing).toBe(true);
    const low = parseNodeInfo('Linux\nv18.19.0\n10.2.0\n');
    expect(low.nodeVersionTooLow).toBe(true);
    expect(parsePosixProbe('FreeBSD\nv20.0.0\n')).toBeNull();
  });

  it('失败分类：连接特征优先于 OS 不支持', () => {
    expect(
      classifyProbeFailure([
        { code: 255, stdout: '', stderr: 'ssh: connect to host x port 22: Connection refused' },
        { code: 255, stdout: '', stderr: '' },
        { code: 255, stdout: '', stderr: '' },
      ]).code,
    ).toBe('SSH_CONNECT_FAILED');
    expect(
      classifyProbeFailure([
        { code: 1, stdout: '', stderr: 'unknown' },
        { code: 1, stdout: '', stderr: 'unknown' },
        { code: 1, stdout: '', stderr: 'unknown' },
      ]).code,
    ).toBe('REMOTE_OS_UNSUPPORTED');
  });
});
