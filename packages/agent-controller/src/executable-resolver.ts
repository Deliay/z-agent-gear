import { access, stat } from 'node:fs/promises';
import path from 'node:path';

export interface ExecutableResolverDeps {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  stat?: (target: string) => Promise<{ isFile(): boolean }>;
  access?: (target: string, mode: number) => Promise<void>;
}

export interface ExecutableResolution {
  available: boolean;
  resolvedPath?: string;
}

const X_OK = 1;

/** 纯 Node 无 shell 可执行文件解析：不执行命令、不拼接 shell、不解析参数。 */
export async function resolveExecutableNoShell(
  command: string,
  deps: ExecutableResolverDeps = {},
): Promise<ExecutableResolution> {
  if (typeof command !== 'string' || !command.trim()) return { available: false };
  const trimmed = command.trim();
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const statFn = deps.stat ?? ((target: string) => stat(target));
  const accessFn = deps.access ?? ((target: string, mode: number) => access(target, mode));

  const isExecutableFile = async (candidate: string): Promise<boolean> => {
    try {
      const info = await statFn(candidate);
      if (!info.isFile()) return false;
      if (platform === 'win32') return true;
      await accessFn(candidate, X_OK);
      return true;
    } catch {
      return false;
    }
  };

  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return (await isExecutableFile(trimmed))
      ? { available: true, resolvedPath: trimmed }
      : { available: false };
  }

  const pathValue = env.PATH ?? env.Path ?? '';
  const dirs = pathValue.split(path.delimiter).filter(Boolean);
  const extensions =
    platform === 'win32'
      ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
      : [''];
  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${trimmed}${ext}`);
      if (await isExecutableFile(candidate)) {
        return { available: true, resolvedPath: candidate };
      }
    }
  }
  return { available: false };
}
