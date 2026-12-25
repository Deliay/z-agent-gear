import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/session.js', () => ({
  Session: { findOne: vi.fn() },
}));

vi.mock('../models/session-checkpoint.js', () => ({
  SessionCheckpoint: { findOne: vi.fn() },
}));

vi.mock('./session.js', () => ({
  sessionService: { assertSessionWritable: vi.fn() },
}));

vi.mock('./commit-settings-service.js', () => ({
  commitSettingsService: { resolveWorktreeCommitter: vi.fn() },
}));

vi.mock('./github.js', () => ({
  githubService: {
    resolveRepoFullNameForSession: vi.fn(),
    findOpenPullRequest: vi.fn(),
    listRecentPullRequest: vi.fn(),
    createPullRequest: vi.fn(),
  },
  parseGitHubPullRequestUrl: vi.fn((url: string | null | undefined) => {
    const raw = typeof url === 'string' ? url.trim() : '';
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return null;
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (segments.length !== 4 || segments[2] !== 'pull') return null;
      const number = Number(segments[3]);
      if (!Number.isInteger(number) || number <= 0) return null;
      return { repoFullName: `${segments[0]}/${segments[1]}`, number };
    } catch {
      return null;
    }
  }),
}));

vi.mock('./working-directory-default-branch.js', () => ({
  resolveWorkingDirectoryDefaultBranch: vi.fn(),
}));

vi.mock('./billing-client.js', () => ({
  billingClient: {
    getOrCreateAccount: vi.fn(),
    createSessionApiKey: vi.fn(),
    revokeApiKeyById: vi.fn(),
  },
  InsufficientBalanceError: class InsufficientBalanceError extends Error {
    readonly code = 'INSUFFICIENT_BALANCE';
  },
}));

vi.mock('./llm-api.js', () => ({
  llmApiService: { chatCompletion: vi.fn() },
}));

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn(),
}));

vi.mock('./git-root.js', () => ({
  isGitWriteTargetShared: vi.fn(),
}));

vi.mock('../config/index.js', () => ({
  config: { cloudHostModelBaseUrl: 'http://model-gateway' },
}));

import { Session } from '../models/session.js';
import { SessionCheckpoint } from '../models/session-checkpoint.js';
import { sessionService } from './session.js';
import { commitSettingsService } from './commit-settings-service.js';
import { githubService } from './github.js';
import { resolveWorkingDirectoryDefaultBranch } from './working-directory-default-branch.js';
import { billingClient } from './billing-client.js';
import { llmApiService } from './llm-api.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { isGitWriteTargetShared } from './git-root.js';
import { GitChangesError, gitChangesService } from './git-changes-service.js';

const sessionDoc = (overrides: Record<string, unknown> = {}) => ({
  _id: 'sess-1',
  controllerId: 'ctrl-1',
  workspaceId: null,
  tenantId: 'tenant-1',
  cwd: '/repo/packages/foo',
  worktreePath: '/repo/.worktrees/feat-x',
  currentModelId: 'model-a',
  availableModels: [],
  ...overrides,
});

const lean = (value: unknown) => ({ lean: vi.fn().mockResolvedValue(value) });
const AI_BUDGET_FOR_TEST = 32 * 1024;

let redis: {
  get: ReturnType<typeof vi.fn>;
  del: ReturnType<typeof vi.fn>;
  set: ReturnType<typeof vi.fn>;
  eval: ReturnType<typeof vi.fn>;
};

function useSession(doc: Record<string, unknown> | null = sessionDoc()): void {
  vi.mocked(Session.findOne).mockReturnValue(lean(doc) as never);
}

function queueResult(value: unknown): void {
  redis.get.mockResolvedValueOnce(JSON.stringify(value));
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  redis = {
    get: vi.fn(),
    del: vi.fn().mockResolvedValue(1),
    set: vi.fn().mockResolvedValue('OK'),
    eval: vi.fn().mockResolvedValue(1),
  };
  vi.mocked(getRedisClient).mockReturnValue(redis as never);
  vi.mocked(publish).mockResolvedValue(undefined as never);
  vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined);
  vi.mocked(isGitWriteTargetShared).mockResolvedValue(false);
  vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue(null);
  vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue(null);
  vi.mocked(billingClient.revokeApiKeyById).mockResolvedValue(undefined);
});

