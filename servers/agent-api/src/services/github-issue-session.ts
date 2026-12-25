import { Controller } from '../models/controller.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudContainer } from '../models/cloud-container.js';
import { Session } from '../models/session.js';
import {
  isBuiltinHarnessKey,
  resolveHarnessKeysFromHost,
} from '../models/harness-keys.js';
import { assertHarnessKey } from './workload-visibility.js';
import { logger as rootLogger } from '../observability/logger.js';
import {
  actorFilter,
  assertWorkspaceWritable,
  getWorkspaceContext,
  runWithWorkspace,
} from './workspace-context.js';
import { resolveSessionWorkspaceByDoc } from './session-workspace.js';
import { sessionService } from './session.js';
import { sessionQueueService } from './session-queue.js';
import { sessionQueueDispatcher } from './session-queue-dispatcher.js';
import { workingDirectoryService } from './working-directory.js';
import { githubTrackerService, validatePositiveNumber, validateRepoFullName } from './github-tracker-service.js';
import { buildIssueContextPrompt } from './github-tracker-prompt.js';
import { GitHubTrackerError } from './github-tracker-errors.js';
import { truncateUtf8HeadWithMarker, type GitHubTrackerErrorCodeValue, type RepoIssueDetailResult } from './github-tracker-types.js';

const logger = rootLogger.child({ component: 'github-issue-session' });

export const ISSUE_READY_TIMEOUT_MS = 60_000;

export interface CreateSessionFromIssueInput {
  repoFullName: string;
  issueNumber: number;
  controllerId: string;
  workingDirectoryId: string;
  acpServerType?: string | null;
  modeId?: string | null;
  modelId?: string | null;
}

export interface CreateSessionFromIssueResult {
  session: Record<string, unknown>;
  queuedPrompt: Record<string, unknown> | null;
  contextAccepted: boolean;
  code: GitHubTrackerErrorCodeValue | null;
  error: string | null;
}

export interface GitHubIssueSessionDeps {
  trackerService?: Pick<typeof githubTrackerService, 'repoIssueDetail'>;
  sessionService?: Pick<typeof sessionService, 'create' | 'onSessionStatus' | 'getSessionStatusRaw'>;
  queueService?: Pick<typeof sessionQueueService, 'enqueue'>;
  queueDispatcher?: Pick<typeof sessionQueueDispatcher, 'tryDispatch'>;
  workingDirectoryService?: Pick<typeof workingDirectoryService, 'findById'>;
}

export class GitHubIssueSessionService {
  private readonly tracker: Pick<typeof githubTrackerService, 'repoIssueDetail'>;
  private readonly sessions: Pick<typeof sessionService, 'create' | 'onSessionStatus' | 'getSessionStatusRaw'>;
  private readonly queue: Pick<typeof sessionQueueService, 'enqueue'>;
  private readonly dispatcher: Pick<typeof sessionQueueDispatcher, 'tryDispatch'>;
  private readonly directories: Pick<typeof workingDirectoryService, 'findById'>;
  private readonly pendingReady = new Map<string, NodeJS.Timeout>();
  private statusUnsubscribe: (() => void) | null = null;

  constructor(deps: GitHubIssueSessionDeps = {}) {
    this.tracker = deps.trackerService ?? githubTrackerService;
    this.sessions = deps.sessionService ?? sessionService;
    this.queue = deps.queueService ?? sessionQueueService;
    this.dispatcher = deps.queueDispatcher ?? sessionQueueDispatcher;
    this.directories = deps.workingDirectoryService ?? workingDirectoryService;
  }

