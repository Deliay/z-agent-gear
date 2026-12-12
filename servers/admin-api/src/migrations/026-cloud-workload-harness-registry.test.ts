import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { BUILTIN_HARNESS_DEFINITIONS, run } from './026-cloud-workload-harness-registry.js';
import { connectTestDb, clearTestDb, disconnectTestDb } from '../services/billing/testing/mongo.js';

const workloads = () => mongoose.connection.collection('cloudworkloads');
const configs = () => mongoose.connection.collection('harnessconfigs');

describe('migration 026-cloud-workload-harness-registry（T-MIG026）', () => {
  beforeAll(async () => {
    await connectTestDb();
  }, 60000);
  afterAll(async () => {
    await disconnectTestDb();
  });
  beforeEach(async () => {
    await clearTestDb();
  });

  async function seedBuiltinRows() {
    const now = new Date();
    for (const definition of BUILTIN_HARNESS_DEFINITIONS) {
      await workloads().insertOne({
        name: definition.displayName,
        presetKey: definition.presetKey,
        workloadKind: 'harness',
        harnessType: definition.harnessKey,
        isPreset: true,
        initScript: 'echo ok',
        postScript: null,
        paramSchema: [],
        dependsOnWorkloadIds: [],
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  it('T-MIG026-1: 内置 3 行补齐注册字段但不覆盖已有配置', async () => {
    await seedBuiltinRows();
    await workloads().updateOne(
      { presetKey: 'harness-opencode' },
      { $set: { displayName: '自定义名', acpCommand: 'custom-opencode' } },
    );

    await run();
    const opencode = await workloads().findOne({ presetKey: 'harness-opencode' });
    expect(opencode).toMatchObject({
      harnessKey: 'opencode',
      displayName: '自定义名',
      acpCommand: 'custom-opencode',
      probeCommand: 'opencode -v',
    });
    const kimi = await workloads().findOne({ presetKey: 'harness-kimi-code' });
    expect(kimi).toMatchObject({ harnessKey: 'kimi_code', acpCommand: 'kimi' });
    const deepseek = await workloads().findOne({ presetKey: 'harness-deepseek-harness' });
    expect(deepseek).toMatchObject({ harnessKey: 'deepseek_harness', acpCommand: 'dsh' });
  }, 30_000);

  it('T-MIG026-2: 存量行回填 visibility=public 与 visibleTenantIds=[]', async () => {
    await workloads().insertOne({
      name: 'legacy-std',
      initScript: 'echo ok',
      workloadKind: 'standard',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await run();
    const doc = await workloads().findOne({ name: 'legacy-std' });
    expect(doc?.visibility).toBe('public');
    expect(doc?.visibleTenantIds).toEqual([]);
  }, 30_000);

  it('T-MIG026-3: harnessconfigs 大写 harnessType 迁移为小写 harnessKey 且可重入', async () => {
    await configs().insertOne({
      harnessType: 'OPENCODE',
      compactCommand: '/c',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // 旧索引（如果存在）应被删除；先显式创建以验证迁移行为
    await configs().createIndex({ harnessType: 1 }, { unique: true, name: 'uniq_harness_config_type' });

    await run();
    const migrated = await configs().findOne({ harnessKey: 'opencode' });
    expect(migrated).toMatchObject({ harnessType: 'OPENCODE', compactCommand: '/c' });

    const indexes = await configs().indexes();
    expect(indexes.some((index) => index.name === 'uniq_harness_config_type')).toBe(false);
    expect(indexes.some((index) => index.name === 'uniq_harness_config_key')).toBe(true);

    // 重跑不产生重复行、不覆盖压缩指令
    await configs().updateOne({ harnessKey: 'opencode' }, { $set: { compactCommand: '/custom' } });
    await run();
    expect(await configs().countDocuments({ harnessKey: 'opencode' })).toBe(1);
    expect((await configs().findOne({ harnessKey: 'opencode' }))?.compactCommand).toBe('/custom');
  }, 30_000);

  it('T-MIG026-4: 建立 harnessKey 唯一与可见性索引', async () => {
    await run();
    const indexes = await workloads().indexes();
    expect(indexes.some((index) => index.name === 'uniq_cloud_workload_harness_key')).toBe(true);
    expect(indexes.some((index) => index.name === 'cloud_workload_visibility')).toBe(true);
  }, 30_000);
});
