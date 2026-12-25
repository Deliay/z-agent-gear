import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GraphQLError } from 'graphql';

vi.mock('../models/session.js', () => ({ Session: { findOne: vi.fn() } }));

import { Session } from '../models/session.js';
import { PrFeedbackDispatchService } from './pr-feedback-dispatch.js';
import { runWithWorkspace } from './workspace-context.js';
import { GitHubTrackerError } from './github-tracker-errors.js';
import type { RepoPullRequestDetailResult } from './github-tracker-types.js';

function lean(value: unknown) {
  return { lean: vi.fn().mockResolvedValue(value) };
}

const sessionDoc = {
  _id: 'sess-1',
  userId: 'user-1',
  status: 'idling',
  controllerId: 'ctrl-1',
  workingDirectoryId: 'wd-1',
  worktreePath: '/home/fake/project',
  cwd: '/home/fake/project',
};

const context = {
  pullRequest: {
    number: 42,
    url: 'https://github.com/owner/repo/pull/42',
    title: 'PR',
    state: 'open',
    draft: false,
    baseBranch: 'main',
    headBranch: 'feat/x',
    source: 'github_app' as const,
  },
  repoFullName: 'owner/repo',
  number: 42,
};

const detail: RepoPullRequestDetailResult = {
  repoFullName: 'owner/repo',
  source: 'GITHUB_APP',
  fetchedAt: '2026-12-21T00:00:00.000Z',
  pullRequest: {
    id: 'PR_42',
    repoFullName: 'owner/repo',
    number: 42,
    title: 'Add issue panel',
    state: 'OPEN',
    draft: false,
    authorLogin: 'octo-user',
    authorAvatarUrl: null,
    headBranch: 'feat/x',
    baseBranch: 'main',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-21T00:00:00.000Z',
    url: 'https://github.com/owner/repo/pull/42',
  },
  body: 'PR body',
  additions: 12,
  deletions: 3,
  changedFiles: 2,
  commits: 1,
  comments: [],
  reviewThreads: [
    {
      id: 'TH_1',
      path: 'src/a.ts',
      line: 10,
      side: 'RIGHT',
      diffHunk: '@@ -1,3 +1,4 @@\n+const x = 1;',
      body: 'Please rename x',
      authorLogin: 'reviewer',
      isResolved: false,
      isOutdated: false,
      comments: [
        {
          id: 'PRRC_1',
          authorLogin: 'reviewer',
          authorAvatarUrl: null,
          body: 'Please rename x',
          createdAt: '2026-12-21T03:00:00.000Z',
          url: null,
        },
        {
          id: 'PRRC_2',
          authorLogin: 'author',
          authorAvatarUrl: null,
          body: 'Will fix',
          createdAt: '2026-12-21T04:00:00.000Z',
          url: null,
        },
      ],
      url: null,
    },
    {
      id: 'TH_2',
      path: 'src/b.ts',
      line: 2,
      side: null,
      diffHunk: '@@',
      body: 'resolved',
      authorLogin: 'reviewer',
      isResolved: true,
      isOutdated: false,
      comments: [],
      url: null,
    },
  ],
  checkRuns: [
    {
      id: 'FAIL_1',
      name: 'build',
      status: 'COMPLETED',
      conclusion: 'FAILURE',
      summary: 'Build failed summary',
      failureExcerpt: 'Build failed excerpt',
      url: 'https://github.com/owner/repo/actions/runs/77/job/123',
      startedAt: null,
      completedAt: '2026-12-21T00:02:00.000Z',
    },
    {
      id: 'OK_1',
      name: 'lint',
      status: 'COMPLETED',
      conclusion: 'SUCCESS',
      summary: 'ok',
      failureExcerpt: 'ok',
      url: null,
      startedAt: null,
      completedAt: '2026-12-21T00:02:00.000Z',
    },
    {
      id: 'RUN_1',
      name: 'test',
      status: 'IN_PROGRESS',
      conclusion: null,
      summary: null,
      failureExcerpt: null,
      url: null,
      startedAt: null,
      completedAt: null,
    },
  ],
  reviewThreadsTruncated: false,
  checkRunsTruncated: false,
};

