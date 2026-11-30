import { GraphQLError } from 'graphql';
import type { Types } from 'mongoose';
import { McpServer, type IMcpServer } from '../../models/mcp-server.js';
import { ensureAdminToolsServer } from '../../services/workflow/admin-tools.js';
import { ensurePlatformMcpServers } from '../../services/platform-mcp-ensure.js';
import { isPlatformAutoInjectedMcpServer } from '../../services/platform-mcp-servers.js';
import type { AuthContext } from './auth.js';

type McpServerDoc = IMcpServer & { _id: Types.ObjectId };

type McpServerResult = {
  id: string;
  name: string;
  transport: string;
  source: string;
  enabled: boolean;
  command: string | null | undefined;
  url: string | null | undefined;
  hostname: string | null | undefined;
  status: string;
  tools: { name: string; description: string | null | undefined }[];
  toolsSyncedAt: Date | null | undefined;
  lastHeartbeatAt: Date | null | undefined;
  createdAt: Date;
  updatedAt: Date;
};

export function mapMcpServer(s: McpServerDoc): McpServerResult {
  return {
    id: s._id.toString(),
    name: s.name,
    transport: s.transport,
    source: s.source,
    enabled: s.enabled,
    command: s.command,
    url: s.url,
    hostname: s.hostname,
    status: s.status,
    tools: (s.tools ?? []).map(t => ({ name: t.name ?? '', description: t.description })),
    toolsSyncedAt: s.toolsSyncedAt,
    lastHeartbeatAt: s.lastHeartbeatAt,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

export const mcpServerResolvers = {
  /**
   * 字段级派生（不落库）：由服务端单一来源名单判定「系统自动注入」，前端据此只读展示、
   * 不再各自硬编码服务名（#615：UI 与后端语义不一致）。
   */
  McpServer: {
    systemAutoInjected: (server: { name: string }) => isPlatformAutoInjectedMcpServer(server.name),
  },
  Query: {
    mcpServers: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      // 平台内置「工作流管理工具集」默认启用、可装配到任意会话（PRD 功能点 4）：
      // ensure 按 {userId, name} 幂等 upsert，此前仅在工作流节点会话启动时惰性调用，
      // 未跑过工作流的用户在 Registry/新建会话选择器中看不到该服务。
      // 读路径确保注册，覆盖存量与未来用户。
      await ensureAdminToolsServer(context.currentUser.id);
      // 系统自动注入的平台服务同样在会话创建时才惰性注册；读路径幂等装配后，
      // 从未建过会话的用户也能在设置页看到完整平台服务清单（只读展示）。
      await ensurePlatformMcpServers(context.currentUser.id);
      const servers = await McpServer.find({ userId: context.currentUser.id }).sort({ createdAt: -1 }).lean();
      return servers.map(mapMcpServer);
    },
    mcpServer: async (_parent: unknown, { id }: { id: string }, context: AuthContext) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const server = await McpServer.findOne({ _id: id, userId: context.currentUser.id }).lean();
      return server ? mapMcpServer(server) : null;
    },
  },
  Mutation: {
    setMcpServerEnabled: async (
      _parent: unknown,
      { id, enabled }: { id: string; enabled: boolean },
      context: AuthContext,
    ) => {
      if (!context.currentUser) {
        throw new GraphQLError('Not authenticated');
      }
      const server = await McpServer.findOneAndUpdate(
        { _id: id, userId: context.currentUser.id },
        { $set: { enabled } },
        { returnDocument: 'after' },
      ).lean();
      if (!server) {
        throw new GraphQLError('Server not found');
      }
      return mapMcpServer(server);
    },
  },
};