describe('GitChangesService 守卫与取数（T-GDCS1~3）', () => {
  it('归属校验：非本人会话抛 Session not found', async () => {
    useSession(null);
    await expect(gitChangesService.status('sess-1', 'user-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Session not found',
    });
  });

  it('Bot 会话归属校验：同工作区非本人抛 Session not found', async () => {
    useSession(sessionDoc({ botId: 'bot-1', userId: 'other-user' }));
    await expect(gitChangesService.status('sess-1', 'user-1')).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Session not found',
    });
  });

  it('status 映射三清单，totalCount 对 MM 文件去重', async () => {
    useSession();
    queueResult({
      isGitRepo: true,
      currentBranch: 'feat/x',
      ahead: 2,
      behind: 1,
      gitTopLevel: '/repo',
      originUrl: 'git@github.com:o/r.git',
      staged: [
        { path: 'a.ts', changeType: 'modified', binary: false, additions: 1, deletions: 0 },
        { path: 'c.ts', changeType: 'modified', binary: false, additions: 1, deletions: 1 },
      ],
      unstaged: [
        { path: 'c.ts', changeType: 'modified', binary: false, additions: 2, deletions: 2 },
      ],
      untracked: [{ path: 'u.ts', changeType: 'untracked', binary: false }],
    });

    const result = await gitChangesService.status('sess-1', 'user-1');
    expect(result.isGitRepo).toBe(true);
    expect(result.currentBranch).toBe('feat/x');
    expect(result.ahead).toBe(2);
    expect(result.behind).toBe(1);
    expect(result.totalCount).toBe(3);
  });

  it('diff CHECKPOINT_RANGE 将 checkpoint 解析为 commitSha 并透传 fromRef/toRef', async () => {
    useSession();
    vi.mocked(SessionCheckpoint.findOne)
      .mockReturnValueOnce(lean({ commitSha: 'from-sha' }) as never)
      .mockReturnValueOnce(lean({ commitSha: 'to-sha' }) as never);
    queueResult({ files: [], truncated: false, sizeBytes: 0 });

    const result = await gitChangesService.diff('sess-1', 'user-1', {
      scope: 'CHECKPOINT_RANGE',
      fromCheckpointId: 'cp-1',
      toCheckpointId: 'cp-2',
    });

    expect(publish).toHaveBeenCalledWith(
      'session:command',
      expect.objectContaining({
        type: 'git:diff',
        scope: 'CHECKPOINT_RANGE',
        fromRef: 'from-sha',
        toRef: 'to-sha',
      }),
    );
    expect(result).toMatchObject({ fromRef: 'from-sha', toRef: 'to-sha' });
  });

  it('diff toCheckpointId 缺省时 toRef 为空（不造兜底值）', async () => {
    useSession();
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(lean({ commitSha: 'from-sha' }) as never);
    queueResult({ files: [], truncated: false, sizeBytes: 0 });

    await gitChangesService.diff('sess-1', 'user-1', {
      scope: 'CHECKPOINT_RANGE',
      fromCheckpointId: 'cp-1',
    });
    const command = vi.mocked(publish).mock.calls[0][1] as Record<string, unknown>;
    expect(command).not.toHaveProperty('toRef');
  });

  it('checkpoint 不存在/非本会话统一 CHECKPOINT_NOT_FOUND', async () => {
    useSession();
    vi.mocked(SessionCheckpoint.findOne).mockReturnValue(lean(null) as never);
    await expect(
      gitChangesService.diff('sess-1', 'user-1', {
        scope: 'CHECKPOINT_RANGE',
        fromCheckpointId: 'missing',
      }),
    ).rejects.toMatchObject({ code: 'CHECKPOINT_NOT_FOUND' });
    expect(publish).not.toHaveBeenCalled();
  });

  it('控制器返回 BASE_REF_NOT_FOUND 时归一为该错误码', async () => {
    useSession();
    queueResult({ files: [], truncated: false, sizeBytes: 0, code: 'BASE_REF_NOT_FOUND' });
    await expect(
      gitChangesService.diff('sess-1', 'user-1', { scope: 'VS_BASE', baseBranch: 'main' }),
    ).rejects.toMatchObject({ code: 'BASE_REF_NOT_FOUND', message: '基准分支不存在，无法对比' });
  });

  it('写守卫：只读会话 stage/commit/push/AI 生成逐字拒绝', async () => {
    useSession();
    vi.mocked(sessionService.assertSessionWritable).mockRejectedValue(new Error('session is ended'));
    await expect(gitChangesService.stage('sess-1', 'user-1', ['a.ts'], true)).rejects.toThrow(
      'session is ended',
    );
    await expect(gitChangesService.commit('sess-1', 'user-1', 'feat: x', true)).rejects.toThrow(
      'session is ended',
    );
    await expect(gitChangesService.push('sess-1', 'user-1')).rejects.toThrow('session is ended');
    await expect(gitChangesService.generateCommitMessage('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );
  });

  it('写守卫：已结束会话即使只读判定为可写也逐字拒绝', async () => {
    useSession(sessionDoc({ status: 'ended' }));
    vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined);
    await expect(gitChangesService.stage('sess-1', 'user-1', ['a.ts'], true)).rejects.toThrow(
      'session is ended',
    );
    await expect(gitChangesService.commit('sess-1', 'user-1', 'feat: x', true)).rejects.toThrow(
      'session is ended',
    );
    await expect(gitChangesService.push('sess-1', 'user-1')).rejects.toThrow('session is ended');
    await expect(gitChangesService.createPullRequest('sess-1', 'user-1', { title: 'x' })).rejects.toThrow(
      'session is ended',
    );
    await expect(gitChangesService.generateCommitMessage('sess-1', 'user-1')).rejects.toThrow(
      'session is ended',
    );
  });

  it('共享仓库写目标命中返回 WORKSPACE_SHARED payload 且不下发 RPC', async () => {
    useSession();
    vi.mocked(isGitWriteTargetShared).mockResolvedValue(true);
    const result = await gitChangesService.stage('sess-1', 'user-1', ['a.ts'], true);
    expect(result).toMatchObject({ success: false, code: 'WORKSPACE_SHARED' });
    expect(publish).not.toHaveBeenCalled();
  });

  it('路径越界（../ 与绝对路径）走 payload 且不下发', async () => {
    useSession();
    expect(await gitChangesService.stage('sess-1', 'user-1', ['../etc/passwd'], true)).toMatchObject({
      success: false,
      code: 'PATH_OUT_OF_BOUNDS',
    });
    expect(await gitChangesService.stage('sess-1', 'user-1', ['/abs/path'], true)).toMatchObject({
      success: false,
      code: 'PATH_OUT_OF_BOUNDS',
    });
    expect(publish).not.toHaveBeenCalled();
  });

  it('参数校验：空 paths / 空 message / 非法标题走 payload（不抛 GraphQL 错误）', async () => {
    useSession();
    expect(await gitChangesService.stage('sess-1', 'user-1', [], true)).toMatchObject({
      success: false,
      code: 'VALIDATION_ERROR',
    });
    expect(await gitChangesService.commit('sess-1', 'user-1', '   ', true)).toMatchObject({
      success: false,
      code: 'VALIDATION_ERROR',
    });
    expect(
      await gitChangesService.createPullRequest('sess-1', 'user-1', { title: '' }),
    ).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
  });

  it('非法 baseBranch（--help / 含空格）在服务层拒绝', async () => {
    useSession();
    await expect(
      gitChangesService.diff('sess-1', 'user-1', { scope: 'VS_BASE', baseBranch: '--help' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(
      gitChangesService.diff('sess-1', 'user-1', { scope: 'VS_BASE', baseBranch: 'feat x' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(publish).not.toHaveBeenCalled();
  });
});

describe('GitChangesService 交付编排（T-GDCS4~6）', () => {
  it('commit 三态 committer 与 commitHash→commitSha 映射', async () => {
    useSession();
    vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue({
      name: 'Alice',
      email: 'alice@example.com',
      coAuthorName: 'bot',
      coAuthorEmail: 'bot@example.com',
    });
    queueResult({ success: true, commitHash: 'abc1234' });
    queueResult({ isGitRepo: true, staged: [], unstaged: [], untracked: [] });

    const result = await gitChangesService.commit('sess-1', 'user-1', 'feat: x', false);

    const command = vi.mocked(publish).mock.calls[0][1] as Record<string, unknown>;
    expect(command).toMatchObject({
      type: 'git:commit',
      message: 'feat: x',
      stageAll: false,
      committer: {
        name: 'Alice',
        email: 'alice@example.com',
        coAuthorName: 'bot',
        coAuthorEmail: 'bot@example.com',
      },
    });
    expect(result.commitSha).toBe('abc1234');
    expect(result.success).toBe(true);
  });

  it('UNSET 不带 committer 字段', async () => {
    useSession();
    vi.mocked(commitSettingsService.resolveWorktreeCommitter).mockResolvedValue(null);
    queueResult({ success: true, commitHash: 'abc1234' });
    queueResult({ isGitRepo: true, staged: [], unstaged: [], untracked: [] });

    await gitChangesService.commit('sess-1', 'user-1', 'feat: x', true);
    const command = vi.mocked(publish).mock.calls[0][1] as Record<string, unknown>;
    expect(command).not.toHaveProperty('committer');
  });

  it('空提交回执 NOTHING_TO_COMMIT 走 payload 不抛错', async () => {
    useSession();
    queueResult({ success: false, code: 'NOTHING_TO_COMMIT' });
    const result = await gitChangesService.commit('sess-1', 'user-1', 'feat: x', true);
    expect(result).toMatchObject({
      success: false,
      commitSha: null,
      code: 'NOTHING_TO_COMMIT',
      error: '没有可提交的变更',
    });
  });

  it('push 透传回执且无 force 字段', async () => {
    useSession();
    queueResult({ success: true, branch: 'feat/x', remote: 'origin', ahead: 0, behind: 0 });
    const result = await gitChangesService.push('sess-1', 'user-1');
    expect(result).toMatchObject({ success: true, branch: 'feat/x', remote: 'origin' });
    const command = vi.mocked(publish).mock.calls[0][1] as Record<string, unknown>;
    expect(command).not.toHaveProperty('force');
  });

  it('push 非快进/默认分支错误码逐字', async () => {
    useSession();
    queueResult({ success: false, code: 'PUSH_DEFAULT_BRANCH_BLOCKED' });
    const result = await gitChangesService.push('sess-1', 'user-1');
    expect(result).toMatchObject({ code: 'PUSH_DEFAULT_BRANCH_BLOCKED', error: '默认分支禁止强推' });
  });

  it('PR 前置边界三码校验先行（零创建调用）', async () => {
    useSession();
    const statusSpy = vi.spyOn(gitChangesService, 'status');
    const baseStatus = {
      isGitRepo: true,
      currentBranch: 'main',
      baseBranch: 'main',
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      totalCount: 0,
    };

    statusSpy.mockResolvedValueOnce({ ...baseStatus });
    expect(
      await gitChangesService.createPullRequest('sess-1', 'user-1', { title: 't' }),
    ).toMatchObject({ success: false, code: 'PR_HEAD_EQUALS_BASE' });

    statusSpy.mockResolvedValueOnce({ ...baseStatus, currentBranch: null });
    expect(
      await gitChangesService.createPullRequest('sess-1', 'user-1', { title: 't' }),
    ).toMatchObject({ success: false, code: 'PR_DETACHED_HEAD' });

    statusSpy.mockResolvedValueOnce({
      ...baseStatus,
      currentBranch: 'feat/x',
      hasUpstream: false,
      hasRemoteBranch: false,
      ahead: 2,
    });
    expect(
      await gitChangesService.createPullRequest('sess-1', 'user-1', { title: 't' }),
    ).toMatchObject({ success: false, code: 'PR_HEAD_NOT_PUSHED' });

    expect(vi.mocked(githubService.createPullRequest)).not.toHaveBeenCalled();
  });

  it('无 upstream 但远端已有分支时放行创建 PR（不误判 PR_HEAD_NOT_PUSHED）', async () => {
    useSession();
    vi.spyOn(gitChangesService, 'status').mockResolvedValue({
      isGitRepo: true,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      hasUpstream: false,
      hasRemoteBranch: true,
      ahead: 2,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      totalCount: 0,
    });
    vi.mocked(githubService.resolveRepoFullNameForSession).mockResolvedValue('owner/repo');
    vi.mocked(githubService.findOpenPullRequest).mockResolvedValue(null);
    vi.mocked(githubService.createPullRequest).mockResolvedValue({
      number: 9,
      url: 'https://github.com/owner/repo/pull/9',
      title: 'feat: x',
      state: 'open',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feat/x',
    });

    const result = await gitChangesService.createPullRequest('sess-1', 'user-1', { title: 'feat: x' });
    expect(result).toMatchObject({ success: true, created: true, pullRequest: { number: 9 } });
  });

  it('App 通道幂等：已有 open PR 返回 created=false', async () => {
    useSession();
    vi.spyOn(gitChangesService, 'status').mockResolvedValue({
      isGitRepo: true,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      hasUpstream: true,
      hasRemoteBranch: true,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      totalCount: 0,
    });
    vi.mocked(githubService.resolveRepoFullNameForSession).mockResolvedValue('owner/repo');
    vi.mocked(githubService.findOpenPullRequest).mockResolvedValue({
      number: 7,
      url: 'https://github.com/owner/repo/pull/7',
      title: 'feat: x',
      state: 'open',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feat/x',
    });

    const result = await gitChangesService.createPullRequest('sess-1', 'user-1', { title: 'feat: x' });
    expect(result).toMatchObject({ success: true, created: false, pullRequest: { number: 7 } });
    expect(result.pullRequest?.source).toBe('github_app');
    expect(githubService.createPullRequest).not.toHaveBeenCalled();
  });

  it('getPullRequest gh 回退按回执如实映射 title/state/draft/base/head', async () => {
    useSession();
    vi.spyOn(gitChangesService, 'status').mockResolvedValue({
      isGitRepo: true,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      hasUpstream: true,
      hasRemoteBranch: true,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      totalCount: 0,
      originUrl: null,
    });
    vi.mocked(githubService.resolveRepoFullNameForSession).mockResolvedValue(null);
    queueResult({
      success: true,
      number: 7,
      url: 'https://github.com/owner/repo/pull/7',
      title: 'merged pr',
      state: 'merged',
      draft: true,
      baseBranch: 'main',
      headBranch: 'feat/x',
      existed: true,
    });

    const result = await gitChangesService.getPullRequest('sess-1', 'user-1');
    expect(result).toMatchObject({
      number: 7,
      title: 'merged pr',
      state: 'merged',
      draft: true,
      baseBranch: 'main',
      headBranch: 'feat/x',
      source: 'gh_cli',
    });
  });

  it('无 upstream 且远端分支探测未知（null）时放行', async () => {
    useSession();
    vi.spyOn(gitChangesService, 'status').mockResolvedValue({
      isGitRepo: true,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      hasUpstream: false,
      hasRemoteBranch: null,
      ahead: 2,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      totalCount: 0,
    });
    vi.mocked(githubService.resolveRepoFullNameForSession).mockResolvedValue('owner/repo');
    vi.mocked(githubService.findOpenPullRequest).mockResolvedValue(null);
    vi.mocked(githubService.createPullRequest).mockResolvedValue({
      number: 11,
      url: 'https://github.com/owner/repo/pull/11',
      title: 'feat: x',
      state: 'open',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feat/x',
    });

    const result = await gitChangesService.createPullRequest('sess-1', 'user-1', { title: 'feat: x' });
    expect(result).toMatchObject({ success: true, created: true, pullRequest: { number: 11 } });
  });

  it('App 通道失败回退 gh（不误报 GITHUB_NOT_BOUND）', async () => {
    useSession();
    vi.spyOn(gitChangesService, 'status').mockResolvedValue({
      isGitRepo: true,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      hasUpstream: true,
      hasRemoteBranch: true,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      totalCount: 0,
    });
    vi.mocked(githubService.resolveRepoFullNameForSession).mockResolvedValue('owner/repo');
    vi.mocked(githubService.findOpenPullRequest).mockResolvedValue(null);
    vi.mocked(githubService.createPullRequest).mockRejectedValue(new Error('422 head invalid'));
    // gh view 失败 → 回退 create
    queueResult({ success: false, existed: false, code: 'GH_UNAVAILABLE' });
    queueResult({
      success: true,
      number: 42,
      url: 'https://github.com/owner/repo/pull/42',
      existed: false,
    });

    const result = await gitChangesService.createPullRequest('sess-1', 'user-1', { title: 'feat: x' });
    expect(result).toMatchObject({
      success: true,
      created: true,
      pullRequest: { number: 42, source: 'gh_cli' },
    });
  });

  it('gh 幂等：view 命中 open → created:false 且不再 create', async () => {
    useSession();
    vi.spyOn(gitChangesService, 'status').mockResolvedValue({
      isGitRepo: true,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      hasUpstream: true,
      hasRemoteBranch: true,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      totalCount: 0,
    });
    vi.mocked(githubService.resolveRepoFullNameForSession).mockResolvedValue(null);
    queueResult({
      success: true,
      number: 55,
      url: 'https://github.com/owner/repo/pull/55',
      title: 'existing',
      state: 'OPEN',
      draft: false,
      baseBranch: 'main',
      headBranch: 'feat/x',
      existed: true,
    });

    const result = await gitChangesService.createPullRequest('sess-1', 'user-1', { title: 'feat: x' });
    expect(result).toMatchObject({
      success: true,
      created: false,
      pullRequest: { number: 55, state: 'open', source: 'gh_cli' },
    });
    const commands = vi.mocked(publish).mock.calls.map((call) => call[1] as Record<string, unknown>);
    expect(commands.filter((command) => command.type === 'git:pr' && command.action === 'create').length).toBe(0);
  });

  it('gh 幂等：view 命中 closed/merged 不阻断 create', async () => {
    useSession();
    vi.spyOn(gitChangesService, 'status').mockResolvedValue({
      isGitRepo: true,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      hasUpstream: true,
      hasRemoteBranch: true,
      ahead: 0,
      behind: 0,
      staged: [],
      unstaged: [],
      untracked: [],
      totalCount: 0,
    });
    vi.mocked(githubService.resolveRepoFullNameForSession).mockResolvedValue(null);
    queueResult({ success: true, number: 56, url: 'https://github.com/owner/repo/pull/56', state: 'MERGED', existed: true });
    queueResult({ success: true, number: 57, url: 'https://github.com/owner/repo/pull/57', existed: false });

    const result = await gitChangesService.createPullRequest('sess-1', 'user-1', { title: 'feat: x' });
    expect(result).toMatchObject({
      success: true,
      created: true,
      pullRequest: { number: 57, source: 'gh_cli' },
    });
  });

  function mockAiDiff(patches: Record<string, string>, truncated = false): void {
    vi.spyOn(gitChangesService, 'diff').mockImplementation(async (_sessionId, _userId, input) => {
      if (input.filePath) {
        return {
          scope: input.scope,
          baseBranch: null,
          fromRef: null,
          toRef: null,
          filePath: input.filePath,
          patch: patches[input.filePath] ?? '',
          truncated,
          sizeBytes: Buffer.byteLength(patches[input.filePath] ?? '', 'utf8'),
          files: [],
          generatedAt: new Date().toISOString(),
        };
      }
      return {
        scope: input.scope,
        baseBranch: null,
        fromRef: null,
        toRef: null,
        filePath: null,
        patch: null,
        truncated: false,
        sizeBytes: 0,
        files: Object.keys(patches).map((path) => ({
          path,
          changeType: 'modified' as const,
          binary: false,
          additions: 2,
          deletions: 1,
        })),
        generatedAt: new Date().toISOString(),
      };
    });
  }

  it('AI 生成：输入包含 Diff 正文，成功返回归一化 message 且 finally 吊销 Key', async () => {
    useSession();
    mockAiDiff({ 'a.ts': '@@ -1 +1 @@\n-a\n+b\n' });
    vi.mocked(billingClient.getOrCreateAccount).mockResolvedValue({ id: 'acc-1' } as never);
    vi.mocked(billingClient.createSessionApiKey).mockResolvedValue({
      apiKey: { id: 'key-1' },
      secret: 'sk-test',
    } as never);
    vi.mocked(llmApiService.chatCompletion).mockResolvedValue({
      content: '```text\nfeat: add x\n```',
      model: 'model-a',
    });

    const result = await gitChangesService.generateCommitMessage('sess-1', 'user-1');
    expect(result).toMatchObject({ message: 'feat: add x', model: 'model-a', truncatedInput: false });
    const messages = vi.mocked(llmApiService.chatCompletion).mock.calls[0][0].messages;
    expect(messages.at(-1)?.content).toContain('差异:');
    expect(messages.at(-1)?.content).toContain('@@ -1 +1 @@');
    expect(billingClient.revokeApiKeyById).toHaveBeenCalledWith('key-1');
  });

  it('AI 生成：patch 超出输入预算时 truncatedInput=true', async () => {
    useSession();
    mockAiDiff({ 'big.ts': 'x'.repeat(AI_BUDGET_FOR_TEST + 100) });
    vi.mocked(billingClient.getOrCreateAccount).mockResolvedValue({ id: 'acc-1' } as never);
    vi.mocked(billingClient.createSessionApiKey).mockResolvedValue({
      apiKey: { id: 'key-trunc' },
      secret: 'sk-test',
    } as never);
    vi.mocked(llmApiService.chatCompletion).mockResolvedValue({ content: 'feat: big', model: 'm' });

    const result = await gitChangesService.generateCommitMessage('sess-1', 'user-1');
    expect(result.truncatedInput).toBe(true);
    expect(billingClient.revokeApiKeyById).toHaveBeenCalledWith('key-trunc');
  });

  it('AI 生成：模型网关 402 映射 INSUFFICIENT_BALANCE 且仍吊销 Key', async () => {
    useSession();
    mockAiDiff({});
    vi.mocked(billingClient.getOrCreateAccount).mockResolvedValue({ id: 'acc-1' } as never);
    vi.mocked(billingClient.createSessionApiKey).mockResolvedValue({
      apiKey: { id: 'key-2' },
      secret: 'sk-test',
    } as never);
    vi.mocked(llmApiService.chatCompletion).mockRejectedValue(
      Object.assign(new Error('payment required'), { status: 402 }),
    );

    await expect(gitChangesService.generateCommitMessage('sess-1', 'user-1')).rejects.toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
    });
    expect(billingClient.revokeApiKeyById).toHaveBeenCalledWith('key-2');
  });

  it('AI 生成：超时映射 MODEL_UNAVAILABLE 且仍吊销 Key', async () => {
    useSession();
    mockAiDiff({});
    vi.mocked(billingClient.getOrCreateAccount).mockResolvedValue({ id: 'acc-1' } as never);
    vi.mocked(billingClient.createSessionApiKey).mockResolvedValue({
      apiKey: { id: 'key-3' },
      secret: 'sk-test',
    } as never);
    vi.mocked(llmApiService.chatCompletion).mockRejectedValue(new Error('request timed out'));

    await expect(gitChangesService.generateCommitMessage('sess-1', 'user-1')).rejects.toMatchObject({
      code: 'MODEL_UNAVAILABLE',
    });
    expect(billingClient.revokeApiKeyById).toHaveBeenCalledWith('key-3');
  });

  it('AI 生成：模型网关缺省映射 MODEL_UNAVAILABLE', async () => {
    useSession({ ...sessionDoc(), currentModelId: null });
    await expect(gitChangesService.generateCommitMessage('sess-1', 'user-1')).rejects.toMatchObject({
      code: 'MODEL_UNAVAILABLE',
    });
  });

  it('GitChangesError 携带 code/message', () => {
    const err = new GitChangesError('基准分支不存在，无法对比', 'BASE_REF_NOT_FOUND');
    expect(err.code).toBe('BASE_REF_NOT_FOUND');
    expect(err.message).toBe('基准分支不存在，无法对比');
  });
});

describe('GitChangesService 旧字段工作目录 baseBranch 解析（#482）', () => {
  it('status 的 baseBranch 解析使用 controllerWorkspaceId 而非租户 workspaceId', async () => {
    useSession(
      sessionDoc({
        workspaceId: 'tenant-workspace-id',
        workingDirectoryId: undefined,
        controllerWorkspaceId: 'dir-legacy-id',
      }),
    );
    queueResult({ isGitRepo: true, currentBranch: 'feat/x', staged: [], unstaged: [], untracked: [] });
    vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue('main');
    await gitChangesService.status('sess-1', 'user-1');
    expect(resolveWorkingDirectoryDefaultBranch).toHaveBeenCalledWith(
      expect.objectContaining({
        controllerId: 'ctrl-1',
        workingDirectoryId: 'dir-legacy-id',
      }),
    );
    expect(resolveWorkingDirectoryDefaultBranch).not.toHaveBeenCalledWith(
      expect.objectContaining({ workingDirectoryId: 'tenant-workspace-id' }),
    );
  });

  it('canonical workingDirectoryId 优先于 controllerWorkspaceId', async () => {
    useSession(
      sessionDoc({
        workspaceId: 'tenant-workspace-id',
        workingDirectoryId: 'dir-new-id',
        controllerWorkspaceId: 'dir-old-id',
      }),
    );
    queueResult({ isGitRepo: true, currentBranch: 'feat/x', staged: [], unstaged: [], untracked: [] });
    vi.mocked(resolveWorkingDirectoryDefaultBranch).mockResolvedValue('main');
    await gitChangesService.status('sess-1', 'user-1');
    expect(resolveWorkingDirectoryDefaultBranch).toHaveBeenCalledWith(
      expect.objectContaining({ workingDirectoryId: 'dir-new-id' }),
    );
  });
});
