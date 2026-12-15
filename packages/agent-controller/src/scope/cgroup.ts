import { promises as nodeFsPromises, constants as nodeFsConstants } from 'node:fs';
import { join, sep } from 'node:path';
import { assertScopeId } from './metadata.js';
import { ScopeError } from './errors.js';

/** cgroup v2 子树名称（仅由 ObjectId hex scopeId 派生）。 */
export function scopeCgroupName(scopeId: string): string {
  assertScopeId(scopeId);
  return `zag-scope-${scopeId}`;
}

/** cgroup 操作所需的 fs 最小面（测试可注入 fake，绝不触碰真实 cgroup）。 */
export interface CgroupFs {
  readFile(path: string, encoding: BufferEncoding): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  rmdir(path: string): Promise<void>;
  access(path: string, mode?: number): Promise<void>;
}

const DEFAULT_CGROUP_FS: CgroupFs = {
  async readFile(path, encoding) {
    return nodeFsPromises.readFile(path, encoding);
  },
  async writeFile(path, data) {
    await nodeFsPromises.writeFile(path, data);
  },
  async mkdir(path) {
    await nodeFsPromises.mkdir(path);
  },
  async rmdir(path) {
    await nodeFsPromises.rmdir(path);
  },
  async access(path, mode) {
    await nodeFsPromises.access(path, mode ?? nodeFsConstants.F_OK);
  },
};

export interface CgroupV2Options {
  /** cgroup v2 挂载根（缺省 `/sys/fs/cgroup`）。 */
  root?: string;
  platform?: NodeJS.Platform;
  fs?: Partial<CgroupFs>;
  kill?: (pid: number, signal: NodeJS.Signals | 0) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  killTimeoutMs?: number;
  pollIntervalMs?: number;
}

function errnoCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' ? code : undefined;
}

