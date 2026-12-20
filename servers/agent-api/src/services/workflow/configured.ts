import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import type { WorkflowIsolationPreference } from '../../models/configured-workflow.js';
import { actorFilter, actorOrBuiltinFilter, assertWorkspaceWritable, getWorkspaceContext } from '../workspace-context.js';
import { WorkflowTemplate } from '../../models/workflow-template.js';
import type { WorkflowNodeSessionBehavior } from '../../models/workflow-template.js';
import { Controller } from '../../models/controller.js';
import { workingDirectoryService } from '../working-directory.js';
import { validateTemplateGraph, assertAiOwned, type WorkflowCreatedBy } from './template.js';
import { getAvailableServerTypes } from './capability.js';
import { normalizeNodeSessionBehavior } from './node-config.js';
import { decodeSessionCursor } from '../session.js';

/**
 * 项目（仓库）工作流模板支持的控制器类型（需求 #613）：
 * 云容器与本地控制器统一开放；`type=github` 等其它类型继续拒绝。
 */
export const REPO_WORKFLOW_SUPPORTED_CONTROLLER_TYPES = new Set(['cloud', 'local']);
/** 拒绝文案单一来源（契约错误表 / 测试 / 领域模型逐字同步，D7）。 */
export const REPO_WORKFLOW_UNSUPPORTED_CONTROLLER =
  'repo workflow only supports cloud host or local controller';

export interface AgentNodeConfigInput {
  acpServerType: string;
  modeId?: string | null;
  modelId?: string | null;
  initNewWorktree: boolean;
}

/** 已配置工作流节点入参（全量节点字段，与模板节点同构 + agentConfig） */
export interface ConfiguredWorkflowNodeInput {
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
  agentConfig?: AgentNodeConfigInput | null;
  sortOrder?: number | null;
}

export interface ConfigureWorkflowInput {
  name: string;
  controllerId: string;
  nodes: ConfiguredWorkflowNodeInput[];
  /** 优先执行模式（可选）：创建缺省 SUB_WORKER_PREFERRED；更新缺省/null 保持原值 */
  preferredIsolationMode?: WorkflowIsolationPreference | null;
}

/** 从项目（仓库）模板配置工作流入参 */
export interface ConfigureRepoWorkflowInput {
  workingDirectoryId?: string;
  /** @deprecated 兼容别名 */
  workspaceId?: string;
  fileName: string;
  name: string;
  nodes: ConfiguredWorkflowNodeInput[];
  /** 优先执行模式（可选）：创建缺省 SUB_WORKER_PREFERRED */
  preferredIsolationMode?: WorkflowIsolationPreference | null;
}

const DEFAULT_WORKFLOW_ISOLATION_PREFERENCE: WorkflowIsolationPreference = 'SUB_WORKER_PREFERRED';

function resolveCreateIsolationPreference(
  raw: WorkflowIsolationPreference | null | undefined,
): WorkflowIsolationPreference {
  return raw ?? DEFAULT_WORKFLOW_ISOLATION_PREFERENCE;
}

export interface ConfiguredWorkflowCreationMeta {
  createdBy?: WorkflowCreatedBy;
  createdBySessionId?: string | null;
}

/** 模板/已配置工作流节点的最小结构（供纯函数使用，兼容 lean 文档） */
interface SourceNodeLike {
  nodeKey: string;
  type: string;
  name: string;
  description?: string | null;
  stage: string;
  prompts?: string[] | null;
  artifactTitles?: string[] | null;
  dependsOn?: string[] | null;
  requiresWorktree: boolean;
  sortOrder?: number | null;
  linkUpstreamPullRequest?: boolean | null;
  reworkSessionBehavior?: WorkflowNodeSessionBehavior | null;
  reworkCompactOriginalContext?: boolean | null;
  resumeSessionBehavior?: WorkflowNodeSessionBehavior | null;
  resumeCompactOriginalContext?: boolean | null;
}

