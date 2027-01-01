import mongoose from 'mongoose';
import { GraphQLError } from 'graphql';
import { Controller } from '../../models/controller.js';
import { CloudHost } from '../../models/cloud-host.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { legacyFindOneWorkingDirectory } from '../working-directory-compat.js';
import {
  actorFilter,
  assertWorkspaceWritable,
  getWorkspaceContext,
} from '../workspace-context.js';
import {
  githubTrackerService,
  validatePositiveNumber,
  validateRepoFullName,
} from '../github-tracker-service.js';
import {
  GitHubTrackerError,
  isGitHubTrackerError,
} from '../github-tracker-errors.js';
import {
  truncateUtf8HeadWithMarker,
  type RepoIssueDetailData,
} from '../github-tracker-types.js';
import { workflowInstanceService, normalizeWorkflowName, type InstantiateNodeInput } from './instance.js';
import { buildIssueNodeInput, buildTriggerInstanceName } from './issues-prompts.js';
import type { ConfiguredWorkflowNodeInput } from './configured.js';
import { logger as rootLogger } from '../../observability/logger.js';

const logger = rootLogger.child({ component: 'workflow-from-issue' });

export const ISSUE_PREFILL_BODY_MAX_BYTES = 64_000;
export const ISSUE_PREFILL_BODY_TRUNCATED_MARKER = '…（Issue 正文已截断）';

export interface CreateWorkflowFromIssueInput {
  repoFullName: string;
  issueNumber: number;
  source: 'CONFIGURED' | 'TEMPLATE' | 'BLANK';
  configuredWorkflowId?: string | null;
  templateId?: string | null;
  controllerId: string;
  workingDirectoryId: string;
  name?: string | null;
  nodes: ConfiguredWorkflowNodeInput[];
  createWorkflowWorktree?: boolean | null;
  isolationMode?: 'SUB_WORKER' | 'SHARED' | null;
}

export interface IssuePrefillSource {
  repoFullName: string;
  issueNumber: number;
  issueTitle: string;
  issueUrl?: string | null;
  issueAuthor?: string | null;
  issueBody?: string | null;
}

/** Issue 标题派生默认实例名（复用 Issue #947 规则，不追加省略号）。 */
export function resolveIssueWorkflowName(
  repoFullName: string,
  issueNumber: number,
  issueTitle: string,
): string {
  return buildTriggerInstanceName(repoFullName, issueNumber, issueTitle);
}

/** 构造首 HUMAN 节点 Issue 预填文本：正文按 UTF-8 字节上限 64,000 截断后复用 buildIssueNodeInput 格式。 */
export function buildIssuePrefillInput(source: IssuePrefillSource): string {
  const body = truncateUtf8HeadWithMarker(
    source.issueBody ?? '',
    ISSUE_PREFILL_BODY_MAX_BYTES,
    ISSUE_PREFILL_BODY_TRUNCATED_MARKER,
  );
  return buildIssueNodeInput({
    repoFullName: source.repoFullName,
    issueNumber: source.issueNumber,
    issueTitle: source.issueTitle,
    issueUrl: source.issueUrl,
    issueAuthor: source.issueAuthor,
    issueBody: body,
  });
}

function invalidInput(message = 'invalid input'): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
}

