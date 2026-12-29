import mongoose from 'mongoose';
import { config } from '../../config/index.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { withSpan } from '../../observability/trace.js';
import { CloudHostIssuesLinkage } from '../../models/cloud-host-issues-linkage.js';
import { CloudHostSetupOperation } from '../../models/cloud-host-setup-operation.js';
import { ConfiguredWorkflow } from '../../models/configured-workflow.js';
import { Controller } from '../../models/controller.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import { legacyFindOneWorkingDirectory } from '../working-directory-compat.js';
import { GitHubAccount } from '../../models/github-account.js';
import { IssueWorkflowTrigger } from '../../models/issue-workflow-trigger.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Workspace } from '../../models/workspace.js';
import { cloudHostGithubService } from '../cloud-host-github-service.js';
import { cloudHostService } from '../cloud-host-service.js';
import { sanitizeOperationError } from '../cloud-host-workload-service.js';
import {
  commitSettingsService,
  type ResolvedWorktreeCommitter,
} from '../commit-settings-service.js';
import { workingDirectoryService } from '../working-directory.js';
import { githubService } from '../github.js';
import { KeyedMutex } from '../keyed-mutex.js';
import { actorFilter, runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';
import { workspaceService } from '../workspace-service.js';
import { normalizeWorkspacePrefix, resolveClonePath } from '../workspace-path.js';
import { resolveWorkingDirectoryDefaultBranch } from '../working-directory-default-branch.js';
import type { IssuesEventPayload } from './github-issues-webhook-payload.js';
import { workflowInstanceService, type InstantiateNodeInput } from './instance.js';
import {
  buildIssueNodeInput,
  buildIssueTriggerComment,
  buildTriggerInstanceName,
} from './issues-prompts.js';

const logger = rootLogger.child({ component: 'issues-event-handler' });

type Doc = Record<string, unknown>;

export type IssuesIgnoreReason =
  | 'REPO_NOT_ENABLED'
  | 'NO_MATCHING_LINKAGE'
  | 'ALREADY_TRIGGERED'
  | 'CLOUD_HOST_NOT_RUNNING'
  | 'HANDLER_FAILED';

export interface IssuesEventResult {
  controllerId?: string;
  linkageId?: string;
  labelName?: string;
  action: 'CREATE_TRIGGER' | null;
  reason?: IssuesIgnoreReason;
}

export interface IssuesHandleResponse {
  handled: boolean;
  reason?: string;
  results: IssuesEventResult[];
}

const POLL_INTERVAL_MS = 1000;
const PENDING_STATUSES = new Set([
  'PENDING_WORKSPACE',
  'PENDING_INSTANTIATE',
  'PENDING_HUMAN_NODE',
]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 触发人（GitHub `sender`）→ 平台成员：按 `GitHubAccount.githubUserId` 匹配。
 * 未绑定/查询失败 → null（不阻断触发记录创建）；只做归属留档，不做鉴权。
 */
async function resolveTriggerUserId(
  sender?: { id: number; login: string },
): Promise<mongoose.Types.ObjectId | null> {
  if (!sender) return null;
  try {
    const account = (await GitHubAccount.findOne({ githubUserId: sender.id }).lean()) as {
      userId?: unknown;
    } | null;
    const userId = account?.userId;
    if (!userId || !mongoose.isValidObjectId(userId)) return null;
    return new mongoose.Types.ObjectId(String(userId));
  } catch (err) {
    logger.warn({ event: 'resolve-trigger-user-failed', err }, 'resolve trigger user failed');
    return null;
  }
}

/**
 * issues 事件入口：仓库反查候选配置 → 标签命中 → 逐配置插入触发记录（唯一索引即幂等闸）
 * → 异步推进状态机（webhook 不等待全链路）。
 */
export async function handleIssuesEvent(event: IssuesEventPayload): Promise<IssuesHandleResponse> {
  return withSpan(
    'issues-event handle',
    {
      'issues.repo': event.repoFullName,
      'issues.number': event.issueNumber,
      action: (event as { action?: string }).action ?? null,
    },
    () => handleIssuesEventInner(event),
  );
}

async function handleIssuesEventInner(event: IssuesEventPayload): Promise<IssuesHandleResponse> {
  const repoMatcher = new RegExp(`^${escapeRegExp(event.repoFullName)}$`, 'i');
  const candidates = (await CloudHostIssuesLinkage.find({
    repoFullNames: { $in: [repoMatcher] },
  }).lean()) as unknown as Doc[];

  if (candidates.length === 0) {
    return { handled: false, reason: 'REPO_NOT_ENABLED', results: [] };
  }

  const labels = new Set(event.labels.map((label) => label.toLowerCase()));
  const matched = candidates.filter((row) =>
    labels.has(String(row.labelNameLower ?? row.labelName ?? '').toLowerCase()),
  );
  if (matched.length === 0) {
    return { handled: false, reason: 'NO_MATCHING_LINKAGE', results: [] };
  }

  const results: IssuesEventResult[] = [];
  // 触发人快照（sender = 加触发标签者）：一次解析，逐配置复用
  const triggerUserId = await resolveTriggerUserId(event.sender);
  for (const linkage of matched) {
    const base: IssuesEventResult = {
      controllerId: String(linkage.controllerId),
      linkageId: String(linkage._id),
      labelName: String(linkage.labelName ?? ''),
      action: null,
    };
    try {
      const trigger = await IssueWorkflowTrigger.create({
        userId: linkage.userId as mongoose.Types.ObjectId,
        // 显式继承联动配置的租户：事件入口无 ALS 上下文，省略会被写成 `tenantId = userId`
        tenantId: linkage.tenantId as mongoose.Types.ObjectId,
        controllerId: linkage.controllerId as mongoose.Types.ObjectId,
        // 本地控制器：创建期即复制联动配置绑定的工作目录（云容器准备期再回写）
        workingDirectoryId: (linkage.workingDirectoryId ?? linkage.controllerWorkspaceId)
          ? ((linkage.workingDirectoryId ?? linkage.controllerWorkspaceId) as mongoose.Types.ObjectId)
          : null,
        workspaceId: (linkage.workingDirectoryId ?? linkage.controllerWorkspaceId)
          ? ((linkage.workingDirectoryId ?? linkage.controllerWorkspaceId) as mongoose.Types.ObjectId)
          : null,
        linkageId: linkage._id as mongoose.Types.ObjectId,
        configuredWorkflowId: linkage.configuredWorkflowId as mongoose.Types.ObjectId,
        labelName: String(linkage.labelName ?? ''),
        repoFullName: event.repoFullName,
        issueId: event.issueId,
        issueNumber: event.issueNumber,
        issueTitle: event.title,
        issueUrl: event.issueUrl,
        issueAuthor: event.author ?? null,
        issueBody: event.body ?? null,
        triggerSenderId: event.sender?.id ?? null,
        triggerSenderLogin: event.sender?.login ?? null,
        triggerUserId,
        status: 'PENDING_WORKSPACE',
      });
      results.push({ ...base, action: 'CREATE_TRIGGER' });
      void issuesTriggerRunner.advance(String(trigger._id)).catch((err) => {
        logger.warn({ event: 'advance-failed', err }, 'advance failed');
      });
    } catch (err) {
      if (err && typeof err === 'object' && (err as { code?: number }).code === 11000) {
        results.push({ ...base, reason: 'ALREADY_TRIGGERED' });
      } else {
        logger.warn({ event: 'create-trigger-failed', err }, 'create trigger failed');
        results.push({ ...base, reason: 'HANDLER_FAILED' });
      }
    }
  }

  const handled = results.some((result) => result.action === 'CREATE_TRIGGER');
  return {
    handled,
    ...(handled ? {} : { reason: results[0]?.reason ?? 'NO_MATCHING_LINKAGE' }),
    results,
  };
}

/**
 * 触发状态机推进器：启动扫描 + 1s 定时轮询，单触发记录按 `issues-trigger:{id}` 串行。
 * 工作区初始化按 `issues-setup:{controllerId}` 串行（避免与手工 Git 项目设置互斥）。
 */
export class IssuesTriggerRunner {
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;
  private readonly triggerMutex = new KeyedMutex();
  private readonly setupMutex = new KeyedMutex();
  private readonly pollIntervalMs: number;

  constructor(options: { pollIntervalMs?: number } = {}) {
    this.pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
  }

  start(): void {
    if (this.timer) return;
    void this.scan();
    this.timer = setInterval(() => {
      void this.scan();
    }, this.pollIntervalMs);
    this.timer.unref?.();
    logger.info({ event: 'runner-started' }, 'issues trigger runner started');
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** 扫描未完成触发记录并推进（并发安全：单轮不重叠）。 */
  async scan(): Promise<void> {
    if (this.scanning) return;
    this.scanning = true;
    try {
      const rows = await IssueWorkflowTrigger.find({
        status: { $in: ['PENDING_WORKSPACE', 'PENDING_INSTANTIATE', 'PENDING_HUMAN_NODE'] },
      })
        .sort({ updatedAt: 1 })
        .limit(50)
        .lean();
      await withSpan('issues-trigger.scan', { candidateCount: rows.length }, async () => {
        for (const row of rows) {
          await this.advance(String(row._id)).catch((err) => {
            logger.warn({ event: 'scan-advance-failed', err }, 'scan advance failed');
          });
        }
      });
    } catch (err) {
      logger.warn({ event: 'scan-failed', err }, 'scan failed');
    } finally {
      this.scanning = false;
    }
  }

  /** 推进单条触发记录（幂等可重入；锁内重读）。 */
  async advance(triggerId: string): Promise<void> {
    if (!mongoose.isValidObjectId(triggerId)) return;
    // 预检：避免定时扫描与事件推进在锁上堆积（锁内仍会重读）
    const snapshot = await IssueWorkflowTrigger.findById(triggerId).lean();
    if (!snapshot || !PENDING_STATUSES.has(String(snapshot.status ?? ''))) return;
    await this.triggerMutex.runExclusive(`issues-trigger:${triggerId}`, async () => {
      const trigger = (await IssueWorkflowTrigger.findById(triggerId).lean()) as unknown as Doc | null;
      if (!trigger) return;
      const status = String(trigger.status ?? '');
      if (status === 'COMPLETED' || status === 'FAILED') return;
      const workspace = await this.resolveWorkspace(trigger);
      await runWithWorkspace(workspace, async () => {
        if (status === 'PENDING_WORKSPACE') return this.prepareWorkspace(trigger);
        if (status === 'PENDING_INSTANTIATE') return this.instantiateWorkflow(trigger);
        if (status === 'PENDING_HUMAN_NODE') return this.advanceHumanNode(trigger);
      });
    });
  }

  /**
   * 触发记录所属租户工作区上下文（控制器创建时已落 `workspaceId`）。
   *
   * 事件入口与后台轮询都没有 ALS 上下文；团队租户下若不显式建立，所有带 `userId` 的查询
   * 会被 `tenant-scope` 注入 `tenantId = userId`，导致云容器/工作区/配置工作流全部查不到。
   */
  private async resolveWorkspace(trigger: Doc): Promise<WorkspaceContext | undefined> {
    try {
      const controllerId = trigger.controllerId;
      if (!controllerId || !mongoose.isValidObjectId(controllerId)) return undefined;
      const controller = await Controller.findById(controllerId).select('workspaceId').lean();
      if (controller?.workspaceId) {
        return await workspaceService.systemWorkspaceContext(String(controller.workspaceId));
      }
      // 本地控制器可能未落 resourceWorkspaceId：用联动配置租户的全局工作区兜底（不越权）
      const linkageId = trigger.linkageId;
      if (!linkageId || !mongoose.isValidObjectId(linkageId)) return undefined;
      const linkage = await CloudHostIssuesLinkage.findById(linkageId).select('tenantId').lean();
      if (!linkage?.tenantId) return undefined;
      const global = await Workspace.findOne({
        tenantId: linkage.tenantId,
        type: 'global',
      })
        .select('_id')
        .lean();
      if (!global) return undefined;
      return await workspaceService.systemWorkspaceContext(String(global._id));
    } catch {
      return undefined;
    }
  }

  private async fail(triggerId: unknown, reason: string): Promise<void> {
    await IssueWorkflowTrigger.updateOne(
      { _id: triggerId, status: { $nin: ['COMPLETED', 'FAILED'] } },
      { $set: { status: 'FAILED', failureReason: sanitizeOperationError(reason) } },
    );
  }

  /** PENDING_WORKSPACE：云容器走 RUNNING + 自动 clone；本地直接复用联动配置绑定的已存在工作区。 */
  private async prepareWorkspace(trigger: Doc): Promise<void> {
    const userId = String(trigger.userId);
    const controllerId = String(trigger.controllerId);
    const repoFullName = String(trigger.repoFullName);
    try {
      const controller = await Controller.findById(controllerId).select('type status').lean();
      if (controller?.type === 'local') {
        await this.prepareLocalWorkspace(trigger, controllerId);
        return;
      }
      const host = await cloudHostService.findOwnedRawHostByController(controllerId, userId);
      if (!host || host.status !== 'RUNNING') {
        await this.fail(trigger._id, 'CLOUD_HOST_NOT_RUNNING');
        return;
      }
      await this.prepareCloudHostWorkspace(trigger, { userId, controllerId, repoFullName, host });
    } catch (err) {
      await this.fail(trigger._id, (err as Error).message);
    }
  }

  /**
   * 本地控制器：`status==='online'` + 联动配置的 `controllerWorkspaceId` 存在且属于该控制器
   * → 直接 `markWorkspaceReady`（跳过 setup operation / clone / GitHub 工作负载，不降级）。
   */
  private async prepareLocalWorkspace(trigger: Doc, controllerId: string): Promise<void> {
    const controller = await Controller.findById(controllerId).select('status').lean();
    if (controller?.status !== 'online') {
      await this.fail(trigger._id, 'LOCAL_CONTROLLER_OFFLINE');
      return;
    }
    const linkageId = trigger.linkageId ? String(trigger.linkageId) : '';
    const linkage =
      linkageId && mongoose.isValidObjectId(linkageId)
        ? await CloudHostIssuesLinkage.findById(linkageId).select('workingDirectoryId controllerWorkspaceId').lean()
        : null;
    const linkageWorkingDirectoryId = linkage
      ? (linkage.workingDirectoryId ?? linkage.controllerWorkspaceId)
      : null;
    const workspaceId = linkageWorkingDirectoryId
      ? String(linkageWorkingDirectoryId)
      : (trigger.workingDirectoryId ?? trigger.workspaceId)
        ? String(trigger.workingDirectoryId ?? trigger.workspaceId)
        : '';
    if (!workspaceId || !mongoose.isValidObjectId(workspaceId)) {
      logger.warn(
        {
          event: 'local-workspace-not-ready',
          triggerId: String(trigger._id ?? ''),
          linkageId,
          hasLinkage: Boolean(linkage),
          linkageWorkspaceId: linkageWorkingDirectoryId ? String(linkageWorkingDirectoryId) : null,
          triggerWorkspaceId: (trigger.workingDirectoryId ?? trigger.workspaceId)
            ? String(trigger.workingDirectoryId ?? trigger.workspaceId)
            : null,
        },
        'local workspace id missing',
      );
      await this.fail(trigger._id, 'LOCAL_WORKSPACE_NOT_READY');
      return;
    }
    const wdQuery = { _id: workspaceId, controllerId };
    const workspace = ((await WorkingDirectory.findOne(wdQuery).lean()) ??
      (await legacyFindOneWorkingDirectory(wdQuery as Record<string, unknown>))) as Record<string, unknown> | null;
    if (!workspace) {
      logger.warn(
        {
          event: 'local-workspace-not-found',
          triggerId: String(trigger._id ?? ''),
          workspaceId,
          controllerId,
        },
        'local workspace row not found',
      );
      await this.fail(trigger._id, 'LOCAL_WORKSPACE_NOT_READY');
      return;
    }
    await this.markWorkspaceReady(trigger._id, String(workspace._id));
  }

  /** 云容器：现状口径不变（RUNNING 校验 → 复用已有工作区 → 必要时 setup / clone）。 */
  private async prepareCloudHostWorkspace(
    trigger: Doc,
    ctx: {
      userId: string;
      controllerId: string;
      repoFullName: string;
      host: Record<string, unknown> & { workingDirectoryId?: unknown; workspaceId?: unknown };
    },
  ): Promise<void> {
    const { userId, controllerId, repoFullName, host } = ctx;
    // 云容器已设置过工作目录（Git 项目设置成功后 CAS 回写 `CloudHost.workingDirectoryId`）：
    // 直接复用，不再重复 Git 初始化/设置工作目录，避免把已 clone 的仓库再套一层目录。
    const hostWorkspaceId = (host.workingDirectoryId ?? host.workspaceId)
      ? String(host.workingDirectoryId ?? host.workspaceId)
      : '';
    if (hostWorkspaceId && mongoose.isValidObjectId(hostWorkspaceId)) {
      const readyQuery = { _id: hostWorkspaceId, controllerId };
      const ready = ((await WorkingDirectory.findOne(readyQuery).lean()) ??
        (await legacyFindOneWorkingDirectory(readyQuery as Record<string, unknown>))) as Record<string, unknown> | null;
      if (ready) {
        await this.markWorkspaceReady(trigger._id, String(ready._id));
        return;
      }
    }
    const prefix = await cloudHostService.defaultWorkingDirectory(host);
    const clonePath = resolveClonePath(normalizeWorkspacePrefix(prefix), repoFullName);
    const existing = ((await WorkingDirectory.findOne({ controllerId, path: clonePath }).lean()) ??
      (await legacyFindOneWorkingDirectory({ controllerId, path: clonePath }))) as Record<string, unknown> | null;
    if (existing) {
      await this.markWorkspaceReady(trigger._id, String(existing._id));
      return;
    }
    const workspaceId = await this.setupMutex.runExclusive(
      `issues-setup:${controllerId}`,
      () => this.ensureWorkspaceForRepo(trigger, { userId, controllerId, repoFullName, prefix, clonePath }),
    );
    if (workspaceId) await this.markWorkspaceReady(trigger._id, workspaceId);
  }

  /** 工作区初始化（`issues-setup:{controllerId}` 串行内执行；失败已落库，返回 null）。 */
  private async ensureWorkspaceForRepo(
    trigger: Doc,
    ctx: { userId: string; controllerId: string; repoFullName: string; prefix: string; clonePath: string },
  ): Promise<string | null> {
    const existing = ((await WorkingDirectory.findOne({
      controllerId: ctx.controllerId,
      path: ctx.clonePath,
    }).lean()) ?? (await legacyFindOneWorkingDirectory({ controllerId: ctx.controllerId, path: ctx.clonePath }))) as Record<string, unknown> | null;
    if (existing) return String(existing._id);
    try {
      await this.waitForSetupSlot(ctx.userId, ctx.controllerId);
      const accountId = await githubService.resolveRepoAccount(ctx.userId, ctx.repoFullName);
      return await this.runSetupAndGetWorkspace(trigger, ctx, accountId);
    } catch (err) {
      await this.fail(trigger._id, (err as Error).message);
      return null;
    }
  }

  private async runSetupAndGetWorkspace(
    trigger: Doc,
    ctx: { userId: string; controllerId: string; repoFullName: string; prefix: string; clonePath: string },
    accountId: string,
  ): Promise<string | null> {
    const operation = await cloudHostGithubService.createOperation({
      userId: ctx.userId,
      controllerId: ctx.controllerId,
      accountId,
      repoFullName: ctx.repoFullName,
      targetPath: ctx.prefix,
      createSession: false,
    });
    const operationId = String(operation.id);
    await IssueWorkflowTrigger.updateOne(
      { _id: trigger._id },
      { $set: { setupOperationId: operationId } },
    );
    if (!(await this.waitForOperation(operationId))) {
      const op = await CloudHostSetupOperation.findById(operationId).lean();
      await this.fail(trigger._id, String(op?.error ?? 'workspace setup failed'));
      return null;
    }
    const workspace = await workingDirectoryService.ensureWorkingDirectory(
      ctx.controllerId,
      ctx.userId,
      ctx.clonePath,
    );
    return String(workspace.id);
  }

  /** 轮询 setup 操作终态；stale（`updatedAt` 未推进超过阈值）标记 FAILED 并返回 false。 */
  private async waitForOperation(operationId: string): Promise<boolean> {
    for (;;) {
      const op = await CloudHostSetupOperation.findById(operationId).lean();
      if (!op) return false;
      if (op.status === 'SUCCEEDED') return true;
      if (op.status === 'FAILED') return false;
      const updatedAt = op.updatedAt instanceof Date ? op.updatedAt.getTime() : 0;
      if (Date.now() - updatedAt > config.cloudHostSetupStaleMs) {
        await CloudHostSetupOperation.updateOne(
          { _id: operationId, status: 'RUNNING' },
          { $set: { status: 'FAILED', error: '操作已中断，请重试' } },
        );
        return false;
      }
      await sleep(this.pollIntervalMs);
    }
  }

  /** 等待同云容器手工 Git 项目设置结束（`github-setup:` 互斥拒绝的规避：轮询等待而非失败）。 */
  private async waitForSetupSlot(userId: string, controllerId: string): Promise<void> {
    for (;;) {
      const running = await CloudHostSetupOperation.findOne({
        userId,
        controllerId,
        kind: 'githubSetup',
        status: 'RUNNING',
      }).lean();
      if (!running) return;
      const updatedAt = running.updatedAt instanceof Date ? running.updatedAt.getTime() : 0;
      if (Date.now() - updatedAt > config.cloudHostSetupStaleMs) {
        await CloudHostSetupOperation.updateOne(
          { _id: running._id, status: 'RUNNING' },
          { $set: { status: 'FAILED', error: '操作已中断，请重试' } },
        );
        continue;
      }
      await sleep(this.pollIntervalMs);
    }
  }

  /** PENDING_INSTANTIATE：映射节点图 → 实例化 → 回写实例与首个人类节点。 */
  private async instantiateWorkflow(trigger: Doc): Promise<void> {
    try {
      const userId = String(trigger.userId);
      const controllerId = String(trigger.controllerId);
      const workspaceId = (trigger.workingDirectoryId ?? trigger.workspaceId)
        ? String(trigger.workingDirectoryId ?? trigger.workspaceId)
        : '';
      if (!workspaceId) {
        await this.fail(trigger._id, 'workspace not ready');
        return;
      }
      const configuredWorkflowId = String(trigger.configuredWorkflowId);
      const workflow = await ConfiguredWorkflow.findOne({
        _id: configuredWorkflowId,
        ...actorFilter(userId),
      }).lean();
      if (!workflow) {
        await this.fail(trigger._id, 'workflow not found');
        return;
      }
      const nodes = mapConfiguredNodes(workflow.nodes as never);
      // 联动实例化前强制解析默认分支：失败即 FAILED，绝不降级到主分支（PRD 4.2 硬约束）
      const defaultBranch = await resolveWorkingDirectoryDefaultBranch({
        userId,
        controllerId,
        workingDirectoryId: workspaceId,
        repoFullName: String(trigger.repoFullName ?? ''),
      });
      if (!defaultBranch) {
        await this.fail(
          trigger._id,
          'cannot resolve workspace default branch (not a git repository?)',
        );
        return;
      }
      await this.createInstance(trigger, { userId, controllerId, workspaceId, configuredWorkflowId, nodes });
    } catch (err) {
      await this.fail(trigger._id, (err as Error).message);
    }
  }

  private async createInstance(
    trigger: Doc,
    ctx: { userId: string; controllerId: string; workspaceId: string; configuredWorkflowId: string; nodes: InstantiateNodeInput[] },
  ): Promise<void> {
    const worktreeCommitter = await this.resolveTriggerWorktreeCommitter(trigger);
    const instance = await workflowInstanceService.instantiate(ctx.userId, {
      source: 'CONFIGURED',
      configuredWorkflowId: ctx.configuredWorkflowId,
      controllerId: ctx.controllerId,
      workingDirectoryId: ctx.workspaceId,
      workspaceId: ctx.workspaceId,
      name: buildTriggerInstanceName(
        String(trigger.repoFullName),
        Number(trigger.issueNumber ?? 0),
        String(trigger.issueTitle ?? ''),
      ),
      nodes: ctx.nodes,
      createWorkflowWorktree: true,
      worktreeCommitter,
      creationOrigin: 'ISSUE_TRIGGER',
    });
    const instanceId = String(instance._id);
    const humanNodeId = resolveFirstHumanNode(instance.nodes as never);
    if (!humanNodeId) {
      await IssueWorkflowTrigger.updateOne(
        { _id: trigger._id },
        { $set: { workflowInstanceId: instanceId, status: 'COMPLETED', failureReason: 'workflow has no human node' } },
      );
      return;
    }
    await IssueWorkflowTrigger.updateOne(
      { _id: trigger._id },
      { $set: { workflowInstanceId: instanceId, humanNodeId, status: 'PENDING_HUMAN_NODE' } },
    );
  }

  /**
   * Issue 触发人身份优先级：`triggerUserId` 的「提交人」→ sender 的 GitHub 身份
   *（`login` + `<id>+<login>@users.noreply.github.com`）→ null（沿用容器级 bot）。
   */
  private async resolveTriggerWorktreeCommitter(
    trigger: Doc,
  ): Promise<ResolvedWorktreeCommitter | null> {
    const triggerUserId = trigger.triggerUserId ? String(trigger.triggerUserId) : '';
    if (triggerUserId && mongoose.isValidObjectId(triggerUserId)) {
      try {
        const committer = await commitSettingsService.resolveWorktreeCommitter(triggerUserId);
        if (committer) return committer;
      } catch (err) {
        logger.warn({ event: 'resolve-committer-failed', err }, 'resolve committer failed');
      }
    }
    const senderId = Number(trigger.triggerSenderId ?? 0);
    const senderLogin = trigger.triggerSenderLogin ? String(trigger.triggerSenderLogin) : '';
    if (Number.isInteger(senderId) && senderId > 0 && senderLogin) {
      return {
        name: senderLogin,
        email: `${senderId}+${senderLogin}@users.noreply.github.com`,
      };
    }
    return null;
  }

  /** PENDING_HUMAN_NODE：回评（一次补偿）→ 轮询首个人类节点 → 自动完成。 */
  private async advanceHumanNode(trigger: Doc): Promise<void> {
    const instanceId = trigger.workflowInstanceId ? String(trigger.workflowInstanceId) : '';
    if (!instanceId) {
      await this.fail(trigger._id, 'workflow interrupted');
      return;
    }
    const instance = await WorkflowInstance.findById(instanceId).lean();
    if (!instance || instance.deletedAt || instance.archivedAt) {
      await this.fail(trigger._id, 'workflow interrupted');
      return;
    }
    const humanNodeId = String(trigger.humanNodeId ?? '');
    const node = instance.nodes.find((item) => item.nodeId === humanNodeId);
    if (!node) {
      await this.fail(trigger._id, 'workflow interrupted');
      return;
    }
    if (node.status === 'DONE') {
      await this.markCompleted(trigger._id, humanNodeId);
      return;
    }
    const createdAt = trigger.createdAt instanceof Date ? trigger.createdAt.getTime() : 0;
    if (createdAt && Date.now() - createdAt > config.issuesTriggerHumanNodeTimeoutMs) {
      await this.fail(trigger._id, 'human node timeout');
      return;
    }
    await this.ensureComment(trigger, instanceId);
    await this.completeHuman(trigger, instanceId, humanNodeId);
  }

  /** Issue 回评：失败不阻断推进；仅在未成功且尝试次数 < 2（首次 + 一次补偿）时重试。 */
  private async ensureComment(trigger: Doc, instanceId: string): Promise<void> {
    if (trigger.commentId) return;
    const attempts = Number(trigger.commentAttempts ?? 0);
    if (attempts >= 2) return;
    try {
      const commentId = await githubService.createIssueComment(
        String(trigger.userId),
        String(trigger.repoFullName),
        Number(trigger.issueNumber ?? 0),
        buildIssueTriggerComment(instanceId),
      );
      await IssueWorkflowTrigger.updateOne(
        { _id: trigger._id },
        { $set: { commentId, commentError: null }, $inc: { commentAttempts: 1 } },
      );
    } catch (err) {
      await IssueWorkflowTrigger.updateOne(
        { _id: trigger._id },
        { $set: { commentError: sanitizeOperationError(err) }, $inc: { commentAttempts: 1 } },
      );
    }
  }

  /** 首个人类节点自动完成（READY/RUNNING）；非法状态转移时重读确认幂等。 */
  private async completeHuman(trigger: Doc, instanceId: string, humanNodeId: string): Promise<void> {
    if (!['READY', 'RUNNING'].includes(String(await this.nodeStatus(instanceId, humanNodeId)))) return;
    try {
      await workflowInstanceService.completeHumanNode(
        String(trigger.userId),
        instanceId,
        humanNodeId,
        buildIssueNodeInput({
          repoFullName: String(trigger.repoFullName),
          issueNumber: Number(trigger.issueNumber ?? 0),
          issueTitle: String(trigger.issueTitle ?? ''),
          issueUrl: trigger.issueUrl ? String(trigger.issueUrl) : null,
          issueAuthor: trigger.issueAuthor ? String(trigger.issueAuthor) : null,
          issueBody: trigger.issueBody ? String(trigger.issueBody) : null,
        }),
      );
    } catch (err) {
      // 并发/重复推进：节点已 DONE 视为幂等成功，否则保留 PENDING 等下一轮
      if ((await this.nodeStatus(instanceId, humanNodeId)) === 'DONE') {
        await this.markCompleted(trigger._id, humanNodeId);
        return;
      }
      logger.warn({ event: 'complete-human-node-failed', err }, 'complete human node failed');
      return;
    }
    await this.markCompleted(trigger._id, humanNodeId);
  }

  private async nodeStatus(instanceId: string, nodeId: string): Promise<string> {
    const instance = await WorkflowInstance.findById(instanceId).lean();
    return String(instance?.nodes.find((node) => node.nodeId === nodeId)?.status ?? '');
  }

  private async markCompleted(triggerId: unknown, nodeId: string): Promise<void> {
    await IssueWorkflowTrigger.updateOne(
      { _id: triggerId, status: 'PENDING_HUMAN_NODE' },
      { $set: { status: 'COMPLETED', completedNodeId: nodeId } },
    );
  }

  private async markWorkspaceReady(triggerId: unknown, workspaceId: string): Promise<void> {
    await IssueWorkflowTrigger.updateOne(
      { _id: triggerId, status: 'PENDING_WORKSPACE' },
      { $set: { workingDirectoryId: workspaceId, workspaceId, status: 'PENDING_INSTANTIATE' } },
    );
  }
}

/** ConfiguredWorkflow.nodes → InstantiateNodeInput（dependsOn 保留 nodeKey，由 instantiate 重写）。 */
export function mapConfiguredNodes(nodes: readonly Doc[] | undefined | null): InstantiateNodeInput[] {
  return (nodes ?? []).map((node) => ({
    nodeKey: String(node.nodeKey ?? ''),
    type: node.type as InstantiateNodeInput['type'],
    name: String(node.name ?? ''),
    description: (node.description as string | null | undefined) ?? null,
    stage: String(node.stage ?? '默认阶段'),
    prompts: (node.prompts as string[] | undefined) ?? null,
    artifactTitles: (node.artifactTitles as string[] | undefined) ?? null,
    dependsOn: ((node.dependsOn as string[] | undefined) ?? []).map(String),
    requiresWorktree: Boolean(node.requiresWorktree),
    linkUpstreamPullRequest: Boolean(node.linkUpstreamPullRequest),
    // 会话行为（仅 AI 节点有值；自动化 WORKFLOW 目标必须透传，D2）
    reworkSessionBehavior:
      (node.reworkSessionBehavior as InstantiateNodeInput['reworkSessionBehavior']) ?? null,
    reworkCompactOriginalContext:
      (node.reworkCompactOriginalContext as boolean | undefined) ?? null,
    resumeSessionBehavior:
      (node.resumeSessionBehavior as InstantiateNodeInput['resumeSessionBehavior']) ?? null,
    resumeCompactOriginalContext:
      (node.resumeCompactOriginalContext as boolean | undefined) ?? null,
    agentConfig: (node.agentConfig as InstantiateNodeInput['agentConfig']) ?? null,
    sortOrder: (node.sortOrder as number | null | undefined) ?? null,
  }));
}

interface TopoNode {
  nodeId: string;
  type: string;
  dependsOn?: string[];
  sortOrder?: number | null;
}

/**
 * 执行序上第一个 HUMAN 节点（Kahn 拓扑 + 同层 sortOrder 升序、再按快照顺序稳定）。
 * 无 HUMAN 返回 null（配置校验已拦截，此处仅防御）。
 */
export function resolveFirstHumanNode(nodes: readonly TopoNode[]): string | null {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const remaining = new Map(nodes.map((node) => [node.nodeId, node]));
  const indegree = new Map(
    nodes.map((node) => [
      node.nodeId,
      (node.dependsOn ?? []).filter((id) => byId.has(id)).length,
    ]),
  );
  const order: string[] = [];

  while (remaining.size > 0) {
    const ready = [...remaining.values()]
      .filter((node) => (indegree.get(node.nodeId) ?? 0) === 0)
      .sort(
        (a, b) =>
          (a.sortOrder ?? Number.MAX_SAFE_INTEGER) - (b.sortOrder ?? Number.MAX_SAFE_INTEGER),
      );
    if (ready.length === 0) break;
    const node = ready[0];
    order.push(node.nodeId);
    remaining.delete(node.nodeId);
    for (const candidate of remaining.values()) {
      if ((candidate.dependsOn ?? []).includes(node.nodeId)) {
        indegree.set(candidate.nodeId, (indegree.get(candidate.nodeId) ?? 1) - 1);
      }
    }
  }

  const firstHuman = order.map((id) => byId.get(id)!).find((node) => node.type === 'HUMAN');
  return firstHuman?.nodeId ?? null;
}

export const issuesTriggerRunner = new IssuesTriggerRunner();
