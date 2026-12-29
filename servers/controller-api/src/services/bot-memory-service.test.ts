import { describe, it, expect, vi, beforeEach } from 'vitest';

const redisStore = new Map<string, string>();
vi.mock('../middleware/redis.js', () => ({
  getRedisClient: () => ({
    set: async (k: string, v: string) => {
      redisStore.set(k, v);
      return 'OK';
    },
    get: async (k: string) => redisStore.get(k) ?? null,
  }),
}));

vi.mock('../models/controller.js', () => ({
  Controller: {
    findById: vi.fn(),
  },
}));

vi.mock('./session.js', () => ({
  sessionService: {
    getSocketId: vi.fn(),
  },
}));

import { BotMemoryService } from './bot-memory-service.js';
import { Controller } from '../models/controller.js';
import { sessionService } from './session.js';

describe('BotMemoryService', () => {
  let service: BotMemoryService;

  beforeEach(() => {
    redisStore.clear();
    vi.clearAllMocks();
    service = new BotMemoryService();
  });

  it('rejects invalid slug/file and writes offline error to Redis', async () => {
    await service.handleRead({
      requestId: 'r1',
      controllerId: 'c1',
      workingDirectoryId: 'w1',
      workingDirectoryPath: '/repo',
      slug: '../bad',
      file: 'SOUL.md',
    });
    expect(JSON.parse(redisStore.get('bot:memory:r1')!)).toEqual({
      success: false,
      error: 'invalid slug',
      path: '.zag/bots/../bad/SOUL.md',
    });

    service.start({ sockets: { sockets: new Map() } } as never);
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: 'c1', keyId: 'k1' }),
    } as never);
    vi.mocked(sessionService.getSocketId).mockResolvedValue(null);

    await service.handleRead({
      requestId: 'r2',
      controllerId: 'c1',
      workingDirectoryId: 'w1',
      workingDirectoryPath: '/repo',
      slug: 'ops-bot',
      file: 'MEMORY.md',
    });
    expect(JSON.parse(redisStore.get('bot:memory:r2')!)).toEqual({
      success: false,
      error: 'controller offline',
      path: '.zag/bots/ops-bot/MEMORY.md',
    });
  });

  it('forwards valid read/write to socket and writes result callback to Redis', async () => {
    const emit = vi.fn();
    service.start({
      sockets: { sockets: new Map([['sock-1', { emit }]]) },
    } as never);
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: 'c1', keyId: 'k1' }),
    } as never);
    vi.mocked(sessionService.getSocketId).mockResolvedValue('sock-1');

    await service.handleWrite({
      requestId: 'w1',
      controllerId: 'c1',
      workingDirectoryId: 'wd-1',
      workingDirectoryPath: '/repo',
      slug: 'ops-bot',
      file: 'MEMORY.md',
      content: 'hello',
      expectedSha256: 'abc',
    });
    expect(emit).toHaveBeenCalledWith(
      'bot:memory:write',
      expect.objectContaining({ requestId: 'w1', slug: 'ops-bot', file: 'MEMORY.md', expectedSha256: 'abc' }),
    );

    await service.handleResult('w1', { success: true, sha256: 'def', path: '.zag/bots/ops-bot/MEMORY.md' });
    expect(JSON.parse(redisStore.get('bot:memory:w1')!)).toMatchObject({ success: true, sha256: 'def' });
  });
});
