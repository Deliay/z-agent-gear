import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'path';

vi.mock('../models/session-review.js', () => ({
  SessionReview: {},
}));

vi.mock('../models/mcp-server.js', () => ({
  McpServer: {
    findOneAndUpdate: vi.fn(async () => ({ _id: { toString: () => 'preview-tools-id' } })),
    findOne: vi.fn(),
  },
}));

vi.mock('../models/session.js', () => ({
  Session: {
    findOne: vi.fn(),
  },
}));

vi.mock('./session-review-service.js', () => ({
  sessionReviewService: {
    createForMcp: vi.fn(),
    waitForResolution: vi.fn(),
    findById: vi.fn(),
    cancelPendingReview: vi.fn(),
    settleRegisteredWaiter: vi.fn(),
  },
  getMcpReviewTimeoutMs: vi.fn(() => 1_800_000),
}));

vi.mock('./workspace-context.js', () => ({
  actorFilter: vi.fn(() => ({ userId: 'user-1' })),
}));

import {
  handleSessionPreviewToolRequest,
  ensureSessionPreviewToolsServer,
  resolveReviewFiles,
  SESSION_PREVIEW_TOOLS_SERVER_NAME,
  SESSION_PREVIEW_TOOL_DEFINITIONS,
} from './session-preview-tools.js';
import { sessionReviewService } from './session-review-service.js';
import { resetReviewRequestRegistryForTest } from './session-review-request-registry.js';
import { Session } from '../models/session.js';
import { McpServer } from '../models/mcp-server.js';

const caller = { userId: 'user-1', sessionId: 'sess-1' };

function sessionDoc(root = '/ws/project') {
  return {
    _id: 'sess-1',
    controllerId: 'ctrl-1',
    worktreePath: null,
    cwd: root,
  };
}

