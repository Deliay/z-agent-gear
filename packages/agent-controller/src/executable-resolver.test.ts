import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, chmod, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveExecutableNoShell } from './executable-resolver.js';

describe('resolveExecutableNoShell', () => {
  it('PATH 中裸命令命中；当前目录不在 PATH 不命中', async () => {
    const root = await mkdtemp(join(tmpdir(), 'zag-exec-'));
    try {
      const bin = join(root, 'bin');
      await mkdir(bin);
      const cmd = join(bin, 'my-cli');
      await writeFile(cmd, '#!/bin/sh\nexit 0\n');
      await chmod(cmd, 0o755);
      const found = await resolveExecutableNoShell('my-cli', { env: { PATH: bin }, platform: 'linux' });
      expect(found).toEqual({ available: true, resolvedPath: cmd });
      const cwdOnly = await resolveExecutableNoShell(cmd, { env: { PATH: '' }, platform: 'linux' });
      expect(cwdOnly.available).toBe(true);
      const missing = await resolveExecutableNoShell('my-cli', { env: { PATH: join(root, 'other') }, platform: 'linux' });
      expect(missing.available).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('带路径分隔符直接 stat/access；Windows PATHEXT 组合', async () => {
    const root = await mkdtemp(join(tmpdir(), 'zag-exec-'));
    try {
      const file = join(root, 'tool.sh');
      await writeFile(file, 'x');
      await chmod(file, 0o644);
      expect((await resolveExecutableNoShell(file, { platform: 'linux' })).available).toBe(false);
      await chmod(file, 0o755);
      expect((await resolveExecutableNoShell(file, { platform: 'linux' })).available).toBe(true);
      const win = await resolveExecutableNoShell('TOOL', {
        platform: 'win32',
        env: { PATH: root, PATHEXT: '.EXE;.CMD' },
        stat: async (target: string) => ({ isFile: () => target.toLowerCase().endsWith('.exe') }),
        access: async () => undefined,
      });
      expect(win).toEqual({ available: true, resolvedPath: join(root, 'TOOL.EXE') });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
