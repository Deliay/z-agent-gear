import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('./session-sse.js', () => ({
  sessionSSEService: {
    broadcastAuthRequired: vi.fn(),
    broadcastAuthChanged: vi.fn(),
  },
}));

import { SessionAuthSubscriberService, SESSION_AUTH_CHANNEL } from './session-auth-subscriber.js';
import { getRedisClient } from '../middleware/redis.js';
import { sessionSSEService } from './session-sse.js';

type MessageHandler = (channel: string, message: string) => Promise<void>;

const mockSubscriber = {
  subscribe: vi.fn(),
  on: vi.fn(),
  unsubscribe: vi.fn(),
  quit: vi.fn(),
};

const mockRedis = { duplicate: vi.fn() };

function getMessageHandler(): MessageHandler {
  const call = mockSubscriber.on.mock.calls.find(([event]) => event === 'message');
  if (!call) throw new Error('message handler not registered');
  return call[1] as MessageHandler;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRedis.duplicate.mockReturnValue(mockSubscriber);
  mockSubscriber.subscribe.mockImplementation((...args: unknown[]) => {
    const cb = args[args.length - 1] as (err: Error | null) => void;
    cb(null);
  });
  vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
});

describe('SessionAuthSubscriberService', () => {
  it('订阅 session:auth 通道', () => {
    const service = new SessionAuthSubscriberService();
    service.start();

    expect(mockSubscriber.subscribe).toHaveBeenCalledWith(SESSION_AUTH_CHANNEL, expect.any(Function));
    expect(SESSION_AUTH_CHANNEL).toBe('session:auth');
    service.stop();
  });

  it('T-SSE3: event=auth:required → broadcastAuthRequired（authMethods 数组兜底）', async () => {
    const service = new SessionAuthSubscriberService();
    service.start();
    const authMethods = [{ id: 'env', kind: 'env_var' }];

    await getMessageHandler()(
      SESSION_AUTH_CHANNEL,
      JSON.stringify({ sessionId: 'sess-1', event: 'auth:required', authRequired: true, authMethods }),
    );

    expect(sessionSSEService.broadcastAuthRequired).toHaveBeenCalledWith('sess-1', authMethods);
    expect(sessionSSEService.broadcastAuthChanged).not.toHaveBeenCalled();
    service.stop();
  });

  it('T-SSE3: event=auth:changed → broadcastAuthChanged（带 error）', async () => {
    const service = new SessionAuthSubscriberService();
    service.start();

    await getMessageHandler()(
      SESSION_AUTH_CHANNEL,
      JSON.stringify({ sessionId: 'sess-1', event: 'auth:changed', authRequired: true, error: 'bad credentials' }),
    );

    expect(sessionSSEService.broadcastAuthChanged).toHaveBeenCalledWith('sess-1', true, 'bad credentials');
    service.stop();
  });

  it('T-SSE3: auth:required 缺失 authMethods 时按空数组下发（不抛错）', async () => {
    const service = new SessionAuthSubscriberService();
    service.start();

    await getMessageHandler()(SESSION_AUTH_CHANNEL, JSON.stringify({ sessionId: 'sess-1', event: 'auth:required' }));

    expect(sessionSSEService.broadcastAuthRequired).toHaveBeenCalledWith('sess-1', []);
    service.stop();
  });

  it('缺失 sessionId / 未知 event / 非法 JSON → 丢弃不推送', async () => {
    const service = new SessionAuthSubscriberService();
    service.start();
    const handler = getMessageHandler();

    await handler(SESSION_AUTH_CHANNEL, JSON.stringify({ event: 'auth:required', authMethods: [] }));
    await handler(SESSION_AUTH_CHANNEL, JSON.stringify({ sessionId: 'sess-1', event: 'unknown' }));
    await handler(SESSION_AUTH_CHANNEL, 'not-json');

    expect(sessionSSEService.broadcastAuthRequired).not.toHaveBeenCalled();
    expect(sessionSSEService.broadcastAuthChanged).not.toHaveBeenCalled();
    service.stop();
  });

  it('重复 start 幂等（只订阅一次）', () => {
    const service = new SessionAuthSubscriberService();
    service.start();
    service.start();

    expect(mockSubscriber.subscribe).toHaveBeenCalledTimes(1);
    service.stop();
  });
});
