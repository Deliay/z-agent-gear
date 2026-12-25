import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import { McpServer } from '../models/mcp-server.js';
import { McpSessionEndpoint } from '../models/mcp-session-endpoint.js';
import { getRedisClient } from '../middleware/redis.js';
import { mcpEndpointService } from './mcp-endpoint.js';
import { mcpForwarder, ForwardError } from './mcp-forwarder.js';
import { customMcpForwarder } from './custom-mcp-forwarder.js';
import {
  handlePlatformMcpRequest,
  PLATFORM_SERVER_NAME,
} from './workflow/tool-handlers.js';
import {
  handleAdminPlatformMcpRequest,
  ADMIN_PLATFORM_SERVER_NAME,
} from './workflow/admin-tools.js';
import {
  handleCloudHostToolRequest,
  CLOUD_HOST_TOOLS_SERVER_NAME,
} from './cloud-host-tools.js';
import {
  handleSessionPreviewToolRequest,
  SESSION_PREVIEW_TOOLS_SERVER_NAME,
} from './session-preview-tools.js';
import {
  handleValutToolsMcpRequest,
  VALUT_TOOLS_SERVER_NAME,
} from './valut-tools.js';
import {
  handleCustomToolsMcpRequest,
  CUSTOM_TOOLS_SERVER_NAME,
} from './custom-tools-mcp.js';
import {
  handleKnowledgeBaseToolsMcpRequest,
  KNOWLEDGE_BASE_TOOLS_SERVER_NAME,
} from './knowledge-base-tools.js';
import {
  handleGatewayToolsMcpRequest,
  GATEWAY_TOOLS_SERVER_NAME,
} from './gateway-tools.js';
import {
  handleWorkgroupToolsMcpRequest,
} from './workgroup/tool-handlers.js';
import {
  handleWorkgroupMemberToolsMcpRequest,
} from './workgroup/member-tools.js';
import {
  handleWorkgroupOrchestratorToolsMcpRequest,
} from './workgroup/orchestrator-tools.js';
import {
  WORKGROUP_TOOLS_SERVER_NAME,
  WORKGROUP_MEMBER_TOOLS_SERVER_NAME,
  WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME,
} from './workgroup/platform-servers.js';
import {
  handleBotControlPlaneToolsMcpRequest,
  BOT_CONTROL_PLANE_TOOLS_SERVER_NAME,
} from './bot/bot-control-plane-tools.js';
import { workspaceService } from './workspace-service.js';
import { runWithWorkspace, type WorkspaceContext } from './workspace-context.js';

interface McpTokenPayload {
  sessionId?: string;
  userId?: string;
  serverNames?: string[];
  /** 节点作用域：工作流节点会话的实例节点映射 */
  workflow?: { instanceId: string; nodeId: string };
  /** 工作组作用域：工作组内会话的角色映射 */
  workgroup?: { workgroupId: string; memberSlug: string };
}

interface DispatchInput {
  sessionId: string;
  serverName?: string;
  token?: string;
  body: unknown;
}

interface DispatchResult {
  status: number;
  body: unknown;
}

function jsonRpcError(id: unknown, code: string, message: string) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

