import { execFile } from 'child_process';
import { logger as rootLogger, type ObservationLogger } from './observability/logger.js';

export const GITHUB_TRACKER_TIMEOUT_MS = 10_000;
export const GITHUB_TRACKER_MAX_BUFFER = 1024 * 1024;
export const GITHUB_TRACKER_LOG_TAIL_BYTES = 8192;
const LOG_TAIL_PREFIX = '…（日志前部已截断）\n';

const ACTIONS = new Set([
  'issue_list',
  'issue_detail',
  'pr_list',
  'pr_detail',
  'check_log',
  'label_list',
]);
const ALLOWED_KEYS = new Set([
  'type',
  'requestId',
  'controllerId',
  'path',
  'action',
  'repoFullName',
  'number',
  'state',
  'labels',
  'page',
  'perPage',
  'checkRunId',
  'jobId',
  'runId',
  '_meta',
]);
const REPO_FULL_NAME_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const FAILURE_CONCLUSIONS = new Set([
  'FAILURE',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'CANCELLED',
  'STARTUP_FAILURE',
]);
const CONCLUSION_VALUES = new Set([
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

export interface GhExecResult {
  stdout: string;
  stderr: string;
}

export interface GhExecOptions {
  cwd?: string;
  timeout?: number;
  maxBuffer?: number;
}

export type GhExecFn = (
  file: string,
  args: string[],
  options: GhExecOptions,
) => Promise<GhExecResult>;

export interface GitHubTrackerPayload {
  requestId?: unknown;
  controllerId?: unknown;
  path?: unknown;
  action?: unknown;
  repoFullName?: unknown;
  number?: unknown;
  state?: unknown;
  labels?: unknown;
  page?: unknown;
  perPage?: unknown;
  checkRunId?: unknown;
  jobId?: unknown;
  runId?: unknown;
  _meta?: unknown;
}

export interface GitHubTrackerResult {
  success: boolean;
  data?: unknown;
  code?: string;
  error?: string;
  retryAfterSeconds?: number;
}

function defaultRunFile(
  file: string,
  args: string[],
  options: GhExecOptions,
): Promise<GhExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeout ?? GITHUB_TRACKER_TIMEOUT_MS,
        maxBuffer: options.maxBuffer ?? GITHUB_TRACKER_MAX_BUFFER,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error) {
          const enriched = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string };
          enriched.stdout = String(stdout ?? '');
          enriched.stderr = String(stderr ?? '');
          reject(enriched);
          return;
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
      },
    );
  });
}

function safeMessageForCode(code: string): string {
  switch (code) {
    case 'GH_UNAVAILABLE':
      return 'github cli unavailable';
    case 'GH_SCOPE_INSUFFICIENT':
      return 'github scope insufficient';
    case 'GH_RATE_LIMITED':
      return 'github rate limited';
    case 'GH_NOT_FOUND':
      return 'github not found';
    case 'INVALID_PAYLOAD':
      return 'invalid payload';
    default:
      return 'github upstream error';
  }
}

function failure(code: string, retryAfterSeconds?: number): GitHubTrackerResult {
  return {
    success: false,
    code,
    error: safeMessageForCode(code),
    ...(typeof retryAfterSeconds === 'number' ? { retryAfterSeconds } : {}),
  };
}

/** UTF-8 安全尾部截断（不切裂多字节字符）；保留尾部 ≤8KB 并加前缀标注。 */
export function formatGithubLogTail(
  raw: string,
  maxBytes = GITHUB_TRACKER_LOG_TAIL_BYTES,
): { text: string; truncated: boolean } {
  const buffer = Buffer.from(raw, 'utf8');
  if (buffer.length <= maxBytes) return { text: raw, truncated: false };
  const markerBytes = Buffer.byteLength(LOG_TAIL_PREFIX, 'utf8');
  const allowed = Math.max(0, maxBytes - markerBytes);
  let start = buffer.length - allowed;
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1;
  return {
    text: `${LOG_TAIL_PREFIX}${buffer.subarray(start).toString('utf8')}`,
    truncated: true,
  };
}

