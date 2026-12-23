import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';

vi.mock('../observability/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../observability/logger.js')>();
  const child = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  return {
    ...actual,
    logger: { child: () => child, debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
});

import { logger } from '../observability/logger.js';
import * as migration from './005-cloudcontainers-inspection-indexes.js';

const childLog = logger.child({}) as unknown as {
  info: ReturnType<typeof vi.fn>;
};

let createIndex: ReturnType<typeof vi.fn>;
let collectionSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  createIndex = vi.fn().mockResolvedValue('ok');
  collectionSpy = vi
    .spyOn(mongoose.connection, 'collection')
    .mockReturnValue({ createIndex } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('migration 005-cloudcontainers-inspection-indexes', () => {
  it('T-CSS-MIG1: exposes the migration name and creates the five named indexes with exact definitions', async () => {
    expect(migration.name).toBe('005-cloudcontainers-inspection-indexes');

    await migration.run();

    expect(collectionSpy).toHaveBeenCalledWith('cloudcontainers');
    expect(createIndex).toHaveBeenCalledTimes(5);
    expect(createIndex).toHaveBeenNthCalledWith(
      1,
      { hostId: 1, createdAt: -1 },
      { name: 'cloud_container_host_created' },
    );
    expect(createIndex).toHaveBeenNthCalledWith(
      2,
      { status: 1, updatedAt: 1 },
      { name: 'cloud_container_status_updated' },
    );
    expect(createIndex).toHaveBeenNthCalledWith(
      3,
      { storageArchiveStatus: 1, updatedAt: 1 },
      {
        name: 'cloud_container_archive_inflight',
        partialFilterExpression: {
          storageId: { $type: 'string' },
          storageArchiveStatus: { $in: ['pending', 'running'] },
        },
      },
    );
    expect(createIndex).toHaveBeenNthCalledWith(
      4,
      { status: 1, storageArchiveStatus: 1, connectedAt: 1 },
      {
        name: 'cloud_container_archive_start',
        partialFilterExpression: {
          storageId: { $type: 'string' },
          connectedAt: { $type: 'date' },
          storagePvcName: { $type: 'string' },
        },
      },
    );
    expect(createIndex).toHaveBeenNthCalledWith(
      5,
      { status: 1, storageArchiveStatus: 1, storageArchiveCallbackDeliveredAt: 1 },
      {
        name: 'cloud_container_archive_callback',
        partialFilterExpression: {
          storageId: { $type: 'string' },
          storageArchiveStatus: { $in: ['succeeded', 'failed'] },
        },
      },
    );
  });

  it('T-CSS-MIG2: only creates indexes (no document writes) and is safe to run twice', async () => {
    const collection = { createIndex };
    collectionSpy.mockReturnValue(collection as never);

    await migration.run();
    await migration.run();

    expect(collectionSpy).toHaveBeenCalledTimes(2);
    expect(createIndex).toHaveBeenCalledTimes(10);
    expect(Object.keys(collection)).toEqual(['createIndex']);
  });

  it('T-CSS-MIG3: logs structured fields through pino and propagates createIndex failures', async () => {
    await migration.run();
    expect(childLog.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'index-ensured',
        indexes: expect.arrayContaining([
          'cloud_container_host_created',
          'cloud_container_status_updated',
          'cloud_container_archive_inflight',
          'cloud_container_archive_start',
          'cloud_container_archive_callback',
        ]),
      }),
      expect.any(String),
    );

    createIndex.mockRejectedValueOnce(new Error('index build failed'));
    await expect(migration.run()).rejects.toThrow('index build failed');
  });
});
