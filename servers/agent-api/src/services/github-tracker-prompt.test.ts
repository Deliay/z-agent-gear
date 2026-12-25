import { describe, it, expect } from 'vitest';
import {
  buildIssueContextPrompt,
  buildPrFeedbackPrompt,
  sanitizeCustomInstruction,
  TRACKER_PROMPT_MAX_BYTES,
  ISSUE_BODY_MAX_BYTES,
  CHECK_DETAIL_MAX_BYTES,
  THREAD_DETAIL_MAX_BYTES,
} from './github-tracker-prompt.js';
import {
  truncateUtf8HeadWithMarker,
  truncateUtf8TailWithMarker,
  type RepoCheckRunData,
  type RepoIssueDetailResult,
  type RepoPullRequestDetailResult,
  type RepoReviewThreadData,
} from './github-tracker-types.js';

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function makeIssue(body: string, commentsCount = 15): RepoIssueDetailResult {
  return {
    repoFullName: 'owner/repo',
    source: 'GITHUB_APP',
    fetchedAt: '2026-12-21T00:00:00.000Z',
    issue: {
      id: 'I_200',
      repoFullName: 'owner/repo',
      number: 200,
      title: 'Issue 200 title',
      state: 'CLOSED',
      authorLogin: 'octo-user',
      authorAvatarUrl: null,
      labels: [{ name: 'bug', color: 'd73a4a', description: null }],
      commentCount: commentsCount,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z',
      url: 'https://github.com/owner/repo/issues/200',
    },
    body,
    comments: Array.from({ length: commentsCount }, (_, i) => ({
      id: `C_${i}`,
      authorLogin: `user-${i}`,
      authorAvatarUrl: null,
      body: `${i === commentsCount - 1 ? 'LATEST_COMMENT_MARKER_200 ' : ''}comment body ${i} ${'评论'.repeat(80)}`,
      createdAt: new Date(Date.UTC(2026, 11, 20, i)).toISOString(),
      updatedAt: new Date(Date.UTC(2026, 11, 20, i)).toISOString(),
      url: null,
    })),
    commentsTruncated: false,
  };
}

const prDetail: RepoPullRequestDetailResult = {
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
  reviewThreads: [],
  checkRuns: [],
  reviewThreadsTruncated: false,
  checkRunsTruncated: false,
};

function makeCheck(overrides: Partial<RepoCheckRunData> = {}): RepoCheckRunData {
  return {
    id: 'FAIL_1',
    name: 'build',
    status: 'COMPLETED',
    conclusion: 'FAILURE',
    summary: 'Build failed summary',
    failureExcerpt: 'Build failed excerpt',
    url: 'https://github.com/owner/repo/actions/runs/77/job/123',
    startedAt: '2026-12-21T00:00:00.000Z',
    completedAt: '2026-12-21T00:02:00.000Z',
    ...overrides,
  };
}

function makeThread(overrides: Partial<RepoReviewThreadData> = {}): RepoReviewThreadData {
  return {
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
        url: 'https://github.com/owner/repo/pull/42#discussion_r1',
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
    url: 'https://github.com/owner/repo/pull/42#discussion_r1',
    ...overrides,
  };
}

describe('UTF-8 安全截断', () => {
  it('head/tail 截断不切裂多字节与 emoji，字节数不超限且无 U+FFFD', () => {
    const source = `HEAD_MARKER_${'😀中文边界'.repeat(2000)}_TAIL_MARKER`;
    const head = truncateUtf8HeadWithMarker(source, 1024);
    expect(bytes(head)).toBeLessThanOrEqual(1024);
    expect(head).not.toContain('\uFFFD');
    expect(head.startsWith('HEAD_MARKER_')).toBe(true);
    expect(head).toContain('…（已截断）');

    const tail = truncateUtf8TailWithMarker(source, 1024);
    expect(bytes(tail)).toBeLessThanOrEqual(1024);
    expect(tail).not.toContain('\uFFFD');
    expect(tail.endsWith('_TAIL_MARKER')).toBe(true);
    expect(tail).toContain('…（日志前部已截断）');
  });

  it('sanitizeCustomInstruction 清洗控制字符、trim、空白归一 null、限制 2000 字符', () => {
    expect(sanitizeCustomInstruction('  hello\u0000world\u0007  ')).toBe('hello world');
    expect(sanitizeCustomInstruction('   ')).toBeNull();
    expect(sanitizeCustomInstruction(null)).toBeNull();
    const long = sanitizeCustomInstruction('x'.repeat(2500))!;
    expect(Array.from(long).length).toBe(2000);
  });
});

