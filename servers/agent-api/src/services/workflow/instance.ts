import mongoose from 'mongoose';
import { GraphQLError } from 'graphql';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { Controller } from '../../models/controller.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { legacyFindOneWorkingDirectory, workingDirectoryFieldFilter } from '../working-directory-compat.js';
import { Session } from '../../models/session.js';
import { sessionService } from '../session.js';
import { workflowEngine } from './engine.js';
import { compactCoordinator } from './compact.js';
import { workflowConcurrencyScheduler } from './workflow-concurrency-scheduler.js';
import { validateTemplateGraph } from './template.js';
import { validateAgentConfigs } from './configured.js';
import { resolveWorkflowIsolationMode } from './isolation.js';
import { normalizeNodeSessionBehavior } from './node-config.js';
import type { WorkflowNodeSessionBehavior } from '../../models/workflow-template.js';
import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { getAvailableServerTypes } from './capability.js';
import {
  createWorkflowWorktree as createWorkflowWorktreeHelper,
  removeWorkflowWorktree as removeWorkflowWorktreeHelper,
} from './workflow-worktree.js';
import { resolveInstanceUnavailableReason, loadControllerStatus } from './unavailable.js';
import { prHandlerRegistry } from './pr-handler-registry.js';
import { GITHUB_PR_PROMPT, GITHUB_PR_PROMPT_KEY, SYSTEM_PROMPT_KEYS } from './pr-prompts.js';
import { actorFilter, assertWorkspaceWritable, getWorkspaceContext as getWorkspaceContextForWrite } from '../workspace-context.js';
import { resolveWorkingDirectoryDefaultBranch } from '../working-directory-default-branch.js';
import { getWorkspaceContext } from '../workspace-context.js';
import {
  commitSettingsService,
  type ResolvedWorktreeCommitter,
} from '../commit-settings-service.js';

const logger = rootLogger.child({ component: 'workflow-instance' });

/** 人工「立即失败」默认原因（未传或空白时） */
export const WORKFLOW_NODE_MANUAL_FAIL_DEFAULT_REASON = '人工标记失败';
/** 人工「立即失败」原因长度上限（契约注明；trim 后超长截断） */
export const WORKFLOW_NODE_MANUAL_FAIL_REASON_MAX_LENGTH = 500;
/**
 * 人工「立即失败」关闭节点会话的 reason（会话 close reason 语义族：
 * `workflow_node_restart` / `workflow_node_rework` / `workflow_node_resume` /
 * `workflow_node_manual_fail` / `workflow_interruption_retry` / `workflow_node_done` / `workspace_deleted`）。
 */
export const WORKFLOW_NODE_MANUAL_FAIL_CLOSE_REASON = 'workflow_node_manual_fail';

/** 失效工作流实例 Redis 缓存（供接续服务等复用；失败不阻断主流程） */
export async function invalidateWorkflowInstanceCache(instanceId: string): Promise<void> {
  try {
    const redis = getRedisClient();
    await redis.del(`workflow:instance:${instanceId}`);
  } catch {
    // 缓存失效失败不阻断主流程
  }
}

export type InstantiateSource = 'CONFIGURED' | 'TEMPLATE' | 'BLANK';

/** 实例改名长度上限（与云容器/工作区命名口径一致） */
export const WORKFLOW_NAME_MAX_LENGTH = 64;
/** 实例改名非法名称统一文案（GraphQL/MCP 两个入口共用） */
export const WORKFLOW_NAME_INVALID = 'invalid workflow name';

/** 人工追加提示词 key 长度上限与条数上限（防超长/无限膨胀） */
export const USER_PROMPT_KEY_MAX_LENGTH = 64;
export const USER_PROMPT_MAX_COUNT = 50;

/**
 * 归一工作流实例名称：trim 后必须 1~64 字符，否则抛 `invalid workflow name`。
 * 仅作用于改名入口，不改变实例化历史行为（见实现计划 D2）。
 */
export function normalizeWorkflowName(raw: string): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > WORKFLOW_NAME_MAX_LENGTH) {
    throw new Error(WORKFLOW_NAME_INVALID);
  }
  return name;
}

/**
 * 归一人工「立即失败」原因：trim → 空白取缺省「人工标记失败」→ 超过 500 字符截断。
 * 仅约束本次新增的 GraphQL `failNode` 入口（MCP `failCurrentNode` 口径不变，见实现计划 D4）。
 */
export function normalizeManualFailReason(raw?: string | null): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return WORKFLOW_NODE_MANUAL_FAIL_DEFAULT_REASON;
  return trimmed.slice(0, WORKFLOW_NODE_MANUAL_FAIL_REASON_MAX_LENGTH);
}

export interface InstantiateNodeInput {
  nodeKey: string;
  type?: 'HUMAN' | 'AI' | 'FLAG';
  name?: string;
  description?: string | null;
  stage?: string;
  prompts?: string[] | null;
  artifactTitles?: string[] | null;
  dependsOn?: string[];
  requiresWorktree?: boolean;
  /** 人类节点：是否联动上游 Pull Request */
  linkUpstreamPullRequest?: boolean;
  /** 返工时会话行为（仅 AI 节点；缺省 ORIGINAL_SESSION） */
  reworkSessionBehavior?: WorkflowNodeSessionBehavior | null;
  /** 返工时=原始会话时是否先压缩上下文 */
  reworkCompactOriginalContext?: boolean | null;
  /** 打回后会话行为（仅 AI 节点；缺省 NEW_SESSION） */
  resumeSessionBehavior?: WorkflowNodeSessionBehavior | null;
  /** 打回后=原始会话时是否先压缩上下文 */
  resumeCompactOriginalContext?: boolean | null;
  agentConfig?: {
    acpServerType: string;
    modeId?: string | null;
    modelId?: string | null;
    initNewWorktree: boolean;
  } | null;
  sortOrder?: number | null;
}

export interface InstantiateWorkflowInput {
  source: InstantiateSource;
  configuredWorkflowId?: string | null;
  templateId?: string | null;
  controllerId: string;
  workingDirectoryId?: string;
  /** @deprecated 兼容别名：请使用 workingDirectoryId */
  workspaceId?: string;
  name: string;
  nodes: InstantiateNodeInput[];
  createWorkflowWorktree?: boolean | null;
  /**
   * Worktree 提交人（覆盖创建者解析）：`undefined` = 按创建者实时解析；
   * 显式 `null` = 不下发（沿用容器级 bot，Issue 触发人无法识别时使用）。
   */
  worktreeCommitter?: ResolvedWorktreeCommitter | null;
  /** 创建来源（内部参数，不暴露 GraphQL 入参）：USER / ISSUE_TRIGGER 可建根进程域；默认 AUTOMATION 安全缺省 */
  creationOrigin?: 'USER' | 'SESSION' | 'AUTOMATION' | 'ISSUE_TRIGGER';
  /** SESSION 派生调用会话 id（用于继承所属进程域） */
  callerSessionId?: string | null;
  /** 执行模式（USER / ISSUE_TRIGGER 生效；缺省由服务端按已配置偏好或控制器环境解析） */
  isolationMode?: 'SUB_WORKER' | 'SHARED' | null;
  /** 内部参数（不暴露 GraphQL 入参）：首个人类节点 Issue 上下文预填文本，随同一次 create 原子落库 */
  firstHumanPrefilledInput?: string | null;
}

