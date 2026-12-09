import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  cleanupLegacyPidFile,
  getPidFilePath,
  isRunning,
  readPid,
  removePid,
  writePid,
} from '../daemon.js';
import { resolvePaths } from './paths.js';

describe('daemon PID 迁移与旧路径清理（T-SVC5 / D17）', () => {
  const originalHome = process.env.HOME;
  const originalUserProfile = process.env.USERPROFILE;
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'zag-daemon-'));
    process.env.HOME = home;
    process.env.USERPROFILE = home;
  });

  afterEach(() => {
    process.env.HOME = originalHome;
    process.env.USERPROFILE = originalUserProfile;
    rmSync(home, { recursive: true, force: true });
  });

  it('写/读/删除均走 ~/.zag/run/agent-gear.pid（0700 目录）', () => {
    writePid();
    expect(getPidFilePath()).toBe(join(home, '.zag', 'run', 'agent-gear.pid'));
    expect(readPid()).toBe(process.pid);
    expect(isRunning()).toBe(true);
    if (process.platform !== 'win32') {
      expect(statSync(join(home, '.zag', 'run')).mode & 0o777).toBe(0o700);
    }
    removePid();
    expect(readPid()).toBeNull();
  });

  it('旧 tmpdir PID 存在且指向存活进程时，isRunning() 仍不读取旧路径', () => {
    const legacy = resolvePaths().legacyPidFile;
    // 写入一个「存活」的 PID（当前进程）
    writeFileSync(legacy, String(process.pid), 'utf-8');
    expect(readPid()).toBeNull();
    expect(isRunning()).toBe(false);
    // cleanup 仅 unlink，不影响当前进程
    cleanupLegacyPidFile();
    expect(existsSync(legacy)).toBe(false);
    expect(() => process.kill(process.pid, 0)).not.toThrow();
  });

  it('writePid / removePid 均自动清理旧 PID 残留', () => {
    const legacy = resolvePaths().legacyPidFile;
    writeFileSync(legacy, '999999', 'utf-8');
    writePid();
    expect(existsSync(legacy)).toBe(false);

    writeFileSync(legacy, '999999', 'utf-8');
    removePid();
    expect(existsSync(legacy)).toBe(false);
  });

  it('旧路径不解析内容：非法内容不影响 isRunning()', () => {
    mkdirSync(join(home, '.zag', 'run'), { recursive: true });
    const legacy = resolvePaths().legacyPidFile;
    writeFileSync(legacy, 'not-a-pid', 'utf-8');
    expect(isRunning()).toBe(false);
    expect(readFileSync(legacy, 'utf-8')).toBe('not-a-pid');
  });
});
