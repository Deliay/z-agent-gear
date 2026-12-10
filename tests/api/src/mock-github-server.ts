import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

/**
 * 进程内 mock GitHub（Check Runs 出站验证）。
 *
 * 覆盖 agent-api Check Runs 同步链路用到的三条路由：
 * - `POST /app/installations/:id/access_tokens`（签发假 installation token）
 * - `POST /repos/:owner/:repo/check-runs`（创建）
 * - `PATCH /repos/:owner/:repo/check-runs/:id`（更新）
 * - `GET /repos/:owner/:repo/pulls/:n`（PR 最新 head / state / merged）
 *
 * 真实对端约束：GitHub 只允许 GitHub 自己把 `conclusion` 置为 `stale`
 * （应用侧 POST/PATCH `conclusion=stale` 返回 422），mock 必须同样拒绝，
 * 否则会放过「依赖 GitHub 禁止能力」的实现（controller-api/AGENTS.md 跨服务协议教训）。
 *
 * 记录全部调用，支持 `failNext(status)` 注入失败、`setHead`/`setPullRequestState` 改状态。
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
  created_at: string;
  updated_at: string;
}

export interface MockPullRequest {
  number: number;
  html_url: string;
  title: string;
  state: string;
  draft: boolean;
  merged_at: string | null;
  head: { ref: string };
  base: { ref: string };
}

export interface MockGitHubServer {
  url: string;
  port: number;
  calls: MockGitHubCall[];
  checkRuns: MockCheckRun[];
  pullRequests: MockPullRequest[];
  setHead(sha: string): void;
  setPullRequestState(state: string, merged?: boolean): void;
  /** 预置一条 PR 事实（幂等 view-or-create / 状态查询夹具）。 */
  seedPullRequest(input: {
    number?: number;
    headBranch: string;
    baseBranch: string;
    title?: string;
    state?: string;
    draft?: boolean;
    merged?: boolean;
  }): MockPullRequest;
  failNext(status: number, times?: number): void;
  /** GitHub OAuth 登录：设置 `GET /user` 返回的外部身份。 */
  setOAuthUser(user: { id: number; login: string; name?: string | null; avatar_url?: string | null }): void;
  /** 下一次 OAuth authorize 返回 `error=access_denied`（仅一次）。 */
  denyNextOAuth(): void;
  /** 下一次 OAuth token 请求返回 400。 */
  failNextOAuthToken(): void;
  reset(): void;
  close(): Promise<void>;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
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
  let nextId = 1000;
  let nextPrNumber = 100;
  let headSha = options?.headSha ?? 'sha-head-1';
  let state = 'open';
  let merged = false;
  const failures: number[] = [];
  const oauthCodes = new Set<string>();
  let oauthUser: { id: number; login: string; name: string | null; avatar_url: string | null } = {
    id: 1001,
    login: 'octo-test',
    name: 'Octo Test',
    avatar_url: null,
  };
  let denyOAuth = false;
  let failOAuthToken = false;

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
      json(res, failures.shift() as number, { message: 'injected failure' });
      return;
    }

    // GitHub OAuth 登录（tests/api/agent-api/auth-oauth.test.ts）
    if (method === 'GET' && url.startsWith('/login/oauth/authorize')) {
      const authUrl = new URL(url, 'http://127.0.0.1');
      const redirectUri = authUrl.searchParams.get('redirect_uri') ?? '';
      const state = authUrl.searchParams.get('state') ?? '';
      if (!redirectUri) {
        json(res, 400, { error: 'invalid_request' });
        return;
      }
      const target = new URL(redirectUri);
      if (state) target.searchParams.set('state', state);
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
      // 回归 #567：bot 身份解析对公开用户端点必须匿名读取。
      const auth = String(req.headers.authorization ?? '');
      const bearer = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length).trim() : '';
      if (bearer.split('.').length === 3) {
        json(res, 401, { message: 'Bad credentials' });
        return;
      }
      json(res, 200, { id: options?.botUserId ?? 424242, login: botMatch[1] });
      return;
    }

    // installation token
    if (method === 'POST' && /^\/app\/installations\/[^/]+\/access_tokens$/.test(url)) {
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
            name: 'demo',
            full_name: 'octo-org/demo',
            private: false,
            permissions: { admin: true, push: true, pull: true },
          },
        ],
      });
      return;
    }

    // 仓库元数据（默认分支）
    if (method === 'GET' && /^\/repos\/[^/]+\/[^/]+$/.test(url)) {
      json(res, 200, { full_name: url.replace(/^\/repos\//, ''), default_branch: 'main' });
      return;
    }

    // PR 列表（幂等 view-or-create / 状态查询）
    if (method === 'GET' && /^\/repos\/[^/]+\/[^/]+\/pulls(\?.*)?$/.test(url)) {
      const parsedUrl = new URL(url, 'http://127.0.0.1');
      const head = parsedUrl.searchParams.get('head');
      const stateFilter = parsedUrl.searchParams.get('state') ?? 'open';
      const rows = pullRequests.filter((pr) => {
        if (head) {
          const branch = head.includes(':') ? head.slice(head.indexOf(':') + 1) : head;
          if (pr.head.ref !== branch) return false;
        }
        if (stateFilter !== 'all' && pr.state !== stateFilter) return false;
        return true;
      });
      json(res, 200, rows);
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
      const pr: MockPullRequest = {
        number: nextPrNumber++,
        html_url: `https://github.mock/repos/pull/${nextPrNumber - 1}`,
        title: String(body.title ?? ''),
        state: 'open',
        draft: body.draft === true,
        merged_at: null,
        head: { ref: headRef },
        base: { ref: String(body.base ?? 'main') },
      };
      pullRequests.push(pr);
      json(res, 201, pr);
      return;
    }

    // pull request head
    const pullMatch = /^\/repos\/[^/]+\/[^/]+\/pulls\/(\d+)$/.exec(url);
    if (method === 'GET' && pullMatch) {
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
        html_url: `https://github.mock/runs/${nextId}`,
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

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    calls,
    checkRuns,
    pullRequests,
    setHead(sha: string) {
      headSha = sha;
    },
    setPullRequestState(nextState: string, nextMerged = false) {
      state = nextState;
      merged = nextMerged;
    },
    seedPullRequest(input) {
      const pr: MockPullRequest = {
        number: input.number ?? nextPrNumber++,
        html_url: `https://github.mock/repos/pull/${input.number ?? nextPrNumber - 1}`,
        title: input.title ?? 'existing pr',
        state: input.state ?? 'open',
        draft: input.draft === true,
        merged_at: input.merged ? new Date().toISOString() : null,
        head: { ref: input.headBranch },
        base: { ref: input.baseBranch },
      };
      pullRequests.push(pr);
      return pr;
    },
    failNext(status: number, times = 1) {
      for (let i = 0; i < times; i += 1) failures.push(status);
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
      failures.length = 0;
      state = 'open';
      merged = false;
      oauthCodes.clear();
      denyOAuth = false;
      failOAuthToken = false;
    },
    close() {
      return new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
