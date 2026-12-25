import { z } from 'zod';
import { isValidObjectId } from 'mongoose';
import { encodeSessionCursor, decodeSessionCursor } from '../session.js';
import { sessionService } from '../session.js';
import { sessionMessageService } from '../session-message-service.js';
import { sessionQueueService } from '../session-queue.js';
import { controllerService } from '../controller.js';
import { configuredWorkflowService } from '../workflow/configured.js';
import { workflowInstanceService } from '../workflow/instance.js';
import { workgroupService } from '../workgroup/service.js';
import { Session as SessionModel } from '../../models/session.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Workgroup } from '../../models/workgroup.js';
import { ControlPlaneError, toToolError } from './errors.js';
import { resolveRequiredWorkingDirectoryId, WorkingDirectoryAliasError } from '../working-directory-alias.js';
import { auditToolResult } from './audit.js';
import {
  assertWorkspaceAllowed,
  resolveResourceWorkspace,
  resolveVisibleAllowlist,
  runInAllowedWorkspaces,
  runInWorkspace,
} from './workspace-scope.js';
import type { ControlPlaneAuth, McpToolDefinition } from './types.js';

const SESSION_STATUSES = new Set([
  'creating',
  'connecting',
  'idling',
  'running',
  'disconnected',
  'ended',
]);
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const SUMMARY_MESSAGE_LIMIT = 10;
const SUMMARY_TEXT_MAX = 500;

class ValidationError extends ControlPlaneError {
  constructor() {
    super('VALIDATION_ERROR');
  }
}

function requireString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || value.trim() === '') throw new ValidationError();
  return value.trim();
}

/** id 型参数：缺失/格式错统一 `VALIDATION_ERROR`（不把 CastError 暴露成 INTERNAL_ERROR）。 */
function requireObjectId(args: Record<string, unknown>, key: string): string {
  const value = requireString(args, key);
  if (!isValidObjectId(value)) throw new ValidationError();
  return value;
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.trim() === '') throw new ValidationError();
  return value.trim();
}

function optionalBool(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw new ValidationError();
  return value;
}

function optionalStringArray(args: Record<string, unknown>, key: string): string[] | undefined {
  const value = args[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ValidationError();
  }
  return value as string[];
}

function pagination(args: Record<string, unknown>): { limit: number; cursor?: string } {
  let limit = DEFAULT_LIMIT;
  if (args.limit !== undefined && args.limit !== null) {
    if (
      typeof args.limit !== 'number' ||
      !Number.isInteger(args.limit) ||
      args.limit < 1 ||
      args.limit > MAX_LIMIT
    ) {
      throw new ValidationError();
    }
    limit = args.limit;
  }
  let cursor: string | undefined;
  if (args.cursor !== undefined && args.cursor !== null) {
    if (typeof args.cursor !== 'string' || !decodeSessionCursor(args.cursor)) throw new ValidationError();
    cursor = args.cursor;
  }
  return { limit, cursor };
}

function iso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

/** 跨工作区合并后的稳定排序：createdAt DESC, _id DESC（与 cursor 复合键一致）。 */
function compareByCreatedAtDesc(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): number {
  const created = String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? ''));
  if (created !== 0) return created;
  return String(b.id ?? '').localeCompare(String(a.id ?? ''));
}

function mapSessionItem(session: Record<string, unknown>, workspaceId: string) {
  return {
    id: String(session.id ?? session._id ?? ''),
    title: session.title ?? 'New Session',
    status: session.status ?? null,
    controllerId: session.controllerId ?? null,
    acpServerType: session.acpServerType ?? null,
    workspaceId,
    workingDirectoryId: session.workingDirectoryId ?? session.controllerWorkspaceId ?? null,
    projectWorkspaceId: session.workingDirectoryId ?? session.controllerWorkspaceId ?? null,
    createdAt: session.createdAt ?? null,
    updatedAt: session.updatedAt ?? null,
    endedAt: session.endedAt ?? null,
  };
}

