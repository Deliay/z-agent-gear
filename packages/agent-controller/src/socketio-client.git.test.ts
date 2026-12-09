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

const git = vi.hoisted(() => ({
  check: vi.fn(),
  init: vi.fn(),
  status: vi.fn(),
  commit: vi.fn(),
  diff: vi.fn(),
  stage: vi.fn(),
  push: vi.fn(),
  prFallback: vi.fn(),
}));

vi.mock('./git-handler.js', () => ({ gitHandler: git }));

vi.mock('./worktree-handler.js', () => ({
  worktreeHandler: {
    add: vi.fn(),
    configureCoAuthor: vi.fn(),
    remove: vi.fn(),
    list: vi.fn(),
  },
}));

vi.mock('./checkpoint-handler.js', () => ({
  checkpointHandler: {
    preview: vi.fn(),
    revert: vi.fn(),
    prune: vi.fn(),
  },
}));

import { connectToServer } from './socketio-client.js';

function handler(event: string): (payload: Record<string, unknown>) => Promise<void> {
  const fn = fake.handlers.get(event);
  if (!fn) throw new Error(`${event} handler not registered`);
  return fn as (payload: Record<string, unknown>) => Promise<void>;
}

describe('socketio git 路由切管与事件接线（T-GDCB1/2）', () => {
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

  it('git:status 切管至 GitHandler 并透传 baseBranch', async () => {
    git.status.mockResolvedValue({ isClean: true, currentBranch: 'feat/x' });
    await handler('git:status')({ requestId: 'r1', path: '/repo', baseBranch: 'main' });
    expect(git.status).toHaveBeenCalledWith('/repo', 'main');
    expect(fake.socket.emit).toHaveBeenCalledWith('git:status:result', {
      requestId: 'r1',
      isClean: true,
      currentBranch: 'feat/x',
    });
  });

  it('git:commit 透传 stageAll 与 committer（缺省不造字段）', async () => {
    git.commit.mockResolvedValue({ success: true, commitHash: 'abc1234' });
    await handler('git:commit')({
      requestId: 'r2',
      path: '/repo',
      message: 'feat: x',
      stageAll: false,
      committer: { name: 'Alice', email: 'alice@example.com' },
    });
    expect(git.commit).toHaveBeenCalledWith('/repo', {
      message: 'feat: x',
      stageAll: false,
      committer: { name: 'Alice', email: 'alice@example.com' },
    });
    expect(fake.socket.emit).toHaveBeenCalledWith('git:commit:result', {
      requestId: 'r2',
      success: true,
      commitHash: 'abc1234',
    });
  });

  it('git:diff 分发并回执', async () => {
    git.diff.mockResolvedValue({ files: [], truncated: false, sizeBytes: 0 });
    await handler('git:diff')({
      requestId: 'r3',
      path: '/repo',
      scope: 'WORKING_TREE',
      filePath: 'a.ts',
      staged: true,
    });
    expect(git.diff).toHaveBeenCalledWith('/repo', {
      scope: 'WORKING_TREE',
      filePath: 'a.ts',
      staged: true,
    });
    expect(fake.socket.emit).toHaveBeenCalledWith('git:diff:result', {
      requestId: 'r3',
      files: [],
      truncated: false,
      sizeBytes: 0,
    });
  });

  it('git:stage / git:push / git:pr 分发与失败码回执', async () => {
    git.stage.mockResolvedValue({ success: true });
    git.push.mockResolvedValue({ success: false, code: 'NOTHING_TO_PUSH' });
    git.prFallback.mockResolvedValue({ success: false, existed: false, code: 'GH_UNAVAILABLE' });

    await handler('git:stage')({ requestId: 'r4', path: '/repo', paths: ['a.ts'], staged: true });
    await handler('git:push')({ requestId: 'r5', path: '/repo', setUpstream: true });
    await handler('git:pr')({ requestId: 'r6', path: '/repo', action: 'create', title: 't' });

    expect(git.stage).toHaveBeenCalledWith('/repo', ['a.ts'], true);
    expect(git.push).toHaveBeenCalledWith('/repo', { setUpstream: true });
    expect(git.prFallback).toHaveBeenCalledWith('/repo', { action: 'create', title: 't' });
    expect(fake.socket.emit).toHaveBeenCalledWith('git:push:result', {
      requestId: 'r5',
      success: false,
      code: 'NOTHING_TO_PUSH',
    });
    expect(fake.socket.emit).toHaveBeenCalledWith('git:pr:result', {
      requestId: 'r6',
      success: false,
      existed: false,
      code: 'GH_UNAVAILABLE',
    });
  });
});
