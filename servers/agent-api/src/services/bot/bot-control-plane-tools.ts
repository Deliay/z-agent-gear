import { McpServer } from '../../models/mcp-server.js';
import { getWorkspaceContext } from '../workspace-context.js';
import {
  executeControlPlaneToolInProcess,
  getControlPlaneToolDefinitions,
} from '../control-plane-mcp/tools.js';
import { BOT_CONTROL_PLANE_TOOLS_SERVER_NAME } from '../platform-mcp-servers.js';
import { READ_ONLY_CONTROL_PLANE_TOOLS, zodSchemaToJsonSchema } from './bot-tool-registry.js';

export { BOT_CONTROL_PLANE_TOOLS_SERVER_NAME };

export async function ensureBotControlPlaneToolsServer(userId: string): Promise<string> {
  const defs = getControlPlaneToolDefinitions();
  try {
    const server = await McpServer.findOneAndUpdate(
      { userId, name: BOT_CONTROL_PLANE_TOOLS_SERVER_NAME },
      {
        $setOnInsert: {
          userId,
          name: BOT_CONTROL_PLANE_TOOLS_SERVER_NAME,
          transport: 'platform',
          source: 'platform',
          enabled: true,
          tools: defs.map((tool) => ({
            name: tool.name,
            description: tool.description,
          })),
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    return server._id.toString();
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && (err as { code: number }).code === 11000) {
      const existing = await McpServer.findOne({
        userId,
        name: BOT_CONTROL_PLANE_TOOLS_SERVER_NAME,
      }).lean();
      if (existing) return existing._id.toString();
    }
    throw err;
  }
}

export async function handleBotControlPlaneToolsMcpRequest(
  caller: { userId: string; sessionId: string },
  request: {
    method?: string;
    params?: { name?: string; arguments?: Record<string, unknown> };
  },
): Promise<{ result?: unknown; error?: { code: string; message: string } }> {
  const defs = getControlPlaneToolDefinitions();
  switch (request.method) {
    case 'initialize':
      return {
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: BOT_CONTROL_PLANE_TOOLS_SERVER_NAME, version: '1.0.0' },
        },
      };
    case 'notifications/initialized':
    case 'notifications/cancelled':
    case 'ping':
      return { result: {} };
    case 'tools/list':
      return {
        result: {
          tools: defs.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: zodSchemaToJsonSchema(tool.inputSchema),
          })),
        },
      };
    case 'tools/call': {
      const toolName = request.params?.name;
      if (!toolName) {
        return { error: { code: 'INVALID_PARAMS', message: 'tools/call 缺少 params.name' } };
      }
      const ws = getWorkspaceContext();
      if (!ws) {
        return { error: { code: 'WORKSPACE_NOT_FOUND', message: 'workspace not found' } };
      }
      if (ws.readOnly && !READ_ONLY_CONTROL_PLANE_TOOLS.has(toolName)) {
        return { error: { code: 'READ_ONLY_WORKSPACE', message: 'global workspace is read-only' } };
      }
      const outcome = await executeControlPlaneToolInProcess(
        {
          userId: caller.userId,
          tenantId: ws.tenantId,
          workspaceId: ws.id,
          role: ws.role,
          readOnly: ws.readOnly,
        },
        toolName,
        request.params?.arguments ?? {},
      );
      if (outcome.error) {
        return {
          error: { code: outcome.error.code, message: outcome.error.message },
        };
      }
      return {
        result: {
          content: [{ type: 'text', text: JSON.stringify(outcome.data ?? null) }],
        },
      };
    }
    default:
      return { error: { code: 'METHOD_NOT_FOUND', message: `不支持的方法：${request.method}` } };
  }
}