interface TemplateLike {
  _id?: { toString(): string } | string;
  version?: number;
  nodes: SourceNodeLike[];
}

/**
 * 从模板生成快照副本（纯函数）：深拷贝 nodes，按 nodeKey 合入 agentConfig，
 * 记录 sourceTemplateId / sourceTemplateVersion（仅展示用，无强关联）。
 */
export function copyFromTemplate(template: TemplateLike, input: ConfigureWorkflowInput) {
  const configByKey = new Map(input.nodes.map((n) => [n.nodeKey, n.agentConfig ?? null]));
  const inputByKey = new Map(input.nodes.map((n) => [n.nodeKey, n]));
  return {
    // 统一名称归一（与实例改名/项目模板同口径：trim 后 1~64）
    name: normalizeWorkflowName(input.name),
    controllerId: input.controllerId,
    sourceTemplateId: template._id?.toString(),
    sourceTemplateVersion: template.version,
    nodes: template.nodes.map((node) => {
      const override = inputByKey.get(node.nodeKey);
      return {
        nodeKey: node.nodeKey,
        type: node.type,
        // 可编辑标量字段：input 显式提供时覆盖模板，缺省沿用模板（图结构 nodeKey/dependsOn 以模板为准）
        name:
          override?.name !== undefined
            ? normalizeNodeNameForOverride(override.name, node.nodeKey)
            : node.name,
        description:
          override?.description !== undefined ? override.description : (node.description ?? null),
        stage: override?.stage !== undefined ? override.stage : node.stage,
        prompts:
          override?.prompts !== undefined
            ? (override.prompts ? [...override.prompts] : null)
            : (node.prompts ? [...node.prompts] : null),
        artifactTitles:
          override?.artifactTitles !== undefined
            ? (override.artifactTitles ? [...override.artifactTitles] : null)
            : (node.artifactTitles ? [...node.artifactTitles] : null),
        dependsOn: [...(node.dependsOn ?? [])],
        requiresWorktree: override?.requiresWorktree ?? node.requiresWorktree,
        // 展示排序：input 优先，其次模板（保留 sortOrder，避免复制后顺序丢失）
        sortOrder:
          override?.sortOrder !== undefined
            ? (override.sortOrder ?? undefined)
            : (node.sortOrder ?? undefined),
        // 仅 HUMAN 可联动；input 同 nodeKey 覆盖模板值，缺省回落模板值
        linkUpstreamPullRequest:
          node.type === 'HUMAN'
            ? (override?.linkUpstreamPullRequest ?? node.linkUpstreamPullRequest ?? false)
            : false,
        // 会话行为：input 覆盖模板值，缺省按类型归一（HUMAN/FLAG 恒 null）
        ...normalizeNodeSessionBehavior({
          type: node.type,
          reworkSessionBehavior: override?.reworkSessionBehavior ?? node.reworkSessionBehavior,
          reworkCompactOriginalContext:
            override?.reworkCompactOriginalContext ?? node.reworkCompactOriginalContext,
          resumeSessionBehavior: override?.resumeSessionBehavior ?? node.resumeSessionBehavior,
          resumeCompactOriginalContext:
            override?.resumeCompactOriginalContext ?? node.resumeCompactOriginalContext,
        }),
        agentConfig: configByKey.get(node.nodeKey) ? { ...configByKey.get(node.nodeKey)! } : null,
      };
    }),
  };
}

/**
 * 校验配置/实例化输入中的 Agent 配置（纯函数）：
 * 遍历节点图，所有 AI 节点必须有完整 agentConfig（acpServerType），
 * 且 acpServerType 必须在控制器 capabilities 可用列表内（modeId/modelId 允许为空）。
 */
