import type { CommandRunner } from './types.js';

export interface StopProcessTreeOptions {
  platform?: NodeJS.Platform;
  runner?: CommandRunner;
  /** 可注入信号（测试） */
  kill?: (pid: number, signal: NodeJS.Signals | 0) => void;
  /** 可注入判活（测试） */
  isAlive?: (pid: number) => boolean;
  /** TERM → KILL 等待窗口 */
  graceMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultKill = (pid: number, signal: NodeJS.Signals | 0): void => {
  process.kill(pid, signal);
};

function defaultIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * 停止进程树（契约 §2.2）：
 * - Windows：`taskkill /PID <pid> /T /F`；
 * - POSIX：向**进程组**发 `SIGTERM` → 等待 → `SIGKILL`（含 ACP 子进程）。
 */
export async function stopProcessTree(
  pid: number,
  options: StopProcessTreeOptions = {},
): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0) return;
  const platform = options.platform ?? process.platform;

  if (platform === 'win32') {
    if (options.runner) {
      await options.runner('taskkill', ['/PID', String(pid), '/T', '/F']);
      return;
    }
    const { execFile } = await import('node:child_process');
    await new Promise<void>((resolve) => {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 10_000 }, () => resolve());
    });
    return;
  }

  const kill = options.kill ?? defaultKill;
  const isAlive = options.isAlive ?? defaultIsAlive;
  const graceMs = options.graceMs ?? 3_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  // 优先进程组（守护进程自身为组长）；不是组长时回落单进程。
  const signalGroup = (signal: NodeJS.Signals): void => {
    try {
      kill(-pid, signal);
    } catch {
      try {
        kill(pid, signal);
      } catch {
        // 已退出
      }
    }
  };

  signalGroup('SIGTERM');
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return;
    await sleep(100);
  }
  signalGroup('SIGKILL');
}