/** 工作流实例服务：统一实例化入口 + 实例节点编辑 + 人类节点操作。 */
class WorkflowInstanceService {
  /**
   * 实例列表：workspaceId / controllerId 均可选，二者同传取交集，都不传 = 当前用户全部实例；
   * 默认仅活跃（未归档）；archived=true 仅已归档。
   */
  async list(
    userId: string,
    options: {
      workingDirectoryId?: string | null;
      /** @deprecated 兼容别名 */
      workspaceId?: string | null;
      controllerId?: string | null;
      archived?: boolean;
    } = {},
  ) {
    const filter: Record<string, unknown> = {
      ...actorFilter(userId),
      deletedAt: null,
      archivedAt: options.archived ? { $ne: null } : null,
    };
    const directoryId = options.workingDirectoryId ?? options.workspaceId;
    if (directoryId) {
      Object.assign(filter, workingDirectoryFieldFilter(directoryId, 'workspaceId'));
    }
    if (options.controllerId) filter.controllerId = options.controllerId;
    return WorkflowInstance.find(filter)
      .select({ 'nodes.prefilledInput': 0 })
      .sort({ createdAt: -1 })
      .lean();
  }

  /**
   * 轻量列表投影（QuickJump / Needs You）：同源可见性过滤，仅 select 节点展示/状态字段，
   * 不加载 blackboard / blackboardTrash / additionalPrompts / nodes[].prompts / agentConfig。
   */
  async listLight(
    userId: string,
    options: {
      workingDirectoryId?: string | null;
      /** @deprecated 兼容别名 */
      workspaceId?: string | null;
      controllerId?: string | null;
      archived?: boolean;
    } = {},
  ) {
    const filter: Record<string, unknown> = {
      ...actorFilter(userId),
      deletedAt: null,
      archivedAt: options.archived ? { $ne: null } : null,
    };
    const directoryId = options.workingDirectoryId ?? options.workspaceId;
    if (directoryId) {
      Object.assign(filter, workingDirectoryFieldFilter(directoryId, 'workspaceId'));
    }
    if (options.controllerId) filter.controllerId = options.controllerId;
    return WorkflowInstance.find(filter)
      .select(
        '_id name controllerId workingDirectoryId resourceWorkspaceId nodes.nodeId nodes.name nodes.type nodes.status nodes.description nodes.dependsOn nodes.startedAt nodes.createdAt nodes.sessionId finishedAt deletedAt archivedAt lastNodeName currentNodeNames createdAt updatedAt',
      )
      .sort({ createdAt: -1 })
      .lean();
  }

  /** 兼容旧调用：按工作目录列举（委托 list，语义不变） */
  async listForWorkspace(userId: string, workspaceId: string, archived = false) {
    return this.list(userId, { workingDirectoryId: workspaceId, archived });
  }

  async findById(id: string, userId: string) {
    return WorkflowInstance.findOne({ _id: id, ...actorFilter(userId), deletedAt: null }).lean();
  }

  /** 将节点图归一化为完整结构（补默认值，供图校验与快照落库） */
  private normalizeNodes(nodes: InstantiateNodeInput[]) {
    return nodes.map((n) => {
      const type = n.type ?? 'AI';
      return {
        nodeKey: n.nodeKey,
        type,
        name: n.name ?? n.nodeKey,
        description: n.description ?? null,
        stage: n.stage ?? '默认阶段',
        prompts: n.prompts ? [...n.prompts] : undefined,
        artifactTitles: n.artifactTitles ? [...n.artifactTitles] : undefined,
        dependsOn: [...(n.dependsOn ?? [])],
        requiresWorktree: n.requiresWorktree ?? false,
        // 仅 HUMAN 可开启联动（避免切换节点类型后残留 true）
        linkUpstreamPullRequest: type === 'HUMAN' ? (n.linkUpstreamPullRequest ?? false) : false,
        // 会话行为：仅 AI 节点落显式值/缺省值；HUMAN/FLAG 归一为 null
        ...normalizeNodeSessionBehavior({
          type,
          reworkSessionBehavior: n.reworkSessionBehavior,
          reworkCompactOriginalContext: n.reworkCompactOriginalContext,
          resumeSessionBehavior: n.resumeSessionBehavior,
          resumeCompactOriginalContext: n.resumeCompactOriginalContext,
        }),
        agentConfig: n.agentConfig ? { ...n.agentConfig } : null,
        sortOrder: n.sortOrder ?? undefined,
      };
    });
  }