function messageText(message: Record<string, unknown>): string {
  const parts: string[] = [];
  const content = message.content;
  const collect = (value: unknown): void => {
    if (typeof value === 'string') {
      parts.push(value);
      return;
    }
    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (typeof record.text === 'string') parts.push(record.text);
      if (record.content) collect(record.content);
    }
  };
  collect(content);
  if (typeof message.metadata === 'string') {
    try {
      const parsed = JSON.parse(message.metadata) as { parts?: unknown };
      if (Array.isArray(parsed.parts)) {
        for (const part of parsed.parts) {
          if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text') {
            const text = (part as { text?: unknown }).text;
            if (typeof text === 'string') parts.push(text);
          }
        }
      }
    } catch {
      // ignore non-JSON metadata
    }
  }
  return parts.join('').slice(0, SUMMARY_TEXT_MAX);
}

function mapWorkflowNode(node: Record<string, unknown>) {
  const rejectInfo = node.rejectInfo as Record<string, unknown> | null | undefined;
  const failInfo = node.failInfo as Record<string, unknown> | null | undefined;
  return {
    id: String(node.nodeId ?? ''),
    nodeId: String(node.nodeId ?? ''),
    nodeKey: node.nodeKey ?? null,
    type: node.type ?? null,
    name: node.name ?? null,
    status: node.status ?? null,
    stage: node.stage ?? null,
    dependsOn: (node.dependsOn as unknown[]) ?? [],
    sessionId: node.sessionId ? String(node.sessionId) : null,
    startedAt: iso(node.startedAt),
    reworkedAt: iso(node.reworkedAt),
    reworkCount: Number(node.reworkCount ?? 0),
    rejectInfo: rejectInfo?.reason
      ? {
          reason: rejectInfo.reason,
          fromNodeId: rejectInfo.fromNodeId ?? null,
          at: iso(rejectInfo.at),
        }
      : null,
    failInfo: failInfo?.reason
      ? { reason: failInfo.reason, source: failInfo.source, at: iso(failInfo.at) }
      : null,
  };
}

function instanceStatus(nodes: Array<Record<string, unknown>>): string {
  if (nodes.some((node) => node.status === 'FAILED' || node.status === 'RETRY_FAILED')) {
    return 'FAILED';
  }
  if (nodes.some((node) => node.status === 'RUNNING')) return 'RUNNING';
  if (nodes.some((node) => node.status === 'REJECT' || node.status === 'REWORK')) return 'REJECT';
  if (nodes.length > 0 && nodes.every((node) => node.status === 'DONE')) return 'DONE';
  return 'PENDING';
}

// ---------------------------------------------------------------------------
// 工具实现
// ---------------------------------------------------------------------------

async function listWorkspaces(auth: ControlPlaneAuth): Promise<unknown> {
  return { items: await resolveVisibleAllowlist(auth) };
}

async function listControllers(
  auth: ControlPlaneAuth,
  args: Record<string, unknown>,
): Promise<unknown> {
  const workspaceId = optionalString(args, 'workspaceId');
  const collect = async (ctx: { id: string }) => {
    const controllers = await controllerService.findAllByUser(auth.userId);
    return controllers.map((controller) => ({
      id: controller.id,
      name: controller.name,
      type: controller.type,
      status: controller.status,
      online: controller.status === 'online',
      workspaceId: ctx.id,
      lastHeartbeatAt: controller.lastHeartbeatAt ?? null,
    }));
  };
  if (workspaceId) {
    const items = await runInWorkspace(auth, workspaceId, (ctx) => collect(ctx));
    return { items };
  }
  const results = await runInAllowedWorkspaces(auth, (ctx) => collect(ctx));
  return { items: results.flatMap((entry) => entry.value) };
}

async function listSessions(
  auth: ControlPlaneAuth,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { limit, cursor } = pagination(args);
  const workspaceId = optionalString(args, 'workspaceId');
  const status = optionalString(args, 'status');
  if (status && !SESSION_STATUSES.has(status)) throw new ValidationError();

  const collect = async (ctx: { id: string }) => {
    const rows = await sessionService.findAllByUser(auth.userId, {
      ...(status ? { status } : {}),
      limit,
      ...(cursor ? { cursor } : {}),
    });
    return rows.map((row) => mapSessionItem(row, ctx.id));
  };

  let items: Array<Record<string, unknown>>;
  if (workspaceId) {
    items = await runInWorkspace(auth, workspaceId, (ctx) => collect(ctx));
  } else {
    const results = await runInAllowedWorkspaces(auth, (ctx) => collect(ctx));
    items = results.flatMap((entry) => entry.value);
  }
  items.sort(compareByCreatedAtDesc);
  items = items.slice(0, limit);
  const last = items[items.length - 1];
  const nextCursor =
    last && items.length === limit
      ? encodeSessionCursor({ createdAt: new Date(String(last.createdAt)), _id: last.id })
      : null;
  return { items, nextCursor };
}