describe('buildIssueContextPrompt', () => {
  it('包含必需节/Closed 状态/链接；正文 >16KB 截断标注；最新评论优先；总 <=24KB 且 UTF-8 合法', () => {
    const longBody = `BODY_START ${'长正文😀'.repeat(5000)} BODY_END`;
    const prompt = buildIssueContextPrompt(makeIssue(longBody, 15));
    expect(bytes(prompt)).toBeLessThanOrEqual(TRACKER_PROMPT_MAX_BYTES);
    expect(prompt).not.toContain('\uFFFD');
    for (const token of [
      '[GitHub Issue 任务]',
      'owner/repo',
      '#200',
      'Issue 200 title',
      'CLOSED（已关闭）',
      'octo-user',
      'https://github.com/owner/repo/issues/200',
      '## Issue 正文',
      '## 评论区',
      '## 任务要求',
      '…（Issue 正文已截断）',
    ]) {
      expect(prompt).toContain(token);
    }
    expect(prompt).toContain('LATEST_COMMENT_MARKER_200');
    expect(prompt).not.toContain('BODY_END');
    expect(prompt).not.toContain('comment body 0 ');
    expect(bytes(prompt)).toBeGreaterThan(ISSUE_BODY_MAX_BYTES);
  });

  it('无评论与空正文仍包含全部节且链接保留', () => {
    const prompt = buildIssueContextPrompt({ ...makeIssue('', 0), comments: [] });
    expect(prompt).toContain('（无正文）');
    expect(prompt).toContain('（暂无评论）');
    expect(prompt).toContain('https://github.com/owner/repo/issues/200');
    expect(bytes(prompt)).toBeLessThanOrEqual(TRACKER_PROMPT_MAX_BYTES);
  });
});