  /**
   * 统一实例化：三来源（CONFIGURED/TEMPLATE/BLANK）仅决定节点图初值，
   * 服务端始终以 input.nodes 提交图为准校验并快照落库。
   * 校验：controller/workspace 归属、完整图校验 + agentConfig 校验、requiresWorktree git 校验。
   */
  async instantiate(userId: string, input: InstantiateWorkflowInput) {
    // 只读工作区（全局 workspace developer）写操作一律拒绝且零副作用（先于任何 Worktree/DB 写入）
    assertWorkspaceWritable(getWorkspaceContextForWrite());
    // 1. 三来源必填校验
    if (input.source === 'CONFIGURED' && !input.configuredWorkflowId) {
      throw new Error('来源为已配置工作流时必须提供 configuredWorkflowId');
    }
    if (input.source === 'TEMPLATE' && !input.templateId) {
      throw new Error('来源为模板时必须提供 templateId');
    }

    const workingDirectoryId = input.workingDirectoryId ?? input.workspaceId;
    if (!workingDirectoryId) {
      throw new GraphQLError('Provide workingDirectoryId or workspaceId', {
        extensions: { code: 'BAD_USER_INPUT' },
      });
    }
    // 2. controller/working directory 归属校验（工作目录跟随控制器可见性，团队成员可复用）
    const query = getWorkspaceContext()
      ? { _id: workingDirectoryId, controllerId: input.controllerId }
      : { _id: workingDirectoryId, userId, controllerId: input.controllerId };
    const workspace = ((await WorkingDirectory.findOne(query).lean()) ??
      (await legacyFindOneWorkingDirectory(query as Record<string, unknown>))) as Record<string, unknown> | null;
    if (!workspace) {
      throw new Error('工作目录不存在、无权限或不属于该控制器');
    }
    if (!workspace.defaultBranch) {
      const legacy = await legacyFindOneWorkingDirectory({ _id: workingDirectoryId });
      if (legacy?.defaultBranch) workspace.defaultBranch = legacy.defaultBranch;
    }
    // CONFIGURED 来源：提前校验已配置工作流存在且归属当前 actor（先于能力探测与 Worktree 创建，失败零副作用）
    let configuredWorkflow: {
      resourceWorkspaceId?: unknown;
      preferredIsolationMode?: unknown;
    } | null = null;
    if (input.source === 'CONFIGURED' && input.configuredWorkflowId) {
      const configured = await ConfiguredWorkflow.findOne({
        _id: input.configuredWorkflowId,
        ...actorFilter(userId),
      }).lean();
      if (!configured) {
        throw new Error('已配置工作流不存在或无权限');
      }
      configuredWorkflow = configured as unknown as {
        resourceWorkspaceId?: unknown;
        preferredIsolationMode?: unknown;
      };
    }
    const availableServerTypes = await getAvailableServerTypes(input.controllerId, userId);

    // 3. 完整图校验 + agentConfig 校验（以提交图为准）
    const fullNodes = this.normalizeNodes(input.nodes);
    validateTemplateGraph(fullNodes as never);
    validateAgentConfigs(fullNodes as unknown as Parameters<typeof validateAgentConfigs>[0], availableServerTypes);

    // 4. requiresWorktree git 校验（缺失时先自动识别默认分支；识别失败按场景显式报错）
    const needsWorktree = fullNodes.some((n) => n.requiresWorktree && n.agentConfig?.initNewWorktree);
    if ((needsWorktree || input.createWorkflowWorktree) && !workspace.defaultBranch) {
      const resolved = await resolveWorkingDirectoryDefaultBranch({
        userId,
        controllerId: input.controllerId,
        workingDirectoryId,
      });
      if (resolved) {
        workspace.defaultBranch = resolved;
      } else if (needsWorktree) {
        throw new Error(
          '该工作流包含需要 Worktree 隔离的节点，但工作目录不是 Git 仓库（未设置默认分支），无法实例化',
        );
      }
      // 仅 createWorkflowWorktree=true 但非 Git 工作区：忽略 Worktree（不阻断实例化，字段保持 null）。
    }

    // 5. 创建工作流 Worktree（如果启用）
    // Worktree 提交人快照：实例化时解析一次（issue 覆盖 > 创建者「提交人」），
    // 实例级与节点级 Worktree 复用同一快照；两者皆空 = 不下发（沿用容器级 bot）。
    const worktreeCommitter = await this.resolveWorktreeCommitterSnapshot(
      userId,
      input.worktreeCommitter,
    );
    let workflowWorktreePath: string | undefined;
    let workflowWorktreeBranch: string | undefined;
    if (input.createWorkflowWorktree && workspace.defaultBranch) {
      const defaultBranch = workspace.defaultBranch;
      const result = await this.createWorkflowWorktree(
        input.controllerId,
        {
          _id: String(workspace._id),
          name: String(workspace.name),
          path: String(workspace.path),
          defaultBranch: String(defaultBranch),
        },
        input.name,
        worktreeCommitter,
      );
      workflowWorktreePath = result.path;
      workflowWorktreeBranch = result.branch;
    }

    // 6. 节点全量快照落库（nodeKey → nodeId 映射，dependsOn 改写为 nodeId 引用）
    const nodeIdByKey = new Map(fullNodes.map((n) => [n.nodeKey, new mongoose.Types.ObjectId().toString()]));
    const nodes = fullNodes.map((n) => ({
      nodeId: nodeIdByKey.get(n.nodeKey)!,
      nodeKey: n.nodeKey,
      type: n.type,
      name: n.name,
      description: n.description ?? undefined,
      stage: n.stage,
      status: 'INITIALIZING',
      dependsOn: (n.dependsOn ?? []).map((key) => nodeIdByKey.get(key)!),
      createdAt: new Date(),
      reworkCount: 0,
      // 实例快照字段
      prompts: n.prompts ? [...n.prompts] : undefined,
      artifactTitles: n.artifactTitles ? [...n.artifactTitles] : undefined,
      agentConfig: n.agentConfig ? { ...n.agentConfig } : undefined,
      requiresWorktree: n.requiresWorktree,
      linkUpstreamPullRequest: n.linkUpstreamPullRequest,
      // 会话行为（仅 AI 节点有值；HUMAN/FLAG 为 null）
      reworkSessionBehavior: n.reworkSessionBehavior,
      reworkCompactOriginalContext: n.reworkCompactOriginalContext,
      resumeSessionBehavior: n.resumeSessionBehavior,
      resumeCompactOriginalContext: n.resumeCompactOriginalContext,
      sortOrder: n.sortOrder,
      prefilledInput: null as string | null,
    }));
    // 首节点（入度为 0 的人类节点）READY；仅首 HUMAN 节点可携带 Issue 上下文预填
    const first = nodes.find((n) => n.dependsOn.length === 0);
    if (first) {
      first.status = 'READY';
      if (
        first.type === 'HUMAN' &&
        typeof input.firstHumanPrefilledInput === 'string' &&
        input.firstHumanPrefilledInput.length > 0
      ) {
        first.prefilledInput = input.firstHumanPrefilledInput;
      }
    }

    let createdScopeIdToRollback: string | null = null;
    try {
      const anyLink = nodes.some((n) => n.type === 'HUMAN' && n.linkUpstreamPullRequest);
      const inheritedWorkspaceId = configuredWorkflow?.resourceWorkspaceId
        ? String(configuredWorkflow.resourceWorkspaceId)
        : undefined;
      const resourceWorkspaceId = inheritedWorkspaceId ?? getWorkspaceContext()?.id ?? null;
      const creationOrigin = input.creationOrigin ?? 'AUTOMATION';
      const requestedIsolationMode = input.isolationMode ?? null;
      // 仅 USER / ISSUE_TRIGGER + CONFIGURED + 未显式指定且偏好非 SHARED 时才需要按 actorFilter 读取目标控制器能力
      let controllerSupportsResourceScope: boolean | undefined;
      if (
        (creationOrigin === 'USER' || creationOrigin === 'ISSUE_TRIGGER') &&
        input.source === 'CONFIGURED' &&
        requestedIsolationMode == null &&
        configuredWorkflow &&
        configuredWorkflow.preferredIsolationMode !== 'SHARED'
      ) {
        const capabilityController = (await Controller.findOne({
          _id: input.controllerId,
          ...actorFilter(userId),
        })
          .select('resourceScopeCapabilities')
          .lean()) as { resourceScopeCapabilities?: { supported?: boolean } | null } | null;
        controllerSupportsResourceScope =
          capabilityController?.resourceScopeCapabilities?.supported === true;
      }
      const isolationResolution = resolveWorkflowIsolationMode({
        creationOrigin,
        source: input.source,
        requestedIsolationMode,
        configuredPreference: (configuredWorkflow?.preferredIsolationMode ?? null) as
          | 'SUB_WORKER_PREFERRED'
          | 'SHARED'
          | null,
        controllerSupportsResourceScope,
      });
      const rootId = new mongoose.Types.ObjectId();
      let scopeResolution: {
        resourceScopeId: string | null;
        resourceScopeRelation: 'OWNED' | 'INHERITED' | null;
        isolationMode: 'SUB_WORKER' | 'SHARED';
      } = { resourceScopeId: null, resourceScopeRelation: null, isolationMode: 'SHARED' };
      if (creationOrigin !== 'AUTOMATION') {
        const { resourceScopeService } = await import('../resource-scope/service.js');
        scopeResolution = await resourceScopeService.resolveRootForCreation({
          origin: creationOrigin,
          userId,
          tenantId: getWorkspaceContext()?.tenantId ?? null,
          resourceWorkspaceId,
          rootKind: 'WORKFLOW',
          rootId: rootId.toString(),
          rootName: input.name,
          controllerId: input.controllerId,
          isolationMode: isolationResolution.isolationMode,
          callerSessionId: input.callerSessionId ?? null,
        });
        if (scopeResolution.resourceScopeRelation === 'OWNED' && scopeResolution.resourceScopeId) {
          createdScopeIdToRollback = scopeResolution.resourceScopeId;
        }
      }
      logger.info(
        {
          event: 'workflow.isolation_mode_resolved',
          isolationMode: scopeResolution.isolationMode,
          resolutionSource: isolationResolution.resolutionSource,
          controllerId: input.controllerId,
        },
        'workflow isolation mode resolved',
      );
      const created = await WorkflowInstance.create({
        ...(creationOrigin !== 'AUTOMATION' ? { _id: rootId } : {}),
        userId,
        controllerId: input.controllerId,
        workingDirectoryId,
        workspaceId: workingDirectoryId,
        resourceWorkspaceId: resourceWorkspaceId ?? undefined,
        configuredWorkflowId: input.source === 'CONFIGURED' ? input.configuredWorkflowId : null,
        name: input.name,
        nodes,
        currentNodeNames: [],
        additionalPrompts: anyLink ? { [GITHUB_PR_PROMPT_KEY]: GITHUB_PR_PROMPT } : {},
        lastNodeName: first?.name ?? null,
        lastNodeStatus: first ? 'READY' : null,
        workflowWorktreePath,
        workflowWorktreeBranch,
        worktreeCommitterName: worktreeCommitter?.name ?? null,
        worktreeCommitterEmail: worktreeCommitter?.email ?? null,
        worktreeCoAuthorName: worktreeCommitter?.coAuthorName ?? null,
        worktreeCoAuthorEmail: worktreeCommitter?.coAuthorEmail ?? null,
        resourceScopeId: scopeResolution.resourceScopeId,
        resourceScopeRelation: scopeResolution.resourceScopeRelation,
        isolationMode: scopeResolution.isolationMode,
      });
      createdScopeIdToRollback = null;
      // 首节点 HUMAN READY 不经 onNodesTransitioned，落库后 best-effort 触发待审批通知
      void import('./human-pending-notifier.js')
        .then((mod) => mod.humanPendingNotifier.notifyForCreatedInstance(created as never))
        .catch((err) => {
          logger.warn({ err, workflowInstanceId: String(created._id) }, 'workflow human pending created-instance notify failed');
        });
      return created;
    } catch (err) {
      if (createdScopeIdToRollback) {
        try {
          const { resourceScopeService } = await import('../resource-scope/service.js');
          await resourceScopeService.deleteScope(createdScopeIdToRollback);
        } catch (scopeErr) {
          logger.warn({ event: 'rollback-resource-scope-failed', err: scopeErr }, 'rollback resource scope failed');
        }
      }
      // 如果创建实例失败且已创建 Worktree，回滚 Worktree
      if (workflowWorktreePath) {
        try {
          await this.removeWorkflowWorktree(
            input.controllerId,
            String(workspace.path),
            workflowWorktreePath,
            workflowWorktreeBranch,
          );
        } catch (rollbackErr) {
          logger.error({ event: 'rollback-worktree-failed', err: rollbackErr }, 'rollback worktree failed');
        }
      }
      throw err;
    }
  }

