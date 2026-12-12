import { describe, it, expect } from 'vitest';
import { parseHarnessRequest } from './internal-api.js';
import { InMemoryWorkloadRepository } from '../repositories/workload-repository.js';

function body(overrides: Record<string, unknown> = {}) {
  return {
    purpose: 'harness',
    hostId: 'host-1',
    refId: 'ck-1',
    userId: 'user-1',
    hostName: 'pc',
    harnessTypes: ['my_agent'],
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    agentGearMinVersion: '2.30.0',
    secrets: {
      hostEndpoint: 'wss://controller.example.com',
      hostKey: 'zag_k_1_x',
      modelApiKey: 'zag_sk_x',
      modelBaseUrl: 'http://admin-api:8002/v1',
      modelIds: '["a"]',
      defaultWorkspace: '/home/worker/workspace',
    },
    ...overrides,
  };
}

const deps = { resolveGlobalWorkspaceId: async () => 'ws-global' };

function workload(key: string, workloadKind = 'harness') {
  return {
    id: `id-${key}`,
    name: key,
    initScript: null,
    postScript: null,
    workloadKind,
    harnessKey: key,
    acpCommand: 'cmd',
    acpArgs: [],
    probeCommand: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe('parseHarnessRequest harness specs (T-CC-HS-PARSE)', () => {
  it('自定义 key 缺 harnessSpecs / 集合不一致 / 非法字段 → null', async () => {
    await expect(parseHarnessRequest(body(), deps)).resolves.toBeNull();
    await expect(
      parseHarnessRequest(
        body({
          harnessTypes: ['a', 'b'],
          harnessSpecs: [{ key: 'a', command: 'x', args: [] }],
        }),
        deps,
      ),
    ).resolves.toBeNull();
    await expect(
      parseHarnessRequest(
        body({
          harnessSpecs: [{ key: 'my_agent', command: '', args: [] }],
        }),
        deps,
      ),
    ).resolves.toBeNull();
  });

  it('内置 key 无 specs 兼容；自定义 key 带一致 specs 通过', async () => {
    const builtin = await parseHarnessRequest(
      body({ harnessTypes: ['opencode'], harnessSpecs: undefined }),
      deps,
    );
    expect(builtin?.harnessTypes).toEqual(['opencode']);
    expect(builtin?.harnessSpecs).toBeNull();

    const custom = await parseHarnessRequest(
      body({
        harnessSpecs: [
          { key: 'my_agent', displayName: 'My Agent', command: 'my-agent', args: [] },
        ],
      }),
      deps,
    );
    expect(custom?.harnessTypes).toEqual(['my_agent']);
    expect(custom?.harnessSpecs?.[0]?.key).toBe('my_agent');
  });

  it('镜像空集合降级格式校验；镜像返回非 harness 行 → null', async () => {
    const emptyRepo = new InMemoryWorkloadRepository();
    const degraded = await parseHarnessRequest(
      body({
        harnessSpecs: [
          { key: 'my_agent', displayName: 'My Agent', command: 'my-agent', args: [] },
        ],
      }),
      { ...deps, workloadRepository: emptyRepo },
    );
    expect(degraded?.harnessTypes).toEqual(['my_agent']);

    const wrongKind = new InMemoryWorkloadRepository([workload('my_agent', 'standard')]);
    const rejected = await parseHarnessRequest(
      body({
        harnessSpecs: [
          { key: 'my_agent', displayName: 'My Agent', command: 'my-agent', args: [] },
        ],
      }),
      { ...deps, workloadRepository: wrongKind },
    );
    expect(rejected).toBeNull();

    const okRepo = new InMemoryWorkloadRepository([workload('my_agent')]);
    const accepted = await parseHarnessRequest(
      body({
        harnessSpecs: [
          { key: 'my_agent', displayName: 'My Agent', command: 'my-agent', args: [] },
        ],
      }),
      { ...deps, workloadRepository: okRepo },
    );
    expect(accepted?.harnessTypes).toEqual(['my_agent']);
  });
});
