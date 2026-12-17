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
      '创建一个工作组（Workgroup）并拉起默认编排者 @orchestrator 会话；name 为工作组名称，goal 为工作组目标（写入编排者初始提示词，上限 32000 字符）；可选 worktree_mode 指定组级 Worktree 策略。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '工作组名称（trim 后 1~64 字符）' },
        goal: {
          type: 'string',
          description: '工作组目标（上限 32000 字符；编排者据此拆解任务与创建角色）',
        },
        worktree_mode: {
          type: 'string',
          enum: ['NONE', 'GROUP_SHARED', 'PER_MEMBER'],
          description:
            '组级 Worktree 策略：NONE 不建 / GROUP_SHARED 组共享一份 / PER_MEMBER 每成员独立（缺省 PER_MEMBER）',
        },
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
      '发送工作组消息；slug 为工作组内唯一消息标识，receivers 省略、空数组或 @all 表示全员广播。投递方式 delivery：缺省 queue（普通，接收者执行中则排队、回合结束后送达，不打断）；interrupt（紧急，先打断当前回合并等待停下后再送达），仅用于阻塞性纠偏或紧急叫停。delivery 只表达发送意图，不代表已被处理。',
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
        delivery: {
          type: 'string',
          enum: ['queue', 'interrupt'],
          description:
            '投递方式：queue（缺省，普通排队不打断）/ interrupt（紧急，先打断并等待停下）',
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
    description:
      '创建角色并拉起其会话；slug 为工作组内唯一角色标识，initial_prompt 为首个任务。可选成员级 harness 配置：acp_server_type / mode_id / model_id 三项需一并指定或全部不指定（mode_id/model_id 传空串 = 沿用该 harness 默认）。可选 worktree_mode 指定成员工作目录策略。',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: '角色 slug（工作组内唯一，1~64 位字母/数字/下划线/短横线）' },
        subject: { type: 'string', description: '角色主题' },
        initial_prompt: {
          type: 'string',
          description: '角色初始任务提示词（上限 32000 字符）',
        },
        acp_server_type: {
          type: 'string',
          description: '成员级 harness 覆盖（须在 harness_list 可用清单内；三项全有或全无）',
        },
        mode_id: {
          type: 'string',
          description: '成员级模式覆盖；空串 = 沿用该 harness 默认模式（不覆盖）',
        },
        model_id: {
          type: 'string',
          description: '成员级模型覆盖；空串 = 沿用该 harness 默认模型（不覆盖）',
        },
        worktree_mode: {
          type: 'string',
          enum: ['INHERIT', 'ISOLATED', 'WORKING_DIRECTORY', 'WORKSPACE'],
          description:
            '成员级工作目录覆盖：INHERIT 跟随组默认 / ISOLATED 独立副本 / WORKING_DIRECTORY 直接工作目录（缺省 INHERIT；旧值 WORKSPACE 仅窗口期兼容并归一为 WORKING_DIRECTORY）',
        },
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
  {
    name: 'harness_list',
    description:
      '查询本工作组所在控制器当前可用的 harness 清单（仅实际可用项）。探测失败返回 HARNESS_OPTIONS_UNAVAILABLE，可稍后重试。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'harness_options',
    description:
      '查询指定 harness 在本工作组所在控制器上的模式/模型清单与默认模式/默认模型。探测失败返回 HARNESS_OPTIONS_UNAVAILABLE，可稍后重试。',
    inputSchema: {
      type: 'object',
      properties: {
        harness: { type: 'string', description: 'harness 标识（由 harness_list 获得，如 opencode）' },
      },
      required: ['harness'],
    },
  },
  {
    name: 'members_list',
    description:
      '查询全组成员运行态与进展（仅 @orchestrator）：成员状态、会话运行态、最后活动时间、自我申报状态与停滞标记，以及当前生效 Harness / 模型 / 模式与可选模型清单',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'role_switch_model',
    description:
      '为组内成员更换模型并续跑：先停止当前回合，等待其空闲后切换模型（可选模式），再注入续跑提示。仅在同一 Harness 内更换；适用于成员模型配额耗尽或能力不足。',
    inputSchema: {
      type: 'object',
      properties: {
        member: { type: 'string', description: '成员 slug（由 members_list 获得）' },
        model_id: {
          type: 'string',
          description: '目标模型 id（须在成员当前 Harness 的可用模型清单内）',
        },
        mode_id: {
          type: 'string',
          description:
            '可选模式 id；缺省 / 空串 = 保持当前模式（要切模式须传成员当前 Harness 的模式清单中的非空 id）',
        },
        continue_prompt: { type: 'string', description: '可选续跑附加指令（≤500 字符）' },
      },
      required: ['member', 'model_id'],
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
