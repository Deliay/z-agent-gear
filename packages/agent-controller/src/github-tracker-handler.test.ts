import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GitHubTrackerHandler,
  formatGithubLogTail,
  GITHUB_TRACKER_LOG_TAIL_BYTES,
  GITHUB_TRACKER_MAX_BUFFER,
  GITHUB_TRACKER_TIMEOUT_MS,
  type GhExecFn,
} from './github-tracker-handler.js';
import { createTestLogger } from './observability/testing.js';

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../contracts/fixtures/github-tracker-protocol.json',
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  engine: { controllerId: string; repoFullName: string; path: string };
  requests: Record<string, Record<string, unknown>>;
  issueSummary: Record<string, unknown>;
  prSummary: Record<string, unknown>;
  checkRun: Record<string, unknown>;
  reviewThread: Record<string, unknown>;
  handlerExpectations: Record<string, { args: string[] }>;
  results: Record<string, any>;
  largeLogTail: { headMarker: string; tailMarker: string; maxBytes: number; marker: string };
};

type Call = { file: string; args: string[]; options: Record<string, unknown> };

function makePayload(name: string): Record<string, unknown> {
  const { type: _type, ...rest } = fixture.requests[name];
  return rest;
}

function createHandler(
  ghImpl: (args: string[]) => Promise<{ stdout: string; stderr: string }> | { stdout: string; stderr: string },
  options: { origin?: string | Error } = {},
) {
  const calls: Call[] = [];
  const exec: GhExecFn = async (file, args, opts) => {
    calls.push({ file, args, options: opts as Record<string, unknown> });
    if (file === 'git') {
      if (options.origin instanceof Error) throw options.origin;
      return { stdout: options.origin ?? 'git@github.com:Owner/Repo.git\n', stderr: '' };
    }
    return ghImpl(args);
  };
  const log = createTestLogger('github-tracker-handler');
  return { handler: new GitHubTrackerHandler(log.logger, exec), calls, log };
}

function ghIssueRow() {
  return {
    number: 123,
    title: 'Fix issue panel',
    state: 'OPEN',
    author: { login: 'octo-user', avatarUrl: 'https://avatars.example/octo-user.png' },
    labels: [{ name: 'bug', color: 'd73a4a', description: 'Something is broken' }],
    comments: [{}, {}],
    createdAt: '2026-12-20T01:00:00.000Z',
    updatedAt: '2026-12-21T01:00:00.000Z',
    url: 'https://github.com/owner/repo/issues/123',
  };
}

function ghPrRow() {
  return {
    number: 42,
    title: 'Add in-app issue panel',
    state: 'MERGED',
    isDraft: true,
    author: { login: 'octo-user' },
    headRefName: 'feat/x',
    baseRefName: 'main',
    createdAt: '2026-12-20T01:00:00.000Z',
    updatedAt: '2026-12-21T01:00:00.000Z',
    url: 'https://github.com/owner/repo/pull/42',
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GitHubTrackerHandler 校验与仓库一致性', () => {
  it('拒绝未知字段/非法 action/缺 number/缺 check_log 标识，不执行 gh', async () => {
    const { handler, calls } = createHandler(() => ({ stdout: '', stderr: '' }));
    for (const payload of [
      makePayload('invalid_payload'),
      { ...makePayload('issue_list'), action: 'issue_delete' },
      { ...makePayload('issue_detail'), number: undefined },
      { ...makePayload('issue_list'), page: 0 },
      { ...makePayload('issue_list'), labels: Array.from({ length: 11 }, (_, i) => `l${i}`) },
      { ...makePayload('check_log'), checkRunId: undefined, jobId: undefined },
      { ...makePayload('issue_list'), jobId: 'abc' },
    ]) {
      const result = await handler.handle(payload);
      expect(result).toMatchObject({ success: false, code: 'INVALID_PAYLOAD' });
    }
    expect(calls).toHaveLength(0);
  });

  it('path origin 非 github / 不一致 / origin 命令失败 → INVALID_PAYLOAD，不读取仓库', async () => {
    const mismatch = createHandler(() => ({ stdout: '[]', stderr: '' }), {
      origin: 'https://github.com/owner/other.git',
    });
    expect(await mismatch.handler.handle(makePayload('issue_list'))).toMatchObject({
      success: false,
      code: 'INVALID_PAYLOAD',
    });
    expect(mismatch.calls.filter((call) => call.file === 'gh')).toHaveLength(0);

    const gitlab = createHandler(() => ({ stdout: '[]', stderr: '' }), {
      origin: 'https://gitlab.com/owner/repo.git',
    });
    expect(await gitlab.handler.handle(makePayload('issue_list'))).toMatchObject({
      code: 'INVALID_PAYLOAD',
    });

    const gitFail = createHandler(() => ({ stdout: '[]', stderr: '' }), {
      origin: Object.assign(new Error('no origin'), { code: 'ENOENT' }),
    });
    expect(await gitFail.handler.handle(makePayload('issue_list'))).toMatchObject({
      code: 'INVALID_PAYLOAD',
    });
  });
});

