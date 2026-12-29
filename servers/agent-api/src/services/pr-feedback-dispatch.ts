import { GraphQLError } from 'graphql';
import { Session } from '../models/session.js';
import { logger as rootLogger } from '../observability/logger.js';
import {
  actorFilter,
  assertWorkspaceWritable,
  getWorkspaceContext,
} from './workspace-context.js';
import { sessionService } from './session.js';
import { sessionQueueService } from './session-queue.js';
import { sessionQueueDispatcher } from './session-queue-dispatcher.js';
import { sessionQueueSteeringService } from './session-queue-steering.js';
import { gitChangesService } from './git-changes-service.js';
import { githubTrackerService, validatePositiveNumber, validateRepoFullName } from './github-tracker-service.js';
import { GitHubTrackerError } from './github-tracker-errors.js';
import { buildPrFeedbackPrompt } from './github-tracker-prompt.js';
import {
  FAILURE_CHECK_CONCLUSIONS,
  type RepoCheckRunData,
  type RepoPullRequestDetailResult,
  type RepoReviewThreadData,
} from './github-tracker-types.js';

const logger = rootLogger.child({ component: 'github-tracker-feedback' });

export const CUSTOM_INSTRUCTION_MAX_CHARS = 2000;
export const FEEDBACK_MAX_SELECTION = 50;

export type PrFeedbackDeliveryMode = 'QUEUE' | 'STEER';

export interface DispatchPrFeedbackInput {
  repoFullName: string;
  pullRequestNumber: number;
  checkRunIds?: string[] | null;
  reviewThreadIds?: string[] | null;
  customInstruction?: string | null;
  deliveryMode?: PrFeedbackDeliveryMode | null;
}

export interface PrFeedbackDispatchDeps {
  trackerService?: Pick<typeof githubTrackerService, 'getLatestPullRequestDetailForSession' | 'fetchCheckLogTailForSession'>;
  sessionService?: Pick<typeof sessionService, 'assertSessionWritable'> & { assertSessionChatWritable?: typeof sessionService.assertSessionChatWritable };
  queueService?: Pick<typeof sessionQueueService, 'enqueue'>;
  dispatcher?: Pick<typeof sessionQueueDispatcher, 'settleAfterMutation'>;
  steeringService?: Pick<typeof sessionQueueSteeringService, 'steer'>;
  gitChanges?: Pick<typeof gitChangesService, 'resolveSessionPullRequestContext'>;
}

function normalizeIdList(raw: unknown, label: string): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', `invalid ${label}`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') {
      throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', `invalid ${label}`);
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeInstruction(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'invalid customInstruction');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (Array.from(trimmed).length > CUSTOM_INSTRUCTION_MAX_CHARS) {
    throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'customInstruction is too long');
  }
  return trimmed;
}

function normalizeDeliveryMode(raw: unknown): PrFeedbackDeliveryMode {
  if (raw === undefined || raw === null) return 'QUEUE';
  if (raw === 'QUEUE' || raw === 'STEER') return raw;
  throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'invalid deliveryMode');
}

function sessionPathOf(session: Record<string, unknown>): string {
  const worktreePath = typeof session.worktreePath === 'string' ? session.worktreePath : '';
  const cwd = typeof session.cwd === 'string' ? session.cwd : '';
  return worktreePath || cwd;
}

export class PrFeedbackDispatchService {
  private readonly tracker: Pick<typeof githubTrackerService, 'getLatestPullRequestDetailForSession' | 'fetchCheckLogTailForSession'>;
  private readonly sessions: Pick<typeof sessionService, 'assertSessionWritable'> & { assertSessionChatWritable?: typeof sessionService.assertSessionChatWritable };
  private readonly queue: Pick<typeof sessionQueueService, 'enqueue'>;
  private readonly dispatcher: Pick<typeof sessionQueueDispatcher, 'settleAfterMutation'>;
  private readonly steering: Pick<typeof sessionQueueSteeringService, 'steer'>;
  private readonly gitChanges: Pick<typeof gitChangesService, 'resolveSessionPullRequestContext'>;

  constructor(deps: PrFeedbackDispatchDeps = {}) {
    this.tracker = deps.trackerService ?? githubTrackerService;
    this.sessions = deps.sessionService ?? sessionService;
    this.queue = deps.queueService ?? sessionQueueService;
    this.dispatcher = deps.dispatcher ?? sessionQueueDispatcher;
    this.steering = deps.steeringService ?? sessionQueueSteeringService;
    this.gitChanges = deps.gitChanges ?? gitChangesService;
  }