async function getSessionSummary(
  auth: ControlPlaneAuth,
  args: Record<string, unknown>,
): Promise<unknown> {
  const sessionId = requireObjectId(args, 'sessionId');
  const workspaceId = await resolveResourceWorkspace(auth, SessionModel, sessionId, 'workspaceId');
  if (!workspaceId) throw new ControlPlaneError('SESSION_NOT_FOUND');
  return runInWorkspace(auth, workspaceId, async () => {
    const session = await sessionService.findById(sessionId, auth.userId);
    if (!session) throw new ControlPlaneError('SESSION_NOT_FOUND');
    let messages: Array<Record<string, unknown>> = [];
    // DB/归属异常向上抛：由 toToolError 映射 SESSION_NOT_FOUND/INTERNAL_ERROR，禁止静默空消息
    messages = await sessionService.getMessages(sessionId, auth.userId, {
      limit: SUMMARY_MESSAGE_LIMIT,
    });
    return {
      id: session.id,
      title: session.title,
      status: session.status,
      controllerId: session.controllerId,
      acpServerType: session.acpServerType,
      workspaceId,
      workingDirectoryId: session.workingDirectoryId ?? session.controllerWorkspaceId ?? null,
      projectWorkspaceId: session.workingDirectoryId ?? session.controllerWorkspaceId ?? null,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      endedAt: session.endedAt ?? null,
      messages: messages.map((message) => ({
        id: message.id,
        direction: message.direction,
        type: message.type,
        text: messageText(message),
        createdAt: message.createdAt,
      })),
    };
  });
}

async function listWorkflows(
  auth: ControlPlaneAuth,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { limit, cursor } = pagination(args);
  const workspaceId = optionalString(args, 'workspaceId');
  const collect = async (ctx: { id: string }) => {
    const rows = await configuredWorkflowService.listForUser(auth.userId, undefined, {
      limit,
      ...(cursor ? { cursor } : {}),
    });
    return rows.map((row) => ({
      id: String(row._id),
      name: row.name,
      controllerId: row.controllerId ? String(row.controllerId) : null,
      workspaceId: ctx.id,
      sourceKind: row.sourceKind ?? 'PLATFORM',
      createdAt: iso(row.createdAt),
    }));
  };
  let items: Array<Record<string, unknown>>;
  if (workspaceId) {
    items = await runInWorkspace(auth, workspaceId, (ctx) => collect(ctx));
  } else {
    const results = await runInAllowedWorkspaces(auth, (ctx) => collect(ctx));
    items = results.flatMap((entry) => entry.value);
  }
  items.sort(compareByCreatedAtDesc);
  items = items.slice(0, limit);
  const last = items[items.length - 1];
  const nextCursor =
    last && items.length === limit
      ? encodeSessionCursor({ createdAt: new Date(String(last.createdAt)), _id: last.id })
      : null;
  return { items, nextCursor };
}

