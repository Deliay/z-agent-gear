import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockLink } from '@apollo/client/testing';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { ReviewPanel } from '../ReviewPanel';
import { GET_SESSION_FILE_CONTENT, GET_SESSION_REVIEW } from '../../../../graphql/preview';
import { resetReviewDraftStore, setReviewDraftSummary } from '../../../../stores/review-draft';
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

  it(
    'T-RVDP-WEB-B2 15s 轮询重渲染期间编辑框不卸载、焦点与草稿值保持',
    async () => {
      const mdPath = 'docs/guide.md';
      localStorage.setItem(
        `${REVIEW_DRAFT_KEY_PREFIX}rev-draft`,
        JSON.stringify({
          v: 1,
          reviewId: 'rev-draft',
          updatedAt: Date.now(),
          summary: '',
          activeFile: mdPath,
          fileReviews: {
            [mdPath]: [
              {
                id: 'm1',
                anchor: { kind: 'markdown', text: 'Hello', startOffset: 9, endOffset: 14 },
                body: '轮询期间保持的批注',
                createdAt: '2026-12-14T00:00:00Z',
              },
            ],
          },
        }),
      );
      const reviewMock: MockLink.MockedResponse = {
        request: { query: GET_SESSION_REVIEW, variables: { id: 'rev-draft' } },
        result: {
          data: {
            sessionReview: {
              __typename: 'SessionReview',
              id: 'rev-draft',
              sessionId: 'sess-1',
              files: [mdPath],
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
      };
      const fileMock: MockLink.MockedResponse = {
        request: { query: GET_SESSION_FILE_CONTENT, variables: { sessionId: 'sess-1', path: mdPath } },
        result: {
          data: {
            sessionFileContent: {
              __typename: 'SessionFileContent',
              path: mdPath,
              content: '# Guide\n\nHello world\n',
              truncated: false,
              sizeBytes: 20,
            },
          },
        },
      };
      // 详情查询第二次响应供 15s 轮询消费
      const screen = await renderWithProviders(<ReviewPanel reviewId="rev-draft" sessionId="sess-1" />, {
        mocks: [reviewMock, fileMock, reviewMock],
      });

      await expect.element(screen.getByTestId('review-summary')).toBeVisible();
      const textarea = screen.getByTestId('review-summary').element() as HTMLTextAreaElement;
      setReviewDraftSummary('rev-draft', [mdPath], '轮询期间保持的总体意见');
      textarea.focus();
      expect(document.activeElement).toBe(textarea);
      const nodeBefore = textarea;

      // 覆盖 15s 轮询周期：轮询触发重渲染不得卸载 textarea / 丢焦点 / 丢值
      await new Promise((resolve) => setTimeout(resolve, 16_000));

      expect(screen.getByTestId('review-summary').element()).toBe(nodeBefore);
      expect(document.activeElement).toBe(nodeBefore);
      expect((screen.getByTestId('review-summary').element() as HTMLTextAreaElement).value).toBe(
        '轮询期间保持的总体意见',
      );
    },
    25_000,
  );
});


const mdPath = 'docs/guide.md';

function markdownMocks(): MockLink.MockedResponse[] {
  return [
    {
      request: { query: GET_SESSION_REVIEW, variables: { id: 'rev-md' } },
      result: {
        data: {
          sessionReview: {
            __typename: 'SessionReview',
            id: 'rev-md',
            sessionId: 'sess-1',
            files: [mdPath],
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
      request: { query: GET_SESSION_FILE_CONTENT, variables: { sessionId: 'sess-1', path: mdPath } },
      result: {
        data: {
          sessionFileContent: {
            __typename: 'SessionFileContent',
            path: mdPath,
            content: '# Guide\n\nHello world\n',
            truncated: false,
            sizeBytes: 20,
          },
        },
      },
    },
  ];
}

function seedMarkdownDraft(): void {
  localStorage.setItem(
    `${REVIEW_DRAFT_KEY_PREFIX}rev-md`,
    JSON.stringify({
      v: 1,
      reviewId: 'rev-md',
      updatedAt: Date.now(),
      summary: '',
      activeFile: mdPath,
      fileReviews: {
        [mdPath]: [
          {
            id: 'm1',
            anchor: { kind: 'markdown', text: 'Hello', startOffset: 9, endOffset: 14 },
            body: '定位高亮检查',
            createdAt: '2026-12-14T00:00:00Z',
          },
        ],
      },
    }),
  );
}

async function locateMarkdownAndAssertHighlight(theme: 'light' | 'dark'): Promise<void> {
  localStorage.clear();
  resetReviewDraftStore();
  seedMarkdownDraft();
  const screen = await renderWithProviders(<ReviewPanel reviewId="rev-md" sessionId="sess-1" />, {
    mocks: markdownMocks(),
    theme,
  });
  await expect.element(screen.getByTestId('review-comment-list')).toBeVisible();
  await screen.getByTestId('review-comment-locate').click();

  await vi.waitFor(() => {
    const highlight = CSS.highlights.get('zag-md-locate');
    expect(highlight, `${theme}: markdown locate highlight should be registered`).toBeTruthy();
    expect(highlight!.size, `${theme}: locate highlight range count`).toBeGreaterThanOrEqual(1);
    const ranges = Array.from(highlight as unknown as Iterable<Range>);
    expect(ranges.some((range) => range.toString() === 'Hello'), `${theme}: locate highlight should cover selected text`).toBe(true);
    // 无 DOM 污染：不再注入或标记 .md-annotation-locate
    expect(document.querySelector('.md-annotation-locate')).toBeNull();
  });
  await screen.unmount();
}

describe('ReviewPanel · Markdown 锚点定位高亮（T-RVDP24 L2 样式生效）', () => {
  beforeEach(() => {
    localStorage.clear();
    resetReviewDraftStore();
  });

  it('亮色主题：点击批注后目标段落出现可见底色与描边', async () => {
    await locateMarkdownAndAssertHighlight('light');
  });

  it('暗色主题：点击批注后目标段落出现可见底色与描边', async () => {
    await locateMarkdownAndAssertHighlight('dark');
  });
});
