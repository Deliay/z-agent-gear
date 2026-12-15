import * as nodeHttp from 'node:http';
import * as nodeNet from 'node:net';
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import type { ObservationLogger } from '../observability/logger.js';
import { logger as rootLogger } from '../observability/logger.js';
import { assertScopeId } from './metadata.js';
import { ScopeError } from './errors.js';

export const DOCKER_SCOPE_LABEL = 'zag.scope';
export const DEFAULT_HOST_DOCKER_SOCKET = '/var/run/docker.sock';
const MAX_INJECT_BODY_BYTES = 16 * 1024 * 1024;

export type DockerCreateKind = 'containers' | 'networks' | 'volumes';

/** 识别 Docker Engine API 的 create 端点（允许 `/v1.xx` API 版本前缀）。 */
export function dockerCreateKind(method: string | undefined, url: string | undefined): DockerCreateKind | null {
  if ((method ?? '').toUpperCase() !== 'POST' || !url) return null;
  const pathname = url.split('?')[0];
  const match = /^(?:\/v?\d+(?:\.\d+)*)?\/(containers|networks|volumes)\/create\/?$/.exec(pathname);
  if (!match) return null;
  return match[1] as DockerCreateKind;
}

/** 向 create 请求体注入 `Labels['zag.scope']=scopeId` 并保留既有 labels；返回 null 表示不处理（非法 JSON）。 */
export function injectScopeLabelIntoBody(body: Buffer, scopeId: string): Buffer | null {
  assertScopeId(scopeId);
  if (body.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString('utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const existing = record.Labels;
  const labels: Record<string, unknown> =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  labels[DOCKER_SCOPE_LABEL] = scopeId;
  record.Labels = labels;
  return Buffer.from(JSON.stringify(record), 'utf8');
}

export interface DockerProxyFs {
  existsSync(path: string): boolean;
  unlinkSync(path: string): void;
  chmodSync(path: string, mode: number): void;
}

const DEFAULT_PROXY_FS: DockerProxyFs = {
  existsSync,
  unlinkSync,
  chmodSync,
};

export interface DockerScopeProxyOptions {
  scopeId: string;
  socketPath: string;
  hostSocketPath?: string;
  fs?: Partial<DockerProxyFs>;
  http?: typeof nodeHttp;
  net?: typeof nodeNet;
  logger?: ObservationLogger;
}

export interface DockerProxyStartResult {
  enabled: boolean;
  socketPath: string;
  pid?: number;
}

function safeUnlink(fs: DockerProxyFs, path: string): void {
  try {
    fs.unlinkSync(path);
  } catch {
    /* ENOENT or already removed */
  }
}

/**
 * 域专属 Docker Engine API 轻量 Unix Socket HTTP 代理（提案 §5.4.2）：
 * - 仅对 POST `/containers|networks|volumes/create` 解析 JSON 请求体并注入 `Labels['zag.scope']`；
 * - 其余请求（含流式响应、upgrade/connect hijack）透明透传；
 * - 宿主 docker.sock 缺失/不可用返回 disabled，不阻断初始化。
 */
export class DockerScopeProxy {
  private readonly scopeId: string;
  private readonly socketPath: string;
  private readonly hostSocketPath: string;
  private readonly fs: DockerProxyFs;
  private readonly http: typeof nodeHttp;
  private readonly net: typeof nodeNet;
  private readonly log: ObservationLogger;
  private server: nodeHttp.Server | null = null;
  private listening = false;

  constructor(options: DockerScopeProxyOptions) {
    assertScopeId(options.scopeId);
    this.scopeId = options.scopeId;
    this.socketPath = options.socketPath;
    this.hostSocketPath = options.hostSocketPath ?? DEFAULT_HOST_DOCKER_SOCKET;
    this.fs = { ...DEFAULT_PROXY_FS, ...(options.fs ?? {}) };
    this.http = options.http ?? nodeHttp;
    this.net = options.net ?? nodeNet;
    this.log = options.logger ?? rootLogger.child({ component: 'docker-scope-proxy' });
  }

  get socketPathValue(): string {
    return this.socketPath;
  }

  get hostSocketPathValue(): string {
    return this.hostSocketPath;
  }

  isListening(): boolean {
    return this.listening;
  }

  async start(): Promise<DockerProxyStartResult> {
    if (this.listening && this.server) {
      return { enabled: true, socketPath: this.socketPath, pid: process.pid };
    }
    if (!this.fs.existsSync(this.hostSocketPath)) {
      this.log.warn(
        { event: 'docker_proxy_disabled', reason: 'host socket missing' },
        'host docker socket unavailable; docker proxy disabled',
      );
      return { enabled: false, socketPath: this.socketPath };
    }
    // 清理上次异常退出留下的 stale socket，再绑定原路径。
    safeUnlink(this.fs, this.socketPath);
    const server = this.http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    server.on('upgrade', (req, clientSocket, head) => {
      this.handleRawTunnel(req, clientSocket as nodeNet.Socket, head);
    });
    server.on('connect', (req, clientSocket, head) => {
      this.handleRawTunnel(req, clientSocket as nodeNet.Socket, head);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.off('listening', onListening);
          reject(error);
        };
        const onListening = (): void => {
          server.off('error', onError);
          resolve();
        };
        server.once('error', onError);
        server.once('listening', onListening);
        server.listen({ path: this.socketPath });
      });
      try {
        this.fs.chmodSync(this.socketPath, 0o600);
      } catch {
        /* 权限收紧失败不阻断 */
      }
      this.server = server;
      this.listening = true;
      return { enabled: true, socketPath: this.socketPath, pid: process.pid };
    } catch (error) {
      try {
        server.close();
      } catch {
        /* ignore */
      }
      safeUnlink(this.fs, this.socketPath);
      this.log.warn(
        { event: 'docker_proxy_failed', err: error instanceof Error ? error : new Error(String(error)) },
        'failed to start docker scope proxy; continuing disabled',
      );
      return { enabled: false, socketPath: this.socketPath };
    }
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    this.listening = false;
    if (server) {
      await new Promise<void>((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
        // close() 等待活动连接；主动断开避免释放被 hijack 连接阻塞。
        try {
          server.closeAllConnections?.();
        } catch {
          /* ignore */
        }
      });
    }
    safeUnlink(this.fs, this.socketPath);
  }

  private handleRawTunnel(
    req: nodeHttp.IncomingMessage,
    clientSocket: nodeNet.Socket,
    head: Buffer,
  ): void {
    const upstream = this.net.connect({ path: this.hostSocketPath });
    upstream.on('connect', () => {
      let raw = `${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/${req.httpVersion}\r\n`;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        raw += `${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}\r\n`;
      }
      raw += '\r\n';
      upstream.write(raw);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => {
      clientSocket.destroy();
    });
    clientSocket.on('error', () => {
      upstream.destroy();
    });
  }

  private async readBody(req: nodeHttp.IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
      total += buf.length;
      if (total > MAX_INJECT_BODY_BYTES) {
        throw new ScopeError('INVALID_PAYLOAD', 'docker create request body too large');
      }
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  }

  private forwardRequest(
    req: nodeHttp.IncomingMessage,
    res: nodeHttp.ServerResponse,
    body: Buffer | null,
  ): void {
    const headers: nodeHttp.OutgoingHttpHeaders = { ...req.headers };
    if (body !== null) {
      headers['content-length'] = String(body.length);
      delete headers['transfer-encoding'];
    }
    const upstreamReq = this.http.request(
      {
        socketPath: this.hostSocketPath,
        method: req.method ?? 'GET',
        path: req.url ?? '/',
        headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.statusMessage, upstreamRes.headers);
        upstreamRes.pipe(res);
        upstreamRes.on('error', () => {
          res.destroy();
        });
      },
    );
    upstreamReq.on('error', (error) => {
      this.log.warn(
        { event: 'docker_proxy_upstream_error', err: error instanceof Error ? error : new Error(String(error)) },
        'docker proxy upstream request failed',
      );
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: 'docker proxy upstream error' }));
      } else {
        res.destroy();
      }
    });
    if (body !== null) {
      upstreamReq.end(body);
    } else {
      req.pipe(upstreamReq);
      req.on('error', () => upstreamReq.destroy());
    }
  }

  private async handleRequest(
    req: nodeHttp.IncomingMessage,
    res: nodeHttp.ServerResponse,
  ): Promise<void> {
    const kind = dockerCreateKind(req.method, req.url);
    if (!kind) {
      this.forwardRequest(req, res, null);
      return;
    }
    let body: Buffer;
    try {
      body = await this.readBody(req);
    } catch (error) {
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          message: error instanceof Error ? error.message : 'invalid request body',
        }),
      );
      return;
    }
    const injected = injectScopeLabelIntoBody(body, this.scopeId);
    this.forwardRequest(req, res, injected ?? body);
  }
}

