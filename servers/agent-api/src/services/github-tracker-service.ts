import crypto from 'node:crypto';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { getWorkspaceContext } from './workspace-context.js';
import { githubService } from './github.js';
import {
  resolveTrackerAuthorization,
  resolveWorkingDirectoryContext,
  type GhTrackerAuth,
  type TrackerAuth,
  type TrackerAuthInput,
} from './github-tracker-auth.js';
import {
  GitHubTrackerError,
  mapGhResultCode,
} from './github-tracker-errors.js';
import { normalizeRepoLabelList } from './github-tracker-labels.js';
import {
  CHECK_LOG_TAIL_MAX_BYTES,
  excerptFailureText,
  FAILURE_CHECK_CONCLUSIONS,
  FAILURE_EXCERPT_MAX_BYTES,
  TRACKER_LIST_ITEM_LIMIT,
  truncateUtf8HeadWithMarker,
  truncateUtf8TailWithMarker,
  type GitHubTrackerErrorCodeValue,
  type RepoCheckConclusion,
  type RepoCheckRunData,
  type RepoCheckStatus,
  type RepoIssueCommentData,
  type RepoIssueConnectionData,
  type RepoIssueConnectionResult,
  type RepoIssueDetailData,
  type RepoIssueDetailResult,
  type RepoIssueLabelData,
  type RepoIssueState,
  type RepoLabelListData,
  type RepoLabelListResult,
  type RepoIssueSummaryData,
  type RepoPullRequestConnectionData,
  type RepoPullRequestConnectionResult,
  type RepoPullRequestDetailData,
  type RepoPullRequestDetailResult,
  type RepoPullRequestState,
  type RepoPullRequestSummaryData,
  type RepoReviewCommentData,
  type RepoReviewThreadData,
  type TrackerSource,
  type WorkingDirectoryGitHubRepoResult,
} from './github-tracker-types.js';

const logger = rootLogger.child({ component: 'github-tracker' });

export const TRACKER_LIST_TTL_SECONDS = 30;
export const TRACKER_DETAIL_TTL_SECONDS = 60;
export const TRACKER_LABELS_TTL_SECONDS = 60;
export const DEFAULT_TRACKER_GH_TIMEOUT_MS = 12_000;
export const DEFAULT_TRACKER_GH_POLL_INTERVAL_MS = 200;

const REPO_FULL_NAME_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REPO_LIST_STATES = new Set(['OPEN', 'CLOSED', 'ALL']);

type GhAction = 'issue_list' | 'issue_detail' | 'pr_list' | 'pr_detail' | 'check_log' | 'label_list';
type GhErrorContext =
  | 'issue_list'
  | 'issue_detail'
  | 'pr_list'
  | 'pr_detail'
  | 'check_log'
  | 'label_list'
  | 'generic';

export interface RepoListStateArgs {
  repoFullName: string;
  state?: string | null;
  labels?: string[] | null;
  page?: number | null;
  perPage?: number | null;
  refresh?: boolean | null;
  controllerId?: string | null;
  workingDirectoryId?: string | null;
}

export interface RepoPullListStateArgs {
  repoFullName: string;
  state?: string | null;
  page?: number | null;
  perPage?: number | null;
  refresh?: boolean | null;
  controllerId?: string | null;
  workingDirectoryId?: string | null;
}

export interface RepoDetailArgs {
  repoFullName: string;
  number: number;
  refresh?: boolean | null;
  controllerId?: string | null;
  workingDirectoryId?: string | null;
}

export interface RepoLabelsArgs {
  repoFullName: string;
  refresh?: boolean | null;
  controllerId?: string | null;
  workingDirectoryId?: string | null;
}

export interface TrackerServiceOptions {
  ghTimeoutMs?: number;
  ghPollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export function validateRepoFullName(raw: unknown): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!REPO_FULL_NAME_PATTERN.test(trimmed)) {
    throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'invalid repository name');
  }
  return trimmed;
}

export function validatePositiveNumber(raw: unknown, label: string): number {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
    throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', `invalid ${label}`);
  }
  return raw;
}

function validatePagination(pageRaw: unknown, perPageRaw: unknown): { page: number; perPage: number } {
  const page = pageRaw === undefined || pageRaw === null ? 1 : pageRaw;
  const perPage = perPageRaw === undefined || perPageRaw === null ? 20 : perPageRaw;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 1000) {
    throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'invalid page');
  }
  if (typeof perPage !== 'number' || !Number.isInteger(perPage) || perPage < 1 || perPage > 50) {
    throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'invalid perPage');
  }
  return { page, perPage };
}

function validateLabels(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 10) {
    throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'invalid labels');
  }
  return raw.map((label) => {
    if (typeof label !== 'string') {
      throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'invalid labels');
    }
    const trimmed = label.trim();
    if (!trimmed || Array.from(trimmed).length > 50) {
      throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'invalid labels');
    }
    return trimmed;
  });
}

function validateState(raw: unknown): 'OPEN' | 'CLOSED' | 'ALL' {
  const value = raw === undefined || raw === null ? 'OPEN' : String(raw).toUpperCase();
  if (!REPO_LIST_STATES.has(value)) {
    throw new GitHubTrackerError('GITHUB_VALIDATION_ERROR', 'invalid state');
  }
  return value as 'OPEN' | 'CLOSED' | 'ALL';
}