export function validateAgentConfigs(
  nodes: SourceNodeLike[],
  availableServerTypes: string[],
): void {
  for (const node of nodes) {
    if (node.type !== 'AI') continue;
    const config = (node as { agentConfig?: AgentNodeConfigInput | null }).agentConfig;
    if (!config || !config.acpServerType) {
      throw new Error(`AI 节点「${node.name}」（${node.nodeKey}）缺少 Agent 配置（agentConfig.acpServerType）`);
    }
    if (!availableServerTypes.includes(config.acpServerType)) {
      throw new Error(
        `AI 节点「${node.name}」（${node.nodeKey}）的 acpServerType「${config.acpServerType}」` +
          `不在该控制器可用列表内：${availableServerTypes.join('、') || '（空）'}`,
      );
    }
  }
}

const REPO_TEMPLATE_SOURCE_PREFIX = '.zag/workflow/templates/';
const WORKFLOW_NAME_MAX_LENGTH = 64;

/**
 * 项目模板文件名归一校验（纯文件名，防路径穿越）：
 * trim 后非空、以 `.json` 结尾、不含分隔符 / `..` / NUL。
 */
export function normalizeRepoFileName(raw: string): string {
  const fileName = typeof raw === 'string' ? raw.trim() : '';
  if (
    !fileName ||
    !fileName.endsWith('.json') ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('..') ||
    fileName.includes('\0')
  ) {
    throw new Error('invalid template file name');
  }
  return fileName;
}

/** 工作流名称归一（与实例改名同口径：trim 后 1~64） */
function normalizeWorkflowName(raw: string): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > WORKFLOW_NAME_MAX_LENGTH) {
    throw new Error('invalid workflow name');
  }
  return name;
}

/** 节点名称归一（configure 覆盖入口与 updateNode 同口径：trim 后 1~64） */
function normalizeNodeNameForOverride(raw: unknown, nodeKey: string): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > WORKFLOW_NAME_MAX_LENGTH) {
    throw new Error(`invalid node name: ${nodeKey}`);
  }
  return name;
}

class ConfiguredWorkflowService {
  async listForUser(
    userId: string,
    controllerId?: string,
    options: { limit?: number; cursor?: string } = {},
  ) {
    const filter: Record<string, unknown> = { ...actorFilter(userId) };
    if (controllerId) filter.controllerId = controllerId;
    // 稳定分页：createdAt 倒序 + _id 倒序；cursor = base64(createdAtISO|id)（与 Session 同格式）
    const cursor = options.cursor ? decodeSessionCursor(options.cursor) : null;
    if (cursor) {
      filter.$and = [
        ...((filter.$and as unknown[]) ?? []),
        {
          $or: [
            { createdAt: { $lt: cursor.createdAt } },
            { createdAt: cursor.createdAt, _id: { $lt: cursor.id } },
          ],
        },
      ];
    }
    const query = ConfiguredWorkflow.find(filter).sort({ createdAt: -1, _id: -1 });
    if (options.limit !== undefined) query.limit(options.limit);
    return query.lean();
  }

  async findById(id: string, userId: string) {
    return ConfiguredWorkflow.findOne({ _id: id, ...actorFilter(userId) }).lean();
  }

  /** 从模板复制生成已配置工作流（快照副本） */
  async configure(
    userId: string,
    templateId: string,
    input: ConfigureWorkflowInput,
    meta?: ConfiguredWorkflowCreationMeta,
  ) {
    assertWorkspaceWritable(getWorkspaceContext());
    const template = await WorkflowTemplate.findOne({
      _id: templateId,
      ...actorOrBuiltinFilter(userId),
    }).lean();
    if (!template) {
      throw new Error('工作流模板不存在或无权限');
    }
    const availableServerTypes = await getAvailableServerTypes(input.controllerId, userId);
    const snapshot = copyFromTemplate(template, input);
    // 完整图校验：覆盖入口会采纳 input 的 prompts/artifactTitles/name/requiresWorktree，
    // 必须与 updateWorkflowNode/实例化同口径，禁止落库非法节点快照。
    validateTemplateGraph(snapshot.nodes as never);
    // 校验模板节点图的 agentConfig 完整性 + capabilities
    validateAgentConfigs(snapshot.nodes as unknown as SourceNodeLike[], availableServerTypes);
    const workspaceFields = this.currentWorkspaceFields();
    return ConfiguredWorkflow.create({
      userId,
      ...workspaceFields,
      controllerId: input.controllerId,
      name: snapshot.name,
      sourceTemplateId: template._id,
      sourceTemplateVersion: snapshot.sourceTemplateVersion,
      preferredIsolationMode: resolveCreateIsolationPreference(input.preferredIsolationMode),
      nodes: snapshot.nodes,
      createdBy: meta?.createdBy ?? 'HUMAN',
      createdBySessionId: meta?.createdBySessionId ?? undefined,
    });
  }

