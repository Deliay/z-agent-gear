/** 应用内 GitHub Issue / PR 只读派生模型（不落库；与 contracts/github.graphql 对齐，source/fetchedAt 由服务层补齐）。 */

export type TrackerSource = 'GITHUB_APP' | 'GH_CLI';
export type RepoIssueState = 'OPEN' | 'CLOSED';
export type RepoPullRequestState = 'OPEN' | 'CLOSED' | 'MERGED';
export type RepoCheckStatus = 'QUEUED' | 'IN_PROGRESS' | 'COMPLETED';
export type RepoCheckConclusion =
  | 'SUCCESS'
  | 'FAILURE'
  | 'NEUTRAL'
  | 'CANCELLED'
  | 'SKIPPED'
  | 'TIMED_OUT'
  | 'ACTION_REQUIRED'
  | 'STALE'
  | 'STARTUP_FAILURE';

export interface RepoIssueLabelData {
  name: string;
  color: string | null;
  description: string | null;
}

export interface RepoIssueSummaryData {
  id: string;
  repoFullName: string;
  number: number;
  title: string;
  state: RepoIssueState;
  authorLogin: string | null;
  authorAvatarUrl: string | null;
  labels: RepoIssueLabelData[];
  commentCount: number;
  createdAt: string;
  updatedAt: string;
  url: string;
}

export interface RepoIssueCommentData {
  id: string;
  authorLogin: string | null;
  authorAvatarUrl: string | null;
  body: string;
  createdAt: string;
  updatedAt: string;
  url: string | null;
}

export interface RepoIssueDetailData {
  repoFullName: string;
  issue: RepoIssueSummaryData;
  body: string;
  comments: RepoIssueCommentData[];
  commentsTruncated: boolean;
}

export interface RepoIssueConnectionData {
  items: RepoIssueSummaryData[];
  page: number;
  perPage: number;
  hasMore: boolean;
}

export interface RepoPullRequestSummaryData {
  id: string;
  repoFullName: string;
  number: number;
  title: string;
  state: RepoPullRequestState;
  draft: boolean;
  authorLogin: string | null;
  authorAvatarUrl: string | null;
  headBranch: string;
  baseBranch: string;
  createdAt: string;
  updatedAt: string;
  url: string;
}

export interface RepoCheckRunData {
  id: string;
  name: string;
  status: RepoCheckStatus;
  conclusion: RepoCheckConclusion | null;
  summary: string | null;
  failureExcerpt: string | null;
  url: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface RepoReviewCommentData {
  id: string;
  authorLogin: string | null;
  authorAvatarUrl: string | null;
  body: string;
  createdAt: string;
  url: string | null;
}

export interface RepoReviewThreadData {
  id: string;
  path: string;
  line: number | null;
  side: string | null;
  diffHunk: string;
  body: string;
  authorLogin: string | null;
  isResolved: boolean;
  isOutdated: boolean;
  comments: RepoReviewCommentData[];
  url: string | null;
}

export interface RepoPullRequestDetailData {
  repoFullName: string;
  pullRequest: RepoPullRequestSummaryData;
  body: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commits: number;
  comments: RepoIssueCommentData[];
  reviewThreads: RepoReviewThreadData[];
  checkRuns: RepoCheckRunData[];
  reviewThreadsTruncated: boolean;
  checkRunsTruncated: boolean;
}

export interface RepoPullRequestConnectionData {
  items: RepoPullRequestSummaryData[];
  page: number;
  perPage: number;
  hasMore: boolean;
}

export interface RepoLabelListData {
  items: RepoIssueLabelData[];
  truncated: boolean;
}

export interface RepoIssueDetailResult extends RepoIssueDetailData {
  source: TrackerSource;
  fetchedAt: string;
}

export interface RepoIssueConnectionResult extends RepoIssueConnectionData {
  source: TrackerSource;
  fetchedAt: string;
}

export interface RepoPullRequestDetailResult extends RepoPullRequestDetailData {
  source: TrackerSource;
  fetchedAt: string;
}

export interface RepoPullRequestConnectionResult extends RepoPullRequestConnectionData {
  source: TrackerSource;
  fetchedAt: string;
}

export interface RepoLabelListResult extends RepoLabelListData {
  source: TrackerSource;
  fetchedAt: string;
}

export interface WorkingDirectoryGitHubRepoResult {
  repoFullName: string | null;
  source: TrackerSource | null;
  canBrowse: boolean;
  code: GitHubTrackerErrorCodeValue | null;
}

export type GitHubTrackerErrorCodeValue =
  | 'GITHUB_VALIDATION_ERROR'
  | 'GITHUB_REPO_NOT_AUTHORIZED'
  | 'GITHUB_NOT_BOUND'
  | 'GITHUB_SCOPE_INSUFFICIENT'
  | 'GITHUB_RATE_LIMITED'
  | 'GITHUB_ISSUE_NOT_FOUND'
  | 'GITHUB_PR_NOT_FOUND'
  | 'GITHUB_GH_UNAVAILABLE'
  | 'GITHUB_UPSTREAM_ERROR'
  | 'GITHUB_ISSUE_CONTEXT_QUEUE_FAILED'
  | 'GITHUB_FEEDBACK_EMPTY'
  | 'GITHUB_FEEDBACK_STALE'
  | 'PR_SESSION_MISMATCH'
  | 'CONTROLLER_UNAVAILABLE'
  | 'SESSION_NOT_WRITABLE';

export const FAILURE_CHECK_CONCLUSIONS: ReadonlySet<RepoCheckConclusion> = new Set<RepoCheckConclusion>([
  'FAILURE',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'CANCELLED',
  'STARTUP_FAILURE',
]);

export const FAILURE_EXCERPT_MAX_BYTES = 2048;
export const CHECK_LOG_TAIL_MAX_BYTES = 8192;
export const TRACKER_LIST_ITEM_LIMIT = 100;

/** UTF-8 安全前缀截断：不切裂多字节字符/代理对。 */
export function utf8Prefix(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return text;
  let end = maxBytes;
  while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
  return buffer.subarray(0, end).toString('utf8');
}

/** UTF-8 安全尾部截断：从尾部保留不超过 maxBytes，且不切裂多字节字符。 */
export function utf8Suffix(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return text;
  let start = buffer.length - maxBytes;
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1;
  return buffer.subarray(start).toString('utf8');
}

export function truncateUtf8HeadWithMarker(
  text: string,
  maxBytes: number,
  marker = '…（已截断）',
): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const markerBytes = Buffer.byteLength(marker, 'utf8');
  if (markerBytes >= maxBytes) return utf8Prefix(marker, maxBytes);
  return `${utf8Prefix(text, maxBytes - markerBytes)}${marker}`;
}

export function truncateUtf8TailWithMarker(
  text: string,
  maxBytes: number,
  marker = '…（日志前部已截断）\n',
): string {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  const markerBytes = Buffer.byteLength(marker, 'utf8');
  if (markerBytes >= maxBytes) return utf8Suffix(marker, maxBytes);
  return `${marker}${utf8Suffix(text, maxBytes - markerBytes)}`;
}

export function excerptFailureText(raw: string, maxBytes = FAILURE_EXCERPT_MAX_BYTES): string {
  return truncateUtf8HeadWithMarker(raw, maxBytes);
}