  /**
   * Worktree 提交人快照解析：调用方显式传入优先（issue 触发人），
   * 未传入（undefined）时按创建者「提交人」实时解析；解析失败降级 null（bot）。
   */
  private async resolveWorktreeCommitterSnapshot(
    userId: string,
    explicit: ResolvedWorktreeCommitter | null | undefined,
  ): Promise<ResolvedWorktreeCommitter | null> {
    if (explicit !== undefined) return explicit;
    try {
      return await commitSettingsService.resolveWorktreeCommitter(userId);
    } catch (err) {
      logger.warn({ event: 'resolve-committer-failed', err }, 'resolve worktree committer failed');
      return null;
    }
  }

  /** 创建工作流 Worktree（零行为抽取到 workflow-worktree.ts，实例化与接续共用） */
  private async createWorkflowWorktree(
    controllerId: string,
    workspace: { _id: string; name: string; path: string; defaultBranch?: string },
    workflowName: string,
    committer?: ResolvedWorktreeCommitter | null,
  ): Promise<{ path: string; branch: string }> {
    return createWorkflowWorktreeHelper(controllerId, workspace, workflowName, committer);
  }

  /**
   * 修改未开始的实例节点（原子条件更新）。
   * 条件：节点 status ∈ [INITIALIZING,READY] 且 startedAt=null（从未开始过）。
   * 旧实例节点（无快照字段）先按回查补齐快照再应用修改。
   * 未匹配时二次查询区分「节点不存在」与「已开始」。
   */
  async updateNode(userId: string, instanceId: string, nodeId: string, input: {
    name?: string | null;
    description?: string | null;
    stage?: string;
    prompts?: string[] | null;
    artifactTitles?: string[] | null;
    requiresWorktree?: boolean;
    linkUpstreamPullRequest?: boolean | null;
    reworkSessionBehavior?: WorkflowNodeSessionBehavior | null;
    reworkCompactOriginalContext?: boolean | null;
    resumeSessionBehavior?: WorkflowNodeSessionBehavior | null;
    resumeCompactOriginalContext?: boolean | null;
    agentConfig?: { acpServerType: string; modeId?: string | null; modelId?: string | null; initNewWorktree: boolean } | null;
    sortOrder?: number | null;
  }) {
    const instance = await WorkflowInstance.findOne({ _id: instanceId, ...actorFilter(userId), deletedAt: null }).lean();
    if (!instance) {
      throw new Error('工作流实例不存在或无权限');
    }
    const node = instance.nodes.find((n) => n.nodeId === nodeId);
    if (!node) {
      throw new Error(`工作流实例中不存在节点：${nodeId}`);
    }
    if (node.status === 'QUEUED') {
      throw new Error(`节点「${node.name}」排队中，不可修改（仅从未开始过的节点可编辑）`);
    }

    // 入参校验（编辑入口与模板/实例化同口径，避免非法快照落库）
    if (input.name !== undefined) {
      const nextName = typeof input.name === 'string' ? input.name.trim() : '';
      if (!nextName || nextName.length > WORKFLOW_NAME_MAX_LENGTH) {
        throw new Error('invalid node name');
      }
      input.name = nextName;
    }
    if (input.requiresWorktree !== undefined && typeof input.requiresWorktree !== 'boolean') {
      throw new Error('节点 requiresWorktree 必须为布尔值');
    }
    if (input.prompts !== undefined) {
      if (input.prompts === null) {
        // 显式 null 也要过不变量：AI 节点至少 1 条非空提示词，不能靠置空绕过
        if (node.type === 'AI') {
          throw new Error(`AI 节点「${node.name}」至少需要 1 条提示词（prompts）`);
        }
      } else {
        if (!Array.isArray(input.prompts) || input.prompts.some((p) => typeof p !== 'string')) {
          throw new Error('节点 prompts 必须为字符串数组');
        }
        const nonEmpty = input.prompts.filter((p) => p.trim().length > 0);
        if (node.type === 'AI') {
          if (nonEmpty.length === 0) {
            throw new Error(`AI 节点「${node.name}」至少需要 1 条提示词（prompts）`);
          }
        } else if (nonEmpty.length > 0) {
          throw new Error(`非 AI 节点「${node.name}」不允许配置提示词（prompts）`);
        }
      }
    }
    if (input.artifactTitles !== undefined) {
      if (input.artifactTitles !== null) {
        if (!Array.isArray(input.artifactTitles) || input.artifactTitles.some((t) => typeof t !== 'string')) {
          throw new Error('节点 artifactTitles 必须为字符串数组');
        }
        if (node.type !== 'AI' && input.artifactTitles.length > 0) {
          throw new Error(`非 AI 节点「${node.name}」不允许配置产物标题（artifactTitles）`);
        }
      }
    }
    if (input.agentConfig !== undefined) {
      if (input.agentConfig === null) {
        // AI 节点必须有 agentConfig 才能拉起会话；显式 null 不能绕过
        if (node.type === 'AI') {
          throw new Error(`AI 节点「${node.name}」的 agentConfig 必填，不能清空`);
        }
      } else {
        if (node.type !== 'AI') {
          throw new Error(`非 AI 节点「${node.name}」不允许配置 agentConfig`);
        }
        const config = input.agentConfig;
        if (
          typeof config !== 'object' ||
          typeof config.acpServerType !== 'string' ||
          config.acpServerType.trim().length === 0 ||
          typeof config.initNewWorktree !== 'boolean' ||
          (config.modeId !== undefined && config.modeId !== null && typeof config.modeId !== 'string') ||
          (config.modelId !== undefined && config.modelId !== null && typeof config.modelId !== 'string')
        ) {
          throw new Error('节点 agentConfig 非法：acpServerType 必填，initNewWorktree 必须为布尔值');
        }
      }
    }

    // 快照字段存在的节点可直接原子更新；旧实例节点先补齐快照再更新
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch['nodes.$[n].name'] = input.name;
    if (input.description !== undefined) patch['nodes.$[n].description'] = input.description;
    if (input.stage !== undefined) patch['nodes.$[n].stage'] = input.stage;
    if (input.requiresWorktree !== undefined) patch['nodes.$[n].requiresWorktree'] = input.requiresWorktree;
    if (input.prompts !== undefined) patch['nodes.$[n].prompts'] = input.prompts ?? null;
    if (input.artifactTitles !== undefined) patch['nodes.$[n].artifactTitles'] = input.artifactTitles ?? null;
    if (input.agentConfig !== undefined) patch['nodes.$[n].agentConfig'] = input.agentConfig ?? null;
    if (input.sortOrder !== undefined) patch['nodes.$[n].sortOrder'] = input.sortOrder ?? null;
    if (input.linkUpstreamPullRequest !== undefined && input.linkUpstreamPullRequest !== null) {
      if (input.linkUpstreamPullRequest && node.type !== 'HUMAN') {
        throw new Error(`仅人类节点支持「联动上游 Pull Request」，节点「${node.name}」类型为 ${node.type}`);
      }
      patch['nodes.$[n].linkUpstreamPullRequest'] =
        node.type === 'HUMAN' ? input.linkUpstreamPullRequest : false;
    }
    // 会话行为：仅 AI 节点可写；HUMAN/FLAG 传入非 null 时静默归一为 null（D4）
    if (
      input.reworkSessionBehavior !== undefined ||
      input.reworkCompactOriginalContext !== undefined ||
      input.resumeSessionBehavior !== undefined ||
      input.resumeCompactOriginalContext !== undefined
    ) {
      const current = node as unknown as {
        reworkSessionBehavior?: WorkflowNodeSessionBehavior | null;
        reworkCompactOriginalContext?: boolean | null;
        resumeSessionBehavior?: WorkflowNodeSessionBehavior | null;
        resumeCompactOriginalContext?: boolean | null;
      };
      const normalized = normalizeNodeSessionBehavior({
        type: node.type,
        reworkSessionBehavior: input.reworkSessionBehavior ?? current.reworkSessionBehavior,
        reworkCompactOriginalContext:
          input.reworkCompactOriginalContext ?? current.reworkCompactOriginalContext,
        resumeSessionBehavior: input.resumeSessionBehavior ?? current.resumeSessionBehavior,
        resumeCompactOriginalContext:
          input.resumeCompactOriginalContext ?? current.resumeCompactOriginalContext,
      });
      if (input.reworkSessionBehavior !== undefined) {
        patch['nodes.$[n].reworkSessionBehavior'] = normalized.reworkSessionBehavior;
        // NEW_SESSION 时同步归零 compact（否则旧 true 会残留在快照里误导读取侧）
        patch['nodes.$[n].reworkCompactOriginalContext'] = normalized.reworkCompactOriginalContext;
      }
      if (input.reworkCompactOriginalContext !== undefined) {
        patch['nodes.$[n].reworkCompactOriginalContext'] = normalized.reworkCompactOriginalContext;
      }
      if (input.resumeSessionBehavior !== undefined) {
        patch['nodes.$[n].resumeSessionBehavior'] = normalized.resumeSessionBehavior;
        patch['nodes.$[n].resumeCompactOriginalContext'] = normalized.resumeCompactOriginalContext;
      }
      if (input.resumeCompactOriginalContext !== undefined) {
        patch['nodes.$[n].resumeCompactOriginalContext'] = normalized.resumeCompactOriginalContext;
      }
    }

    // 空 patch 防护：不发无意义的条件更新（也避免误判「已开始」）
    if (Object.keys(patch).length === 0) {
      throw new Error('没有可更新的字段');
    }

    // 若该节点是旧实例（无快照字段），先补齐快照（回查已配置工作流）
    if (node.prompts === undefined && node.agentConfig === undefined) {
      await this.backfillSnapshotFromConfigured(
        instance as unknown as Record<string, unknown>,
        node as unknown as Record<string, unknown>,
      );
    }

    const updated = await WorkflowInstance.findOneAndUpdate(
      {
        _id: instanceId,
        deletedAt: null,
        nodes: {
          $elemMatch: {
            nodeId,
            status: { $in: ['INITIALIZING', 'READY'] },
            startedAt: null,
          },
        },
      },
      { $set: patch },
      {
        arrayFilters: [{ 'n.nodeId': nodeId }],
        returnDocument: 'after',
      },
    ).lean();

    if (!updated) {
      // 二次查询区分原因
      const cur = await WorkflowInstance.findOne({ _id: instanceId, ...actorFilter(userId), deletedAt: null }).lean();
      const curNode = cur?.nodes.find((n) => n.nodeId === nodeId);
      if (!curNode) {
        throw new Error(`工作流实例中不存在节点：${nodeId}`);
      }
      if (curNode.status === 'QUEUED') {
        throw new Error(`节点「${curNode.name}」排队中，不可修改（仅从未开始过的节点可编辑）`);
      }
      throw new Error(`节点「${curNode.name}」已开始，不可修改（仅从未开始过的节点可编辑）`);
    }

    const updatedNode = updated.nodes.find((n) => n.nodeId === nodeId)!;
    // 使节点缓存失效（统一入口，避免各处裸 redis.del 口径漂移）
    await invalidateWorkflowInstanceCache(instanceId);
    // 联动开关变化：重算 github-pr 指引提示词
    if (input.linkUpstreamPullRequest !== undefined) {
      await this.syncGithubPrPrompt(instanceId);
    }
    return { instance: updated, node: updatedNode };
  }

