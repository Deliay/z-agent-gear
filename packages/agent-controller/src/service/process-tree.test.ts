import { describe, it, expect } from 'vitest';
import { stopProcessTree } from './process-tree.js';

describe('进程树停止（T-SVC8）', () => {
  it('Windows 使用 taskkill /T /F，argv 直传', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    await stopProcessTree(4321, {
      platform: 'win32',
      runner: async (file, args) => {
        calls.push({ file, args });
        return { code: 0, stdout: '', stderr: '' };
      },
    });
    expect(calls).toEqual([{ file: 'taskkill', args: ['/PID', '4321', '/T', '/F'] }]);
  });

  it('POSIX 向进程组发 SIGTERM，超时后 SIGKILL', async () => {
    const signals: Array<{ pid: number; signal: NodeJS.Signals }> = [];
    let clock = 0;
    await stopProcessTree(99, {
      platform: 'linux',
      graceMs: 50,
      getPgid: async () => null,
      getOwnPgid: async () => null,
      kill: (pid, signal) => {
        signals.push({ pid, signal: signal as NodeJS.Signals });
      },
      isAlive: () => true,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    // 无真实 pgid 时只停目标 PID（绝不 -pid 误杀同组调用者）
    expect(signals[0]).toEqual({ pid: 99, signal: 'SIGTERM' });
    expect(signals[signals.length - 1]).toEqual({ pid: 99, signal: 'SIGKILL' });
    expect(clock).toBeGreaterThanOrEqual(50);
  });

  it('解析到真实进程组时向 -pgid 发信号（覆盖 shell 拉起的子进程树）', async () => {
    const signals: Array<{ pid: number; signal: NodeJS.Signals }> = [];
    await stopProcessTree(99, {
      platform: 'linux',
      graceMs: 10,
      getPgid: async () => 42,
      getOwnPgid: async () => 1,
      kill: (pid, signal) => signals.push({ pid, signal: signal as NodeJS.Signals }),
      isAlive: () => false,
    });
    expect(signals[0]).toEqual({ pid: -42, signal: 'SIGTERM' });
  });

  it('进程已退出时不发 SIGKILL', async () => {
    const signals: string[] = [];
    let clock = 0;
    await stopProcessTree(7, {
      platform: 'linux',
      graceMs: 100,
      getPgid: async () => null,
      getOwnPgid: async () => null,
      kill: (_pid, signal) => signals.push(signal as string),
      isAlive: () => false,
      sleep: async (ms) => {
        clock += ms;
      },
    });
    expect(signals).toEqual(['SIGTERM']);
  });
});
