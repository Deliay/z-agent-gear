import { McpServer } from '../../models/mcp-server.js';
import {
  WORKGROUP_TOOLS_SERVER_NAME,
  WORKGROUP_MEMBER_TOOLS_SERVER_NAME,
  WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME,
} from '../platform-mcp-servers.js';

/**
 * Workgroup 三组平台 MCP 的注册与装配单一来源（提案 §3.2）。
 *
 * 独立于 service/handler 模块：`sessionService.create` 的公共装配只需引用本文件，
 * 避免 `session → handler → service → session` 的循环依赖。
 */

/**
 * 三组平台 MCP 服务名（单一来源：`services/platform-mcp-servers.ts`）——
 * `agent-workgroup-tools` 全部会话公共装配（拉起/列出工作组）；
 * `agent-workgroup-member-tools` 仅工作组内会话装配（成员五能力）；
 * `agent-workgroup-orchestrator-tools` 仅 @orchestrator 会话装配（创建/销毁角色）。
 */
export {
  WORKGROUP_TOOLS_SERVER_NAME,
  WORKGROUP_MEMBER_TOOLS_SERVER_NAME,
  WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME,
};

export const WORKGROUP_PLATFORM_SERVER_NAMES = [
  WORKGROUP_TOOLS_SERVER_NAME,
  WORKGROUP_MEMBER_TOOLS_SERVER_NAME,
  WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME,
] as const;

export interface WorkgroupToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export const WORKGROUP_TOOL_DEFINITIONS: WorkgroupToolDefinition[] = [
  {
    name: 'workgroup_create',
    description:
      '创建一个工作组（Workgroup）并拉起默认编排者 @orchestrator 会话；name 为工作组名称，goal 为工作组目标（写入编排者初始提示词）。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '工作组名称（trim 后 1~64 字符）' },
        goal: { type: 'string', description: '工作组目标（编排者据此拆解任务与创建角色）' },
      },
      required: ['name', 'goal'],
    },
  },
  {
    name: 'workgroup_list',
    description: '列出当前用户可见的工作组（未删除），含状态与成员数量。',
    inputSchema: { type: 'object', properties: {} },
  },
];

export const WORKGROUP_MEMBER_TOOL_DEFINITIONS: WorkgroupToolDefinition[] = [
  {
    name: 'messages_list',
    description: '查看工作组内全部消息的元数据（不含正文）；正文请用 message_body 按需读取。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'message_body',
    description: '查看指定消息的正文，并记为已读。',
    inputSchema: {
      type: 'object',
      properties: { messageId: { type: 'string', description: '消息 ID' } },
      required: ['messageId'],
    },
  },
  {
    name: 'message_send',
    description:
      '发送工作组消息；slug 为工作组内唯一消息标识，receivers 省略、空数组或 @all 表示全员广播（广播会立即打断全部接收者）。',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '消息标识（工作组内唯一）' },
        subject: { type: 'string', description: '消息主题' },
        description: { type: 'string', description: '消息描述' },
        body: { type: 'string', description: '消息正文' },
        receivers: {
          type: 'array',
          items: { type: 'string' },
          description: '接收者角色 slug；省略、空数组或 @all = 全员广播（@all 不可与具体 slug 混用）',
        },
      },
      required: ['slug', 'subject', 'description', 'body'],
    },
  },
  {
    name: 'status_update',
    description: '更新自己的当前状态（subject 一句话状态，description 关键细节）。',
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string', description: '当前状态主题（一句话）' },
        description: { type: 'string', description: '当前状态描述（关键细节）' },
      },
      required: ['subject', 'description'],
    },
  },
  {
    name: 'messages_unread',
    description: '获取未读消息（广播或定向含本人、且未读），返回即标记为已读。',
    inputSchema: { type: 'object', properties: {} },
  },
];

export const WORKGROUP_ORCHESTRATOR_TOOL_DEFINITIONS: WorkgroupToolDefinition[] = [
  {
    name: 'role_create',
    description: '创建角色并拉起其会话；slug 为工作组内唯一角色标识，initial_prompt 为首个任务。',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '角色 slug（工作组内唯一，1~64 位字母/数字/下划线/短横线）' },
        subject: { type: 'string', description: '角色主题' },
        initial_prompt: { type: 'string', description: '角色初始任务提示词' },
      },
      required: ['slug', 'subject', 'initial_prompt'],
    },
  },
  {
    name: 'role_destroy',
    description: '立即停止该角色工作并销毁其会话（会话保留只读回看，成员置 DESTROYED）。',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string', description: '角色 slug' } },
      required: ['slug'],
    },
  },
];

function definitionsFor(name: string): WorkgroupToolDefinition[] {
  if (name === WORKGROUP_TOOLS_SERVER_NAME) return WORKGROUP_TOOL_DEFINITIONS;
  if (name === WORKGROUP_MEMBER_TOOLS_SERVER_NAME) return WORKGROUP_MEMBER_TOOL_DEFINITIONS;
  return WORKGROUP_ORCHESTRATOR_TOOL_DEFINITIONS;
}

/** 幂等 upsert 平台 MCP 行，返回其 _id（对齐 ensureGatewayToolsServer 形态） */
async function ensurePlatformServer(userId: string, serverName: string): Promise<string> {
  const definitions = definitionsFor(serverName);
  try {
    const server = await McpServer.findOneAndUpdate(
      { userId, name: serverName },
      {
        $setOnInsert: {
          userId,
          name: serverName,
          transport: 'platform',
          source: 'platform',
          enabled: true,
          tools: definitions.map((tool) => ({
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
      const existing = await McpServer.findOne({ userId, name: serverName }).lean();
      if (existing) return existing._id.toString();
    }
    throw err;
  }
}

export function ensureWorkgroupToolsServer(userId: string): Promise<string> {
  return ensurePlatformServer(userId, WORKGROUP_TOOLS_SERVER_NAME);
}

export function ensureMemberToolsServer(userId: string): Promise<string> {
  return ensurePlatformServer(userId, WORKGROUP_MEMBER_TOOLS_SERVER_NAME);
}

export function ensureOrchestratorToolsServer(userId: string): Promise<string> {
  return ensurePlatformServer(userId, WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME);
}