function truncateHead(raw: string, maxBytes: number, marker = '…（已截断）'): string {
  const buffer = Buffer.from(raw, 'utf8');
  if (buffer.length <= maxBytes) return raw;
  const markerBytes = Buffer.byteLength(marker, 'utf8');
  let end = Math.max(0, maxBytes - markerBytes);
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return `${buffer.subarray(0, end).toString('utf8')}${marker}`;
}

function normalizeRepositoryFromOrigin(originUrl: string | null | undefined): string | null {
  const raw = typeof originUrl === 'string' ? originUrl.trim() : '';
  if (!raw) return null;
  let host = '';
  let path = '';
  const sshMatch = raw.match(/^git@([^:]+):(.+)$/);
  const sshUrlMatch = raw.match(/^ssh:\/\/[^/]+\/(.+)$/);
  if (sshMatch) {
    host = sshMatch[1];
    path = sshMatch[2];
  } else if (sshUrlMatch) {
    try {
      host = new URL(raw).hostname;
    } catch {
      return null;
    }
    path = sshUrlMatch[1];
  } else {
    try {
      const parsed = new URL(raw);
      host = parsed.hostname;
      path = parsed.pathname.replace(/^\/+/, '');
    } catch {
      return null;
    }
  }
  if (host.toLowerCase() !== 'github.com') return null;
  const segments = path.replace(/\.git$/i, '').replace(/\/+$/, '').split('/').filter(Boolean);
  if (segments.length !== 2) return null;
  return `${segments[0]}/${segments[1]}`.toLowerCase();
}

function parsePositiveIntString(value: unknown): string | null {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === 'string' && /^\d{1,30}$/.test(value.trim())) return value.trim();
  return null;
}

function parseActionsJobUrl(url: string | null | undefined): { jobId: string; runId?: string } | null {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return null;
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 7 || segments[2] !== 'actions' || segments[3] !== 'runs' || segments[5] !== 'job') {
      return null;
    }
    if (!/^\d+$/.test(segments[4]) || !/^\d+$/.test(segments[6])) return null;
    return { jobId: segments[6], runId: segments[4] };
  } catch {
    return null;
  }
}

function parseJsonOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

function mapAuthor(raw: unknown): { login: string | null; avatarUrl: string | null } {
  if (!raw || typeof raw !== 'object') return { login: null, avatarUrl: null };
  const author = raw as Record<string, unknown>;
  return {
    login: typeof author.login === 'string' ? author.login : null,
    avatarUrl:
      typeof author.avatarUrl === 'string'
        ? author.avatarUrl
        : typeof author.avatar_url === 'string'
          ? author.avatar_url
          : null,
  };
}

const LABEL_LIST_LIMIT = 500;
const LABEL_NAME_MAX_CHARS = 50;
const LABEL_DESCRIPTION_MAX_CHARS = 200;
const LABEL_DESCRIPTION_TRUNCATED_MARKER = '…（已截断）';
const LABEL_HEX_COLOR_PATTERN = /^[0-9a-fA-F]{6}$/;

function normalizeGhLabelColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim().replace(/^#/, '');
  if (!LABEL_HEX_COLOR_PATTERN.test(value)) return null;
  return value.toLowerCase();
}

function normalizeGhLabelDescription(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const chars = Array.from(trimmed);
  if (chars.length <= LABEL_DESCRIPTION_MAX_CHARS) return trimmed;
  const markerChars = Array.from(LABEL_DESCRIPTION_TRUNCATED_MARKER);
  const keep = Math.max(0, LABEL_DESCRIPTION_MAX_CHARS - markerChars.length);
  return `${chars.slice(0, keep).join('')}${LABEL_DESCRIPTION_TRUNCATED_MARKER}`;
}

function normalizeGhLabels(rows: unknown[]) {
  const deduped: Array<{ name: string; color: string | null; description: string | null }> = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const record = row as Record<string, unknown>;
    if (typeof record.name !== 'string') continue;
    const name = record.name.trim();
    if (!name || Array.from(name).length > LABEL_NAME_MAX_CHARS) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push({
      name,
      color: normalizeGhLabelColor(record.color),
      description: normalizeGhLabelDescription(record.description),
    });
  }
  deduped.sort((a, b) => {
    const aKey = a.name.toLowerCase();
    const bKey = b.name.toLowerCase();
    if (aKey < bKey) return -1;
    if (aKey > bKey) return 1;
    return 0;
  });
  return {
    items: deduped.slice(0, LABEL_LIST_LIMIT),
    truncated: rows.length > LABEL_LIST_LIMIT,
  };
}

