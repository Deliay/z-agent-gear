import { assertScopeId } from './metadata.js';
import { ScopeError } from './errors.js';

export interface WrappedCommand {
  command: string;
  args: string[];
}

export interface WrapCommandOptions {
  platform?: NodeJS.Platform;
  /** 包装 shell；缺省 `/bin/sh`。 */
  shell?: string;
  /** cgroup 子树路径；仅允许由校验后的 scopeId 派生出的路径形状。 */
  cgroupPath?: string;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * 生成进程孵化包装：shell 先写自身 PID 到 cgroup.procs 再 exec 目标命令。
 * - 先入域后 exec：`setsid`/`nohup`/双 fork 后代仍继承同一 cgroup 子树；
 * - 非 Linux / 无 scope（无 cgroupPath）原样返回命令（Windows 分支完全不变）；
 * - cgroupPath 仅允许 `/sys/fs/cgroup/zag-scope-<objectId>`（或测试注入等价尾部）形状，
 *   防止命令注入/路径穿越。
 */
export function wrapScopedCommand(
  command: string,
  args: string[],
  options: WrapCommandOptions = {},
): WrappedCommand {
  const platform = options.platform ?? process.platform;
  const cgroupPath = options.cgroupPath;
  if (platform !== 'linux' || !cgroupPath) {
    return { command, args: [...args] };
  }
  if (!/^\/?[A-Za-z0-9._/-]+$/.test(cgroupPath) || cgroupPath.includes('..')) {
    throw new ScopeError('INVALID_PAYLOAD', 'invalid cgroup path for spawn wrapper');
  }
  const shell = options.shell ?? '/bin/sh';
  const script =
    `printf '%s\\n' "$$" > ${shellQuote(`${cgroupPath}/cgroup.procs`)} || exit 125; ` +
    'exec "$0" "$@"';
  // `$0` 为目标命令，后续参数保持原样；不经过额外 shell 展开。
  return {
    command: shell,
    args: ['-c', script, command, ...args],
  };
}

/** 按 scopeId 构造默认 cgroup 路径（供调用方复用校验逻辑）。 */
export function defaultCgroupPathForScope(scopeId: string, cgroupRoot = '/sys/fs/cgroup'): string {
  assertScopeId(scopeId);
  const root = cgroupRoot.endsWith('/') ? cgroupRoot.slice(0, -1) : cgroupRoot;
  return `${root}/zag-scope-${scopeId}`;
}
