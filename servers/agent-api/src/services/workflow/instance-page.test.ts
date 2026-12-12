import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  INVALID_CURSOR_MESSAGE,
  INVALID_PAGE_SIZE_MESSAGE,
  decodeInstanceCursor,
  encodeInstanceCursor,
  listWorkflowInstancePage,
  normalizePageSize,
} from './instance-page.js';

let server: MongoMemoryServer;
const userId = new mongoose.Types.ObjectId();

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-instance-page-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await mongoose.connection.collection('workflowinstances').deleteMany({});
});

function instanceDoc(overrides: Record<string, unknown> = {}) {
  return {
    userId,
    tenantId: userId,
    controllerId: new mongoose.Types.ObjectId(),
    workspaceId: new mongoose.Types.ObjectId(),
    resourceWorkspaceId: null,
    name: 'instance',
    nodes: [],
    blackboard: {},
    blackboardTrash: {},
    additionalPrompts: {},
    deletedAt: null,
    archivedAt: null,
    createdAt: new Date('2026-12-12T10:00:00.000Z'),
    updatedAt: new Date('2026-12-12T10:00:00.000Z'),
    ...overrides,
  };
}

async function insertInstances(docs: Array<Record<string, unknown>>) {
  const collection = mongoose.connection.collection('workflowinstances');
  await collection.insertMany(docs);
}

describe('workflow instance cursor（T-WCLP-CUR1）', () => {
  it('encode → decode 往返得到原 createdAt / id，Base64URL 不含 + 或 /', () => {
    const createdAt = new Date('2026-12-12T10:00:00.000Z');
    const id = new mongoose.Types.ObjectId().toString();
    const cursor = encodeInstanceCursor({ createdAt, id });
    expect(cursor).not.toContain('+');
    expect(cursor).not.toContain('/');
    expect(decodeInstanceCursor(cursor)).toEqual({ createdAt, id });
  });
});

describe('workflow instance cursor 非法输入（T-WCLP-CUR2）', () => {
  it.each([
    ['', 'empty string'],
    ['not-base64', 'non base64 string'],
    [Buffer.from('{}').toString('base64url'), 'missing fields'],
    [Buffer.from('{"c":"not-a-date","i":"x"}').toString('base64url'), 'invalid date/id'],
    [Buffer.from(`{"c":"2026-12-12T10:00:00.000Z","i":"not-an-object-id"}`).toString('base64url'), 'invalid id'],
  ])('非法游标 %s 抛逐字 invalid cursor', (raw) => {
    expect(() => decodeInstanceCursor(raw)).toThrow(INVALID_CURSOR_MESSAGE);
    try {
      decodeInstanceCursor(raw);
    } catch (err) {
      expect((err as { extensions?: { code?: string } }).extensions?.code).toBe('BAD_USER_INPUT');
    }
  });
});

describe('workflow instance 页大小（T-WCLP-CUR3）', () => {
  it('缺省 20；1 与 100 通过', () => {
    expect(normalizePageSize()).toBe(20);
    expect(normalizePageSize(null)).toBe(20);
    expect(normalizePageSize(1)).toBe(1);
    expect(normalizePageSize(100)).toBe(100);
  });

  it.each([0, -1, 101, 1.5, Number.NaN])('%s 越界抛逐字 first must be between 1 and 100', (first) => {
    expect(() => normalizePageSize(first)).toThrow(INVALID_PAGE_SIZE_MESSAGE);
    try {
      normalizePageSize(first);
    } catch (err) {
      expect((err as { extensions?: { code?: string } }).extensions?.code).toBe('BAD_USER_INPUT');
    }
  });
});

describe('workflow instance 稳定排序与多取一条（T-WCLP-CUR4~6）', () => {
  it('同 createdAt 按 _id 倒序，游标翻页无重复/漏项', async () => {
    const createdAt = new Date('2026-12-12T10:00:00.000Z');
    const ids = [
      new mongoose.Types.ObjectId(),
      new mongoose.Types.ObjectId(),
      new mongoose.Types.ObjectId(),
    ].sort((a, b) => b.toHexString().localeCompare(a.toHexString()));
    await insertInstances(ids.map((id, index) => instanceDoc({ _id: id, name: `i-${index}`, createdAt })));

    const firstPage = await listWorkflowInstancePage(userId.toString(), { first: 2 });
    expect(firstPage.docs).toHaveLength(2);
    expect(firstPage.hasNextPage).toBe(true);
    expect(firstPage.nextCursor).not.toBeNull();
    expect(firstPage.docs.map((doc) => String(doc._id))).toEqual([
      ids[0].toString(),
      ids[1].toString(),
    ]);

    const secondPage = await listWorkflowInstancePage(userId.toString(), {
      first: 2,
      after: firstPage.nextCursor,
    });
    expect(secondPage.docs).toHaveLength(1);
    expect(secondPage.hasNextPage).toBe(false);
    expect(secondPage.nextCursor).toBeNull();
    expect(String(secondPage.docs[0]._id)).toBe(ids[2].toString());
    expect(new Set([...firstPage.docs, ...secondPage.docs].map((doc) => String(doc._id))).size).toBe(3);
  });

  it('不足一页时 hasNextPage=false、nextCursor=null', async () => {
    await insertInstances([instanceDoc({ _id: new mongoose.Types.ObjectId() })]);
    const page = await listWorkflowInstancePage(userId.toString(), { first: 20 });
    expect(page.docs).toHaveLength(1);
    expect(page.hasNextPage).toBe(false);
    expect(page.nextCursor).toBeNull();
  });

  it('items 长度不超过 first，并按 createdAt 倒序', async () => {
    await insertInstances(
      [0, 1, 2, 3].map((offset) =>
        instanceDoc({
          _id: new mongoose.Types.ObjectId(),
          name: `i-${offset}`,
          createdAt: new Date(`2026-12-12T10:00:0${offset}.000Z`),
        }),
      ),
    );
    const page = await listWorkflowInstancePage(userId.toString(), { first: 2 });
    expect(page.docs.length).toBeLessThanOrEqual(2);
    expect(page.docs.map((doc) => doc.name)).toEqual(['i-3', 'i-2']);
  });

  it('archived 过滤与 list 口径一致', async () => {
    const archivedId = new mongoose.Types.ObjectId();
    await insertInstances([
      instanceDoc({ _id: new mongoose.Types.ObjectId(), name: 'active' }),
      instanceDoc({ _id: archivedId, name: 'archived', archivedAt: new Date() }),
    ]);
    const active = await listWorkflowInstancePage(userId.toString(), { archived: false });
    expect(active.docs.map((doc) => doc.name)).toEqual(['active']);
    const archived = await listWorkflowInstancePage(userId.toString(), { archived: true });
    expect(archived.docs.map((doc) => doc.name)).toEqual(['archived']);
  });
});
