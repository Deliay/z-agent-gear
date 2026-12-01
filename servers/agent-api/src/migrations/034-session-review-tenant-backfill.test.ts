import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  BATCH_SIZE,
  backfillSessionReviewTenants,
  name as migrationName,
} from './034-session-review-tenant-backfill.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-034-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;

beforeEach(async () => {
  await db().dropDatabase();
});

const teamTenantId = new mongoose.Types.ObjectId();
const personalTenantId = new mongoose.Types.ObjectId();
const userId = new mongoose.Types.ObjectId();

async function seedSession(tenantId: unknown = teamTenantId) {
  const sessionId = new mongoose.Types.ObjectId();
  await db().collection('sessions').insertOne({
    _id: sessionId,
    userId,
    tenantId,
    controllerId: new mongoose.Types.ObjectId(),
    status: 'idling',
  });
  return sessionId;
}

async function seedReview(
  sessionId: mongoose.Types.ObjectId | null,
  tenantId: unknown,
): Promise<mongoose.Types.ObjectId> {
  const reviewId = new mongoose.Types.ObjectId();
  await db().collection('sessionreviews').insertOne({
    _id: reviewId,
    userId,
    ...(tenantId === undefined ? {} : { tenantId }),
    sessionId: sessionId ?? new mongoose.Types.ObjectId(),
    controllerId: new mongoose.Types.ObjectId(),
    files: [],
    status: 'PENDING',
    createdAt: new Date(),
  });
  return reviewId;
}

describe('migration 034-session-review-tenant-backfill', () => {
  it('exposes the migration name', () => {
    expect(migrationName).toBe('034-session-review-tenant-backfill');
  });

  it('回填 sessionreviews.tenantId 为所属会话租户，仅改 tenantId、保留 userId', async () => {
    const sessionId = await seedSession(teamTenantId);
    const legacyReviewId = await seedReview(sessionId, personalTenantId);
    const alignedReviewId = await seedReview(sessionId, teamTenantId);

    const result = await backfillSessionReviewTenants();

    expect(result).toMatchObject({ scanned: 2, updated: 1, unchanged: 1, skipped: 0 });
    const legacy = await db().collection('sessionreviews').findOne({ _id: legacyReviewId });
    expect(String(legacy!.tenantId)).toBe(String(teamTenantId));
    expect(String(legacy!.userId)).toBe(String(userId));
    const aligned = await db().collection('sessionreviews').findOne({ _id: alignedReviewId });
    expect(String(aligned!.tenantId)).toBe(String(teamTenantId));
  });

  it('幂等可重跑：第二次执行零更新', async () => {
    const sessionId = await seedSession(teamTenantId);
    await seedReview(sessionId, personalTenantId);

    const first = await backfillSessionReviewTenants();
    const second = await backfillSessionReviewTenants();

    expect(first.updated).toBe(1);
    expect(second).toMatchObject({ scanned: 1, updated: 0, unchanged: 1, skipped: 0 });
  });

  it('会话不存在或缺租户时跳过（不猜测归属）', async () => {
    const orphanReviewId = await seedReview(null, personalTenantId);
    const tenantlessSessionId = await seedSession(null);
    const tenantlessReviewId = await seedReview(tenantlessSessionId, personalTenantId);

    const result = await backfillSessionReviewTenants();

    expect(result).toMatchObject({ scanned: 2, updated: 0, unchanged: 0, skipped: 2 });
    const orphan = await db().collection('sessionreviews').findOne({ _id: orphanReviewId });
    expect(String(orphan!.tenantId)).toBe(String(personalTenantId));
    const tenantless = await db().collection('sessionreviews').findOne({ _id: tenantlessReviewId });
    expect(String(tenantless!.tenantId)).toBe(String(personalTenantId));
  });

  it('Review 缺 tenantId 时按所属会话补齐（归属 userId 不变）', async () => {
    const sessionId = await seedSession(teamTenantId);
    const reviewId = await seedReview(sessionId, undefined);

    const result = await backfillSessionReviewTenants();

    expect(result).toMatchObject({ scanned: 1, updated: 1, unchanged: 0, skipped: 0 });
    const review = await db().collection('sessionreviews').findOne({ _id: reviewId });
    expect(String(review!.tenantId)).toBe(String(teamTenantId));
    expect(String(review!.userId)).toBe(String(userId));
  });

  it('跨批次游标分页：超过 BATCH_SIZE 的存量全部处理', async () => {
    const sessionId = await seedSession(teamTenantId);
    const total = BATCH_SIZE + 2;
    const docs = Array.from({ length: total }, (_, index) => ({
      _id: new mongoose.Types.ObjectId(),
      userId,
      tenantId: personalTenantId,
      sessionId,
      controllerId: new mongoose.Types.ObjectId(),
      files: [],
      status: 'PENDING',
      createdAt: new Date(index),
    }));
    await db().collection('sessionreviews').insertMany(docs);

    const result = await backfillSessionReviewTenants();

    expect(result).toMatchObject({ scanned: total, updated: total, unchanged: 0, skipped: 0 });
    expect(await db().collection('sessionreviews').countDocuments({ tenantId: personalTenantId })).toBe(0);
    expect(await db().collection('sessionreviews').countDocuments({ tenantId: teamTenantId })).toBe(total);
  });
});