class WorkflowFromIssueService {
  async createWorkflowFromIssue(userId: string, input: CreateWorkflowFromIssueInput) {
    const startedAt = Date.now();
    const workspaceContext = getWorkspaceContext();
    const logBase: Record<string, unknown> = {
      userId,
      tenantId: workspaceContext?.tenantId ?? null,
      workspaceId: workspaceContext?.id ?? null,
    };
    let repoFullName: string | undefined;
    let issueNumber: number | undefined;
    let controllerId: string | undefined;
    let workingDirectoryId: string | undefined;
    let source: CreateWorkflowFromIssueInput['source'] | undefined = input?.source;

    try {
      // (1) 写权限：只读全局工作区（developer）在任何预检/外部请求/写入前拒绝
      assertWorkspaceWritable(workspaceContext);

      // (2) 入参归一与显式名称校验（name == null 此阶段不派生）
      if (!input || typeof input !== 'object') throw invalidInput();
      repoFullName = validateRepoFullName(input.repoFullName);
      issueNumber = validatePositiveNumber(input.issueNumber, 'issueNumber');
      controllerId = typeof input.controllerId === 'string' ? input.controllerId.trim() : '';
      workingDirectoryId =
        typeof input.workingDirectoryId === 'string' ? input.workingDirectoryId.trim() : '';
      if (!controllerId || !workingDirectoryId) {
        throw invalidInput('controllerId and workingDirectoryId are required');
      }
      source = input.source;
      if (source !== 'CONFIGURED' && source !== 'TEMPLATE' && source !== 'BLANK') {
        throw invalidInput();
      }
      if (source === 'CONFIGURED' && !input.configuredWorkflowId) {
        throw new Error('来源为已配置工作流时必须提供 configuredWorkflowId');
      }
      if (source === 'TEMPLATE' && !input.templateId) {
        throw new Error('来源为模板时必须提供 templateId');
      }
      let normalizedName: string | null = null;
      if (input.name !== null && input.name !== undefined) {
        normalizedName = normalizeWorkflowName(input.name);
      }

      // (3) 控制器/工作目录/来源前置校验（先于 Issue 读取；不依赖能力缓存）
      if (!mongoose.isValidObjectId(controllerId)) {
        throw new GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline');
      }
      const controller = (await Controller.findOne({
        _id: controllerId,
        ...actorFilter(userId),
      }).lean()) as { status?: string; type?: string } | null;
      if (!controller || controller.status !== 'online') {
        throw new GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline');
      }
      if (controller.type === 'cloud') {
        const cloudHost = (await CloudHost.findOne({
          controllerId,
          ...actorFilter(userId),
          deletedAt: null,
        }).lean()) as { status?: string } | null;
        if (!cloudHost || cloudHost.status !== 'RUNNING') {
          throw new GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline');
        }
      }

      if (!mongoose.isValidObjectId(workingDirectoryId)) {
        throw new Error('工作目录不存在、无权限或不属于该控制器');
      }
      const directoryQuery = workspaceContext
        ? { _id: workingDirectoryId, controllerId }
        : { _id: workingDirectoryId, userId, controllerId };
      const directory = (await WorkingDirectory.findOne(directoryQuery).lean()) ??
        (await legacyFindOneWorkingDirectory(directoryQuery));
      if (!directory || (directory as { isEnabled?: unknown }).isEnabled === false) {
        throw new Error('工作目录不存在、无权限或不属于该控制器');
      }

      if (source === 'CONFIGURED') {
        const configuredWorkflowId = input.configuredWorkflowId!;
        if (!mongoose.isValidObjectId(configuredWorkflowId)) {
          throw new Error('已配置工作流不存在或无权限');
        }
        const configured = await ConfiguredWorkflow.findOne({
          _id: configuredWorkflowId,
          ...actorFilter(userId),
        }).lean();
        if (!configured) {
          throw new Error('已配置工作流不存在或无权限');
        }
      }

      // (4) Issue 只读读取（授权先于缓存，复用 Tracker 通道与错误归一）
      const detail = (await githubTrackerService.repoIssueDetail(userId, {
        repoFullName,
        number: issueNumber,
        controllerId,
        workingDirectoryId,
      })) as RepoIssueDetailData;

      // (5) 默认名称派生与预填构造
      const name =
        normalizedName ?? resolveIssueWorkflowName(repoFullName, issueNumber, detail.issue.title);
      const prefill = buildIssuePrefillInput({
        repoFullName: detail.repoFullName,
        issueNumber: detail.issue.number,
        issueTitle: detail.issue.title,
        issueUrl: detail.issue.url,
        issueAuthor: detail.issue.authorLogin,
        issueBody: detail.body,
      });

      // (6) 实例化（内部第二道防线；creationOrigin=USER、不写触发/联动、不传 workspaceId 别名）
      const instance = await workflowInstanceService.instantiate(userId, {
        source,
        configuredWorkflowId: source === 'CONFIGURED' ? input.configuredWorkflowId ?? null : null,
        templateId: source === 'TEMPLATE' ? input.templateId ?? null : null,
        controllerId,
        workingDirectoryId,
        name,
        nodes: input.nodes as unknown as InstantiateNodeInput[],
        createWorkflowWorktree: input.createWorkflowWorktree ?? false,
        isolationMode: input.isolationMode ?? null,
        creationOrigin: 'USER',
        callerSessionId: null,
        firstHumanPrefilledInput: prefill,
      });

      // (7) 成功日志（安全字段，不含 Issue 标题/正文/评论/token/请求头/上游响应）
      logger.info(
        {
          ...logBase,
          event: 'workflow.from_issue.created',
          workflowInstanceId: String((instance as { _id?: unknown; id?: unknown })._id ?? (instance as { id?: unknown }).id ?? ''),
          controllerId,
          workingDirectoryId,
          repoFullName,
          issueNumber,
          source,
          prefilledBytes: Buffer.byteLength(prefill, 'utf8'),
          durationMs: Date.now() - startedAt,
        },
        'workflow created from issue',
      );
      return instance;
    } catch (err) {
      const code = isGitHubTrackerError(err)
        ? err.code
        : err instanceof GraphQLError && typeof err.extensions?.code === 'string'
          ? err.extensions.code
          : err instanceof Error && err.message === 'invalid workflow name'
            ? 'invalid workflow name'
            : 'WORKFLOW_FROM_ISSUE_FAILED';
      logger.warn(
        {
          ...logBase,
          event: 'workflow.from_issue.failed',
          controllerId: controllerId ?? null,
          workingDirectoryId: workingDirectoryId ?? null,
          repoFullName: repoFullName ?? null,
          issueNumber: issueNumber ?? null,
          source: source ?? null,
          code,
          err,
          durationMs: Date.now() - startedAt,
        },
        'workflow creation from issue failed',
      );
      throw err;
    }
  }
}

export const workflowFromIssueService = new WorkflowFromIssueService();