describe('GitHubTrackerHandler 只读 action 与参数白名单', () => {
  it('issue_list：固定 gh argv、无 shell、cwd/timeout/maxBuffer 约束，映射结果与分页切片', async () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({ ...ghIssueRow(), number: i + 1 }));
    const { handler, calls } = createHandler(() => ({ stdout: JSON.stringify(rows), stderr: '' }));
    const result = await handler.handle(makePayload('issue_list'));
    expect(result.success).toBe(true);
    const data = result.data as { items: Array<Record<string, unknown>>; hasMore: boolean; page: number; perPage: number };
    expect(Object.keys(data).sort()).toEqual(Object.keys(fixture.results.issue_list.data).sort());
    expect(data.items).toHaveLength(20);
    expect(data.hasMore).toBe(true);
    expect(data.items[0]).toMatchObject({
      repoFullName: 'owner/repo',
      number: 1,
      title: 'Fix issue panel',
      state: 'OPEN',
      authorLogin: 'octo-user',
      commentCount: 2,
    });
    const ghCall = calls.find((call) => call.file === 'gh');
    expect(ghCall?.args).toEqual(fixture.handlerExpectations.issue_list.args);
    expect(ghCall?.options).toMatchObject({
      cwd: '/home/fake/project',
      timeout: GITHUB_TRACKER_TIMEOUT_MS,
      maxBuffer: GITHUB_TRACKER_MAX_BUFFER,
    });
    expect(ghCall?.args).not.toContain('sh');
    expect(ghCall?.args).not.toContain('-c');
  });

  it('issue_detail：映射 Closed 状态/标签/评论与 commentsTruncated，固定 argv', async () => {
    const comments = Array.from({ length: 101 }, (_, i) => ({
      id: `C_${i}`,
      author: { login: `user-${i}` },
      body: `comment ${i}`,
      createdAt: `2026-12-20T${String(i % 24).padStart(2, '0')}:00:00.000Z`,
    }));
    const { handler, calls } = createHandler(() => ({
      stdout: JSON.stringify({
        ...ghIssueRow(),
        state: 'CLOSED',
        body: 'Issue body markdown',
        comments,
      }),
      stderr: '',
    }));
    const result = await handler.handle(makePayload('issue_detail'));
    expect(result.success).toBe(true);
    const data = result.data as {
      repoFullName: string;
      issue: Record<string, unknown>;
      body: string;
      comments: unknown[];
      commentsTruncated: boolean;
    };
    expect(Object.keys(data).sort()).toEqual(Object.keys(fixture.results.issue_detail.data).sort());
    expect(data.repoFullName).toBe('owner/repo');
    expect(data.issue).toMatchObject({ number: 123, state: 'CLOSED', commentCount: 101 });
    expect(data.body).toBe('Issue body markdown');
    expect(data.comments).toHaveLength(100);
    expect(data.commentsTruncated).toBe(true);
    expect(calls.find((call) => call.file === 'gh')?.args).toEqual(
      fixture.handlerExpectations.issue_detail.args,
    );
  });

  it('pr_list：merged/draft 归一与精确分页切片，固定 argv', async () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({ ...ghPrRow(), number: i + 1 }));
    const { handler, calls } = createHandler(() => ({ stdout: JSON.stringify(rows), stderr: '' }));
    const result = await handler.handle({
      ...makePayload('pr_list'),
      state: 'all',
      page: 1,
      perPage: 20,
    });
    expect(result.success).toBe(true);
    const data = result.data as { items: Array<Record<string, unknown>>; hasMore: boolean };
    expect(data.items[0]).toMatchObject({
      repoFullName: 'owner/repo',
      state: 'MERGED',
      draft: true,
      headBranch: 'feat/x',
      baseBranch: 'main',
    });
    expect(data.hasMore).toBe(true);
    expect(calls.find((call) => call.file === 'gh')?.args).toEqual(
      fixture.handlerExpectations.pr_list.args,
    );
  });

  it('pr_detail：基础/统计/评论 + GraphQL Review Threads + Check Runs，失败优先排序/2KB 摘录/子项降级', async () => {
    const { handler, calls } = createHandler((args) => {
      if (args[0] === 'pr') {
        return {
          stdout: JSON.stringify({
            ...ghPrRow(),
            state: 'OPEN',
            isDraft: false,
            body: 'PR body',
            additions: 12,
            deletions: 3,
            changedFiles: 2,
            commits: 1,
            comments: [{ id: 'IC_1', author: { login: 'a' }, body: 'comment', createdAt: '2026-12-20T01:00:00.000Z' }],
            headRefOid: 'sha-head-1',
          }),
          stderr: '',
        };
      }
      if (args[0] === 'api' && args[1] === 'graphql') {
        return {
          stdout: JSON.stringify({
            data: {
              repository: {
                pullRequest: {
                  reviewThreads: {
                    pageInfo: { hasNextPage: false },
                    nodes: [
                      {
                        id: 'TH_1',
                        isResolved: false,
                        isOutdated: true,
                        path: 'src/a.ts',
                        line: null,
                        originalLine: 10,
                        diffHunk: '@@ -1 +1 @@',
                        comments: {
                          nodes: [
                            { id: 'PRRC_1', body: 'Please rename', author: { login: 'reviewer' }, createdAt: '2026-12-20T03:00:00.000Z' },
                            { id: 'PRRC_2', body: 'Will fix', author: { login: 'author' }, createdAt: '2026-12-21T03:00:00.000Z' },
                          ],
                        },
                      },
                    ],
                  },
                },
              },
            },
          }),
          stderr: '',
        };
      }
      if (args[1]?.includes('/check-runs')) {
        return {
          stdout: JSON.stringify({
            total_count: 2,
            check_runs: [
              {
                id: 9002,
                name: 'lint',
                status: 'completed',
                conclusion: 'success',
                output: { summary: 'ok' },
                html_url: 'https://github.com/owner/repo/runs/2',
                completed_at: '2026-12-21T02:00:00.000Z',
              },
              {
                id: 9001,
                name: 'build',
                status: 'completed',
                conclusion: 'failure',
                output: { summary: `FAIL ${'摘'.repeat(3000)}` },
                details_url: 'https://github.com/owner/repo/actions/runs/77/job/123',
                completed_at: '2026-12-21T01:00:00.000Z',
              },
            ],
          }),
          stderr: '',
        };
      }
      return { stdout: '', stderr: '' };
    });
    const result = await handler.handle(makePayload('pr_detail'));
    expect(result.success).toBe(true);
    const data = result.data as {
      pullRequest: Record<string, unknown>;
      body: string;
      additions: number;
      deletions: number;
      reviewThreads: Array<Record<string, unknown>>;
      checkRuns: Array<Record<string, unknown>>;
      reviewThreadsTruncated: boolean;
      checkRunsTruncated: boolean;
    };
    expect(Object.keys(data).sort()).toEqual(Object.keys(fixture.results.pr_detail.data).sort());
    expect(data.pullRequest).toMatchObject({ number: 42, state: 'OPEN', draft: false });
    expect(data.body).toBe('PR body');
    expect(data.additions).toBe(12);
    expect(data.deletions).toBe(3);
    expect(data.reviewThreads).toHaveLength(1);
    expect(data.reviewThreads[0]).toMatchObject({
      id: 'TH_1',
      path: 'src/a.ts',
      line: 10,
      body: 'Please rename',
      authorLogin: 'reviewer',
      isResolved: false,
      isOutdated: true,
    });
    expect((data.reviewThreads[0].comments as Array<Record<string, unknown>>).map((c) => c.id)).toEqual([
      'PRRC_1',
      'PRRC_2',
    ]);
    expect(data.checkRuns).toHaveLength(2);
    expect(data.checkRuns[0]).toMatchObject({ id: '9001', conclusion: 'FAILURE', status: 'COMPLETED' });
    expect(Buffer.byteLength(String(data.checkRuns[0].failureExcerpt), 'utf8')).toBeLessThanOrEqual(2048);
    expect(data.checkRuns[0].failureExcerpt).toContain('…（已截断）');
    expect(calls.filter((call) => call.file === 'gh')[0].args).toEqual(
      fixture.handlerExpectations.pr_detail.args,
    );

    const degraded = createHandler((args) => {
      if (args[0] === 'pr') {
        return {
          stdout: JSON.stringify({ ...ghPrRow(), state: 'OPEN', isDraft: false, headRefOid: 'sha-1', body: '' }),
          stderr: '',
        };
      }
      throw Object.assign(new Error('boom'), { stderr: 'HTTP 403 forbidden' });
    });
    const degradedResult = await degraded.handler.handle(makePayload('pr_detail'));
    expect(degradedResult.success).toBe(true);
    expect((degradedResult.data as Record<string, unknown>).reviewThreads).toEqual([]);
    expect((degradedResult.data as Record<string, unknown>).checkRuns).toEqual([]);
  });

  it('check_log：读取 Check Run + Job 日志尾部 ≤8KB UTF-8 安全并标注截断；404 降级 text=null；403 权限错误码', async () => {
    const longLog = `${fixture.largeLogTail.headMarker}\n${'中文😀'.repeat(4000)}\n${fixture.largeLogTail.tailMarker}`;
    const ok = createHandler((args) => {
      if (args[1]?.includes('/check-runs/')) {
        return {
          stdout: JSON.stringify({
            output: { summary: 'summary fallback' },
            details_url: 'https://github.com/owner/repo/actions/runs/77/job/123',
          }),
          stderr: '',
        };
      }
      if (args[1]?.includes('/actions/jobs/123/logs')) {
        return { stdout: longLog, stderr: '' };
      }
      return { stdout: '', stderr: '' };
    });
    const result = await ok.handler.handle(makePayload('check_log_job'));
    expect(result.success).toBe(true);
    const data = result.data as { text: string; truncated: boolean; source: string };
    expect(Object.keys(data).sort()).toEqual(Object.keys(fixture.results.check_log.data).sort());
    expect(data.truncated).toBe(true);
    expect(data.source).toBe('job_logs');
    expect(Buffer.byteLength(data.text, 'utf8')).toBeLessThanOrEqual(GITHUB_TRACKER_LOG_TAIL_BYTES);
    expect(data.text).not.toContain('\uFFFD');
    expect(data.text).toContain(fixture.largeLogTail.tailMarker);
    expect(data.text).not.toContain(fixture.largeLogTail.headMarker);
    expect(data.text.startsWith(fixture.largeLogTail.marker)).toBe(true);

    const notFound = createHandler((args) => {
      if (args[1]?.includes('/check-runs/')) {
        return { stdout: JSON.stringify({ output: { summary: 'summary fallback' } }), stderr: '' };
      }
      throw Object.assign(new Error('not found'), { stderr: 'HTTP 404 Not Found' });
    });
    const notFoundResult = await notFound.handler.handle(makePayload('check_log'));
    expect(notFoundResult.success).toBe(true);
    expect(notFoundResult.data).toMatchObject({ text: null, truncated: false, source: 'check_run' });

    const forbidden = createHandler((args) => {
      if (args[1]?.includes('/check-runs/')) {
        return {
          stdout: JSON.stringify({
            output: {},
            details_url: 'https://github.com/owner/repo/actions/runs/77/job/123',
          }),
          stderr: '',
        };
      }
      throw Object.assign(new Error('forbidden'), { stderr: 'HTTP 403 Forbidden: Resource not accessible' });
    });
    const forbiddenResult = await forbidden.handler.handle(makePayload('check_log'));
    expect(forbiddenResult).toMatchObject({
      success: false,
      code: 'GH_SCOPE_INSUFFICIENT',
      error: 'github scope insufficient',
    });
    expect(JSON.stringify(forbiddenResult)).not.toContain('Resource not accessible');
  });

  it('formatGithubLogTail 多字节截断不切裂且 ≤8KB', () => {
    const tail = formatGithubLogTail(`${'😀中文'.repeat(5000)}TAIL`);
    expect(tail.truncated).toBe(true);
    expect(Buffer.byteLength(tail.text, 'utf8')).toBeLessThanOrEqual(GITHUB_TRACKER_LOG_TAIL_BYTES);
    expect(tail.text).not.toContain('\uFFFD');
    expect(tail.text.endsWith('TAIL')).toBe(true);
  });
});