describe('buildPrFeedbackPrompt', () => {
  it('固定头部/补充说明/失败 Check 日志尾部/未解决 Thread 字段齐全，且不夹带未选内容', () => {
    const check = makeCheck();
    const thread = makeThread();
    const prompt = buildPrFeedbackPrompt({
      pullRequestDetail: {
        ...prDetail,
        checkRuns: [check, makeCheck({ id: 'OK_1', name: 'success-check', conclusion: 'SUCCESS' })],
        reviewThreads: [thread, makeThread({ id: 'TH_2', isResolved: true })],
      },
      selectedCheckRuns: [check],
      selectedReviewThreads: [thread],
      checkLogTails: { FAIL_1: `HEAD_LOG_MARKER\n${'多字节日志'.repeat(1000)}\nTAIL_CHECK_1` },
      customInstruction: '  请优先修复边界\u0000  ',
      generatedAt: '2026-12-21T05:00:00.000Z',
    });
    expect(bytes(prompt)).toBeLessThanOrEqual(TRACKER_PROMPT_MAX_BYTES);
    expect(prompt).not.toContain('\uFFFD');
    for (const token of [
      '[GitHub PR 反馈修复]',
      'owner/repo',
      '#42 Add issue panel',
      'https://github.com/owner/repo/pull/42',
      'feat/x → main',
      '生成时间：2026-12-21T05:00:00.000Z',
      '请优先修复边界',
      'FAIL_1',
      'build',
      'FAILURE',
      'Build failed summary',
      'TAIL_CHECK_1',
      '…（日志前部已截断）',
      'TH_1',
      'src/a.ts:10',
      'reviewer',
      'Please rename x',
      'Will fix',
    ]) {
      expect(prompt).toContain(token);
    }
    expect(prompt).not.toContain('OK_1');
    expect(prompt).not.toContain('success-check');
    expect(prompt).not.toContain('TH_2');
    expect(prompt).not.toContain('HEAD_LOG_MARKER');
    const checkBlock = prompt.slice(prompt.indexOf('### [FAIL_1]'), prompt.indexOf('### [TH_1]'));
    expect(bytes(checkBlock)).toBeLessThanOrEqual(CHECK_DETAIL_MAX_BYTES);
    const threadBlock = prompt.slice(prompt.indexOf('### [TH_1]'));
    expect(bytes(threadBlock)).toBeLessThanOrEqual(THREAD_DETAIL_MAX_BYTES);
  });

  it('仅补充说明无选择时成功且不出现 Check/Thread 节；日志不可得降级', () => {
    const onlyNote = buildPrFeedbackPrompt({
      pullRequestDetail: prDetail,
      selectedCheckRuns: [],
      selectedReviewThreads: [],
      checkLogTails: {},
      customInstruction: '只补充说明',
      generatedAt: new Date('2026-12-21T05:00:00.000Z'),
    });
    expect(onlyNote).toContain('只补充说明');
    expect(onlyNote).not.toContain('## 失败 CI Checks');
    expect(onlyNote).not.toContain('## 未解决 Review Threads');

    const degraded = buildPrFeedbackPrompt({
      pullRequestDetail: prDetail,
      selectedCheckRuns: [makeCheck()],
      selectedReviewThreads: [],
      checkLogTails: { FAIL_1: null },
      generatedAt: '2026-12-21T05:00:00.000Z',
    });
    expect(degraded).toContain('日志摘录不可用');
    expect(degraded).toContain('Build failed summary');
  });

  it('fenced code block 对文本中的 ``` 序列使用更长 fence，不提前闭合', () => {
    const prompt = buildPrFeedbackPrompt({
      pullRequestDetail: prDetail,
      selectedCheckRuns: [makeCheck()],
      selectedReviewThreads: [],
      checkLogTails: { FAIL_1: 'before ``` inside ```` tail' },
      generatedAt: '2026-12-21T05:00:00.000Z',
    });
    expect(prompt).toContain('`````');
    expect(prompt).toContain('before ``` inside ```` tail');
  });

  it('Thread line 缺失显示 line unknown；超大文本单条 Thread ≤4KB、Check ≤8KB、总 ≤24KB 且保底标识/省略提示', () => {
    const hugeCheck = makeCheck({
      summary: '摘'.repeat(5000),
      failureExcerpt: '摘'.repeat(5000),
    });
    const hugeThread = makeThread({
      line: null,
      path: `very/long/${'p'.repeat(300)}.ts`,
      diffHunk: `DIFF_HEAD ${'差异😀'.repeat(3000)} DIFF_TAIL`,
      body: `BODY_HEAD ${'评论'.repeat(3000)} BODY_TAIL`,
      comments: [
        makeThread().comments[0],
        { ...makeThread().comments[1], body: `REPLY_HEAD ${'回复'.repeat(2000)} REPLY_TAIL` },
      ],
    });
    const prompt = buildPrFeedbackPrompt({
      pullRequestDetail: prDetail,
      selectedCheckRuns: [hugeCheck],
      selectedReviewThreads: [hugeThread],
      checkLogTails: { FAIL_1: `LOG_HEAD ${'日志'.repeat(6000)} LOG_TAIL_1` },
      generatedAt: '2026-12-21T05:00:00.000Z',
    });
    expect(bytes(prompt)).toBeLessThanOrEqual(TRACKER_PROMPT_MAX_BYTES);
    expect(prompt).toContain('line unknown');
    expect(prompt).toContain('FAIL_1');
    expect(prompt).toContain('TH_1');
    expect(prompt).toContain('…（已截断）');
    expect(prompt).toContain('LOG_TAIL_1');
    const checkBlock = prompt.slice(prompt.indexOf('### [FAIL_1]'), prompt.indexOf('### [TH_1]'));
    expect(bytes(checkBlock)).toBeLessThanOrEqual(CHECK_DETAIL_MAX_BYTES);
    const threadBlock = prompt.slice(prompt.indexOf('### [TH_1]'));
    expect(bytes(threadBlock)).toBeLessThanOrEqual(THREAD_DETAIL_MAX_BYTES);
  });

  it('总预算压力场景（20 项）：所有选中项最小标识保留，超预算标注省略提示，总字节 ≤24KB', () => {
    const checks = Array.from({ length: 10 }, (_, i) =>
      makeCheck({
        id: `CHECK_${i}`,
        name: `check-${i}`,
        url: `https://github.com/owner/repo/actions/runs/77/job/${i}${'x'.repeat(200)}`,
        summary: `summary-${i}-${'长'.repeat(1000)}`,
      }),
    );
    const threads = Array.from({ length: 10 }, (_, i) =>
      makeThread({
        id: `THREAD_${i}`,
        path: `src/file-${i}-${'a'.repeat(100)}.ts`,
        line: i + 1,
        diffHunk: `@@ diff ${i} ${'差异'.repeat(1200)}`,
        body: `comment ${i} ${'评论'.repeat(1200)}`,
      }),
    );
    const prompt = buildPrFeedbackPrompt({
      pullRequestDetail: prDetail,
      selectedCheckRuns: checks,
      selectedReviewThreads: threads,
      checkLogTails: Object.fromEntries(checks.map((c) => [c.id, `log ${c.id} ${'日志'.repeat(4000)}`])),
      generatedAt: '2026-12-21T05:00:00.000Z',
    });
    expect(bytes(prompt)).toBeLessThanOrEqual(TRACKER_PROMPT_MAX_BYTES);
    for (const check of checks) {
      expect(prompt).toContain(`Check [${check.id}]`);
    }
    for (const thread of threads) {
      expect(prompt).toContain(`Thread [${thread.id}]`);
      expect(prompt).toContain(`src/file-${thread.id.split('_')[1]}-`);
    }
    expect(prompt).toContain('摘要因上下文长度上限省略，请分批发送');
  });
});