  async createSessionFromIssue(
    userId: string,
    input: CreateSessionFromIssueInput,
  ): Promise<CreateSessionFromIssueResult> {
    const startedAt = Date.now();
    assertWorkspaceWritable(getWorkspaceContext());
    const repoFullName = validateRepoFullName(input.repoFullName);
    const issueNumber = validatePositiveNumber(input.issueNumber, 'issueNumber');
    const controllerId = typeof input.controllerId === 'string' ? input.controllerId.trim() : '';
    const workingDirectoryId =
      typeof input.workingDirectoryId === 'string' ? input.workingDirectoryId.trim() : '';
    if (!controllerId || !workingDirectoryId) {
      throw new GitHubTrackerError(
        'GITHUB_VALIDATION_ERROR',
        'controllerId and workingDirectoryId are required',
      );
    }
    const acpServerType = typeof input.acpServerType === 'string' && input.acpServerType.trim()
      ? input.acpServerType.trim()
      : 'opencode';
    assertHarnessKey(acpServerType);

    const controller = await Controller.findOne({
      _id: controllerId,
      ...actorFilter(userId),
    }).lean();
    if (!controller) throw new Error('Controller not found');
    const controllerDoc = controller as Record<string, unknown>;
    if (controllerDoc.status !== 'online') {
      throw new GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline');
    }
    let cloudHost: Record<string, unknown> | null = null;
    if (controllerDoc.type === 'cloud') {
      const host = await CloudHost.findOne({
        controllerId,
        ...actorFilter(userId),
        deletedAt: null,
      }).lean();
      if (!host || (host as { status?: unknown }).status !== 'RUNNING') {
        throw new GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline');
      }
      cloudHost = host as Record<string, unknown>;
    }

    const directory = await this.directories.findById(workingDirectoryId, userId);
    if (!directory || String(directory.controllerId ?? '') !== String(controllerId)) {
      throw new Error('Working directory not found');
    }

    if (controllerDoc.type === 'cloud' && cloudHost) {
      const hostKeys = resolveHarnessKeysFromHost(
        cloudHost as { harnessKeys?: unknown; harnessTypes?: unknown },
      );
      const container = await CloudContainer.findOne({ hostId: String(cloudHost._id) })
        .sort({ createdAt: -1 })
        .select('harnessTypes')
        .lean();
      const allowed = new Set<string>([
        ...hostKeys,
        ...((container as { harnessTypes?: unknown } | null)?.harnessTypes as string[] ?? []),
      ]);
      if (allowed.size > 0 && !allowed.has(acpServerType)) {
        throw new Error(`unsupported harness type: ${acpServerType}`);
      }
    } else if (!isBuiltinHarnessKey(acpServerType)) {
      throw new Error(`unsupported harness type: ${acpServerType}`);
    }

    const detail = await this.tracker.repoIssueDetail(userId, {
      repoFullName,
      number: issueNumber,
      controllerId,
      workingDirectoryId,
    });
    const prompt = buildIssueContextPrompt(detail as RepoIssueDetailResult);
    const promptBytes = Buffer.byteLength(prompt, 'utf8');

    const session = await this.sessions.create(userId, {
      controllerId,
      workingDirectoryId,
      acpServerType,
      ...(typeof input.modeId === 'string' && input.modeId ? { modeId: input.modeId } : {}),
      ...(typeof input.modelId === 'string' && input.modelId ? { modelId: input.modelId } : {}),
      enableWorktree: true,
      worktreeBranchSuffix: `issue-${issueNumber}`,
    });
    const sessionId = String(
      (session as { id?: unknown }).id ?? (session as { _id?: unknown })._id ?? '',
    );
    if (!sessionId) throw new Error('Session not found');

    let queuedPrompt: Record<string, unknown>;
    try {
      queuedPrompt = await this.queue.enqueue(sessionId, userId, {
        content: prompt,
        mode: 'QUEUE',
      });
    } catch (err) {
      const safeError = truncateUtf8HeadWithMarker(
        err instanceof Error && err.message ? err.message : 'failed to enqueue issue context',
        300,
      );
      logger.warn(
        {
          event: 'github-issue-context-enqueue-failed',
          userId,
          workspaceId: getWorkspaceContext()?.id ?? null,
          sessionId,
          repoFullName,
          number: issueNumber,
          controllerId,
          promptBytes,
          code: 'GITHUB_ISSUE_CONTEXT_QUEUE_FAILED',
          err,
        },
        'issue context enqueue failed',
      );
      return {
        session: session as Record<string, unknown>,
        queuedPrompt: null,
        contextAccepted: false,
        code: 'GITHUB_ISSUE_CONTEXT_QUEUE_FAILED',
        error: safeError,
      };
    }

    this.armReadyTrigger(sessionId);
    logger.info(
      {
        event: 'github-issue-session-created',
        userId,
        workspaceId: getWorkspaceContext()?.id ?? null,
        sessionId,
        repoFullName,
        number: issueNumber,
        controllerId,
        promptBytes,
        contextAccepted: true,
        durationMs: Date.now() - startedAt,
      },
      'issue session created with queued context prompt',
    );
    return {
      session: session as Record<string, unknown>,
      queuedPrompt,
      contextAccepted: true,
      code: null,
      error: null,
    };
  }

