import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/session.js', () => ({
  Session: { findOne: vi.fn(), find: vi.fn(), findByIdAndUpdate: vi.fn() },
  normalizeSessionRuntimeKind: (runtimeKind?: string | null) =>
    runtimeKind === 'HOSTED_TOOL_LOOP' ? 'HOSTED_TOOL_LOOP' : 'ACP_CONTROLLER',
}));
vi.mock('../models/acp-message.js', () => ({
  AcpMessage: {
    findOne: vi.fn(),
    find: vi.fn(),
    updateOne: vi.fn(),
    updateMany: vi.fn(),
    create: vi.fn(),
  },
}));
vi.mock('../models/session-checkpoint.js', () => ({
  SessionCheckpoint: {
    create: vi.fn(),
    findOne: vi.fn(),
    find: vi.fn(),
    updateOne: vi.fn(),
  },
}));
vi.mock('./session.js', () => ({
  sessionService: {
    assertSessionWritable: vi.fn(),
    resume: vi.fn(),
  },
}));
vi.mock('./mcp-endpoint.js', () => ({
  mcpEndpointService: { reissueEndpoint: vi.fn() },
}));
vi.mock('./gateway-provider-assembly.js', () => ({
  gatewayProviderAssemblyService: { buildSpec: vi.fn() },
}));
vi.mock('../config/index.js', () => ({
  config: { providersSyncEnabled: false },
}));
vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));
vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn(async () => 1),
}));
vi.mock('./workspace-context.js', () => ({
  actorFilter: vi.fn(() => ({})),
}));

import { CheckpointService, CheckpointError } from './checkpoint-service.js';
import { Session } from '../models/session.js';
import { AcpMessage } from '../models/acp-message.js';
import { SessionCheckpoint } from '../models/session-checkpoint.js';
import { sessionService } from './session.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';

const oid = (id: string) => ({ toString: () => id });

function sessionDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: oid('sess-1'),
    controllerId: oid('ctrl-1'),
    userId: oid('user-1'),
    status: 'idling',
    cwd: '/repo',
    acpServerType: 'opencode',
    externalSessionId: 'ext_old',
    ...overrides,
  };
}

function checkpointDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: oid('cp-1'),
    sessionId: oid('sess-1'),
    turnMessageId: oid('msg-1'),
    turnSeq: 3,
    commitSha: 'commit',
    treeSha: 'tree',
    baseHeadSha: 'base',
    changedFilesCount: 2,
    partial: false,
    skippedPaths: [],
    isPreRevert: false,
    revertMode: null,
    undoneAt: null,
    createdAt: new Date('2026-12-08T00:00:00Z'),
    ...overrides,
  };
}

const lean = <T>(value: T) => ({ lean: vi.fn(async () => value) });