function validatePair(controllerId: unknown, workingDirectoryId: unknown): void {
  const hasController = typeof controllerId === 'string' && controllerId.length > 0;
  const hasWorkingDirectory = typeof workingDirectoryId === 'string' && workingDirectoryId.length > 0;
  if (hasController !== hasWorkingDirectory) {
    throw new GitHubTrackerError(
      'GITHUB_VALIDATION_ERROR',
      'controllerId and workingDirectoryId must be provided together',
    );
  }
}

function labelsHash(labels: string[]): string {
  const normalized = labels.map((label) => label.trim().toLowerCase()).sort().join('\n');
  return crypto.createHash('sha1').update(normalized).digest('hex').slice(0, 12);
}

function workspaceScopeParts(userId: string): { tenantId: string; workspaceId: string } {
  const context = getWorkspaceContext();
  return {
    tenantId: context?.tenantId ?? userId,
    workspaceId: context?.id ?? userId,
  };
}

export function trackerCacheKey(
  auth: TrackerAuth,
  userId: string,
  resource: {
    kind: 'issues' | 'issue' | 'prs' | 'pr' | 'labels';
    state?: string;
    labels?: string[];
    page?: number;
    perPage?: number;
    number?: number;
    repoFullName: string;
  },
): string {
  const repoLower = resource.repoFullName.trim().toLowerCase();
  const suffix =
    resource.kind === 'issues'
      ? `issues:${resource.state}:${labelsHash(resource.labels ?? [])}:${resource.page}:${resource.perPage}`
      : resource.kind === 'issue'
        ? `issue:${resource.number}`
        : resource.kind === 'prs'
          ? `prs:${resource.state}:${resource.page}:${resource.perPage}`
          : resource.kind === 'pr'
            ? `pr:${resource.number}`
            : 'labels';
  if (auth.source === 'GITHUB_APP') {
    const { tenantId, workspaceId } = workspaceScopeParts(userId);
    return `github:tracker:app:${tenantId}:${workspaceId}:${repoLower}:${suffix}`;
  }
  return `github:tracker:gh:${userId}:${auth.controllerId}:${auth.contextKey}:${repoLower}:${suffix}`;
}

function toIso(value: unknown, fallback = new Date(0).toISOString()): string {
  if (typeof value === 'string' && value) return value;
  if (value instanceof Date) return value.toISOString();
  return fallback;
}

function normalizeIssueState(raw: unknown): RepoIssueState {
  return String(raw ?? '').toUpperCase() === 'CLOSED' ? 'CLOSED' : 'OPEN';
}

function normalizePullRequestState(raw: unknown): RepoPullRequestState {
  const value = String(raw ?? '').toUpperCase();
  if (value === 'MERGED' || value === 'CLOSED' || value === 'OPEN') return value;
  return 'OPEN';
}

function normalizeCheckStatus(raw: unknown): RepoCheckStatus {
  const value = String(raw ?? '').toUpperCase();
  if (value === 'IN_PROGRESS' || value === 'COMPLETED' || value === 'QUEUED') return value;
  return 'QUEUED';
}

function normalizeCheckConclusion(raw: unknown): RepoCheckConclusion | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const value = raw.toUpperCase();
  const known = new Set<RepoCheckConclusion>([
    'SUCCESS',
    'FAILURE',
    'NEUTRAL',
    'CANCELLED',
    'SKIPPED',
    'TIMED_OUT',
    'ACTION_REQUIRED',
    'STALE',
    'STARTUP_FAILURE',
  ]);
  return known.has(value as RepoCheckConclusion) ? (value as RepoCheckConclusion) : null;
}

function normalizeLabels(raw: unknown): RepoIssueLabelData[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((label): label is Record<string, unknown> => Boolean(label) && typeof label === 'object')
    .map((label) => ({
      name: String(label.name ?? ''),
      color: typeof label.color === 'string' ? label.color : null,
      description: typeof label.description === 'string' ? label.description : null,
    }));
}

function normalizeIssueComment(raw: Record<string, unknown>): RepoIssueCommentData {
  const createdAt = toIso(raw.createdAt);
  return {
    id: String(raw.id ?? ''),
    authorLogin: typeof raw.authorLogin === 'string' ? raw.authorLogin : null,
    authorAvatarUrl: typeof raw.authorAvatarUrl === 'string' ? raw.authorAvatarUrl : null,
    body: typeof raw.body === 'string' ? raw.body : '',
    createdAt,
    updatedAt: toIso(raw.updatedAt, createdAt),
    url: typeof raw.url === 'string' ? raw.url : null,
  };
}

function normalizeIssueSummary(
  raw: Record<string, unknown>,
  repoFullName: string,
  commentCountOverride?: number,
): RepoIssueSummaryData {
  const number = Number(raw.number ?? 0);
  return {
    id: String(raw.id ?? `${repoFullName}#${number}`),
    repoFullName,
    number,
    title: String(raw.title ?? ''),
    state: normalizeIssueState(raw.state),
    authorLogin: typeof raw.authorLogin === 'string' ? raw.authorLogin : null,
    authorAvatarUrl: typeof raw.authorAvatarUrl === 'string' ? raw.authorAvatarUrl : null,
    labels: normalizeLabels(raw.labels),
    commentCount:
      commentCountOverride !== undefined ? commentCountOverride : Number(raw.commentCount ?? 0),
    createdAt: toIso(raw.createdAt),
    updatedAt: toIso(raw.updatedAt),
    url: typeof raw.url === 'string' && raw.url
      ? raw.url
      : `https://github.com/${repoFullName}/issues/${number}`,
  };
}