  /** 旧实例节点：按 nodeKey 回查已配置工作流补齐快照字段（仅用于旧实例兼容） */
  private async backfillSnapshotFromConfigured(instance: Record<string, unknown>, node: Record<string, unknown>) {
    const configured = await ConfiguredWorkflow.findById(instance.configuredWorkflowId as string).lean();
    if (!configured) {
      throw new Error(`实例引用的已配置工作流不存在：${String(instance.configuredWorkflowId)}`);
    }
    const configuredNode = (configured.nodes as { nodeKey: string; prompts?: string[] | null; artifactTitles?: string[] | null; agentConfig?: unknown; requiresWorktree?: boolean }[]).find(
      (n) => n.nodeKey === node.nodeKey,
    );
    if (!configuredNode) {
      throw new Error(`旧实例引用的配置已变更：节点「${String(node.name)}」（${String(node.nodeKey)}）已不存在`);
    }
    const fill: Record<string, unknown> = {};
    fill['nodes.$[n].prompts'] = configuredNode.prompts ? [...configuredNode.prompts] : null;
    fill['nodes.$[n].artifactTitles'] = configuredNode.artifactTitles ? [...configuredNode.artifactTitles] : null;
    fill['nodes.$[n].requiresWorktree'] = configuredNode.requiresWorktree ?? false;
    fill['nodes.$[n].agentConfig'] = configuredNode.agentConfig ?? null;
    const behavior = normalizeNodeSessionBehavior({
      type: String(node.type),
      ...(configuredNode as {
        reworkSessionBehavior?: WorkflowNodeSessionBehavior | null;
        reworkCompactOriginalContext?: boolean | null;
        resumeSessionBehavior?: WorkflowNodeSessionBehavior | null;
        resumeCompactOriginalContext?: boolean | null;
      }),
    });
    fill['nodes.$[n].reworkSessionBehavior'] = behavior.reworkSessionBehavior;
    fill['nodes.$[n].reworkCompactOriginalContext'] = behavior.reworkCompactOriginalContext;
    fill['nodes.$[n].resumeSessionBehavior'] = behavior.resumeSessionBehavior;
    fill['nodes.$[n].resumeCompactOriginalContext'] = behavior.resumeCompactOriginalContext;
    await WorkflowInstance.updateOne(
      { _id: instance._id },
      { $set: fill },
      { arrayFilters: [{ 'n.nodeId': node.nodeId }] },
    );
  }

