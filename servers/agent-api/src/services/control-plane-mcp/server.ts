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
  close: () => Promise<void>;
}

/** 可测试的会话生命周期条目（real transport 与测试 fake 共用）。 */
export interface SessionLifecycleEntry {
  lastActiveAt: number;
  close?: () => void | Promise<void>;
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

function removeEntry(registry: Map<string, SessionLifecycleEntry>, sessionId: string): void {
  const entry = registry.get(sessionId);
  registry.delete(sessionId);
  void Promise.resolve(entry?.close?.()).catch(() => undefined);
}

/** 清理空闲超时会话（纯函数，可注入 registry/now；返回清理数量）。 */
export function cleanupExpiredFrom(
  registry: Map<string, SessionLifecycleEntry>,
  now: number = Date.now(),
  ttlMs: number = SESSION_IDLE_TTL_MS,
): number {
  let removed = 0;
  for (const [sessionId, entry] of registry) {
    if (now - entry.lastActiveAt > ttlMs) {
      removeEntry(registry, sessionId);
      removed += 1;
    }
  }
  return removed;
}

/** 清理空闲超时会话（默认进程内会话表）。 */
export function cleanupExpiredSessions(now: number = Date.now()): number {
  return cleanupExpiredFrom(sessions, now);
}

/**
 * 上限淘汰（纯函数）：`size > max` 时循环淘汰最旧 `lastActiveAt`。
 *
 * 注意条件必须是 `>`：插入后调用时 `size === max` 是合法上限（500），
 * 用 `>=` 会实际只保留 499。
 */
export function evictOverflowSessions(
  registry: Map<string, SessionLifecycleEntry>,
  max: number = SESSION_MAX,
): number {
  let removed = 0;
  while (registry.size > max) {
    let oldestId: string | null = null;
    let oldestAt = Number.POSITIVE_INFINITY;
    for (const [sessionId, entry] of registry) {
      if (entry.lastActiveAt < oldestAt) {
        oldestAt = entry.lastActiveAt;
        oldestId = sessionId;
      }
    }
    if (!oldestId) break;
    removeEntry(registry, oldestId);
    removed += 1;
  }
  return removed;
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
      sessions.set(sessionId, {
        server,
        transport,
        auth,
        lastActiveAt: Date.now(),
        close: () => transport.close(),
      });
      evictOverflowSessions(sessions);
      ensureSweeper();
      logger.info({ patId: auth.patId, sessionId }, 'control-plane session initialized');
    },
    onsessionclosed: (sessionId) => {
      removeEntry(sessions, sessionId);
    },
  });
  transport.onclose = () => {
    if (transport.sessionId) removeEntry(sessions, transport.sessionId);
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
