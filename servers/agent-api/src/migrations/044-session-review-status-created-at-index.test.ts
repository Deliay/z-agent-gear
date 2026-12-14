import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import * as migration044 from './044-session-review-status-created-at-index.js';
import { SessionReview } from '../models/session-review.js';

/**
 * T-RLH33：迁移 044 幂等创建 `sessionreviews` 的 `{status,createdAt}` 索引，
 * 且模型声明与迁移同名同键（生产 autoIndex=false 时由迁移兜底）。
 */
const INDEX_NAME = 'session_review_status_created';

let server: MongoMemoryServer;

beforeAll(async () => {
  mongoose.set('autoIndex', false);
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-044-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await mongoose.connection.collection('sessionreviews').drop().catch(() => undefined);
});

describe('044-session-review-status-created-at-index（T-RLH33）', () => {
  it('模型声明同名同键索引', () => {
    const declared = SessionReview.schema.indexes();
    const entry = declared.find(([keys, options]) => options?.name === INDEX_NAME);
    expect(entry).toBeTruthy();
    expect(entry?.[0]).toEqual({ status: 1, createdAt: 1 });
  });

  it('迁移 name 与文件编号一致', () => {
    expect(migration044.name).toBe('044-session-review-status-created-at-index');
  });

  it('创建索引名称/键正确，重复执行幂等', async () => {
    await migration044.run();

    const first = await mongoose.connection.collection('sessionreviews').indexes();
    const target = first.find((index) => index.name === INDEX_NAME);
    expect(target).toBeTruthy();
    expect(target?.key).toEqual({ status: 1, createdAt: 1 });

    await migration044.run();

    const second = await mongoose.connection.collection('sessionreviews').indexes();
    expect(second.filter((index) => index.name === INDEX_NAME)).toHaveLength(1);
    expect(second).toHaveLength(first.length);
  });
});