  /** 人工写入/覆盖追加提示词（系统键拒绝；同 key 覆盖；数量上限保护） */
  async setAdditionalPrompt(userId: string, instanceId: string, key: string, value: string) {
    this.assertUserPromptKey(key);
    const existing = await WorkflowInstance.findOne({
      _id: instanceId,
      ...actorFilter(userId),
      deletedAt: null,
    }).lean();
    if (!existing) {
      throw new Error('工作流实例不存在或无权限');
    }
    const prompts = normalizeAdditionalPrompts(
      (existing as unknown as { additionalPrompts?: unknown }).additionalPrompts,
    );
    if (!prompts.has(key) && prompts.size >= USER_PROMPT_MAX_COUNT) {
      throw new Error(`追加提示词数量已达上限（${USER_PROMPT_MAX_COUNT} 条）`);
    }
    const updated = await WorkflowInstance.findOneAndUpdate(
      { _id: instanceId, ...actorFilter(userId), deletedAt: null },
      { $set: { [`additionalPrompts.${key}`]: value } },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) {
      throw new Error('工作流实例不存在或无权限');
    }
    await this.invalidateInstanceCache(instanceId);
    return updated;
  }

  /** 人工删除追加提示词（不存在时幂等成功；系统键拒绝） */
  async removeAdditionalPrompt(userId: string, instanceId: string, key: string) {
    this.assertUserPromptKey(key);
    const updated = await WorkflowInstance.findOneAndUpdate(
      { _id: instanceId, ...actorFilter(userId), deletedAt: null },
      { $unset: { [`additionalPrompts.${key}`]: 1 } },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) {
      throw new Error('工作流实例不存在或无权限');
    }
    await this.invalidateInstanceCache(instanceId);
    return updated;
  }

  /**
   * 系统内部写入追加提示词（事件处理器专用）：仅允许 SYSTEM_PROMPT_KEYS。
   *
   * 人工入口 `setAdditionalPrompt` 会拒绝系统键；PR 事件处理器必须走本方法，
   * 否则 approved 分支写入 `github-pr-review` 必然失败（P0 回归）。
   */
  async setSystemAdditionalPrompt(instanceId: string, key: string, value: string) {
    if (!(SYSTEM_PROMPT_KEYS as readonly string[]).includes(key)) {
      throw new Error('仅允许系统内部写入保留的追加提示词 key');
    }
    const updated = await WorkflowInstance.findOneAndUpdate(
      { _id: instanceId, deletedAt: null },
      { $set: { [`additionalPrompts.${key}`]: value } },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) {
      throw new Error('工作流实例不存在');
    }
    await this.invalidateInstanceCache(instanceId);
    return updated;
  }

  /** 系统内部移除追加提示词（事件处理器回滚专用）：仅允许 SYSTEM_PROMPT_KEYS。 */
  async removeSystemAdditionalPrompt(instanceId: string, key: string) {
    if (!(SYSTEM_PROMPT_KEYS as readonly string[]).includes(key)) {
      throw new Error('仅允许系统内部移除保留的追加提示词 key');
    }
    await WorkflowInstance.updateOne(
      { _id: instanceId, deletedAt: null },
      { $unset: { [`additionalPrompts.${key}`]: 1 } },
    );
    await this.invalidateInstanceCache(instanceId);
  }

  /** 重算 github-pr 指引：存在任一勾选联动的人类节点则写入，全部取消则移除（内部入口，绕过系统键校验） */
  async syncGithubPrPrompt(instanceId: string): Promise<boolean> {
    const instance = await WorkflowInstance.findOne({ _id: instanceId, deletedAt: null }).lean();
    if (!instance) return false;
    const linked = (instance.nodes ?? []).some(
      (n) => n.type === 'HUMAN' && n.linkUpstreamPullRequest === true,
    );
    if (linked) {
      await WorkflowInstance.updateOne(
        { _id: instanceId },
        { $set: { [`additionalPrompts.${GITHUB_PR_PROMPT_KEY}`]: GITHUB_PR_PROMPT } },
      );
    } else {
      await WorkflowInstance.updateOne(
        { _id: instanceId },
        { $unset: { [`additionalPrompts.${GITHUB_PR_PROMPT_KEY}`]: 1 } },
      );
    }
    await this.invalidateInstanceCache(instanceId);
    return linked;
  }

  private assertUserPromptKey(key: string): void {
    if (
      typeof key !== 'string' ||
      key.length > USER_PROMPT_KEY_MAX_LENGTH ||
      !/^[a-z0-9][a-z0-9-]*$/i.test(key)
    ) {
      throw new Error(
        `追加提示词 key 非法：仅允许字母、数字与连字符，需以字母或数字开头且不超过 ${USER_PROMPT_KEY_MAX_LENGTH} 字符`,
      );
    }
    // 系统键大小写不敏感拦截（`GitHub-PR` 等变体同样不得人工写入）
    if (SYSTEM_PROMPT_KEYS.some((systemKey) => systemKey.toLowerCase() === key.toLowerCase())) {
      throw new Error('系统保留的追加提示词 key，不允许人工修改');
    }
  }

  private async invalidateInstanceCache(instanceId: string): Promise<void> {
    await invalidateWorkflowInstanceCache(instanceId);
  }

  /** 注销实例的 PR 联动登记：失败只告警，不回滚归档/删除主流程 */
  private async unregisterPrHandlers(
    instanceId: string,
    reason: 'ARCHIVED' | 'DELETED',
  ): Promise<void> {
    try {
      await prHandlerRegistry.unregisterByInstance(instanceId, reason);
    } catch (err) {
      logger.warn({ event: 'unregister-pr-handlers-failed', reason, err }, 'unregister PR handlers failed');
    }
  }

  /** 人类节点完成：READY→RUNNING→DONE（已 RUNNING 时直接完成），input 作为产物写入黑板；
   *  REWORK（被 AI 打回）时走 completeRework 重新提交：重置旧产物入垃圾桶、复工下游 REJECT 节点
   *  两步流转在同一实例锁内原子执行，避免中间被接续/删除/其他转移插入。 */
  async completeHumanNode(userId: string, instanceId: string, nodeId: string, input?: string | null) {
    // 全局工作区只读角色（developer）写操作在读取/状态机校验前拒绝且零副作用（第二道防线）
    assertWorkspaceWritable(getWorkspaceContext());
    const instance = await WorkflowInstance.findOne({ _id: instanceId, ...actorFilter(userId), deletedAt: null }).lean();
    if (!instance) {
      throw new Error('工作流实例不存在或无权限');
    }
    const node = instance.nodes.find((n) => n.nodeId === nodeId);
    if (!node) {
      throw new Error(`工作流实例中不存在节点：${nodeId}`);
    }
    if (node.type !== 'HUMAN') {
      throw new Error(`节点「${node.name}」不是人类节点，不能人工完成`);
    }
    // 不可用实例（控制器离线/已删除）拒绝流转类操作：必须先接续到新控制器
    const unavailableReason = await resolveInstanceUnavailableReason(instance, loadControllerStatus);
    if (unavailableReason) {
      throw new Error('工作流实例不可用（控制器离线或已删除），请先接续后再操作');
    }

    const artifacts = input ? [{ title: '输入', value: input }] : [];
    // REWORK：被下游打回后重新提交，走 completeRework（重置产物 + 复工下游）
    if (node.status === 'REWORK') {
      const results = await workflowEngine.transitionSequence(instanceId, [
        { nodeId, event: 'completeRework', payload: { artifacts } },
      ]);
      return results[results.length - 1];
    }
    // 下游人类节点在上游全部 DONE 时会被引擎自动激活为 RUNNING（「待人工处理」），
    // 此时无需补 start；READY 时才需要 start→complete 组合。其余非法状态由 complete 转移报错。
    const steps = node.status === 'READY'
      ? [
          { nodeId, event: 'start' as const, payload: {} },
          { nodeId, event: 'complete' as const, payload: { artifacts } },
        ]
      : [{ nodeId, event: 'complete' as const, payload: { artifacts } }];
    const results = await workflowEngine.transitionSequence(instanceId, steps);
    return results[results.length - 1];
  }

