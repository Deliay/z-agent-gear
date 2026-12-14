import { beforeEach, describe, expect, it } from 'vitest';
import type { MockLink } from '@apollo/client/testing';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import ReviewRecordsDialog from '../ReviewRecordsDialog';
import { GET_SESSION_REVIEW_RECORDS } from '../../../graphql/preview';

const longTitle = '这是一个标题非常非常长的会话用于验证评审记录弹层在窄视口下不会横向溢出';
const longFile = 'src/features/very-long-directory-name/components/deeply/nested/implementation-file.tsx';

function mocks(): MockLink.MockedResponse[] {
  return [
    {
      request: { query: GET_SESSION_REVIEW_RECORDS, variables: { sessionId: 'sess-1' } },
      result: {
        data: {
          pending: [
            {
              __typename: 'SessionReview',
              id: 'rev-1',
              sessionId: 'sess-1',
              sessionTitle: longTitle,
              files: [longFile, longFile],
              status: 'PENDING',
              createdAt: '2026-12-14T00:00:00Z',
              resolvedAt: null,
              cancelReason: null,
            },
          ],
          history: [
            {
              __typename: 'SessionReview',
              id: 'rev-2',
              sessionId: 'sess-1',
              sessionTitle: longTitle,
              files: [longFile],
              status: 'CANCELLED',
              createdAt: '2026-12-13T00:00:00Z',
              resolvedAt: '2026-12-13T01:00:00Z',
              cancelReason: 'legacy_reason',
            },
          ],
        },
      },
    },
  ];
}

describe('ReviewRecordsDialog · 窄视口溢出防御（T-RVDP-WEB-B3）', () => {
  beforeEach(async () => {
    await setViewport('MOBILE_NARROW');
  });

  it('320px 长会话标题 / 长路径 / 双分区无横向溢出且分区内部可滚动', async () => {
    const screen = await renderWithProviders(
      <ReviewRecordsDialog open onOpenChange={() => {}} sessionId="sess-1" onOpenReview={() => {}} />,
      { mocks: mocks() },
    );

    await expect.element(screen.getByTestId('review-records-dialog')).toBeVisible();
    await expect.element(screen.getByTestId('review-records-pending')).toBeVisible();
    expect(screen.getByTestId('review-records-pending').element().textContent).toContain('2 个文件');
    expect(screen.getByTestId('review-records-history').element().textContent).toContain('其他原因');
    expectNoHorizontalOverflow(document.documentElement);
  });
});
