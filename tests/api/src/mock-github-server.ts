import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

/**
 * 进程内 mock GitHub（Check Runs 出站验证 + 应用内 Issue/PR Tracker）。
 *
 * 覆盖：
 * - OAuth / App bot identity / 仓库元数据 / PR 创建与幂等查询
 * - Check Runs POST/PATCH 与按 head_sha 查询（含 stale 约束）
 * - GitHub Tracker：GraphQL `/graphql`（repository.issues / repository.issue / reviewThreads）、
 *   REST pulls 精确分页与 Link `rel="next"`、issue comments、check-runs、Actions Job logs
 *
 * 真实对端约束：GitHub 只允许 GitHub 自己把 `conclusion` 置为 `stale`，mock 必须同样拒绝。
 * 记录全部调用，支持失败注入（状态/响应头/响应体）、状态可变 helper 与 reset。
 */
export interface MockGitHubCall {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown> | null;
}

export interface MockCheckRun {
  id: number;
  name: string;
  head_sha: string;
  external_id: string | null;
  status: string;
  conclusion: string | null;
  output: Record<string, unknown> | null;
  html_url: string;
  details_url?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface MockPullRequestComment {
  id?: number | string;
  user?: { login?: string; avatar_url?: string | null } | null;
  body?: string;
  created_at?: string;
  updated_at?: string;
  html_url?: string | null;
}

export interface MockPullRequest {
  number: number;
  repoFullName?: string;
  html_url: string;
  title: string;
  state: string;
  draft: boolean;
  merged_at: string | null;
  head: { ref: string; sha?: string };
  base: { ref: string };
  user?: { login?: string; avatar_url?: string | null } | null;
  body?: string;
  created_at?: string;
  updated_at?: string;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  commits?: number;
  comments?: MockPullRequestComment[];
  node_id?: string;
  id?: number;
}

export interface MockIssueLabelSeed {
  name: string;
  color?: string | null;
  description?: string | null;
}

export interface MockIssueCommentSeed {
  id?: string;
  authorLogin?: string | null;
  authorAvatarUrl?: string | null;
  body: string;
  createdAt?: string;
  updatedAt?: string;
  url?: string | null;
}

export interface MockIssue {
  id?: string;
  number: number;
  title: string;
  state: 'OPEN' | 'CLOSED';
  body: string;
  authorLogin: string | null;
  authorAvatarUrl: string | null;
  labels: MockIssueLabelSeed[];
  comments: MockIssueCommentSeed[];
  createdAt: string;
  updatedAt: string;
  url: string;
}

export interface MockReviewThreadSeed {
  id: string;
  path: string;
  line?: number | null;
  originalLine?: number | null;
  diffHunk?: string;
  isResolved?: boolean;
  isOutdated?: boolean;
  comments?: Array<{
    id: string;
    authorLogin?: string | null;
    authorAvatarUrl?: string | null;
    body: string;
    createdAt?: string;
    url?: string | null;
  }>;
}

export interface MockGitHubServer {
  url: string;
  port: number;
  calls: MockGitHubCall[];
  checkRuns: MockCheckRun[];
  pullRequests: MockPullRequest[];
  issues: MockIssue[];
  setHead(sha: string): void;
  setPullRequestState(state: string, merged?: boolean): void;
  /** 预置一条 PR 事实（幂等 view-or-create / 状态查询 / Tracker 夹具）。 */
  seedPullRequest(input: {
    number?: number;
    headBranch: string;
    baseBranch: string;
    title?: string;
    state?: string;
    draft?: boolean;
    merged?: boolean;
    repoFullName?: string;
    headSha?: string;
    body?: string;
    authorLogin?: string;
    authorAvatarUrl?: string | null;
    additions?: number;
    deletions?: number;
    changedFiles?: number;
    commits?: number;
    comments?: MockPullRequestComment[];
    reviewThreads?: MockReviewThreadSeed[];
    createdAt?: string;
    updatedAt?: string;
  }): MockPullRequest;
  seedIssue(input: Partial<MockIssue> & { number: number; title: string }): MockIssue;
  setIssueState(number: number, state: 'open' | 'closed' | 'OPEN' | 'CLOSED'): void;
  setPullRequestStateFor(number: number, state: 'open' | 'closed' | 'merged' | 'OPEN' | 'CLOSED' | 'MERGED', merged?: boolean): void;
  updatePullRequest(number: number, patch: Partial<MockPullRequest>): void;
  setThreadResolved(threadId: string, resolved: boolean): void;
  setCheckRunStatus(checkId: number | string, patch: Partial<MockCheckRun>): void;
  setPullRequestComments(number: number, comments: MockPullRequestComment[]): void;
  setJobLog(jobId: string | number, text: string | null, status?: number): void;
  setInstallationTokenFailure(status: number | null): void;
  /** 设置某仓库的标签夹具（覆盖写入，键大小写不敏感）。 */
  seedRepoLabels(repoFullName: string, labels: MockIssueLabelSeed[]): void;
  setRepoLabels(repoFullName: string, labels: MockIssueLabelSeed[]): void;
  /** 下一次标签 REST 请求返回 200 非法 JSON 响应（仅一次）。 */
  setLabelsInvalidJsonOnce(): void;
  /** 下一次标签 REST 请求返回 200 对象（非数组 JSON）响应（仅一次）。 */
  setLabelsNonArrayOnce(): void;
  failNext(status: number, times?: number, message?: string): void;
  failNextWithHeaders(status: number, headers: Record<string, string>, times?: number, message?: string): void;
  /** GitHub OAuth 登录：设置 `GET /user` 返回的外部身份。 */
  setOAuthUser(user: { id: number; login: string; name?: string | null; avatar_url?: string | null }): void;
  /** 下一次 OAuth authorize 返回 `error=access_denied`（仅一次）。 */
  denyNextOAuth(): void;
  /** 下一次 OAuth token 请求返回 400。 */
  failNextOAuthToken(): void;
  reset(): void;
  close(): Promise<void>;
}

interface FailureInjection {
  status: number;
  message: string;
  headers?: Record<string, string>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

function parseUrl(url: string): URL {
  return new URL(url, 'http://127.0.0.1');
}

export async function startMockGitHubServer(options?: {
  port?: number;
  headSha?: string;
  /** Commit 提交身份测试：`GET /users/{slug}[bot]` 返回的 bot 用户 id。 */
  botUserId?: number;
}): Promise<MockGitHubServer> {
  const calls: MockGitHubCall[] = [];
  const checkRuns: MockCheckRun[] = [];
  const pullRequests: MockPullRequest[] = [];
  const issues: MockIssue[] = [];
  const repoLabels = new Map<string, MockIssueLabelSeed[]>();
  let labelsInvalidJsonOnce = false;
  let labelsNonArrayOnce = false;
  const threadStore = new Map<string, MockReviewThreadSeed>();
  const jobLogs = new Map<string, { text: string | null; status: number }>();
  let nextId = 1000;
  let nextPrNumber = 100;
  let nextIssueNumber = 1000;
  let headSha = options?.headSha ?? 'sha-head-1';
  let state = 'open';
  let merged = false;
  let installationTokenFailure: number | null = null;
  const failures: FailureInjection[] = [];
  const oauthCodes = new Set<string>();
  let oauthUser: { id: number; login: string; name: string | null; avatar_url: string | null } = {
    id: 1001,
    login: 'octo-test',
    name: 'Octo Test',
    avatar_url: null,
  };
  let denyOAuth = false;
  let failOAuthToken = false;

  function issueToGraphQL(issue: MockIssue) {
    return {
      id: issue.id ?? `I_${issue.number}`,
      number: issue.number,
      title: issue.title,
      state: issue.state,
      author: issue.authorLogin
        ? { login: issue.authorLogin, avatarUrl: issue.authorAvatarUrl ?? null }
        : null,
      labels: {
        nodes: issue.labels.map((label) => ({
          name: label.name,
          color: label.color ?? null,
          description: label.description ?? null,
        })),
      },
      body: issue.body,
      comments: {
        totalCount: issue.comments.length,
        nodes: issue.comments.slice(0, 100).map((comment, index) => ({
          id: comment.id ?? `IC_${issue.number}_${index + 1}`,
          author: comment.authorLogin
            ? { login: comment.authorLogin, avatarUrl: comment.authorAvatarUrl ?? null }
            : null,
          body: comment.body,
          createdAt: comment.createdAt ?? issue.createdAt,
          updatedAt: comment.updatedAt ?? comment.createdAt ?? issue.createdAt,
          url: comment.url ?? null,
        })),
      },
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      url: issue.url,
    };
  }

  function pullToRest(pr: MockPullRequest): Record<string, unknown> {
    return {
      id: pr.id ?? pr.number + 100000,
      node_id: pr.node_id ?? `PR_${pr.number}`,
      number: pr.number,
      title: pr.title,
      state: pr.state,
      draft: pr.draft,
      merged_at: pr.merged_at,
      html_url: pr.html_url,
      url: pr.html_url,
      user: pr.user ?? null,
      body: pr.body ?? '',
      created_at: pr.created_at ?? '2026-12-20T00:00:00.000Z',
      updated_at: pr.updated_at ?? pr.created_at ?? '2026-12-20T00:00:00.000Z',
      additions: pr.additions ?? 0,
      deletions: pr.deletions ?? 0,
      changed_files: pr.changed_files ?? 0,
      commits: pr.commits ?? 0,
      head: { ref: pr.head.ref, sha: pr.head.sha ?? headSha },
      base: { ref: pr.base.ref },
    };
  }

  function matchRepoPath(url: string, suffixPattern: string): RegExpMatchArray | null {
    const parsed = parseUrl(url);
    return `${parsed.pathname}${parsed.search}`.match(
      new RegExp(`^/repos/([^/]+)/([^/]+)${suffixPattern}$`),
    );
  }

  const server = createServer(async (req, res) => {
    const url = req.url ?? '';
    const method = req.method ?? 'GET';
    const raw = await readBody(req);
    let parsed: Record<string, unknown> | null = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }
    calls.push({ method, path: url, headers: req.headers, body: parsed });

    if (failures.length > 0) {
      const injected = failures.shift() as FailureInjection;
      json(res, injected.status, { message: injected.message }, injected.headers ?? {});
      return;
    }

    // GitHub OAuth 登录（tests/api/agent-api/auth-oauth.test.ts）
    if (method === 'GET' && url.startsWith('/login/oauth/authorize')) {
      const authUrl = parseUrl(url);
      const redirectUri = authUrl.searchParams.get('redirect_uri') ?? '';
      const stateParam = authUrl.searchParams.get('state') ?? '';
      if (!redirectUri) {
        json(res, 400, { error: 'invalid_request' });
        return;
      }
      const target = new URL(redirectUri);
      if (stateParam) target.searchParams.set('state', stateParam);
      if (denyOAuth) {
        denyOAuth = false;
        target.searchParams.set('error', 'access_denied');
        res.writeHead(302, { Location: target.toString() });
        res.end();
        return;
      }
      const code = `mock-github-code-${oauthCodes.size + 1}-${Math.random().toString(36).slice(2, 8)}`;
      oauthCodes.add(code);
      target.searchParams.set('code', code);
      res.writeHead(302, { Location: target.toString() });
      res.end();
      return;
    }

    if (method === 'POST' && url === '/login/oauth/access_token') {
      if (failOAuthToken) {
        failOAuthToken = false;
        json(res, 400, { error: 'invalid_grant' });
        return;
      }
      const form = new URLSearchParams(raw);
      const code = form.get('code') ?? '';
      if (!oauthCodes.has(code)) {
        json(res, 400, { error: 'invalid_grant', error_description: 'unknown code' });
        return;
      }
      oauthCodes.delete(code);
      json(res, 200, {
        access_token: `mock-github-access-${code}`,
        token_type: 'bearer',
        scope: 'read:user user:email',
      });
      return;
    }

    if (method === 'GET' && url === '/user') {
      const auth = req.headers.authorization ?? '';
      if (!String(auth).startsWith('Bearer mock-github-access-')) {
        json(res, 401, { message: 'Bad credentials' });
        return;
      }
      json(res, 200, oauthUser);
      return;
    }

    // App bot identity（Commit 提交身份：GET /app → slug，GET /users/{slug}[bot] → id）
    if (method === 'GET' && url === '/app') {
      json(res, 200, { slug: 'zag-test-bot' });
      return;
    }
    const decodedUrl = decodeURIComponent(url);
    const botMatch = /^\/users\/([^/]+)\[bot\]$/.exec(decodedUrl);
    if (method === 'GET' && botMatch) {
      // 与真实 GitHub 对齐：`GET /users/{login}` 是公开端点，不接受 App JWT（三段式 JWT 凭据 → 401）。
      const auth = String(req.headers.authorization ?? '');
      const bearer = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length).trim() : '';
      if (bearer.split('.').length === 3) {
        json(res, 401, { message: 'Bad credentials' });
        return;
      }
      json(res, 200, { id: options?.botUserId ?? 424242, login: botMatch[1] });
      return;
    }

    // GraphQL（Issue 列表/详情、PR Review Threads）
    if (method === 'POST' && url === '/graphql') {
      const query = typeof parsed?.query === 'string' ? parsed.query : '';
      const variables = (parsed?.variables ?? {}) as Record<string, any>;
      const repoPath = `https://github.com/${variables.owner ?? ''}/${variables.name ?? ''}`;

      if (/issues\s*\(/i.test(query)) {
        const states = Array.isArray(variables.states)
          ? variables.states.map((s: unknown) => String(s).toUpperCase())
          : ['OPEN'];
        const requiredLabels = Array.isArray(variables.labels)
          ? variables.labels.map((l: unknown) => String(l).toLowerCase())
          : [];
        const first = Number(variables.first ?? 20);
        const after = typeof variables.after === 'string' ? variables.after : null;
        const start = after && /^cursor:(\d+)$/.test(after) ? Number(after.slice(7)) : 0;
        const filtered = issues
          .slice()
          .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
          .filter((issue) => states.includes(issue.state))
          .filter((issue) =>
            requiredLabels.every((required) =>
              issue.labels.some((label) => label.name.toLowerCase() === required),
            ),
          );
        const nodes = filtered.slice(start, start + first).map(issueToGraphQL);
        const hasNextPage = start + first < filtered.length;
        json(res, 200, {
          data: {
            repository: {
              id: `R_${variables.owner}_${variables.name}`,
              issues: {
                pageInfo: { hasNextPage, endCursor: hasNextPage ? `cursor:${start + nodes.length}` : null },
                nodes,
              },
            },
          },
        });
        return;
      }

      if (/reviewThreads\s*\(/i.test(query)) {
        const number = Number(variables.number);
        const pr = pullRequests.find((entry) => entry.number === number);
        if (!pr) {
          json(res, 200, {
            errors: [{ type: 'NOT_FOUND', message: `Could not resolve to a PullRequest with the number of ${number}.` }],
          });
          return;
        }
        const threads = (pr as MockPullRequest & { reviewThreads?: MockReviewThreadSeed[] }).reviewThreads ?? [];
        const nodes = threads.slice(0, 100).map((thread) => ({
          id: thread.id,
          isResolved: thread.isResolved === true,
          isOutdated: thread.isOutdated === true,
          path: thread.path,
          line: thread.line ?? null,
          originalLine: thread.originalLine ?? null,
          diffHunk: thread.diffHunk ?? '',
          comments: {
            nodes: (thread.comments ?? []).slice(0, 50).map((comment, index) => ({
              id: comment.id,
              body: comment.body,
              author: comment.authorLogin
                ? { login: comment.authorLogin, avatarUrl: comment.authorAvatarUrl ?? null }
                : null,
              createdAt: comment.createdAt ?? '2026-12-20T00:00:00.000Z',
              url: comment.url ?? null,
              _index: index,
            })),
          },
        }));
        json(res, 200, {
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  pageInfo: { hasNextPage: threads.length > 100, endCursor: null },
                  nodes,
                },
              },
            },
          },
        });
        return;
      }