function normalizeIssueConnection(
  raw: unknown,
  repoFullName: string,
  page: number,
  perPage: number,
): RepoIssueConnectionData {
  const data = (raw ?? {}) as Record<string, unknown>;
  const itemsRaw = Array.isArray(data.items) ? data.items : [];
  const items = itemsRaw
    .slice(0, TRACKER_LIST_ITEM_LIMIT)
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => normalizeIssueSummary(item, repoFullName));
  return {
    items,
    page,
    perPage,
    hasMore: data.hasMore === true,
  };
}

function normalizeIssueDetail(
  raw: unknown,
  repoFullName: string,
  requestedNumber: number,
): RepoIssueDetailData {
  const data = (raw ?? {}) as Record<string, unknown>;
  const issueRaw = (data.issue && typeof data.issue === 'object'
    ? data.issue
    : data) as Record<string, unknown>;
  const commentsRaw = Array.isArray(data.comments) ? data.comments : [];
  const comments = commentsRaw
    .slice(0, TRACKER_LIST_ITEM_LIMIT)
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map(normalizeIssueComment)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const number = Number(issueRaw.number ?? requestedNumber);
  const issue = normalizeIssueSummary(
    { ...issueRaw, number },
    repoFullName,
    Number(issueRaw.commentCount ?? commentsRaw.length),
  );
  return {
    repoFullName,
    issue,
    body: typeof data.body === 'string' ? data.body : '',
    comments,
    commentsTruncated: data.commentsTruncated === true || commentsRaw.length > TRACKER_LIST_ITEM_LIMIT,
  };
}

function normalizePullRequestSummary(
  raw: Record<string, unknown>,
  repoFullName: string,
): RepoPullRequestSummaryData {
  const number = Number(raw.number ?? 0);
  return {
    id: String(raw.id ?? `${repoFullName}#${number}`),
    repoFullName,
    number,
    title: String(raw.title ?? ''),
    state: normalizePullRequestState(raw.state),
    draft: raw.draft === true,
    authorLogin: typeof raw.authorLogin === 'string' ? raw.authorLogin : null,
    authorAvatarUrl: typeof raw.authorAvatarUrl === 'string' ? raw.authorAvatarUrl : null,
    headBranch: String(raw.headBranch ?? ''),
    baseBranch: String(raw.baseBranch ?? ''),
    createdAt: toIso(raw.createdAt),
    updatedAt: toIso(raw.updatedAt),
    url: typeof raw.url === 'string' && raw.url
      ? raw.url
      : `https://github.com/${repoFullName}/pull/${number}`,
  };
}

function normalizePullRequestConnection(
  raw: unknown,
  repoFullName: string,
  page: number,
  perPage: number,
): RepoPullRequestConnectionData {
  const data = (raw ?? {}) as Record<string, unknown>;
  const itemsRaw = Array.isArray(data.items) ? data.items : [];
  const items = itemsRaw
    .slice(0, TRACKER_LIST_ITEM_LIMIT)
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => normalizePullRequestSummary(item, repoFullName));
  return { items, page, perPage, hasMore: data.hasMore === true };
}

function sortCheckRuns(checkRuns: RepoCheckRunData[]): void {
  const rank = (run: RepoCheckRunData): number =>
    run.conclusion && FAILURE_CHECK_CONCLUSIONS.has(run.conclusion) ? 0 : 1;
  checkRuns.sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    const aTime = a.completedAt ? Date.parse(a.completedAt) : 0;
    const bTime = b.completedAt ? Date.parse(b.completedAt) : 0;
    if (bTime !== aTime) return bTime - aTime;
    return a.name.localeCompare(b.name);
  });
}

function normalizeCheckRun(raw: Record<string, unknown>): RepoCheckRunData {
  const summaryRaw = typeof raw.summary === 'string' ? raw.summary : null;
  const excerptRaw = typeof raw.failureExcerpt === 'string' ? raw.failureExcerpt : summaryRaw;
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    status: normalizeCheckStatus(raw.status),
    conclusion: normalizeCheckConclusion(raw.conclusion),
    summary: summaryRaw === null ? null : truncateUtf8HeadWithMarker(summaryRaw, FAILURE_EXCERPT_MAX_BYTES),
    failureExcerpt: excerptRaw === null ? null : excerptFailureText(excerptRaw),
    url: typeof raw.url === 'string' ? raw.url : null,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
  };
}

function normalizeReviewComment(raw: Record<string, unknown>): RepoReviewCommentData {
  return {
    id: String(raw.id ?? ''),
    authorLogin: typeof raw.authorLogin === 'string' ? raw.authorLogin : null,
    authorAvatarUrl: typeof raw.authorAvatarUrl === 'string' ? raw.authorAvatarUrl : null,
    body: typeof raw.body === 'string' ? raw.body : '',
    createdAt: toIso(raw.createdAt),
    url: typeof raw.url === 'string' ? raw.url : null,
  };
}