describe('CheckpointService（T-CKM/T-CKS）', () => {
  let service: CheckpointService;
  let redis: {
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
    eval: ReturnType<typeof vi.fn>;
    expire: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    service = new CheckpointService();
    redis = {
      get: vi.fn(async () => null),
      set: vi.fn(async () => 'OK'),
      del: vi.fn(async () => 1),
      eval: vi.fn(async () => 1),
      expire: vi.fn(async () => 1),
    };
    vi.mocked(getRedisClient).mockReturnValue(redis as never);
    vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined);
    vi.mocked(Session.find).mockReturnValue(lean([]) as never);
    vi.mocked(AcpMessage.updateOne).mockResolvedValue({ acknowledged: true } as never);
    vi.mocked(AcpMessage.findOne).mockReturnValue(lean(null) as never);
    vi.mocked(SessionCheckpoint.updateOne).mockResolvedValue({ modifiedCount: 1 } as never);
  });

  it('T-CKM1 recordCreated 首插：落库 + 回写 checkpointId + 二次发布含 checkpoint.id 信封', async () => {
    vi.mocked(SessionCheckpoint.create).mockResolvedValue(checkpointDoc() as never);

    const inserted = await service.recordCreated({
      sessionId: 'sess-1',
      checkpoint: {
        turnSeq: 3,
        commitSha: 'commit',
        treeSha: 'tree',
        baseHeadSha: 'base',
        changedFilesCount: 2,
        partial: false,
        turnMessageId: 'msg-1',
      },
    });

    expect(inserted).toBe(true);
    expect(SessionCheckpoint.create).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-1', turnSeq: 3, commitSha: 'commit', treeSha: 'tree' }),
    );
    const writeback = vi.mocked(AcpMessage.updateOne).mock.calls[0];
    expect(writeback[0]).toMatchObject({ _id: 'msg-1', sessionId: 'sess-1' });
    expect(String((writeback[1] as { $set: { checkpointId: unknown } }).$set.checkpointId)).toBe('cp-1');
    const createdEvent = vi.mocked(publish).mock.calls.find((call) => call[0] === 'session:checkpoint');
    expect(createdEvent).toBeTruthy();
    expect(createdEvent![1]).toMatchObject({
      sessionId: 'sess-1',
      event: 'created',
      checkpoint: { id: 'cp-1', turnSeq: 3 },
    });
  });

  it('T-CKM2 重复投递（唯一键冲突）幂等忽略：零回写、零二次发布', async () => {
    vi.mocked(SessionCheckpoint.create).mockRejectedValue(Object.assign(new Error('dup'), { code: 11000 }));

    const inserted = await service.recordCreated({
      sessionId: 'sess-1',
      checkpoint: { turnSeq: 3, commitSha: 'commit', treeSha: 'tree' },
    });

    expect(inserted).toBe(false);
    expect(AcpMessage.updateOne).not.toHaveBeenCalled();
    expect(vi.mocked(publish).mock.calls.some((call) => call[0] === 'session:checkpoint')).toBe(false);
  });

  it('T-CKM2b skippedPaths 平台展示截断至 100', async () => {
    vi.mocked(SessionCheckpoint.create).mockResolvedValue(checkpointDoc() as never);
    const skipped = Array.from({ length: 150 }, (_, index) => `f${index}`);
    await service.recordCreated({
      sessionId: 'sess-1',
      checkpoint: { turnSeq: 3, commitSha: 'commit', treeSha: 'tree', skippedPaths: skipped },
    });
    const arg = vi.mocked(SessionCheckpoint.create).mock.calls[0][0] as { skippedPaths: string[] };
    expect(arg.skippedPaths).toHaveLength(100);
  });

  it('T-CKS1 非 idling 拒绝（SESSION_NOT_IDLING）', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc({ status: 'running' })) as never);
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(lean(checkpointDoc()) as never);
    await expect(service.revert('sess-1', 'cp-1', 'CODE_ONLY', 'user-1')).rejects.toMatchObject({
      code: 'SESSION_NOT_IDLING',
      message: 'session is not idling',
    });
  });

  it('T-CKS1b 目标为 pre-revert 时不可回滚（checkpoint is not revertible）', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc()) as never);
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(
      lean(checkpointDoc({ isPreRevert: true })) as never,
    );
    await expect(service.revert('sess-1', 'cp-1', 'CODE_ONLY', 'user-1')).rejects.toMatchObject({
      message: 'checkpoint is not revertible',
    });
  });

  it('T-CKS1c Bot 会话非本人 → NOT_FOUND；HOSTED_TOOL_LOOP → BAD_USER_INPUT', async () => {
    vi.mocked(Session.findOne).mockReturnValue(
      lean(sessionDoc({ botId: oid('bot-1'), userId: oid('other-user') })) as never,
    );
    await expect(service.revert('sess-1', 'cp-1', 'CODE_ONLY', 'user-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Session not found',
    });

    vi.mocked(Session.findOne).mockReturnValue(
      lean(sessionDoc({ runtimeKind: 'HOSTED_TOOL_LOOP' })) as never,
    );
    await expect(service.revert('sess-1', 'cp-1', 'CODE_ONLY', 'user-1')).rejects.toMatchObject({
      code: 'BAD_USER_INPUT',
    });
  });

  it('T-CKS3 锁被占用 → REVERT_IN_PROGRESS', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc()) as never);
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(lean(checkpointDoc()) as never);
    redis.set.mockResolvedValueOnce(null);

    await expect(service.revert('sess-1', 'cp-1', 'CODE_ONLY', 'user-1')).rejects.toMatchObject({
      code: 'REVERT_IN_PROGRESS',
      message: 'revert in progress',
    });
  });

  it('T-CKS4 CODE_ONLY 黄金路径：revert RPC + pre-revert 落库 + notice + SSE(reverted)', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc()) as never);
    vi.mocked(SessionCheckpoint.findOne)
      .mockReturnValueOnce(lean(checkpointDoc()) as never);
    vi.mocked(AcpMessage.findOne).mockReturnValue(lean({ content: { content: { text: 'target prompt' } } }) as never);
    redis.get.mockResolvedValueOnce(
      JSON.stringify({
        success: true,
        preRevert: {
          turnSeq: 4,
          commitSha: 'pre-commit',
          treeSha: 'pre-tree',
          baseHeadSha: 'base',
          changedFilesCount: 1,
          partial: false,
        },
      }),
    );
    vi.mocked(SessionCheckpoint.create).mockResolvedValue({
      ...checkpointDoc({ _id: oid('pre-1'), isPreRevert: true, revertMode: 'CODE_ONLY' }),
      toObject() { return this; },
    } as never);
    vi.mocked(AcpMessage.create).mockResolvedValue({
      _id: oid('notice-1'),
      createdAt: new Date('2026-12-08T00:00:00Z'),
    } as never);

    const result = await service.revert('sess-1', 'cp-1', 'CODE_ONLY', 'user-1');

    expect(result).toEqual({
      success: true,
      preRevertCheckpointId: 'pre-1',
      restoredPromptText: 'target prompt',
      error: null,
    });
    const revertCommand = vi.mocked(publish).mock.calls.find((call) => call[0] === 'session:command');
    expect(revertCommand![1]).toMatchObject({
      type: 'git:checkpoint:revert',
      sessionId: 'sess-1',
      treeSha: 'tree',
      commitSha: 'commit',
    });
    expect(SessionCheckpoint.create).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-1', isPreRevert: true, revertMode: 'CODE_ONLY', turnSeq: 4 }),
    );
    expect(AcpMessage.create).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-1', direction: 'output', type: 'notice' }),
    );
    const revertedEvent = vi.mocked(publish).mock.calls.find(
      (call) => call[0] === 'session:checkpoint' && (call[1] as Record<string, unknown>).event === 'reverted',
    );
    expect(revertedEvent![1]).toMatchObject({ preRevertCheckpointId: 'pre-1' });
    // CODE_ONLY 不改消息标记
    expect(AcpMessage.updateMany).not.toHaveBeenCalled();
    // 锁释放
    expect(redis.eval).toHaveBeenCalled();
  });

  it('T-CKS4b revert RPC 失败：success=false + error 透传，不落 pre-revert', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc()) as never);
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(lean(checkpointDoc()) as never);
    vi.mocked(AcpMessage.findOne).mockReturnValue(lean(null) as never);
    vi.mocked(SessionCheckpoint.updateOne).mockResolvedValue({ modifiedCount: 1 } as never);
    redis.get.mockResolvedValueOnce(JSON.stringify({ success: false, error: 'disk error' }));

    const result = await service.revert('sess-1', 'cp-1', 'CODE_ONLY', 'user-1');
    expect(result).toMatchObject({ success: false, error: 'disk error', preRevertCheckpointId: null });
    expect(SessionCheckpoint.create).not.toHaveBeenCalled();
  });

  it('T-CKS4c 重建失败且兜底回退失败：不宣称已恢复、不 resume', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc()) as never);
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(lean(checkpointDoc()) as never);
    vi.mocked(AcpMessage.findOne).mockReturnValue(
      lean({ content: { content: { text: 'target' } }, createdAt: new Date('2026-12-08T00:00:00Z') }) as never,
    );
    vi.mocked(AcpMessage.find).mockReturnValue({
      sort: () => ({ lean: async () => [] }),
    } as never);
    redis.get
      .mockResolvedValueOnce(JSON.stringify({
        success: true,
        preRevert: { turnSeq: 5, commitSha: 'pre-c', treeSha: 'pre-t', baseHeadSha: 'base' },
      }))
      .mockResolvedValueOnce(JSON.stringify({ success: false, error: 'spawn failed' }))
      .mockResolvedValueOnce(JSON.stringify({ success: false, error: 'restore failed' }));
    vi.mocked(SessionCheckpoint.create).mockResolvedValue({
      ...checkpointDoc({ _id: oid('pre-2'), isPreRevert: true, revertMode: 'CODE_AND_CONVERSATION' }),
      toObject() { return this; },
    } as never);
    vi.mocked(AcpMessage.updateMany).mockResolvedValue({ modifiedCount: 1 } as never);
    vi.mocked(AcpMessage.create).mockResolvedValue({ _id: oid('n1'), createdAt: new Date() } as never);

    const result = await service.revert('sess-1', 'cp-1', 'CODE_AND_CONVERSATION', 'user-1');
    expect(result.success).toBe(false);
    expect(result.error).toBe('代码回退失败，请手动检查运行目录后再恢复会话');
    expect(String(result.error)).not.toContain('已回退');
    expect(sessionService.resume).not.toHaveBeenCalled();
    expect(AcpMessage.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'sess-1' }),
      { $set: { reverted: false } },
    );
    const failedEvent = vi.mocked(publish).mock.calls.find(
      (call) => call[0] === 'session:checkpoint' && (call[1] as Record<string, unknown>).event === 'rebuild-failed',
    );
    expect(failedEvent![1]).toMatchObject({ error: '代码回退失败，请手动检查运行目录后再恢复会话' });
  });

  it('T-CKS4d CODE_AND_CONVERSATION 目标轮次消息缺失：拒绝且不全会话折叠', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc()) as never);
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(
      lean(checkpointDoc({ turnMessageId: null })) as never,
    );
    await expect(
      service.revert('sess-1', 'cp-1', 'CODE_AND_CONVERSATION', 'user-1'),
    ).rejects.toMatchObject({ code: 'BAD_USER_INPUT', message: 'checkpoint has no turn message' });
    expect(AcpMessage.updateMany).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalledWith(
      'session:command',
      expect.objectContaining({ type: 'git:checkpoint:revert' }),
    );
  });

  it('T-CKS6c undo 复用 G4：共享仓库其他活跃会话存在时拒绝且不下发还原 RPC', async () => {
    vi.mocked(Session.findOne).mockReturnValue(
      lean(sessionDoc({ cwd: '/repo/packages/foo', worktreePath: null })) as never,
    );
    vi.mocked(Session.find).mockReturnValue(
      lean([sessionDoc({ _id: oid('sess-2'), cwd: '/repo/packages/bar', worktreePath: null })]) as never,
    );
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(
      lean(checkpointDoc({ isPreRevert: true, revertMode: 'CODE_ONLY' })) as never,
    );
    redis.get.mockResolvedValue('/repo');

    await expect(service.undo('sess-1', 'pre-1', 'user-1')).rejects.toMatchObject({
      code: 'REVERT_BLOCKED_SHARED_PATH',
      message: 'workspace is shared by other active sessions',
    });
    expect(publish).not.toHaveBeenCalledWith(
      'session:command',
      expect.objectContaining({ type: 'git:checkpoint:revert' }),
    );
  });

  it('T-CKS6 undo 校验：CODE_AND_CONVERSATION → UNDO_NOT_SUPPORTED；已消费 → checkpoint not found；非 pre-revert → not revertible', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc()) as never);

    vi.mocked(SessionCheckpoint.findOne).mockReturnValueOnce(
      lean(checkpointDoc({ isPreRevert: true, revertMode: 'CODE_AND_CONVERSATION' })) as never,
    );
    await expect(service.undo('sess-1', 'pre-1', 'user-1')).rejects.toMatchObject({
      code: 'UNDO_NOT_SUPPORTED',
      message: 'undo is only available for code-only revert',
    });

    vi.mocked(SessionCheckpoint.findOne).mockReturnValueOnce(
      lean(checkpointDoc({ isPreRevert: true, revertMode: 'CODE_ONLY', undoneAt: new Date() })) as never,
    );
    await expect(service.undo('sess-1', 'pre-1', 'user-1')).rejects.toMatchObject({
      message: 'checkpoint not found',
    });

    vi.mocked(SessionCheckpoint.findOne).mockReturnValueOnce(lean(null) as never);
    await expect(service.undo('sess-1', 'pre-1', 'user-1')).rejects.toMatchObject({
      message: 'checkpoint is not revertible',
    });
  });

  it('T-CKS6b undo 成功：skipPreRevert=true、undoneAt 置位、SSE(undone)', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc()) as never);
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(
      lean(checkpointDoc({ isPreRevert: true, revertMode: 'CODE_ONLY' })) as never,
    );
    redis.get.mockResolvedValueOnce(JSON.stringify({ success: true }));
    vi.mocked(AcpMessage.create).mockResolvedValue({ _id: oid('n1'), createdAt: new Date() } as never);

    await expect(service.undo('sess-1', 'pre-1', 'user-1')).resolves.toBe(true);
    const revertCommand = vi.mocked(publish).mock.calls.find((call) => call[0] === 'session:command');
    expect(revertCommand![1]).toMatchObject({ type: 'git:checkpoint:revert', skipPreRevert: true, treeSha: 'tree' });
    const undoUpdate = vi.mocked(SessionCheckpoint.updateOne).mock.calls[0];
    expect(undoUpdate[0]).toMatchObject({ sessionId: 'sess-1', undoneAt: null });
    expect((undoUpdate[1] as { $set: { undoneAt: Date } }).$set.undoneAt).toBeInstanceOf(Date);
    const undone = vi.mocked(publish).mock.calls.find(
      (call) => call[0] === 'session:checkpoint' && (call[1] as Record<string, unknown>).event === 'undone',
    );
    expect(undone).toBeTruthy();
  });

  it('T-CKS7 预览不可用统一 CHECKPOINT_PREVIEW_UNAVAILABLE', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc()) as never);
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(lean(checkpointDoc()) as never);
    // 30 次轮询全部 miss（这里用 fake timers 会影响其它用例；改用失败回执变体）
    redis.get.mockResolvedValueOnce(JSON.stringify({ success: false, error: 'offline' }));

    await expect(service.preview('sess-1', 'cp-1', 'user-1')).rejects.toMatchObject({
      code: 'CHECKPOINT_PREVIEW_UNAVAILABLE',
      message: 'checkpoint preview unavailable',
    });
  });

  it('T-CKS2 G4 topLevel 通道：兄弟子目录同仓库根拦截', async () => {
    vi.mocked(Session.findOne).mockReturnValue(
      lean(sessionDoc({ cwd: '/repo/packages/foo', worktreePath: null })) as never,
    );
    vi.mocked(Session.find).mockReturnValue(
      lean([sessionDoc({ _id: oid('sess-2'), cwd: '/repo/packages/bar', worktreePath: null })]) as never,
    );
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(lean(checkpointDoc()) as never);
    // git:root memo 命中同一 top-level（前缀不重叠）
    redis.get.mockResolvedValue('/repo');

    await expect(service.revert('sess-1', 'cp-1', 'CODE_ONLY', 'user-1')).rejects.toMatchObject({
      code: 'REVERT_BLOCKED_SHARED_PATH',
      message: 'workspace is shared by other active sessions',
    });
    expect(publish).not.toHaveBeenCalledWith('session:command', expect.objectContaining({ type: 'git:checkpoint:revert' }));
  });

  it('T-CKS8 CheckpointError 携带 code/message（错误码契约）', () => {
    const err = new CheckpointError('workspace is shared by other active sessions', 'REVERT_BLOCKED_SHARED_PATH');
    expect(err.code).toBe('REVERT_BLOCKED_SHARED_PATH');
    expect(err.message).toBe('workspace is shared by other active sessions');
  });
});