async function getWorkflowRun(
  auth: ControlPlaneAuth,
  args: Record<string, unknown>,
): Promise<unknown> {
  const workflowInstanceId = requireObjectId(args, 'workflowInstanceId');
  const workspaceId = await resolveResourceWorkspace(
    auth,
    WorkflowInstance,
    workflowInstanceId,
    'resourceWorkspaceId',
  );
  if (!workspaceId) throw new ControlPlaneError('RESOURCE_NOT_FOUND');
  return runInWorkspace(auth, workspaceId, async () => {
    const instance = (await workflowInstanceService.findById(
      workflowInstanceId,
      auth.userId,
    )) as Record<string, unknown> | null;
    if (!instance) throw new ControlPlaneError('RESOURCE_NOT_FOUND');
    const nodes = ((instance.nodes as Array<Record<string, unknown>>) ?? []).map(mapWorkflowNode);
    return {
      id: String(instance._id),
      name: instance.name,
      status: instanceStatus((instance.nodes as Array<Record<string, unknown>>) ?? []),
      controllerId: instance.controllerId ? String(instance.controllerId) : null,
      workspaceId,
      workingDirectoryId: (instance.workingDirectoryId ?? instance.workspaceId)
        ? String(instance.workingDirectoryId ?? instance.workspaceId)
        : null,
      projectWorkspaceId: (instance.workingDirectoryId ?? instance.workspaceId)
        ? String(instance.workingDirectoryId ?? instance.workspaceId)
        : null,
      createdAt: iso(instance.createdAt),
      finishedAt: iso(instance.finishedAt),
      nodes,
    };
  });
}

async function createSession(
  auth: ControlPlaneAuth,
  args: Record<string, unknown>,
): Promise<unknown> {
  const workspaceId = requireObjectId(args, 'workspaceId');
  const controllerId = requireObjectId(args, 'controllerId');
  const workingDirectoryId = resolveControlPlaneWorkingDirectoryId(args);
  const acpServerType = optionalString(args, 'acpServerType') ?? 'opencode';
  const initialPromptRaw = args.initialPrompt;
  let initialPrompt: string | undefined;
  if (initialPromptRaw !== undefined && initialPromptRaw !== null) {
    if (typeof initialPromptRaw !== 'string' || initialPromptRaw.trim() === '') {
      throw new ValidationError();
    }
    initialPrompt = initialPromptRaw.trim();
  }

  return runInWorkspace(auth, workspaceId, async () => {
    const created = await sessionService.create(auth.userId, {
      controllerId,
      acpServerType,
      workingDirectoryId,
      workspaceId: workingDirectoryId,
      resourceWorkspaceId: workspaceId,
      ...(optionalBool(args, 'enableWorktree') !== undefined
        ? { enableWorktree: optionalBool(args, 'enableWorktree') }
        : {}),
      ...(optionalString(args, 'worktreeBranchSuffix')
        ? { worktreeBranchSuffix: optionalString(args, 'worktreeBranchSuffix') }
        : {}),
      ...(optionalString(args, 'existingWorktreePath')
        ? { existingWorktreePath: optionalString(args, 'existingWorktreePath') }
        : {}),
      ...(optionalString(args, 'modeId') ? { modeId: optionalString(args, 'modeId') } : {}),
      ...(optionalString(args, 'modelId') ? { modelId: optionalString(args, 'modelId') } : {}),
      ...(optionalString(args, 'systemPrompt')
        ? { systemPrompt: optionalString(args, 'systemPrompt') }
        : {}),
      ...(optionalStringArray(args, 'additionalDirectories')
        ? { additionalDirectories: optionalStringArray(args, 'additionalDirectories') }
        : {}),
      ...(optionalStringArray(args, 'mcpServerIds')
        ? { mcpServerIds: optionalStringArray(args, 'mcpServerIds') }
        : {}),
      ...(optionalStringArray(args, 'customMcpServerIds')
        ? { customMcpServerIds: optionalStringArray(args, 'customMcpServerIds') }
        : {}),
    });
    const sessionId = String(created.id);
    if (!initialPrompt) {
      return {
        sessionId,
        status: created.status,
        queuedPromptId: null,
        initialPromptAccepted: null,
      };
    }
    try {
      const queued = await sessionQueueService.enqueue(sessionId, auth.userId, {
        content: initialPrompt,
        mode: 'QUEUE',
      });
      return {
        sessionId,
        status: created.status,
        queuedPromptId: String(queued.id),
        initialPromptAccepted: true,
      };
    } catch (err) {
      // 入队失败不回滚已建会话（D18）；透出真实错误码（QUEUE_FULL / QUEUE_* 等）
      const extensions = (err as { extensions?: { code?: string } } | null)?.extensions;
      return {
        sessionId,
        status: created.status,
        queuedPromptId: null,
        initialPromptAccepted: false,
        initialPromptError: extensions?.code ?? toToolError(err).code,
      };
    }
  });
}

