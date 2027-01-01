import { GraphQLError, type GraphQLResolveInfo } from 'graphql';
import { workflowTemplateService } from '../../services/workflow/template.js';
import { configuredWorkflowService } from '../../services/workflow/configured.js';
import { normalizeWorkflowIsolationPreference } from '../../models/configured-workflow.js';
import { repoTemplateService } from '../../services/workflow/repo-templates.js';
import { workflowInstanceService } from '../../services/workflow/instance.js';
import { workflowFromIssueService } from '../../services/workflow/workflow-from-issue.js';
import {
  isGitHubTrackerError,
  toGitHubTrackerGraphQLError,
} from '../../services/github-tracker-errors.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { listWorkflowInstancePage } from '../../services/workflow/instance-page.js';
import { buildWorkflowInstanceListProjection } from '../workflow-instance-projection.js';
import { continueWorkflowInstance } from '../../services/workflow/continuation.js';
import { normalizeNodeSessionBehavior } from '../../services/workflow/node-config.js';
import { decodeBlackboardKey } from '../../services/workflow/blackboard.js';
import { resolveInstanceUnavailableReason } from '../../services/workflow/unavailable.js';
import { resourceScopeService } from '../../services/resource-scope/service.js';
import { logger as rootLogger } from '../../observability/logger.js';
import type { AuthContext } from './auth.js';
import { pickWorkingDirectoryId } from '../../services/working-directory-compat.js';
import {
  resolveOptionalWorkingDirectoryId,
  resolveRequiredWorkingDirectoryId,
  WorkingDirectoryAliasError,
} from '../../services/working-directory-alias.js';

const pageLog = rootLogger.child({ component: 'workflow-instance-list' });

type Doc = Record<string, unknown>;

