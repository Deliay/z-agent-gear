import { beforeEach, describe, expect, it } from 'vitest';
import type { MockLink } from '@apollo/client/testing';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { ReviewPanel } from '../ReviewPanel';
import { GET_SESSION_FILE_CONTENT, GET_SESSION_REVIEW } from '../../../../graphql/preview';
import { resetReviewDraftStore } from '../../../../stores/review-draft';
import { REVIEW_DRAFT_KEY_PREFIX } from '../../../../lib/review-draft';

const longPath = 'src/features/very-long-directory-name/components/deeply/nested/implementation-file.tsx';
const commentBody = '这里需要考虑空数组与并发重入，否则会出现重复提交与状态漂移。';

function mocks(): MockLink.MockedResponse[] {
  return [
    {
      request: { query: GET_SESSION_REVIEW, variables: { id: 'rev-draft' } },
      result: {
        data: {
          sessionReview: {
            __typename: 'SessionReview',
            id: 'rev-draft',
            sessionId: 'sess-1',
            files: [longPath],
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
      request: { query: GET_SESSION_FILE_CONTENT, variables: { sessionId: 'sess-1', path: longPath } },
      result: {
        data: {
          sessionFileContent: {
            __typename: 'SessionFileContent',
            path: longPath,
            content: 'export const x = 1;\n',
            truncated: false,
            sizeBytes: 18,
          },
        },
      },
    },
  ];
}

function seedDraft(): void {
  localStorage.setItem(
    `${REVIEW_DRAFT_KEY_PREFIX}rev-draft`,
    JSON.stringify({
      v: 1,
      reviewId: 'rev-draft',
      updatedAt: Date.now(),
      summary: '总体意见草稿',
      activeFile: longPath,
      fileReviews: {
        [longPath]: [
          {
            id: 'c1',
            anchor: { kind: 'code', filePath: longPath, startLine: 1, endLine: 1 },
            body: commentBody,
            createdAt: '2026-12-14T00:00:00Z',
          },
        ],
      },
    }),
  );
}

describe('ReviewPanel · 刷新恢复草稿（T-RVDP-WEB-B1）', () => {
  beforeEach(async () => {
    await setViewport('TABLET');
    localStorage.clear();
    resetReviewDraftStore();
  });

  it('真实 localStorage：恢复批注 / 总体意见 / 当前文件，且窄视口无横向溢出', async () => {
    seedDraft();
    const screen = await renderWithProviders(<ReviewPanel reviewId="rev-draft" sessionId="sess-1" />, {
      mocks: mocks(),
    });

    await expect.element(screen.getByTestId('review-comment-list')).toBeVisible();
    expect(screen.getByTestId('review-comment-list').element().textContent).toContain(commentBody);
    expect(screen.getByTestId('review-file-count').element().textContent).toBe('1');
    expect((screen.getByTestId('review-summary').element() as HTMLTextAreaElement).value).toBe('总体意见草稿');
    expect(screen.getByTestId('review-file-item').element().getAttribute('data-active')).toBe('true');
    expectNoHorizontalOverflow(document.documentElement);
  });
});
