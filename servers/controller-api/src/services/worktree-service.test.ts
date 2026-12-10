import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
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

import { WorktreeService } from './worktree-service.js';
import { getRedisClient } from '../middleware/redis.js';
import { Controller } from '../models/controller.js';
import { sessionService } from './session.js';

function createMockSocket() {
  return { emit: vi.fn() };
}

function createMockIO() {
  return {
    sockets: {
      sockets: new Map<string, ReturnType<typeof createMockSocket>>(),
    },
  };
}

describe('WorktreeService', () => {
  let mockSocket: ReturnType<typeof createMockSocket>;
  let mockIO: ReturnType<typeof createMockIO>;
  let mockRedisClient: { set: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();

    mockSocket = createMockSocket();
    mockIO = createMockIO();
    mockIO.sockets.sockets.set('socket-123', mockSocket);

    mockRedisClient = {
      set: vi.fn().mockResolvedValue('OK'),
    };
    vi.mocked(getRedisClient).mockReturnValue(mockRedisClient as never);
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: 'ctrl-1',
        keyId: { toString: () => 'key-1' },
      }),
    } as never);
    vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-123');
  });

  describe('start', () => {
    it('should store IO reference', () => {
      const service = new WorktreeService();
      service.start(mockIO as never);
      expect((service as any).io).toBe(mockIO);
    });
  });

  describe('handleAdd', () => {
    it('should emit git:worktree:add to controller socket', async () => {
      const service = new WorktreeService();
      service.start(mockIO as never);

      await service.handleAdd('req-1', 'ctrl-1', '/repo', '/wt', 'feat/branch');

      expect(mockSocket.emit).toHaveBeenCalledWith('git:worktree:add', {
        requestId: 'req-1',
        repoPath: '/repo',
        worktreePath: '/wt',
        branch: 'feat/branch',
        _meta: {},
      });
    });

    it('should pass committer through to controller socket', async () => {
      const service = new WorktreeService();
      service.start(mockIO as never);

      const committer = { name: 'Deliay', email: 'admin@remiliascarlet.com' };
      await service.handleAdd('req-1', 'ctrl-1', '/repo', '/wt', 'feat/branch', committer);

      expect(mockSocket.emit).toHaveBeenCalledWith('git:worktree:add', {
        requestId: 'req-1',
        repoPath: '/repo',
        worktreePath: '/wt',
        branch: 'feat/branch',
        committer,
        _meta: {},
      });
    });

    it('T-CB-C2: should pass committer co-author fields through to controller socket', async () => {
      const service = new WorktreeService();
      service.start(mockIO as never);

      const committer = {
        name: 'Deliay',
        email: 'admin@remiliascarlet.com',
        coAuthorName: 'zag-bot[bot]',
        coAuthorEmail: '123456+zag-bot[bot]@users.noreply.github.com',
      };
      await service.handleAdd('req-1', 'ctrl-1', '/repo', '/wt', 'feat/branch', committer);

      expect(mockSocket.emit).toHaveBeenCalledWith('git:worktree:add', {
        requestId: 'req-1',
        repoPath: '/repo',
        worktreePath: '/wt',
        branch: 'feat/branch',
        committer,
        _meta: {},
      });
    });

    it('T-CB-C3: should emit existing-worktree co-author sync to controller socket', async () => {
      const service = new WorktreeService();
      service.start(mockIO as never);

      const coAuthor = {
        name: 'zag-bot[bot]',
        email: '123456+zag-bot[bot]@users.noreply.github.com',
      };
      await service.handleCoAuthor('req-2', 'ctrl-1', '/wt', coAuthor);

      expect(mockSocket.emit).toHaveBeenCalledWith('git:worktree:coauthor', {
        requestId: 'req-2',
        worktreePath: '/wt',
        coAuthor,
        _meta: {},
      });
    });

    it('T-CB-C4: should omit coAuthor when clearing existing-worktree co-author', async () => {
      const service = new WorktreeService();
      service.start(mockIO as never);

      await service.handleCoAuthor('req-3', 'ctrl-1', '/wt');

      const payload = vi.mocked(mockSocket.emit).mock.calls[0][1] as Record<string, unknown>;
      expect(payload).toMatchObject({ requestId: 'req-3', worktreePath: '/wt' });
      expect(payload).not.toHaveProperty('coAuthor');
    });

    it('should omit committer key when committer is undefined', async () => {
      const service = new WorktreeService();
      service.start(mockIO as never);

      await service.handleAdd('req-1', 'ctrl-1', '/repo', '/wt', 'feat/branch', undefined);

      const payload = vi.mocked(mockSocket.emit).mock.calls[0][1] as Record<string, unknown>;
      expect(payload).not.toHaveProperty('committer');
    });
  });

  describe('handleRemove', () => {
    it('should emit git:worktree:remove to controller socket', async () => {
      const service = new WorktreeService();
      service.start(mockIO as never);

      await service.handleRemove('req-1', 'ctrl-1', '/repo', '/wt');

      expect(mockSocket.emit).toHaveBeenCalledWith('git:worktree:remove', {
        requestId: 'req-1',
        repoPath: '/repo',
        worktreePath: '/wt',
        _meta: {},
      });
    });
  });

  describe('handleStatus', () => {
    it('should emit git:status to controller socket', async () => {
      const service = new WorktreeService();
      service.start(mockIO as never);

      await service.handleStatus('req-1', 'ctrl-1', '/wt');

      expect(mockSocket.emit).toHaveBeenCalledWith('git:status', {
        requestId: 'req-1',
        path: '/wt',
        _meta: {},
      });
    });
  });

  describe('handleCommit', () => {
    it('should emit git:commit to controller socket', async () => {
      const service = new WorktreeService();
      service.start(mockIO as never);

      await service.handleCommit('req-1', 'ctrl-1', '/wt', 'feat: msg');

      expect(mockSocket.emit).toHaveBeenCalledWith('git:commit', {
        requestId: 'req-1',
        path: '/wt',
        message: 'feat: msg',
        _meta: {},
      });
    });
  });

  describe('handleAddResult', () => {
    it('should store result in Redis with TTL 60', async () => {
      const service = new WorktreeService();
      const result = { success: true, worktreePath: '/wt', branch: 'feat' };

      await service.handleAddResult('req-1', result);

      expect(mockRedisClient.set).toHaveBeenCalledWith(
        'git:worktree:add:req-1',
        JSON.stringify(result),
        'EX',
        60,
      );
    });
  });

  describe('handleRemoveResult', () => {
    it('should store result in Redis with TTL 60', async () => {
      const service = new WorktreeService();
      await service.handleRemoveResult('req-1', { success: true });
      expect(mockRedisClient.set).toHaveBeenCalledWith(
        'git:worktree:remove:req-1',
        JSON.stringify({ success: true }),
        'EX',
        60,
      );
    });
  });

  describe('handleStatusResult', () => {
    it('should store result in Redis with TTL 60', async () => {
      const service = new WorktreeService();
      await service.handleStatusResult('req-1', { isClean: true });
      expect(mockRedisClient.set).toHaveBeenCalledWith(
        'git:status:req-1',
        JSON.stringify({ isClean: true }),
        'EX',
        60,
      );
    });
  });

  describe('handleCommitResult', () => {
    it('should store result in Redis with TTL 60', async () => {
      const service = new WorktreeService();
      await service.handleCommitResult('req-1', { success: true, commitHash: 'abc' });
      expect(mockRedisClient.set).toHaveBeenCalledWith(
        'git:commit:req-1',
        JSON.stringify({ success: true, commitHash: 'abc' }),
        'EX',
        60,
      );
    });
  });
});
describe('WorktreeService 轮次快照 RPC（T-CKC3）', () => {
  let socket: ReturnType<typeof createMockSocket>;
  let io: ReturnType<typeof createMockIO>;
  let redis: { set: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    socket = createMockSocket();
    io = createMockIO();
    io.sockets.sockets.set('socket-123', socket);
    redis = { set: vi.fn().mockResolvedValue('OK') };
    vi.mocked(getRedisClient).mockReturnValue(redis as never);
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', keyId: { toString: () => 'key-1' } }),
    } as never);
    vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-123');
  });

  it('三个 handler 下发至控制器并原样附带 requestId', async () => {
    const service = new WorktreeService();
    service.start(io as never);

    await service.handleCheckpointPreview('req-1', 'ctrl-1', {
      sessionId: 'sess-1',
      path: '/repo',
      treeSha: 'tree',
      commitSha: 'commit',
      baseHeadSha: 'base',
    });
    await service.handleCheckpointRevert('req-2', 'ctrl-1', {
      sessionId: 'sess-1',
      path: '/repo',
      treeSha: 'tree',
      commitSha: 'commit',
      skipPreRevert: true,
    });
    await service.handleCheckpointPrune('req-3', 'ctrl-1', {
      sessionId: 'sess-1',
      path: '/repo',
      keep: 0,
      preserveTurnSeqs: [2],
    });

    expect(socket.emit).toHaveBeenCalledWith(
      'git:checkpoint:preview',
      expect.objectContaining({ requestId: 'req-1', treeSha: 'tree', commitSha: 'commit', baseHeadSha: 'base' }),
    );
    expect(socket.emit).toHaveBeenCalledWith(
      'git:checkpoint:revert',
      expect.objectContaining({ requestId: 'req-2', skipPreRevert: true }),
    );
    expect(socket.emit).toHaveBeenCalledWith(
      'git:checkpoint:prune',
      expect.objectContaining({ requestId: 'req-3', keep: 0, preserveTurnSeqs: [2] }),
    );
  });

  it('三个 result 写 Redis 结果键（EX 60）', async () => {
    const service = new WorktreeService();
    await service.handleCheckpointPreviewResult('req-1', { success: true });
    await service.handleCheckpointRevertResult('req-2', { success: true });
    await service.handleCheckpointPruneResult('req-3', { success: true, prunedCount: 1 });

    expect(redis.set).toHaveBeenCalledWith('git:checkpoint:preview:req-1', expect.any(String), 'EX', 60);
    expect(redis.set).toHaveBeenCalledWith('git:checkpoint:revert:req-2', expect.any(String), 'EX', 60);
    expect(redis.set).toHaveBeenCalledWith('git:checkpoint:prune:req-3', expect.any(String), 'EX', 60);
  });
});