  /** 人类打回：READY 先补 start；RUNNING/REWORK→REJECT 并触发上游 REWORK（引擎校验）。
   *  首节点无上游时在改状态前拒绝，避免 READY 被误置 RUNNING 后锁死编辑。 */
  async rejectNode(userId: string, instanceId: string, nodeId: string, reason: string) {
    // 全局工作区只读角色（developer）写操作在读取/状态机校验前拒绝且零副作用（第二道防线）
    assertWorkspaceWritable(getWorkspaceContext());
    const instance = await WorkflowInstance.findOne({ _id: instanceId, ...actorFilter(userId), deletedAt: null }).lean();
    if (!instance) {
      throw new Error('工作流实例不存在或无权限');
    }
    const node = instance.nodes.find((n) => n.nodeId === nodeId);
    if (!node) {
      throw new Error(`工作流实例中不存在节点：${nodeId}`);
    }
    // 不可用实例（控制器离线/已删除）拒绝流转类操作：必须先接续到新控制器
    const unavailableReason = await resolveInstanceUnavailableReason(instance, loadControllerStatus);
    if (unavailableReason) {
      throw new Error('工作流实例不可用（控制器离线或已删除），请先接续后再操作');
    }
    if ((node.dependsOn ?? []).length === 0) {
      throw new Error(`节点「${node.name}」是首节点，没有上游节点可打回`);
    }

    // 与 completeHumanNode 的组合语义对称：READY（刚被激活）先 start 再 reject
    const steps = node.status === 'READY'
      ? [
          { nodeId, event: 'start' as const, payload: {} },
          { nodeId, event: 'reject' as const, payload: { reason, fromNodeId: null } },
        ]
      : [{ nodeId, event: 'reject' as const, payload: { reason, fromNodeId: null } }];
    const results = await workflowEngine.transitionSequence(instanceId, steps);
    return results[results.length - 1];
  }

  /** 重启节点：RUNNING/REWORK/FAILED 会话失败或卡住时人工触发，关闭旧会话拉起全新会话（引擎校验） */
  async restartNode(
    userId: string,
    instanceId: string,
    nodeId: string,
    agentConfig?: { acpServerType: string; modeId?: string | null; modelId?: string | null; initNewWorktree: boolean } | null,
  ) {
    // 全局工作区只读角色（developer）写操作在读取/能力探测/引擎闸门之前拒绝且零副作用
    assertWorkspaceWritable(getWorkspaceContextForWrite());
    const instance = await WorkflowInstance.findOne({ _id: instanceId, ...actorFilter(userId), deletedAt: null }).lean();
    if (!instance) {
      throw new Error('工作流实例不存在或无权限');
    }

    const node = instance.nodes.find((n) => n.nodeId === nodeId);
    if (!node) {
      throw new Error(`工作流实例中不存在节点：${nodeId}`);
    }

    // 不可用实例（控制器离线/已删除）拒绝流转类操作：必须先接续到新控制器
    const unavailableReason = await resolveInstanceUnavailableReason(instance, loadControllerStatus);
    if (unavailableReason) {
      throw new Error('工作流实例不可用（控制器离线或已删除），请先接续后再操作');
    }

    // HUMAN/FLAG 节点无会话，不接受 agentConfig（忽略传入值，避免写入无意义的快照）
    if (node.type !== 'AI') {
      agentConfig = undefined;
    }

    // 如果提供了 agentConfig，校验其 acpServerType 是否在控制器可用能力内
    if (agentConfig) {
      const availableServerTypes = await getAvailableServerTypes(instance.controllerId.toString(), userId);
      if (!availableServerTypes.includes(agentConfig.acpServerType)) {
        throw new Error(`控制器不支持该 Harness 类型: ${agentConfig.acpServerType}`);
      }
    }

    return workflowEngine.transition(instanceId, nodeId, 'restart', { agentConfig });
  }

  /**
   * 立即失败（人工止损）：仅 AI 节点，RUNNING/REWORK → FAILED。
   *
   * 顺序硬约束：**先引擎转移落库、后中断会话**。
   * - 引擎 fail 分支清调度字段（nextRetryAt/retryPhase/retryDeadlineAt/retryTrigger，保留 retryCount），
   *   节点落库为 FAILED 后再关闭会话；close 引发的 `ended` 因 `handleSessionEnded` 前置过滤
   *   （节点仍 RUNNING 才排期）自然不命中，绝不误排期重试。
   * - 关闭会话为 best-effort：异常仅告警，不回滚已落库的 FAILED。
   * - 保留 sessionId（与 SESSION_STUCK/RETRY_EXHAUSTED 失败节点一致，详情可按只读回看）。
   *
   * 门控顺序与 `restartNode` 同口径（归属/未删除 → 节点存在 → 不可用门 → AI 类型门 → 引擎状态机门），
   * 非 RUNNING/REWORK 的引擎拒绝文案原样冒泡。
   */
  async failNode(
    userId: string,
    instanceId: string,
    nodeId: string,
    reason?: string | null,
  ) {
    const instance = await WorkflowInstance.findOne({ _id: instanceId, ...actorFilter(userId), deletedAt: null }).lean();
    if (!instance) {
      throw new Error('工作流实例不存在或无权限');
    }

    const node = instance.nodes.find((n) => n.nodeId === nodeId);
    if (!node) {
      throw new Error(`工作流实例中不存在节点：${nodeId}`);
    }

    // 不可用实例（控制器离线/已删除）拒绝流转类操作：必须先接续到新控制器
    const unavailableReason = await resolveInstanceUnavailableReason(instance, loadControllerStatus);
    if (unavailableReason) {
      throw new Error('工作流实例不可用（控制器离线或已删除），请先接续后再操作');
    }

    if (node.type !== 'AI') {
      throw new Error('仅 AI 节点支持立即失败');
    }

    const normalizedReason = normalizeManualFailReason(reason);

    // 状态机门（非 RUNNING/REWORK 时引擎拒绝文案原样冒泡）；落库后节点 FAILED、调度字段已清
    const failedNode = await workflowEngine.transition(instanceId, nodeId, 'fail', {
      reason: normalizedReason,
      source: 'MANUAL',
    });

    // 转移已落库后中断会话：失败仅告警，不回滚 FAILED（ended 事件不会误排期重试）
    const sessionId = failedNode.sessionId ? String(failedNode.sessionId) : null;
    if (sessionId) {
      try {
        await sessionService.close(sessionId, userId, {
          suppressFallback: true,
          reason: WORKFLOW_NODE_MANUAL_FAIL_CLOSE_REASON,
        });
      } catch (err) {
        logger.warn(
          { event: 'manual-fail-close-session-failed', instanceId, nodeId, sessionId, err },
          'close node session failed after manual fail',
        );
      }
    }

    return failedNode;
  }

  /**
   * 修改实例名称（GraphQL 与 MCP 共用）：
   * - trim 后 1~64 字符，非法抛 `invalid workflow name`
   * - 归属校验与归档/删除同口径（有工作区上下文按工作区，无上下文按创建者）
   * - 已软删除实例拒绝，文案明确区分「不存在」与「已删除」
   * - 已归档实例允许改名（PRD 仅禁止已删除实例，见实现计划 D3）
   */
  async rename(userId: string, id: string, rawName: string) {
    const name = normalizeWorkflowName(rawName);
    // 不过滤 deletedAt：需要区分「不存在/无权限」与「已删除」两种拒绝文案
    const instance = await WorkflowInstance.findOne({ _id: id, ...actorFilter(userId) }).lean();
    if (!instance) {
      throw new Error('Workflow instance not found');
    }
    if (instance.deletedAt) {
      throw new Error('Workflow instance is deleted');
    }
    const result = await WorkflowInstance.updateOne(
      { _id: id, deletedAt: null },
      { $set: { name } },
    );
    if (result.matchedCount === 0) {
      throw new Error('Workflow instance is deleted');
    }
    const updated = await WorkflowInstance.findById(id).lean();
    if (!updated) {
      throw new Error('Workflow instance not found');
    }
    return updated;
  }