function normalizeReviewThread(raw: Record<string, unknown>): RepoReviewThreadData {
  const commentsRaw = Array.isArray(raw.comments) ? raw.comments : [];
  const comments = commentsRaw
    .slice(0, 50)
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map(normalizeReviewComment)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const first = comments[0];
  return {
    id: String(raw.id ?? ''),
    path: String(raw.path ?? ''),
    line:
      typeof raw.line === 'number'
        ? raw.line
        : typeof raw.originalLine === 'number'
          ? raw.originalLine
          : null,
    side: typeof raw.side === 'string' ? raw.side : null,
    diffHunk: typeof raw.diffHunk === 'string' ? raw.diffHunk : '',
    body: typeof raw.body === 'string' ? raw.body : first?.body ?? '',
    authorLogin:
      typeof raw.authorLogin === 'string' ? raw.authorLogin : first?.authorLogin ?? null,
    isResolved: raw.isResolved === true,
    isOutdated: raw.isOutdated === true,
    comments,
    url: typeof raw.url === 'string' ? raw.url : first?.url ?? null,
  };
}

function normalizePullRequestDetail(
  raw: unknown,
  repoFullName: string,
  requestedNumber: number,
): RepoPullRequestDetailData {
  const data = (raw ?? {}) as Record<string, unknown>;
  const prRaw = (data.pullRequest && typeof data.pullRequest === 'object'
    ? data.pullRequest
    : {}) as Record<string, unknown>;
  const pullRequest = normalizePullRequestSummary(
    { ...prRaw, number: Number(prRaw.number ?? requestedNumber) },
    repoFullName,
  );
  const commentsRaw = Array.isArray(data.comments) ? data.comments : [];
  const comments = commentsRaw
    .slice(0, TRACKER_LIST_ITEM_LIMIT)
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map(normalizeIssueComment)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const threadsRaw = Array.isArray(data.reviewThreads) ? data.reviewThreads : [];
  const threads = threadsRaw
    .slice(0, TRACKER_LIST_ITEM_LIMIT)
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map(normalizeReviewThread);
  const checksRaw = Array.isArray(data.checkRuns) ? data.checkRuns : [];
  const checkRuns = checksRaw
    .slice(0, TRACKER_LIST_ITEM_LIMIT)
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map(normalizeCheckRun);
  sortCheckRuns(checkRuns);
  const number = (value: unknown): number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
  return {
    repoFullName,
    pullRequest,
    body: typeof data.body === 'string' ? data.body : '',
    additions: number(data.additions),
    deletions: number(data.deletions),
    changedFiles: number(data.changedFiles),
    commits: number(data.commits),
    comments,
    reviewThreads: threads,
    checkRuns,
    reviewThreadsTruncated:
      data.reviewThreadsTruncated === true || threadsRaw.length > TRACKER_LIST_ITEM_LIMIT,
    checkRunsTruncated:
      data.checkRunsTruncated === true || checksRaw.length > TRACKER_LIST_ITEM_LIMIT,
  };
}

interface CacheEnvelope<T> {
  data: T;
  fetchedAt: string;
  source: TrackerSource;
}

function isCacheEnvelope(value: unknown): value is CacheEnvelope<Record<string, unknown>> {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  if (!candidate.data || typeof candidate.data !== 'object') return false;
  if (typeof candidate.fetchedAt !== 'string') return false;
  return candidate.source === 'GITHUB_APP' || candidate.source === 'GH_CLI';
}

export class GitHubTrackerService {
  private readonly ghTimeoutMs: number;
  private readonly ghPollIntervalMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(options: TrackerServiceOptions = {}) {
    this.ghTimeoutMs = options.ghTimeoutMs ?? DEFAULT_TRACKER_GH_TIMEOUT_MS;
    this.ghPollIntervalMs = options.ghPollIntervalMs ?? DEFAULT_TRACKER_GH_POLL_INTERVAL_MS;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? (() => Date.now());
  }

