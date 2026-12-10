import { Router, type Request, type Response } from 'express';
import { logger as rootLogger } from '../observability/logger.js';
import { authenticateControlPlane } from '../services/control-plane-mcp/auth.js';
import { checkRateLimit } from '../services/control-plane-mcp/rate-limit.js';
import {
  createSessionTransport,
  getSessionTransport,
} from '../services/control-plane-mcp/server.js';
import { isKnownTool } from '../services/control-plane-mcp/tools.js';

const logger = rootLogger.child({ component: 'control-plane-mcp' });

const SESSION_HEADER = 'mcp-session-id';

function sessionHeader(req: Request): string | undefined {
  const raw = req.headers[SESSION_HEADER];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value ? value : undefined;
}

function unknownToolResult(req: Request, res: Response): void {
  const body = req.body as { id?: unknown } | undefined;
  const sessionId = sessionHeader(req);
  if (sessionId) res.setHeader('Mcp-Session-Id', sessionId);
  res.status(200).json({
    jsonrpc: '2.0',
    id: body?.id ?? null,
    result: {
      content: [
        {
          type: 'text',
          text: JSON.stringify({ code: 'RESOURCE_NOT_FOUND', message: 'resource not found' }),
        },
      ],
      isError: true,
    },
  });
}

/**
 * `/mcp/control-plane` Streamable HTTP 路由。
 *
 * 顺序：Bearer PAT 鉴权（401）→ per-PAT 限流（429）→ 会话路由/协议处理。
 * 挂载位置：全局 `express.json()` 之后、`/graphql` 之前。
 */
export const controlPlaneMcpRouter = Router();

controlPlaneMcpRouter.all('/', async (req: Request, res: Response) => {
  const auth = await authenticateControlPlane(req, res);
  if (!auth) return;

  const limited = await checkRateLimit(auth);
  if (!limited.allowed) {
    res.setHeader('Retry-After', String(limited.retryAfter ?? 60));
    res.status(429).json({ error: 'rate limit exceeded', code: 'RATE_LIMITED' });
    return;
  }

  try {
    if (req.method === 'POST') {
      const body = req.body as
        | { method?: unknown; params?: { name?: unknown }; id?: unknown }
        | undefined;
      const sessionId = sessionHeader(req);
      const transport = sessionId ? getSessionTransport(sessionId, auth) : null;
      // 会话归属/存在性优先于工具名：他人或失效会话头统一 404（D13，不泄露存在性）
      if (sessionId && !transport) {
        res.status(404).json({ error: 'session not found' });
        return;
      }
      // 未知工具统一收敛为 RESOURCE_NOT_FOUND（不进入 SDK 的 JSON-RPC -32602 形态）
      if (
        body?.method === 'tools/call' &&
        !isKnownTool((body.params as { name?: unknown } | undefined)?.name)
      ) {
        unknownToolResult(req, res);
        return;
      }
      const active = transport ?? (await createSessionTransport(auth));
      await active.handleRequest(req, res, req.body);
      return;
    }

    if (req.method === 'GET' || req.method === 'DELETE') {
      const transport = getSessionTransport(sessionHeader(req), auth);
      if (!transport) {
        res.status(404).json({ error: 'session not found' });
        return;
      }
      await transport.handleRequest(req, res);
      return;
    }

    res.status(405).json({ error: 'method not allowed' });
  } catch (err) {
    logger.error({ err }, 'control-plane request failed');
    if (!res.headersSent) res.status(500).json({ error: 'internal error' });
  }
});
