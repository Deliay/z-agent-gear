import {
  WORKGROUP_MEMBER_TOOLS_SERVER_NAME,
  WORKGROUP_MEMBER_TOOL_DEFINITIONS,
} from './platform-servers.js';
import { WorkgroupError, workgroupService } from './service.js';
import {
  handleWorkgroupMcpRequest,
  requireStringParam,
  type WorkgroupJsonRpcRequest,
  type WorkgroupMcpOutcome,
} from './mcp-helpers.js';

/** `agent-workgroup-member-tools` 调用方上下文（WorkgroupScope 来自 scoped token payload） */
export interface WorkgroupMemberToolsCaller {
  userId: string;
  sessionId: string;
  workgroup?: { workgroupId: string; memberSlug: string };
}

function requireScope(caller: WorkgroupMemberToolsCaller): {
  workgroupId: string;
  memberSlug: string;
} {
  if (!caller.workgroup?.workgroupId || !caller.workgroup?.memberSlug) {
    throw new WorkgroupError('SCOPE_REQUIRED', '当前会话缺少工作组作用域，无法调用成员工具');
  }
  return caller.workgroup;
}

/** 工具统一入口：成员五能力 */
export async function callWorkgroupMemberTool(
  caller: WorkgroupMemberToolsCaller,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { workgroupId, memberSlug } = requireScope(caller);
  // 鉴权链第一环：成员归属校验（后续每个能力再次复用服务层校验）
  await workgroupService.assertMemberScope(workgroupId, memberSlug);

  switch (name) {
    case 'messages_list':
      return workgroupService.listMessages(workgroupId);

    case 'message_body': {
      const messageId = requireStringParam(args, 'messageId', '消息 ID 可从 messages_list 获得。');
      return workgroupService.getMessageBody(caller.userId, workgroupId, memberSlug, messageId);
    }

    case 'message_send':
      return workgroupService.sendMessage(caller.userId, workgroupId, memberSlug, {
        slug: args.slug,
        subject: args.subject,
        description: args.description,
        body: args.body,
        receivers: args.receivers,
        delivery: args.delivery,
      });

    case 'status_update':
      return workgroupService.updateStatus(workgroupId, memberSlug, {
        subject: args.subject,
        description: args.description,
      });

    case 'messages_unread':
      return workgroupService.listUnread(caller.userId, workgroupId, memberSlug);

    default:
      throw new Error(`unknown workgroup member tool: ${name}`);
  }
}

export async function handleWorkgroupMemberToolsMcpRequest(
  caller: WorkgroupMemberToolsCaller,
  request: WorkgroupJsonRpcRequest,
): Promise<WorkgroupMcpOutcome> {
  return handleWorkgroupMcpRequest(
    WORKGROUP_MEMBER_TOOLS_SERVER_NAME,
    WORKGROUP_MEMBER_TOOL_DEFINITIONS,
    request,
    (name, args) => callWorkgroupMemberTool(caller, name, args),
  );
}