describe('GitHubTrackerHandler label_list 只读标签列表', () => {
  it('固定 argv/无 shell/cwd/timeout/maxBuffer 与共享 fixture 一致，结果归一、去重、升序、描述有界', async () => {
    const fixtureItems = fixture.results.label_list.data.items as Array<Record<string, unknown>>;
    const rows = [
      ...fixtureItems,
      { name: 'BUG', color: 'ffffff', description: '重复' },
      { name: '   ', color: '123456', description: '空名' },
      { name: 'x'.repeat(51), color: '123456', description: '超长' },
      { name: 'zeta', color: 'not-a-color', description: `${'长'.repeat(205)}😀` },
    ];
    const { handler, calls } = createHandler(() => ({
      stdout: JSON.stringify(rows),
      stderr: '',
    }));
    const result = await handler.handle(makePayload('label_list'));
    expect(result.success).toBe(true);
    const data = result.data as { items: Array<Record<string, unknown>>; truncated: boolean };
    expect(Object.keys(data).sort()).toEqual(Object.keys(fixture.results.label_list.data).sort());
    expect(data.truncated).toBe(false);
    expect(data.items.map((item) => item.name)).toEqual(['bug', 'docs', 'enhancement', 'zeta']);
    expect(data.items[0]).toEqual({
      name: 'bug',
      color: 'd73a4a',
      description: 'Something is broken',
    });
    expect(data.items[1]).toEqual({ name: 'docs', color: null, description: null });
    expect(data.items[2]).toEqual({
      name: 'enhancement',
      color: '00aaff',
      description: 'New feature',
    });
    expect(data.items[3].color).toBeNull();
    expect(Array.from(String(data.items[3].description)).length).toBeLessThanOrEqual(200);
    expect(data.items[3].description).toContain('…（已截断）');

    const ghCall = calls.find((call) => call.file === 'gh');
    expect(ghCall?.args).toEqual(fixture.handlerExpectations.label_list.args);
    expect(ghCall?.args).not.toContain('-c');
    expect(ghCall?.options).toMatchObject({
      cwd: '/home/fake/project',
      timeout: GITHUB_TRACKER_TIMEOUT_MS,
      maxBuffer: GITHUB_TRACKER_MAX_BUFFER,
    });
  });

  it('501 输入切片 500 且 truncated=true；500 输入 truncated=false；非法 JSON/根对象 → GH_UNAVAILABLE', async () => {
    const makeRows = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        name: `label-${String(index).padStart(3, '0')}`,
        color: 'd73a4a',
        description: null,
      }));

    const fiveHundred = createHandler(() => ({ stdout: JSON.stringify(makeRows(500)), stderr: '' }));
    const result500 = await fiveHundred.handler.handle(makePayload('label_list'));
    expect((result500.data as { items: unknown[]; truncated: boolean }).items).toHaveLength(500);
    expect((result500.data as { truncated: boolean }).truncated).toBe(false);

    const fiveOhOne = createHandler(() => ({ stdout: JSON.stringify(makeRows(501)), stderr: '' }));
    const result501 = await fiveOhOne.handler.handle(makePayload('label_list'));
    expect((result501.data as { items: unknown[]; truncated: boolean }).items).toHaveLength(500);
    expect((result501.data as { truncated: boolean }).truncated).toBe(true);

    const invalidJson = createHandler(() => ({ stdout: 'not-json', stderr: '' }));
    expect(await invalidJson.handler.handle(makePayload('label_list'))).toMatchObject({
      success: false,
      code: 'GH_UNAVAILABLE',
    });

    const objectRoot = createHandler(() => ({ stdout: JSON.stringify({ items: [] }), stderr: '' }));
    expect(await objectRoot.handler.handle(makePayload('label_list'))).toMatchObject({
      success: false,
      code: 'GH_UNAVAILABLE',
    });
  });

  it('仓库 origin 不一致 → INVALID_PAYLOAD 且不执行 label 命令；gh 错误分类安全文案', async () => {
    const mismatch = createHandler(() => ({ stdout: '[]', stderr: '' }), {
      origin: 'https://github.com/owner/other.git',
    });
    expect(await mismatch.handler.handle(makePayload('label_list'))).toMatchObject({
      success: false,
      code: 'INVALID_PAYLOAD',
    });
    expect(mismatch.calls.filter((call) => call.file === 'gh')).toHaveLength(0);

    const rateLimited = createHandler(() => {
      throw Object.assign(new Error('failed'), {
        stderr: 'HTTP 429 Too Many Requests\nRetry-After: 30 token=SECRET',
      });
    });
    const rate = await rateLimited.handler.handle(makePayload('label_list'));
    expect(rate).toMatchObject({ success: false, code: 'GH_RATE_LIMITED', retryAfterSeconds: 30 });
    expect(JSON.stringify(rate)).not.toMatch(/SECRET|token/i);

    const notFound = createHandler(() => {
      throw Object.assign(new Error('failed'), { stderr: 'HTTP 404 Not Found' });
    });
    expect(await notFound.handler.handle(makePayload('label_list'))).toMatchObject({
      success: false,
      code: 'GH_NOT_FOUND',
    });
  });
});

