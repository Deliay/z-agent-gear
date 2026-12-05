import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyModelProvision,
  projectSpecToProvision,
} from './model-providers.js';
import { readModelProvidersState } from './opencode-config.js';

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'providers-spec-'));
}

describe('projectSpecToProvision（D11 回退反投影）', () => {
  it('entries → ModelProvision：id/name/models 双射，禁用 entry 剔除', () => {
    const provision = projectSpecToProvision({
      entries: [
        {
          id: 'zag',
          name: 'Agent Gear',
          enabled: true,
          models: [{ id: 'kimi-k2', contextLength: 262144 }, { id: 'gpt-5.1' }],
        },
        {
          id: 'vendor-1',
          name: 'Vendor',
          enabled: true,
          models: [{ id: 'custom' }],
        },
        {
          id: 'vendor-2',
          name: 'Disabled',
          enabled: false,
          models: [{ id: 'x' }],
        },
      ],
    });
    expect(provision.providers).toEqual([
      {
        vendorId: 'zag',
        displayName: 'Agent Gear',
        models: [{ id: 'kimi-k2', contextLength: 262144 }, { id: 'gpt-5.1' }],
      },
      { vendorId: 'vendor-1', displayName: 'Vendor', models: [{ id: 'custom' }] },
    ]);
  });

  it('非正整数 contextLength 不携带', () => {
    const provision = projectSpecToProvision({
      entries: [{ id: 'zag', name: 'Agent Gear', models: [{ id: 'm', contextLength: 0 }] }],
    });
    expect(provision.providers[0].models[0]).toEqual({ id: 'm' });
  });
});

describe('applyModelProvision minimal 精简模式（T-PRVM1）', () => {
  it('仅写 opencode 的 zag 基线，保留 vendor 状态与 dsh；全量模式仍清理受管 vendor', async () => {
    const dir = await tempDir();
    const statePath = join(dir, 'state.json');
    const dshHome = join(dir, 'dsh');
    const env = { modelBaseUrl: 'http://gw/v1', modelApiKey: 'zag_sk_test' };
    try {
      // 初次全量写入：zag + vendor-1（opencode 与 dsh 双通道）
      const first = await applyModelProvision({
        provision: {
          providers: [
            { vendorId: 'zag', displayName: 'Agent Gear', models: [{ id: 'zag-model' }] },
            { vendorId: 'vendor-1', displayName: 'Vendor', models: [{ id: 'user-model' }] },
          ],
        },
        env,
        types: ['opencode', 'deepseek_harness'],
        configDir: dir,
        dshHome,
        statePath,
      });
      expect(first.errors).toEqual([]);
      const configPath = join(dir, 'opencode.jsonc');
      const dshPatchPath = join(dshHome, 'profiles', 'acp', 'cordis.patch.yml');
      const written = await readFile(configPath, 'utf-8');
      expect(written).toContain('vendor-1');
      const dshBefore = await readFile(dshPatchPath, 'utf-8');
      expect(dshBefore).toContain('vendor-1');
      expect(await readModelProvidersState(statePath)).toEqual(
        expect.arrayContaining(['zag', 'vendor-1']),
      );

      // 精简模式：只维护 opencode 的 zag 基线；不删 vendor-1、不覆盖状态文件、不触碰 dsh
      const minimal = await applyModelProvision({
        provision: {
          providers: [
            { vendorId: 'zag', displayName: 'Agent Gear', models: [{ id: 'zag-model-2' }] },
            { vendorId: 'vendor-1', displayName: 'Vendor', models: [{ id: 'other' }] },
          ],
        },
        env,
        types: ['opencode', 'deepseek_harness'],
        configDir: dir,
        dshHome,
        statePath,
        minimal: true,
      });
      expect(minimal.errors).toEqual([]);
      // dsh 整体替换语义会删除用户 Provider：精简模式必须跳过，返回只应用 opencode
      expect(minimal.appliedTypes).toEqual(['opencode']);
      const afterMinimal = await readFile(configPath, 'utf-8');
      expect(afterMinimal).toContain('zag-model-2');
      expect(afterMinimal).toContain('vendor-1');
      expect(await readFile(dshPatchPath, 'utf-8')).toBe(dshBefore);
      // 状态文件保留上次全量 vendor 列表，供后续全量差集清理
      expect(await readModelProvidersState(statePath)).toEqual(
        expect.arrayContaining(['zag', 'vendor-1']),
      );

      // 全量模式恢复：vendor-1 已从载荷移除 → opencode / dsh 都必须清理
      const fullAgain = await applyModelProvision({
        provision: {
          providers: [{ vendorId: 'zag', displayName: 'Agent Gear', models: [{ id: 'zag-model-3' }] }],
        },
        env,
        types: ['opencode', 'deepseek_harness'],
        configDir: dir,
        dshHome,
        statePath,
      });
      expect(fullAgain.errors).toEqual([]);
      expect(await readFile(configPath, 'utf-8')).not.toContain('vendor-1');
      expect(await readFile(dshPatchPath, 'utf-8')).not.toContain('vendor-1');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