  async dispatchPrFeedbackToSession(
    userId: string,
    sessionId: string,
    input: DispatchPrFeedbackInput,
  ): Promise<Record<string, unknown>> {
    const startedAt = Date.now();
    // 固定守卫顺序：
    // ① 归属查询（不泄露存在性）
    const session = (await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean()) as
      | Record<string, unknown>
      | null;
    if (!session) throw new GraphQLError('Session not found');
    // ② 显式拦截 ended（assertSessionWritable 只覆盖六类只读场景，不含 ended）
    if (session.status === 'ended') throw new GraphQLError('session is ended');
    // ③ 全局/工作区只读 + 会话只读六场景
    assertWorkspaceWritable(getWorkspaceContext());
    await (this.sessions.assertSessionChatWritable ?? this.sessions.assertSessionWritable).call(this.sessions, sessionId, userId);

    // 输入归一/校验
    const repoFullName = validateRepoFullName(input.repoFullName);
    const pullRequestNumber = validatePositiveNumber(input.pullRequestNumber, 'pullRequestNumber');
    const checkRunIds = normalizeIdList(input.checkRunIds, 'checkRunIds');
    const reviewThreadIds = normalizeIdList(input.reviewThreadIds, 'reviewThreadIds');
    if (checkRunIds.length + reviewThreadIds.length > FEEDBACK_MAX_SELECTION) {
      throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'too many selected feedback items');
    }
    const customInstruction = normalizeInstruction(input.customInstruction);
    const deliveryMode = normalizeDeliveryMode(input.deliveryMode);
    if (checkRunIds.length === 0 && reviewThreadIds.length === 0 && !customInstruction) {
      throw new GitHubTrackerError('GITHUB_FEEDBACK_EMPTY');
    }

    // ④ 会话当前分支 PR 与入参一致性
    const context = await this.gitChanges.resolveSessionPullRequestContext(sessionId, userId);
    if (
      !context ||
      context.repoFullName.trim().toLowerCase() !== repoFullName.trim().toLowerCase() ||
      context.number !== pullRequestNumber
    ) {
      throw new GitHubTrackerError('PR_SESSION_MISMATCH');
    }

    // ⑤ 绕过缓存重读最新 PR 详情并复核所选反馈（任一失效整单拒绝）
    const sessionPath = sessionPathOf(session);
    const detail = await this.tracker.getLatestPullRequestDetailForSession(userId, {
      sessionId,
      repoFullName,
      number: pullRequestNumber,
      sessionPath,
    });

    const checkById = new Map<string, RepoCheckRunData>(
      detail.checkRuns.map((check) => [check.id, check]),
    );
    const threadById = new Map<string, RepoReviewThreadData>(
      detail.reviewThreads.map((thread) => [thread.id, thread]),
    );
    const selectedCheckRuns: RepoCheckRunData[] = [];
    for (const id of checkRunIds) {
      const check = checkById.get(id);
      if (
        !check ||
        check.status !== 'COMPLETED' ||
        !check.conclusion ||
        !FAILURE_CHECK_CONCLUSIONS.has(check.conclusion)
      ) {
        throw new GitHubTrackerError('GITHUB_FEEDBACK_STALE');
      }
      selectedCheckRuns.push(check);
    }
    const selectedReviewThreads: RepoReviewThreadData[] = [];
    for (const id of reviewThreadIds) {
      const thread = threadById.get(id);
      if (!thread || thread.isResolved !== false) {
        throw new GitHubTrackerError('GITHUB_FEEDBACK_STALE');
      }
      selectedReviewThreads.push(thread);
    }

    // ⑥ 失败 Check 日志尾部（不可得降级为摘要）
    const checkLogTails: Record<string, string | null> = {};
    for (const check of selectedCheckRuns) {
      let tail: string | null = null;
      try {
        tail = await this.tracker.fetchCheckLogTailForSession(userId, {
          sessionId,
          repoFullName,
          sessionPath,
          checkRun: { id: check.id, url: check.url },
        });
      } catch {
        tail = null;
      }
      checkLogTails[check.id] = tail;
      if (!tail) {
        logger.warn(
          {
            event: 'github-tracker-feedback-log-unavailable',
            sessionId,
            checkRunId: check.id,
          },
          'failed check log tail unavailable, degrade to summary',
        );
      }
    }

    // ⑦ 提示词（UTF-8 ≤24KB），仅含被选中反馈
    const prompt = buildPrFeedbackPrompt({
      pullRequestDetail: detail as RepoPullRequestDetailResult,
      selectedCheckRuns,
      selectedReviewThreads,
      checkLogTails,
      customInstruction,
      generatedAt: new Date().toISOString(),
    });
    const promptBytes = Buffer.byteLength(prompt, 'utf8');

    // ⑧ 投递复用既有队列/纠偏链路
    let result: Record<string, unknown>;
    if (deliveryMode === 'STEER') {
      result = await this.steering.steer(sessionId, userId, { content: prompt });
    } else {
      const item = await this.queue.enqueue(sessionId, userId, {
        content: prompt,
        mode: 'QUEUE',
      });
      result = await this.dispatcher.settleAfterMutation(
        sessionId,
        String(item.id ?? ''),
        item,
        'enqueue',
      );
    }

    logger.info(
      {
        event: 'github-tracker-feedback-dispatched',
        userId,
        workspaceId: getWorkspaceContext()?.id ?? null,
        sessionId,
        repoFullName,
        number: pullRequestNumber,
        checkCount: selectedCheckRuns.length,
        threadCount: selectedReviewThreads.length,
        promptBytes,
        truncated: detail.checkRunsTruncated || detail.reviewThreadsTruncated,
        deliveryMode,
        durationMs: Date.now() - startedAt,
      },
      'pr feedback dispatched to session',
    );
    return result;
  }
}

export const prFeedbackDispatchService = new PrFeedbackDispatchService();