  private async readCache<T extends object>(key: string): Promise<T | null> {
    let redis;
    try {
      redis = getRedisClient();
    } catch (err) {
      logger.warn({ err }, 'github tracker redis unavailable for cache read');
      return null;
    }
    let raw: string | null = null;
    try {
      raw = await redis.get(key);
    } catch (err) {
      logger.warn({ err }, 'github tracker cache read failed');
      return null;
    }
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!isCacheEnvelope(parsed)) {
        await redis.del(key).catch(() => {});
        return null;
      }
      return parsed.data as T;
    } catch (err) {
      logger.warn({ err }, 'github tracker cache decode failed');
      await redis.del(key).catch(() => {});
      return null;
    }
  }

  private async writeCache<T extends object>(
    key: string,
    data: T,
    source: TrackerSource,
    ttlSeconds: number,
  ): Promise<void> {
    let redis;
    try {
      redis = getRedisClient();
    } catch (err) {
      logger.warn({ err }, 'github tracker redis unavailable for cache write');
      return;
    }
    const fetchedAt = toIso((data as { fetchedAt?: unknown }).fetchedAt);
    try {
      await redis.set(
        key,
        JSON.stringify({ data, fetchedAt, source }),
        'EX',
        ttlSeconds,
      );
    } catch (err) {
      logger.warn({ err }, 'github tracker cache write failed');
    }
  }

  private emitSuccessLog(input: {
    userId: string;
    repoFullName: string;
    number?: number;
    source: TrackerSource;
    cacheHit: boolean;
    startedAt: number;
    itemCount?: number;
    checkCount?: number;
    threadCount?: number;
    truncated?: boolean;
    resource?: string;
  }): void {
    const workspaceId = getWorkspaceContext()?.id ?? null;
    logger.info(
      {
        event: 'github-tracker-read',
        userId: input.userId,
        workspaceId,
        repoFullName: input.repoFullName,
        ...(input.resource ? { resource: input.resource } : {}),
        ...(input.number !== undefined ? { number: input.number } : {}),
        source: input.source,
        cacheHit: input.cacheHit,
        durationMs: this.now() - input.startedAt,
        ...(input.itemCount !== undefined ? { itemCount: input.itemCount } : {}),
        ...(input.checkCount !== undefined ? { checkCount: input.checkCount } : {}),
        ...(input.threadCount !== undefined ? { threadCount: input.threadCount } : {}),
        ...(input.truncated !== undefined ? { truncated: input.truncated } : {}),
      },
      'github tracker read completed',
    );
  }

  private emitFailureLog(input: {
    userId: string;
    repoFullName: string;
    source?: TrackerSource;
    startedAt: number;
    err: GitHubTrackerError;
    resource?: string;
  }): void {
    const workspaceId = getWorkspaceContext()?.id ?? null;
    logger.warn(
      {
        event: 'github-tracker-read-failed',
        userId: input.userId,
        workspaceId,
        repoFullName: input.repoFullName,
        ...(input.resource ? { resource: input.resource } : {}),
        ...(input.source ? { source: input.source } : {}),
        code: input.err.code,
        durationMs: this.now() - input.startedAt,
        err: input.err,
      },
      'github tracker read failed',
    );
  }

  private async callGh<T>(
    auth: GhTrackerAuth,
    action: GhAction,
    params: Record<string, unknown>,
    context: GhErrorContext,
  ): Promise<T> {
    const requestId = `ght_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const payload: Record<string, unknown> = {
      type: 'github:tracker',
      requestId,
      controllerId: auth.controllerId,
      path: auth.path,
      action,
      repoFullName: auth.repoFullName,
    };
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) payload[key] = value;
    }
    try {
      await publish('session:command', payload);
    } catch {
      throw new GitHubTrackerError('GITHUB_GH_UNAVAILABLE');
    }
    const redis = getRedisClient();
    const key = `github:tracker:${requestId}`;
    const deadline = Date.now() + this.ghTimeoutMs;
    for (;;) {
      let raw: string | null = null;
      try {
        raw = await redis.get(key);
      } catch {
        throw new GitHubTrackerError('GITHUB_GH_UNAVAILABLE');
      }
      if (raw !== null && raw !== undefined) {
        await redis.del(key).catch(() => {});
        let parsed: { success?: unknown; data?: unknown; code?: unknown; retryAfterSeconds?: unknown };
        try {
          parsed = JSON.parse(raw) as typeof parsed;
        } catch {
          throw new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
        }
        if (parsed.success === true) {
          return (parsed.data ?? null) as T;
        }
        throw mapGhResultCode(parsed.code, context, parsed.retryAfterSeconds);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new GitHubTrackerError('GITHUB_GH_UNAVAILABLE');
      await this.sleep(Math.min(this.ghPollIntervalMs, remaining));
    }
  }

  private async resolveAuth(input: TrackerAuthInput): Promise<TrackerAuth> {
    return resolveTrackerAuthorization(input);
  }

  private async fetchIssueConnection(
    auth: TrackerAuth,
    repoFullName: string,
    state: 'OPEN' | 'CLOSED' | 'ALL',
    labels: string[],
    page: number,
    perPage: number,
  ): Promise<RepoIssueConnectionData> {
    if (auth.source === 'GITHUB_APP') {
      return githubService.fetchRepoIssuesGraphQL(auth.accountId, repoFullName, {
        state,
        labels,
        page,
        perPage,
        managementUrl: auth.managementUrl,
      });
    }
    const raw = await this.callGh<unknown>(
      auth,
      'issue_list',
      {
        state: state.toLowerCase(),
        ...(labels.length > 0 ? { labels } : {}),
        page,
        perPage,
      },
      'issue_list',
    );
    return normalizeIssueConnection(raw, auth.repoFullName, page, perPage);
  }

  private async fetchIssueDetailData(
    auth: TrackerAuth,
    repoFullName: string,
    number: number,
  ): Promise<RepoIssueDetailData> {
    if (auth.source === 'GITHUB_APP') {
      return githubService.fetchRepoIssueDetail(auth.accountId, repoFullName, number, {
        managementUrl: auth.managementUrl,
      });
    }
    const raw = await this.callGh<unknown>(
      auth,
      'issue_detail',
      { number },
      'issue_detail',
    );
    return normalizeIssueDetail(raw, auth.repoFullName, number);
  }

  private async fetchPullConnection(
    auth: TrackerAuth,
    repoFullName: string,
    state: 'OPEN' | 'CLOSED' | 'ALL',
    page: number,
    perPage: number,
  ): Promise<RepoPullRequestConnectionData> {
    if (auth.source === 'GITHUB_APP') {
      return githubService.fetchRepoPullRequestsREST(auth.accountId, repoFullName, {
        state,
        page,
        perPage,
        managementUrl: auth.managementUrl,
      });
    }
    const raw = await this.callGh<unknown>(
      auth,
      'pr_list',
      { state: state.toLowerCase(), page, perPage },
      'pr_list',
    );
    return normalizePullRequestConnection(raw, auth.repoFullName, page, perPage);
  }

  private async fetchPullDetailData(
    auth: TrackerAuth,
    repoFullName: string,
    number: number,
  ): Promise<RepoPullRequestDetailData> {
    if (auth.source === 'GITHUB_APP') {
      return githubService.fetchRepoPullRequestDetail(auth.accountId, repoFullName, number, {
        managementUrl: auth.managementUrl,
      });
    }
    const raw = await this.callGh<unknown>(
      auth,
      'pr_detail',
      { number },
      'pr_detail',
    );
    return normalizePullRequestDetail(raw, auth.repoFullName, number);
  }

  private async fetchLabelListData(
    auth: TrackerAuth,
    repoFullName: string,
  ): Promise<RepoLabelListData> {
    if (auth.source === 'GITHUB_APP') {
      const raw = await githubService.fetchRepoLabelsREST(auth.accountId, repoFullName, {
        managementUrl: auth.managementUrl,
      });
      return normalizeRepoLabelList(raw.items, raw.truncated);
    }
    const raw = await this.callGh<unknown>(auth, 'label_list', {}, 'label_list');
    const payload = raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
    return normalizeRepoLabelList(payload.items, payload.truncated === true);
  }

  private async withCache<T extends object>(
    userId: string,
    repoFullName: string,
    auth: TrackerAuth,
    cacheKey: string,
    ttlSeconds: number,
    refresh: boolean,
    bypassCache: boolean,
    fetcher: () => Promise<T>,
    logContext: {
    number?: number;
    resource?: string;
    summarize: (data: T) => Record<string, unknown>;
    validate?: (data: T) => boolean;
  },
  ): Promise<T & { source: TrackerSource; fetchedAt: string }> {
    const startedAt = this.now();
    if (!refresh && !bypassCache) {
      const cached = await this.readCache<T & { source?: TrackerSource; fetchedAt?: string }>(cacheKey);
      if (cached) {
        try {
          if (logContext.validate && !logContext.validate(cached)) {
            throw new Error('invalid cached value shape');
          }
          const summary = logContext.summarize(cached);
          this.emitSuccessLog({
            userId,
            repoFullName,
            source: auth.source,
            cacheHit: true,
            startedAt,
            ...(logContext.number !== undefined ? { number: logContext.number } : {}),
            ...(logContext.resource ? { resource: logContext.resource } : {}),
            ...summary,
          });
          return {
            ...cached,
            source: cached.source ?? auth.source,
            fetchedAt: cached.fetchedAt ?? new Date(this.now()).toISOString(),
          };
        } catch (err) {
          logger.warn({ err }, 'github tracker cached value shape invalid, refetching');
          try {
            const redis = getRedisClient();
            await redis.del(cacheKey).catch(() => {});
          } catch {
            // ignore
          }
        }
      }
    }
    let data: T;
    try {
      data = await fetcher();
    } catch (err) {
      const trackerError = err instanceof GitHubTrackerError
        ? err
        : new GitHubTrackerError('GITHUB_UPSTREAM_ERROR');
      this.emitFailureLog({
        userId,
        repoFullName,
        source: auth.source,
        startedAt,
        err: trackerError,
        ...(logContext.resource ? { resource: logContext.resource } : {}),
      });
      throw trackerError;
    }
    const fetchedAt = new Date(this.now()).toISOString();
    const result = { ...data, source: auth.source, fetchedAt } as T & {
      source: TrackerSource;
      fetchedAt: string;
    };
    await this.writeCache(cacheKey, result, auth.source, ttlSeconds);
    this.emitSuccessLog({
      userId,
      repoFullName,
      source: auth.source,
      cacheHit: false,
      startedAt,
      ...(logContext.number !== undefined ? { number: logContext.number } : {}),
      ...(logContext.resource ? { resource: logContext.resource } : {}),
      ...logContext.summarize(result),
    });
    return result;
  }

  async repoIssues(
    userId: string,
    args: RepoListStateArgs,
  ): Promise<RepoIssueConnectionResult> {
    const repoFullName = validateRepoFullName(args.repoFullName);
    const state = validateState(args.state);
    const labels = validateLabels(args.labels);
    const { page, perPage } = validatePagination(args.page, args.perPage);
    validatePair(args.controllerId, args.workingDirectoryId);
    const auth = await this.resolveAuth({
      userId,
      repoFullName,
      controllerId: args.controllerId,
      workingDirectoryId: args.workingDirectoryId,
    });
    const key = trackerCacheKey(auth, userId, {
      kind: 'issues',
      repoFullName,
      state,
      labels,
      page,
      perPage,
    });
    return this.withCache(
      userId,
      repoFullName,
      auth,
      key,
      TRACKER_LIST_TTL_SECONDS,
      args.refresh === true,
      false,
      () => this.fetchIssueConnection(auth, repoFullName, state, labels, page, perPage),
      {
        summarize: (data) => ({ itemCount: data.items.length, truncated: data.hasMore }),
        validate: (data) =>
          Array.isArray(data.items)
          && typeof data.page === 'number'
          && typeof data.perPage === 'number'
          && typeof data.hasMore === 'boolean',
      },
    );
  }

  async repoIssueDetail(
    userId: string,
    args: RepoDetailArgs,
  ): Promise<RepoIssueDetailResult> {
    const repoFullName = validateRepoFullName(args.repoFullName);
    const number = validatePositiveNumber(args.number, 'number');
    validatePair(args.controllerId, args.workingDirectoryId);
    const auth = await this.resolveAuth({
      userId,
      repoFullName,
      controllerId: args.controllerId,
      workingDirectoryId: args.workingDirectoryId,
    });
    const key = trackerCacheKey(auth, userId, { kind: 'issue', repoFullName, number });
    return this.withCache(
      userId,
      repoFullName,
      auth,
      key,
      TRACKER_DETAIL_TTL_SECONDS,
      args.refresh === true,
      false,
      () => this.fetchIssueDetailData(auth, repoFullName, number),
      {
        number,
        summarize: (data) => ({
          itemCount: data.comments.length,
          truncated: data.commentsTruncated,
        }),
        validate: (data) =>
          Boolean(data.issue)
          && Array.isArray(data.comments)
          && typeof data.commentsTruncated === 'boolean',
      },
    );
  }

  async repoLabels(
    userId: string,
    args: RepoLabelsArgs,
  ): Promise<RepoLabelListResult> {
    const repoFullName = validateRepoFullName(args.repoFullName);
    validatePair(args.controllerId, args.workingDirectoryId);
    const auth = await this.resolveAuth({
      userId,
      repoFullName,
      controllerId: args.controllerId,
      workingDirectoryId: args.workingDirectoryId,
    });
    const key = trackerCacheKey(auth, userId, { kind: 'labels', repoFullName });
    return this.withCache(
      userId,
      repoFullName,
      auth,
      key,
      TRACKER_LABELS_TTL_SECONDS,
      args.refresh === true,
      false,
      () => this.fetchLabelListData(auth, repoFullName),
      {
        resource: 'labels',
        summarize: (data) => ({ itemCount: data.items.length, truncated: data.truncated }),
        validate: (data) => Array.isArray(data.items) && typeof data.truncated === 'boolean',
      },
    );
  }

  async repoPullRequests(
    userId: string,
    args: RepoPullListStateArgs,
  ): Promise<RepoPullRequestConnectionResult> {
    const repoFullName = validateRepoFullName(args.repoFullName);
    const state = validateState(args.state);
    const { page, perPage } = validatePagination(args.page, args.perPage);
    validatePair(args.controllerId, args.workingDirectoryId);
    const auth = await this.resolveAuth({
      userId,
      repoFullName,
      controllerId: args.controllerId,
      workingDirectoryId: args.workingDirectoryId,
    });
    const key = trackerCacheKey(auth, userId, {
      kind: 'prs',
      repoFullName,
      state,
      page,
      perPage,
    });
    return this.withCache(
      userId,
      repoFullName,
      auth,
      key,
      TRACKER_LIST_TTL_SECONDS,
      args.refresh === true,
      false,
      () => this.fetchPullConnection(auth, repoFullName, state, page, perPage),
      {
        summarize: (data) => ({ itemCount: data.items.length, truncated: data.hasMore }),
        validate: (data) =>
          Array.isArray(data.items)
          && typeof data.page === 'number'
          && typeof data.perPage === 'number'
          && typeof data.hasMore === 'boolean',
      },
    );
  }

  async repoPullRequestDetail(
    userId: string,
    args: RepoDetailArgs,
  ): Promise<RepoPullRequestDetailResult> {
    const repoFullName = validateRepoFullName(args.repoFullName);
    const number = validatePositiveNumber(args.number, 'number');
    validatePair(args.controllerId, args.workingDirectoryId);
    const auth = await this.resolveAuth({
      userId,
      repoFullName,
      controllerId: args.controllerId,
      workingDirectoryId: args.workingDirectoryId,
    });
    const key = trackerCacheKey(auth, userId, { kind: 'pr', repoFullName, number });
    return this.withCache(
      userId,
      repoFullName,
      auth,
      key,
      TRACKER_DETAIL_TTL_SECONDS,
      args.refresh === true,
      false,
      () => this.fetchPullDetailData(auth, repoFullName, number),
      {
        number,
        summarize: (data) => ({
          checkCount: data.checkRuns.length,
          threadCount: data.reviewThreads.length,
          truncated: data.checkRunsTruncated || data.reviewThreadsTruncated,
        }),
        validate: (data) =>
          Boolean(data.pullRequest)
          && Array.isArray(data.checkRuns)
          && Array.isArray(data.reviewThreads),
      },
    );
  }

  /** 会话 PR 页签查询：App 优先 / 会话上下文 gh 回退；缓存键使用 session:{sessionId} 上下文隔离。 */
  async repoPullRequestDetailForSession(
    userId: string,
    input: {
      sessionId: string;
      repoFullName: string;
      number: number;
      sessionPath?: string | null;
      refresh?: boolean;
      bypassCache?: boolean;
    },
  ): Promise<RepoPullRequestDetailResult> {
    const repoFullName = validateRepoFullName(input.repoFullName);
    const number = validatePositiveNumber(input.number, 'number');
    const auth = await this.resolveAuth({
      userId,
      repoFullName,
      sessionId: input.sessionId,
      sessionPath: input.sessionPath,
    });
    const key = trackerCacheKey(auth, userId, { kind: 'pr', repoFullName, number });
    return this.withCache(
      userId,
      repoFullName,
      auth,
      key,
      TRACKER_DETAIL_TTL_SECONDS,
      input.refresh === true,
      input.bypassCache === true,
      () => this.fetchPullDetailData(auth, repoFullName, number),
      {
        number,
        summarize: (data) => ({
          checkCount: data.checkRuns.length,
          threadCount: data.reviewThreads.length,
          truncated: data.checkRunsTruncated || data.reviewThreadsTruncated,
        }),
        validate: (data) =>
          Boolean(data.pullRequest)
          && Array.isArray(data.checkRuns)
          && Array.isArray(data.reviewThreads),
      },
    );
  }

  /** PR 反馈回传复核：永远绕过详情缓存并覆盖最新缓存（失败不覆盖旧缓存/无负缓存）。 */
  async getLatestPullRequestDetailForSession(
    userId: string,
    input: {
      sessionId: string;
      repoFullName: string;
      number: number;
      sessionPath?: string | null;
    },
  ): Promise<RepoPullRequestDetailResult> {
    return this.repoPullRequestDetailForSession(userId, {
      ...input,
      refresh: true,
      bypassCache: true,
    });
  }

  /** 工作目录 → 仓库发现（不缓存授权结论；离线/超时给 GITHUB_GH_UNAVAILABLE）。 */
  async workingDirectoryGitHubRepo(
    userId: string,
    controllerId: string,
    workingDirectoryId: string,
  ): Promise<WorkingDirectoryGitHubRepoResult> {
    const context = await resolveWorkingDirectoryContext(userId, controllerId, workingDirectoryId);
    const repoFullName = context.repoFullName;
    if (repoFullName) {
      const appAuth = await githubService.resolveRepoReadAuthorization(userId, repoFullName);
      if (appAuth) {
        return {
          repoFullName,
          source: 'GITHUB_APP',
          canBrowse: true,
          code: null,
        };
      }
      if (context.online && !context.unavailable) {
        return {
          repoFullName,
          source: 'GH_CLI',
          canBrowse: true,
          code: null,
        };
      }
      return {
        repoFullName,
        source: null,
        canBrowse: false,
        code: 'GITHUB_GH_UNAVAILABLE',
      };
    }
    if (!context.online || context.unavailable) {
      return {
        repoFullName: null,
        source: null,
        canBrowse: false,
        code: 'GITHUB_GH_UNAVAILABLE',
      };
    }
    return { repoFullName: null, source: null, canBrowse: false, code: null };
  }

  /**
   * 按需读取失败 Check 的日志尾部（会话上下文，App/gh 双通道）；不可得/错误/超时返回 null 由提示词降级。
   * 不缓存/不写日志正文。
   */
  async fetchCheckLogTailForSession(
    userId: string,
    input: {
      sessionId: string;
      repoFullName: string;
      sessionPath?: string | null;
      checkRun: Pick<RepoCheckRunData, 'id' | 'url'>;
    },
  ): Promise<string | null> {
    let auth: TrackerAuth;
    try {
      auth = await this.resolveAuth({
        userId,
        repoFullName: input.repoFullName,
        sessionId: input.sessionId,
        sessionPath: input.sessionPath,
      });
    } catch (err) {
      logger.warn(
        { event: 'github-tracker-check-log-auth-failed', userId, code: err instanceof GitHubTrackerError ? err.code : undefined },
        'check log auth failed',
      );
      return null;
    }
    if (auth.source === 'GITHUB_APP') {
      const text = await githubService.fetchCheckRunJobLogTail(
        auth.accountId,
        auth.repoFullName,
        { id: input.checkRun.id, url: input.checkRun.url },
        { managementUrl: auth.managementUrl },
      );
      return text ?? null;
    }
    const ref = githubService.parseActionsJobRef(input.checkRun.url);
    try {
      const raw = await this.callGh<{ text?: unknown }>(
        auth,
        'check_log',
        {
          checkRunId: input.checkRun.id,
          ...(ref?.jobId ? { jobId: ref.jobId } : {}),
          ...(ref?.runId ? { runId: ref.runId } : {}),
        },
        'check_log',
      );
      const text = typeof raw?.text === 'string' && raw.text.length > 0 ? raw.text : null;
      if (!text) return null;
      return Buffer.byteLength(text, 'utf8') <= CHECK_LOG_TAIL_MAX_BYTES
        ? text
        : truncateUtf8TailWithMarker(text, CHECK_LOG_TAIL_MAX_BYTES);
    } catch (err) {
      logger.warn(
        {
          event: 'github-tracker-check-log-unavailable',
          sessionId: input.sessionId,
          code: err instanceof GitHubTrackerError ? err.code : undefined,
        },
        'check log unavailable, fallback to check output summary',
      );
      return null;
    }
  }
}

export const githubTrackerService = new GitHubTrackerService();

export type { GitHubTrackerErrorCodeValue };