  private ensureStatusSubscription(): void {
    if (this.statusUnsubscribe) return;
    this.statusUnsubscribe = this.sessions.onSessionStatus((event) => {
      if (event.status !== 'idling') return;
      if (!this.pendingReady.has(event.sessionId)) return;
      void this.triggerReady(event.sessionId);
    });
  }

  private armReadyTrigger(sessionId: string): void {
    if (this.pendingReady.has(sessionId)) return;
    this.ensureStatusSubscription();
    const timer = setTimeout(() => {
      this.pendingReady.delete(sessionId);
      logger.warn(
        { event: 'github-issue-ready-timeout', sessionId },
        'issue session ready timeout; keep queued prompt pending',
      );
    }, ISSUE_READY_TIMEOUT_MS);
    timer.unref?.();
    this.pendingReady.set(sessionId, timer);
    void this.checkReadyNow(sessionId);
  }

  private async checkReadyNow(sessionId: string): Promise<void> {
    if (!this.pendingReady.has(sessionId)) return;
    let status: string | null;
    try {
      status = await this.sessions.getSessionStatusRaw(sessionId);
    } catch {
      return;
    }
    if (status === 'idling') {
      await this.triggerReady(sessionId);
    } else if (status === 'ended' || status === null) {
      this.clearPendingReady(sessionId);
    }
  }

  private clearPendingReady(sessionId: string): void {
    const timer = this.pendingReady.get(sessionId);
    if (timer) clearTimeout(timer);
    this.pendingReady.delete(sessionId);
  }

  private async triggerReady(sessionId: string): Promise<void> {
    const timer = this.pendingReady.get(sessionId);
    if (timer === undefined) return;
    this.clearPendingReady(sessionId);
    try {
      const sessionDoc = (await Session.findById(sessionId).lean()) as Record<string, unknown> | null;
      if (!sessionDoc) return;
      if (sessionDoc.status === 'ended') return;
      const workspace = await resolveSessionWorkspaceByDoc(sessionDoc);
      if (workspace === null) return;
      // 直接调用 tryDispatch：内部已持有 per-session 串行锁，禁止外层再包 runExclusive（KeyedMutex 不可重入）
      const dispatched = await runWithWorkspace(workspace, () =>
        this.dispatcher.tryDispatch(sessionId, 'enqueue'),
      );
      logger.info(
        {
          event: 'github-issue-ready-dispatch-triggered',
          sessionId,
          dispatched: Boolean(dispatched),
        },
        'issue session ready trigger dispatched',
      );
    } catch (err) {
      logger.warn(
        { event: 'github-issue-ready-dispatch-failed', sessionId, err },
        'issue session ready dispatch failed',
      );
    }
  }

  /** 测试用：清理进程内就绪触发器与状态订阅。 */
  resetReadyTriggers(): void {
    for (const timer of this.pendingReady.values()) clearTimeout(timer);
    this.pendingReady.clear();
    if (this.statusUnsubscribe) {
      this.statusUnsubscribe();
      this.statusUnsubscribe = null;
    }
  }
}

export const githubIssueSessionService = new GitHubIssueSessionService();