describe('GitHubTrackerHandler 错误分类（不透传原始输出/token）', () => {
  it('ENOENT/超时 → GH_UNAVAILABLE；403 scope → GH_SCOPE_INSUFFICIENT；429 → GH_RATE_LIMITED；404 → GH_NOT_FOUND，错误文案安全', async () => {
    const cases: Array<{ error: Record<string, unknown>; code: string; retry?: number }> = [
      { error: { code: 'ENOENT', message: 'spawn gh ENOENT' }, code: 'GH_UNAVAILABLE' },
      { error: { killed: true, signal: 'SIGTERM' }, code: 'GH_UNAVAILABLE' },
      { error: { stderr: 'HTTP 403 forbidden: token=SECRET' }, code: 'GH_SCOPE_INSUFFICIENT' },
      {
        error: { stderr: 'HTTP 429 Too Many Requests\nRetry-After: 30' },
        code: 'GH_RATE_LIMITED',
        retry: 30,
      },
      { error: { stderr: 'HTTP 404 Not Found' }, code: 'GH_NOT_FOUND' },
    ];
    for (const entry of cases) {
      const { handler } = createHandler(() => {
        throw Object.assign(new Error('command failed'), entry.error);
      });
      const result = await handler.handle(makePayload('issue_list'));
      expect(result).toMatchObject({ success: false, code: entry.code });
      if (entry.retry !== undefined) expect(result.retryAfterSeconds).toBe(entry.retry);
      expect(result.error).not.toMatch(/SECRET|token|forbidden/i);
    }
  });
});
