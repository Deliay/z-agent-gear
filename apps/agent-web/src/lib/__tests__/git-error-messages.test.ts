import { describe, it, expect } from 'vitest';
import { extractGitErrorCode, gitErrorMessage, gitGraphQLErrorMessage } from '../git-error-messages';

describe('git-error-messages（T-GDCW4 文案单源）', () => {
  it('错误码映射到提案冻结文案', () => {
    expect(gitErrorMessage('PUSH_REJECTED_NON_FAST_FORWARD')).toBe('远端有新提交，请先拉取整合后重试');
    expect(gitErrorMessage('NOTHING_TO_COMMIT')).toBe('没有可提交的变更');
    expect(gitErrorMessage('INSUFFICIENT_BALANCE')).toBe('模型余额不足，无法生成提交说明');
  });

  it('未知错误码回退服务端 error / 通用文案', () => {
    expect(gitErrorMessage('UNKNOWN_CODE', '自定义错误')).toBe('自定义错误');
    expect(gitErrorMessage(null)).toBe('操作失败，请稍后重试');
  });

  it('从 GraphQL 错误提取 extensions.code 并归一文案', () => {
    const error = { graphQLErrors: [{ extensions: { code: 'CHECKPOINT_NOT_FOUND' } }] };
    expect(extractGitErrorCode(error)).toBe('CHECKPOINT_NOT_FOUND');
    expect(gitGraphQLErrorMessage(error)).toBe('所选轮次快照不可用');
  });

  it('白名单外 GraphQL 错误遮蔽 internal error', () => {
    expect(gitGraphQLErrorMessage(new Error('internal error'))).toBe('操作失败，请稍后重试');
    expect(gitGraphQLErrorMessage(new Error('session is ended'))).toBe('session is ended');
  });
});