describe('WorktreeService Git 变更/交付命令族（T-GDCC）', () => {
  let socket: ReturnType<typeof createMockSocket>;
  let io: ReturnType<typeof createMockIO>;
  let redis: { set: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    socket = createMockSocket();
    io = createMockIO();
    io.sockets.sockets.set('socket-123', socket);
    redis = { set: vi.fn().mockResolvedValue('OK') };
    vi.mocked(getRedisClient).mockReturnValue(redis as never);
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ _id: 'ctrl-1', keyId: { toString: () => 'key-1' } }),
    } as never);
    vi.mocked(sessionService.getSocketId).mockResolvedValue('socket-123');
  });

  it('四新 handler 下发控制器载荷逐字（additive status/commit 透传）', async () => {
    const service = new WorktreeService();
    service.start(io as never);

    await service.handleDiff('req-1', 'ctrl-1', {
      path: '/wt',
      scope: 'WORKING_TREE',
      filePath: 'a.ts',
      staged: true,
      fromRef: 'sha1',
      toRef: null,
    });
    await service.handleStage('req-2', 'ctrl-1', { path: '/wt', paths: ['a.ts'], staged: false });
    await service.handlePush('req-3', 'ctrl-1', { path: '/wt', setUpstream: true });
    await service.handlePr('req-4', 'ctrl-1', {
      path: '/wt',
      action: 'create',
      title: 'feat: x',
      body: 'body',
      baseBranch: 'main',
      draft: true,
    });

    expect(socket.emit).toHaveBeenCalledWith('git:diff', expect.objectContaining({
      requestId: 'req-1',
      path: '/wt',
      scope: 'WORKING_TREE',
      filePath: 'a.ts',
      staged: true,
      fromRef: 'sha1',
      toRef: null,
    }));
    expect(socket.emit).toHaveBeenCalledWith('git:stage', expect.objectContaining({
      requestId: 'req-2',
      path: '/wt',
      paths: ['a.ts'],
      staged: false,
    }));
    expect(socket.emit).toHaveBeenCalledWith('git:push', expect.objectContaining({
      requestId: 'req-3',
      path: '/wt',
      setUpstream: true,
    }));
    expect(socket.emit).toHaveBeenCalledWith('git:pr', expect.objectContaining({
      requestId: 'req-4',
      path: '/wt',
      action: 'create',
      title: 'feat: x',
      body: 'body',
      baseBranch: 'main',
      draft: true,
    }));
  });

  it('git:status/git:commit 载荷透传 baseBranch/stageAll/committer（无 force 字段）', async () => {
    const service = new WorktreeService();
    service.start(io as never);

    await service.handleStatus('req-1', 'ctrl-1', '/wt', 'main');
    await service.handleCommit('req-2', 'ctrl-1', '/wt', 'feat: x', {
      stageAll: false,
      committer: { name: 'Alice', email: 'alice@example.com' },
    });

    expect(socket.emit).toHaveBeenCalledWith('git:status', expect.objectContaining({
      requestId: 'req-1',
      path: '/wt',
      baseBranch: 'main',
    }));
    expect(socket.emit).toHaveBeenCalledWith('git:commit', expect.objectContaining({
      requestId: 'req-2',
      path: '/wt',
      message: 'feat: x',
      stageAll: false,
      committer: { name: 'Alice', email: 'alice@example.com' },
    }));
    const pushPayloads = vi.mocked(socket.emit).mock.calls.map((call) => call[1]);
    expect(JSON.stringify(pushPayloads)).not.toContain('force');
  });

  it('四新 result 写 Redis 结果键（EX 60）', async () => {
    const service = new WorktreeService();
    await service.handleDiffResult('req-1', { files: [] });
    await service.handleStageResult('req-2', { success: true });
    await service.handlePushResult('req-3', { success: true });
    await service.handlePrResult('req-4', { success: true, existed: false });

    expect(redis.set).toHaveBeenCalledWith('git:diff:req-1', expect.any(String), 'EX', 60);
    expect(redis.set).toHaveBeenCalledWith('git:stage:req-2', expect.any(String), 'EX', 60);
    expect(redis.set).toHaveBeenCalledWith('git:push:req-3', expect.any(String), 'EX', 60);
    expect(redis.set).toHaveBeenCalledWith('git:pr:req-4', expect.any(String), 'EX', 60);
  });
});
