import { beforeEach, describe, expect, it } from 'vitest';
import type { MockLink } from '@apollo/client/testing';
import { renderWithProviders, setViewport } from '@/test/browser';
import { ReviewPanel } from '../ReviewPanel';
import { GET_SESSION_FILE_CONTENT, GET_SESSION_REVIEW } from '../../../../graphql/preview';
import { resetReviewDraftStore } from '../../../../stores/review-draft';
import { REVIEW_DRAFT_KEY_PREFIX } from '../../../../lib/review-draft';

const filePath = 'src/a.ts';

function mocks(): MockLink.MockedResponse[] {
  return [
    {
      request: { query: GET_SESSION_REVIEW, variables: { id: 'rev-a11y' } },
      result: {
        data: {
          sessionReview: {
            __typename: 'SessionReview',
            id: 'rev-a11y',
            sessionId: 'sess-1',
            files: [filePath],
            summary: null,
            status: 'PENDING',
            fileReviews: null,
            comment: null,
            cancelReason: null,
            createdAt: '2026-12-14T00:00:00Z',
            resolvedAt: null,
          },
        },
      },
    },
    {
      request: { query: GET_SESSION_FILE_CONTENT, variables: { sessionId: 'sess-1', path: filePath } },
      result: {
        data: {
          sessionFileContent: {
            __typename: 'SessionFileContent',
            path: filePath,
            content: 'const a = 1;\n',
            truncated: false,
            sizeBytes: 12,
          },
        },
      },
    },
  ];
}

function seedDraft(): void {
  localStorage.setItem(
    `${REVIEW_DRAFT_KEY_PREFIX}rev-a11y`,
    JSON.stringify({
      v: 1,
      reviewId: 'rev-a11y',
      updatedAt: Date.now(),
      summary: '',
      activeFile: filePath,
      fileReviews: {
        [filePath]: [
          {
            id: 'c1',
            anchor: { kind: 'code', filePath, startLine: 1, endLine: 1 },
            body: '键盘可达性检查批注',
            createdAt: '2026-12-14T00:00:00Z',
          },
        ],
      },
    }),
  );
}

describe('ReviewPanel · 无障碍基线（T-RVDP-WEB-B4）', () => {
  beforeEach(async () => {
    await setViewport('DESKTOP');
    localStorage.clear();
    resetReviewDraftStore();
  });

  it('文件树 / 批注列表 / 提交区键盘可达；字号不低于 12px；状态颜色 + 中文词双通道', async () => {
    seedDraft();
    const screen = await renderWithProviders(<ReviewPanel reviewId="rev-a11y" sessionId="sess-1" />, {
      mocks: mocks(),
    });

    await expect.element(screen.getByTestId('review-comment-list')).toBeVisible();

    const focusable = [
      screen.getByTestId('review-file-item').element() as HTMLElement,
      screen.getByTestId('review-comment-locate').element() as HTMLElement,
      screen.getByTestId('review-summary').element() as HTMLElement,
      screen.getByTestId('review-approve').element() as HTMLElement,
    ];
    for (const element of focusable) {
      element.focus();
      expect(document.activeElement).toBe(element);
      expect(element.tabIndex).toBeGreaterThanOrEqual(0);
    }

    // 字号底线：状态徽标 / 批注正文 / 辅助信息均 >= 12px
    for (const element of [
      screen.getByTestId('review-status-badge').element() as HTMLElement,
      screen.getByTestId('review-comment-item').element() as HTMLElement,
      screen.getByTestId('review-annotation-count').element() as HTMLElement,
    ]) {
      const fontSize = Number.parseFloat(getComputedStyle(element).fontSize);
      expect(fontSize).toBeGreaterThanOrEqual(12);
    }

    // 状态双通道：颜色类 + 中文状态词同时存在
    const badge = screen.getByTestId('review-status-badge').element() as HTMLElement;
    expect(badge.textContent).toContain('待审查');
    expect(badge.className).toContain('warning');
  });
});
