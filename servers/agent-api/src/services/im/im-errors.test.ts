import { describe, it, expect } from 'vitest';
import { GraphQLError } from 'graphql';
import {
  IM_ERRORS,
  IM_INTERNAL_REASONS,
  createImError,
  toImGraphQLError,
} from './im-errors.js';

describe('im-errors 内部原因与白名单', () => {
  it('IM_QR_AUTH_GENERATE_FAILED 仅内部原因，不进入 GraphQL 白名单输出', () => {
    expect(IM_INTERNAL_REASONS.IM_QR_AUTH_GENERATE_FAILED).toBe('IM_QR_AUTH_GENERATE_FAILED');
    expect(Object.values(IM_ERRORS)).not.toContain('IM_QR_AUTH_GENERATE_FAILED');
    const collapsed = toImGraphQLError(new Error(IM_INTERNAL_REASONS.IM_QR_AUTH_GENERATE_FAILED), {
      scope: 'test',
    });
    expect(collapsed).toBeInstanceOf(GraphQLError);
    expect(collapsed.message).toBe('internal error');
    const direct = toImGraphQLError(
      createImError(IM_INTERNAL_REASONS.IM_QR_AUTH_GENERATE_FAILED),
      { scope: 'test' },
    );
    expect(direct.message).toBe('internal error');
  });

  it('既有白名单错误原样透传（含 start 渲染失败的 IM_QR_AUTH_NOT_FOUND 与会话终态 errorCode）', () => {
    for (const message of [
      IM_ERRORS.qrAuthNotFound,
      IM_ERRORS.qrAuthExpired,
      IM_ERRORS.connectivityTestFailed,
      IM_ERRORS.bindingConflict,
      IM_ERRORS.connectionNotEnabled,
      IM_ERRORS.notSupported,
    ]) {
      expect(toImGraphQLError(createImError(message), { scope: 'test' }).message).toBe(message);
    }
  });
});