export interface DockerCleanupOptions {
  hostSocketPath?: string;
  fs?: Pick<DockerProxyFs, 'existsSync'>;
  client?: DockerEngineClient;
  logger?: ObservationLogger;
}

export interface DockerCleanupResult {
  containersRemoved: number;
  networksRemoved: number;
  volumesRemoved: number;
  errors: string[];
}

export interface DockerApiResponse {
  status: number;
  body: Buffer;
}

export interface DockerEngineClient {
  request(method: string, path: string): Promise<DockerApiResponse>;
}

/** 通过宿主 Unix socket 访问 Docker Engine API 的最小客户端（可注入 fake 供测试）。 */
export function createUnixDockerClient(
  hostSocketPath: string = DEFAULT_HOST_DOCKER_SOCKET,
  httpModule: typeof nodeHttp = nodeHttp,
): DockerEngineClient {
  return {
    request(method: string, path: string): Promise<DockerApiResponse> {
      return new Promise((resolve, reject) => {
        const req = httpModule.request(
          { socketPath: hostSocketPath, method, path },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => {
              resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) });
            });
            res.on('error', reject);
          },
        );
        req.on('error', reject);
        req.end();
      });
    },
  };
}

function labelFilterQuery(scopeId: string): string {
  return encodeURIComponent(JSON.stringify({ label: [`${DOCKER_SCOPE_LABEL}=${scopeId}`] }));
}

