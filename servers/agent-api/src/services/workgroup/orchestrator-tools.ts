import {
  WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME,
  WORKGROUP_ORCHESTRATOR_TOOL_DEFINITIONS,
} from './platform-servers.js';
import { ORCHESTRATOR_SLUG } from '../../models/workgroup-member.js';
import { WorkgroupError, workgroupService } from './service.js';
import {
  handleWorkgroupMcpRequest,
  requireStringParam,
  type WorkgroupJsonRpcRequest,
  type WorkgroupMcpOutcome,
} from './mcp-helpers.js';

/** `agent-workgroup-orchestrator-tools` 调用方上下文 */
export interface WorkgroupOrchestratorToolsCaller {
  userId: string;
  sessionId: string;
  workgroup?: { workgroupId: string; memberSlug: string };
}

function requireOrchestratorScope(caller: WorkgroupOrchestratorToolsCaller): string {
  if (!caller.workgroup?.workgroupId || !caller.workgroup?.memberSlug) {
    throw new WorkgroupError('SCOPE_REQUIRED', '当前会话缺少工作组作用域，无法调用编排者工具');
  }
  if (caller.workgroup.memberSlug !== ORCHESTRATOR_SLUG) {
    throw new WorkgroupError('FORBIDDEN', '仅编排者 @orchestrator 可创建或销毁角色');
  }
  return caller.workgroup.workgroupId;
}

/** 工具统一入口：role_create / role_destroy */
export async function callWorkgroupOrchestratorTool(
  caller: WorkgroupOrchestratorToolsCaller,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const workgroupId = requireOrchestratorScope(caller);
  await workgroupService.assertMemberScope(workgroupId, ORCHESTRATOR_SLUG);

  switch (name) {
    case 'role_create': {
      const slug = requireStringParam(args, 'slug', '角色 slug 在工作组内唯一。');
      const subject = requireStringParam(args, 'subject', '角色主题用于 Dashboard 展示。');
      if (typeof args.initial_prompt !== 'string') {
        throw new WorkgroupError('INVALID_PARAMS', 'initial_prompt 必须为字符串');
      }
      return workgroupService.createMember(caller.userId, workgroupId, {
        slug,
        subject,
        initialPrompt: args.initial_prompt,
      });
    }
    case 'role_destroy': {
      const slug = requireStringParam(args, 'slug', '角色 slug 可从 Dashboard 或消息中获得。');
      return workgroupService.destroyMember(caller.userId, workgroupId, slug);
    }
    default:
      throw new Error(`unknown workgroup orchestrator tool: ${name}`);
  }
}

export async function handleWorkgroupOrchestratorToolsMcpRequest(
  caller: WorkgroupOrchestratorToolsCaller,
  request: WorkgroupJsonRpcRequest,
): Promise<WorkgroupMcpOutcome> {
  return handleWorkgroupMcpRequest(
    WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME,
    WORKGROUP_ORCHESTRATOR_TOOL_DEFINITIONS,
    request,
    (name, args) => callWorkgroupOrchestratorTool(caller, name, args),
  );
}