function mapGhIssue(raw: Record<string, unknown>, repoFullName: string) {
  const author = mapAuthor(raw.author);
  const number = Number(raw.number ?? 0);
  const labels = Array.isArray(raw.labels)
    ? raw.labels
        .filter((label): label is Record<string, unknown> => Boolean(label) && typeof label === 'object')
        .map((label) => ({
          name: String(label.name ?? ''),
          color: typeof label.color === 'string' ? label.color : null,
          description: typeof label.description === 'string' ? label.description : null,
        }))
    : [];
  const comments = Array.isArray(raw.comments) ? raw.comments : [];
  return {
    id: String(raw.id ?? `${repoFullName}#${number}`),
    repoFullName,
    number,
    title: String(raw.title ?? ''),
    state: String(raw.state ?? 'OPEN').toUpperCase() === 'CLOSED' ? 'CLOSED' : 'OPEN',
    authorLogin: author.login,
    authorAvatarUrl: author.avatarUrl,
    labels,
    commentCount: comments.length,
    createdAt: String(raw.createdAt ?? raw.created_at ?? new Date(0).toISOString()),
    updatedAt: String(raw.updatedAt ?? raw.updated_at ?? new Date(0).toISOString()),
    url: String(raw.url ?? `https://github.com/${repoFullName}/issues/${number}`),
  };
}

function mapGhIssueComment(raw: Record<string, unknown>) {
  const author = mapAuthor(raw.author);
  const createdAt = String(raw.createdAt ?? raw.created_at ?? new Date(0).toISOString());
  return {
    id: String(raw.id ?? `${createdAt}-${author.login ?? 'unknown'}`),
    authorLogin: author.login,
    authorAvatarUrl: author.avatarUrl,
    body: String(raw.body ?? ''),
    createdAt,
    updatedAt: String(raw.updatedAt ?? raw.updated_at ?? createdAt),
    url: typeof raw.url === 'string' ? raw.url : null,
  };
}

function mapGhPullRequest(raw: Record<string, unknown>, repoFullName: string) {
  const number = Number(raw.number ?? 0);
  const author = mapAuthor(raw.author);
  const rawState = String(raw.state ?? 'OPEN').toUpperCase();
  const state = rawState === 'MERGED' ? 'MERGED' : rawState === 'CLOSED' ? 'CLOSED' : 'OPEN';
  return {
    id: String(raw.id ?? `${repoFullName}#${number}`),
    repoFullName,
    number,
    title: String(raw.title ?? ''),
    state,
    draft: raw.isDraft === true || raw.draft === true,
    authorLogin: author.login,
    authorAvatarUrl: author.avatarUrl,
    headBranch: String(raw.headRefName ?? raw.headRef ?? ''),
    baseBranch: String(raw.baseRefName ?? raw.baseRef ?? ''),
    createdAt: String(raw.createdAt ?? raw.created_at ?? new Date(0).toISOString()),
    updatedAt: String(raw.updatedAt ?? raw.updated_at ?? new Date(0).toISOString()),
    url: String(raw.url ?? `https://github.com/${repoFullName}/pull/${number}`),
  };
}