  /** 更新已配置工作流：接受全量节点图（完整图校验），nodeKey 集合可变；实例保有自身快照不受影响 */
  async update(userId: string, id: string, input: ConfigureWorkflowInput, meta?: ConfiguredWorkflowCreationMeta) {
    assertWorkspaceWritable(getWorkspaceContext());
    const workflow = await ConfiguredWorkflow.findOne({ _id: id, ...actorFilter(userId) });
    if (!workflow) {
      throw new Error('已配置工作流不存在或无权限');
    }

    // REPO 来源控制器绑定不可变：早于能力探测与任何写入，拒绝且零副作用
    if (
      workflow.sourceKind === 'REPO' &&
      String(workflow.controllerId) !== String(input.controllerId)
    ) {
      throw new Error('repo workflow controller cannot be changed');
    }

    const name = normalizeWorkflowName(input.name);

    const availableServerTypes = await getAvailableServerTypes(input.controllerId, userId);
    const fullNodes = this.normalizeConfiguredNodes(input.nodes);
    // 完整图校验 + agentConfig 校验（与模板一致）
    validateTemplateGraph(fullNodes as never);
    validateAgentConfigs(fullNodes as unknown as SourceNodeLike[], availableServerTypes);

    workflow.name = name;
    workflow.controllerId = input.controllerId as never;
    workflow.nodes = fullNodes as never;
    // 偏好仅在显式提供时覆盖；缺省/null 保持原值（避免旧客户端误重置）
    if (input.preferredIsolationMode !== undefined && input.preferredIsolationMode !== null) {
      workflow.preferredIsolationMode = input.preferredIsolationMode as never;
    }
    if (meta?.createdBy) workflow.createdBy = meta.createdBy as never;
    if (meta?.createdBySessionId) workflow.createdBySessionId = meta.createdBySessionId as never;
    await workflow.save();
    return workflow;
  }

  /**
   * 删除已配置工作流。
   * 快照模型下实例自包含，删除配置不影响任何实例，不再校验活跃实例引用。
   */
  async delete(userId: string, id: string, opts?: { requireAiOwned?: boolean }): Promise<boolean> {
    const workflow = await ConfiguredWorkflow.findOne({ _id: id, ...actorFilter(userId) });
    if (!workflow) {
      throw new Error('已配置工作流不存在或无权限');
    }
    if (opts?.requireAiOwned) {
      assertAiOwned(workflow as { createdBy?: string | null }, '已配置工作流');
    }
    await workflow.deleteOne();
    return true;
  }

  /** 显式落当前请求工作区/租户（插件兜底之外的第二道保证，防后台链路漏写）。 */
  private currentWorkspaceFields(): Record<string, string> {
    const context = getWorkspaceContext();
    if (!context) return {};
    return { resourceWorkspaceId: context.id, tenantId: context.tenantId };
  }