describe('session-preview-tools', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetReviewRequestRegistryForTest();
    vi.mocked(sessionReviewService.findById).mockResolvedValue(null);
    vi.mocked(sessionReviewService.cancelPendingReview).mockResolvedValue(null);
  });

  it('T-SPT1 initialize / tools/list：唯一工具 review，schema 与提案一致', async () => {
    const init = await handleSessionPreviewToolRequest(caller, { method: 'initialize' });
    expect(init.result).toMatchObject({ serverInfo: { name: SESSION_PREVIEW_TOOLS_SERVER_NAME } });

    const list = await handleSessionPreviewToolRequest(caller, { method: 'tools/list' });
    const tools = (list.result as { tools: typeof SESSION_PREVIEW_TOOL_DEFINITIONS }).tools;
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe('review');
    expect(tools[0].inputSchema).toMatchObject({
      type: 'object',
      required: ['files'],
      properties: {
        files: { type: 'array', minItems: 1, maxItems: 50 },
        summary: { type: 'string' },
      },
    });
  });

  it('T-SPT2 review 归属校验：非本会话/非本人拒绝 UNAVAILABLE', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);

    const outcome = await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['a.ts'] } },
    });

    expect(outcome.error).toEqual({ code: 'UNAVAILABLE', message: 'Session not found' });
    expect(sessionReviewService.createForMcp).not.toHaveBeenCalled();
  });

  it('T-SPT2b review 归属校验：同工作区非本人 Bot 会话拒绝 UNAVAILABLE', async () => {
    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ ...sessionDoc(), botId: 'bot-1', userId: 'other-user' }),
    } as never);

    const outcome = await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['a.ts'] } },
    });

    expect(outcome.error).toEqual({ code: 'UNAVAILABLE', message: 'Session not found' });
    expect(sessionReviewService.createForMcp).not.toHaveBeenCalled();
  });

  it('T-SPT3 文件解析：相对→会话根 resolve；越界剔除标注 skipped；去重；>50 拒绝', () => {
    const root = '/ws/project';
    const ok = resolveReviewFiles(root, ['src/a.ts', '../evil.ts', '/etc/passwd', 'src/a.ts', '']);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.value.files).toEqual([
        { path: 'src/a.ts', absPath: path.join(root, 'src/a.ts') },
      ]);
      expect(ok.value.skipped).toEqual(['../evil.ts', '/etc/passwd', '']);
    }

    const many = Array.from({ length: 51 }, (_, i) => `f${i}.ts`);
    const tooMany = resolveReviewFiles(root, many);
    expect(tooMany.ok).toBe(false);
    if (!tooMany.ok) expect(tooMany.message).toBe('too many files (max 50)');

    expect(resolveReviewFiles(root, []).ok).toBe(false);
  });

  it('T-SPT4 通过/驳回/评论回包：{file_reviews, comment, status: Approve/Reject/Comment}', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    vi.mocked(sessionReviewService.createForMcp).mockResolvedValue({ id: 'rev-1', status: 'PENDING' });
    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'resolved',
      review: {
        id: 'rev-1',
        status: 'APPROVED',
        fileReviews: { 'src/a.ts': [{ id: 'c1', body: 'fix' }] },
        comment: 'ok',
      },
    });

    const outcome = await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'], summary: 'check' } },
    });

    const text = (outcome.result as { content: Array<{ text: string }> }).content[0].text;
    expect(JSON.parse(text)).toEqual({
      file_reviews: { 'src/a.ts': [{ id: 'c1', body: 'fix' }] },
      comment: 'ok',
      status: 'Approve',
    });
    expect(sessionReviewService.createForMcp).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      sessionId: 'sess-1',
      files: [{ path: 'src/a.ts', absPath: '/ws/project/src/a.ts' }],
      summary: 'check',
    }));

    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'resolved',
      review: { id: 'rev-1', status: 'REJECTED', fileReviews: {}, comment: 'no' },
    });
    const rejected = await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });
    expect(JSON.parse((rejected.result as { content: Array<{ text: string }> }).content[0].text).status).toBe('Reject');
  });

  it('T-SPT5 取消回包：{cancelled:true, reason:timeout/session_closed}（isError=false）', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    vi.mocked(sessionReviewService.createForMcp).mockResolvedValue({ id: 'rev-1', status: 'PENDING' });
    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'cancelled',
      reason: 'timeout',
    });

    const outcome = await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });

    expect(outcome.error).toBeUndefined();
    const text = (outcome.result as { content: Array<{ text: string }> }).content[0].text;
    expect(JSON.parse(text)).toEqual({ cancelled: true, reason: 'timeout' });
  });

  it('T-RXP8 用户取消回包：{cancelled:true, reason:user_cancelled}（isError 缺省 false）', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    vi.mocked(sessionReviewService.createForMcp).mockResolvedValue({ id: 'rev-1', status: 'PENDING' });
    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'cancelled',
      reason: 'user_cancelled',
    });

    const outcome = await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });

    expect(outcome.error).toBeUndefined();
    expect((outcome.result as { isError?: boolean }).isError).toBeUndefined();
    const text = (outcome.result as { content: Array<{ text: string }> }).content[0].text;
    expect(JSON.parse(text)).toEqual({ cancelled: true, reason: 'user_cancelled' });

    // 会话关闭原因不回归
    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'cancelled',
      reason: 'session_closed',
    });
    const closed = await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });
    expect(JSON.parse((closed.result as { content: Array<{ text: string }> }).content[0].text)).toEqual({
      cancelled: true,
      reason: 'session_closed',
    });
  });

  it('T-SPT6 装配：ensureSessionPreviewToolsServer 幂等 upsert（platform transport、唯一工具 review）', async () => {
    const id = await ensureSessionPreviewToolsServer('user-1');
    expect(id).toBe('preview-tools-id');
    expect(McpServer.findOneAndUpdate).toHaveBeenCalledWith(
      { userId: 'user-1', name: SESSION_PREVIEW_TOOLS_SERVER_NAME },
      {
        $setOnInsert: expect.objectContaining({
          transport: 'platform',
          source: 'platform',
          enabled: true,
          tools: [{ name: 'review', description: expect.any(String) }],
        }),
      },
      { upsert: true, returnDocument: 'after' },
    );
  });

  it('T-SPT7 MCP 创建继承会话 tenantId：团队工作区不被 tenant-scope 回退成 userId', async () => {
    vi.mocked(Session.findOne).mockReturnValue({
      lean: vi.fn().mockResolvedValue({ ...sessionDoc(), tenantId: 'team-tenant-1' }),
    } as never);
    vi.mocked(sessionReviewService.createForMcp).mockResolvedValue({ id: 'rev-1', status: 'PENDING' });
    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'resolved',
      review: { id: 'rev-1', status: 'APPROVED', fileReviews: {}, comment: null },
    });

    await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });

    expect(sessionReviewService.createForMcp).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', tenantId: 'team-tenant-1' }),
    );
  });

  it('T-RLH19 空有效集合拒绝：INVALID_PARAMS + no valid files/skipped，零创建/零等待', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);

    const outcome = await handleSessionPreviewToolRequest(caller, {
      id: 70001,
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['../outside.ts', '   '] } },
    });

    expect(outcome.error?.code).toBe('INVALID_PARAMS');
    expect(outcome.error?.message).toContain('no valid files');
    expect(outcome.error?.message).toContain('skipped 2');
    expect(sessionReviewService.createForMcp).not.toHaveBeenCalled();
    expect(sessionReviewService.waitForResolution).not.toHaveBeenCalled();
  });

  it('T-RLH20 部分无效：正常创建并回带 skipped', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    vi.mocked(sessionReviewService.createForMcp).mockResolvedValue({ id: 'rev-1', status: 'PENDING' });
    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'resolved',
      review: { id: 'rev-1', status: 'APPROVED', fileReviews: {}, comment: null },
    });

    const outcome = await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts', '../x'] } },
    });

    const text = (outcome.result as { content: Array<{ text: string }> }).content[0].text;
    expect(JSON.parse(text).skipped).toEqual(['../x']);
    expect(sessionReviewService.createForMcp).toHaveBeenCalledWith(
      expect.objectContaining({ files: [{ path: 'src/a.ts', absPath: '/ws/project/src/a.ts' }] }),
    );
  });

  it('T-RLH21 去重 / 上限：重复路径只保留一个；51 个拒绝', async () => {
    const deduped = resolveReviewFiles('/ws/project', ['src/a.ts', './src/a.ts', 'src/a.ts']);
    expect(deduped.ok).toBe(true);
    if (deduped.ok) expect(deduped.value.files.map((file) => file.path)).toEqual(['src/a.ts']);

    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    const many = Array.from({ length: 51 }, (_, index) => `src/f${index}.ts`);
    const outcome = await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: many } },
    });
    expect(outcome.error?.code).toBe('INVALID_PARAMS');
    expect(outcome.error?.message).toBe('too many files (max 50)');
    expect(sessionReviewService.createForMcp).not.toHaveBeenCalled();
  });

  it('T-RLH22 登记后取消：通知命中 entry 且有 reviewId → CAS generation_cancelled 并唤醒', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    vi.mocked(sessionReviewService.createForMcp).mockResolvedValue({ id: 'rev-1', status: 'PENDING' });
    let releaseWait: (value: unknown) => void = () => undefined;
    vi.mocked(sessionReviewService.waitForResolution).mockReturnValue(
      new Promise((resolve) => {
        releaseWait = resolve as (value: unknown) => void;
      }) as never,
    );
    vi.mocked(sessionReviewService.cancelPendingReview).mockResolvedValue({ status: 'CANCELLED' });

    const call = handleSessionPreviewToolRequest(caller, {
      id: 90001,
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    const notification = await handleSessionPreviewToolRequest(caller, {
      method: 'notifications/cancelled',
      params: { requestId: 90001 },
    });
    expect(notification.result).toEqual({});
    expect(sessionReviewService.cancelPendingReview).toHaveBeenCalledWith(
      'rev-1',
      'generation_cancelled',
      { sessionId: 'sess-1', source: 'mcp' },
    );

    releaseWait({ kind: 'cancelled', reason: 'generation_cancelled' });
    const outcome = await call;
    const text = (outcome.result as { content: Array<{ text: string }> }).content[0].text;
    expect(JSON.parse(text)).toEqual({ cancelled: true, reason: 'generation_cancelled' });
  });

  it('T-RLH23 创建前取消（tombstone）：创建完成即收敛，不进入等待', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    let releaseCreate: (value: unknown) => void = () => undefined;
    vi.mocked(sessionReviewService.createForMcp).mockReturnValue(
      new Promise((resolve) => {
        releaseCreate = resolve as (value: unknown) => void;
      }) as never,
    );
    vi.mocked(sessionReviewService.cancelPendingReview).mockResolvedValue({ status: 'CANCELLED' });
    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'cancelled',
      reason: 'generation_cancelled',
    });

    const call = handleSessionPreviewToolRequest(caller, {
      id: 80001,
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 创建尚未完成：entry 已存在但无 reviewId，通知只打 tombstone
    await handleSessionPreviewToolRequest(caller, {
      method: 'notifications/cancelled',
      params: { requestId: 80001 },
    });
    expect(sessionReviewService.cancelPendingReview).not.toHaveBeenCalled();

    releaseCreate({ id: 'rev-1', status: 'PENDING' });
    const outcome = await call;

    expect(sessionReviewService.cancelPendingReview).toHaveBeenCalledWith(
      'rev-1',
      'generation_cancelled',
      { sessionId: 'sess-1', source: 'mcp' },
    );
    const text = (outcome.result as { content: Array<{ text: string }> }).content[0].text;
    expect(JSON.parse(text)).toEqual({ cancelled: true, reason: 'generation_cancelled' });
  });

  it('T-RLH23b tombstone 取消但 CAS 未命中（已提交）→ 回读终态并唤醒为 resolved', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    let releaseCreate: (value: unknown) => void = () => undefined;
    vi.mocked(sessionReviewService.createForMcp).mockReturnValue(
      new Promise((resolve) => {
        releaseCreate = resolve as (value: unknown) => void;
      }) as never,
    );
    vi.mocked(sessionReviewService.cancelPendingReview).mockResolvedValue(null);
    const terminal = {
      id: 'rev-1',
      status: 'APPROVED',
      fileReviews: { 'src/a.ts': [] },
      comment: 'ok',
    };
    vi.mocked(sessionReviewService.findById).mockResolvedValue(terminal);
    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'resolved',
      review: terminal,
    });

    const call = handleSessionPreviewToolRequest(caller, {
      id: 80002,
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await handleSessionPreviewToolRequest(caller, {
      method: 'notifications/cancelled',
      params: { requestId: 80002 },
    });
    releaseCreate({ id: 'rev-1', status: 'PENDING' });

    const outcome = await call;
    expect(sessionReviewService.settleRegisteredWaiter).toHaveBeenCalledWith('rev-1', {
      kind: 'resolved',
      review: terminal,
    });
    const text = (outcome.result as { content: Array<{ text: string }> }).content[0].text;
    expect(JSON.parse(text).status).toBe('Approve');
  });

  it('T-RLH24 未命中 / 缺号：未知 requestId、缺 params 均 no-op 不报错', async () => {
    const unknown = await handleSessionPreviewToolRequest(caller, {
      method: 'notifications/cancelled',
      params: { requestId: 123456 },
    });
    expect(unknown.result).toEqual({});

    const missing = await handleSessionPreviewToolRequest(caller, {
      method: 'notifications/cancelled',
    });
    expect(missing.result).toEqual({});
    expect(sessionReviewService.cancelPendingReview).not.toHaveBeenCalled();
  });

  it('T-RLH25 请求号归一：数字 1 与字符串 "1" 命中同一 entry', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    vi.mocked(sessionReviewService.createForMcp).mockResolvedValue({ id: 'rev-1', status: 'PENDING' });
    let releaseWait: (value: unknown) => void = () => undefined;
    vi.mocked(sessionReviewService.waitForResolution).mockReturnValue(
      new Promise((resolve) => {
        releaseWait = resolve as (value: unknown) => void;
      }) as never,
    );
    vi.mocked(sessionReviewService.cancelPendingReview).mockResolvedValue({ status: 'CANCELLED' });

    const call = handleSessionPreviewToolRequest(caller, {
      id: 1,
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    await handleSessionPreviewToolRequest(caller, {
      method: 'notifications/cancelled',
      params: { requestId: '1' },
    });
    expect(sessionReviewService.cancelPendingReview).toHaveBeenCalledTimes(1);

    releaseWait({ kind: 'cancelled', reason: 'generation_cancelled' });
    await call;
  });

  it('T-RLH26 finally 注销：请求完成后同号通知不再是命中', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    vi.mocked(sessionReviewService.createForMcp).mockResolvedValue({ id: 'rev-1', status: 'PENDING' });
    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'resolved',
      review: { id: 'rev-1', status: 'APPROVED', fileReviews: {}, comment: null },
    });

    await handleSessionPreviewToolRequest(caller, {
      id: 90005,
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });
    await handleSessionPreviewToolRequest(caller, {
      method: 'notifications/cancelled',
      params: { requestId: 90005 },
    });
    expect(sessionReviewService.cancelPendingReview).not.toHaveBeenCalled();
  });

  it('T-RLH27 先注册等待器再回读终态：提交早于回读时唤醒，已终态直接回执', async () => {
    vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(sessionDoc()) } as never);
    vi.mocked(sessionReviewService.createForMcp).mockResolvedValue({ id: 'rev-1', status: 'PENDING' });
    vi.mocked(sessionReviewService.waitForResolution).mockResolvedValue({
      kind: 'resolved',
      review: { id: 'rev-1', status: 'APPROVED', fileReviews: {}, comment: null },
    });
    vi.mocked(sessionReviewService.findById).mockResolvedValue({
      id: 'rev-1',
      status: 'APPROVED',
      fileReviews: {},
      comment: null,
    });

    await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'review', arguments: { files: ['src/a.ts'] } },
    });

    const waitOrder = vi.mocked(sessionReviewService.waitForResolution).mock.invocationCallOrder[0];
    const readOrder = vi.mocked(sessionReviewService.findById).mock.invocationCallOrder[0];
    expect(waitOrder).toBeLessThan(readOrder);
    expect(sessionReviewService.settleRegisteredWaiter).toHaveBeenCalledWith('rev-1', {
      kind: 'resolved',
      review: expect.objectContaining({ id: 'rev-1', status: 'APPROVED' }),
    });
  });

  it('未知工具 / 未知方法报 METHOD_NOT_FOUND', async () => {
    const unknownTool = await handleSessionPreviewToolRequest(caller, {
      method: 'tools/call',
      params: { name: 'nope', arguments: {} },
    });
    expect(unknownTool.error?.code).toBe('METHOD_NOT_FOUND');

    const unknownMethod = await handleSessionPreviewToolRequest(caller, { method: 'bogus' });
    expect(unknownMethod.error?.code).toBe('METHOD_NOT_FOUND');
  });
});
