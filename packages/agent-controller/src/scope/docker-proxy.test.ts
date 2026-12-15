import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import * as http from 'node:http';
import {
  DockerScopeProxy,
  cleanupDockerScopeResources,
  dockerCreateKind,
  injectScopeLabelIntoBody,
  type DockerEngineClient,
} from './docker-proxy.js';

const SCOPE = 'a'.repeat(24);
const SCOPE_B = 'b'.repeat(24);
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  await mkdir('/tmp/opencode', { recursive: true });
  const dir = await mkdtemp(join('/tmp/opencode', 'docker-proxy-'));
  dirs.push(dir);
  return dir;
}

function requestUnix(socketPath: string, method: string, path: string, body?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath, method, path, headers: body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {} },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('docker scope proxy (T-WFRS-GEAR3)', () => {
  it('injects Labels[zag.scope] on create routes preserving existing labels', () => {
    expect(dockerCreateKind('POST', '/v1.43/containers/create?name=x')).toBe('containers');
    expect(dockerCreateKind('POST', '/networks/create')).toBe('networks');
    expect(dockerCreateKind('POST', '/volumes/create')).toBe('volumes');
    expect(dockerCreateKind('GET', '/containers/create')).toBeNull();
    const injected = injectScopeLabelIntoBody(
      Buffer.from(JSON.stringify({ Image: 'alpine', Labels: { existing: 'yes' } })),
      SCOPE,
    );
    expect(injected).not.toBeNull();
    const parsed = JSON.parse((injected as Buffer).toString('utf8'));
    expect(parsed.Labels).toEqual({ existing: 'yes', 'zag.scope': SCOPE });
    expect(injectScopeLabelIntoBody(Buffer.from('{bad'), SCOPE)).toBeNull();
  });

  it('proxies requests, injects labels and streams responses; missing host socket returns disabled', async () => {
    const dir = await tempDir();
    const hostSocket = join(dir, 'host.sock');
    const proxySocket = join(dir, 'docker.sock');
    const seen: Array<{ method: string; url: string; body: string }> = [];
    const upstream = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        seen.push({ method: req.method ?? '', url: req.url ?? '', body });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, url: req.url, body }));
      });
    });
    await new Promise<void>((resolve) => upstream.listen({ path: hostSocket }, () => resolve()));
    try {
      const proxy = new DockerScopeProxy({ scopeId: SCOPE, socketPath: proxySocket, hostSocketPath: hostSocket });
      const started = await proxy.start();
      expect(started.enabled).toBe(true);
      const createRes = await requestUnix(
        proxySocket,
        'POST',
        '/containers/create?name=x',
        JSON.stringify({ Image: 'alpine', Labels: { existing: 'yes' } }),
      );
      expect(createRes.status).toBe(200);
      expect(JSON.parse(createRes.body).body).toContain('"zag.scope":"' + SCOPE + '"');
      const listRes = await requestUnix(proxySocket, 'GET', '/containers/json?all=1');
      expect(listRes.status).toBe(200);
      expect(seen.some((item) => item.method === 'GET' && item.url === '/containers/json?all=1')).toBe(true);
      await proxy.stop();
      // 再次 start 在宿主 socket 缺失时返回 disabled 不抛
      const disabled = new DockerScopeProxy({
        scopeId: SCOPE,
        socketPath: join(dir, 'other.sock'),
        hostSocketPath: join(dir, 'missing.sock'),
      });
      const disabledResult = await disabled.start();
      expect(disabledResult.enabled).toBe(false);
    } finally {
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it('cleans containers -> networks -> volumes by label without global prune', async () => {
    const calls: Array<{ method: string; path: string }> = [];
    const client: DockerEngineClient = {
      async request(method, path) {
        calls.push({ method, path });
        if (method === 'GET' && path.startsWith('/containers/json')) {
          return { status: 200, body: Buffer.from(JSON.stringify([{ Id: 'c1' }, { Id: 'c2' }])) };
        }
        if (method === 'GET' && path.startsWith('/networks')) {
          return { status: 200, body: Buffer.from(JSON.stringify([{ Id: 'n1' }])) };
        }
        if (method === 'GET' && path.startsWith('/volumes')) {
          return { status: 200, body: Buffer.from(JSON.stringify({ Volumes: [{ Name: 'v1' }] })) };
        }
        return { status: 204, body: Buffer.alloc(0) };
      },
    };
    const result = await cleanupDockerScopeResources(SCOPE, { client });
    expect(result).toEqual({ containersRemoved: 2, networksRemoved: 1, volumesRemoved: 1, errors: [] });
    expect(calls[0].path).toContain(encodeURIComponent(JSON.stringify({ label: [`zag.scope=${SCOPE}`] })));
    expect(calls.some((call) => call.path.includes('prune'))).toBe(false);
    expect(calls.some((call) => call.method === 'DELETE' && call.path.includes('/containers/c1?force=true&v=1'))).toBe(true);
    // 清理范围仅限 label 参数；其它 scope 不在请求中
    expect(calls.every((call) => !call.path.includes(SCOPE_B))).toBe(true);
  });
});