  /** 将输入节点归一化为完整节点结构（补默认值，供图校验与落库） */
  private normalizeConfiguredNodes(nodes: ConfiguredWorkflowNodeInput[]) {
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
   * 直接从完整节点图创建已配置工作流（工作流管理工具集用，无来源模板）。
   * 与 configure（模板复制）共用图校验与 agentConfig 校验；创建记录 AI 归属。
   */
  async configureFromContent(
    userId: string,
    input: ConfigureWorkflowInput,
    meta?: ConfiguredWorkflowCreationMeta,
  ) {
    assertWorkspaceWritable(getWorkspaceContext());
    const availableServerTypes = await getAvailableServerTypes(input.controllerId, userId);
    const fullNodes = this.normalizeConfiguredNodes(input.nodes);
    validateTemplateGraph(fullNodes as never);
    validateAgentConfigs(fullNodes as unknown as SourceNodeLike[], availableServerTypes);
    const workspaceFields = this.currentWorkspaceFields();
    return ConfiguredWorkflow.create({
      userId,
      ...workspaceFields,
      controllerId: input.controllerId,
      name: input.name,
      sourceTemplateId: undefined,
      sourceTemplateVersion: undefined,
      preferredIsolationMode: resolveCreateIsolationPreference(input.preferredIsolationMode),
      nodes: fullNodes,
      createdBy: meta?.createdBy ?? 'HUMAN',
      createdBySessionId: meta?.createdBySessionId ?? undefined,
    });
  }

  /**
   * 从项目（仓库）模板配置工作流（快照语义）：
   * 工作区可见性 → controllerId 推导 → 仅 cloud / local → 文件名/名称归一 →
   * 全量图校验 + agentConfig 校验（与 configureFromContent 完全一致）→ 落库 sourceKind=REPO。
   * 服务端不回读仓库文件二次校验（模板后续变更不影响本副本）。
   */
  async configureFromRepo(userId: string, input: ConfigureRepoWorkflowInput) {
    assertWorkspaceWritable(getWorkspaceContext());
    const workingDirectoryId = input.workingDirectoryId ?? input.workspaceId;
    if (!workingDirectoryId) {
      throw new Error('Working directory not found');
    }
    const workspace = await workingDirectoryService.findById(workingDirectoryId, userId);
    if (!workspace) {
      throw new Error('Working directory not found');
    }

    const controllerId = String(workspace.controllerId);
    const controller = await Controller.findOne({
      _id: controllerId,
      ...actorFilter(userId),
    }).lean();
    if (!controller || !REPO_WORKFLOW_SUPPORTED_CONTROLLER_TYPES.has(String(controller.type))) {
      throw new Error(REPO_WORKFLOW_UNSUPPORTED_CONTROLLER);
    }

    const fileName = normalizeRepoFileName(input.fileName);
    const name = normalizeWorkflowName(input.name);

    const availableServerTypes = await getAvailableServerTypes(controllerId, userId);
    const fullNodes = this.normalizeConfiguredNodes(input.nodes);
    validateTemplateGraph(fullNodes as never);
    validateAgentConfigs(fullNodes as unknown as SourceNodeLike[], availableServerTypes);

    const workspaceFields = this.currentWorkspaceFields();
    return ConfiguredWorkflow.create({
      userId,
      ...workspaceFields,
      controllerId,
      name,
      sourceTemplateId: undefined,
      sourceTemplateVersion: undefined,
      sourceKind: 'REPO',
      sourceRepoPath: `${REPO_TEMPLATE_SOURCE_PREFIX}${fileName}`,
      sourceWorkingDirectoryId: workingDirectoryId,
      sourceWorkspaceId: workingDirectoryId,
      preferredIsolationMode: resolveCreateIsolationPreference(input.preferredIsolationMode),
      nodes: fullNodes,
      createdBy: 'HUMAN',
    });
  }

  /** 级联删除某控制器下项目来源（REPO）的已配置工作流；PLATFORM 来源零影响。返回删除数。 */
  async deleteRepoScopedByController(controllerId: string): Promise<number> {
    const result = await ConfiguredWorkflow.deleteMany({ controllerId, sourceKind: 'REPO' });
    return Number((result as { deletedCount?: number }).deletedCount ?? 0);
  }
}

export const configuredWorkflowService = new ConfiguredWorkflowService();
