import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  CloudControllerClient,
  CloudControllerUnavailableError,
} from './cloud-controller-client.js';

describe('CloudControllerClient', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends harness start request with bearer token', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'container-1', status: 'creating' }),
    });
    const client = new CloudControllerClient('http://cc:10004', 'internal-token');
    const result = await client.startHarness({
      hostId: 'host-1',
      controllerKeyId: 'key-1',
      containerApiKeyId: 'model-key-1',
      userId: 'user-1',
      tenantId: 'user-1',
      hostName: 'my-cloud',
      harnessTypes: ['opencode'],
      expiresAt: new Date('2026-10-22T00:00:00.000Z'),
      billingAccountId: 'account-1',
      agentGearMinVersion: '2.5.0',
      workloadPlan: [{ workloadId: 'preset-1', params: {}, implicit: false, required: true }],
      secrets: {
        hostEndpoint: 'wss://host',
        hostKey: 'zag_k_1_x',
        modelApiKey: 'zag_sk_x',
        modelBaseUrl: 'http://admin-api/v1',
        modelIds: '["a"]',
        modelContextLengths: '{"a":128000}',
        modelProviders: '{"providers":[]}',
        defaultWorkspace: '/home/worker/workspace',
      },
    });

    expect(result).toEqual({ id: 'container-1', status: 'creating' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://cc:10004/internal/containers');
    expect((init as RequestInit).headers).toMatchObject({
      Authorization: 'Bearer internal-token',
    });
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body.purpose).toBe('harness');
    expect(body.hostId).toBe('host-1');
    expect(body.workloadPlan[0].required).toBe(true);
    expect(body.secrets.hostKey).toBe('zag_k_1_x');
  });

  it('startRuntimeScript 可选 githubRepoFullName：有值才附加，缺省保持旧报文形状', async () => {
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ batchId: 'b1', logId: 'l1' }),
    });
    const client = new CloudControllerClient('http://cc:10004', 'internal-token');
    const base = {
      containerId: 'c1',
      workloadId: 'w1',
      workloadName: 'Git 项目设置',
      script: 'echo setup',
      params: {},
      source: 'system' as const,
      githubAuth: true,
    };

    await client.startRuntimeScript({ ...base, githubRepoFullName: 'owner/repo' });
    let body = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body));
    expect(body.githubRepoFullName).toBe('owner/repo');

    await client.startRuntimeScript(base);
    body = JSON.parse(String((fetchMock.mock.calls[1]![1] as RequestInit).body));
    expect('githubRepoFullName' in body).toBe(false);
  });

  it('maps network/HTTP failures to control plane unavailable', async () => {
    const client = new CloudControllerClient('http://cc', 'token');
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(client.destroyContainer('c1')).rejects.toBeInstanceOf(
      CloudControllerUnavailableError,
    );

    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
    await expect(client.listContainers()).rejects.toBeInstanceOf(
      CloudControllerUnavailableError,
    );
  });

  it('rejects missing configuration without calling fetch', async () => {
    const client = new CloudControllerClient('', '');
    await expect(client.listContainers()).rejects.toBeInstanceOf(
      CloudControllerUnavailableError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('T-UPG-CL1: upgradeAgentGear POST A.2.14（可选 targetVersion）并返回 accepted', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ accepted: true, containerId: 'container-1', currentVersion: '2.20.0' }),
    });
    const client = new CloudControllerClient('http://cc:10004', 'internal-token');
    await expect(
      client.upgradeAgentGear('container-1', { targetVersion: '2.21.0' }),
    ).resolves.toEqual({ accepted: true, containerId: 'container-1', currentVersion: '2.20.0' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://cc:10004/internal/containers/container-1/upgrade-agent-gear');
    expect((init as RequestInit).method).toBe('POST');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({ targetVersion: '2.21.0' });

    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ accepted: true }) });
    await client.upgradeAgentGear('container-1');
    expect((fetchMock.mock.calls[1][1] as RequestInit).body).toBeUndefined();
  });

  it('filters container list by hostId/userId', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => [] });
    const client = new CloudControllerClient('http://cc', 'token');
    await client.listContainers({ hostId: 'h1', userId: 'u1' });
    expect(fetchMock.mock.calls[0][0]).toBe(
      'http://cc/internal/containers?hostId=h1&userId=u1',
    );
  });

  it('pushes harness models to the container and normalizes the ack result', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ delivered: true, appliedTypes: ['opencode', 'deepseek_harness'] }),
    });
    const client = new CloudControllerClient('http://cc', 'token');
    const provision = {
      providers: [{ vendorId: 'zag', displayName: 'Agent Gear', models: [{ id: 'a' }] }],
    };

    await expect(client.pushHarnessModels('c 1', provision)).resolves.toEqual({
      delivered: true,
      appliedTypes: ['opencode', 'deepseek_harness'],
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://cc/internal/containers/c%201/harness-models');
    expect((init as RequestInit).method).toBe('POST');
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      provision,
      minimal: false,
    });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ delivered: true, appliedTypes: ['opencode'] }),
    });
    await client.pushHarnessModels('c1', provision, true);
    const [, minimalInit] = fetchMock.mock.calls[1];
    expect(JSON.parse(String((minimalInit as RequestInit).body))).toEqual({
      provision,
      minimal: true,
    });
  });

  it('returns delivered:false with reason instead of throwing', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ delivered: false, reason: 'ack_timeout' }),
    });
    const client = new CloudControllerClient('http://cc', 'token');
    await expect(
      client.pushHarnessModels('c1', { providers: [] }),
    ).resolves.toEqual({ delivered: false, reason: 'ack_timeout' });
  });

  it('maps non-2xx to CloudControllerRequestError with status/code', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ error: 'CONTAINER_NOT_ONLINE' }),
    });
    const client = new CloudControllerClient('http://cc', 'token');
    await expect(
      client.pushHarnessModels('c1', { providers: [] }),
    ).rejects.toMatchObject({ status: 409, code: 'CONTAINER_NOT_ONLINE' });
  });
});