      if (/repository\s*\(/i.test(query) && /issue\s*\(/i.test(query)) {
        const number = Number(variables.number);
        const issue = issues.find((entry) => entry.number === number);
        if (!issue) {
          json(res, 200, {
            errors: [{ type: 'NOT_FOUND', message: `Could not resolve to an Issue with the number of ${number}.` }],
          });
          return;
        }
        json(res, 200, {
          data: {
            repository: {
              issue: issueToGraphQL(issue),
            },
          },
        });
        return;
      }

      json(res, 200, { errors: [{ message: `unsupported graphql query for ${repoPath}` }] });
      return;
    }

    // installation token
    if (method === 'POST' && /^\/app\/installations\/[^/]+\/access_tokens$/.test(url)) {
      if (installationTokenFailure !== null) {
        json(res, installationTokenFailure, { message: 'SECRET_UPSTREAM_BODY_MARKER' });
        return;
      }
      json(res, 201, {
        token: 'mock-installation-token',
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      });
      return;
    }

    // installation account（GitHub App setup：/app/installations/:id）
    if (method === 'GET' && /^\/app\/installations\/[^/]+$/.test(url)) {
      json(res, 200, {
        id: Number(url.split('/').pop()),
        account: {
          id: 9001,
          login: 'octo-org',
          avatar_url: 'https://avatars.mock/9001',
          type: 'Organization',
        },
      });
      return;
    }

    // installation repositories（installation token 鉴权）
    if (method === 'GET' && url === '/installation/repositories') {
      json(res, 200, {
        total_count: 1,
        repositories: [
          {
            id: 7001,
            name: 'repo',
            full_name: 'owner/repo',
            private: false,
            permissions: { admin: true, push: true, pull: true },
          },
          {
            id: 7002,
            name: 'demo',
            full_name: 'octo-org/demo',
            private: false,
            permissions: { admin: true, push: true, pull: true },
          },
        ],
      });
      return;
    }

    // Actions Job logs
    const jobLogMatch = /^\/repos\/[^/]+\/[^/]+\/actions\/jobs\/(\d+)\/logs$/.exec(url);
    if (method === 'GET' && jobLogMatch) {
      const entry = jobLogs.get(jobLogMatch[1]);
      if (!entry || entry.text === null) {
        const status = entry && entry.status >= 400 ? entry.status : 404;
        json(res, status, { message: 'not found' });
        return;
      }
      if (entry.status >= 400) {
        json(res, entry.status, { message: 'SECRET_UPSTREAM_BODY_MARKER' });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(entry.text);
      return;
    }

    // Check runs for commit SHA
    const commitChecksMatch = /^\/repos\/[^/]+\/[^/]+\/commits\/([^/]+)\/check-runs(\?.*)?$/.exec(url);
    if (method === 'GET' && commitChecksMatch) {
      const sha = decodeURIComponent(commitChecksMatch[1]);
      const query = parseUrl(url).searchParams;
      const page = Math.max(1, Number(query.get('page') ?? 1));
      const perPage = Math.min(100, Math.max(1, Number(query.get('per_page') ?? 30)));
      const rows = checkRuns.filter((run) => run.head_sha === sha);
      const slice = rows.slice((page - 1) * perPage, page * perPage);
      json(res, 200, { total_count: rows.length, check_runs: slice });
      return;
    }

    // Issue/PR comments
    const issueCommentsMatch = /^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments(\?.*)?$/.exec(url);
    if (method === 'GET' && issueCommentsMatch) {
      const number = Number(issueCommentsMatch[1]);
      const pr = pullRequests.find((entry) => entry.number === number);
      const rows = pr?.comments ?? [];
      const query = parseUrl(url).searchParams;
      const page = Math.max(1, Number(query.get('page') ?? 1));
      const perPage = Math.min(100, Math.max(1, Number(query.get('per_page') ?? 30)));
      json(res, 200, rows.slice((page - 1) * perPage, page * perPage));
      return;
    }

    // 仓库标签列表（Tracker repoLabels / label_list REST mock）：固定分页 + 真实 Link rel=next
    const labelsMatch = /^\/repos\/([^/]+)\/([^/]+)\/labels(\?.*)?$/.exec(url);
    if (method === 'GET' && labelsMatch) {
      if (labelsInvalidJsonOnce) {
        labelsInvalidJsonOnce = false;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('not-json');
        return;
      }
      if (labelsNonArrayOnce) {
        labelsNonArrayOnce = false;
        json(res, 200, { message: 'unexpected non-array payload' });
        return;
      }
      const parsedUrl = parseUrl(url);
      const perPageParam = parsedUrl.searchParams.get('per_page');
      const pageParam = parsedUrl.searchParams.get('page');
      const perPage = perPageParam === null ? 100 : Number(perPageParam);
      const page = pageParam === null ? 1 : Number(pageParam);
      if (
        !Number.isInteger(perPage) ||
        perPage < 1 ||
        perPage > 100 ||
        !Number.isInteger(page) ||
        page < 1
      ) {
        json(res, 422, { message: 'Validation Failed: invalid pagination parameters' });
        return;
      }
      const repoKey = `${labelsMatch[1]}/${labelsMatch[2]}`.toLowerCase();
      const rows = repoLabels.get(repoKey) ?? [];
      const total = rows.length;
      const slice = rows.slice((page - 1) * perPage, page * perPage);
      const headers: Record<string, string> = {};
      if (page * perPage < total) {
        const host = req.headers.host ?? '127.0.0.1';
        headers.Link = `<http://${host}/repos/${labelsMatch[1]}/${labelsMatch[2]}/labels?per_page=${perPage}&page=${page + 1}>; rel="next"`;
      }
      json(res, 200, slice.map((label) => ({
        name: label.name,
        color: label.color ?? null,
        description: label.description ?? null,
      })), headers);
      return;
    }

    // 仓库元数据（默认分支）
    if (method === 'GET' && /^\/repos\/[^/]+\/[^/]+$/.test(url)) {
      json(res, 200, { full_name: url.replace(/^\/repos\//, ''), default_branch: 'main' });
      return;
    }

    // PR 列表（幂等 view-or-create / 状态查询 / Tracker 精确分页 + Link）
    if (method === 'GET' && /^\/repos\/[^/]+\/[^/]+\/pulls(\?.*)?$/.test(url)) {
      const parsedUrl = parseUrl(url);
      const repoMatch = /^\/repos\/([^/]+\/[^/]+)\/pulls(\?.*)?$/.exec(url);
      const requestRepo = repoMatch?.[1] ?? '';
      const head = parsedUrl.searchParams.get('head');
      const stateFilter = parsedUrl.searchParams.get('state') ?? 'open';
      const pageParam = parsedUrl.searchParams.get('page');
      const perPageParam = parsedUrl.searchParams.get('per_page');
      let rows = pullRequests.filter((pr) => {
        if (pr.repoFullName && pr.repoFullName.toLowerCase() !== requestRepo.toLowerCase()) {
          return false;
        }
        if (head) {
          const branch = head.includes(':') ? head.slice(head.indexOf(':') + 1) : head;
          if (pr.head.ref !== branch) return false;
        }
        if (stateFilter !== 'all' && pr.state !== stateFilter) return false;
        return true;
      });
      if (parsedUrl.searchParams.get('sort') === 'updated') {
        rows = rows
          .slice()
          .sort(
            (a, b) =>
              Date.parse(b.updated_at ?? b.created_at ?? '') -
              Date.parse(a.updated_at ?? a.created_at ?? ''),
          );
      }
      if (pageParam !== null || perPageParam !== null) {
        const page = Math.max(1, Number(pageParam ?? 1));
        const perPage = Math.min(100, Math.max(1, Number(perPageParam ?? 30)));
        const total = rows.length;
        const slice = rows.slice((page - 1) * perPage, page * perPage);
        const headers: Record<string, string> = {};
        if (page * perPage < total) {
          headers.Link = `<${parsedUrl.origin}${parsedUrl.pathname}?page=${page + 1}&per_page=${perPage}>; rel="next"`;
        }
        json(res, 200, slice.map(pullToRest), headers);
        return;
      }
      json(res, 200, rows.map(pullToRest));
      return;
    }

    // PR 创建
    if (method === 'POST' && /^\/repos\/[^/]+\/[^/]+\/pulls$/.test(url)) {
      const body = parsed ?? {};
      const headRef = typeof body.head === 'string' ? body.head : '';
      if (!headRef) {
        json(res, 422, { message: 'Validation Failed: head is invalid' });
        return;
      }
      const repoMatch = /^\/repos\/([^/]+\/[^/]+)\/pulls$/.exec(url);
      const repoFullName = repoMatch?.[1] ?? 'owner/repo';
      const pr: MockPullRequest = {
        number: nextPrNumber,
        repoFullName,
        html_url: `https://github.com/${repoFullName}/pull/${nextPrNumber}`,
        title: String(body.title ?? ''),
        state: 'open',
        draft: body.draft === true,
        merged_at: null,
        head: { ref: headRef },
        base: { ref: String(body.base ?? 'main') },
        body: String(body.body ?? ''),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      nextPrNumber += 1;
      pullRequests.push(pr);
      json(res, 201, pullToRest(pr));
      return;
    }

    // pull request head / 详情（同时兼容 Check Runs 同步旧形状与 Tracker 详情字段）
    const pullMatch = /^\/repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(url);
    if (method === 'GET' && pullMatch) {
      const number = Number(pullMatch[1]);
      const found = pullRequests.find((pr) => pr.number === number);
      if (found) {
        const base = pullToRest(found);
        json(res, 200, {
          ...base,
          state: found.state,
          merged: Boolean(found.merged_at) || merged,
          head: { ref: found.head.ref, sha: found.head.sha ?? headSha },
        });
        return;
      }
      json(res, 200, { head: { sha: headSha }, state, merged });
      return;
    }

    // create check-run
    if (method === 'POST' && /^\/repos\/[^/]+\/[^/]+\/check-runs$/.test(url)) {
      const body = parsed ?? {};
      if (body.conclusion === 'stale') {
        json(res, 422, {
          message: 'You cannot change a check run conclusion to stale, only GitHub can set this.',
        });
        return;
      }
      const now = new Date().toISOString();
      const checkRun: MockCheckRun = {
        id: nextId++,
        name: String(body.name ?? ''),
        head_sha: String(body.head_sha ?? ''),
        external_id: typeof body.external_id === 'string' ? body.external_id : null,
        status: String(body.status ?? 'queued'),
        conclusion: typeof body.conclusion === 'string' ? body.conclusion : null,
        output: (body.output as Record<string, unknown>) ?? null,
        html_url: `https://github.com/runs/${nextId}`,
        started_at: typeof body.started_at === 'string' ? body.started_at : now,
        completed_at: typeof body.completed_at === 'string' ? body.completed_at : null,
        created_at: now,
        updated_at: now,
      };
      checkRuns.push(checkRun);
      json(res, 201, checkRun);
      return;
    }

    // update check-run
    const updateMatch = /^\/repos\/[^/]+\/[^/]+\/check-runs\/(\d+)$/.exec(url);
    if (method === 'PATCH' && updateMatch) {
      const target = checkRuns.find((run) => run.id === Number(updateMatch[1]));
      if (!target) {
        json(res, 404, { message: 'not found' });
        return;
      }
      const body = parsed ?? {};
      if (body.conclusion === 'stale') {
        json(res, 422, {
          message: 'You cannot change a check run conclusion to stale, only GitHub can set this.',
        });
        return;
      }
      if (typeof body.status === 'string') target.status = body.status;
      if (typeof body.conclusion === 'string') target.conclusion = body.conclusion;
      if (body.output && typeof body.output === 'object') {
        target.output = body.output as Record<string, unknown>;
      }
      if (typeof body.completed_at === 'string') target.completed_at = body.completed_at;
      target.updated_at = new Date().toISOString();
      json(res, 200, target);
      return;
    }

    json(res, 404, { message: 'not found' });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options?.port ?? 0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') resolve(address.port);
      else reject(new Error('mock github server failed to bind'));
    });
  });

  function allocateIssueNumber(): number {
    return nextIssueNumber++;
  }

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    calls,
    checkRuns,
    pullRequests,
    issues,
    setHead(next: string) {
      headSha = next;
    },
    setPullRequestState(nextState: string, nextMerged = false) {
      state = nextState;
      merged = nextMerged;
    },
    seedPullRequest(input) {
      const number = input.number ?? nextPrNumber++;
      const repoFullName = input.repoFullName ?? 'owner/repo';
      const createdAt = input.createdAt ?? '2026-12-20T00:00:00.000Z';
      const pr: MockPullRequest & { reviewThreads?: MockReviewThreadSeed[] } = {
        number,
        repoFullName,
        html_url: `https://github.com/${repoFullName}/pull/${number}`,
        node_id: `PR_${number}`,
        title: input.title ?? 'existing pr',
        state: input.state ?? 'open',
        draft: input.draft === true,
        merged_at: input.merged ? new Date().toISOString() : null,
        head: { ref: input.headBranch, sha: input.headSha ?? headSha },
        base: { ref: input.baseBranch },
        user: input.authorLogin
          ? { login: input.authorLogin, avatar_url: input.authorAvatarUrl ?? null }
          : null,
        body: input.body ?? '',
        created_at: createdAt,
        updated_at: input.updatedAt ?? createdAt,
        additions: input.additions ?? 0,
        deletions: input.deletions ?? 0,
        changed_files: input.changedFiles ?? 0,
        commits: input.commits ?? 0,
        comments: input.comments ?? [],
        reviewThreads: input.reviewThreads ?? [],
      };
      pullRequests.push(pr);
      for (const thread of input.reviewThreads ?? []) threadStore.set(thread.id, thread);
      return pr;
    },
    seedIssue(input) {
      const number = input.number ?? allocateIssueNumber();
      const createdAt = input.createdAt ?? '2026-12-20T00:00:00.000Z';
      const issue: MockIssue = {
        id: input.id ?? `I_${number}`,
        number,
        title: input.title,
        state:
          String(input.state ?? 'OPEN').toUpperCase() === 'CLOSED' ? 'CLOSED' : 'OPEN',
        body: input.body ?? '',
        authorLogin: input.authorLogin !== undefined ? input.authorLogin : 'octo-user',
        authorAvatarUrl: input.authorAvatarUrl ?? null,
        labels: input.labels ?? [],
        comments: input.comments ?? [],
        createdAt,
        updatedAt: input.updatedAt ?? createdAt,
        url: input.url ?? `https://github.com/owner/repo/issues/${number}`,
      };
      issues.push(issue);
      return issue;
    },
    setIssueState(number, nextState) {
      const issue = issues.find((entry) => entry.number === number);
      if (issue) issue.state = String(nextState).toUpperCase() === 'CLOSED' ? 'CLOSED' : 'OPEN';
    },
    setPullRequestStateFor(number, nextState, nextMerged) {
      const pr = pullRequests.find((entry) => entry.number === number);
      if (!pr) return;
      const normalized = String(nextState).toLowerCase();
      if (normalized === 'merged') {
        pr.state = 'closed';
        pr.merged_at = new Date().toISOString();
      } else {
        pr.state = normalized === 'closed' ? 'closed' : 'open';
        pr.merged_at = nextMerged ? new Date().toISOString() : null;
        if (nextMerged) pr.state = 'closed';
      }
    },
    updatePullRequest(number, patch) {
      const pr = pullRequests.find((entry) => entry.number === number);
      if (!pr) return;
      Object.assign(pr, patch);
    },
    setThreadResolved(threadId, resolved) {
      for (const pr of pullRequests) {
        const threads = (pr as MockPullRequest & { reviewThreads?: MockReviewThreadSeed[] }).reviewThreads ?? [];
        const thread = threads.find((entry) => entry.id === threadId) ?? threadStore.get(threadId);
        if (thread) thread.isResolved = resolved;
      }
    },
    setCheckRunStatus(checkId, patch) {
      const target = checkRuns.find((run) => String(run.id) === String(checkId));
      if (target) Object.assign(target, patch);
    },
    setPullRequestComments(number, comments) {
      const pr = pullRequests.find((entry) => entry.number === number);
      if (pr) pr.comments = comments;
    },
    setJobLog(jobId, text, status = 200) {
      jobLogs.set(String(jobId), { text, status });
    },
    setInstallationTokenFailure(status) {
      installationTokenFailure = status;
    },
    seedRepoLabels(repoFullName, labels) {
      repoLabels.set(repoFullName.trim().toLowerCase(), labels.map((label) => ({ ...label })));
    },
    setRepoLabels(repoFullName, labels) {
      repoLabels.set(repoFullName.trim().toLowerCase(), labels.map((label) => ({ ...label })));
    },
    setLabelsInvalidJsonOnce() {
      labelsInvalidJsonOnce = true;
    },
    setLabelsNonArrayOnce() {
      labelsNonArrayOnce = true;
    },
    failNext(nextStatus: number, times = 1, message = 'injected failure') {
      for (let i = 0; i < times; i += 1) {
        failures.push({ status: nextStatus, message });
      }
    },
    failNextWithHeaders(nextStatus: number, headers: Record<string, string>, times = 1, message = 'injected failure') {
      for (let i = 0; i < times; i += 1) {
        failures.push({ status: nextStatus, message, headers });
      }
    },
    setOAuthUser(user) {
      oauthUser = { ...oauthUser, ...user };
    },
    denyNextOAuth() {
      denyOAuth = true;
    },
    failNextOAuthToken() {
      failOAuthToken = true;
    },
    reset() {
      calls.length = 0;
      checkRuns.length = 0;
      pullRequests.length = 0;
      issues.length = 0;
      repoLabels.clear();
      labelsInvalidJsonOnce = false;
      labelsNonArrayOnce = false;
      threadStore.clear();
      jobLogs.clear();
      failures.length = 0;
      state = 'open';
      merged = false;
      installationTokenFailure = null;
      oauthCodes.clear();
      denyOAuth = false;
      failOAuthToken = false;
      nextId = 1000;
      nextPrNumber = 100;
      nextIssueNumber = 1000;
      headSha = options?.headSha ?? 'sha-head-1';
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
