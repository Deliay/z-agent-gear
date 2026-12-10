import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { toolErrorResult, toolSuccessResult } from './errors.js';
import { MCP_TOOL_DEFINITIONS, executeTool } from './tools.js';
import type { ControlPlaneAuth } from './types.js';

const logger = rootLogger.child({ component: 'control-plane-mcp' });

export const CONTROL_PLANE_SERVER_NAME = 'agent-gear-control-plane';
export const CONTROL_PLANE_SERVER_VERSION = '1.0.0';

/** 会话空闲 TTL：30 分钟（D13）。 */
export const SESSION_IDLE_TTL_MS = 30 * 60 * 1000;
/** 单进程会话上限（超限淘汰最旧 lastActiveAt）。 */
export const SESSION_MAX = 500;
/** 清扫周期：60s（unref，不阻塞退出）。 */
export const SESSION_SWEEP_INTERVAL_MS = 60 * 1000;

interface SessionEntry {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  auth: ControlPlaneAuth;
  lastActiveAt: number;
}

/**
 * 进程内 MCP 会话表（`Mcp-Session-Id` → transport/server/auth）。
 *
 * 单副本部署约束：会话态不持久化，多副本需入口粘性路由（提案 §6.2）。
 */
const sessions = new Map<string, SessionEntry>();
let sweeper: NodeJS.Timeout | null = null;

function ensureSweeper(): void {
  if (sweeper) return;
  sweeper = setInterval(() => {
    cleanupExpiredSessions();
  }, SESSION_SWEEP_INTERVAL_MS);
  sweeper.unref?.();
}

/** 清理空闲超时会话（返回清理数量，供测试断言）。 */
export function cleanupExpiredSessions(now: number = Date.now()): number {
  let removed = 0;
  for (const [sessionId, entry] of sessions) {
    if (now - entry.lastActiveAt > SESSION_IDLE_TTL_MS) {
      sessions.delete(sessionId);
      void entry.transport.close().catch(() => undefined);
      removed += 1;
    }
  }
  return removed;
}

function evictOldestIfNeeded(): void {
  while (sessions.size >= SESSION_MAX) {
    let oldestId: string | null = null;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [sessionId, entry] of sessions) {
      if (entry.lastActiveAt < oldestAt) {
        oldestAt = entry.lastActiveAt;
        oldestId = sessionId;
      }
    }
    if (!oldestId) return;
    const entry = sessions.get(oldestId);
    sessions.delete(oldestId);
    void entry?.transport.close().catch(() => undefined);
  }
}

/** 注册 10 个工具（schema 与 contracts/control-plane-mcp.md 一致）。 */
export function createControlPlaneServer(auth: ControlPlaneAuth): McpServer {
  const server = new McpServer(
    { name: CONTROL_PLANE_SERVER_NAME, version: CONTROL_PLANE_SERVER_VERSION },
    { capabilities: { tools: {} } },
  );
  for (const definition of MCP_TOOL_DEFINITIONS) {
    server.registerTool(
      definition.name,
      {
        title: definition.name,
        description: definition.description,
        inputSchema: definition.inputSchema as never,
      },
      (async (args: Record<string, unknown>) => {
        const { data, error } = await executeTool(auth, definition.name, args ?? {});
        return error ? toolErrorResult(error) : toolSuccessResult(data);
      }) as never,
    );
  }
  return server;
}

/** 新建一个 Streamable HTTP transport 并接入 server；initialize 时登记会话。 */
export async function createSessionTransport(
  auth: ControlPlaneAuth,
): Promise<StreamableHTTPServerTransport> {
  const server = createControlPlaneServer(auth);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (sessionId) => {
      sessions.set(sessionId, { server, transport, auth, lastActiveAt: Date.now() });
      evictOldestIfNeeded();
      ensureSweeper();
      logger.info({ patId: auth.patId, sessionId }, 'control-plane session initialized');
    },
    onsessionclosed: (sessionId) => {
      sessions.delete(sessionId);
    },
  });
  transport.onclose = () => {
    if (transport.sessionId) sessions.delete(transport.sessionId);
  };
  await server.connect(transport);
  return transport;
}

/**
 * 按会话头取 transport：未知会话或 `patId` 不匹配统一返回 null（路由按 404）。
 */
export function getSessionTransport(
  sessionId: string | undefined,
  auth: ControlPlaneAuth,
): StreamableHTTPServerTransport | null {
  if (!sessionId) return null;
  const entry = sessions.get(sessionId);
  if (!entry || entry.auth.patId !== auth.patId) return null;
  entry.lastActiveAt = Date.now();
  return entry.transport;
}

export function sessionCount(): number {
  return sessions.size;
}

/** 测试辅助：清空进程内会话表（不关闭 transport，避免测试悬挂）。 */
export function resetSessions(): void {
  sessions.clear();
}
