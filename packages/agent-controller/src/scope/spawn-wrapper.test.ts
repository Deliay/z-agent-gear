import { describe, it, expect, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { wrapScopedCommand } from './spawn-wrapper.js';

const SCOPE = 'a'.repeat(24);
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('spawn wrapper (T-WFRS-GEAR6)', () => {
  it('returns command unchanged when no scope or non-linux', () => {
    expect(wrapScopedCommand('opencode', ['acp'], { platform: 'linux' })).toEqual({
      command: 'opencode',
      args: ['acp'],
    });
    expect(
      wrapScopedCommand('opencode', ['acp'], { platform: 'win32', cgroupPath: '/sys/fs/cgroup/x' }),
    ).toEqual({ command: 'opencode', args: ['acp'] });
    expect(
      wrapScopedCommand('opencode', ['acp'], { platform: 'darwin', cgroupPath: '/sys/fs/cgroup/x' }),
    ).toEqual({ command: 'opencode', args: ['acp'] });
  });

  it('writes own PID into cgroup.procs before exec target', async () => {
    await mkdir('/tmp/opencode', { recursive: true });
    const dir = await mkdtemp(join('/tmp/opencode', 'spawn-wrap-'));
    dirs.push(dir);
    const cgroupDir = join(dir, 'zag-scope');
    await mkdir(cgroupDir);
    const cgroupPath = cgroupDir;
    // 预先创建 cgroup.procs 文件供测试写入
    const { writeFile } = await import('node:fs/promises');
    await writeFile(join(cgroupPath, 'cgroup.procs'), '', 'utf8');
    const wrapped = wrapScopedCommand('/bin/sh', ['-c', 'echo wrapped-ok'], {
      platform: 'linux',
      cgroupPath,
    });
    expect(wrapped.command).toBe('/bin/sh');
    expect(wrapped.args[0]).toBe('-c');
    expect(wrapped.args[1]).toContain('cgroup.procs');
    expect(wrapped.args[1]).toContain('exec "$0" "$@"');
    const output = await new Promise<string>((resolve, reject) => {
      const child = spawn(wrapped.command, wrapped.args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString(); });
      child.on('error', reject);
      child.on('exit', (code) => {
        if (code !== 0) reject(new Error(`exit ${code}`));
        else resolve(out.trim());
      });
    });
    expect(output).toBe('wrapped-ok');
    const pidContents = (await readFile(join(cgroupPath, 'cgroup.procs'), 'utf8')).trim();
    expect(pidContents).toMatch(/^\d+$/);
  });

  it('rejects path injection in cgroupPath', () => {
    expect(() =>
      wrapScopedCommand('x', [], { platform: 'linux', cgroupPath: '/tmp/a;rm -rf /' }),
    ).toThrow();
    expect(() =>
      wrapScopedCommand('x', [], { platform: 'linux', cgroupPath: '/tmp/../etc' }),
    ).toThrow();
  });
});
