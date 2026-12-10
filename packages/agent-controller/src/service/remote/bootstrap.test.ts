import { describe, it, expect } from 'vitest';
import { runSshBootstrap } from './bootstrap.js';
import type { ServiceIO } from '../install.js';
import type { CommandResult, CommandRunner, ProbeResult } from '../types.js';

interface Recorded {
  file: string;
  args: string[];
  input?: string;
}

function memoryIO(): ServiceIO & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, stdout: (m) => out.push(m), stderr: (m) => err.push(m) };
}

const PROBE_POSIX: ProbeResult = {
  os: 'linux',
  shell: 'POSIX',
  nodeVersion: 'v20.11.1',
  nodeMissing: false,
  nodeVersionTooLow: false,
  npmAvailable: true,
};

function scriptedRunner(responses: Array<Partial<CommandResult> | ((call: Recorded) => Partial<CommandResult>)>) {
  const calls: Recorded[] = [];
  let index = 0;
  const runner: CommandRunner = async (file, args, options) => {
    const call: Recorded = { file, args, ...(options?.input !== undefined ? { input: options.input } : {}) };
    calls.push(call);
    const spec = responses[index] ?? responses[responses.length - 1];
    index += 1;
    const partial = typeof spec === 'function' ? spec(call) : spec;
    return { code: partial?.code ?? 0, stdout: partial?.stdout ?? '', stderr: partial?.stderr ?? '' };
  };
  return { runner, calls };
}

const ENTRY_LINE = 'ZAG_ENTRY={"node":"/usr/bin/node","entry":"/g/agent-gear/dist/index.js"}\n';