export const dispatch = async (input: DispatchInput): Promise<DispatchResult> => {
  const { sessionId, serverName: pathServerName, token, body } = input;

  if (!token) {
    return { status: 401, body: jsonRpcError(null, 'ENDPOINT_REVOKED', 'Invalid token') };
  }

  let payload: McpTokenPayload;
  try {
    payload = jwt.verify(token, config.mcpEndpointJwtSecret) as McpTokenPayload;
  } catch {
    return { status: 401, body: jsonRpcError(null, 'ENDPOINT_REVOKED', 'Invalid token') };
  }

  if (!payload.sessionId || payload.sessionId !== sessionId) {
    return { status: 401, body: jsonRpcError(null, 'ENDPOINT_REVOKED', 'Invalid token') };
  }

  const status = await mcpEndpointService.getStatus(sessionId);
  if (status !== 'active') {
    return { status: 401, body: jsonRpcError(null, 'ENDPOINT_REVOKED', 'Invalid token') };
  }

  const request = body as {
    jsonrpc?: string;
    method?: string;
    id?: unknown;
    params?: { serverName?: string; name?: string; arguments?: Record<string, unknown>; requestId?: unknown };
  };
  if (!request?.jsonrpc || !request.method) {
    return {
      status: 400,
      body: jsonRpcError(request?.id ?? null, 'INVALID_REQUEST', 'Invalid JSON-RPC request'),
    };
  }

  // Per-server URL path takes precedence; fall back to params.serverName
  // (legacy clients), then to the first assembled server.
  const serverName = pathServerName ?? request.params?.serverName ?? payload.serverNames?.[0];
  if (!serverName) {
    return {
      status: 400,
      body: jsonRpcError(request.id ?? null, 'INVALID_REQUEST', 'No server name specified'),
    };
  }

  // The target server must have been assembled into this session at creation time.
  if (payload.serverNames && !payload.serverNames.includes(serverName)) {
    return { status: 200, body: jsonRpcError(request.id, 'SERVER_NOT_FOUND', 'Server not assembled in this session') };
  }

  // F3/D1：custom 分流点在 mcp-dispatch —— 作用域校验通过后、既有 mcpservers 查询之前，
  // 按 sessionId 读会话端点 customMcpServers 快照（sessionId 唯一索引，一次 findOne）。
  // 快照 name 命中 → custom-mcp-forwarder（custom 优先于同名个人 MCP，提案 §2.3）；
  // 未命中走既有路径（platform / registered_proxy）零变化。
  const endpointSnapshot = await McpSessionEndpoint.findOne({ sessionId }).lean();
  const rawCustomServers = endpointSnapshot?.customMcpServers;
  const customEntries = (Array.isArray(rawCustomServers) ? rawCustomServers : []) as unknown as Array<{
    id?: unknown;
    name?: unknown;
  }>;
  const customEntry = customEntries.find((entry) => entry && entry.name === serverName);
  if (customEntry) {
    const snapshotEntry = { id: String(customEntry.id), name: String(customEntry.name) };
    // D7：JSON-RPC 通知（无 id）立即 202、fire-and-forget——不阻塞 MCP 握手，
    // 后台转发失败仅 warn 日志。
    const isCustomNotification = request.id === undefined || request.id === null;
    if (isCustomNotification) {
      customMcpForwarder
        .forward({ sessionId, snapshotEntry, body })
        .catch((err: Error) => {
          rootLogger.warn(
            {
              component: 'mcp-dispatch',
              event: 'custom-notification-forward-failed',
              sessionId,
              serverName,
              method: request.method,
              err,
            },
            'Custom MCP notification forward failed',
          );
        });
      return { status: 202, body: undefined };
    }
    // 请求：转发结果（200/410/502…）原样透传（D6 状态语义）
    return await customMcpForwarder.forward({ sessionId, snapshotEntry, body });
  }

  // 会话工作区上下文（懒加载一次）：relay 链路无请求 ALS，而平台服务行由 `sessionService.create`
  // 在**会话工作区上下文内** upsert（tenantId = 会话租户）。团队工作区下 tenant-scope 会把
  // 「无 ALS 的 userId 查询」注入 tenantId=userId 而查不到行，故未命中时在会话上下文内补查一次。
  let sessionContextPromise: Promise<WorkspaceContext | undefined> | undefined;
  const loadSessionContext = (): Promise<WorkspaceContext | undefined> => {
    sessionContextPromise ??= workspaceService.buildSessionWorkspaceContext(
      payload.sessionId,
      payload.userId,
    );
    return sessionContextPromise;
  };

  const serverFilter = { userId: payload.userId, name: serverName, enabled: true };
  let server = await McpServer.findOne(serverFilter);
  if (!server) {
    const fallbackContext = await loadSessionContext();
    if (fallbackContext) {
      // 必须在 ALS 作用域**内** await：tenant-scope 在查询执行时编译过滤条件。
      server = await runWithWorkspace(
        fallbackContext,
        async () => await McpServer.findOne(serverFilter),
      );
    }
  }
  if (!server) {
    return { status: 200, body: jsonRpcError(request.id, 'SERVER_NOT_FOUND', 'Server not found') };
  }

  // 平台内置服务（如 agent-workflow-tools / agent-workflow-admin-tools）：不经 Redis 转发，直接分发到本地 handler
  if (server.transport === 'platform') {
    const isPlatformNotification = request.id === undefined || request.id === null;
    // 多租户二期（F11）：平台工具集按「会话所属租户工作区」过滤/校验
    const sessionContext = await loadSessionContext();
    // 按 serverName 分发：节点作用域工具集要求 workflow payload；管理工具集仅需 userId/sessionId
    const outcome = await runWithWorkspace(sessionContext, async () =>
      serverName === ADMIN_PLATFORM_SERVER_NAME
        ? await handleAdminPlatformMcpRequest(
            { userId: payload.userId, sessionId: payload.sessionId },
            request,
          )
        : serverName === PLATFORM_SERVER_NAME
          ? await handlePlatformMcpRequest(
              { userId: payload.userId, workflow: payload.workflow },
              request,
            )
          : serverName === CLOUD_HOST_TOOLS_SERVER_NAME
            ? await handleCloudHostToolRequest(
                { userId: payload.userId ?? '', sessionId: payload.sessionId ?? '' },
                request,
              )
            : serverName === SESSION_PREVIEW_TOOLS_SERVER_NAME
              ? await handleSessionPreviewToolRequest(
                  { userId: payload.userId ?? '', sessionId: payload.sessionId ?? '' },
                  request,
                )
              : serverName === VALUT_TOOLS_SERVER_NAME
                ? await handleValutToolsMcpRequest(
                    { userId: payload.userId ?? '', sessionId: payload.sessionId ?? '' },
                    request,
                  )
                : serverName === CUSTOM_TOOLS_SERVER_NAME
                  ? await handleCustomToolsMcpRequest(
                      { userId: payload.userId ?? '', sessionId: payload.sessionId ?? '' },
                      request,
                    )
                  : serverName === KNOWLEDGE_BASE_TOOLS_SERVER_NAME
                    ? await handleKnowledgeBaseToolsMcpRequest(
                        { userId: payload.userId ?? '', sessionId: payload.sessionId ?? '' },
                        request,
                      )
                    : serverName === GATEWAY_TOOLS_SERVER_NAME
                      ? await handleGatewayToolsMcpRequest(
                          { userId: payload.userId ?? '', sessionId: payload.sessionId ?? '' },
                          request,
                        )
                      : serverName === WORKGROUP_TOOLS_SERVER_NAME
                        ? await handleWorkgroupToolsMcpRequest(
                            {
                              userId: payload.userId ?? '',
                              sessionId: payload.sessionId ?? '',
                            },
                            request,
                          )
                        : serverName === WORKGROUP_MEMBER_TOOLS_SERVER_NAME
                          ? await handleWorkgroupMemberToolsMcpRequest(
                              {
                                userId: payload.userId ?? '',
                                sessionId: payload.sessionId ?? '',
                                workgroup: payload.workgroup,
                              },
                              request,
                            )
                          : serverName === WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME
                            ? await handleWorkgroupOrchestratorToolsMcpRequest(
                                {
                                  userId: payload.userId ?? '',
                                  sessionId: payload.sessionId ?? '',
                                  workgroup: payload.workgroup,
                                },
                                request,
                              )
                            : serverName === BOT_CONTROL_PLANE_TOOLS_SERVER_NAME
                              ? await handleBotControlPlaneToolsMcpRequest(
                                  {
                                    userId: payload.userId ?? '',
                                    sessionId: payload.sessionId ?? '',
                                  },
                                  request,
                                )
                              : { error: { code: 'SERVER_NOT_FOUND', message: 'Unsupported platform server' } },
    );
    if (isPlatformNotification) {
      return { status: 202, body: undefined };
    }
    if (outcome.error) {
      return { status: 200, body: jsonRpcError(request.id, outcome.error.code, outcome.error.message) };
    }
    return { status: 200, body: { jsonrpc: '2.0', id: request.id, result: outcome.result } };
  }

  if (server.transport !== 'registered_proxy') {
    return { status: 200, body: jsonRpcError(request.id, 'SERVER_NOT_FOUND', 'Unsupported transport') };
  }

  const redis = getRedisClient();
  const owner = await redis.get(`mcp:proxy:owner:${server._id.toString()}`);
  if (!owner) {
    return { status: 200, body: jsonRpcError(request.id, 'SERVER_OFFLINE', 'Server offline') };
  }

  // JSON-RPC notifications (no id) get no response per the MCP spec, so the
  // forward chain must not be waited on: acknowledge immediately with 202
  // (MCP Streamable HTTP) and deliver the notification fire-and-forget.
  // Waiting here stalled every notification (e.g. notifications/initialized)
  // for the full 30s forward timeout, which breaks MCP client handshakes.
  const isNotification = request.id === undefined || request.id === null;
  if (isNotification) {
    mcpForwarder
      .request({ serverId: server._id.toString(), sessionId, request: body })
      .catch((err: Error) => {
        rootLogger.warn(
          { component: 'mcp-dispatch', event: 'notification-forward-failed', sessionId, serverName, method: request.method, err },
          'MCP notification forward failed',
        );
      });
    return { status: 202, body: undefined };
  }

  try {
    const result = await mcpForwarder.request({ serverId: server._id.toString(), sessionId, request: body });
    return { status: 200, body: result };
  } catch (err) {
    rootLogger.warn(
      {
        component: 'mcp-dispatch',
        event: 'forward-failed',
        sessionId,
        serverName,
        method: request.method,
        requestId: request.id === undefined || request.id === null ? null : JSON.stringify(request.id),
        err,
      },
      'MCP forward failed',
    );
    if (err instanceof ForwardError) {
      return { status: 200, body: jsonRpcError(request.id, err.code, err.message) };
    }
    return { status: 200, body: jsonRpcError(request.id, 'FORWARD_ERROR', (err as Error).message) };
  }
};