function makeDeps() {
  const tracker = {
    getLatestPullRequestDetailForSession: vi.fn().mockResolvedValue(detail),
    fetchCheckLogTailForSession: vi.fn().mockResolvedValue('LOG_TAIL_MARKER_1'),
  };
  const sessions = { assertSessionWritable: vi.fn().mockResolvedValue(undefined) };
  const queue = {
    enqueue: vi.fn().mockResolvedValue({
      id: 'qp-1',
      sessionId: 'sess-1',
      content: 'prompt',
      mode: 'QUEUE',
      status: 'PENDING',
    }),
  };
  const dispatcher = {
    settleAfterMutation: vi.fn().mockResolvedValue({ id: 'qp-1', status: 'DISPATCHING' }),
  };
  const steering = {
    steer: vi.fn().mockResolvedValue({ id: 'qp-steer', mode: 'STEER', status: 'PENDING' }),
  };
  const gitChanges = {
    resolveSessionPullRequestContext: vi.fn().mockResolvedValue(context),
  };
  return { tracker, sessions, queue, dispatcher, steering, gitChanges };
}

function makeService(deps: ReturnType<typeof makeDeps>) {
  return new PrFeedbackDispatchService({
    trackerService: deps.tracker,
    sessionService: deps.sessions,
    queueService: deps.queue,
    dispatcher: deps.dispatcher,
    steeringService: deps.steering,
    gitChanges: deps.gitChanges,
  });
}

const validInput = {
  repoFullName: 'owner/repo',
  pullRequestNumber: 42,
  checkRunIds: ['FAIL_1'],
  reviewThreadIds: ['TH_1'],
  customInstruction: '  请优先修复边界  ',
  deliveryMode: 'QUEUE' as const,
};

let deps: ReturnType<typeof makeDeps>;
let service: PrFeedbackDispatchService;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(Session.findOne).mockReturnValue(lean(sessionDoc) as never);
  deps = makeDeps();
  service = makeService(deps);
});

describe('PrFeedbackDispatchService 固定守卫顺序', () => {
  it('会话不存在统一 Session not found 且零副作用', async () => {
    vi.mocked(Session.findOne).mockReturnValue(lean(null) as never);
    await expect(
      service.dispatchPrFeedbackToSession('user-1', 'missing', validInput),
    ).rejects.toThrow('Session not found');
    expect(deps.sessions.assertSessionWritable).not.toHaveBeenCalled();
    expect(deps.gitChanges.resolveSessionPullRequestContext).not.toHaveBeenCalled();
    expect(deps.queue.enqueue).not.toHaveBeenCalled();
  });

  it('显式拦截 ended（逐字 session is ended）先于 assertSessionWritable', async () => {
    vi.mocked(Session.findOne).mockReturnValue(
      lean({ ...sessionDoc, status: 'ended' }) as never,
    );
    await expect(
      service.dispatchPrFeedbackToSession('user-1', 'sess-1', validInput),
    ).rejects.toThrow('session is ended');
    expect(deps.sessions.assertSessionWritable).not.toHaveBeenCalled();
    expect(deps.queue.enqueue).not.toHaveBeenCalled();
  });

  it('全局工作区只读拒绝，会话只读六场景错误透传', async () => {
    const readonly = {
      id: 'global',
      tenantId: 'tenant',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: 'global',
    };
    await expect(
      runWithWorkspace(readonly, () =>
        service.dispatchPrFeedbackToSession('user-1', 'sess-1', validInput),
      ),
    ).rejects.toThrow('global workspace is read-only');
    expect(deps.sessions.assertSessionWritable).not.toHaveBeenCalled();

    deps.sessions.assertSessionWritable.mockRejectedValueOnce(new Error('session is ended'));
    await expect(
      service.dispatchPrFeedbackToSession('user-1', 'sess-1', validInput),
    ).rejects.toThrow('session is ended');
    expect(deps.queue.enqueue).not.toHaveBeenCalled();
  });
});