async function sendSessionMessage(
  auth: ControlPlaneAuth,
  args: Record<string, unknown>,
): Promise<unknown> {
  const sessionId = requireObjectId(args, 'sessionId');
  const text = requireString(args, 'text');
  const workspaceId = await resolveResourceWorkspace(auth, SessionModel, sessionId, 'workspaceId');
  if (!workspaceId) throw new ControlPlaneError('SESSION_NOT_FOUND');
  return runInWorkspace(auth, workspaceId, async () => {
    // 控制面写入口：ended 会话必须拒绝（契约 §4「只读」；GraphQL 共享链路的只读判定
    // 不覆盖 status==='ended'，因此在进入共享 sendUserMessage 前显式校验，避免写 acpmessages）
    const session = await sessionService.findById(sessionId, auth.userId);
    if (!session || session.status === 'ended') {
      throw new ControlPlaneError('SESSION_NOT_FOUND');
    }
    const message = await sessionMessageService.sendUserMessage(auth.userId, sessionId, {
      type: 'text',
      content: text,
    });
    return {
      messageId: String(message.id),
      sessionId,
      createdAt: message.createdAt,
    };
  });
}

async function triggerWorkflow(
  auth: ControlPlaneAuth,
  args: Record<string, unknown>,
): Promise<unknown> {
  const workspaceId = requireObjectId(args, 'workspaceId');
  const configuredWorkflowId = requireObjectId(args, 'configuredWorkflowId');
  const controllerId = requireObjectId(args, 'controllerId');
  const workingDirectoryId = resolveControlPlaneWorkingDirectoryId(args);
  const name = optionalString(args, 'name');
  const createWorkflowWorktree = optionalBool(args, 'createWorkflowWorktree');

  return runInWorkspace(auth, workspaceId, async () => {
    const configured = (await configuredWorkflowService.findById(
      configuredWorkflowId,
      auth.userId,
    )) as Record<string, unknown> | null;
    if (!configured) throw new ControlPlaneError('RESOURCE_NOT_FOUND');
    if (configured.controllerId && String(configured.controllerId) !== controllerId) {
      throw new ControlPlaneError('RESOURCE_NOT_FOUND');
    }
    const nodes = ((configured.nodes as Array<Record<string, unknown>>) ?? []).map((node) => ({
      nodeKey: String(node.nodeKey),
      type: node.type as 'HUMAN' | 'AI' | 'FLAG' | undefined,
      name: node.name as string | undefined,
      description: (node.description as string | null | undefined) ?? null,
      stage: node.stage as string | undefined,
      prompts: (node.prompts as string[] | null | undefined) ?? null,
      artifactTitles: (node.artifactTitles as string[] | null | undefined) ?? null,
      dependsOn: (node.dependsOn as string[] | undefined) ?? [],
      requiresWorktree: Boolean(node.requiresWorktree),
      linkUpstreamPullRequest: Boolean(node.linkUpstreamPullRequest),
      reworkSessionBehavior: (node.reworkSessionBehavior as never) ?? null,
      reworkCompactOriginalContext: (node.reworkCompactOriginalContext as boolean | null) ?? null,
      resumeSessionBehavior: (node.resumeSessionBehavior as never) ?? null,
      resumeCompactOriginalContext: (node.resumeCompactOriginalContext as boolean | null) ?? null,
      agentConfig: (node.agentConfig as never) ?? null,
      sortOrder: (node.sortOrder as number | null) ?? null,
    }));
    const instance = (await workflowInstanceService.instantiate(auth.userId, {
      source: 'CONFIGURED',
      configuredWorkflowId,
      controllerId,
      workingDirectoryId,
      workspaceId: workingDirectoryId,
      name: name ?? String(configured.name),
      nodes,
      creationOrigin: 'AUTOMATION',
      ...(createWorkflowWorktree !== undefined ? { createWorkflowWorktree } : {}),
    })) as unknown as Record<string, unknown>;
    const instanceNodes = (instance.nodes as Array<Record<string, unknown>>) ?? [];
    return {
      instanceId: String(instance._id),
      name: String(instance.name),
      firstNodeStatus: instanceNodes[0]?.status ?? 'READY',
    };
  });
}