describe('CloudControllerClient HTTP core (T-CCRL-HTTP)', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('network error, timeout and non-JSON 2xx normalize to CloudControllerUnavailableError', async () => {
    const client = new CloudControllerClient('http://cc', 'token');
    fetchMock.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(client.listContainers()).rejects.toBeInstanceOf(CloudControllerUnavailableError);

    // 2xx 非 JSON
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('not json');
      },
    });
    await expect(client.listContainers()).rejects.toBeInstanceOf(CloudControllerUnavailableError);

    // timeout via AbortController (30s default)
    vi.useFakeTimers();
    fetchMock.mockImplementationOnce(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            reject(err);
          });
        }),
    );
    const timeoutClient = new CloudControllerClient('http://cc', 'token');
    const pending = timeoutClient.listContainers();
    const assertion = expect(pending).rejects.toBeInstanceOf(CloudControllerUnavailableError);
    await vi.advanceTimersByTimeAsync(30_000);
    await assertion;
  });

  it('uses unified headers (Bearer + Content-Type) and preserves custom header override order', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => [] });
    const client = new CloudControllerClient('http://cc', 'token');
    await client.listContainers({ hostId: 'h1' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('http://cc/internal/containers?hostId=h1');
    expect((init as RequestInit).headers).toMatchObject({
      'Content-Type': 'application/json',
      Authorization: 'Bearer token',
    });

    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => [] });
    const internal = client as unknown as {
      requestCore: (path: string, init: RequestInit, strategy: string) => Promise<unknown>;
    };
    await internal.requestCore('/x', { headers: { 'X-Custom': '1' } }, 'detailed');
    expect((fetchMock.mock.calls[1]![1] as RequestInit).headers).toMatchObject({
      'Content-Type': 'application/json',
      Authorization: 'Bearer token',
      'X-Custom': '1',
    });
  });

  it('unavailable strategy maps 4xx and 5xx to Unavailable; detailed strategy preserves status/code/message', async () => {
    const client = new CloudControllerClient('http://cc', 'token');
    for (const status of [400, 404, 500]) {
      fetchMock.mockResolvedValueOnce({ ok: false, status, json: async () => ({ error: 'X' }) });
      await expect(client.listContainers()).rejects.toBeInstanceOf(CloudControllerUnavailableError);
    }

    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 409,
      json: async () => ({ error: 'CONTAINER_NOT_ONLINE', message: 'not online' }),
    });
    await expect(client.pushHarnessModels('c1', { providers: [] })).rejects.toMatchObject({
      name: 'CloudControllerRequestError',
      status: 409,
      code: 'CONTAINER_NOT_ONLINE',
      message: 'not online',
    });

    // 非 JSON body 回退 HTTP_<status>
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError('bad gateway html');
      },
    });
    await expect(client.pushHarnessModels('c1', { providers: [] })).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_502',
    });

    // 空 message 保持原样（不回填 code）
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error: 'INVALID_BODY', message: '' }),
    });
    await expect(client.pushHarnessModels('c1', { providers: [] })).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_BODY',
      message: '',
    });
  });
});