describe('PrFeedbackDispatchService 输入校验与 PR 一致性', () => {
  it('空选择且补充说明空白 → GITHUB_FEEDBACK_EMPTY；越界补充说明 → GITHUB_VALIDATION_ERROR；超 50 项拒绝', async () => {
    await expect(
      service.dispatchPrFeedbackToSession('user-1', 'sess-1', {
        repoFullName: 'owner/repo',
        pullRequestNumber: 42,
        checkRunIds: [],
        reviewThreadIds: [],
        customInstruction: '   ',
        deliveryMode: 'QUEUE',
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_FEEDBACK_EMPTY' });
    expect(deps.tracker.getLatestPullRequestDetailForSession).not.toHaveBeenCalled();

    await expect(
      service.dispatchPrFeedbackToSession('user-1', 'sess-1', {
        ...validInput,
        customInstruction: 'x'.repeat(2001),
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });

    await expect(
      service.dispatchPrFeedbackToSession('user-1', 'sess-1', {
        ...validInput,
        checkRunIds: Array.from({ length: 26 }, (_, i) => `C${i}`),
        reviewThreadIds: Array.from({ length: 25 }, (_, i) => `T${i}`),
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });
    expect(deps.queue.enqueue).not.toHaveBeenCalled();
  });

  it('会话 PR 不一致/无 PR → PR_SESSION_MISMATCH，零写入', async () => {
    deps.gitChanges.resolveSessionPullRequestContext.mockResolvedValue(null);
    await expect(
      service.dispatchPrFeedbackToSession('user-1', 'sess-1', validInput),
    ).rejects.toMatchObject({ code: 'PR_SESSION_MISMATCH' });
    deps.gitChanges.resolveSessionPullRequestContext.mockResolvedValue({
      ...context,
      repoFullName: 'owner/other',
    });
    await expect(
      service.dispatchPrFeedbackToSession('user-1', 'sess-1', validInput),
    ).rejects.toMatchObject({ code: 'PR_SESSION_MISMATCH' });
    deps.gitChanges.resolveSessionPullRequestContext.mockResolvedValue({ ...context, number: 99 });
    await expect(
      service.dispatchPrFeedbackToSession('user-1', 'sess-1', validInput),
    ).rejects.toMatchObject({ code: 'PR_SESSION_MISMATCH' });
    expect(deps.tracker.getLatestPullRequestDetailForSession).not.toHaveBeenCalled();
    expect(deps.queue.enqueue).not.toHaveBeenCalled();
  });
});

describe('PrFeedbackDispatchService 最新复核与投递', () => {
  it('绕过缓存复核：未知/成功/进行中 Check 与已解决 Thread 任一失效整单 GITHUB_FEEDBACK_STALE', async () => {
    for (const input of [
      { ...validInput, checkRunIds: ['UNKNOWN'], reviewThreadIds: [] },
      { ...validInput, checkRunIds: ['OK_1'], reviewThreadIds: [] },
      { ...validInput, checkRunIds: ['RUN_1'], reviewThreadIds: [] },
      { ...validInput, checkRunIds: [], reviewThreadIds: ['TH_2'] },
      { ...validInput, checkRunIds: [], reviewThreadIds: ['UNKNOWN_THREAD'] },
    ]) {
      await expect(
        service.dispatchPrFeedbackToSession('user-1', 'sess-1', input),
      ).rejects.toMatchObject({ code: 'GITHUB_FEEDBACK_STALE' });
    }
    expect(deps.tracker.getLatestPullRequestDetailForSession).toHaveBeenCalled();
    expect(deps.tracker.getLatestPullRequestDetailForSession).toHaveBeenCalledWith(
      'user-1',
      {
        sessionId: 'sess-1',
        repoFullName: 'owner/repo',
        number: 42,
        sessionPath: '/home/fake/project',
      },
    );
    expect(deps.queue.enqueue).not.toHaveBeenCalled();
    expect(deps.steering.steer).not.toHaveBeenCalled();
  });

  it('QUEUE 成功：日志尾部、提示词内容、enqueue + settleAfterMutation 委托', async () => {
    const result = await service.dispatchPrFeedbackToSession('user-1', 'sess-1', validInput);
    expect(result).toMatchObject({ id: 'qp-1', status: 'DISPATCHING' });
    expect(deps.tracker.fetchCheckLogTailForSession).toHaveBeenCalledWith('user-1', {
      sessionId: 'sess-1',
      repoFullName: 'owner/repo',
      sessionPath: '/home/fake/project',
      checkRun: { id: 'FAIL_1', url: 'https://github.com/owner/repo/actions/runs/77/job/123' },
    });
    const enqueueArgs = deps.queue.enqueue.mock.calls[0];
    expect(enqueueArgs[0]).toBe('sess-1');
    expect(enqueueArgs[1]).toBe('user-1');
    expect(enqueueArgs[2]).toMatchObject({ mode: 'QUEUE' });
    const prompt = enqueueArgs[2].content as string;
    expect(Buffer.byteLength(prompt, 'utf8')).toBeLessThanOrEqual(24576);
    for (const token of [
      '[GitHub PR 反馈修复]',
      'owner/repo',
      '#42 Add issue panel',
      'https://github.com/owner/repo/pull/42',
      'feat/x → main',
      '请优先修复边界',
      'FAIL_1',
      'build',
      'FAILURE',
      'Build failed summary',
      'LOG_TAIL_MARKER_1',
      'TH_1',
      'src/a.ts:10',
      'reviewer',
      'Please rename x',
      'Will fix',
    ]) {
      expect(prompt).toContain(token);
    }
    expect(prompt).not.toContain('OK_1');
    expect(prompt).not.toContain('RUN_1');
    expect(prompt).not.toContain('TH_2');
    expect(deps.dispatcher.settleAfterMutation).toHaveBeenCalledWith(
      'sess-1',
      'qp-1',
      expect.objectContaining({ id: 'qp-1' }),
      'enqueue',
    );
    expect(deps.steering.steer).not.toHaveBeenCalled();
  });

  it('STEER 成功委托 steeringService.steer 且不调用 queue.enqueue/settle', async () => {
    const result = await service.dispatchPrFeedbackToSession('user-1', 'sess-1', {
      ...validInput,
      deliveryMode: 'STEER',
    });
    expect(result).toMatchObject({ id: 'qp-steer', mode: 'STEER' });
    expect(deps.steering.steer).toHaveBeenCalledWith(
      'sess-1',
      'user-1',
      { content: expect.any(String) },
    );
    expect(deps.queue.enqueue).not.toHaveBeenCalled();
    expect(deps.dispatcher.settleAfterMutation).not.toHaveBeenCalled();
  });

  it('仅补充说明（无选择）允许回传；日志不可得降级仍成功；去重去空白生效', async () => {
    deps.tracker.fetchCheckLogTailForSession.mockResolvedValue(null);
    await service.dispatchPrFeedbackToSession('user-1', 'sess-1', {
      repoFullName: 'owner/repo',
      pullRequestNumber: 42,
      checkRunIds: [],
      reviewThreadIds: [],
      customInstruction: '只补充说明',
      deliveryMode: 'QUEUE',
    });
    const onlyNotePrompt = deps.queue.enqueue.mock.calls[0][2].content as string;
    expect(onlyNotePrompt).toContain('只补充说明');
    expect(onlyNotePrompt).not.toContain('## 失败 CI Checks');
    expect(onlyNotePrompt).not.toContain('## 未解决 Review Threads');

    deps.queue.enqueue.mockClear();
    deps.tracker.fetchCheckLogTailForSession.mockResolvedValue(null);
    await service.dispatchPrFeedbackToSession('user-1', 'sess-1', {
      ...validInput,
      checkRunIds: [' FAIL_1 ', 'FAIL_1'],
      reviewThreadIds: [' TH_1 ', 'TH_1', '   '],
    });
    const dedupePrompt = deps.queue.enqueue.mock.calls[0][2].content as string;
    expect(dedupePrompt).toContain('日志摘录不可用');
    expect((dedupePrompt.match(/Check \[FAIL_1\]/g) ?? []).length).toBe(1);
    expect((dedupePrompt.match(/Thread \[TH_1\]/g) ?? []).length).toBe(1);
  });

  it('队列满错误（QUEUE_FULL）原样透传且不 settle；控制器瞬离不误判只读由队列保持 PENDING', async () => {
    const queueFull = new GraphQLError('queue is full', { extensions: { code: 'QUEUE_FULL' } });
    deps.queue.enqueue.mockRejectedValueOnce(queueFull);
    await expect(
      service.dispatchPrFeedbackToSession('user-1', 'sess-1', validInput),
    ).rejects.toMatchObject({ extensions: { code: 'QUEUE_FULL' } });
    expect(deps.dispatcher.settleAfterMutation).not.toHaveBeenCalled();

    deps.queue.enqueue.mockResolvedValueOnce({
      id: 'qp-2',
      sessionId: 'sess-1',
      content: 'prompt',
      mode: 'QUEUE',
      status: 'PENDING',
    });
    deps.dispatcher.settleAfterMutation.mockResolvedValueOnce({
      id: 'qp-2',
      status: 'PENDING',
    });
    const pending = await service.dispatchPrFeedbackToSession('user-1', 'sess-1', validInput);
    expect(pending).toMatchObject({ id: 'qp-2', status: 'PENDING' });
    expect(deps.sessions.assertSessionWritable).toHaveBeenCalled();
  });
});
