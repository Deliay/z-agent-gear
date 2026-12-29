import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BotMemoryHandler, BOT_MEMORY_MAX_FILE_BYTES } from './bot-memory-handler.js';

describe('BotMemoryHandler', () => {
  let root: string;
  let outside: string;
  const handler = new BotMemoryHandler();

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'zag-bot-mem-'));
    outside = await mkdtemp(join(tmpdir(), 'zag-bot-out-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it('writes and reads atomically with sha256 CAS check', async () => {
    const w1 = await handler.write({
      workingDirectoryPath: root,
      slug: 'ops-bot',
      file: 'MEMORY.md',
      content: '# 记忆\n- v1',
    });
    expect(w1.success).toBe(true);
    expect(w1.sha256).toBeTruthy();

    const r1 = await handler.read({
      workingDirectoryPath: root,
      slug: 'ops-bot',
      file: 'MEMORY.md',
    });
    expect(r1.success).toBe(true);
    expect(r1.content).toBe('# 记忆\n- v1');
    expect(r1.sha256).toBe(w1.sha256);

    const mismatch = await handler.write({
      workingDirectoryPath: root,
      slug: 'ops-bot',
      file: 'MEMORY.md',
      content: '# overwrite',
      expectedSha256: 'deadbeef',
    });
    expect(mismatch.success).toBe(false);
    expect(mismatch.error).toBe('sha256_mismatch');

    const w2 = await handler.write({
      workingDirectoryPath: root,
      slug: 'ops-bot',
      file: 'MEMORY.md',
      content: '# 记忆\n- v2',
      expectedSha256: w1.sha256,
    });
    expect(w2.success).toBe(true);
  });

  it('rejects invalid slug, invalid file, oversize content, and symlink escape', async () => {
    expect(
      (await handler.read({ workingDirectoryPath: root, slug: '../evil', file: 'SOUL.md' })).error,
    ).toBe('invalid slug');
    expect(
      (await handler.read({ workingDirectoryPath: root, slug: 'ok-bot', file: 'secret.txt' })).error,
    ).toBe('invalid file');
    expect(
      (
        await handler.write({
          workingDirectoryPath: root,
          slug: 'ok-bot',
          file: 'SOUL.md',
          content: 'x'.repeat(BOT_MEMORY_MAX_FILE_BYTES + 1),
        })
      ).error,
    ).toBe('file too large');

    // Create symlink escape
    const targetFile = join(outside, 'SOUL.md');
    await writeFile(targetFile, 'escape', 'utf8');
    const zagBotsDir = join(root, '.zag');
    const { mkdir } = await import('node:fs/promises');
    await mkdir(join(zagBotsDir, 'bots'), { recursive: true });
    await symlink(outside, join(zagBotsDir, 'bots', 'sym-bot'));

    const res = await handler.read({
      workingDirectoryPath: root,
      slug: 'sym-bot',
      file: 'SOUL.md',
    });
    expect(res.success).toBe(false);
    expect(res.error).toBe('path out of bounds');
  });
});
