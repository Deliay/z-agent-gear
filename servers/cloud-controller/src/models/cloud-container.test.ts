import { describe, expect, it } from 'vitest';
import { CloudContainer } from './cloud-container.js';

type SchemaIndexTuple = [Record<string, unknown>, Record<string, unknown>?];

function normalizeIndexes(raw: unknown): SchemaIndexTuple[] {
  return raw as SchemaIndexTuple[];
}

function findIndexByName(indexes: SchemaIndexTuple[], name: string): SchemaIndexTuple | undefined {
  return indexes.find((entry) => entry[1]?.name === name);
}

describe('CloudContainer model schema', () => {
  it('T-CSS-MODEL1: declares storageArchiveCallbackDeliveredAt with default null', () => {
    const path = CloudContainer.schema.path('storageArchiveCallbackDeliveredAt');
    expect(path).toBeDefined();
    expect(path?.instance).toBe('Date');
    expect(path?.options.default).toBeNull();
    expect(CloudContainer.collection.name).toBe('cloudcontainers');
  });

  it('T-CSS-MODEL2: declares the five named composite/partial indexes with exact definitions', () => {
    const indexes = normalizeIndexes(CloudContainer.schema.indexes());

    expect(findIndexByName(indexes, 'cloud_container_host_created')?.[0]).toEqual({
      hostId: 1,
      createdAt: -1,
    });
    expect(findIndexByName(indexes, 'cloud_container_status_updated')?.[0]).toEqual({
      status: 1,
      updatedAt: 1,
    });

    const inflight = findIndexByName(indexes, 'cloud_container_archive_inflight');
    expect(inflight?.[0]).toEqual({ storageArchiveStatus: 1, updatedAt: 1 });
    expect(inflight?.[1]?.partialFilterExpression).toEqual({
      storageId: { $type: 'string' },
      storageArchiveStatus: { $in: ['pending', 'running'] },
    });

    const start = findIndexByName(indexes, 'cloud_container_archive_start');
    expect(start?.[0]).toEqual({ status: 1, storageArchiveStatus: 1, connectedAt: 1 });
    expect(start?.[1]?.partialFilterExpression).toEqual({
      storageId: { $type: 'string' },
      connectedAt: { $type: 'date' },
      storagePvcName: { $type: 'string' },
    });

    const callback = findIndexByName(indexes, 'cloud_container_archive_callback');
    expect(callback?.[0]).toEqual({
      status: 1,
      storageArchiveStatus: 1,
      storageArchiveCallbackDeliveredAt: 1,
    });
    expect(callback?.[1]?.partialFilterExpression).toEqual({
      storageId: { $type: 'string' },
      storageArchiveStatus: { $in: ['succeeded', 'failed'] },
    });
  });

  it('T-CSS-MODEL3: keeps existing unique name and single-field indexes and uses legal partial syntax', () => {
    const indexes = normalizeIndexes(CloudContainer.schema.indexes());

    expect(
      indexes.some(
        ([key, options]) =>
          Object.keys(key).length === 1 && key.name === 1 && options?.unique === true,
      ),
    ).toBe(true);
    for (const field of ['status', 'tenantId', 'workspaceId', 'hostId', 'storageId']) {
      expect(
        indexes.some(
          ([key, options]) =>
            Object.keys(key).length === 1 && key[field] === 1 && options?.unique !== true,
        ),
        `missing single-field index on ${field}`,
      ).toBe(true);
    }

    for (const name of [
      'cloud_container_archive_inflight',
      'cloud_container_archive_start',
      'cloud_container_archive_callback',
    ]) {
      const partial = findIndexByName(indexes, name)?.[1]?.partialFilterExpression as Record<
        string,
        unknown
      >;
      const serialized = JSON.stringify(partial);
      expect(serialized).not.toContain('$eq');
      expect(serialized).not.toContain('$ne');
    }
  });
});