  /** 归档/取消归档实例：仅分组展示差异，不影响流程运转与节点会话 */
  async setArchived(userId: string, id: string, archived: boolean) {
    const instance = await WorkflowInstance.findOne({ _id: id, ...actorFilter(userId), deletedAt: null }).lean();
    if (!instance) {
      throw new Error('工作流实例不存在或无权限');
    }
    await WorkflowInstance.updateOne(
      { _id: id },
      { $set: { archivedAt: archived ? new Date() : null } },
    );
    // 归档即解除 PR 联动（取消归档不恢复）
    if (archived) {
      await this.unregisterPrHandlers(id, 'ARCHIVED');
    }
    return true;
  }

  /**
   * 删除实例（软删除）：停止流程运转、删除流程下全部会话，实例数据保留（仅标记 deletedAt）。
   * 先标记 deletedAt 使引擎/orchestrator 兜底立即排除本实例，再逐个删除节点会话，避免竞态。
   * 如果实例有工作流 Worktree，一并清理；清理失败时标记 worktreeCleanupFailed 供后续孤儿回收。
   *
   * 全程持有实例转移锁：避免与进行中的 engine.transition 并发覆盖写/产生孤儿会话。
   */
  async deleteInstance(userId: string, id: string) {
    return workflowEngine.withInstanceLock(id, async () => {
      const instance = await WorkflowInstance.findOne({ _id: id, ...actorFilter(userId), deletedAt: null }).lean();
      if (!instance) {
        throw new Error('工作流实例不存在或无权限');
      }
      const oldQueueControllerId = instance.queueControllerId ? String(instance.queueControllerId) : null;
      const oldControllerId = instance.controllerId ? String(instance.controllerId) : null;
      // 清理槽位/队列/预约租约及节点排队/返工上下文字段，一次性持久化；释放旧控制器名额
      const clearedNodes = (instance.nodes ?? []).map((node) => ({
        ...node,
        queuedAt: null,
        queueIntent: null,
        queueTargetStatus: null,
        queueReworkReason: null,
        queueReworkFromNodeId: null,
      }));
      await WorkflowInstance.updateOne(
        { _id: id },
        {
          $set: {
            deletedAt: new Date(),
            concurrencySlotHeld: false,
            concurrencySlotAcquiredAt: null,
            queueControllerId: null,
            queueSeq: null,
            queueQueuedAt: null,
            queueClaimedAt: null,
            queueClaimExpiresAt: null,
            queueClaimToken: null,
            nodes: clearedNodes,
          },
        },
      );
      // 软删落库后立即清理该实例的进程内压缩流程（best-effort 不阻塞删除）
      try {
        compactCoordinator.cancelFlowsByInstance(id, 'instance_deleted');
      } catch (err) {
        logger.warn({ event: 'delete-instance-compact-cleanup-failed', workflowInstanceId: id, err }, 'cleanup compact flows failed');
      }
      // 持久化后立即异步唤醒旧控制器（不等待会话/Worktree 清理）
      workflowConcurrencyScheduler.wake(oldControllerId);
      if (oldQueueControllerId && oldQueueControllerId !== oldControllerId) {
        workflowConcurrencyScheduler.wake(oldQueueControllerId);
      }
      // 删除即解除 PR 联动
      await this.unregisterPrHandlers(id, 'DELETED');
      // 根进程域释放（平台侧递归收尾 + 控制器 scope:release），先于会话删除与 Worktree 清理；
      // 释放失败不阻塞软删（保留 RELEASE_FAILED 待重试/对账）。
      const scopeDoc = instance as unknown as {
        resourceScopeId?: unknown;
        resourceScopeRelation?: string | null;
        isolationMode?: string | null;
      };
      if (
        scopeDoc.resourceScopeId &&
        scopeDoc.resourceScopeRelation === 'OWNED' &&
        scopeDoc.isolationMode === 'SUB_WORKER'
      ) {
        try {
          const { resourceScopeService } = await import('../resource-scope/service.js');
          await resourceScopeService.releaseForOwner('WORKFLOW', id, 'WORKFLOW_DELETED');
        } catch (err) {
          logger.warn({ event: 'delete-instance-scope-release-failed', instanceId: id, err }, 'release root scope failed');
        }
      }
      // 删除流程下全部会话（停止 ACP 会话、清理 worktree 与消息记录）
      const sessions = await Session.find({ workflowInstanceId: id }).select('_id').lean();
      for (const session of sessions) {
        try {
          await sessionService.delete(session._id.toString(), userId, { skipAckWait: true });
        } catch (err) {
          logger.error(
            { event: 'delete-instance-session-failed', instanceName: instance.name, sessionId: String(session._id), err },
            'delete instance session failed',
          );
        }
      }
      // 清理工作流 Worktree（如果存在）
      if (instance.workflowWorktreePath) {
        try {
          // 查询工作区路径作为 repoPath
          const directoryQuery = { _id: instance.workingDirectoryId ?? instance.workspaceId };
          const workspace = (((await WorkingDirectory.findOne(directoryQuery).lean()) ??
            (await legacyFindOneWorkingDirectory(directoryQuery as Record<string, unknown>))) as { path?: string } | null);
          if (!workspace) {
            // 所属工作区已删除：无法推导 repoPath，记录并标记待回收（不静默丢弃）
            logger.warn(
              { event: 'delete-instance-workspace-missing', instanceName: instance.name, workspaceId: String(instance.workspaceId) },
              'delete instance worktree skipped: controller workspace missing',
            );
            await WorkflowInstance.updateOne({ _id: id }, { $set: { worktreeCleanupFailed: true } });
          } else {
            await this.removeWorkflowWorktree(
              instance.controllerId.toString(),
              String(workspace.path),
              instance.workflowWorktreePath,
              instance.workflowWorktreeBranch ?? undefined,
            );
          }
        } catch (err) {
          logger.error(
            { event: 'delete-instance-worktree-failed', instanceName: instance.name, err },
            'delete instance worktree failed',
          );
          // 标记清理失败，便于后续孤儿 Worktree 回收
          await WorkflowInstance.updateOne(
            { _id: id },
            { $set: { worktreeCleanupFailed: true } },
          );
        }
      }
      return true;
    });
  }

  /** 清理工作流 Worktree（零行为抽取到 workflow-worktree.ts） */
  private async removeWorkflowWorktree(
    controllerId: string,
    repoPath: string,
    worktreePath: string,
    worktreeBranch?: string,
  ): Promise<void> {
    return removeWorkflowWorktreeHelper(controllerId, repoPath, worktreePath, worktreeBranch);
  }
}

export const workflowInstanceService = new WorkflowInstanceService();

/** 追加提示词归一化：兼容 Mongoose Map / lean 普通对象 / null */
function normalizeAdditionalPrompts(raw: unknown): Map<string, string> {
  const result = new Map<string, string>();
  if (!raw) return result;
  if (raw instanceof Map) {
    for (const [key, value] of raw.entries()) {
      if (typeof value === 'string') result.set(key, value);
    }
    return result;
  }
  if (typeof raw === 'object') {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof value === 'string') result.set(key, value);
    }
  }
  return result;
}
