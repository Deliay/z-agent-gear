import { z } from 'zod';
import { logger as rootLogger } from '../../observability/logger.js';
import { resolveWorkspaceContext } from '../../middleware/auth.js';
import { runWithRequestAuth, runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';
import { User } from '../../models/user.js';
import {
  executeControlPlaneToolInProcess,
  getControlPlaneToolDefinitions,
} from '../control-plane-mcp/tools.js';
import { handleKnowledgeBaseToolsMcpRequest } from '../knowledge-base-tools.js';
import { handleAdminPlatformMcpRequest } from '../workflow/admin-tools.js';
import { handleWorkgroupToolsMcpRequest } from '../workgroup/tool-handlers.js';
import { handleCloudHostToolRequest } from '../cloud-host-tools.js';
import { handleValutToolsMcpRequest } from '../valut-tools.js';
import { handleCustomToolsMcpRequest, resolveExposedName } from '../custom-tools-mcp.js';
import { customToolService } from '../custom-tool-service.js';
import {
  BOT_MEMORY_TOOL_DEFINITIONS,
  handleBotMemoryToolsMcpRequest,
} from './bot-memory-tools.js';
import {
  listBotToolGroupMetas,
  registerToolGroupMeta,
  type BotToolGroupMeta,
} from './bot-tool-groups.js';
import type { StreamToolDefinition } from '../llm-api.js';

const log = rootLogger.child({ component: 'bot-tool' });

export interface BotToolExecutionContext {
  initiatorUserId: string;
  workspaceId: string;
  sessionId: string;
  botId: string;
  scope: 'WORKSPACE' | 'PROJECT';
  runtimeMode: 'HOSTED' | 'CONTROLLER';
  signal?: AbortSignal;
}

export interface BotToolExecutionResult {
  isError: boolean;
  code?: string;
  message?: string;
  output?: unknown;
}

export interface BotRegisteredTool {
  name: string;
  group: string;
  description: string;
  inputSchema: Record<string, unknown>;
  write: boolean;
  approval: 'never' | 'required';
  execute: (args: Record<string, unknown>, ctx: BotToolExecutionContext) => Promise<unknown>;
}

export type BotToolGroupProvider = (ctx: BotToolExecutionContext) => Promise<BotRegisteredTool[]>;

export const READ_ONLY_CONTROL_PLANE_TOOLS = new Set([
  'list_workspaces',
  'list_controllers',
  'list_sessions',
  'get_session_summary',
  'list_workflows',
  'get_workflow_run',
  'list_workgroups',
]);

const WRITE_TOOL_NAME_PATTERNS = [
  /create/i,
  /update/i,
  /delete/i,
  /append/i,
  /write/i,
  /install/i,
  /dispatch/i,
  /send/i,
  /cancel/i,
  /close/i,
  /archive/i,
  /rename/i,
  /remove/i,
  /start/i,
  /stop/i,
  /trigger/i,
  /reject/i,
  /complete/i,
  /fail/i,
  /resume/i,
  /move/i,
  /instantiate/i,
];

const EXPLICIT_WRITE_TOOLS = new Set([
  'instantiateWorkflowFromTemplate',
  'instantiateWorkflowFromConfigured',
  'instantiateWorkflowFromContent',
  'createWorkflowTemplate',
  'deleteWorkflowTemplate',
  'createConfiguredWorkflow',
  'deleteConfiguredWorkflow',
  'knowledge_base_create',
  'knowledge_base_document_update',
  'knowledge_base_document_delete',
  'workload_install',
  'workgroup_create',
]);

const READ_ONLY_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function inferWriteFlag(name: string): boolean {
  if (READ_ONLY_CONTROL_PLANE_TOOLS.has(name)) return false;
  if (EXPLICIT_WRITE_TOOLS.has(name)) return true;
  return WRITE_TOOL_NAME_PATTERNS.some((re) => re.test(name));
}

export function zodSchemaToJsonSchema(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return { type: 'object', properties: {} };
  if ('type' in raw && (raw as { type?: unknown }).type === 'object' && 'properties' in raw) {
    return raw as Record<string, unknown>;
  }
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    let typeName = 'string';
    let isOptional = false;
    let cur: unknown = value;
    while (cur && typeof cur === 'object') {
      if (cur instanceof z.ZodOptional || cur instanceof z.ZodDefault) {
        isOptional = true;
        cur = (cur as { _def?: { innerType?: unknown } })._def?.innerType;
        continue;
      }
      if (cur instanceof z.ZodNumber) {
        typeName = 'number';
      } else if (cur instanceof z.ZodBoolean) {
        typeName = 'boolean';
      } else if (cur instanceof z.ZodArray) {
        typeName = 'array';
      } else if (cur instanceof z.ZodRecord || cur instanceof z.ZodObject) {
        typeName = 'object';
      }
      break;
    }
    properties[key] = { type: typeName };
    if (!isOptional) required.push(key);
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

function extractMcpText(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const content = (result as { content?: Array<{ type?: string; text?: string }> }).content;
  if (!Array.isArray(content) || content.length === 0) return result;
  const text = content
    .filter((item) => item && typeof item.text === 'string')
    .map((item) => item.text as string)
    .join('\n');
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

type McpHandlerFn = (
  caller: { userId: string; sessionId: string },
  request: { method?: string; params?: { name?: string; arguments?: Record<string, unknown> } },
) => Promise<{ result?: unknown; error?: { code: string; message: string } }>;

async function loadMcpGroupTools(
  group: string,
  handler: McpHandlerFn,
  ctx: BotToolExecutionContext,
): Promise<BotRegisteredTool[]> {
  const listResp = await handler(
    { userId: ctx.initiatorUserId, sessionId: ctx.sessionId },
    { method: 'tools/list' },
  );
  const rawTools = (listResp.result as { tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }> } | undefined)?.tools ?? [];
  return rawTools.map((t) => ({
    name: t.name,
    group,
    description: t.description ?? '',
    inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
    write: inferWriteFlag(t.name),
    approval: 'never' as const,
    execute: async (args, execCtx) => {
      const callResp = await handler(
        { userId: execCtx.initiatorUserId, sessionId: execCtx.sessionId },
        { method: 'tools/call', params: { name: t.name, arguments: args } },
      );
      if (callResp.error) {
        const err = new Error(callResp.error.message) as Error & { code?: string };
        err.code = callResp.error.code;
        throw err;
      }
      return extractMcpText(callResp.result);
    },
  }));
}

export class BotToolRegistry {
  private readonly providers = new Map<string, BotToolGroupProvider>();
  private workspaceResolver: (userId: string, workspaceId: string) => Promise<WorkspaceContext> =
    (userId, workspaceId) =>
      resolveWorkspaceContext(
        { id: userId, email: '', name: '', role: 'user' } as never,
        workspaceId,
      );

  constructor() {
    this.registerBuiltinProviders();
  }

  /** 仅测试替换 workspaceContext 解析器使用。 */
  setWorkspaceResolver(fn: (userId: string, workspaceId: string) => Promise<WorkspaceContext>): void {
    this.workspaceResolver = fn;
  }

  registerToolGroup(meta: BotToolGroupMeta, provider: BotToolGroupProvider): void {
    registerToolGroupMeta(meta);
    this.providers.set(meta.key, provider);
  }

  listGroups(): BotToolGroupMeta[] {
    return listBotToolGroupMetas();
  }

  private registerBuiltinProviders(): void {
    this.providers.set('control_plane', async () =>
      getControlPlaneToolDefinitions().map((def) => ({
        name: def.name,
        group: 'control_plane',
        description: def.description,
        inputSchema: zodSchemaToJsonSchema(def.inputSchema),
        write: !READ_ONLY_CONTROL_PLANE_TOOLS.has(def.name),
        approval: 'never' as const,
        execute: async (args, execCtx) => {
          const ws = await this.workspaceResolver(execCtx.initiatorUserId, execCtx.workspaceId);
          const outcome = await executeControlPlaneToolInProcess(
            {
              userId: execCtx.initiatorUserId,
              tenantId: ws.tenantId,
              workspaceId: ws.id,
              role: ws.role,
              readOnly: ws.readOnly,
            },
            def.name,
            args,
          );
          if (outcome.error) {
            const err = new Error(outcome.error.message) as Error & { code?: string };
            err.code = outcome.error.code;
            throw err;
          }
          return outcome.data;
        },
      })),
    );

    this.providers.set('knowledge_base', (ctx) =>
      loadMcpGroupTools('knowledge_base', handleKnowledgeBaseToolsMcpRequest, ctx),
    );
    this.providers.set('workflow_admin', (ctx) =>
      loadMcpGroupTools(
        'workflow_admin',
        (caller, req) => handleAdminPlatformMcpRequest({ userId: caller.userId, sessionId: caller.sessionId }, req),
        ctx,
      ),
    );
    this.providers.set('workgroup', (ctx) =>
      loadMcpGroupTools('workgroup', handleWorkgroupToolsMcpRequest, ctx),
    );
    this.providers.set('cloud_host', (ctx) =>
      loadMcpGroupTools('cloud_host', handleCloudHostToolRequest, ctx),
    );
    this.providers.set('valut', (ctx) =>
      loadMcpGroupTools('valut', handleValutToolsMcpRequest, ctx),
    );
    this.providers.set('custom_tools', async (ctx) => {
      const [tools, entries] = await Promise.all([
        loadMcpGroupTools('custom_tools', handleCustomToolsMcpRequest, ctx),
        customToolService.listForMcp().catch(() => []),
      ]);
      const writeByExposedName = new Map<string, boolean>();
      for (const entry of entries) {
        const exposedName = resolveExposedName(entry);
        const method = entry.http?.method ? String(entry.http.method).toUpperCase() : '';
        const isWrite = entry.type === 'http' && (!method || !READ_ONLY_HTTP_METHODS.has(method));
        writeByExposedName.set(exposedName, isWrite);
      }
      return tools.map((tool) => ({
        ...tool,
        write: writeByExposedName.get(tool.name) ?? true,
      }));
    });
    this.providers.set('bot_memory', async (ctx) => {
      if (ctx.scope !== 'WORKSPACE' || ctx.runtimeMode !== 'HOSTED') return [];
      return BOT_MEMORY_TOOL_DEFINITIONS.map((def) => ({
        name: def.name,
        group: 'bot_memory',
        description: def.description,
        inputSchema: def.inputSchema,
        write: def.write,
        approval: 'never' as const,
        execute: async (args, execCtx) => {
          const resp = await handleBotMemoryToolsMcpRequest(
            { userId: execCtx.initiatorUserId, sessionId: execCtx.sessionId, botId: execCtx.botId },
            { method: 'tools/call', params: { name: def.name, arguments: args } },
          );
          if (resp.error) {
            const err = new Error(resp.error.message) as Error & { code?: string };
            err.code = resp.error.code;
            throw err;
          }
          return extractMcpText(resp.result);
        },
      }));
    });
  }

  async resolveToolsForBot(
    enabledGroups: readonly string[],
    ctx: BotToolExecutionContext,
  ): Promise<BotRegisteredTool[]> {
    const ws = await this.workspaceResolver(ctx.initiatorUserId, ctx.workspaceId);
    const userDoc = await User.findById(ctx.initiatorUserId)
      .select('username displayName name email')
      .lean()
      .catch(() => null) as { displayName?: string; name?: string; username?: string; email?: string } | null;
    const authUser = {
      id: ctx.initiatorUserId,
      tenantId: ws.tenantId,
      name: userDoc?.displayName || userDoc?.name || userDoc?.username || userDoc?.email || '用户',
    };

    const allowed = new Set(enabledGroups);
    if (ctx.scope === 'WORKSPACE' && ctx.runtimeMode === 'HOSTED') {
      allowed.add('bot_memory');
    } else {
      allowed.delete('bot_memory');
    }

    const result: BotRegisteredTool[] = [];
    const seen = new Set<string>();

    await runWithRequestAuth({ user: authUser, workspace: ws }, () =>
      runWithWorkspace(ws, async () => {
        for (const group of allowed) {
          const provider = this.providers.get(group);
          if (!provider) continue;
          try {
            const tools = await provider(ctx);
            for (const tool of tools) {
              if (seen.has(tool.name)) continue;
              seen.add(tool.name);
              result.push(tool);
            }
          } catch (err) {
            log.warn({ err, group, botId: ctx.botId }, 'bot.tool.error');
          }
        }
      }),
    );

    return result;
  }

  toOpenAITools(tools: readonly BotRegisteredTool[]): StreamToolDefinition[] {
    return tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    }));
  }

  async executeTool(
    tools: readonly BotRegisteredTool[],
    toolName: string,
    args: Record<string, unknown>,
    ctx: BotToolExecutionContext,
  ): Promise<BotToolExecutionResult> {
    const startedAt = Date.now();
    const tool = tools.find((item) => item.name === toolName);
    if (!tool) {
      return {
        isError: true,
        code: 'TOOL_NOT_AVAILABLE',
        message: `tool not available: ${toolName}`,
      };
    }

    let ws: WorkspaceContext;
    try {
      ws = await this.workspaceResolver(ctx.initiatorUserId, ctx.workspaceId);
    } catch (err) {
      return {
        isError: true,
        code: 'WORKSPACE_NOT_FOUND',
        message: err instanceof Error ? err.message : 'workspace not found',
      };
    }

    if (ws.readOnly && tool.write) {
      log.info(
        { toolName: tool.name, group: tool.group, code: 'READ_ONLY_WORKSPACE', status: 'denied', durationMs: Date.now() - startedAt },
        'bot.tool.denied_readonly',
      );
      return {
        isError: true,
        code: 'READ_ONLY_WORKSPACE',
        message: 'global workspace is read-only',
      };
    }

    const userDoc = await User.findById(ctx.initiatorUserId)
      .select('username displayName name email')
      .lean()
      .catch(() => null) as { displayName?: string; name?: string; username?: string; email?: string } | null;
    const authUser = {
      id: ctx.initiatorUserId,
      tenantId: ws.tenantId,
      name: userDoc?.displayName || userDoc?.name || userDoc?.username || userDoc?.email || '用户',
    };

    try {
      const output = await runWithRequestAuth({ user: authUser, workspace: ws }, () =>
        runWithWorkspace(ws, () => tool.execute(args, ctx)),
      );
      log.info(
        { toolName: tool.name, group: tool.group, status: 'ok', durationMs: Date.now() - startedAt },
        'bot.tool.call',
      );
      return { isError: false, output };
    } catch (err) {
      const errCode =
        err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : undefined;
      const errMsg = err instanceof Error ? err.message : 'tool execution failed';
      if (errMsg === 'global workspace is read-only') {
        log.info(
          { toolName: tool.name, group: tool.group, code: 'READ_ONLY_WORKSPACE', status: 'denied', durationMs: Date.now() - startedAt },
          'bot.tool.denied_readonly',
        );
        return { isError: true, code: 'READ_ONLY_WORKSPACE', message: 'global workspace is read-only' };
      }
      log.error(
        { err, toolName: tool.name, group: tool.group, code: errCode ?? 'INTERNAL_ERROR', status: 'error', durationMs: Date.now() - startedAt },
        'bot.tool.error',
      );
      return {
        isError: true,
        code: errCode ?? 'INTERNAL_ERROR',
        message: errMsg,
      };
    }
  }
}

export const botToolRegistry = new BotToolRegistry();
