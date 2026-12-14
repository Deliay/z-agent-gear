import { describe, expect, it } from 'vitest';
import { CombinedGraphQLErrors } from '@apollo/client/errors';
import {
  buildReviewSubmission,
  classifyReviewSubmitError,
  formatReviewDraftAsText,
  hasReviewDraftContent,
  reviewSubmitErrorCode,
  reviewSubmitErrorMessage,
} from '../review-submission';
import type { ReviewComment } from '../preview/types';

const FILES = ['src/a.ts', 'src/b.ts'];

function comment(overrides: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: 'c1',
    anchor: { kind: 'code', filePath: 'src/a.ts', startLine: 3, endLine: 4 },
    body: '  need fix  ',
    createdAt: '2026-12-14T00:00:00Z',
    ...overrides,
  };
}

describe('review-submission（T-RVDP19~21）', () => {
  it('T-RVDP19 提交载荷：键域过滤 / trim / 空正文丢弃 / 空文件不产生键 / comment=null', () => {
    const payload = buildReviewSubmission(
      {
        'src/a.ts': [comment(), comment({ id: 'c2', body: '   ' })],
        'src/b.ts': [],
        'src/removed.ts': [comment({ id: 'c3' })],
      },
      '   ',
      FILES,
    );
    expect(Object.keys(payload.fileReviews)).toEqual(['src/a.ts']);
    expect(payload.fileReviews['src/a.ts']).toHaveLength(1);
    expect(payload.fileReviews['src/a.ts'][0]).toMatchObject({ id: 'c1', body: 'need fix' });
    expect(payload.comment).toBeNull();

    expect(buildReviewSubmission({}, ' overall ', FILES)).toEqual({ fileReviews: {}, comment: 'overall' });
  });

  it('T-RVDP20 错误分类逐字：already-resolved / validation / auth / retryable', () => {
    expect(classifyReviewSubmitError(new Error('Review not found or already resolved'))).toBe('already-resolved');
    // Apollo Client v4 真实错误形状：CombinedGraphQLErrors 仅暴露 .errors（无 graphQLErrors）
    const apolloV4Error = new CombinedGraphQLErrors({
      errors: [{ message: '批注数量超过上限', extensions: { code: 'BAD_USER_INPUT' } }],
    } as never);
    expect((apolloV4Error as unknown as { graphQLErrors?: unknown }).graphQLErrors).toBeUndefined();
    expect(classifyReviewSubmitError(apolloV4Error)).toBe('validation');
    expect(reviewSubmitErrorMessage(apolloV4Error)).toContain('批注数量超过上限');
    // 旧形状兜底
    expect(
      classifyReviewSubmitError(
        Object.assign(new Error('bad'), {
          graphQLErrors: [{ message: 'bad', extensions: { code: 'BAD_USER_INPUT' } }],
        }),
      ),
    ).toBe('validation');
    expect(classifyReviewSubmitError(new Error('Not authenticated'))).toBe('auth');
    expect(classifyReviewSubmitError(new Error('Network request failed'))).toBe('retryable');
    expect(classifyReviewSubmitError(null)).toBe('retryable');
  });

  it('T-RVDP20 错误提示面向用户：保留草稿 / 已结束可复制', () => {
    expect(reviewSubmitErrorMessage(new Error('Review not found or already resolved'))).toContain('已保留');
    expect(reviewSubmitErrorMessage(new Error('Network request failed'))).toContain('可重试');
  });

  it('reviewSubmitErrorCode：优先 GraphQL extensions.code，网络错误降级 NETWORK_ERROR', () => {
    const apolloV4Error = new CombinedGraphQLErrors({
      errors: [{ message: 'bad', extensions: { code: 'BAD_USER_INPUT' } }],
    } as never);
    expect(reviewSubmitErrorCode(apolloV4Error)).toBe('BAD_USER_INPUT');
    expect(reviewSubmitErrorCode({ networkError: { message: 'offline' } })).toBe('NETWORK_ERROR');
    expect(reviewSubmitErrorCode(new Error('unknown'))).toBe('UNKNOWN');
  });

  it('T-RVDP21 复制清单：纯文本含文件、锚点摘要、正文；空草稿返回空串', () => {
    const text = formatReviewDraftAsText(
      {
        fileReviews: {
          'src/a.ts': [comment(), comment({ id: 'c2', body: 'second', anchor: { kind: 'markdown', text: 'hello world', startOffset: 0, endOffset: 5 } })],
        },
        summary: '  总体意见  ',
      },
      FILES,
    );
    expect(text).toContain('文件：src/a.ts');
    expect(text).toContain('1. L3-L4：need fix');
    expect(text).toContain('2. hello world：second');
    expect(text).toContain('总体意见：总体意见');
    expect(formatReviewDraftAsText({ fileReviews: {}, summary: '  ' }, FILES)).toBe('');
  });

  it('hasReviewDraftContent：批注或总体意见任一非空', () => {
    expect(hasReviewDraftContent(null)).toBe(false);
    expect(hasReviewDraftContent({ fileReviews: {}, summary: '  ' })).toBe(false);
    expect(hasReviewDraftContent({ fileReviews: {}, summary: 'x' })).toBe(true);
    expect(hasReviewDraftContent({ fileReviews: { 'src/a.ts': [comment()] }, summary: '' })).toBe(true);
  });
});
