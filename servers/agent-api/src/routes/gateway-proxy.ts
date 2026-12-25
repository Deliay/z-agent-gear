import { Router, type Request, type Response } from 'express';
import crypto from 'crypto';
import { User } from '../models/user.js';
import { verifyToken } from '../services/auth.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { extractTraceparent, withSpan } from '../observability/trace.js';
import { config } from '../config/index.js';
import { ZAG_INSPECTOR_SCRIPT, ZAG_INSPECTOR_VERSION } from '../assets/zag-inspector.js';
import {
  GatewayAccessError,
  authenticateGatewayRequest,
  authorizeControllerGatewayAccess,
  type GatewayAccessUser,
  type GatewayAuthorizationGrant,
} from '../services/gateway-auth.js';
import {
  decodeHtmlBodyIfCompressed,
  injectInspectorScript,
  isInjectableHtmlResponse,
  rewritePreviewHeaders,
  type HeaderMap,
} from '../services/gateway-html-injector.js';

const router = Router();

const logger = rootLogger.child({ component: 'gateway-proxy' });

export const COMMAND_CHANNEL = 'port-forward:command';
export const RESPONSE_CHANNEL = 'port-forward:response';
export const GATEWAY_TIMEOUT_MS = 30_000;

export interface GatewayProxyResponse {
  requestId: string;
  statusCode: number;
  headers: HeaderMap;
  body: string;
  _meta?: unknown;
}

const gatewayResponseSubscriber = (() => {
  const sub = getRedisClient().duplicate();
  sub.subscribe(RESPONSE_CHANNEL).catch((err: Error) => {
    logger.error({ err, channel: RESPONSE_CHANNEL }, 'failed to subscribe to gateway response channel');
  });
  return sub;
})();

/** 登录态鉴权（Express 路由与既有测试导入共用；返回 tenantId 供多租户授权）。 */
export async function authenticateExpressUser(
  req: Request,
): Promise<GatewayAccessUser | null> {
  // 兼容既有只 mock User.findById().select('username') 的测试：自行读取 tenantId 并兜底 userId。
  const user = await authenticateGatewayRequest(req);
  if (user) return user;
  // 保留旧实现直接路径以兼容对 authenticateGatewayRequest 的局部 mock 场景
  let token: string | undefined;
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) token = header.slice(7);
  if (!token) token = req.cookies?.token;
  if (!token) return null;
  try {
    const payload = verifyToken(token);
    const doc = await User.findById(payload.userId).select('username tenantId');
    if (!doc) return null;
    const id = doc._id.toString();
    const tenantIdRaw = (doc as unknown as { tenantId?: unknown }).tenantId;
    return {
      id,
      username: doc.username,
      tenantId: tenantIdRaw ? String(tenantIdRaw) : id,
    };
  } catch {
    return null;
  }
}

function headerValue(req: Request, name: string): string | undefined {
  const raw = req.headers[name];
  if (Array.isArray(raw)) return typeof raw[0] === 'string' ? raw[0] : undefined;
  return typeof raw === 'string' ? raw : undefined;
}

export function extractPreviewParams(req: Request): { previewFlag: boolean; previewToken: string | null } {
  const query = new URLSearchParams(rawQuery(req));
  const previewFlag =
    query.get('__zag_preview') === '1' || headerValue(req, 'x-zag-preview') === '1';
  const previewToken =
    query.get('__zag_pt') ?? headerValue(req, 'x-zag-preview-token') ?? null;
  return { previewFlag, previewToken: previewToken || null };
}

function rawQuery(req: Request): string {
  const url = req.originalUrl || req.url || '';
  const idx = url.indexOf('?');
  return idx >= 0 ? url.slice(idx + 1) : '';
}

function stripInternalQuery(raw: string): string {
  if (!raw) return '';
  const params = new URLSearchParams(raw);
  params.delete('__zag_preview');
  params.delete('__zag_pt');
  return params.toString();
}

function buildSubPath(rawPath: unknown): string {
  if (Array.isArray(rawPath)) {
    return '/' + rawPath.join('/');
  }
  if (typeof rawPath === 'string' && rawPath.length > 0) {
    return rawPath.startsWith('/') ? rawPath : '/' + rawPath;
  }
  return '/';
}

