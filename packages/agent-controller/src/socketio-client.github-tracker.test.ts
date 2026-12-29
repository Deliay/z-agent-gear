import { describe, it, expect, vi, beforeEach } from 'vitest';

const fake = vi.hoisted(() => {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const socket = {
    on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
      handlers.set(event, handler);
      return socket;
    }),
    emit: vi.fn(),
    disconnect: vi.fn(),
    connect: vi.fn(),
    close: vi.fn(),
  };
  return { handlers, socket };
});

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => fake.socket),
}));

vi.mock('./config.js', () => ({
  clearConfigKey: vi.fn(),
  saveKeyToConfig: vi.fn(),
  saveEndpointToConfig: vi.fn(),
  getResumeTokenFromConfig: vi.fn(),
  saveResumeTokenToConfig: vi.fn(),
  clearResumeTokenFromConfig: vi.fn(),
}));

const tracker = vi.hoisted(() => ({
  handle: vi.fn(),
}));
vi.mock('./github-tracker-handler.js', () => ({
  githubTrackerHandler: tracker,
}));

vi.mock('./git-handler.js', () => ({ gitHandler: {} }));
vi.mock('./worktree-handler.js', () => ({
  worktreeHandler: { add: vi.fn(), configureCoAuthor: vi.fn(), remove: vi.fn(), list: vi.fn() },
}));
vi.mock('./checkpoint-handler.js', () => ({
  checkpointHandler: { preview: vi.fn(), revert: vi.fn(), prune: vi.fn() },
}));

import { connectToServer } from './socketio-client.js';

function handler(event: string): (payload: Record<string, unknown>) => Promise<void> {
  const fn = fake.handlers.get(event);
  if (!fn) throw new Error(`${event} handler not registered`);
  return fn as (payload: Record<string, unknown>) => Promise<void>;
}

describe('socketio-client github:tracker 路由与回执（Issue #892 / #515）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fake.handlers.clear();
    connectToServer('http://localhost:4001', 'controller-key', {
      serverName: 'test-controller',
      handshakeToken: 'controller-key',
      skipLocalMcpStart: true,
      handleWorkload: false,
      persistConfig: false,
    });
  });

  it('github:tracker 事件转交 GitHubTrackerHandler 并 emit github:tracker:result', async () => {
    tracker.handle.mockResolvedValue({
      success: true,
      data: { items: [], page: 1, perPage: 20, hasMore: false },
    });
    const payload = {
      requestId: 'ght-1',
      controllerId: 'ctrl-1',
      path: '/home/fake/project',
      action: 'issue_list',
      repoFullName: 'owner/repo',
      state: 'open',
      page: 1,
      perPage: 20,
    };
    await handler('github:tracker')(payload);
    expect(tracker.handle).toHaveBeenCalledWith(payload);
    expect(fake.socket.emit).toHaveBeenCalledWith('github:tracker:result', {
      requestId: 'ght-1',
      success: true,
      data: { items: [], page: 1, perPage: 20, hasMore: false },
    });
  });

  it('Handler 返回安全失败码时回执包含 requestId 与 code，不抛异常', async () => {
    tracker.handle.mockResolvedValue({
      success: false,
      code: 'GH_SCOPE_INSUFFICIENT',
      error: 'github scope insufficient',
    });
    await handler('github:tracker')({ requestId: 'ght-2', action: 'pr_detail' });
    expect(fake.socket.emit).toHaveBeenCalledWith('github:tracker:result', {
      requestId: 'ght-2',
      success: false,
      code: 'GH_SCOPE_INSUFFICIENT',
      error: 'github scope insufficient',
    });
  });
});