function normalizeCheckRun(raw: Record<string, unknown>) {
  const output = (raw.output ?? {}) as Record<string, unknown>;
  const summary =
    typeof output.summary === 'string'
      ? output.summary
      : typeof output.title === 'string'
        ? output.title
        : typeof raw.summary === 'string'
          ? raw.summary
          : null;
  const text = typeof output.text === 'string' ? output.text : null;
  const excerpt = summary ?? text;
  const rawStatus = String(raw.status ?? '').toUpperCase();
  const status =
    rawStatus === 'IN_PROGRESS' || rawStatus === 'COMPLETED' || rawStatus === 'QUEUED'
      ? rawStatus
      : 'QUEUED';
  const rawConclusion = typeof raw.conclusion === 'string' ? raw.conclusion.toUpperCase() : null;
  const conclusion =
    rawConclusion && CONCLUSION_VALUES.has(rawConclusion) ? rawConclusion : null;
  return {
    id: String(raw.id ?? ''),
    name: String(raw.name ?? ''),
    status,
    conclusion,
    summary: summary === null ? null : truncateHead(summary, 2048),
    failureExcerpt: excerpt === null ? null : truncateHead(excerpt, 2048),
    url:
      typeof raw.details_url === 'string'
        ? raw.details_url
        : typeof raw.html_url === 'string'
          ? raw.html_url
          : null,
    startedAt: typeof raw.started_at === 'string' ? raw.started_at : null,
    completedAt: typeof raw.completed_at === 'string' ? raw.completed_at : null,
  };
}

function sortChecks<T extends { conclusion: string | null; completedAt: string | null; name: string }>(
  checks: T[],
): void {
  const rank = (check: T): number =>
    check.conclusion && FAILURE_CONCLUSIONS.has(check.conclusion) ? 0 : 1;
  checks.sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    const aTime = a.completedAt ? Date.parse(a.completedAt) : 0;
    const bTime = b.completedAt ? Date.parse(b.completedAt) : 0;
    if (bTime !== aTime) return bTime - aTime;
    return a.name.localeCompare(b.name);
  });
}

function classifyGhError(error: unknown): GitHubTrackerResult {
  const err = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; killed?: boolean; signal?: string };
  if (
    err?.code === 'ENOENT' ||
    err?.code === 'EACCES' ||
    err?.killed === true ||
    err?.signal === 'SIGTERM'
  ) {
    return failure('GH_UNAVAILABLE');
  }
  const output = `${err?.stderr ?? ''}\n${err?.stdout ?? ''}\n${err?.message ?? ''}`;
  const lower = output.toLowerCase();
  if (/rate limit|too many requests|\b429\b/.test(lower)) {
    const retryMatch = lower.match(/retry-after:\s*(\d+)/);
    return failure(
      'GH_RATE_LIMITED',
      retryMatch ? Number(retryMatch[1]) : undefined,
    );
  }
  if (/not logged in|bad credentials|authentication|requires authentication|\b401\b/.test(lower)) {
    return failure('GH_UNAVAILABLE');
  }
  if (/\b403\b|forbidden|insufficient|scope|resource not accessible|not accessible|permission/.test(lower)) {
    return failure('GH_SCOPE_INSUFFICIENT');
  }
  if (/\b404\b|not found|could not resolve|no pull requests found/.test(lower)) {
    return failure('GH_NOT_FOUND');
  }
  return failure('GH_UNAVAILABLE');
}

function isErrorNotFound(error: unknown): boolean {
  const err = error as { stderr?: string; stdout?: string; message?: string };
  const text = `${err?.stderr ?? ''}\n${err?.stdout ?? ''}\n${err?.message ?? ''}`.toLowerCase();
  return /\b404\b|not found|could not resolve/.test(text);
}

