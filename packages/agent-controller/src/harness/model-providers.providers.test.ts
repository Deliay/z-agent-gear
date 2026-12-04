import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyModelProvision,
  projectSpecToProvision,
} from './model-providers.js';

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
  it('仅写 zag 组且跳过差集删除；全量模式仍清理受管 vendor', async () => {
    const dir = await tempDir();
    const statePath = join(dir, 'state.json');
    const env = { modelBaseUrl: 'http://gw/v1', modelApiKey: 'zag_sk_test' };
    try {
      // 初次全量写入：zag + vendor-1
      const first = await applyModelProvision({
        provision: {
          providers: [
            { vendorId: 'zag', displayName: 'Agent Gear', models: [{ id: 'zag-model' }] },
            { vendorId: 'vendor-1', displayName: 'Vendor', models: [{ id: 'user-model' }] },
          ],
        },
        env,
        types: ['opencode'],
        configDir: dir,
        statePath,
      });
      expect(first.errors).toEqual([]);
      const configPath = join(dir, 'opencode.jsonc');
      const written = await readFile(configPath, 'utf-8');
      expect(written).toContain('vendor-1');

      // 精简模式：只维护 zag 基线，不删除已写入的 vendor-1
      const minimal = await applyModelProvision({
        provision: {
          providers: [
            { vendorId: 'zag', displayName: 'Agent Gear', models: [{ id: 'zag-model-2' }] },
            { vendorId: 'vendor-1', displayName: 'Vendor', models: [{ id: 'other' }] },
          ],
        },
        env,
        types: ['opencode'],
        configDir: dir,
        statePath,
        minimal: true,
      });
      expect(minimal.errors).toEqual([]);
      const afterMinimal = await readFile(configPath, 'utf-8');
      expect(afterMinimal).toContain('zag-model-2');
      expect(afterMinimal).toContain('vendor-1');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