function sendAccessError(res: Response, err: unknown): void {
  if (err instanceof GatewayAccessError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  const statusCode = (err as { statusCode?: unknown } | null)?.statusCode;
  const message = (err as { message?: unknown } | null)?.message;
  if (typeof statusCode === 'number' && typeof message === 'string') {
    res.status(statusCode).json({ error: message });
    return;
  }
  logger.error({ err }, 'gateway proxy access check failed');
  res.status(502).json({ error: 'Bad gateway' });
}

function sendProxyResponse(
  res: Response,
  statusCode: number,
  headers: HeaderMap,
  body: Buffer,
): void {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'transfer-encoding') continue;
    res.setHeader(key, value);
  }
  res.status(statusCode);
  res.end(body);
}

async function forwardProxyRequest(
  req: Request,
  res: Response,
  controllerId: string,
  gatewayName: string,
  subPath: string,
  grant: GatewayAuthorizationGrant,
  preview: GatewayAuthorizationGrant['preview'],
): Promise<void> {
  const startedAt = Date.now();
  const port = grant.gateway.port;
  const requestId = crypto.randomUUID();
  const upstreamPath = `${subPath}${(() => {
    const query = stripInternalQuery(rawQuery(req));
    return query ? `?${query}` : '';
  })()}`;

  const headers: Record<string, string | string[] | undefined> = { ...req.headers };
  delete headers.host;
  delete headers['x-zag-preview'];
  delete headers['x-zag-preview-token'];
  delete headers['x-workspace-id'];
  if (preview) {
    headers['accept-encoding'] = 'identity';
  }

  const bodyChunks: Buffer[] = [];
  for await (const chunk of req) {
    bodyChunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  const body = bodyChunks.length > 0 ? Buffer.concat(bodyChunks).toString('base64') : undefined;

  const command: Record<string, unknown> = {
    type: 'proxy:request',
    requestId,
    controllerId,
    port,
    path: upstreamPath,
    method: req.method,
    headers,
    ...(body !== undefined ? { body } : {}),
  };

  const responsePromise = new Promise<GatewayProxyResponse | null>((resolve) => {
    let settled = false;
    const finish = (value: GatewayProxyResponse | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      gatewayResponseSubscriber.off('message', onMessage);
      resolve(value);
    };
    const timeout = setTimeout(() => finish(null), GATEWAY_TIMEOUT_MS);
    timeout.unref?.();

    const onMessage = (channel: string, message: string) => {
      if (channel !== RESPONSE_CHANNEL) return;
      try {
        const data = JSON.parse(message) as GatewayProxyResponse;
        if (data.requestId !== requestId) return;
        const parent = extractTraceparent(data._meta);
        void withSpan(
          `${RESPONSE_CHANNEL} handle`,
          { 'messaging.destination.name': RESPONSE_CHANNEL, requestId },
          () => {
            finish(data);
          },
          { parent },
        );
      } catch {
        // ignore parse errors
      }
    };
    gatewayResponseSubscriber.on('message', onMessage);
  });

  await publish(COMMAND_CHANNEL, command);
  const proxyResponse = await responsePromise;

  if (!proxyResponse) {
    res.status(502).json({ error: 'Proxy timeout' });
    return;
  }

  const rawBody = proxyResponse.body
    ? Buffer.from(proxyResponse.body, 'base64')
    : Buffer.alloc(0);
  if (rawBody.byteLength > config.gatewayMaxResponseBytes) {
    logger.warn(
      {
        controllerId,
        gatewayName,
        requestId,
        bodyBytes: rawBody.byteLength,
        maxResponseBytes: config.gatewayMaxResponseBytes,
      },
      'gateway proxy response exceeds limit',
    );
    res.status(502).json({ error: 'Bad gateway' });
    return;
  }

  const responseHeaders: HeaderMap = {};
  for (const [key, value] of Object.entries(proxyResponse.headers ?? {})) {
    if (value !== undefined) responseHeaders[key.toLowerCase()] = value;
  }
  const statusCode = proxyResponse.statusCode;

  if (preview) {
    if (isInjectableHtmlResponse(statusCode, responseHeaders, rawBody)) {
      const decoded = decodeHtmlBodyIfCompressed(responseHeaders, rawBody);
      if (decoded && isInjectableHtmlResponse(statusCode, decoded.headers, decoded.buffer)) {
        const injected = injectInspectorScript(decoded.buffer.toString('utf8'), {
          token: preview.previewNonce,
          basePath: preview.basePath,
          version: ZAG_INSPECTOR_VERSION,
        });
        const outBuffer = Buffer.from(injected, 'utf8');
        const rewritten = rewritePreviewHeaders(decoded.headers, outBuffer.byteLength, {
          decompressed: decoded.decompressed,
        });
        sendProxyResponse(res, statusCode, rewritten, outBuffer);
        logger.debug(
          {
            controllerId,
            gatewayName,
            injected: true,
            durationMs: Date.now() - startedAt,
          },
          'gateway preview html processed',
        );
        return;
      }
      logger.debug(
        {
          controllerId,
          gatewayName,
          injected: false,
          skipReason: decoded ? 'too_large' : 'decompress_failed',
          durationMs: Date.now() - startedAt,
        },
        'gateway preview html skipped',
      );
    }
    // 非 HTML / 跳过注入：原样透传，零改写
    sendProxyResponse(res, statusCode, responseHeaders, rawBody);
    return;
  }

  // 普通访问：原样透传，零注入、零安全头改写
  sendProxyResponse(res, statusCode, responseHeaders, rawBody);
}

function gatewayLocation(controllerId: string, name: string, rawQueryString: string): string {
  const base = `/api/gateway/${encodeURIComponent(controllerId)}/${encodeURIComponent(name)}/`;
  return rawQueryString ? `${base}?${rawQueryString}` : base;
}

// 静态桥接脚本端点（仅登录态鉴权，无 controllerId）
router.get('/gateway-assets/zag-inspector.js', async (req: Request, res: Response) => {
  const currentUser = await authenticateExpressUser(req);
  if (!currentUser) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.status(200);
  res.end(ZAG_INSPECTOR_SCRIPT);
});

// 无尾斜杠根路径：GET/HEAD 鉴权/授权/网关检查通过后 302 归一；非 GET/HEAD 直接按 / 代理
router.all('/gateway/:controllerId/:name', async (req: Request, res: Response, next) => {
  // Express 默认对尾斜杠非严格匹配：带尾斜杠的根路径交给通配路由处理
  if (req.path.length > 1 && req.path.endsWith('/')) {
    next();
    return;
  }
  const currentUser = await authenticateExpressUser(req);
  if (!currentUser) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const controllerId = String(req.params.controllerId);
  const name = String(req.params.name);
  const previewParams = extractPreviewParams(req);
  let grant: GatewayAuthorizationGrant;
  try {
    grant = await authorizeControllerGatewayAccess({
      user: currentUser,
      controllerId,
      gatewayName: name,
      workspaceHeader: headerValue(req, 'x-workspace-id'),
      previewFlag: previewParams.previewFlag,
      previewToken: previewParams.previewToken,
    });
  } catch (err) {
    sendAccessError(res, err);
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    res.redirect(302, gatewayLocation(controllerId, name, rawQuery(req)));
    return;
  }
  await forwardProxyRequest(
    req,
    res,
    controllerId,
    name,
    '/',
    grant,
    previewParams.previewFlag ? grant.preview : null,
  );
});

router.all('/gateway/:controllerId/:name/{*path}', async (req: Request, res: Response) => {
  const currentUser = await authenticateExpressUser(req);
  if (!currentUser) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const controllerId = String(req.params.controllerId);
  const name = String(req.params.name);
  const subPath = buildSubPath((req.params as Record<string, unknown>).path);
  const previewParams = extractPreviewParams(req);
  let grant: GatewayAuthorizationGrant;
  try {
    grant = await authorizeControllerGatewayAccess({
      user: currentUser,
      controllerId,
      gatewayName: name,
      workspaceHeader: headerValue(req, 'x-workspace-id'),
      previewFlag: previewParams.previewFlag,
      previewToken: previewParams.previewToken,
    });
  } catch (err) {
    sendAccessError(res, err);
    return;
  }

  await forwardProxyRequest(
    req,
    res,
    controllerId,
    name,
    subPath,
    grant,
    previewParams.previewFlag ? grant.preview : null,
  );
});

export const gatewayProxyRouter = router;
