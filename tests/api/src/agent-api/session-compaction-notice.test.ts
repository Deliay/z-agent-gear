/**
 * API-SXPC1~3 / API-SXPN1~2：上下文压缩（compaction_*）与系统通知（notice）归一持久化。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Socket as ClientSocket } from 'socket.io-client';
import {
  MONGODB_URI,
  createFreshController,
  createFrontUser,
  createStartedSession,
  findMessages,
  getMessages,
  waitFor,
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

const itDb = MONGODB_URI ? it : it.skip;

describe('API-SXPC 上下文压缩', () => {
  it('API-SXPC1: 稳定键 upsert + patch 三态（缺省保留 / null 清空 / 值替换）', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    sendUpdate(sessionId, { sessionUpdate: 'compaction_update', compactionId: 'cmp-1' });
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'cmp-1',
      content: { type: 'text', text: 'part-1' },
    });
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_summary_chunk',
      compactionId: 'cmp-1',
      content: { type: 'text', text: '-part-2' },
    });
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-1',
      status: 'completed',
    });

    const message = await waitFor(async () => {
      const messages = await getMessages(token, sessionId);
      const found = messages.find((item) => item.messageId === 'compaction:cmp-1');
      return found?.content?.status === 'completed' ? found : null;
    });

    expect(message.type).toBe('compaction');
    expect(message.content).toMatchObject({ sessionUpdate: 'compaction_update', compactionId: 'cmp-1' });
    expect(message.content.summary).toEqual([
      { type: 'text', text: 'part-1' },
      { type: 'text', text: '-part-2' },
    ]);
    expect(JSON.parse(message.metadata as string)).toMatchObject({
      compactionId: 'cmp-1',
      status: 'completed',
    });

    // 同 compactionId 只一条文档（稳定键）
    const messages = await getMessages(token, sessionId);
    expect(messages.filter((item) => item.messageId === 'compaction:cmp-1')).toHaveLength(1);
  });

  itDb('API-SXPC2: summary 20 blocks / 16 KiB 截断保尾部、error 2,000 截断', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-limit',
      summary: Array.from({ length: 25 }, (_, i) => ({ type: 'text', text: `block-${i}` })),
      error: 'e'.repeat(2500),
    });

    const doc = await waitFor(async () => {
      const messages = await findMessages(sessionId);
      const found = messages.find((item) => item.messageId === 'compaction:cmp-limit');
      return found ?? null;
    });
    const content = doc.content as { summary: Array<{ text: string }>; error: string };
    expect(content.summary).toHaveLength(20);
    expect(content.summary.at(-1)?.text).toBe('block-24');
    expect(content.error).toHaveLength(2000);
  });

  it('API-SXPC3: 广播载荷 type=compaction（含 canonical content / metadata）', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    sendUpdate(sessionId, {
      sessionUpdate: 'compaction_update',
      compactionId: 'cmp-broadcast',
      status: 'in_progress',
    });
    const message = await waitFor(async () => {
      const messages = await getMessages(token, sessionId);
      return messages.find((item) => item.type === 'compaction') ?? null;
    });
    expect(message).toMatchObject({ messageId: 'compaction:cmp-broadcast' });
    expect(message.content).toMatchObject({ sessionUpdate: 'compaction_update', status: 'in_progress' });
  });
});

describe('API-SXPN 系统通知', () => {
  it('API-SXPN1: 追加式落库 + severity 原样保留 + 截断 200/2,000', async () => {
    const { sessionId } = await createStartedSession(token, controller);

    sendUpdate(sessionId, {
      sessionUpdate: 'notice',
      severity: 'weird',
      title: 't'.repeat(300),
      description: 'd'.repeat(3000),
    });
    sendUpdate(sessionId, {
      sessionUpdate: 'notice',
      severity: 'error',
      title: 'second',
    });

    const notices = await waitFor(async () => {
      const messages = await getMessages(token, sessionId);
      const found = messages.filter((item) => item.type === 'notice');
      return found.length >= 2 ? found : null;
    });

    const weird = notices.find((item) => item.content?.severity === 'weird');
    expect(weird).toBeDefined();
    expect(JSON.parse(weird!.metadata as string)).toEqual({ severity: 'weird' });
    expect(weird!.content.title).toHaveLength(200);
    expect(weird!.content.description).toHaveLength(2000);
    expect(notices.some((item) => item.content?.severity === 'error')).toBe(true);
  });

  it('API-SXPN2: notice 不污染助手消息（type=notice + sessionUpdate 分派字段在位）', async () => {
    const { sessionId } = await createStartedSession(token, controller);
    sendUpdate(sessionId, { sessionUpdate: 'notice', severity: 'info', title: 'hello' });

    const notice = await waitFor(async () => {
      const messages = await getMessages(token, sessionId);
      return messages.find((item) => item.type === 'notice') ?? null;
    });
    expect(notice.content).toMatchObject({
      sessionUpdate: 'notice',
      severity: 'info',
      title: 'hello',
      description: null,
    });
    expect(notice.content.raw).toMatchObject({ sessionUpdate: 'notice' });

    // 不派生 type=text 文本（助手消息）
    const messages = await getMessages(token, sessionId);
    expect(messages.filter((item) => item.type === 'text')).toHaveLength(0);
  });
});
