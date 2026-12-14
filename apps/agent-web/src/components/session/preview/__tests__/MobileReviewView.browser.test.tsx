import { beforeEach, describe, expect, it } from 'vitest';
import type { MockLink } from '@apollo/client/testing';
import {
  renderWithProviders,
  setViewport,
  expectNoHorizontalOverflow,
  expectElementWithinViewport,
} from '@/test/browser';
import { MobileReviewView } from '../MobileReviewView';
import { GET_SESSION_FILE_CONTENT, GET_SESSION_REVIEW } from '../../../../graphql/preview';

const longCodePath = 'src/features/very-long-directory-name/with-an-extremely-long-file-name.ts';
const longCode = `const veryLongIdentifier = "${'A'.repeat(400)}";\n`;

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
            files: [longCodePath],
            summary: '移动端评审背景说明，包含较长的解释文本。',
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
      request: { query: GET_SESSION_FILE_CONTENT, variables: { sessionId: 'sess-1', path: longCodePath } },
      result: {
        data: {
          sessionFileContent: {
            __typename: 'SessionFileContent',
            path: longCodePath,
            content: longCode,
            truncated: false,
            sizeBytes: longCode.length,
          },
        },
      },
    },
  ];
}

describe('MobileReviewView · 375px 单屏评审（T-RXP-WEB-B2）', () => {
  beforeEach(async () => {
    await setViewport('MOBILE');
  });

  it('文件下拉、只读长代码、提交区与返回按钮均在视口内；返回后回调生效', async () => {
    let backCalled = false;
    const screen = await renderWithProviders(
      <MobileReviewView reviewId="rev-1" sessionId="sess-1" onBack={() => { backCalled = true; }} />,
      { mocks: mocks() },
    );

    await expect.element(screen.getByTestId('mobile-review-file-select')).toBeVisible();
    await expect.element(screen.getByTestId('mobile-review-back')).toBeVisible();
    await expect.element(screen.getByTestId('mobile-review-approve')).toBeVisible();
    await expect.element(screen.getByTestId('mobile-review-reject')).toBeDisabled();

    expectElementWithinViewport(screen.getByTestId('mobile-review-file-select').element() as HTMLElement);
    expectElementWithinViewport(screen.getByTestId('mobile-review-approve').element() as HTMLElement);
    expectElementWithinViewport(screen.getByTestId('mobile-review-back').element() as HTMLElement);

    // 长代码在自身容器内横向滚动，不撑破页面
    expectNoHorizontalOverflow(document.documentElement);

    await screen.getByTestId('mobile-review-back').click();
    expect(backCalled).toBe(true);
  });
});
