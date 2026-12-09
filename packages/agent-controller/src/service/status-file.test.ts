import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createDaemonStatusRecorder,
  readDaemonStatus,
  writeDaemonStatus,
  type DaemonStatus,
} from './status-file.js';

describe('daemon-status.json（T-SVC6 / D8）', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zag-status-'));
    file = join(dir, 'daemon-status.json');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('缺失/损坏一律降级为 null，不抛错', () => {
    expect(readDaemonStatus(file)).toBeNull();
    writeFileSync(file, '{ not-json', 'utf-8');
    expect(readDaemonStatus(file)).toBeNull();
    writeFileSync(file, JSON.stringify({ hello: 'world' }), 'utf-8');
    expect(readDaemonStatus(file)).toBeNull();
  });

  it('原子写：写入后完整可读且带 schemaVersion', () => {
    const status: DaemonStatus = { schemaVersion: 1, state: 'connecting', updatedAt: '2026-12-09T00:00:00.000Z' };
    writeDaemonStatus(status, file);
    expect(JSON.parse(readFileSync(file, 'utf-8'))).toMatchObject({ schemaVersion: 1, state: 'connecting' });
    expect(readDaemonStatus(file)?.state).toBe('connecting');
  });

  it('连接生命周期：connecting → connected → disconnected', () => {
    const now = () => new Date('2026-12-09T00:00:00.000Z');
    const record = createDaemonStatusRecorder({ filePath: file, now, pid: 123, platformName: 'linux', endpoint: 'http://x' });
    record({ state: 'connecting' });
    expect(readDaemonStatus(file)?.state).toBe('connecting');
    record({ state: 'connected' });
    const connected = readDaemonStatus(file);
    expect(connected).toMatchObject({ state: 'connected', endpoint: 'http://x', pid: 123, platform: 'linux' });
    expect(connected?.connectedAt).toBeTruthy();
    record({ state: 'disconnected' });
    expect(readDaemonStatus(file)?.state).toBe('disconnected');
  });

  it('error 为终态：随后 disconnect 不得覆盖；下一次 connect 重置 connecting', () => {
    const record = createDaemonStatusRecorder({ filePath: file });
    record({ state: 'connected' });
    record({ state: 'error', errorCode: 'INVALID_KEY' });
    expect(readDaemonStatus(file)).toMatchObject({ state: 'error', errorCode: 'INVALID_KEY' });
    record({ state: 'disconnected' });
    expect(readDaemonStatus(file)?.state).toBe('error');
    record({ state: 'connecting' });
    const reset = readDaemonStatus(file);
    expect(reset?.state).toBe('connecting');
    expect(reset?.errorCode).toBeUndefined();
  });

  it('原子写不遗留临时文件', () => {
    writeDaemonStatus({ schemaVersion: 1, state: 'connected' }, file);
    expect(existsSync(`${file}.tmp`)).toBe(false);
  });

  it('自定义路径：只创建目标文件目录，不误建默认 ~/.zag/run', () => {
    const customDir = join(dir, 'custom', 'deep');
    const customFile = join(customDir, 'status.json');
    writeDaemonStatus({ schemaVersion: 1, state: 'connecting' }, customFile);
    expect(existsSync(customFile)).toBe(true);
    expect(readDaemonStatus(customFile)?.state).toBe('connecting');
    expect(existsSync(join(dir, 'custom', 'deep', 'status.json'))).toBe(true);
  });
});