async function dispatchWorkgroupTask(
  auth: ControlPlaneAuth,
  args: Record<string, unknown>,
): Promise<unknown> {
  const workgroupId = requireObjectId(args, 'workgroupId');
  const task = requireString(args, 'task');
  const workspaceId = await resolveResourceWorkspace(
    auth,
    Workgroup,
    workgroupId,
    'workspaceId',
  );
  if (!workspaceId) throw new ControlPlaneError('RESOURCE_NOT_FOUND');
  return runInWorkspace(auth, workspaceId, async () => {
    const message = await workgroupService.sendMessageByHuman(auth.userId, workgroupId, {
      body: task,
    });
    return {
      messageId: message.id,
      slug: message.slug,
      subject: message.subject,
      sender: message.sender,
    };
  });
}

// ---------------------------------------------------------------------------
// 注册表
// ---------------------------------------------------------------------------

/** 控制面 MCP 工作目录入参归一（Required 组）：支持 canonical 与旧 projectWorkspaceId。 */
function resolveControlPlaneWorkingDirectoryId(args: Record<string, unknown>): string {
  try {
    const id = resolveRequiredWorkingDirectoryId(
      {
        workingDirectoryId: typeof args.workingDirectoryId === 'string' ? args.workingDirectoryId : null,
        legacyId: typeof args.projectWorkspaceId === 'string' ? args.projectWorkspaceId : null,
      },
      'projectWorkspaceId',
      { surface: 'mcp', legacyName: 'projectWorkspaceId', canonicalName: 'workingDirectoryId' },
    );
    if (!isValidObjectId(id)) throw new ValidationError();
    return id;
  } catch (err) {
    if (err instanceof WorkingDirectoryAliasError) throw new ValidationError();
    throw err;
  }
}

const inputSchemaBase = {
  workspaceId: z.string().optional(),
};

export const MCP_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: 'list_workspaces',
    description: '列出 PAT 授权且当前可见的租户工作区',
    requiredScope: null,
    inputSchema: {},
    handler: (auth) => listWorkspaces(auth),
  },
  {
    name: 'list_controllers',
    description: '列出授权工作区内的控制器',
    requiredScope: 'SESSIONS_READ',
    inputSchema: inputSchemaBase,
    handler: listControllers,
  },
  {
    name: 'list_sessions',
    description: '列出授权工作区内的会话（分页）',
    requiredScope: 'SESSIONS_READ',
    inputSchema: {
      workspaceId: z.string().optional(),
      status: z.string().optional(),
      limit: z.number().optional(),
      cursor: z.string().optional(),
    },
    handler: listSessions,
  },
  {
    name: 'get_session_summary',
    description: '获取会话元数据与最近消息摘录',
    requiredScope: 'SESSIONS_READ',
    inputSchema: { sessionId: z.string() },
    handler: getSessionSummary,
  },
  {
    name: 'list_workflows',
    description: '列出授权工作区内的已配置工作流（分页）',
    requiredScope: 'WORKFLOWS_READ',
    inputSchema: {
      workspaceId: z.string().optional(),
      limit: z.number().optional(),
      cursor: z.string().optional(),
    },
    handler: listWorkflows,
  },
  {
    name: 'get_workflow_run',
    description: '获取工作流实例运行详情（节点状态即事件面）',
    requiredScope: 'WORKFLOWS_READ',
    inputSchema: { workflowInstanceId: z.string() },
    handler: getWorkflowRun,
  },
  {
    name: 'create_session',
    description: '在授权工作区创建会话（可选 initialPrompt 入队）',
    requiredScope: 'SESSIONS_WRITE',
    inputSchema: {
      workspaceId: z.string(),
      controllerId: z.string(),
      workingDirectoryId: z.string().optional(),
      projectWorkspaceId: z.string().optional(),
      acpServerType: z.string().optional(),
      enableWorktree: z.boolean().optional(),
      worktreeBranchSuffix: z.string().optional(),
      existingWorktreePath: z.string().optional(),
      modeId: z.string().optional(),
      modelId: z.string().optional(),
      systemPrompt: z.string().optional(),
      additionalDirectories: z.array(z.string()).optional(),
      mcpServerIds: z.array(z.string()).optional(),
      customMcpServerIds: z.array(z.string()).optional(),
      initialPrompt: z.unknown().optional(),
    },
    handler: createSession,
  },
  {
    name: 'send_session_message',
    description: '向授权会话发送消息',
    requiredScope: 'SESSIONS_WRITE',
    inputSchema: { sessionId: z.string(), text: z.string() },
    handler: sendSessionMessage,
  },
  {
    name: 'trigger_workflow',
    description: '触发已配置工作流',
    requiredScope: 'WORKFLOWS_TRIGGER',
    inputSchema: {
      workspaceId: z.string(),
      configuredWorkflowId: z.string(),
      controllerId: z.string(),
      workingDirectoryId: z.string().optional(),
      projectWorkspaceId: z.string().optional(),
      name: z.string().optional(),
      createWorkflowWorktree: z.boolean().optional(),
    },
    handler: triggerWorkflow,
  },
  {
    name: 'dispatch_workgroup_task',
    description: '向工作组派发任务',
    requiredScope: 'WORKGROUPS_DISPATCH',
    inputSchema: { workgroupId: z.string(), task: z.string() },
    handler: dispatchWorkgroupTask,
  },
];