function isMissing(error: unknown): boolean {
  const code = errnoCode(error);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function isKillUnsupported(error: unknown): boolean {
  const code = errnoCode(error);
  return (
    isMissing(error) ||
    code === 'EOPNOTSUPP' ||
    code === 'ENOTSUP' ||
    code === 'EINVAL' ||
    code === 'EACCES' ||
    code === 'EBUSY'
  );
}

/**
 * Linux cgroup v2 抽象（提案 §5.4）：
 * - 所有路径仅由校验后的 scopeId 派生，拒绝路径注入；
 * - 支持 probe/create/attachPid/kill/remove；
 * - kill 优先写 `cgroup.kill=1` 并轮询 `cgroup.procs` 归零，不支持时回退逐 PID SIGKILL；
 * - 不可用统一抛 `CGROUP_UNAVAILABLE`。
 */
export class CgroupV2 {
  private readonly root: string;
  private readonly platform: NodeJS.Platform;
  private readonly fs: CgroupFs;
  private readonly killFn: (pid: number, signal: NodeJS.Signals | 0) => void;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly killTimeoutMs: number;
  private readonly pollIntervalMs: number;

  constructor(options: CgroupV2Options = {}) {
    this.root = options.root ?? '/sys/fs/cgroup';
    this.platform = options.platform ?? process.platform;
    this.fs = { ...DEFAULT_CGROUP_FS, ...(options.fs ?? {}) };
    this.killFn =
      options.kill ?? ((pid, signal) => process.kill(pid, signal));
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.killTimeoutMs = options.killTimeoutMs ?? 5000;
    this.pollIntervalMs = options.pollIntervalMs ?? 50;
  }

  getCgroupPath(scopeId: string): string {
    const name = scopeCgroupName(scopeId);
    const path = join(this.root, name);
    const normalizedRoot = this.root.endsWith(sep) ? this.root : `${this.root}${sep}`;
    if (!path.startsWith(normalizedRoot) || path.includes('..')) {
      throw new ScopeError('INVALID_PAYLOAD', 'invalid cgroup path');
    }
    return path;
  }

  /** 检测 Linux cgroup v2 挂载且根目录可写（能力上报与 init 前置）。 */
  async probe(): Promise<boolean> {
    if (this.platform !== 'linux') return false;
    try {
      const controllers = await this.fs.readFile(join(this.root, 'cgroup.controllers'), 'utf8');
      if (!controllers) return false;
      await this.fs.access(this.root, nodeFsConstants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  async exists(scopeId: string): Promise<boolean> {
    if (this.platform !== 'linux') return false;
    try {
      await this.fs.access(this.getCgroupPath(scopeId));
      return true;
    } catch {
      return false;
    }
  }

  async create(scopeId: string): Promise<string> {
    const path = this.getCgroupPath(scopeId);
    if (this.platform !== 'linux') {
      throw new ScopeError('CGROUP_UNAVAILABLE', 'cgroup v2 requires linux');
    }
    const available = await this.probe();
    if (!available) {
      throw new ScopeError('CGROUP_UNAVAILABLE', 'cgroup v2 is not available or not writable');
    }
    // 按需启用 subtree_control（父 cgroup 支持的 controllers 尚未启用的补写 +controller）。
    try {
      const controllers = (
        await this.fs.readFile(join(this.root, 'cgroup.controllers'), 'utf8')
      )
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      let subtree = '';
      try {
        subtree = await this.fs.readFile(join(this.root, 'cgroup.subtree_control'), 'utf8');
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      const enabled = new Set(
        subtree
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((entry) => entry.replace(/^\+/, '')),
      );
      for (const controller of controllers) {
        if (enabled.has(controller)) continue;
        try {
          await this.fs.writeFile(join(this.root, 'cgroup.subtree_control'), `+${controller}`);
        } catch (error) {
          // 单个控制器不可启用不阻断（Sysbox 委托环境可能仅开放部分控制器）。
          const code = errnoCode(error);
          if (!code || (code !== 'ENOENT' && code !== 'EBUSY' && code !== 'EACCES')) {
            throw error;
          }
        }
      }
    } catch (error) {
      throw new ScopeError('CGROUP_UNAVAILABLE', 'failed to enable cgroup subtree_control', {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      await this.fs.mkdir(path);
    } catch (error) {
      if (errnoCode(error) !== 'EEXIST') {
        throw new ScopeError('CGROUP_UNAVAILABLE', 'failed to create cgroup subtree', {
          cause: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return path;
  }

  async attachPid(scopeId: string, pid: number): Promise<void> {
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new ScopeError('INVALID_PAYLOAD', 'invalid pid');
    }
    const path = join(this.getCgroupPath(scopeId), 'cgroup.procs');
    try {
      await this.fs.writeFile(path, `${pid}\n`);
    } catch (error) {
      throw new ScopeError('CGROUP_UNAVAILABLE', 'failed to attach pid to cgroup', {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async listProcesses(scopeId: string): Promise<number[]> {
    let raw: string;
    try {
      raw = await this.fs.readFile(join(this.getCgroupPath(scopeId), 'cgroup.procs'), 'utf8');
    } catch (error) {
      if (isMissing(error)) return [];
      throw new ScopeError('CGROUP_UNAVAILABLE', 'failed to read cgroup.procs', {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    return raw
      .split(/\s+/)
      .map((value) => Number.parseInt(value, 10))
      .filter((value) => Number.isInteger(value) && value > 0);
  }

  private async waitForEmpty(scopeId: string): Promise<boolean> {
    const deadline = Date.now() + this.killTimeoutMs;
    for (;;) {
      const procs = await this.listProcesses(scopeId).catch(() => []);
      if (procs.length === 0) return true;
      if (Date.now() >= deadline) return false;
      await this.sleep(this.pollIntervalMs);
    }
  }

  private async killByProcs(scopeId: string): Promise<void> {
    const procs = await this.listProcesses(scopeId);
    for (const pid of procs) {
      try {
        this.killFn(pid, 'SIGKILL');
      } catch (error) {
        const code = errnoCode(error);
        if (code !== 'ESRCH' && code !== 'EPERM') throw error;
      }
    }
  }

  async kill(scopeId: string): Promise<void> {
    const exists = await this.exists(scopeId);
    if (!exists) return;
    let useKillFile = true;
    try {
      await this.fs.writeFile(join(this.getCgroupPath(scopeId), 'cgroup.kill'), '1');
    } catch (error) {
      if (isKillUnsupported(error)) {
        useKillFile = false;
      } else {
        throw new ScopeError('CGROUP_UNAVAILABLE', 'failed to write cgroup.kill', {
          cause: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (useKillFile) {
      if (await this.waitForEmpty(scopeId)) return;
    }
    // 回退/兜底：逐个 cgroup.procs SIGKILL 并轮询归零。
    try {
      await this.killByProcs(scopeId);
    } catch (error) {
      throw new ScopeError('CGROUP_UNAVAILABLE', 'failed to SIGKILL cgroup processes', {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
    if (!(await this.waitForEmpty(scopeId))) {
      throw new ScopeError('CGROUP_UNAVAILABLE', 'cgroup processes did not exit in time');
    }
  }

  async remove(scopeId: string): Promise<void> {
    const path = this.getCgroupPath(scopeId);
    if (!(await this.exists(scopeId))) return;
    try {
      await this.fs.rmdir(path);
    } catch (error) {
      if (isMissing(error)) return;
      throw new ScopeError('CGROUP_UNAVAILABLE', 'failed to remove cgroup subtree', {
        cause: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