function validatePayload(data: unknown): { ok: true; value: Required<Pick<GitHubTrackerPayload, 'requestId' | 'path' | 'action' | 'repoFullName'>> & GitHubTrackerPayload } | { ok: false } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false };
  const payload = data as Record<string, unknown>;
  for (const key of Object.keys(payload)) {
    if (!ALLOWED_KEYS.has(key)) return { ok: false };
  }
  if (typeof payload.requestId !== 'string' || !payload.requestId.trim() || payload.requestId.length > 256) {
    return { ok: false };
  }
  if (typeof payload.action !== 'string' || !ACTIONS.has(payload.action)) return { ok: false };
  if (typeof payload.path !== 'string' || !payload.path.trim() || payload.path.length > 4096) {
    return { ok: false };
  }
  if (
    typeof payload.repoFullName !== 'string' ||
    !REPO_FULL_NAME_PATTERN.test(payload.repoFullName.trim())
  ) {
    return { ok: false };
  }
  if (payload.state !== undefined && !['open', 'closed', 'all'].includes(String(payload.state))) {
    return { ok: false };
  }
  if (payload.number !== undefined) {
    if (typeof payload.number !== 'number' || !Number.isInteger(payload.number) || payload.number <= 0) {
      return { ok: false };
    }
  }
  if ((payload.action === 'issue_detail' || payload.action === 'pr_detail') && payload.number === undefined) {
    return { ok: false };
  }
  if (payload.page !== undefined) {
    if (typeof payload.page !== 'number' || !Number.isInteger(payload.page) || payload.page < 1 || payload.page > 1000) {
      return { ok: false };
    }
  }
  if (payload.perPage !== undefined) {
    if (typeof payload.perPage !== 'number' || !Number.isInteger(payload.perPage) || payload.perPage < 1 || payload.perPage > 50) {
      return { ok: false };
    }
  }
  if (payload.labels !== undefined) {
    if (
      !Array.isArray(payload.labels) ||
      payload.labels.length > 10 ||
      payload.labels.some(
        (label) =>
          typeof label !== 'string' || !label.trim() || Array.from(label.trim()).length > 50,
      )
    ) {
      return { ok: false };
    }
  }
  if (payload.checkRunId !== undefined) {
    if (
      typeof payload.checkRunId !== 'string' ||
      !payload.checkRunId.trim() ||
      payload.checkRunId.length > 128 ||
      !/^[A-Za-z0-9_.:-]+$/.test(payload.checkRunId.trim())
    ) {
      return { ok: false };
    }
  }
  if (payload.jobId !== undefined && !parsePositiveIntString(payload.jobId)) return { ok: false };
  if (payload.runId !== undefined && !parsePositiveIntString(payload.runId)) return { ok: false };
  if (payload.action === 'check_log' && !payload.checkRunId && !payload.jobId) return { ok: false };
  return { ok: true, value: payload as never };
}

export class GitHubTrackerHandler {
  private readonly log: ObservationLogger;
  private readonly exec: GhExecFn;

  constructor(logger?: ObservationLogger, exec: GhExecFn = defaultRunFile) {
    this.log = logger ?? rootLogger.child({ component: 'github-tracker-handler' });
    this.exec = exec;
  }

  private async runGh(path: string, args: string[]): Promise<GhExecResult> {
    return this.exec('gh', args, {
      cwd: path,
      timeout: GITHUB_TRACKER_TIMEOUT_MS,
      maxBuffer: GITHUB_TRACKER_MAX_BUFFER,
    });
  }

  private async assertRepoMatchesPath(path: string, repoFullName: string): Promise<boolean> {
    try {
      const { stdout } = await this.exec('git', ['remote', 'get-url', 'origin'], {
        cwd: path,
        timeout: GITHUB_TRACKER_TIMEOUT_MS,
        maxBuffer: GITHUB_TRACKER_MAX_BUFFER,
      });
      const normalized = normalizeRepositoryFromOrigin(stdout);
      return Boolean(normalized) && normalized === repoFullName.trim().toLowerCase();
    } catch {
      return false;
    }
  }

  async handle(rawData: unknown): Promise<GitHubTrackerResult> {
    const startedAt = Date.now();
    const validation = validatePayload(rawData);
    if (!validation.ok) {
      this.log.warn({ event: 'invalid-gh-tracker-payload' }, 'github:tracker invalid payload');
      return failure('INVALID_PAYLOAD');
    }
    const payload = validation.value;
    const action = String(payload.action);
    const path = String(payload.path);
    const repoFullName = String(payload.repoFullName).trim();
    try {
      if (!(await this.assertRepoMatchesPath(path, repoFullName))) {
        this.log.warn(
          { event: 'gh-tracker-repo-mismatch', requestId: String(payload.requestId), action },
          'github:tracker repository does not match path origin',
        );
        return failure('INVALID_PAYLOAD');
      }
      let result: GitHubTrackerResult;
      switch (action) {
        case 'issue_list':
          result = await this.handleIssueList(payload, path, repoFullName);
          break;
        case 'issue_detail':
          result = await this.handleIssueDetail(payload, path, repoFullName);
          break;
        case 'pr_list':
          result = await this.handlePrList(payload, path, repoFullName);
          break;
        case 'pr_detail':
          result = await this.handlePrDetail(payload, path, repoFullName);
          break;
        case 'check_log':
          result = await this.handleCheckLog(payload, path, repoFullName);
          break;
        case 'label_list':
          result = await this.handleLabelList(path, repoFullName);
          break;
        default:
          result = failure('INVALID_PAYLOAD');
      }
      this.log.info(
        {
          event: 'gh-tracker-handled',
          requestId: String(payload.requestId),
          action,
          success: result.success,
          ...(result.code ? { code: result.code } : {}),
          durationMs: Date.now() - startedAt,
        },
        'github:tracker request handled',
      );
      return result;
    } catch (err) {
      const result = classifyGhError(err);
      this.log.warn(
        {
          event: 'gh-tracker-failed',
          requestId: String(payload.requestId),
          action,
          code: result.code,
          durationMs: Date.now() - startedAt,
        },
        'github:tracker request failed',
      );
      return result;
    }
  }

