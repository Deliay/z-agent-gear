import { describe, it, expect } from 'vitest';

/**
 * cloud-controller 内部 Harness 规格协议（CC-HS 节选）。
 *
 * 契约：`contracts/cloud-controller-websocket.md`
 * - `POST /internal/containers` 接受 `harnessSpecs`（引导快照），非法返回 400 INVALID_HARNESS；
 * - `POST /internal/harness-specs/refresh` 按 key 刷新，无匹配返回 delivered:0。
 */
const BASE = process.env.CLOUD_CONTROLLER_URL || 'http://localhost:10004';
const TOKEN = process.env.CLOUD_CONTROLLER_INTERNAL_TOKEN;

function req(path: string, init: RequestInit = {}, withAuth = true): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (withAuth) headers.Authorization = `Bearer ${TOKEN}`;
  return fetch(`${BASE}${path}`, { ...init, headers });
}

function harnessPayload(overrides: Record<string, unknown> = {}) {
  return {
    purpose: 'harness',
    hostId: `hs-host-${Date.now().toString(36)}`,
    refId: 'ck-hs',
    userId: 'user-hs',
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
    workloadPlan: [],
    ...overrides,
  };
}

describe.skipIf(!TOKEN)('cloud-controller harness specs protocol (CC-HS)', () => {
  it('CC-HS1: 合法 harnessSpecs → 201 且 harnessTypes 落库', async () => {
    const res = await req('/internal/containers', {
      method: 'POST',
      body: JSON.stringify(
        harnessPayload({
          harnessSpecs: [
            {
              key: 'my_agent',
              displayName: 'My Agent',
              command: 'my-agent',
              args: ['--acp'],
              probeCommand: 'my-agent --version',
            },
          ],
        }),
      ),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; harnessTypes: string[] };
    expect(body.harnessTypes).toEqual(['my_agent']);
    await req(`/internal/containers/${body.id}?reason=cleanup`, { method: 'DELETE' });
  }, 30_000);

  it('CC-HS2/HS3: 集合不一致 / 非法 spec 字段 → 400 INVALID_HARNESS', async () => {
    const mismatch = await req('/internal/containers', {
      method: 'POST',
      body: JSON.stringify(
        harnessPayload({ harnessTypes: ['a', 'my_agent'], harnessSpecs: [
          { key: 'my_agent', displayName: 'My Agent', command: 'my-agent', args: [] },
        ] }),
      ),
    });
    expect(mismatch.status).toBe(400);
    expect(((await mismatch.json()) as { error: string }).error).toBe('INVALID_HARNESS');

    const invalidField = await req('/internal/containers', {
      method: 'POST',
      body: JSON.stringify(
        harnessPayload({ harnessSpecs: [
          { key: 'my_agent', displayName: 'My Agent', command: '', args: [] },
        ] }),
      ),
    });
    expect(invalidField.status).toBe(400);
    expect(((await invalidField.json()) as { error: string }).error).toBe('INVALID_HARNESS');
  }, 30_000);

  it('CC-HS4/HS5: 内置旧载荷无 harnessSpecs 仍 201；自定义 key 缺 specs → 400，带 specs → 201', async () => {
    const legacy = await req('/internal/containers', {
      method: 'POST',
      body: JSON.stringify(harnessPayload({ harnessTypes: ['opencode'] })),
    });
    expect(legacy.status).toBe(201);
    const body = (await legacy.json()) as { id: string };
    await req(`/internal/containers/${body.id}?reason=cleanup`, { method: 'DELETE' });

    const customNoSpecs = await req('/internal/containers', {
      method: 'POST',
      body: JSON.stringify(harnessPayload({ harnessTypes: ['custom_key'] })),
    });
    expect(customNoSpecs.status).toBe(400);
    expect(((await customNoSpecs.json()) as { error: string }).error).toBe('INVALID_HARNESS');

    const customWithSpecs = await req('/internal/containers', {
      method: 'POST',
      body: JSON.stringify(
        harnessPayload({
          harnessTypes: ['custom_key'],
          harnessSpecs: [
            {
              key: 'custom_key',
              displayName: 'Custom',
              command: 'custom',
              args: [],
              probeCommand: null,
            },
          ],
        }),
      ),
    });
    expect(customWithSpecs.status).toBe(201);
    const customBody = (await customWithSpecs.json()) as { id: string };
    await req(`/internal/containers/${customBody.id}?reason=cleanup`, { method: 'DELETE' });
  }, 30_000);

  it('CC-HS8: refresh 端点返回 {delivered,skipped}；非法 key 400；无匹配 delivered:0', async () => {
    const invalid = await req('/internal/harness-specs/refresh', {
      method: 'POST',
      body: JSON.stringify({ harnessKey: 'Bad_Key' }),
    });
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as { error: string }).error).toBe('INVALID_HARNESS_KEY');

    const noMatch = await req('/internal/harness-specs/refresh', {
      method: 'POST',
      body: JSON.stringify({ harnessKey: `no_match_${Date.now().toString(36)}` }),
    });
    expect(noMatch.status).toBe(200);
    expect(await noMatch.json()).toEqual({ delivered: 0, skipped: 0 });
  }, 30_000);
});
