import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import * as migration from './027-harness-runtime-config.js';

function makeCollection(rows: Array<Record<string, unknown>>) {
  return {
    rows,
    find: vi.fn((filter?: Record<string, unknown>) => ({
      toArray: async () => rows.filter((r) => {
        if (!filter) return true;
        return Object.entries(filter).every(([k, v]) => r[k] === v);
      }),
    })),
    updateOne: vi.fn(async (filter: Record<string, unknown>, update: { $set: Record<string, unknown> }) => {
      const row = rows.find((r) => r._id === filter._id);
      if (!row) return { modifiedCount: 0 };
      Object.assign(row, update.$set);
      return { modifiedCount: 1 };
    }),
    updateMany: vi.fn(async (filter: Record<string, unknown>, update: { $set: Record<string, unknown> }) => {
      let modifiedCount = 0;
      for (const row of rows) {
        const matchKind = !filter.workloadKind || row.workloadKind === filter.workloadKind;
        const matchNull = Array.isArray((filter as { $or?: unknown[] }).$or)
          ? ((filter as { $or: Array<Record<string, unknown>> }).$or).some((cond) =>
              Object.entries(cond).some(([k, v]) => v === null ? row[k] == null : (v as { $exists?: boolean }).$exists === false && row[k] === undefined))
          : true;
        if (matchKind && matchNull) {
          Object.assign(row, update.$set);
          modifiedCount += 1;
        }
      }
      return { modifiedCount };
    }),
  };
}

describe('migration 027 harness runtime config', () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it('幂等补齐默认字段、preset 强制 ACP、不覆盖已有合法值', async () => {
    const workloads = [
      { _id: '1', workloadKind: 'harness' },
      { _id: '2', workloadKind: 'harness', isPreset: true, protocolMode: 'PTY_CLI' },
      { _id: '3', workloadKind: 'harness', protocolMode: 'PTY_CLI', ptyCliCommand: ['cli'], hookEnvName: 'HOOK' },
      { _id: '4', workloadKind: 'standard', protocolMode: 'PTY_CLI' },
    ];
    const configs = [{ _id: 'c1', harnessKey: 'opencode' }];
    const wc = makeCollection(workloads);
    const cc = makeCollection(configs);
    vi.spyOn(mongoose.connection, 'collection').mockImplementation(((name: string) => name === 'cloudworkloads' ? wc : cc) as never);
    await migration.run();
    expect(workloads[0]).toMatchObject({ protocolMode: 'ACP', ptyCliCommand: [], hookEnvName: null });
    expect(workloads[1]).toMatchObject({ protocolMode: 'ACP' });
    expect(workloads[2]).toMatchObject({ protocolMode: 'PTY_CLI', ptyCliCommand: ['cli'], hookEnvName: 'HOOK' });
    expect(workloads[3].protocolMode).toBe('PTY_CLI');
    expect(configs[0]).toMatchObject({ tuiAttachCommand: [] });
    // 重跑无副作用
    await migration.run();
    expect(workloads[0]).toMatchObject({ protocolMode: 'ACP', ptyCliCommand: [], hookEnvName: null });
  });
});
