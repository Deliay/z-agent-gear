import { beforeEach, describe, expect, it } from 'vitest';
import type { MockLink } from '@apollo/client/testing';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import { ReviewPanel } from '../ReviewPanel';
import { GET_SESSION_FILE_CONTENT, GET_SESSION_REVIEW } from '../../../../graphql/preview';

const longPath = 'src/features/very-long-directory-name/components/deeply/nested/implementation-file.tsx';
const longSummary =
  '本次修改了鉴权中间件与错误码，请重点看 token 刷新路径以及错误码映射；同时附带说明一段很长很长不会换行的文本：' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

function mocks(): MockLink.MockedResponse[] {
  return [
    {
      request: { query: GET_SESSION_REVIEW, variables: { id: 'rev-1' } },
      result: {
        data: {
          sessionReview: {
            __typename: 'SessionReview',
            id: 'rev-1',
            sessionId: 'sess-1',
            files: [longPath],
            summary: longSummary,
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
            truncated: true,
            sizeBytes: 18,
          },
        },
      },
    },
  ];
}

describe('ReviewPanel · 窄视口无横向溢出（T-RXP-WEB-B1）', () => {
  beforeEach(async () => {
    await setViewport('MOBILE');
  });

  it('375px/窄面板长背景、长路径文件树、批注汇总不横向溢出', async () => {
    const screen = await renderWithProviders(<ReviewPanel reviewId="rev-1" sessionId="sess-1" />, {
      mocks: mocks(),
    });

    await expect.element(screen.getByTestId('review-background-content')).toBeVisible();
    expect(screen.getByTestId('review-background-content').element().textContent).toBe(longSummary);
    expect(screen.getByTestId('review-annotation-count').element()).toBeTruthy();

    // 折叠文件树后仍无横向溢出并保留恢复入口
    await screen.getByTestId('review-file-tree-toggle').click();
    await expect.element(screen.getByTestId('review-file-tree-expand')).toBeVisible();

    expectNoHorizontalOverflow(document.documentElement);
  });
});
