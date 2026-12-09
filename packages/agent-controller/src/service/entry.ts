import { existsSync, realpathSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { ServiceError } from './errors.js';
import { resolvePaths } from './paths.js';
import { execFileRunner } from './runner.js';
import type { CommandRunner } from './types.js';

/** 稳定入口（守护单元执行体）。 */
export interface StableEntry {
  /** `process.execPath`（node 绝对路径） */
  nodePath: string;
  /** 入口 JS 绝对路径 */
  entryPath: string;
  /** 显式 PATH（node 目录 + 全局 bin + 系统基础路径） */
  pathEnv: string;
}

export interface ResolveStableEntryOptions {
  /** 当前入口（缺省 `process.argv[1]`） */
  argv1?: string;
  /** 当前 node 可执行文件（缺省 `process.execPath`） */
  execPath?: string;
  /** 命令执行器（npm 安装可注入） */
  runner?: CommandRunner;
  /** 文件存在判断（测试注入） */
  exists?: (path: string) => boolean;
  /** realpath（测试注入） */
  realpath?: (path: string) => string;
  /** 临时目录（判定 npx/非持久位置） */
  tempDir?: string;
  /** 额外基础 PATH 段 */
  basePath?: string;
}

/** npx 临时缓存 / 非持久位置判定。 */
export function isEphemeralEntryPath(entryPath: string, tempDir: string = tmpdir()): boolean {
  const normalized = entryPath.replaceAll('\\', '/');
  if (normalized.includes('/_npx/')) return true;
  if (normalized.includes('\\_npx\\')) return true;
  const temp = tempDir.replaceAll('\\', '/').replace(/\/$/, '');
  if (temp && normalized.startsWith(`${temp}/`)) return true;
  return entryPath.endsWith('.ts') || entryPath.endsWith('.tsx');
}

function buildPathEnv(
  nodePath: string,
  globalBin: string | undefined,
  basePath: string,
  home?: string,
): string {
  const parts = [dirname(nodePath)];
  if (globalBin) parts.push(globalBin);
  // 受控用户级二进制目录（harness/工具链常见安装位置），补齐极简 PATH 下的后台 spawn。
  if (home) {
    parts.push(join(home, '.local', 'bin'), join(home, '.opencode', 'bin'), join(home, '.bun', 'bin'));
  }
  for (const part of basePath.split(delimiter)) {
    if (part) parts.push(part);
  }
  return [...new Set(parts.filter(Boolean))].join(delimiter);
}

/** 源码/dev 模式的同包 `dist/index.js` 回落路径。 */
function samePackageDistEntry(
  execArgv1: string,
  realpath: (p: string) => string,
  exists: (path: string) => boolean = existsSync,
): string {
  // `.../packages/agent-controller/src/index.ts` / `src/commands/*.ts` → `.../dist/index.js`
  // 从入口文件所在目录向上查找同包 dist（入口本身是文件，不能把 `x.ts/dist` 当候选）。
  let current = dirname(resolve(execArgv1));
  for (let i = 0; i < 6; i += 1) {
    const candidate = join(current, 'dist', 'index.js');
    if (exists(candidate)) return candidate;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return join(dirname(dirname(resolve(execArgv1))), 'dist', 'index.js');
}

function sourceModeEntry(
  argv1: string,
  execPath: string,
  realpath: (p: string) => string,
  exists: (path: string) => boolean,
  basePath: string,
  home: string,
): StableEntry | null {
  if (!argv1.endsWith('.ts') && !argv1.endsWith('.tsx')) return null;
  const candidate = samePackageDistEntry(argv1, realpath, exists);
  if (!exists(candidate)) {
    throw new ServiceError(
      'SERVICE_INSTALL_FAILED',
      `Built entry not found for source-mode invocation: ${candidate}`,
      'Build the package first: "pnpm --dir packages/agent-controller run build", then retry.',
    );
  }
  return { nodePath: execPath, entryPath: candidate, pathEnv: buildPathEnv(execPath, undefined, basePath, home) };
}

/**
 * 稳定入口解析（契约 §2.1）：
 *
 * 1. `realpath(process.argv[1])`；
 * 2. `_npx/` 临时缓存、`tmpdir()` 下或源码 `.ts` → `npm i -g agent-gear@latest`，
 *    解析全局入口；失败回落 `npm install --prefix ~/.zag/app agent-gear@latest`；
 * 3. 源码模式缺 `dist/index.js` → `SERVICE_INSTALL_FAILED`（提示先构建）。
 */
export async function resolveStableEntry(options: ResolveStableEntryOptions = {}): Promise<StableEntry> {
  const argv1 = options.argv1 ?? process.argv[1] ?? '';
  const execPath = options.execPath ?? process.execPath;
  const runner = options.runner ?? execFileRunner;
  const exists = options.exists ?? existsSync;
  const realpath = options.realpath ?? ((p: string) => realpathSync(p));
  const tempDir = options.tempDir ?? tmpdir();
  const paths = resolvePaths();
  const basePath = options.basePath ?? '/usr/local/bin:/usr/bin:/bin';

  let currentEntry = argv1;
  try {
    currentEntry = realpath(argv1);
  } catch {
    // 非真实路径（如 npx shim）：保持原样判定
  }

  // 源码/dev 模式：回落同包 dist/index.js，缺失时给出「先构建」提示（绝不 npm 安装源码入口）。
  const sourceEntry = sourceModeEntry(currentEntry || argv1, execPath, realpath, exists, basePath, paths.home);
  if (sourceEntry) return sourceEntry;

  if (isEphemeralEntryPath(currentEntry, tempDir)) {
    return installStableEntry({ execPath, runner, exists, paths, basePath });
  }

  const entryPath = currentEntry || argv1;
  return {
    nodePath: execPath,
    entryPath,
    pathEnv: buildPathEnv(execPath, undefined, basePath, paths.home),
  };
}

async function installStableEntry(context: {
  execPath: string;
  runner: CommandRunner;
  exists: (path: string) => boolean;
  paths: ReturnType<typeof resolvePaths>;
  basePath: string;
}): Promise<StableEntry> {
  const { execPath, runner, exists, paths, basePath } = context;

  // 优先全局安装，并解析全局 root。
  const globalInstall = await runner('npm', ['i', '-g', 'agent-gear@latest'], { timeout: 120_000 });
  if (globalInstall.code === 0) {
    const root = await runner('npm', ['root', '-g'], { timeout: 30_000 });
    const globalRoot = root.stdout.trim();
    if (root.code === 0 && globalRoot) {
      const entryPath = join(globalRoot, 'agent-gear', 'dist', 'index.js');
      if (exists(entryPath)) {
        return {
          nodePath: execPath,
          entryPath,
          pathEnv: buildPathEnv(execPath, join(globalRoot, '..', 'bin'), basePath, paths.home),
        };
      }
    }
  }

  // 回落受管安装（~/.zag/app）。
  const managed = await runner(
    'npm',
    ['install', '--prefix', join(paths.zagDir, 'app'), 'agent-gear@latest', '--no-audit', '--no-fund'],
    { timeout: 120_000 },
  );
  const managedEntry = join(paths.zagDir, 'app', 'node_modules', 'agent-gear', 'dist', 'index.js');
  if (managed.code === 0 && exists(managedEntry)) {
    return {
      nodePath: execPath,
      entryPath: managedEntry,
      pathEnv: buildPathEnv(execPath, join(paths.zagDir, 'app', 'node_modules', '.bin'), basePath, paths.home),
    };
  }

  throw new ServiceError(
    'SERVICE_INSTALL_FAILED',
    'Failed to resolve a stable agent-gear entry (npm global/managed install failed or entry missing).',
    'Run "npm i -g agent-gear@latest" manually, then retry "service install".',
  );
}


