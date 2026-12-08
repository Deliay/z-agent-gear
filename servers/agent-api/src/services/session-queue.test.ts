import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GraphQLError } from 'graphql';

vi.mock('../models/session-queued-prompt.js', () => ({
  SessionQueuedPrompt: {
    countDocuments: vi.fn(),
    create: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    find: vi.fn(),
  },
}));

vi.mock('../models/session.js', () => ({
  Session: {
    findOne: vi.fn(),
  },
}));

vi.mock('./session.js', () => ({
  sessionService: {
    assertSessionWritable: vi.fn(),
    getSessionStatusRaw: vi.fn(),
  },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

import { SessionQueuedPrompt } from '../models/session-queued-prompt.js';
import { Session } from '../models/session.js';
import { sessionService } from './session.js';
import { getRedisClient } from '../middleware/redis.js';
import {
  SessionQueueService,
  QUEUE_MAX_PENDING,
  mapQueuedPrompt,
  resolveQueuedContent,
} from './session-queue.js';
import { PROMPT_PARTS_MAX_BYTES } from './prompt-content.js';

const mockRedis = { publish: vi.fn() };

function oid(id: string) {
  return { toString: () => id } as import('mongoose').Types.ObjectId;
}

interface DocState extends Record<string, unknown> {}

function makeDoc(overrides: DocState = {}) {
  const state: DocState = {
    _id: oid('507f1f77bcf86cd799439011'),
    sessionId: oid('sess-1'),
    mode: 'QUEUE',
    status: 'PENDING',
    content: 'hello',
    parts: [],
    attempts: 0,
    error: null,
    createdAt: new Date('2026-12-07T00:00:00Z'),
    updatedAt: new Date('2026-12-07T00:00:00Z'),
    ...overrides,
  };
  const doc = {
    ...state,
    get(key: string) {
      return state[key];
    },
    set(patch: DocState) {
      Object.assign(state, patch);
      Object.assign(doc, patch);
    },
    toObject() {
      return { ...state };
    },
    save: vi.fn(async () => undefined),
    _state: state,
  };
  return doc;
}

function lean(value: unknown) {
  return { lean: vi.fn(async () => value) };
}

function chainList(values: unknown[]) {
  return { sort: vi.fn(() => lean(values)) };
}

describe('SessionQueueService（T-PQM1~7）', () => {
  let service: SessionQueueService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new SessionQueueService();
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
    vi.mocked(Session.findOne).mockReturnValue(lean({ _id: oid('sess-1'), userId: oid('user-1') }) as never);
    vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined);
    vi.mocked(SessionQueuedPrompt.countDocuments).mockResolvedValue(0);
    vi.mocked(SessionQueuedPrompt.create).mockImplementation((async (input: DocState) =>
      makeDoc(input) as never) as never);
    vi.mocked(SessionQueuedPrompt.find).mockReturnValue(chainList([]) as never);
  });

  it('T-PQM1: 入队内容校验（空文本 / 12MB / 附件全类型归一化）', async () => {
    await expect(service.enqueue('sess-1', 'user-1', { content: '   ' })).rejects.toMatchObject({
      message: 'empty prompt',
      extensions: { code: 'BAD_USER_INPUT' },
    });

    const oversize = [{ type: 'text', text: 'x'.repeat(PROMPT_PARTS_MAX_BYTES + 16) }];
    await expect(
      service.enqueue('sess-1', 'user-1', { content: 'x', parts: oversize }),
    ).rejects.toMatchObject({
      message: 'prompt parts too large',
      extensions: { code: 'BAD_USER_INPUT' },
    });

    const result = await service.enqueue('sess-1', 'user-1', {
      content: 'ignored',
      parts: [{ type: 'text', text: '看图' }],
      attachments: [
        { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png', name: 'a.png', size: 5 },
        { type: 'audio', data: 'YXVkaW8=', mimeType: 'audio/wav' },
        { type: 'resource', uri: 'file:///tmp/a.txt', title: 'a' },
        { type: 'resource_link', uri: 'https://example.com', name: 'link' },
      ],
    });

    const parts = result.parts as Array<Record<string, unknown>>;
    expect(parts.map((part) => part.type)).toEqual(['text', 'image', 'audio', 'resource', 'resource_link']);
    expect(result.content).toBe('看图');
    expect(result.mode).toBe('QUEUE');
    expect(result.status).toBe('PENDING');
  });

  it('T-PQM1e: 显式空数组 parts: [] 等价未提供（纯文本，不误抛 empty prompt）', async () => {
    const result = await service.enqueue('sess-1', 'user-1', {
      content: '  hello  ',
      parts: [],
    });
    expect(result.content).toBe('hello');
    expect(result.parts).toEqual([]);
    expect(SessionQueuedPrompt.create).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'hello', parts: [] }),
    );
  });

  it('T-PQM1f: resolveQueuedContent 的 parts:[] + content 与 attachments 非空分支', () => {
    expect(resolveQueuedContent({ content: 'hello', parts: [] })).toEqual({
      content: 'hello',
      parts: [],
    });
    expect(
      resolveQueuedContent({
        content: 'ignored',
        parts: [],
        attachments: [{ type: 'image', data: 'aW1n', mimeType: 'image/png' }],
      }),
    ).toEqual({
      content: '',
      parts: [{ type: 'image', data: 'aW1n', mimeType: 'image/png' }],
    });
  });

  it('T-PQM1b: 入队拒绝非法附件类型', async () => {
    await expect(
      service.enqueue('sess-1', 'user-1', {
        content: 'x',
        attachments: [{ type: 'video', data: 'x' }],
      }),
    ).rejects.toMatchObject({
      message: 'unsupported attachment type: video',
      extensions: { code: 'BAD_USER_INPUT' },
    });
  });

  it('T-PQM2: 第 21 条 → QUEUE_FULL 且已有内容不受影响', async () => {
    vi.mocked(SessionQueuedPrompt.countDocuments).mockResolvedValue(QUEUE_MAX_PENDING);
    await expect(
      service.enqueue('sess-1', 'user-1', { content: 'overflow' }),
    ).rejects.toMatchObject({
      message: 'queue is full',
      extensions: { code: 'QUEUE_FULL' },
    });
    expect(SessionQueuedPrompt.create).not.toHaveBeenCalled();
  });

  it('T-PQM2b: 同会话入队串行（落库序 = createdAt 序）', async () => {
    let releaseFirst!: () => void;
    const gate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let first = true;
    vi.mocked(SessionQueuedPrompt.create).mockImplementation((async (input: DocState) => {
      if (first) {
        first = false;
        await gate;
      }
      return makeDoc({ ...input, _id: oid(`qp-${Math.random()}`) }) as never;
    }) as never);

    const p1 = service.enqueue('sess-1', 'user-1', { content: 'first' });
    const p2 = service.enqueue('sess-1', 'user-1', { content: 'second' });
    await new Promise((resolve) => setTimeout(resolve, 10));
    // 第二个任务在串行段内排队，尚未落库
    expect(SessionQueuedPrompt.create).toHaveBeenCalledTimes(1);
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(SessionQueuedPrompt.create).toHaveBeenCalledTimes(2);
  });

  it('T-PQM3: parts 缺省保留非文本片段、文本原位重建', async () => {
    const doc = makeDoc({
      parts: [
        { type: 'text', text: 'old text' },
        { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' },
      ],
      content: 'old text',
    });
    vi.mocked(SessionQueuedPrompt.findOne).mockResolvedValue(doc as never);

    const result = await service.update('sess-1', 'user-1', '507f1f77bcf86cd799439011', { content: ' new text ' });
    const parts = result.parts as Array<Record<string, unknown>>;
    expect(parts[0]).toEqual({ type: 'text', text: 'new text' });
    expect(parts[1]).toMatchObject({ type: 'image', data: 'aGVsbG8=' });
    expect(result.content).toBe('new text');
  });

  it('T-PQM3b: parts: [] 特例（纯文本口径，落库空 parts；空白 content 拒绝）', async () => {
    const doc = makeDoc({
      parts: [{ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' }],
      content: '',
    });
    vi.mocked(SessionQueuedPrompt.findOne).mockResolvedValue(doc as never);

    await expect(
      service.update('sess-1', 'user-1', '507f1f77bcf86cd799439011', { content: '   ', parts: [] }),
    ).rejects.toMatchObject({ message: 'empty prompt', extensions: { code: 'BAD_USER_INPUT' } });
    expect(doc.save).not.toHaveBeenCalled();

    const result = await service.update('sess-1', 'user-1', '507f1f77bcf86cd799439011', { content: ' 纯文本 ', parts: [] });
    expect(result.parts).toEqual([]);
    expect(result.content).toBe('纯文本');
  });

  it('T-PQM3c: 显式非空 parts 全量替换并重算 content；>12MB 拒绝', async () => {
    const doc = makeDoc();
    vi.mocked(SessionQueuedPrompt.findOne).mockResolvedValue(doc as never);

    const result = await service.update('sess-1', 'user-1', '507f1f77bcf86cd799439011', {
      content: 'ignored',
      parts: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }],
    });
    expect(result.parts).toEqual([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]);
    expect(result.content).toBe('a\n\nb');

    await expect(
      service.update('sess-1', 'user-1', '507f1f77bcf86cd799439011', {
        content: 'x',
        parts: [{ type: 'text', text: 'x'.repeat(PROMPT_PARTS_MAX_BYTES + 16) }],
      }),
    ).rejects.toMatchObject({ message: 'prompt parts too large' });
  });

  it('T-PQM3d: 非 PENDING 编辑 → QUEUED_PROMPT_NOT_FOUND 逐字', async () => {
    vi.mocked(SessionQueuedPrompt.findOne).mockResolvedValue(null as never);
    await expect(
      service.update('sess-1', 'user-1', '507f1f77bcf86cd799439012', { content: 'x' }),
    ).rejects.toMatchObject({
      message: 'queued prompt not found or already dispatched',
      extensions: { code: 'QUEUED_PROMPT_NOT_FOUND' },
    });
  });

  it('T-PQM3e: 非法 queuedPromptId 前置校验 → QUEUED_PROMPT_NOT_FOUND（不产生 internal error）', async () => {
    for (const action of [
      () => service.update('sess-1', 'user-1', 'not-an-id', { content: 'x' }),
      () => service.remove('sess-1', 'user-1', 'not-an-id'),
      () => service.promoteToSteer('sess-1', 'user-1', 'not-an-id'),
    ]) {
      await expect(action()).rejects.toMatchObject({
        message: 'queued prompt not found or already dispatched',
        extensions: { code: 'QUEUED_PROMPT_NOT_FOUND' },
      });
    }
    expect(SessionQueuedPrompt.findOne).not.toHaveBeenCalled();
    expect(SessionQueuedPrompt.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('T-PQM4: 删除软取消（CANCELLED 留存）；重复删除报 NOT_FOUND', async () => {
    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockResolvedValueOnce(makeDoc({ status: 'CANCELLED' }) as never);
    await expect(service.remove('sess-1', 'user-1', '507f1f77bcf86cd799439011')).resolves.toBe(true);
    expect(SessionQueuedPrompt.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: '507f1f77bcf86cd799439011', sessionId: 'sess-1', status: 'PENDING' },
      { $set: { status: 'CANCELLED' } },
      { new: true },
    );

    vi.mocked(SessionQueuedPrompt.findOneAndUpdate).mockResolvedValueOnce(null as never);
    await expect(service.remove('sess-1', 'user-1', '507f1f77bcf86cd799439011')).rejects.toMatchObject({
      message: 'queued prompt not found or already dispatched',
      extensions: { code: 'QUEUED_PROMPT_NOT_FOUND' },
    });
  });

  it('T-PQM5: enqueue(mode=STEER) 拒绝；提升幂等（已 STEER 不重复发布）', async () => {
    await expect(
      service.enqueue('sess-1', 'user-1', { content: 'x', mode: 'STEER' }),
    ).rejects.toMatchObject({
      message: 'use steerSession for steering',
      extensions: { code: 'BAD_USER_INPUT' },
    });

    vi.mocked(SessionQueuedPrompt.findOne).mockResolvedValue(makeDoc({ mode: 'STEER' }) as never);
    const promoted = await service.promoteToSteer('sess-1', 'user-1', '507f1f77bcf86cd799439011');
    expect(promoted.mode).toBe('STEER');

    vi.mocked(SessionQueuedPrompt.findOne).mockResolvedValue(makeDoc({ mode: 'QUEUE' }) as never);
    const upgraded = await service.promoteToSteer('sess-1', 'user-1', '507f1f77bcf86cd799439011');
    expect(upgraded.mode).toBe('STEER');
  });

  it('T-PQM6: 投影口径（摘要剥离 data；全量保留；parts 空归一化为 []）', () => {
    const doc = {
      _id: oid('507f1f77bcf86cd799439011'),
      sessionId: oid('sess-1'),
      content: 'hi',
      parts: [
        { type: 'text', text: 'hi' },
        { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png', name: 'a.png', size: 5 },
      ],
      mode: 'QUEUE',
      status: 'PENDING',
      createdAt: new Date('2026-12-07T00:00:00Z'),
      updatedAt: new Date('2026-12-07T00:00:00Z'),
    };
    const summary = mapQueuedPrompt(doc, { summary: true });
    expect((summary.parts as Array<Record<string, unknown>>)[1]).toMatchObject({
      type: 'image',
      data: null,
      mimeType: 'image/png',
      name: 'a.png',
      size: 5,
    });
    const full = mapQueuedPrompt(doc, { summary: false });
    expect((full.parts as Array<Record<string, unknown>>)[1]).toMatchObject({ data: 'aGVsbG8=' });

    expect(mapQueuedPrompt({ ...doc, parts: undefined }, { summary: true }).parts).toEqual([]);
  });

  it('T-PQM7: 非归属会话 → Session not found 逐字（不泄露存在性）', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(null) as never);
    await expect(
      service.enqueue('sess-x', 'user-1', { content: 'x' }),
    ).rejects.toMatchObject({ message: 'Session not found' });
  });

  it('T-PQM7b: 只读会话 → session is ended 逐字', async () => {
    vi.mocked(sessionService.assertSessionWritable).mockRejectedValueOnce(new Error('session is ended'));
    await expect(
      service.enqueue('sess-1', 'user-1', { content: 'x' }),
    ).rejects.toThrow('session is ended');
    expect(SessionQueuedPrompt.create).not.toHaveBeenCalled();
  });

  it('resolveQueuedContent: 纯文本 trim 与 parts 优先口径', () => {
    expect(resolveQueuedContent({ content: '  hi  ' })).toEqual({ content: 'hi', parts: [] });
    expect(() => resolveQueuedContent({ content: '' })).toThrow(GraphQLError);
    expect(
      resolveQueuedContent({ content: 'ignored', parts: [{ type: 'text', text: 'a' }] }),
    ).toEqual({ content: 'a', parts: [{ type: 'text', text: 'a' }] });
  });
});