describe('buildPrFeedbackPrompt Check/Thread 详情归属回归（rework）', () => {
  it('部分 Check 被预算省略但 Thread 详情可容纳：Thread 必须在未解决 Review Threads 段内，省略说明仅输出一次', () => {
    const checks = [0, 1, 2].map((index) =>
      makeCheck({
        id: `C${index}`,
        name: `check-${index}`,
        summary: `summary-${index}`,
        failureExcerpt: `summary-${index}`,
        url: `https://github.com/owner/repo/actions/runs/7${index}/job/${index}`,
      }),
    );
    const thread = makeThread({
      id: 'T0',
      path: 'src/t0.ts',
      line: 7,
      diffHunk: '@@ -1 +1 @@\n-const a = 1;\n+const a = 2;',
      body: '请修改这里的边界条件',
      comments: [
        {
          id: 'C_T0_1',
          authorLogin: 'reviewer',
          authorAvatarUrl: null,
          body: '请修改这里的边界条件',
          createdAt: '2026-12-21T03:00:00.000Z',
          url: 'https://github.com/owner/repo/pull/42#discussion_t0',
        },
        {
          id: 'C_T0_2',
          authorLogin: 'author',
          authorAvatarUrl: null,
          body: '收到，稍后修复',
          createdAt: '2026-12-21T04:00:00.000Z',
          url: null,
        },
      ],
    });
    const prompt = buildPrFeedbackPrompt({
      pullRequestDetail: prDetail,
      selectedCheckRuns: checks,
      selectedReviewThreads: [thread],
      checkLogTails: Object.fromEntries(
        checks.map((check) => [check.id, `HEAD_LOG_${check.id}\n${'中文日志😀'.repeat(3000)}\nTAIL_${check.id}`]),
      ),
      customInstruction: null,
      generatedAt: '2026-12-21T05:00:00.000Z',
    });
    expect(bytes(prompt)).toBeLessThanOrEqual(TRACKER_PROMPT_MAX_BYTES);
    const checkHeadingIndex = prompt.indexOf('## 失败 CI Checks');
    const threadHeadingIndex = prompt.indexOf('## 未解决 Review Threads');
    expect(checkHeadingIndex).toBeGreaterThan(-1);
    expect(threadHeadingIndex).toBeGreaterThan(checkHeadingIndex);
    const checkSection = prompt.slice(checkHeadingIndex, threadHeadingIndex);
    const threadSection = prompt.slice(threadHeadingIndex);
    // C0/C1 详情位于 Check 段；C2 详情被省略（仅保留最小标识行）；Thread 详情位于 Thread 段
    expect(checkSection).toContain('### [C0]');
    expect(checkSection).toContain('### [C1]');
    expect(checkSection).not.toContain('### [C2]');
    expect(checkSection).not.toContain('### [T0]');
    expect(threadSection).toContain('### [T0]');
    expect(threadSection).toContain('src/t0.ts:7');
    expect(threadSection).toContain('请修改这里的边界条件');
    expect(threadSection).toContain('收到，稍后修复');
    expect(prompt).toContain('Check [C2]');
    expect(prompt).toContain('Check [C0]');
    expect(prompt).toContain('Thread [T0]');
    // 省略说明（含全局括号文案）只出现一次
    const omittedPhrase = '摘要因上下文长度上限省略，请分批发送';
    expect((prompt.match(new RegExp(omittedPhrase, 'g')) ?? []).length).toBe(1);
    // 不得因 Check 省略把 Thread 段置空或错放
    expect(threadSection).not.toContain('（摘要因上下文长度上限省略，请分批发送）');
    expect(checkSection).not.toContain('T0');
  });
});