function parseJsonArray(raw: Buffer): unknown[] {
  try {
    const parsed = JSON.parse(raw.toString('utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * 按标签 `zag.scope=<scopeId>` 精确清理（容器 force=1&v=1 → 网络 → 卷），
 * 不调用任何全局 prune；宿主 socket 缺失时视为无 Docker 资源。
 */
export async function cleanupDockerScopeResources(
  scopeId: string,
  options: DockerCleanupOptions = {},
): Promise<DockerCleanupResult> {
  assertScopeId(scopeId);
  const log = options.logger ?? rootLogger.child({ component: 'docker-scope-cleanup' });
  const hostSocketPath = options.hostSocketPath ?? DEFAULT_HOST_DOCKER_SOCKET;
  const fs = options.fs ?? DEFAULT_PROXY_FS;
  const result: DockerCleanupResult = {
    containersRemoved: 0,
    networksRemoved: 0,
    volumesRemoved: 0,
    errors: [],
  };
  const client =
    options.client ??
    (fs.existsSync(hostSocketPath) ? createUnixDockerClient(hostSocketPath) : null);
  if (!client) return result;

  const labelQuery = labelFilterQuery(scopeId);
  const request = async (method: string, path: string): Promise<DockerApiResponse | null> => {
    try {
      return await client.request(method, path);
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : String(error));
      return null;
    }
  };

  // 1) containers（force=true & v=1 清理匿名卷）
  const containersRes = await request('GET', `/containers/json?all=1&filters=${labelQuery}`);
  if (containersRes && containersRes.status < 400) {
    const containers = parseJsonArray(containersRes.body);
    for (const item of containers) {
      const id = item && typeof item === 'object' ? (item as { Id?: unknown }).Id : undefined;
      if (typeof id !== 'string' || id.length === 0) continue;
      const del = await request(
        'DELETE',
        `/containers/${encodeURIComponent(id)}?force=true&v=1`,
      );
      if (del && (del.status < 400 || del.status === 404)) {
        if (del.status < 400) result.containersRemoved += 1;
      } else if (del) {
        result.errors.push(`container delete failed: ${del.status}`);
      }
    }
  } else if (containersRes && containersRes.status >= 400) {
    result.errors.push(`container list failed: ${containersRes.status}`);
  }

  // 2) networks
  const networksRes = await request('GET', `/networks?filters=${labelQuery}`);
  if (networksRes && networksRes.status < 400) {
    const networks = parseJsonArray(networksRes.body);
    for (const item of networks) {
      const id = item && typeof item === 'object' ? (item as { Id?: unknown }).Id : undefined;
      if (typeof id !== 'string' || id.length === 0) continue;
      const del = await request('DELETE', `/networks/${encodeURIComponent(id)}`);
      if (del && (del.status < 400 || del.status === 404)) {
        if (del.status < 400) result.networksRemoved += 1;
      } else if (del) {
        result.errors.push(`network delete failed: ${del.status}`);
      }
    }
  } else if (networksRes && networksRes.status >= 400) {
    result.errors.push(`network list failed: ${networksRes.status}`);
  }

  // 3) volumes（仅标签匹配项，不使用全局 prune）
  const volumesRes = await request('GET', `/volumes?filters=${labelQuery}`);
  if (volumesRes && volumesRes.status < 400) {
    let volumes: unknown[] = [];
    try {
      const parsed = JSON.parse(volumesRes.body.toString('utf8')) as { Volumes?: unknown };
      if (Array.isArray(parsed?.Volumes)) volumes = parsed.Volumes;
    } catch {
      volumes = [];
    }
    for (const item of volumes) {
      const name = item && typeof item === 'object' ? (item as { Name?: unknown }).Name : undefined;
      if (typeof name !== 'string' || name.length === 0) continue;
      const del = await request('DELETE', `/volumes/${encodeURIComponent(name)}`);
      if (del && (del.status < 400 || del.status === 404)) {
        if (del.status < 400) result.volumesRemoved += 1;
      } else if (del) {
        result.errors.push(`volume delete failed: ${del.status}`);
      }
    }
  } else if (volumesRes && volumesRes.status >= 400) {
    result.errors.push(`volume list failed: ${volumesRes.status}`);
  }

  if (result.errors.length > 0) {
    log.warn(
      { event: 'docker_scope_cleanup_partial', scopeId, errorCount: result.errors.length },
      'docker scope cleanup partially failed',
    );
  }
  return result;
}

export function isDockerSocketAvailable(
  hostSocketPath: string = DEFAULT_HOST_DOCKER_SOCKET,
  fs: Pick<DockerProxyFs, 'existsSync'> = DEFAULT_PROXY_FS,
): boolean {
  try {
    return fs.existsSync(hostSocketPath);
  } catch {
    return false;
  }
}

/** 单进程内代理控制器（ScopeManager 默认注入；测试可替换为 fake）。 */
export interface ScopeDockerProxyController {
  start(scopeId: string, socketPath: string): Promise<DockerProxyStartResult>;
  stop(scopeId: string, socketPath: string, pid?: number): Promise<void>;
  isAlive(scopeId: string, socketPath: string, pid?: number): Promise<boolean>;
  hostAvailable(): Promise<boolean>;
  stopAll?(): Promise<void>;
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export class InProcessDockerProxyController implements ScopeDockerProxyController {
  private readonly proxies = new Map<string, DockerScopeProxy>();
  private readonly options: {
    hostSocketPath?: string;
    fs?: Partial<DockerProxyFs>;
    http?: typeof nodeHttp;
    net?: typeof nodeNet;
    logger?: ObservationLogger;
  };

  constructor(options: {
    hostSocketPath?: string;
    fs?: Partial<DockerProxyFs>;
    http?: typeof nodeHttp;
    net?: typeof nodeNet;
    logger?: ObservationLogger;
  } = {}) {
    this.options = options;
  }

  async start(scopeId: string, socketPath: string): Promise<DockerProxyStartResult> {
    const existing = this.proxies.get(scopeId);
    if (existing?.isListening()) {
      return { enabled: true, socketPath, pid: process.pid };
    }
    const proxy = new DockerScopeProxy({
      scopeId,
      socketPath,
      ...(this.options.hostSocketPath ? { hostSocketPath: this.options.hostSocketPath } : {}),
      ...(this.options.fs ? { fs: this.options.fs } : {}),
      ...(this.options.http ? { http: this.options.http } : {}),
      ...(this.options.net ? { net: this.options.net } : {}),
      ...(this.options.logger ? { logger: this.options.logger } : {}),
    });
    const started = await proxy.start();
    if (started.enabled) {
      this.proxies.set(scopeId, proxy);
      return { ...started, pid: process.pid };
    }
    return started;
  }

  async stop(scopeId: string, socketPath: string): Promise<void> {
    const proxy = this.proxies.get(scopeId);
    this.proxies.delete(scopeId);
    if (proxy) {
      await proxy.stop();
    } else {
      safeUnlink({ ...DEFAULT_PROXY_FS, ...(this.options.fs ?? {}) }, socketPath);
    }
  }

  async isAlive(scopeId: string, socketPath: string, pid?: number): Promise<boolean> {
    const proxy = this.proxies.get(scopeId);
    if (proxy?.isListening()) {
      const fs = { ...DEFAULT_PROXY_FS, ...(this.options.fs ?? {}) };
      return fs.existsSync(socketPath);
    }
    if (pid !== undefined && pid !== process.pid && isProcessAlive(pid)) {
      const fs = { ...DEFAULT_PROXY_FS, ...(this.options.fs ?? {}) };
      return fs.existsSync(socketPath);
    }
    return false;
  }

  async hostAvailable(): Promise<boolean> {
    return isDockerSocketAvailable(
      this.options.hostSocketPath ?? DEFAULT_HOST_DOCKER_SOCKET,
      { ...DEFAULT_PROXY_FS, ...(this.options.fs ?? {}) },
    );
  }

  async stopAll(): Promise<void> {
    for (const [scopeId, proxy] of [...this.proxies.entries()]) {
      this.proxies.delete(scopeId);
      await proxy.stop().catch(() => undefined);
    }
  }
}
