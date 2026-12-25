import { describe, it, expect, vi, beforeEach } from 'vitest';

const redisMock = {
  get: vi.fn(),
  del: vi.fn(async () => 1),
};
const publishMock = vi.fn(async (_channel: string, _payload: unknown) => undefined);

vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: () => redisMock,
}));

vi.mock('../../middleware/publish.js', () => ({
  publish: (channel: string, payload: unknown) => publishMock(channel, payload),
}));

import { BotMemoryCommandClient } from './bot-memory-command-client.js';
import { BOT_ERRORS } from './bot-errors.js';

describe('BotMemoryCommandClient', () => {
  const client = new BotMemoryCommandClient();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('readBotFile publishes bot:memory:read and returns content + sha256', async () => {
    redisMock.get.mockResolvedValueOnce(
      JSON.stringify({ success: true, path: '.zag/bots/review/MEMORY.md', content: '# Mem', sha256: 'abc' }),
    );
    const res = await client.readBotFile({
      userId: 'u1',
      controllerId: 'c1',
      workingDirectoryId: 'wd1',
      workingDirectoryPath: '/repo',
      slug: 'review',
      file: 'MEMORY.md',
    });
    expect(publishMock).toHaveBeenCalledWith(
      'session:command',
      expect.objectContaining({
        type: 'bot:memory:read',
        controllerId: 'c1',
        workingDirectoryId: 'wd1',
        workingDirectoryPath: '/repo',
        slug: 'review',
        file: 'MEMORY.md',
      }),
    );
    expect(res).toEqual({ content: '# Mem', sha256: 'abc', path: '.zag/bots/review/MEMORY.md' });
    expect(redisMock.del).toHaveBeenCalledTimes(1);
  });

  it('writeBotFile passes expectedSha256 and maps sha256_mismatch to conflict error', async () => {
    redisMock.get.mockResolvedValueOnce(
      JSON.stringify({ success: false, path: '.zag/bots/review/MEMORY.md', error: 'sha256_mismatch' }),
    );
    await expect(
      client.writeBotFile({
        userId: 'u1',
        controllerId: 'c1',
        workingDirectoryId: 'wd1',
        workingDirectoryPath: '/repo',
        slug: 'review',
        file: 'MEMORY.md',
        content: 'new',
        expectedSha256: 'old-sha',
      }),
    ).rejects.toThrow(BOT_ERRORS.memoryVersionConflict);
    expect(publishMock).toHaveBeenCalledWith(
      'session:command',
      expect.objectContaining({
        type: 'bot:memory:write',
        expectedSha256: 'old-sha',
      }),
    );
  });

  it('maps unknown errors to unsupported controller version without leaking internals', async () => {
    redisMock.get.mockResolvedValueOnce(
      JSON.stringify({ success: false, path: '', error: 'ENOENT: /secret/path' }),
    );
    await expect(
      client.readBotFile({
        userId: 'u1',
        controllerId: 'c1',
        workingDirectoryId: 'wd1',
        workingDirectoryPath: '/repo',
        slug: 'review',
        file: 'SOUL.md',
      }),
    ).rejects.toThrow('unsupported controller version');
  });
});
