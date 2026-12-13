import {
  WORKGROUP_TOOLS_SERVER_NAME,
  WORKGROUP_TOOL_DEFINITIONS,
} from './platform-servers.js';
import { workgroupService } from './service.js';
import {
  handleWorkgroupMcpRequest,
  requireStringParam,
  type WorkgroupJsonRpcRequest,
  type WorkgroupMcpOutcome,
} from './mcp-helpers.js';

/** `agent-workgroup-tools` 调用方上下文（来自 scoped token payload） */
export interface WorkgroupToolsCaller {
  userId: string;
  sessionId: string;
}

/** 工具统一入口：workgroup_create / workgroup_list */
export async function callWorkgroupTool(
  caller: WorkgroupToolsCaller,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (name) {
    case 'workgroup_create': {
      const nameValue = requireStringParam(args, 'name', '工作组名称 trim 后 1~64 字符。');
      const goal = requireStringParam(args, 'goal', '工作组目标会写入编排者初始提示词。');
      return workgroupService.create(caller.userId, caller.sessionId, {
        name: nameValue,
        goal,
        worktreeMode: args.worktree_mode,
      });
    }
    case 'workgroup_list':
      return workgroupService.list(caller.userId);
    default:
      throw new Error(`unknown workgroup tool: ${name}`);
  }
}

export async function handleWorkgroupToolsMcpRequest(
  caller: WorkgroupToolsCaller,
  request: WorkgroupJsonRpcRequest,
): Promise<WorkgroupMcpOutcome> {
  return handleWorkgroupMcpRequest(
    WORKGROUP_TOOLS_SERVER_NAME,
    WORKGROUP_TOOL_DEFINITIONS,
    request,
    (name, args) => callWorkgroupTool(caller, name, args),
  );
}
