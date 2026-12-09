import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIcaclsArgs, enforcePosixMode, CONFIG_FILE_MODE, RUNTIME_DIR_MODE } from './permissions.js';
import { ensureRuntimeDirs } from './paths.js';

describe('权限收紧（T-SVC3 / D10）', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zag-perm-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('POSIX 配置文件 chmod 0600', () => {
    const file = join(dir, 'config.toml');
    writeFileSync(file, 'x', 'utf-8');
    expect(enforcePosixMode(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(CONFIG_FILE_MODE);
  });

  it('目录 0700（已存在但权限宽松时也收紧）', () => {
    const paths = emptyPaths(dir);
    for (const d of [paths.zagDir, paths.runDir, paths.logsDir]) {
      mkdirSync(d, { recursive: true, mode: 0o777 });
      chmodSync(d, 0o777);
    }
    ensureRuntimeDirs(paths);
    expect(statSync(paths.zagDir).mode & 0o777).toBe(RUNTIME_DIR_MODE);
    expect(statSync(paths.runDir).mode & 0o777).toBe(RUNTIME_DIR_MODE);
    expect(statSync(paths.logsDir).mode & 0o777).toBe(RUNTIME_DIR_MODE);
  });

  it('Windows icacls 参数：移除继承 + 仅授权当前用户（无 shell:true）', () => {
    const args = buildIcaclsArgs('C:\\Users\\u\\.zag\\config.toml', 'u');
    expect(args).toEqual(['C:\\Users\\u\\.zag\\config.toml', '/inheritance:r', '/grant:r', 'u:F']);
    expect(args.join(' ')).not.toContain('shell');
  });
});

function emptyPaths(dir: string) {
  const zagDir = join(dir, '.zag');
  return {
    home: dir,
    zagDir,
    configFile: join(zagDir, 'config.toml'),
    runDir: join(zagDir, 'run'),
    logsDir: join(zagDir, 'logs'),
    pidFile: join(zagDir, 'run', 'agent-gear.pid'),
    legacyPidFile: join(dir, 'legacy.pid'),
    statusFile: join(zagDir, 'run', 'daemon-status.json'),
    windowsWrapperFile: join(zagDir, 'run', 'launch-hidden.vbs'),
    logFile: join(zagDir, 'logs', 'agent-gear.log'),
  };
}