  private async handleIssueList(
    payload: GitHubTrackerPayload,
    path: string,
    repoFullName: string,
  ): Promise<GitHubTrackerResult> {
    const state = typeof payload.state === 'string' ? payload.state : 'open';
    const page = typeof payload.page === 'number' ? payload.page : 1;
    const perPage = typeof payload.perPage === 'number' ? payload.perPage : 20;
    const labels = Array.isArray(payload.labels)
      ? (payload.labels as string[]).map((label) => label.trim())
      : [];
    const args = [
      'issue',
      'list',
      '--repo',
      repoFullName,
      '--state',
      state,
      '--json',
      'number,title,state,author,labels,comments,createdAt,updatedAt,url',
    ];
    for (const label of labels) args.push('--label', label);
    args.push('--limit', String(page * perPage + 1));
    const { stdout } = await this.runGh(path, args);
    const parsed = parseJsonOutput(stdout);
    if (!Array.isArray(parsed)) return failure('GH_UNAVAILABLE');
    const start = (page - 1) * perPage;
    const end = start + perPage;
    const rows = parsed as Array<Record<string, unknown>>;
    const items = rows
      .slice(start, end)
      .map((row) => mapGhIssue(row, repoFullName));
    return {
      success: true,
      data: {
        items,
        page,
        perPage,
        hasMore: rows.length > end,
      },
    };
  }

