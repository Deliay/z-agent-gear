import { describe, it, expect, vi, afterEach } from 'vitest';
import mongoose from 'mongoose';
import * as migration from './010-issues-linkage-indexes.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('migration 010 issues linkage indexes', () => {
  it('exposes the migration name', () => {
    expect(migration.name).toBe('010-issues-linkage-indexes');
  });

  it('creates linkage / trigger plain indexes only（唯一索引由 031/032 拥有）', async () => {
    const createIndex = vi.fn().mockResolvedValue('ok');
    vi.spyOn(mongoose.connection, 'collection').mockReturnValue({ createIndex } as never);

    await migration.run();

    const collections = vi.mocked(mongoose.connection.collection).mock.calls.map((c) => c[0]);
    expect(collections).toEqual(['cloud_host_issues_linkages', 'issue_workflow_triggers']);
    expect(createIndex).not.toHaveBeenCalledWith(
      expect.objectContaining({ labelNameLower: 1 }),
      expect.objectContaining({ unique: true }),
    );
    expect(createIndex).not.toHaveBeenCalledWith(
      expect.objectContaining({ issueId: 1 }),
      expect.objectContaining({ unique: true }),
    );
    expect(createIndex).toHaveBeenCalledWith({ userId: 1 });
    expect(createIndex).toHaveBeenCalledWith({ repoFullNames: 1 });
    expect(createIndex).toHaveBeenCalledWith({ controllerId: 1, status: 1 });
    expect(createIndex).toHaveBeenCalledWith({ status: 1, updatedAt: -1 });
  });

  it('失败上抛，迁移下次启动重试', async () => {
    const createIndex = vi.fn().mockRejectedValue(new Error('E11000 duplicate key'));
    vi.spyOn(mongoose.connection, 'collection').mockReturnValue({ createIndex } as never);

    await expect(migration.run()).rejects.toThrow('E11000');
  });
});