function toId(value: unknown): string | null {
  return value ? (value as { toString(): string }).toString() : null;
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  const date = new Date(value as string);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function mapTemplateNode(node: Doc) {
  return {
    nodeKey: node.nodeKey,
    type: node.type,
    name: node.name,
    description: node.description ?? null,
    stage: node.stage,
    prompts: node.prompts ?? null,
    artifactTitles: node.artifactTitles ?? null,
    dependsOn: node.dependsOn ?? [],
    requiresWorktree: node.requiresWorktree ?? false,
    linkUpstreamPullRequest: node.linkUpstreamPullRequest ?? false,
    // 会话行为：存量节点字段缺失时按默认值归一；HUMAN/FLAG 恒 null
    ...normalizeNodeSessionBehavior(node),
    sortOrder: node.sortOrder ?? null,
  };
}

export function mapTemplate(doc: Doc) {
  return {
    id: toId(doc._id),
    name: doc.name,
    description: doc.description ?? null,
    version: doc.version ?? 1,
    nodes: ((doc.nodes as Doc[]) ?? []).map(mapTemplateNode),
    isBuiltin: doc.isBuiltin ?? false,
    createdBy: doc.createdBy ?? 'HUMAN',
    resourceWorkspaceId: toId(doc.resourceWorkspaceId),
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

export function mapConfigured(doc: Doc) {
  return {
    id: toId(doc._id),
    name: doc.name,
    controllerId: toId(doc.controllerId),
    // 读侧归一：存量缺失/null 视为默认 SUB_WORKER_PREFERRED（非空契约字段）
    preferredIsolationMode: normalizeWorkflowIsolationPreference(doc.preferredIsolationMode),
    sourceTemplateId: toId(doc.sourceTemplateId),
    sourceTemplateVersion: doc.sourceTemplateVersion ?? null,
    // 来源字段归一：存量行无字段视为 PLATFORM
    sourceKind: doc.sourceKind ?? 'PLATFORM',
    sourceRepoPath: doc.sourceRepoPath ?? null,
    sourceWorkingDirectoryId: toId(doc.sourceWorkingDirectoryId ?? doc.sourceWorkspaceId),
    sourceWorkspaceId: toId(doc.sourceWorkingDirectoryId ?? doc.sourceWorkspaceId),
    nodes: ((doc.nodes as Doc[]) ?? []).map((node) => ({
      ...mapTemplateNode(node),
      // 归一化：空对象物化为 null（HUMAN/FLAG 节点无 agentConfig）
      agentConfig:
        node.agentConfig && (node.agentConfig as Doc).acpServerType
          ? {
              acpServerType: (node.agentConfig as Doc).acpServerType,
              modeId: (node.agentConfig as Doc).modeId ?? null,
              modelId: (node.agentConfig as Doc).modelId ?? null,
              initNewWorktree: (node.agentConfig as Doc).initNewWorktree ?? false,
            }
          : null,
    })),
    createdBy: doc.createdBy ?? 'HUMAN',
    resourceWorkspaceId: toId(doc.resourceWorkspaceId),
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

export interface QueueNodeContext {
  instanceId: string;
  queueControllerId: string | null;
  queueSeq: number | null;
  queueClaimedAt: Date | string | null;
  concurrencySlotHeld: boolean;
  queueQueuedAt: Date | string | null;
}

function buildQueueContext(doc: Doc): QueueNodeContext {
  const queueSeq =
    typeof doc.queueSeq === 'number' && Number.isFinite(doc.queueSeq) ? doc.queueSeq : null;
  return {
    instanceId: toId(doc._id) ?? toId(doc.id) ?? '',
    queueControllerId: toId(doc.queueControllerId),
    queueSeq,
    queueClaimedAt: (doc.queueClaimedAt as Date | string | null | undefined) ?? null,
    concurrencySlotHeld: doc.concurrencySlotHeld === true,
    queueQueuedAt: (doc.queueQueuedAt as Date | string | null | undefined) ?? null,
  };
}

function mapInstanceNode(node: Doc, queueContext?: QueueNodeContext) {
  const rejectInfo = node.rejectInfo as Doc | null | undefined;
  const failInfo = node.failInfo as Doc | null | undefined;
  const agentConfig = node.agentConfig as Doc | null | undefined;
  return {
    id: node.nodeId,
    nodeKey: node.nodeKey,
    type: node.type,
    name: node.name,
    description: node.description ?? null,
    status: node.status,
    stage: node.stage,
    sessionId: toId(node.sessionId),
    prompts: node.prompts ?? null,
    artifactTitles: node.artifactTitles ?? null,
    agentConfig:
      agentConfig && (agentConfig as Doc).acpServerType
        ? {
            acpServerType: (agentConfig as Doc).acpServerType,
            modeId: (agentConfig as Doc).modeId ?? null,
            modelId: (agentConfig as Doc).modelId ?? null,
            initNewWorktree: (agentConfig as Doc).initNewWorktree ?? false,
          }
        : null,
    requiresWorktree: node.requiresWorktree ?? null,
    dependsOn: node.dependsOn ?? null,
    linkUpstreamPullRequest: node.linkUpstreamPullRequest ?? false,
    // 会话行为：实例快照缺失时按默认值归一；HUMAN/FLAG 恒 null
    ...normalizeNodeSessionBehavior(node),
    sortOrder: node.sortOrder ?? null,
    // 预填仅在 HUMAN 且待处理态返回非空字符串；其余/旧数据/终态统一 null
    prefilledInput:
      node.type === 'HUMAN' &&
      typeof node.status === 'string' &&
      ['READY', 'RUNNING', 'REWORK'].includes(node.status) &&
      typeof node.prefilledInput === 'string' &&
      node.prefilledInput.length > 0
        ? node.prefilledInput
        : null,
    createdAt: toIso(node.createdAt),
    startedAt: toIso(node.startedAt),
    reworkedAt: toIso(node.reworkedAt),
    reworkCount: node.reworkCount ?? 0,
    retryCount: node.retryCount ?? 0,
    nextRetryAt: toIso(node.nextRetryAt),
    // 归一化：缺 reason 的空对象视为 null
    rejectInfo: rejectInfo?.reason
      ? { reason: rejectInfo.reason, fromNodeId: rejectInfo.fromNodeId ?? null, at: toIso(rejectInfo.at) }
      : null,
    failInfo: failInfo?.reason
      ? { reason: failInfo.reason, source: failInfo.source, at: toIso(failInfo.at) }
      : null,
    queuedAt: toIso(node.queuedAt),
    ...(queueContext ? { __queueContext: queueContext } : {}),
  };
}

function mapBlackboardEntries(map: unknown, updatedAtMap: unknown, stableFallbackIso: string | null = null) {
  const entries = map instanceof Map ? map : new Map(Object.entries((map as Record<string, string>) ?? {}));
  // Map 字段在 Mongoose 文档态为 Map，在 `.lean()` 查询主路径为普通对象；两种形态归一后语义一致
  const updatedAt =
    updatedAtMap instanceof Map
      ? updatedAtMap
      : new Map<string, unknown>(Object.entries((updatedAtMap as Record<string, unknown>) ?? {}));
  return [...entries.entries()].map(([storedKey, value]) => ({
    // 存储层 key 已对 `.` / `$` 做安全编码，对外还原为可读逻辑 key
    key: decodeBlackboardKey(storedKey),
    value,
    // BlackboardEntry.updatedAt 非空：唯一事实来源为 blackboardUpdatedAt[key]；缺失时回退稳定实例时间，
    // 避免 5s 轮询下每次查询取当前时间导致展示抖动（兜底不回写数据库）
    updatedAt: toIso(updatedAt.get(storedKey)) ?? stableFallbackIso ?? new Date().toISOString(),
  }));
}

function mapAdditionalPrompts(raw: unknown) {
  const entries =
    raw instanceof Map
      ? [...raw.entries()]
      : Object.entries((raw as Record<string, string>) ?? {});
  return entries
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([key, value]) => ({ key, value }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

export function mapInstance(doc: Doc) {
  // 缺失 blackboardUpdatedAt 记录时的稳定兜底：实例 updatedAt → createdAt（不回写数据库）
  const stableFallbackIso = toIso(doc.updatedAt) ?? toIso(doc.createdAt);
  const queueContext = buildQueueContext(doc);
  return {
    id: toId(doc._id),
    configuredWorkflowId: toId(doc.configuredWorkflowId),
    controllerId: toId(doc.controllerId),
    workingDirectoryId: toId(pickWorkingDirectoryId(doc, 'workspaceId')),
    workspaceId: toId(pickWorkingDirectoryId(doc, 'workspaceId')),
    resourceWorkspaceId: toId(doc.resourceWorkspaceId),
    resourceScopeId: toId(doc.resourceScopeId),
    resourceScopeRelation: doc.resourceScopeRelation ?? null,
    isolationMode: doc.isolationMode ?? null,
    name: doc.name,
    currentNodeNames: doc.currentNodeNames ?? [],
    lastNodeName: doc.lastNodeName ?? null,
    lastNodeStatus: doc.lastNodeStatus ?? null,
    archived: Boolean(doc.archivedAt),
    workflowWorktreePath: doc.workflowWorktreePath ?? null,
    workflowWorktreeBranch: doc.workflowWorktreeBranch ?? null,
    nodes: ((doc.nodes as Doc[]) ?? []).map((node) => mapInstanceNode(node, queueContext)),
    blackboard: mapBlackboardEntries(doc.blackboard, doc.blackboardUpdatedAt, stableFallbackIso),
    blackboardTrash: mapBlackboardEntries(doc.blackboardTrash, doc.blackboardUpdatedAt, stableFallbackIso),
    additionalPrompts: mapAdditionalPrompts(doc.additionalPrompts),
    // 接续历史（时间升序；存量行缺字段归一为空数组）
    continuationHistory: ((doc.continuationHistory as Doc[]) ?? []).map((entry) => ({
      fromControllerId: toId(entry.fromControllerId),
      fromWorkingDirectoryId: toId(entry.fromWorkingDirectoryId ?? entry.fromWorkspaceId),
      fromWorkspaceId: toId(entry.fromWorkingDirectoryId ?? entry.fromWorkspaceId),
      toControllerId: toId(entry.toControllerId),
      toWorkingDirectoryId: toId(entry.toWorkingDirectoryId ?? entry.toWorkspaceId),
      toWorkspaceId: toId(entry.toWorkingDirectoryId ?? entry.toWorkspaceId),
      at: toIso(entry.at),
    })),
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

function requireUser(context: AuthContext): string {
  if (!context.currentUser) {
    throw new GraphQLError('Not authenticated');
  }
  return context.currentUser.id;
}

/** 业务错误包装为 GraphQLError（message 为服务层的中文可读信息） */
async function wrap<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isGitHubTrackerError(err)) throw toGitHubTrackerGraphQLError(err);
    if (err instanceof GraphQLError) throw err;
    throw new GraphQLError((err as Error).message);
  }
}

async function withQueuedNodeContext(
  instanceId: string,
  node: Doc,
  fallbackInstance?: Doc,
): Promise<Doc> {
  const mapped = mapInstanceNode(node);
  if (node.status !== 'QUEUED') return mapped;
  let context: QueueNodeContext | undefined;
  if (fallbackInstance) {
    context = buildQueueContext(fallbackInstance);
  } else {
    try {
      const doc = (await (WorkflowInstance as any)
        .findById(instanceId)
        .select('queueControllerId queueSeq queueQueuedAt queueClaimedAt concurrencySlotHeld')
        .lean()) as Doc | null;
      if (doc) context = buildQueueContext({ ...doc, _id: instanceId });
    } catch {
      context = undefined;
    }
  }
  return context ? { ...mapped, __queueContext: context } : mapped;
}

export const workflowResolvers = {
  Query: {
    workflowTemplates: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      const userId = requireUser(context);
      const docs = await workflowTemplateService.listForUser(userId);
      return docs.map((doc) => mapTemplate(doc as unknown as Doc));
    },
    workflowTemplate: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      const doc = await workflowTemplateService.findById(args.id, userId);
      return doc ? mapTemplate(doc as unknown as Doc) : null;
    },
    configuredWorkflows: async (
      _parent: unknown,
      args: { controllerId?: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      const docs = await configuredWorkflowService.listForUser(userId, args.controllerId);
      return docs.map((doc) => mapConfigured(doc as unknown as Doc));
    },
    configuredWorkflow: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      const doc = await configuredWorkflowService.findById(args.id, userId);
      return doc ? mapConfigured(doc as unknown as Doc) : null;
    },
    repoWorkflowTemplates: async (
      _parent: unknown,
      args: { workingDirectoryId?: string | null; workspaceId?: string | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      let workingDirectoryId: string;
      try {
        workingDirectoryId = resolveRequiredWorkingDirectoryId(
          { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
          'workspaceId',
        );
      } catch (err) {
        if (err instanceof WorkingDirectoryAliasError) {
          throw new GraphQLError(err.message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw err;
      }
      return wrap(() => repoTemplateService.scan(userId, workingDirectoryId));
    },
    workflowInstances: async (
      _parent: unknown,
      args: {
        workingDirectoryId?: string | null;
        workspaceId?: string | null;
        controllerId?: string;
        archived?: boolean;
        first?: number;
        after?: string;
      },
      context: AuthContext,
      info: GraphQLResolveInfo,
    ) => {
      const userId = requireUser(context);
      const first = args.first ?? 20;
      const projection = buildWorkflowInstanceListProjection(info);
      let workingDirectoryId: string | null;
      try {
        workingDirectoryId = resolveOptionalWorkingDirectoryId(
          { workingDirectoryId: args.workingDirectoryId, legacyId: args.workspaceId },
          'workspaceId',
        );
      } catch (err) {
        if (err instanceof WorkingDirectoryAliasError) {
          throw new GraphQLError(err.message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw err;
      }
      const page = await listWorkflowInstancePage(
        userId,
        {
          workingDirectoryId: workingDirectoryId ?? undefined,
          workspaceId: workingDirectoryId ?? undefined,
          controllerId: args.controllerId,
          archived: args.archived ?? false,
          first,
          after: args.after,
        },
        projection,
      );
      pageLog.debug(
        {
          first,
          hasNextPage: page.hasNextPage,
          projectionKeyCount: Object.keys(projection).length,
        },
        'workflow instance page resolved',
      );
      return {
        items: page.docs.map((doc) => mapInstance(doc)),
        nextCursor: page.nextCursor,
        hasNextPage: page.hasNextPage,
      };
    },
    workflowInstance: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      const doc = await workflowInstanceService.findById(args.id, userId);
      return doc ? mapInstance(doc as unknown as Doc) : null;
    },
  },
  Mutation: {
    createWorkflowTemplate: async (
      _parent: unknown,
      args: { input: never },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () => mapTemplate((await workflowTemplateService.create(userId, args.input)) as unknown as Doc));
    },
    updateWorkflowTemplate: async (
      _parent: unknown,
      args: { id: string; input: never },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () =>
        mapTemplate((await workflowTemplateService.update(args.id, userId, args.input)) as unknown as Doc),
      );
    },
    deleteWorkflowTemplate: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      return wrap(() => workflowTemplateService.delete(args.id, userId));
    },
    configureWorkflow: async (
      _parent: unknown,
      args: { templateId: string; input: never },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () =>
        mapConfigured((await configuredWorkflowService.configure(userId, args.templateId, args.input)) as unknown as Doc),
      );
    },
    updateConfiguredWorkflow: async (
      _parent: unknown,
      args: { id: string; input: never },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () =>
        mapConfigured((await configuredWorkflowService.update(userId, args.id, args.input)) as unknown as Doc),
      );
    },
    deleteConfiguredWorkflow: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      return wrap(() => configuredWorkflowService.delete(userId, args.id));
    },
    configureRepoWorkflow: async (
      _parent: unknown,
      args: { input: Record<string, unknown> },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      let workingDirectoryId: string;
      try {
        workingDirectoryId = resolveRequiredWorkingDirectoryId(
          {
            workingDirectoryId: args.input.workingDirectoryId as string | null | undefined,
            legacyId: args.input.workspaceId as string | null | undefined,
          },
          'workspaceId',
        );
      } catch (err) {
        if (err instanceof WorkingDirectoryAliasError) {
          throw new GraphQLError(err.message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw err;
      }
      return wrap(async () =>
        mapConfigured(
          (await configuredWorkflowService.configureFromRepo(userId, {
            ...args.input,
            workingDirectoryId,
            workspaceId: workingDirectoryId,
          } as never)) as unknown as Doc,
        ),
      );
    },
    instantiateWorkflow: async (
      _parent: unknown,
      args: { input: { isolationMode?: 'SUB_WORKER' | 'SHARED' | null } & Record<string, unknown> },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      let workingDirectoryId: string;
      try {
        workingDirectoryId = resolveRequiredWorkingDirectoryId(
          {
            workingDirectoryId: args.input.workingDirectoryId as string | null | undefined,
            legacyId: args.input.workspaceId as string | null | undefined,
          },
          'workspaceId',
        );
      } catch (err) {
        if (err instanceof WorkingDirectoryAliasError) {
          throw new GraphQLError(err.message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw err;
      }
      return wrap(async () =>
        mapInstance(
          (await workflowInstanceService.instantiate(userId, {
            ...(args.input as never as Record<string, unknown>),
            workingDirectoryId,
            workspaceId: workingDirectoryId,
            creationOrigin: 'USER',
            callerSessionId: null,
            isolationMode: args.input?.isolationMode ?? null,
          } as never)) as unknown as Doc,
        ),
      );
    },
    createWorkflowFromIssue: async (
      _parent: unknown,
      args: { input: never },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () =>
        mapInstance(
          (await workflowFromIssueService.createWorkflowFromIssue(
            userId,
            args.input,
          )) as unknown as Doc,
        ),
      );
    },
    updateWorkflowNode: async (
      _parent: unknown,
      args: { instanceId: string; nodeId: string; input: never },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () => {
        const { instance, node } = await workflowInstanceService.updateNode(
          userId,
          args.instanceId,
          args.nodeId,
          args.input as never,
        );
        return mapInstanceNode(node as unknown as Doc, buildQueueContext(instance as unknown as Doc));
      });
    },
    completeHumanNode: async (
      _parent: unknown,
      args: { instanceId: string; nodeId: string; input?: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () => {
        const node = (await workflowInstanceService.completeHumanNode(
          userId,
          args.instanceId,
          args.nodeId,
          args.input,
        )) as unknown as Doc;
        return withQueuedNodeContext(args.instanceId, node);
      });
    },
    rejectNode: async (
      _parent: unknown,
      args: { instanceId: string; nodeId: string; reason: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () => {
        const node = (await workflowInstanceService.rejectNode(
          userId,
          args.instanceId,
          args.nodeId,
          args.reason,
        )) as unknown as Doc;
        return withQueuedNodeContext(args.instanceId, node);
      });
    },
    restartNode: async (
      _parent: unknown,
      args: { instanceId: string; nodeId: string; agentConfig?: { acpServerType: string; modeId?: string | null; modelId?: string | null; initNewWorktree: boolean } | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () => {
        const node = (await workflowInstanceService.restartNode(
          userId,
          args.instanceId,
          args.nodeId,
          args.agentConfig,
        )) as unknown as Doc;
        return withQueuedNodeContext(args.instanceId, node);
      });
    },
    failNode: async (
      _parent: unknown,
      args: { instanceId: string; nodeId: string; reason?: string | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () => {
        const node = (await workflowInstanceService.failNode(
          userId,
          args.instanceId,
          args.nodeId,
          args.reason,
        )) as unknown as Doc;
        return withQueuedNodeContext(args.instanceId, node);
      });
    },
    deleteWorkflowInstance: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      return wrap(() => workflowInstanceService.deleteInstance(userId, args.id));
    },
    archiveWorkflowInstance: async (_parent: unknown, args: { id: string; archived: boolean }, context: AuthContext) => {
      const userId = requireUser(context);
      return wrap(() => workflowInstanceService.setArchived(userId, args.id, args.archived));
    },
    renameWorkflowInstance: async (
      _parent: unknown,
      args: { id: string; name: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () =>
        mapInstance((await workflowInstanceService.rename(userId, args.id, args.name)) as unknown as Doc),
      );
    },
    setWorkflowAdditionalPrompt: async (
      _parent: unknown,
      args: { instanceId: string; key: string; value: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () =>
        mapInstance(
          (await workflowInstanceService.setAdditionalPrompt(
            userId,
            args.instanceId,
            args.key,
            args.value,
          )) as unknown as Doc,
        ),
      );
    },
    removeWorkflowAdditionalPrompt: async (
      _parent: unknown,
      args: { instanceId: string; key: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(async () =>
        mapInstance(
          (await workflowInstanceService.removeAdditionalPrompt(
            userId,
            args.instanceId,
            args.key,
          )) as unknown as Doc,
        ),
      );
    },
    continueWorkflowInstance: async (
      _parent: unknown,
      args: { id: string; input: Record<string, unknown> },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      let workingDirectoryId: string;
      try {
        workingDirectoryId = resolveRequiredWorkingDirectoryId(
          {
            workingDirectoryId: args.input.workingDirectoryId as string | null | undefined,
            legacyId: args.input.workspaceId as string | null | undefined,
          },
          'workspaceId',
        );
      } catch (err) {
        if (err instanceof WorkingDirectoryAliasError) {
          throw new GraphQLError(err.message, { extensions: { code: 'BAD_USER_INPUT' } });
        }
        throw err;
      }
      return wrap(async () =>
        mapInstance(
          (await continueWorkflowInstance(userId, args.id, {
            ...args.input,
            workingDirectoryId,
            workspaceId: workingDirectoryId,
          } as never)) as unknown as Doc,
        ),
      );
    },
  },
  WorkflowInstance: {
    resourceScope: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const scopeId = parent.resourceScopeId ? String(parent.resourceScopeId) : '';
      if (!scopeId) return null;
      if (context.loaders?.resourceScopeById) {
        return context.loaders.resourceScopeById.load(scopeId);
      }
      return resourceScopeService.getReadModel(scopeId);
    },
    resourceUnreleased: async (parent: Doc, _args: unknown, context: AuthContext) => {
      if (parent.resourceScopeRelation !== 'OWNED' || !parent.resourceScopeId) return false;
      const rootId = parent.id ? String(parent.id) : '';
      if (!rootId) return false;
      if (context.loaders?.resourceUnreleasedByOwnedRoot) {
        return context.loaders.resourceUnreleasedByOwnedRoot.load(rootId);
      }
      const map = await resourceScopeService.loadResourceUnreleasedForOwned('WORKFLOW', [
        {
          id: rootId,
          resourceScopeId: parent.resourceScopeId,
          resourceScopeRelation: String(parent.resourceScopeRelation),
        },
      ]);
      return map.get(rootId) ?? false;
    },
    // 关联 Pull Request：节点名从父对象节点快照映射；批量读取走请求级 Loader（不逐实例查库）
    pullRequestLinks: async (parent: Doc, _args: unknown, context: AuthContext) => {
      if (!parent.id) return [];
      const nodeNames = new Map(
        ((parent.nodes as Doc[]) ?? []).map((node) => [String(node.id), String(node.name)]),
      );
      const rows = context.loaders
        ? await context.loaders.pullRequestLinks.load(String(parent.id))
        : [];
      return rows.map((row) => ({
        pullRequestId: row.pullRequestId,
        prUrl: row.prUrl ?? null,
        nodeId: row.nodeId,
        nodeName: nodeNames.get(String(row.nodeId)) ?? null,
        registeredAt: toIso(row.createdAt) ?? new Date().toISOString(),
        // ---- check-run 同步状态（只读投影，未同步时为 null） ----
        checkRunUrl: row.lastCheckRunUrl ?? null,
        lastSyncedCommitSha: row.lastWrittenCommitSha ?? null,
        lastSyncAt: toIso(row.lastSyncAt),
        lastSyncError: row.lastSyncError ?? null,
      }));
    },
    // 归属字段（惰性解析）：仅查询语句选择时执行；工作目录/控制器可能已被删除，返回 null
    workingDirectory: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const userId = context.currentUser?.id;
      const id = parent.workingDirectoryId ?? parent.workspaceId;
      if (!userId || !id || !context.loaders) return null;
      return context.loaders.workspace.load(String(id));
    },
    workspace: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const userId = context.currentUser?.id;
      const id = parent.workingDirectoryId ?? parent.workspaceId;
      if (!userId || !id || !context.loaders) return null;
      return context.loaders.workspace.load(String(id));
    },
    controller: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const userId = context.currentUser?.id;
      if (!userId || !parent.controllerId || !context.loaders) return null;
      return context.loaders.controller.load(String(parent.controllerId));
    },
    // 实例不可用原因：字段级实时判定（控制器状态不落库）；复用 controller Loader 的请求级批处理
    unavailableReason: async (parent: Doc, _args: unknown, context: AuthContext) => {
      if (!parent.controllerId) return 'CONTROLLER_DELETED';
      const loaders = context.loaders;
      if (!loaders) return 'CONTROLLER_DELETED';
      return resolveInstanceUnavailableReason(parent, (controllerId) =>
        loaders.controller.load(controllerId),
      );
    },
    // 待处理交互的节点会话集合：经请求级 Loader 批量去重（空集合短路，避免 N+1）
    pendingInteractionSessionIds: async (parent: Doc, _args: unknown, context: AuthContext) => {
      const sessionIds = ((parent.nodes as Doc[]) ?? [])
        .map((node) => node.sessionId)
        .filter((id): id is NonNullable<typeof id> => Boolean(id))
        .map((id) => String(id));
      const loaders = context.loaders;
      if (!loaders || sessionIds.length === 0) return [];
      const flags = await Promise.all(
        sessionIds.map((sessionId) => loaders.pendingInteractionSessions.load(sessionId)),
      );
      return sessionIds.filter((_sessionId, index) => flags[index]);
    },
  },
  WorkflowNode: {
    // 节点主会话最新 Token 用量：仅 AI + DONE + sessionId 入批；其余直接 null（不触发聚合）
    tokenUsage: async (parent: Doc, _args: unknown, context: AuthContext) => {
      if (parent.type !== 'AI' || parent.status !== 'DONE' || !parent.sessionId) return null;
      const loaders = context.loaders;
      if (!loaders) return null;
      return loaders.tokenUsage.load(String(parent.sessionId));
    },
    queuePosition: async (parent: Doc, _args: unknown, context: AuthContext) => {
      if (parent.status !== 'QUEUED') return null;
      const ctx = parent.__queueContext as QueueNodeContext | undefined;
      if (!ctx) return null;
      if (!ctx.queueControllerId || ctx.queueSeq === null) return null;
      if (ctx.queueClaimedAt != null || ctx.concurrencySlotHeld === true) return null;
      const loaders = context.loaders;
      if (!loaders?.queuePositionByInstance) return null;
      const key = `${ctx.queueControllerId}:${ctx.instanceId}`;
      return loaders.queuePositionByInstance.load(key);
    },
  },
};
