import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';
import NeedsYouPage from '../NeedsYouPage';
import type { NeedsYouItemData } from '../../graphql/types';
import { SESSION_GIT_STATUS } from '../../graphql/queries';

const state = vi.hoisted(() => ({
  items: [] as NeedsYouItemData[],
  totalCount: 0,
  truncated: false,
  partial: false,
  loading: false,
  error: null as Error | null,
  refetch: vi.fn().mockResolvedValue(undefined),
  removeItem: vi.fn(),
  markResolved: vi.fn(),
}));

vi.mock('@/hooks/useNeedsYouInbox', () => ({
  useNeedsYouInbox: () => state,
}));

const LONG_FILE = 'src/very/long/path/with/a/very/long/file-name-without-spaces-abcdefghijklmnopqrstuvwxyz.ts';

const gitStatusMock = {
  request: { query: SESSION_GIT_STATUS, variables: { sessionId: 's1' } },
  result: {
    data: {
      sessionGitStatus: {
        __typename: 'SessionGitStatus',
        isGitRepo: true,
        currentBranch: 'main',
        baseBranch: 'main',
        ahead: 0,
        behind: 0,
        totalCount: 1,
        staged: [],
        unstaged: [
          {
            __typename: 'GitFileEntry',
            path: LONG_FILE,
            oldPath: null,
            changeType: 'MODIFIED',
            binary: false,
            additions: 5,
            deletions: 2,
          },
        ],
        untracked: [],
      },
    },
  },
  maxUsageCount: 5,
};

const makeItem = (key: string, kind: NeedsYouItemData['kind'], title: string, expiresAt: string | null = null): NeedsYouItemData => ({
  key,
  kind,
  sourceId: 'src',
  title,
  subtitle: '这是一个很长的上下文副信息，用来验证窄屏下不会产生横向溢出-wrap-anywhere',
  route: '/sessions/s1',
  createdAt: '2026-12-25T00:00:00Z',
  expiresAt,
  sessionId: 's1',
  permission:
    kind === 'PERMISSION'
      ? {
          requestId: 'p1',
          toolCall: { toolCallId: 'tc1', title: 'shell', kind: 'execute', rawInput: { command: 'npm test -- --runInBand' } },
          options: [
            { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
          ],
        }
      : null,
  elicitation:
    kind === 'ELICITATION'
      ? { requestId: 'e1', mode: 'form', message: '请确认发布范围', requestedSchema: { type: 'object', properties: { note: { type: 'string', title: '说明' } }, required: [] }, url: null }
      : null,
  review:
    kind === 'SESSION_REVIEW'
      ? { reviewId: 'r1', files: [LONG_FILE], summary: '变更评审背景很长'.repeat(8) }
      : null,
  workflowHumanNode:
    kind === 'WORKFLOW_HUMAN_NODE'
      ? {
          instanceId: 'i1',
          nodeId: 'n1',
          instanceName: '发布流程',
          nodeName: '人工审核',
          nodeDescription: '确认发布内容'.repeat(10),
          nodeStatus: 'READY',
          canReject: true,
          unavailableReason: null,
        }
      : null,
  workgroupStalled:
    kind === 'WORKGROUP_STALLED'
      ? {
          workgroupId: 'g1',
          workgroupName: '发布组',
          memberId: 'm1',
          memberSlug: 'developer',
          memberSubject: '开发者',
          statusSubject: '等待中',
          statusDescription: '空闲停滞'.repeat(10),
          lastSessionActivityAt: '2026-12-25T00:00:00Z',
          idleActionAt: '2026-12-25T00:05:00Z',
        }
      : null,
});

describe('NeedsYouPage 真实浏览器窄屏布局（F22）', () => {
  beforeEach(() => {
    localStorage.clear();
    state.items = [
      makeItem('permission:p1', 'PERMISSION', '权限审批-' + '很长标题'.repeat(6), '2026-12-25T23:59:59Z'),
      makeItem('elicitation:e1', 'ELICITATION', '问询回复'),
      makeItem('review:r1', 'SESSION_REVIEW', '变更评审'),
      makeItem('workflow:i1:n1', 'WORKFLOW_HUMAN_NODE', '工作流人类节点'),
      makeItem('workgroup:g1:developer', 'WORKGROUP_STALLED', '工作群组停滞升级'),
    ];
    state.totalCount = 5;
    state.truncated = true;
    state.partial = true;
    state.loading = false;
    state.error = null;
    state.refetch.mockResolvedValue(undefined);
  });

  it('360px 单列展示全部五类卡片无横向溢出，操作按钮触控热区 ≥ 44px', async () => {
    await setViewport({ width: 360, height: 800 });
    renderWithProviders(<NeedsYouPage />, { initialEntries: ['/needs-you'], mocks: [gitStatusMock] });
    await expect.element(page.getByTestId('needs-you-list')).toBeVisible();
    expect(document.querySelectorAll('[data-testid^="needs-you-card-"]').length).toBe(5);
    expectNoHorizontalOverflow(document.documentElement);
    expect(document.querySelector('[data-testid="needs-you-truncated-notice"]')?.textContent).toContain('仅显示前 5 条');
    expect(document.querySelector('[data-testid="needs-you-partial-notice"]')).toBeTruthy();

    const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid^="needs-you-card-"] button'));
    expect(buttons.length).toBeGreaterThanOrEqual(8);
    for (const button of buttons) {
      const rect = button.getBoundingClientRect();
      expect(rect.height, `button ${button.textContent} height`).toBeGreaterThanOrEqual(44);
    }
    // 倒计时使用等宽数字
    expect(document.querySelector('[data-testid="needs-you-countdown"]')?.className).toContain('tabular-nums');
  });

  it('长标题与展开 Diff 摘要内部滚动，窄屏仍无横向溢出', async () => {
    await setViewport({ width: 360, height: 800 });
    renderWithProviders(<NeedsYouPage />, { initialEntries: ['/needs-you'], mocks: [gitStatusMock] });
    await expect.element(page.getByTestId('needs-you-list')).toBeVisible();
    await page.getByTestId('needs-you-review-diff-toggle').click();
    await expect.element(page.getByTestId('needs-you-review-diff-content')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });
});