  private async handleIssueDetail(
    payload: GitHubTrackerPayload,
    path: string,
    repoFullName: string,
  ): Promise<GitHubTrackerResult> {
    const number = Number(payload.number);
    const args = [
      'issue',
      'view',
      String(number),
      '--repo',
      repoFullName,
      '--json',
      'number,title,state,author,labels,body,comments,createdAt,updatedAt,url',
    ];
    const { stdout } = await this.runGh(path, args);
    const parsed = parseJsonOutput(stdout);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return failure('GH_UNAVAILABLE');
    }
    const raw = parsed as Record<string, unknown>;
    const rawComments = Array.isArray(raw.comments)
      ? (raw.comments as Array<Record<string, unknown>>)
      : [];
    const commentsTruncated = rawComments.length > 100;
    const comments = rawComments.slice(0, 100).map(mapGhIssueComment);
    const issue = mapGhIssue(
      { ...raw, commentCount: rawComments.length },
      repoFullName,
    );
    return {
      success: true,
      data: {
        repoFullName,
        issue,
        body: String(raw.body ?? ''),
        comments,
        commentsTruncated,
      },
    };
  }

  private async handlePrList(
    payload: GitHubTrackerPayload,
    path: string,
    repoFullName: string,
  ): Promise<GitHubTrackerResult> {
    const state = typeof payload.state === 'string' ? payload.state : 'open';
    const page = typeof payload.page === 'number' ? payload.page : 1;
    const perPage = typeof payload.perPage === 'number' ? payload.perPage : 20;
    const args = [
      'pr',
      'list',
      '--repo',
      repoFullName,
      '--state',
      state,
      '--json',
      'number,title,state,isDraft,author,headRefName,baseRefName,createdAt,updatedAt,url',
      '--limit',
      String(page * perPage + 1),
    ];
    const { stdout } = await this.runGh(path, args);
    const parsed = parseJsonOutput(stdout);
    if (!Array.isArray(parsed)) return failure('GH_UNAVAILABLE');
    const start = (page - 1) * perPage;
    const end = start + perPage;
    const rows = parsed as Array<Record<string, unknown>>;
    const items = rows
      .slice(start, end)
      .map((row) => mapGhPullRequest(row, repoFullName));
    return {
      success: true,
      data: {
        items,
        page,
        perPage,
        hasMore: rows.length > end,
      },
    };
  }

  private async handlePrDetail(
    payload: GitHubTrackerPayload,
    path: string,
    repoFullName: string,
  ): Promise<GitHubTrackerResult> {
    const number = Number(payload.number);
    const args = [
      'pr',
      'view',
      String(number),
      '--repo',
      repoFullName,
      '--json',
      'number,title,state,isDraft,author,body,additions,deletions,changedFiles,commits,comments,createdAt,updatedAt,url,headRefName,baseRefName,headRefOid',
    ];
    const { stdout } = await this.runGh(path, args);
    const parsed = parseJsonOutput(stdout);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return failure('GH_UNAVAILABLE');
    }
    const raw = parsed as Record<string, unknown>;
    const pullRequest = mapGhPullRequest(raw, repoFullName);
    const rawComments = Array.isArray(raw.comments)
      ? (raw.comments as Array<Record<string, unknown>>)
      : [];
    const comments = rawComments.slice(0, 100).map(mapGhIssueComment);
    const headSha = typeof raw.headRefOid === 'string' ? raw.headRefOid.trim() : '';
    const [owner, name] = repoFullName.split('/');

    let reviewThreads: unknown[] = [];
    let reviewThreadsTruncated = false;
    try {
      const query = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){pageInfo{hasNextPage}nodes{id isResolved isOutdated path line originalLine diffHunk comments(first:50){nodes{id body author{login avatarUrl} createdAt url}}}}}}}`;
      const { stdout: graphStdout } = await this.runGh(path, [
        'api',
        'graphql',
        '-f',
        `query=${query}`,
        '-F',
        `owner=${owner}`,
        '-F',
        `name=${name}`,
        '-F',
        `number=${number}`,
      ]);
      const graph = parseJsonOutput(graphStdout) as {
        data?: { repository?: { pullRequest?: { reviewThreads?: { pageInfo?: { hasNextPage?: unknown }; nodes?: Array<Record<string, unknown>> } } } };
      } | null;
      const conn = graph?.data?.repository?.pullRequest?.reviewThreads;
      const nodes = Array.isArray(conn?.nodes) ? conn!.nodes : [];
      reviewThreadsTruncated = conn?.pageInfo?.hasNextPage === true || nodes.length > 100;
      reviewThreads = nodes.slice(0, 100).map((node) => {
        const rawCommentNodes = Array.isArray((node.comments as Record<string, unknown> | undefined)?.nodes)
          ? ((node.comments as Record<string, unknown>).nodes as Array<Record<string, unknown>>)
          : [];
        const threadComments = rawCommentNodes
          .slice(0, 50)
          .map((comment) => {
            const author = mapAuthor(comment.author);
            return {
              id: String(comment.id ?? ''),
              authorLogin: author.login,
              authorAvatarUrl: author.avatarUrl,
              body: String(comment.body ?? ''),
              createdAt: String(comment.createdAt ?? new Date(0).toISOString()),
              url: typeof comment.url === 'string' ? comment.url : null,
            };
          })
          .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
        const first = threadComments[0];
        return {
          id: String(node.id ?? ''),
          path: String(node.path ?? ''),
          line:
            typeof node.line === 'number'
              ? node.line
              : typeof node.originalLine === 'number'
                ? node.originalLine
                : null,
          side: null,
          diffHunk: String(node.diffHunk ?? ''),
          body: first?.body ?? '',
          authorLogin: first?.authorLogin ?? null,
          isResolved: node.isResolved === true,
          isOutdated: node.isOutdated === true,
          comments: threadComments,
          url: first?.url ?? null,
        };
      });
    } catch {
      reviewThreads = [];
      reviewThreadsTruncated = false;
    }

    let checkRuns: ReturnType<typeof normalizeCheckRun>[] = [];
    let checkRunsTruncated = false;
    if (headSha) {
      try {
        const { stdout: checksStdout } = await this.runGh(path, [
          'api',
          `repos/${repoFullName}/commits/${headSha}/check-runs?per_page=100`,
        ]);
        const checksJson = parseJsonOutput(checksStdout) as {
          total_count?: unknown;
          check_runs?: unknown;
        } | null;
        const rows = Array.isArray(checksJson?.check_runs)
          ? (checksJson!.check_runs as Array<Record<string, unknown>>)
          : [];
        const total = Number(checksJson?.total_count ?? rows.length);
        checkRuns = rows.slice(0, 100).map(normalizeCheckRun);
        sortChecks(checkRuns);
        checkRunsTruncated = total > checkRuns.length || rows.length > 100;
      } catch {
        checkRuns = [];
        checkRunsTruncated = false;
      }
    }
    return {
      success: true,
      data: {
        repoFullName,
        pullRequest,
        body: String(raw.body ?? ''),
        additions: Number(raw.additions ?? 0),
        deletions: Number(raw.deletions ?? 0),
        changedFiles: Number(raw.changedFiles ?? 0),
        commits: Number(raw.commits ?? 0),
        comments,
        reviewThreads,
        checkRuns,
        reviewThreadsTruncated,
        checkRunsTruncated,
      },
    };
  }

  private async handleLabelList(
    path: string,
    repoFullName: string,
  ): Promise<GitHubTrackerResult> {
    const args = [
      'label',
      'list',
      '--repo',
      repoFullName,
      '--limit',
      '501',
      '--json',
      'name,color,description',
      '--sort',
      'name',
      '--order',
      'asc',
    ];
    const { stdout } = await this.runGh(path, args);
    const parsed = parseJsonOutput(stdout);
    if (!Array.isArray(parsed)) return failure('GH_UNAVAILABLE');
    return {
      success: true,
      data: normalizeGhLabels(parsed),
    };
  }

  private async handleCheckLog(
    payload: GitHubTrackerPayload,
    path: string,
    repoFullName: string,
  ): Promise<GitHubTrackerResult> {
    const checkRunId =
      typeof payload.checkRunId === 'string' ? payload.checkRunId.trim() : null;
    let jobId = parsePositiveIntString(payload.jobId);
    let runId = parsePositiveIntString(payload.runId);

    if (checkRunId && !jobId) {
      try {
        const { stdout } = await this.runGh(path, [
          'api',
          `repos/${repoFullName}/check-runs/${checkRunId}`,
        ]);
        const checkJson = parseJsonOutput(stdout) as Record<string, unknown> | null;
        const detailsUrl =
          typeof checkJson?.details_url === 'string'
            ? checkJson.details_url
            : typeof checkJson?.html_url === 'string'
              ? checkJson.html_url
              : null;
        const ref = parseActionsJobUrl(detailsUrl);
        if (ref) {
          jobId = ref.jobId;
          if (!runId) runId = ref.runId ?? null;
        }
      } catch (err) {
        if (!isErrorNotFound(err)) {
          const classified = classifyGhError(err);
          if (classified.code === 'GH_SCOPE_INSUFFICIENT' || classified.code === 'GH_RATE_LIMITED') {
            return classified;
          }
        }
      }
    }

    if (jobId) {
      try {
        const { stdout } = await this.runGh(path, [
          'api',
          `repos/${repoFullName}/actions/jobs/${jobId}/logs`,
        ]);
        if (stdout.trim()) {
          const formatted = formatGithubLogTail(stdout);
          return {
            success: true,
            data: {
              text: formatted.text,
              truncated: formatted.truncated,
              source: 'job_logs',
            },
          };
        }
      } catch (err) {
        if (!isErrorNotFound(err)) {
          const classified = classifyGhError(err);
          if (classified.code === 'GH_SCOPE_INSUFFICIENT' || classified.code === 'GH_RATE_LIMITED') {
            return classified;
          }
        }
      }
    }

    return {
      success: true,
      data: { text: null, truncated: false, source: 'check_run' },
    };
  }
}

export const githubTrackerHandler = new GitHubTrackerHandler();
