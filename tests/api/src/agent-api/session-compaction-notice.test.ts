/**
 * API-SXPC1~3 / API-SXPN1~2：上下文压缩（compaction_*）与系统通知（notice）归一持久化。
 *
 * 断言以 DB 文档 + Redis `session:message` + SSE `message`/初始 `history` 为准。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Socket as ClientSocket } from 'socket.io-client';
import {
  collectSseEventsUntil,
  createFreshController,
  createFrontUser,
  createStartedSession,
  findMessages,
  getMessages,
  parseContent,
  sessionStreamUrl,
  waitUntil,
  watchRedis,
  type FakeController,
} from './session-experience-support.js';

let token = '';
let controller: FakeController;

function sendUpdate(sessionId: string, update: Record<string, unknown>): void {
  controller.client.emit('acp:message', { sessionId, message: update });
}

beforeAll(async () => {
  const user = await createFrontUser();
  token = user.token;
  controller = await createFreshController(token);
});

afterAll(() => {
  (controller?.client as ClientSocket | undefined)?.disconnect();
});

async function findCompaction(sessionId: string, messageId: string): Promise<Record<string, any> | null> {
  const messages = await getMessages(token, sessionId);
  return messages.find((message) => message.messageId === messageId) ?? null;
}

describe('API-SXPC 上下文压缩', () => {
  it('API-SXPC1: 稳定键 upsert + patch 三态（缺省保留 / null 清空 / 值替换）+ 终态后仍 upsert', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const messageId = 'compaction:cmp-1';

    // 首见：status 缺省 → in_progress、summary []
    sendUpdate(sessionId, { sessionUpdate: 'compaction_update', compactionId: 'cmp-1' });
    const first = await waitUntil(
      () => findCompaction(sessionId, messageId),
      'first compaction snapshot',
    );
    expect(first!.type).toBe('compaction');
    expect(first!.content).toMatchObject({
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-1',
      status: 'in_progress',
      summary: [],
      error: null,
    });

    // 值替换：summary/error 落库，status 缺省保留
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-1',
      summary: [
        { type: 'text', text: 'b1' },
        { type: 'text', text: 'b2' },
      ],
      error: 'boom',
    });
    await waitUntil(async () => {
      const doc = await findCompaction(sessionId, messageId);
      return doc?.content?.error === 'boom' ? doc : null;
    }, 'summary/error replace');

    // null 清空 error + status 值替换 completed
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-1',
      status: 'completed',
      error: null,
    });
    const completed = await waitUntil(async () => {
      const doc = await findCompaction(sessionId, messageId);
      return doc?.content?.status === 'completed' ? doc : null;
    }, 'completed status');
    expect(completed!.content.error).toBeNull();
    expect(completed!.content.summary).toEqual([
      { type: 'text', text: 'b1' },
      { type: 'text', text: 'b2' },
    ]);
    expect(JSON.parse(completed!.metadata as string)).toMatchObject({
      compactionId: 'cmp-1',
      status: 'completed',
    });

    // 缺省字段全部保留
    sendUpdate(sessionId, { sessionUpdate: 'compaction_update', compactionId: 'cmp-1' });
    await new Promise((r) => setTimeout(r, 300));
    const retained = (await findCompaction(sessionId, messageId))!;
    expect(retained.content).toMatchObject({
      status: 'completed',
      summary: [
        { type: 'text', text: 'b1' },
        { type: 'text', text: 'b2' },
      ],
      error: null,
    });

    // status:null 归位 in_progress；终态后同 id 更新仍允许（upsert 语义）
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-1',
      status: null,
    });
    await waitUntil(async () => {
      const doc = await findCompaction(sessionId, messageId);
      return doc?.content?.status === 'in_progress' ? doc : null;
    }, 'status null → in_progress');
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-1',
      status: 'failed',
      error: 'late-failure',
    });
    await waitUntil(async () => {
      const doc = await findCompaction(sessionId, messageId);
      return doc?.content?.status === 'failed' ? doc : null;
    }, 'terminal upsert');

    // 稳定键：同 compactionId 仅一条文档
    const all = await findMessages(sessionId);
    expect(all.filter((message) => message.messageId === messageId)).toHaveLength(1);
  });

  it('API-SXPC2: chunk 有序合并 + 隐式创建 + summary 截断保尾部 + error 2,000 截断 (需 MONGODB_URI)', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    // 未知 compactionId 的 chunk 隐式创建 in_progress 快照，按接收序合并
    for (const text of ['p1', 'p2', 'p3']) {
      sendUpdate(sessionId, {
        sessionUpdate: 'compaction_summary_chunk',
        compactionId: 'cmp-chunks',
        content: { type: 'text', text },
      });
    }
    const chunks = await waitUntil(async () => {
      const doc = await findCompaction(sessionId, 'compaction:cmp-chunks');
      return doc?.content?.summary?.length === 3 ? doc : null;
    }, 'chunk merge');
    expect(chunks!.content).toMatchObject({ status: 'in_progress' });
    expect(chunks!.content.summary.map((block: any) => block.text)).toEqual(['p1', 'p2', 'p3']);

    // 25 blocks → 仅保留尾部 20 块
    const blocks = Array.from({ length: 25 }, (_, i) => ({ type: 'text', text: `block-${i}` }));
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-count',
      summary: blocks,
      error: 'e'.repeat(2500),
    });
    const counted = await waitUntil(async () => {
      const doc = await findCompaction(sessionId, 'compaction:cmp-count');
      return doc?.content?.summary?.length === 20 ? doc : null;
    }, 'count truncation');
    expect(counted!.content.summary[0].text).toBe('block-5');
    expect(counted!.content.summary.at(-1).text).toBe('block-24');
    expect(counted!.content.error).toHaveLength(2000);

    // 字节上限（16 KiB）同样保尾部
    const bigBlocks = Array.from({ length: 10 }, (_, i) => ({ type: 'text', text: `${i}-${'y'.repeat(2000)}` }));
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-bytes',
      summary: bigBlocks,
    });
    const bytesDoc = await waitUntil(async () => {
      const doc = await findCompaction(sessionId, 'compaction:cmp-bytes');
      return doc?.content?.summary?.length ? doc : null;
    }, 'byte truncation');
    const kept = bytesDoc!.content.summary as Array<{ text: string }>;
    expect(kept.length).toBeLessThan(10);
    expect(kept.at(-1)!.text).toContain('9-');
    expect(Buffer.byteLength(JSON.stringify(kept), 'utf8')).toBeLessThanOrEqual(16 * 1024);
  });

  it('API-SXPC3: 广播 canonical content（Redis session:message / SSE message / history 回放）', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const watcher = await watchRedis('session:message');
    const ssePromise = collectSseEventsUntil(
      sessionStreamUrl(sessionId, token),
      (events) => events.some((event) => event.type === 'message' && event.data?.type === 'compaction'),
      15000,
    );
    await new Promise((r) => setTimeout(r, 400));

    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-broadcast',
      status: 'in_progress',
      summary: [{ type: 'text', text: 'live' }],
    });

    const sseEvents = await ssePromise;
    const sseMessage = sseEvents.find(
      (event) => event.type === 'message' && event.data?.type === 'compaction',
    )!;
    expect(sseMessage.data.messageId).toBe('compaction:cmp-broadcast');

    const redisEvent = await watcher.waitFor(
      (event) => event.sessionId === sessionId && event.message?.type === 'compaction',
    );
    const message = redisEvent.message as Record<string, any>;
    expect(message.messageId).toBe('compaction:cmp-broadcast');
    expect(message.metadata).toMatchObject({ compactionId: 'cmp-broadcast', status: 'in_progress' });
    const content = parseContent(message.content);
    expect(content).toMatchObject({
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-broadcast',
      status: 'in_progress',
      summary: [{ type: 'text', text: 'live' }],
      error: null,
    });
    expect(content.raw).toMatchObject({ sessionUpdate: 'compaction_update', compactionId: 'cmp-broadcast' });
    await watcher.close();

    // 刷新回放：初始 history 含新 type=compaction 消息
    const events = await collectSseEventsUntil(
      sessionStreamUrl(sessionId, token),
      (items) => items.some((event) => event.type === 'history'),
      10000,
    );
    const history = events.find((event) => event.type === 'history')!.data as Array<Record<string, any>>;
    expect(history.some((item) => item.type === 'compaction')).toBe(true);
  });
});

describe('API-SXPN 系统通知', () => {
  it('API-SXPN1: 追加式落库 + severity 原样保留（含未知）+ title/description 截断 + 无稳定键', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    for (const severity of ['info', 'warning', 'error', 'weird']) {
      sendUpdate(sessionId, { sessionUpdate: 'notice', severity, title: `title-${severity}` });
    }
    sendUpdate(sessionId, {
      sessionUpdate: 'notice',
      severity: 'error',
      title: 't'.repeat(300),
      description: 'd'.repeat(3000),
    });

    const notices = await waitUntil(async () => {
      const messages = await getMessages(token, sessionId);
      const found = messages.filter((item) => item.type === 'notice');
      return found.length >= 5 ? found : null;
    }, '5 notices');

    for (const severity of ['info', 'warning', 'error', 'weird']) {
      const notice = notices.find((item) => item.content?.title === `title-${severity}`)!;
      expect(notice).toBeDefined();
      expect(notice.content.severity).toBe(severity);
      expect(JSON.parse(notice.metadata as string)).toEqual({ severity });
    }
    const long = notices.find((item) => item.content?.title?.length === 200)!;
    expect(long).toBeDefined();
    expect(long.content.description).toHaveLength(2000);

    // 无稳定键：同内容多次通知 → 多条文档
    sendUpdate(sessionId, { sessionUpdate: 'notice', severity: 'info', title: 'dup' });
    sendUpdate(sessionId, { sessionUpdate: 'notice', severity: 'info', title: 'dup' });
    const dup = await waitUntil(async () => {
      const messages = await getMessages(token, sessionId);
      const found = messages.filter((item) => item.content?.title === 'dup');
      return found.length === 2 ? found : null;
    }, 'duplicate notices');
    expect(dup).toHaveLength(2);
    // DB 同口径
    expect((await findMessages(sessionId)).filter((message) => message.type === 'notice').length).toBe(7);
  });

  it('API-SXPN2: notice 不污染助手消息（Redis/SSE 分派字段在位、无派生 text）', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    const watcher = await watchRedis('session:message');
    const ssePromise = collectSseEventsUntil(
      sessionStreamUrl(sessionId, token),
      (events) => events.some((event) => event.type === 'message' && event.data?.type === 'notice'),
      15000,
    );
    await new Promise((r) => setTimeout(r, 400));

    sendUpdate(sessionId, { sessionUpdate: 'notice', severity: 'info', title: 'hello' });

    const sseEvents = await ssePromise;
    const sseNotice = sseEvents.find(
      (event) => event.type === 'message' && event.data?.type === 'notice',
    )!;
    // notice 为追加式（无稳定键）：仅要求 id 与类型在位
    expect(sseNotice.data.id).toBeTruthy();
    expect(sseNotice.data.messageId).toBeUndefined();

    const redisEvent = await watcher.waitFor(
      (event) => event.sessionId === sessionId && event.message?.type === 'notice',
    );
    const content = parseContent((redisEvent.message as Record<string, any>).content);
    expect(content).toEqual({
      sessionUpdate: 'notice',
      severity: 'info',
      title: 'hello',
      description: null,
      raw: { sessionUpdate: 'notice', severity: 'info', title: 'hello' },
    });
    await watcher.close();

    // 不派生 type=text/assistant 消息
    const messages = await getMessages(token, sessionId);
    expect(messages.filter((item) => item.type === 'text')).toHaveLength(0);
    expect(messages.filter((item) => item.type === 'notice')).toHaveLength(1);
  });
});
