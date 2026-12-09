import type { CommandRunner } from './types.js';

export interface StopProcessTreeOptions {
  platform?: NodeJS.Platform;
  runner?: CommandRunner;
  /** 可注入信号（测试） */
  kill?: (pid: number, signal: NodeJS.Signals | 0) => void;
  /** 可注入判活（测试） */
  isAlive?: (pid: number) => boolean;
  /** 解析进程组（守护可能不是组长；缺省用 `ps -o pgid`） */
  getPgid?: (pid: number) => Promise<number | null>;
  /** 解析调用者自身进程组（安全护栏；缺省 `ps -o pgid -p process.pid`） */
  getOwnPgid?: () => Promise<number | null>;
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

async function defaultGetPgid(pid: number): Promise<number | null> {
  const { execFile } = await import('node:child_process');
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'pgid=', '-p', String(pid)], { timeout: 2_000 }, (error, stdout) => {
      if (error) return resolve(null);
      const parsed = Number.parseInt(stdout.trim(), 10);
      resolve(Number.isFinite(parsed) ? parsed : null);
    });
  });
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
  const getPgid = options.getPgid ?? defaultGetPgid;
  const graceMs = options.graceMs ?? 3_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  // 解析真实进程组（守护可能由 shell/服务管理器拉起而非组长）：kill(-pgid) 才能覆盖子进程树。
  const pgid = await getPgid(pid).catch(() => null);
  // 安全护栏：目标进程组若与调用者自身进程组相同（如前台/测试共享 shell），
  // 绝不 kill(-pgid)，否则会误杀调用者；此时只停目标 PID。
  const ownPgid = await (options.getOwnPgid ?? (() => defaultGetPgid(process.pid)))().catch(() => null);
  const canUseGroup = pgid !== null && pgid > 0 && pgid !== ownPgid;
  const signalTarget = canUseGroup ? -(pgid as number) : pid;
  const signalGroup = (signal: NodeJS.Signals): void => {
    try {
      kill(signalTarget, signal);
    } catch {
      if (signalTarget !== pid) {
        try {
          kill(pid, signal);
        } catch {
          // 已退出
        }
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
