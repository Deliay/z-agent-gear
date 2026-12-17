import { logLegacyAliasUse } from '../working-directory-alias.js';
import {
  WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME,
  WORKGROUP_ORCHESTRATOR_TOOL_DEFINITIONS,
} from './platform-servers.js';
import { ORCHESTRATOR_SLUG } from '../../models/workgroup-member.js';
import { WorkgroupError, workgroupService } from './service.js';
import { getHarnessOptions, listAvailableHarnesses } from './harness-capability.js';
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
    throw new WorkgroupError('FORBIDDEN', '仅编排者 @orchestrator 可执行编排操作');
  }
  return caller.workgroup.workgroupId;
}

/** 工具统一入口：role_create / role_destroy / harness_list / harness_options */
export async function callWorkgroupOrchestratorTool(
  caller: WorkgroupOrchestratorToolsCaller,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const workgroupId = requireOrchestratorScope(caller);
  await workgroupService.assertMemberScope(workgroupId, ORCHESTRATOR_SLUG);

  switch (name) {
    case 'role_create': {
      if (args.worktree_mode === 'WORKSPACE') {
        logLegacyAliasUse('mcp', 'WORKSPACE', 'WORKING_DIRECTORY');
      }
      const slug = requireStringParam(args, 'slug', '角色 slug 在工作组内唯一。');
      const subject = requireStringParam(args, 'subject', '角色主题用于 Dashboard 展示。');
      if (typeof args.initial_prompt !== 'string') {
        throw new WorkgroupError('INVALID_PARAMS', 'initial_prompt 必须为字符串');
      }
      const created = await workgroupService.createMember(caller.userId, workgroupId, {
        slug,
        subject,
        initialPrompt: args.initial_prompt,
        acpServerType: args.acp_server_type,
        modeId: args.mode_id,
        modelId: args.model_id,
        worktreeMode: args.worktree_mode,
      });
      // 契约 §3.2.3：成员视图回显 agent_config（三项快照或 null）与生效范围，MCP wire 为 snake_case
      return {
        slug: created.slug,
        agent_config: created.agentConfig ?? null,
        worktree_mode: created.worktreeMode,
        worktree_scope: created.worktreeScope ?? null,
      };
    }
    case 'role_destroy': {
      const slug = requireStringParam(args, 'slug', '角色 slug 可从 Dashboard 或消息中获得。');
      return workgroupService.destroyMember(caller.userId, workgroupId, slug);
    }
    case 'members_list': {
      const summary = await workgroupService.listMembersForOrchestrator(workgroupId);
      if (!summary) {
        throw new WorkgroupError('NOT_FOUND', '工作组不存在或无权限');
      }
      // 只暴露运行态元数据（与详情页读模型同源），不含消息/会话正文。
      // 含当前生效 Harness / 模型 / 模式与可选模型清单，编排者可「查清 → 决定 → 切换」闭环。
      return {
        group: summary.group,
        members: summary.members.map((member) => ({
          slug: member.slug,
          kind: member.kind,
          subject: member.subject,
          state: member.state,
          sessionStatus: member.sessionStatus,
          lastSessionActivityAt: member.lastSessionActivityAt,
          statusSubject: member.statusSubject,
          statusDescription: member.statusDescription,
          statusUpdatedAt: member.statusUpdatedAt,
          idleActionCount: member.idleActionCount,
          idleActionAt: member.idleActionAt,
          idleStalled: member.idleStalled,
          failReason: member.failReason,
          acpServerType: member.acpServerType,
          effectiveModelId: member.effectiveModelId,
          effectiveModeId: member.effectiveModeId,
          availableModels: member.availableModels,
        })),
      };
    }
    case 'role_switch_model': {
      const memberSlug = requireStringParam(args, 'member', '成员 slug 可由 members_list 获得。');
      const modelId = requireStringParam(args, 'model_id', '目标模型须在成员当前 Harness 的可用模型清单内。');
      const modeId = typeof args.mode_id === 'string' ? args.mode_id : undefined;
      const continuePrompt =
        typeof args.continue_prompt === 'string' ? args.continue_prompt : undefined;
      const result = await workgroupService.switchMemberModel(caller.userId, {
        workgroupId,
        memberSlug,
        modelId,
        modeId,
        continuePrompt,
      });
      return {
        member: {
          slug: result.member.slug,
          state: result.member.state,
          sessionStatus: result.member.sessionStatus,
          acpServerType: result.member.acpServerType,
        },
        previousModelId: result.previousModelId,
        modelId: result.modelId,
        modeId: result.modeId,
        continued: true,
      };
    }
    case 'harness_list': {
      const controllerId = await workgroupService.getGroupControllerId(caller.userId, workgroupId);
      return { harnesses: await listAvailableHarnesses(caller.userId, controllerId) };
    }
    case 'harness_options': {
      const harness = requireStringParam(
        args,
        'harness',
        'harness 标识可由 harness_list 获得，如 opencode。',
      );
      const controllerId = await workgroupService.getGroupControllerId(caller.userId, workgroupId);
      return getHarnessOptions(caller.userId, controllerId, harness);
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
