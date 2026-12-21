import { afterEach, describe, it, expect } from 'vitest';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { AgentApiClient, buildTerminalStorageState } from './agent-api-client.js';

const TOKEN = 'test-internal-token';

interface CapturedRequest {
  method: string;
  url: string;
  authorization: string | undefined;
  contentType: string | undefined;
  body: string;
}

const servers: HttpServer[] = [];

async function startServer(
  handler: (req: CapturedRequest, res: import('node:http').ServerResponse) => void,
): Promise<{ baseUrl: string; requests: CapturedRequest[] }> {
  const requests: CapturedRequest[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const captured: CapturedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        authorization: req.headers.authorization,
        contentType: req.headers['content-type'],
        body,
      };
      requests.push(captured);
      handler(captured, res);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}`, requests };
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

describe('AgentApiClient', () => {
  it('T-CC19/T-CC21: ready 回调携带 Bearer 与宿主 ID 路径', async () => {
    const { baseUrl, requests } = await startServer((_req, res) => {
      res.statusCode = 200;
      res.end('{}');
    });
    const client = new AgentApiClient({ baseUrl, token: TOKEN });

    await client.notifyReady('host-1');

    expect(requests).toHaveLength(1);
    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.url).toBe('/internal/cloud-hosts/host-1/ready');
    expect(requests[0]!.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('T-CC20: terminal 回调发送 status/reason 与 Bearer', async () => {
    const { baseUrl, requests } = await startServer((_req, res) => {
      res.statusCode = 204;
      res.end();
    });
    const client = new AgentApiClient({ baseUrl, token: TOKEN });

    await client.notifyTerminal('host-1', 'failed', '容器异常退出');

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe('/internal/cloud-hosts/host-1/terminal');
    expect(requests[0]!.authorization).toBe(`Bearer ${TOKEN}`);
    expect(requests[0]!.contentType).toContain('application/json');
    expect(JSON.parse(requests[0]!.body)).toEqual({
      status: 'failed',
      reason: '容器异常退出',
    });
  });

  it('T-CC20: 非 2xx 抛出错误（由调用方告警，不阻断生命周期）', async () => {
    const { baseUrl } = await startServer((_req, res) => {
      res.statusCode = 500;
      res.end('boom');
    });
    const client = new AgentApiClient({ baseUrl, token: TOKEN });

    await expect(client.notifyReady('host-1')).rejects.toThrow(/500/);
  });

  it('T-CC21: 超时经 AbortController 中断，不无限等待', async () => {
    // 不写响应：请求会挂起，只能由客户端超时中断。
    const { baseUrl } = await startServer(() => {});
    const client = new AgentApiClient({ baseUrl, token: TOKEN, timeoutMs: 50 });

    const started = Date.now();
    await expect(client.notifyReady('host-1')).rejects.toThrow(/timeout|abort/i);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('AGENT_API_URL 未配置时 no-op（不发起请求）', async () => {
    const { baseUrl, requests } = await startServer((_req, res) => {
      res.statusCode = 200;
      res.end('{}');
    });
    const client = new AgentApiClient({ baseUrl: '', token: TOKEN });
    expect(client.configured).toBe(false);

    await client.notifyReady('host-1');
    await client.notifyTerminal('host-1', 'stopped');

    expect(requests).toHaveLength(0);
    // 防御性：baseUrl 仍保持可用，避免路径污染
    expect(baseUrl.startsWith('http')).toBe(true);
  });

  it('宿主 ID 在路径中安全编码', async () => {
    const { baseUrl, requests } = await startServer((_req, res) => {
      res.statusCode = 200;
      res.end('{}');
    });
    const client = new AgentApiClient({ baseUrl, token: TOKEN });

    await client.notifyReady('host/with space');

    expect(requests[0]!.url).toBe('/internal/cloud-hosts/host%2Fwith%20space/ready');
  });

  it('T-CC-AR2: terminal 回调携带 storage{id,archiveStatus}；未挂载时不携带', async () => {
    const { baseUrl, requests } = await startServer((_req, res) => {
      res.statusCode = 200;
      res.end('{}');
    });
    const client = new AgentApiClient({ baseUrl, token: TOKEN });

    await client.notifyTerminal('host-1', 'stopped', '强制销毁', {
      id: 'storage-1',
      archiveStatus: 'pending',
    });
    expect(JSON.parse(requests[0]!.body)).toEqual({
      status: 'stopped',
      reason: '强制销毁',
      storage: { id: 'storage-1', archiveStatus: 'pending' },
    });

    await client.notifyTerminal('host-1', 'stopped');
    expect(JSON.parse(requests[1]!.body)).toEqual({ status: 'stopped' });
  });

  it('T-CC-AR2/U1: 归档/用量回调路径 + Bearer', async () => {
    const { baseUrl, requests } = await startServer((_req, res) => {
      res.statusCode = 200;
      res.end('{}');
    });
    const client = new AgentApiClient({ baseUrl, token: TOKEN });

    await client.notifyStorageArchive('s/1', {
      archiveId: 'a1',
      status: 'SUCCEEDED',
    });
    await client.notifyStorageUsage('s1', { usageBytes: 10 });

    expect(requests[0]!.url).toBe('/internal/cloud-storages/s%2F1/archives');
    expect(requests[1]!.url).toBe('/internal/cloud-storages/s1/usage');
    expect(requests[0]!.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(requests[0]!.body)).toEqual({ archiveId: 'a1', status: 'SUCCEEDED' });
  });

  it('T-CC-AR2: 存储回调 4 次退避重试后成功', async () => {
    let attempts = 0;
    const { baseUrl, requests } = await startServer((_req, res) => {
      attempts += 1;
      res.statusCode = attempts < 3 ? 500 : 200;
      res.end('{}');
    });
    const client = new AgentApiClient({
      baseUrl,
      token: TOKEN,
      storageRetryDelaysMs: [0, 0, 0, 0],
    });

    await client.notifyStorageArchive('s1', { archiveId: 'a1' });
    expect(requests).toHaveLength(3);
  });

  it('T-CC-AR2: 存储回调超过重试次数后抛错（仅告警）', async () => {
    let attempts = 0;
    const { baseUrl } = await startServer((_req, res) => {
      attempts += 1;
      res.statusCode = 500;
      res.end('boom');
    });
    const client = new AgentApiClient({
      baseUrl,
      token: TOKEN,
      storageRetryDelaysMs: [0, 0],
    });

    await expect(client.notifyStorageUsage('s1', { usageBytes: 1 })).rejects.toThrow(/500/);
    expect(attempts).toBe(2);
  });

  it('deliverReadyOnce/deliverTerminalOnce classify 2xx/4xx/429/5xx and timeout without throwing', async () => {
    let status = 200;
    const { baseUrl, requests } = await startServer((_req, res) => {
      res.statusCode = status;
      res.end('{}');
    });
    const client = new AgentApiClient({ baseUrl, token: TOKEN, timeoutMs: 50 });

    expect(await client.deliverReadyOnce('host-1')).toEqual({ ok: true });
    expect(requests[0]!.url).toBe('/internal/cloud-hosts/host-1/ready');

    expect(
      await client.deliverTerminalOnce('host-1', 'failed', 'boom', {
        id: 's1',
        archiveStatus: 'pending',
        archiveId: 'a1',
        archiveSkipped: true,
      }),
    ).toEqual({ ok: true });
    expect(JSON.parse(requests[1]!.body)).toEqual({
      status: 'failed',
      reason: 'boom',
      storage: { id: 's1', archiveStatus: 'pending', archiveId: 'a1', archiveSkipped: true },
    });

    status = 404;
    const permanent = await client.deliverReadyOnce('host-1');
    expect(permanent).toMatchObject({ ok: false, retryable: false, status: 404 });
    expect(permanent.ok === false && permanent.error).toContain('404');

    status = 429;
    expect(await client.deliverReadyOnce('host-1')).toMatchObject({ ok: false, retryable: true, status: 429 });
    status = 503;
    expect(await client.deliverReadyOnce('host-1')).toMatchObject({ ok: false, retryable: true, status: 503 });

    // unconfigured → no request and non-retryable result
    const unconfigured = new AgentApiClient({ baseUrl: '', token: TOKEN });
    const before = requests.length;
    expect(await unconfigured.deliverReadyOnce('host-1')).toMatchObject({ ok: false, retryable: false });
    expect(requests).toHaveLength(before);

    // timeout → retryable
    const hanging = await startServer(() => {});
    const timeoutClient = new AgentApiClient({ baseUrl: hanging.baseUrl, token: TOKEN, timeoutMs: 30 });
    expect(await timeoutClient.deliverReadyOnce('host-1')).toMatchObject({ ok: false, retryable: true });

    // network error → retryable, message contains no token
    const badClient = new AgentApiClient({ baseUrl: 'http://127.0.0.1:1', token: 'super-secret-token', timeoutMs: 100 });
    const network = await badClient.deliverReadyOnce('host-1');
    expect(network).toMatchObject({ ok: false, retryable: true });
    expect(network.ok === false && network.error).not.toContain('super-secret-token');
  });

  it('T-SKIP4c: terminal storage 报文按需携带 archiveSkipped（true 携带 / 缺省不携带 / 未挂载 null）', async () => {
    const { baseUrl, requests } = await startServer((_req, res) => {
      res.statusCode = 200;
      res.end('{}');
    });
    const client = new AgentApiClient({ baseUrl, token: TOKEN });

    const skipped = buildTerminalStorageState('storage-1', {
      archiveStatus: null,
      archiveId: null,
      archiveSkipped: true,
    });
    expect(skipped).toEqual({
      id: 'storage-1',
      archiveStatus: null,
      archiveId: null,
      archiveSkipped: true,
    });
    await client.notifyTerminal('host-1', 'stopped', undefined, skipped);
    expect(JSON.parse(requests.at(-1)!.body)).toEqual({
      status: 'stopped',
      storage: {
        id: 'storage-1',
        archiveStatus: null,
        archiveId: null,
        archiveSkipped: true,
      },
    });

    // 缺省 / false / 历史 null：不携带 archiveSkipped（旧报文逐字节等价）
    for (const archiveSkipped of [undefined, false, null]) {
      const payload = buildTerminalStorageState('storage-1', {
        archiveStatus: 'pending',
        archiveId: 'archive-1',
        archiveSkipped,
      });
      expect(payload).toEqual({
        id: 'storage-1',
        archiveStatus: 'pending',
        archiveId: 'archive-1',
      });
    }
    await client.notifyTerminal('host-1', 'stopped', undefined, {
      ...buildTerminalStorageState('storage-1', {
        archiveStatus: 'pending',
        archiveId: 'archive-1',
      })!,
    });
    expect(JSON.parse(requests.at(-1)!.body).storage).not.toHaveProperty('archiveSkipped');

    // 未挂载存储：不携带 storage
    await client.notifyTerminal('host-1', 'stopped', undefined, null);
    expect(JSON.parse(requests.at(-1)!.body)).toEqual({ status: 'stopped' });

    // 未挂载（storageId 空）→ null
    expect(buildTerminalStorageState(null, { archiveSkipped: true })).toBeNull();
    expect(buildTerminalStorageState(undefined, { archiveSkipped: true })).toBeNull();
  });
});
