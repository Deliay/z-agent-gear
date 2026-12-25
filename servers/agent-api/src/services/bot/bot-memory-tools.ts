import { McpServer } from '../../models/mcp-server.js';
import { Session } from '../../models/session.js';
import { Bot } from '../../models/bot.js';
import { workspaceBotMemoryService } from './workspace-bot-memory-service.js';
import { BOT_ERRORS } from './bot-errors.js';

export const BOT_MEMORY_TOOLS_SERVER_NAME = 'agent-bot-memory-tools';

export interface BotMemoryToolDefinition {
  name: string;
  description: string;
  write: boolean;
  inputSchema: Record<string, unknown>;
}

export const BOT_MEMORY_TOOL_DEFINITIONS: readonly BotMemoryToolDefinition[] = [
  {
    name: 'bot_memory_read',
    description: '读取当前工作区 Bot 的完整长期记忆与版本号',
    write: false,
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'bot_memory_append',
    description: '向当前工作区 Bot 的长期记忆追加一条记录（生成新版本与 APPEND 事件）',
    write: true,
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '要追加的 Markdown 内容' },
        summary: { type: 'string', description: '可选变更摘要' },
      },
      required: ['content'],
    },
  },
];

export async function ensureBotMemoryToolsServer(userId: string): Promise<string> {
  try {
    const server = await McpServer.findOneAndUpdate(
      { userId, name: BOT_MEMORY_TOOLS_SERVER_NAME },
      {
        $setOnInsert: {
          userId,
          name: BOT_MEMORY_TOOLS_SERVER_NAME,
          transport: 'platform',
          source: 'platform',
          enabled: true,
          tools: BOT_MEMORY_TOOL_DEFINITIONS.map((tool) => ({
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
      const existing = await McpServer.findOne({ userId, name: BOT_MEMORY_TOOLS_SERVER_NAME }).lean();
      if (existing) return existing._id.toString();
    }
    throw err;
  }
}

export interface BotMemoryToolCaller {
  userId: string;
  sessionId: string;
  botId?: string;
}

export async function handleBotMemoryToolsMcpRequest(
  caller: BotMemoryToolCaller,
  request: {
    method?: string;
    params?: { name?: string; arguments?: Record<string, unknown> };
  },
): Promise<{ result?: unknown; error?: { code: string; message: string } }> {
  switch (request.method) {
    case 'initialize':
      return {
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: BOT_MEMORY_TOOLS_SERVER_NAME, version: '1.0.0' },
        },
      };
    case 'notifications/initialized':
    case 'notifications/cancelled':
    case 'ping':
      return { result: {} };
    case 'tools/list':
      return {
        result: {
          tools: BOT_MEMORY_TOOL_DEFINITIONS.map(({ name, description, inputSchema }) => ({
            name,
            description,
            inputSchema,
          })),
        },
      };
    case 'tools/call': {
      const toolName = request.params?.name;
      if (!toolName) {
        return { error: { code: 'INVALID_PARAMS', message: 'tools/call 缺少 params.name' } };
      }
      if (toolName !== 'bot_memory_read' && toolName !== 'bot_memory_append') {
        return { error: { code: 'METHOD_NOT_FOUND', message: `未知工具：${toolName}` } };
      }

      let botId = caller.botId;
      let runtimeKind: string | undefined;
      if (!botId && caller.sessionId) {
        const session = await Session.findById(caller.sessionId)
          .select('botId runtimeKind userId')
          .lean();
        if (session && String(session.userId) === String(caller.userId)) {
          botId = session.botId ? String(session.botId) : undefined;
          runtimeKind = session.runtimeKind ?? 'ACP_CONTROLLER';
        }
      }
      if (!botId || (runtimeKind && runtimeKind !== 'HOSTED_TOOL_LOOP')) {
        return { error: { code: 'UNAVAILABLE', message: BOT_ERRORS.botMemoryToolUnavailable } };
      }

      const bot = await Bot.findById(botId).select('scope runtimeMode').lean();
      if (!bot || bot.scope !== 'WORKSPACE' || bot.runtimeMode !== 'HOSTED') {
        return { error: { code: 'UNAVAILABLE', message: BOT_ERRORS.botMemoryToolUnavailable } };
      }

      if (toolName === 'bot_memory_read') {
        const memory = await workspaceBotMemoryService.getMemory(botId);
        return {
          result: {
            content: [{ type: 'text', text: JSON.stringify(memory ?? { botId, contentMarkdown: '', version: 0 }) }],
          },
        };
      }

      const args = request.params?.arguments ?? {};
      const addition = typeof args.content === 'string' ? args.content : '';
      if (!addition.trim()) {
        return { error: { code: 'INVALID_PARAMS', message: 'content 不能为空' } };
      }
      const summary = typeof args.summary === 'string' ? args.summary : null;
      const updated = await workspaceBotMemoryService.append({
        botId,
        addition,
        summary,
        actor: { id: caller.userId, name: '' },
      });
      return {
        result: {
          content: [{ type: 'text', text: JSON.stringify(updated) }],
        },
      };
    }
    default:
      return { error: { code: 'METHOD_NOT_FOUND', message: `不支持的方法：${request.method}` } };
  }
}
