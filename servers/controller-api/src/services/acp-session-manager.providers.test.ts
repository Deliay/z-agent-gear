import { describe, it, expect, vi, beforeEach } from 'vitest';

const sessionDoc = {
  _id: 's1',
  status: 'idling',
  controllerId: 'ctrl-1',
  modelAccessMode: null as string | null,
};

vi.mock('../models/session.js', () => ({
  Session: {
    findByIdAndUpdate: vi.fn().mockResolvedValue({}),
    findById: vi.fn(() => ({
      select: vi.fn(() => ({ lean: vi.fn().mockResolvedValue(sessionDoc) })),
      lean: vi.fn().mockResolvedValue(sessionDoc),
    })),
  },
}));
vi.mock('../models/acp-message.js', () => ({ AcpMessage: { create: vi.fn() } }));
const { mockPublish } = vi.hoisted(() => ({ mockPublish: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../middleware/publish.js', () => ({ publish: mockPublish }));
vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(() => ({ publish: mockRedisPublish, set: vi.fn(), del: vi.fn(), lpush: vi.fn(), expire: vi.fn(), lrange: vi.fn() })),
}));
const mockRedisPublish = vi.fn().mockResolvedValue(1);

import { ACPSessionManager } from './acp-session-manager.js';
import { HarnessLoginRegistry } from './harness-login-registry.js';
import { Session } from '../models/session.js';

const silentLogger = {
  debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
} as never;

function socket() {
  return {
    id: 'socket-1',
    data: { controllerId: 'ctrl-1' },
    emit: vi.fn(),
  } as never;
}

describe('acp:providers:sync 链路（T-PRVSM）', () => {
  let manager: ACPSessionManager;
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(Session.findByIdAndUpdate).mockResolvedValue({} as never);
    manager = new ACPSessionManager(new HarnessLoginRegistry(), silentLogger, 1000, 30);
  });

  it('T-PRVSM1: 15s ack 超时（测试 30ms）→ INJECT_TIMEOUT + modelAccessMode=fallback + status 附 providerAccessMode', async () => {
    const result = await manager.syncProviders(socket(), {
      sessionId: 's1',
      requestId: 'req-1',
      mode: 'replace',
      spec: { entries: [{ id: 'zag' }] },
    });
    expect(result.success).toBe(false);
    expect(result.error?.code).toBe('INJECT_TIMEOUT');
    expect(result.providerAccessMode).toBe('fallback');
    expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('s1', { modelAccessMode: 'fallback' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const statusCall = mockPublish.mock.calls.find(([channel]) => channel === 'session:status');
    expect(statusCall?.[1]).toMatchObject({ sessionId: 's1', providerAccessMode: 'fallback' });
  });

  it('T-PRVSM2: result 收敛写 protocol 并推送 providerAccessMode；requestId 关联 pending', async () => {
    const pending = manager.syncProviders(socket(), {
      sessionId: 's1',
      requestId: 'req-2',
      mode: 'replace',
      spec: { entries: [{ id: 'zag' }] },
    });
    await manager.handleProvidersSyncResult(
      {
        requestId: 'req-2',
        sessionId: 's1',
        success: true,
        injected: true,
        providerAccessMode: 'protocol',
        appliedProviderIds: ['zag'],
      },
      'ctrl-1',
    );
    await expect(pending).resolves.toMatchObject({
      success: true,
      providerAccessMode: 'protocol',
      appliedProviderIds: ['zag'],
    });
    expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('s1', { modelAccessMode: 'protocol' });
  });

  it('T-PRVSM3: 伪造 sessionId / 跨 controller 应答被忽略（P2-1）', async () => {
    void manager.syncProviders(socket(), {
      sessionId: 's1',
      requestId: 'req-3',
      mode: 'replace',
      spec: { entries: [] },
    });
    await manager.handleProvidersSyncResult(
      { requestId: 'req-3', sessionId: 's2', success: true, providerAccessMode: 'protocol' },
      'ctrl-1',
    );
    expect(Session.findByIdAndUpdate).not.toHaveBeenCalledWith('s2', expect.anything());

    await manager.handleProvidersSyncResult(
      { requestId: 'req-3', sessionId: 's1', success: true, providerAccessMode: 'protocol' },
      'other-controller',
    );
    expect(Session.findByIdAndUpdate).not.toHaveBeenCalledWith('s1', { modelAccessMode: 'protocol' });
  });

  it('T-PRVSM4: 未知 requestId 的迟到应答需通过 DB 归属校验才收敛', async () => {
    await manager.handleProvidersSyncResult(
      { requestId: 'unknown', sessionId: 's1', success: true, providerAccessMode: 'protocol' },
      'other-controller',
    );
    expect(Session.findByIdAndUpdate).not.toHaveBeenCalled();

    await manager.handleProvidersSyncResult(
      { requestId: 'unknown', sessionId: 's1', success: true, providerAccessMode: 'protocol' },
      'ctrl-1',
    );
    expect(Session.findByIdAndUpdate).toHaveBeenCalledWith('s1', { modelAccessMode: 'protocol' });
  });
});
