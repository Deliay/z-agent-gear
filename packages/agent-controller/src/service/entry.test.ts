import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isEphemeralEntryPath, resolveStableEntry } from './entry.js';
import type { CommandResult, CommandRunner } from './types.js';

describe('稳定入口解析（T-SVC1 / D3）', () => {
  let dir: string;
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zag-entry-'));
    process.env.HOME = dir;
    process.env.USERPROFILE = dir;
  });
  afterEach(() => {
    process.env.HOME = originalHome;
    process.env.USERPROFILE = originalUserProfile;
    rmSync(dir, { recursive: true, force: true });
  });

  function fakeRunner(calls: Array<{ file: string; args: string[] }>, rootDir: string): CommandRunner {
    return async (file, args): Promise<CommandResult> => {
      calls.push({ file, args });
      if (file === 'npm' && args[0] === 'i' && args[1] === '-g') {
        return { code: 0, stdout: 'installed', stderr: '' };
      }
      if (file === 'npm' && args[0] === 'root' && args[1] === '-g') {
        return { code: 0, stdout: `${rootDir}\n`, stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    };
  }

  it('识别 npx 临时缓存 / tmp / 源码入口为非持久', () => {
    expect(isEphemeralEntryPath('/home/u/.npm/_npx/abc123/node_modules/agent-gear/dist/index.js', '/tmp')).toBe(true);
    expect(isEphemeralEntryPath('/tmp/agent-gear/dist/index.js', '/tmp')).toBe(true);
    expect(isEphemeralEntryPath('/repo/packages/agent-controller/src/index.ts', '/tmp')).toBe(true);
    expect(isEphemeralEntryPath('/usr/local/lib/node_modules/agent-gear/dist/index.js', '/tmp')).toBe(false);
  });

  it('npx 入口 → 全局安装并解析绝对入口 + 显式 PATH', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const rootDir = join(dir, 'global', 'lib', 'node_modules');
    const result = await resolveStableEntry({
      argv1: '/home/u/.npm/_npx/abc/node_modules/agent-gear/dist/index.js',
      execPath: '/opt/node/bin/node',
      runner: fakeRunner(calls, rootDir),
      exists: () => true,
      realpath: (p) => p,
      tempDir: '/home/u/.npm/_npx',
    });
    expect(calls[0]).toMatchObject({ file: 'npm', args: ['i', '-g', 'agent-gear@latest'] });
    expect(result.nodePath).toBe('/opt/node/bin/node');
    expect(result.entryPath).toBe(join(rootDir, 'agent-gear', 'dist', 'index.js'));
    expect(result.pathEnv).toContain('/opt/node/bin');
    expect(result.pathEnv).toContain('/usr/bin');
  });

  it('全局安装失败 → 回落 ~/.zag/app 受管安装', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const runner: CommandRunner = async (file, args) => {
      calls.push({ file, args });
      if (file === 'npm' && args[0] === 'i' && args[1] === '-g') {
        return { code: 1, stdout: '', stderr: 'EACCES' };
      }
      if (file === 'npm' && args[0] === 'install') {
        return { code: 0, stdout: '', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    };
    const result = await resolveStableEntry({
      argv1: '/tmp/_npx/x/index.js',
      execPath: '/opt/node/bin/node',
      runner,
      exists: () => true,
      realpath: (p) => p,
      tempDir: '/tmp',
    });
    expect(calls.some((c) => c.args.includes('--prefix'))).toBe(true);
    expect(result.entryPath).toBe(join(dir, '.zag', 'app', 'node_modules', 'agent-gear', 'dist', 'index.js'));
  });

  it('源码 .ts 入口 → 回落同包 dist/index.js（不触发 npm 安装）', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const expected = '/repo/packages/agent-controller/dist/index.js';
    const result = await resolveStableEntry({
      argv1: '/repo/packages/agent-controller/src/index.ts',
      execPath: '/opt/node/bin/node',
      runner: fakeRunner(calls, join(dir, 'x')),
      exists: (path) => path === expected,
      realpath: (p) => p,
      tempDir: '/tmp',
    });
    expect(calls).toEqual([]);
    expect(result.entryPath).toBe('/repo/packages/agent-controller/dist/index.js');
  });

  it('源码 .ts 入口且 dist 缺失 → SERVICE_INSTALL_FAILED（提示先构建）', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    await expect(
      resolveStableEntry({
        argv1: '/repo/packages/agent-controller/src/index.ts',
        execPath: '/opt/node/bin/node',
        runner: fakeRunner(calls, join(dir, 'x')),
        exists: () => false,
        realpath: (p) => p,
        tempDir: '/tmp',
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_INSTALL_FAILED', exitCode: 3 });
    expect(calls).toEqual([]);
  });

  it('全局/受管安装后入口文件不存在 → SERVICE_INSTALL_FAILED（不登记不存在入口）', async () => {
    const runner: CommandRunner = async (file, args) => {
      if (file === 'npm' && args[0] === 'i' && args[1] === '-g') return { code: 0, stdout: '', stderr: '' };
      if (file === 'npm' && args[0] === 'root') return { code: 0, stdout: '/global/node_modules\n', stderr: '' };
      if (file === 'npm' && args[0] === 'install') return { code: 0, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    await expect(
      resolveStableEntry({
        argv1: '/tmp/_npx/x/index.js',
        execPath: '/opt/node/bin/node',
        runner,
        exists: () => false,
        realpath: (p) => p,
        tempDir: '/tmp',
      }),
    ).rejects.toMatchObject({ code: 'SERVICE_INSTALL_FAILED' });
  });

  it('持久路径原样使用（不触发 npm）', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const persistent = join(dir, 'node_modules', 'agent-gear', 'dist', 'index.js');
    mkdirSync(join(dir, 'node_modules', 'agent-gear', 'dist'), { recursive: true });
    writeFileSync(persistent, '');
    const result = await resolveStableEntry({
      argv1: persistent,
      execPath: '/opt/node/bin/node',
      runner: fakeRunner(calls, join(dir, 'x')),
      realpath: realpathSync,
      tempDir: join(dir, 'tmp'),
    });
    expect(calls).toEqual([]);
    expect(result.entryPath).toBe(realpathSync(persistent));
  });
});
