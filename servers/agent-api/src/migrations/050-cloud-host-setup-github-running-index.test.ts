import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  GITHUB_RUNNING_INDEX,
  name as migrationName,
  run as runMigration,
} from './050-cloud-host-setup-github-running-index.js';
import { CloudHostSetupOperation } from '../models/cloud-host-setup-operation.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-migration-050-test'));
  await CloudHostSetupOperation.init();
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

const db = () => mongoose.connection.db!;
const collection = () => db().collection('cloud_host_setup_operations');

beforeEach(async () => {
  await collection().deleteMany({});
  for (const index of await collection().indexes()) {
    if (index.name && index.name !== '_id_') {
      await collection().dropIndex(index.name);
    }
  }
});

function runningGithubDoc(overrides: Record<string, unknown> = {}) {
  const now = new Date('2026-12-22T10:00:00.000Z');
  return {
    _id: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    tenantId: new mongoose.Types.ObjectId(),
    controllerId: new mongoose.Types.ObjectId(),
    hostId: new mongoose.Types.ObjectId(),
    kind: 'githubSetup',
    status: 'RUNNING',
    steps: [
      { key: 'workload', status: 'PENDING', detail: null },
      { key: 'gitSetup', status: 'RUNNING', detail: 'cloning' },
      { key: 'session', status: 'PENDING', detail: null },
    ],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('migration 050-cloud-host-setup-github-running-index (T-845-IDX1~6)', () => {
  it('exports fixed migration name, index name, keys, unique and partial filter expression', () => {
    expect(migrationName).toBe('050-cloud-host-setup-github-running-index');
    expect(GITHUB_RUNNING_INDEX).toEqual({
      collection: 'cloud_host_setup_operations',
      keys: { controllerId: 1, kind: 1 },
      options: {
        name: 'cloud_host_setup_github_running',
        unique: true,
        partialFilterExpression: { kind: 'githubSetup', status: 'RUNNING' },
      },
    });
  });

  it('model declares the exact same index and keeps existing query indexes', () => {
    const indexes = CloudHostSetupOperation.schema.indexes() as Array<
      [Record<string, unknown>, Record<string, unknown>]
    >;
    const found = indexes.find(
      ([, options]) => options.name === GITHUB_RUNNING_INDEX.options.name,
    );
    expect(found).toBeDefined();
    expect(found?.[0]).toEqual(GITHUB_RUNNING_INDEX.keys);
    expect(found?.[1]).toMatchObject({
      name: GITHUB_RUNNING_INDEX.options.name,
      unique: true,
      partialFilterExpression: GITHUB_RUNNING_INDEX.options.partialFilterExpression,
    });
    expect(
      indexes.some(
        ([keys]) =>
          JSON.stringify(keys) === JSON.stringify({ userId: 1, createdAt: -1 }),
      ),
    ).toBe(true);
    expect(
      indexes.some(
        ([keys]) =>
          JSON.stringify(keys) === JSON.stringify({ controllerId: 1, status: 1 }),
      ),
    ).toBe(true);
  });

  it('idempotently creates the runtime partial unique index; repeated executions are stable', async () => {
    await runMigration();
    const verify = async () => {
      const indexes = await collection().indexes();
      const target = indexes.find(
        (index) => index.name === GITHUB_RUNNING_INDEX.options.name,
      );
      expect(target).toBeDefined();
      expect(target?.key).toEqual(GITHUB_RUNNING_INDEX.keys);
      expect(target?.unique).toBe(true);
      expect(target?.partialFilterExpression).toEqual({ kind: 'githubSetup', status: 'RUNNING' });
      const names = indexes.map((index) => index.name).sort();
      await runMigration();
      await runMigration();
      expect((await collection().indexes()).map((index) => index.name).sort()).toEqual(names);
    };
    await verify();
  });

  it('collapses duplicate RUNNING githubSetup per controller, keeping newest and converting RUNNING steps only', async () => {
    const controllerA = new mongoose.Types.ObjectId();
    const controllerB = new mongoose.Types.ObjectId();
    const controllerC = new mongoose.Types.ObjectId();
    const newestA = runningGithubDoc({
      controllerId: controllerA,
      updatedAt: new Date('2026-12-22T12:00:00.000Z'),
      steps: [
        { key: 'workload', status: 'SUCCEEDED', detail: 'Github' },
        { key: 'gitSetup', status: 'RUNNING', detail: 'cloning' },
        { key: 'session', status: 'SKIPPED', detail: '多 Harness 不自动创建会话' },
      ],
    });
    const staleA1 = runningGithubDoc({
      controllerId: controllerA,
      updatedAt: new Date('2026-12-22T11:00:00.000Z'),
      steps: [
        { key: 'workload', status: 'RUNNING', detail: 'Github' },
        { key: 'gitSetup', status: 'PENDING', detail: null },
        { key: 'session', status: 'SUCCEEDED', detail: 'session-1' },
      ],
    });
    const staleA2 = runningGithubDoc({
      controllerId: controllerA,
      updatedAt: new Date('2026-12-22T11:00:00.000Z'),
      createdAt: new Date('2026-12-22T09:00:00.000Z'),
      steps: [{ key: 'workload', status: 'RUNNING', detail: null }],
    });
    const singleB = runningGithubDoc({ controllerId: controllerB });
    const installC1 = runningGithubDoc({ controllerId: controllerC, kind: 'installWorkload' });
    const installC2 = runningGithubDoc({ controllerId: controllerC, kind: 'installWorkload' });
    await collection().insertMany([
      newestA,
      staleA1,
      staleA2,
      singleB,
      installC1,
      installC2,
    ]);

    await runMigration();

    const kept = await collection().findOne({ _id: newestA._id });
    expect(kept).toMatchObject({ status: 'RUNNING', steps: newestA.steps });
    for (const stale of [staleA1, staleA2]) {
      const doc = await collection().findOne({ _id: stale._id });
      expect(doc).toMatchObject({
        status: 'FAILED',
        error: '操作已中断，请重试',
      });
      const steps = doc?.steps as Array<{ key: string; status: string; detail: unknown }>;
      for (const step of steps) {
        if (step.key === 'gitSetup' && stale === staleA1) {
          expect(step).toEqual({ key: 'gitSetup', status: 'PENDING', detail: null });
        } else if (step.key === 'session' && stale === staleA1) {
          expect(step).toEqual({ key: 'session', status: 'SUCCEEDED', detail: 'session-1' });
        } else {
          expect(step.status).toBe('FAILED');
        }
        if (step.status === 'RUNNING') {
          expect(stale.steps.find((old) => old.key === step.key)?.status).toBe('RUNNING');
          expect(step.status).not.toBe('RUNNING');
        }
      }
    }
    expect(await collection().findOne({ _id: singleB._id })).toMatchObject({
      status: 'RUNNING',
    });
    expect(await collection().findOne({ _id: installC1._id })).toMatchObject({
      status: 'RUNNING',
    });
    expect(await collection().findOne({ _id: installC2._id })).toMatchObject({
      status: 'RUNNING',
    });
  });

  it('does not modify data when there are no conflicts; keeps single RUNNING untouched', async () => {
    const single = runningGithubDoc();
    await collection().insertOne(single);

    await runMigration();
    expect(await collection().findOne({ _id: single._id })).toEqual(single);
    await runMigration();
    expect(await collection().findOne({ _id: single._id })).toEqual(single);
  });

  it('enforces DB uniqueness only for RUNNING githubSetup on the same controller', async () => {
    await runMigration();
    const controllerId = new mongoose.Types.ObjectId();
    const first = runningGithubDoc({ controllerId });
    await collection().insertOne(first);

    await expect(
      collection().insertOne(runningGithubDoc({ controllerId })),
    ).rejects.toMatchObject({ code: 11000 });

    await expect(
      collection().insertOne(runningGithubDoc({ controllerId, kind: 'installWorkload' })),
    ).resolves.toBeTruthy();
    await expect(
      collection().insertOne(runningGithubDoc({ controllerId, status: 'SUCCEEDED' })),
    ).resolves.toBeTruthy();
    await expect(
      collection().insertOne(
        runningGithubDoc({ controllerId: new mongoose.Types.ObjectId() }),
      ),
    ).resolves.toBeTruthy();
    // SUCCEEDED/FAILED githubSetup rows are not limited per controller
    await expect(
      collection().insertOne(runningGithubDoc({ controllerId, status: 'FAILED' })),
    ).resolves.toBeTruthy();
  });

  it('replaces a default-named same-key legacy index with the fixed name', async () => {
    await collection().createIndex({ controllerId: 1, kind: 1 });
    expect(
      (await collection().indexes()).some(
        (index) => index.name === 'controllerId_1_kind_1',
      ),
    ).toBe(true);

    await runMigration();

    const indexes = await collection().indexes();
    expect(indexes.some((index) => index.name === 'controllerId_1_kind_1')).toBe(false);
    const target = indexes.find(
      (index) => index.name === GITHUB_RUNNING_INDEX.options.name,
    );
    expect(target).toMatchObject({
      key: { controllerId: 1, kind: 1 },
      unique: true,
      partialFilterExpression: { kind: 'githubSetup', status: 'RUNNING' },
    });
  });
});