export const MCP_TOOL_NAMES = MCP_TOOL_DEFINITIONS.map((tool) => tool.name);

export function isKnownTool(name: unknown): boolean {
  return typeof name === 'string' && MCP_TOOL_NAMES.includes(name);
}

/** 执行单个工具：scope 校验 → handler → 审计（成功/失败均至多一条）。 */
export async function executeTool(
  auth: ControlPlaneAuth,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ data?: unknown; error?: ControlPlaneError }> {
  const definition = MCP_TOOL_DEFINITIONS.find((tool) => tool.name === toolName);
  const started = Date.now();
  const workspaceId = typeof args.workspaceId === 'string' ? args.workspaceId : undefined;
  if (!definition) {
    const error = new ControlPlaneError('RESOURCE_NOT_FOUND');
    auditToolResult(auth, toolName, error.code, Date.now() - started, { workspaceId });
    return { error };
  }
  try {
    if (definition.requiredScope && !auth.scopes.includes(definition.requiredScope)) {
      throw new ControlPlaneError('SCOPE_DENIED');
    }
    const data = await definition.handler(auth, args);
    auditToolResult(auth, toolName, 'ok', Date.now() - started, { workspaceId });
    return { data };
  } catch (err) {
    const error =
      err instanceof ControlPlaneError ? err : toToolError(err);
    auditToolResult(auth, toolName, error.code, Date.now() - started, {
      workspaceId,
      ...(error.code === 'INTERNAL_ERROR' ? { err } : {}),
    });
    return { error };
  }
}

export function getControlPlaneToolDefinitions(): readonly McpToolDefinition[] {
  return MCP_TOOL_DEFINITIONS;
}

/**
 * 进程内调用入口（供 HostedRunner 与控制器 Bot 平台 MCP 复用；不经过 HTTP/PAT）。
 * 调用方必须已在当前用户真实 `WorkspaceContext` 内运行。
 */
export async function executeControlPlaneToolInProcess(
  ctx: {
    userId: string;
    tenantId: string;
    workspaceId: string;
    role: 'admin' | 'developer';
    readOnly: boolean;
  },
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ data?: unknown; error?: ControlPlaneError }> {
  const definition = MCP_TOOL_DEFINITIONS.find((tool) => tool.name === toolName);
  if (!definition) {
    return { error: new ControlPlaneError('RESOURCE_NOT_FOUND') };
  }
  const auth: ControlPlaneAuth = {
    patId: 'in-process-bot',
    userId: ctx.userId,
    tenantId: ctx.tenantId,
    workspaceIds: [ctx.workspaceId],
    scopes: definition.requiredScope ? [definition.requiredScope] : [],
  };
  try {
    const data = await definition.handler(auth, args);
    return { data };
  } catch (err) {
    const error = err instanceof ControlPlaneError ? err : toToolError(err);
    return { error };
  }
}