describe('ssh-bootstrap 三段协议编排（T-SSH5）', () => {
  it('黄金路径：P1/P2a/P2b 三次独立调用；P2a stdin 脚本零 Key；P2b stdin 纯 Key', async () => {
    const { runner, calls } = scriptedRunner([
      { code: 0, stdout: ENTRY_LINE },
      { code: 0, stdout: '' },
    ]);
    const io = memoryIO();
    const code = await runSshBootstrap({
      target: 'user@host',
      server: 'http://localhost:35273',
      key: 'zag_k_1_secret',
      runner,
      io,
      probe: async () => PROBE_POSIX,
    });
    expect(code).toBe(0);
    expect(calls).toHaveLength(2);
    // P2a
    expect(calls[0]?.args).toContain('-T');
    expect(calls[0]?.args).toContain('--');
    expect(calls[0]?.input).toContain('npm i -g agent-gear@latest');
    expect(calls[0]?.input).not.toContain('zag_k_1_secret');
    expect(calls[0]?.args.join(' ')).not.toContain('zag_k_1_secret');
    // P2b
    expect(calls[1]?.input).toBe('zag_k_1_secret\n');
    expect(calls[1]?.args.join(' ')).not.toContain('zag_k_1_secret');
    expect(calls[1]?.args.join(' ')).toContain('service install');
    expect(io.out.join('\n')).toContain('已上线');
  });

  it('非法目标 → 退出 5 且零 ssh 调用', async () => {
    const { runner, calls } = scriptedRunner([{ code: 0 }]);
    const io = memoryIO();
    const code = await runSshBootstrap({
      target: 'user@host;id',
      server: 'http://x',
      key: 'k',
      runner,
      io,
      probe: async () => PROBE_POSIX,
    });
    expect(code).toBe(5);
    expect(calls).toHaveLength(0);
    expect(io.err.join('\n')).toContain('SSH_TARGET_INVALID');
  });

  it('远端缺 Node 且未 --install-node → 2 NODE_MISSING，不进入 P2a', async () => {
    const { runner, calls } = scriptedRunner([{ code: 0 }]);
    const io = memoryIO();
    const code = await runSshBootstrap({
      target: 'user@host',
      server: 'http://x',
      key: 'k',
      runner,
      io,
      probe: async () => ({ ...PROBE_POSIX, nodeMissing: true, nodeVersion: undefined }),
    });
    expect(code).toBe(2);
    expect(calls).toHaveLength(0);
    expect(io.err.join('\n')).toContain('NODE_MISSING');
  });

  it('远端 Node < 20 → 2 NODE_VERSION_TOO_LOW', async () => {
    const { runner } = scriptedRunner([{ code: 0 }]);
    const io = memoryIO();
    const code = await runSshBootstrap({
      target: 'user@host',
      server: 'http://x',
      key: 'k',
      runner,
      io,
      probe: async () => ({ ...PROBE_POSIX, nodeVersion: 'v18.19.0', nodeVersionTooLow: true }),
    });
    expect(code).toBe(2);
    expect(io.err.join('\n')).toContain('NODE_VERSION_TOO_LOW');
  });

  it('远端安装失败 → 5 REMOTE_INSTALL_FAILED，不进入 P2b', async () => {
    const { runner, calls } = scriptedRunner([{ code: 1, stderr: 'npm ERR' }]);
    const io = memoryIO();
    const code = await runSshBootstrap({
      target: 'user@host',
      server: 'http://x',
      key: 'k',
      runner,
      io,
      probe: async () => PROBE_POSIX,
    });
    expect(code).toBe(5);
    expect(calls).toHaveLength(1);
    expect(io.err.join('\n')).toContain('REMOTE_INSTALL_FAILED');
    expect(io.err.join('\n')).not.toContain('zag_k_1');
  });

  it.each([
    [7, 'INVALID_KEY', 7],
    [6, 'HEALTH_CHECK_TIMEOUT', 6],
    [3, 'SERVICE_START_FAILED', 3],
    [3, 'CONFIG_WRITE_FAILED', 3],
  ])('P2b 远端 exit %s (%s) → 父进程 exit %s，不谎报成功', async (remoteCode, marker, expected) => {
    const { runner } = scriptedRunner([
      { code: 0, stdout: ENTRY_LINE },
      { code: remoteCode, stderr: `[${marker}] failed` },
    ]);
    const io = memoryIO();
    const code = await runSshBootstrap({
      target: 'user@host',
      server: 'http://x',
      key: 'k',
      runner,
      io,
      probe: async () => PROBE_POSIX,
    });
    expect(code).toBe(expected);
    expect(io.out.join('\n')).not.toContain('已上线');
  });

  it('--install-node：P2a 后重新探测，仍缺 Node → 2', async () => {
    const { runner } = scriptedRunner([{ code: 0, stdout: ENTRY_LINE }]);
    let probes = 0;
    const io = memoryIO();
    const code = await runSshBootstrap({
      target: 'user@host',
      server: 'http://x',
      key: 'k',
      installNode: true,
      runner,
      io,
      probe: async () => {
        probes += 1;
        return { ...PROBE_POSIX, nodeMissing: true, nodeVersion: undefined };
      },
    });
    expect(probes).toBe(2);
    expect(code).toBe(2);
  });

  it('--port/--identity 直传 ssh；server 含查询串作为单个 argv', async () => {
    const { runner, calls } = scriptedRunner([{ code: 0, stdout: ENTRY_LINE }, { code: 0 }]);
    await runSshBootstrap({
      target: 'user@host',
      port: 2222,
      identity: '/home/u/.ssh/id_test',
      server: 'http://x/?a=1&b=2',
      name: "a'b",
      key: 'k',
      runner,
      io: memoryIO(),
      probe: async () => PROBE_POSIX,
    });
    expect(calls[0]?.args).toContain('-p');
    expect(calls[0]?.args).toContain('2222');
    expect(calls[0]?.args).toContain('-i');
    expect(calls[0]?.args).toContain('/home/u/.ssh/id_test');
    const p2b = calls[1]?.args.join(' ') ?? '';
    expect(p2b).toContain("'/usr/bin/node'");
    expect(p2b).toContain("'http://x/?a=1&b=2'");
  });
});
