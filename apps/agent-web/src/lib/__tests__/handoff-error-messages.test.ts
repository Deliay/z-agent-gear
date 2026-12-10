import { describe, expect, it } from 'vitest';
import { HANDOFF_ERROR_FALLBACK, handoffErrorMessage } from '../handoff-error-messages';

describe('handoff-error-messages', () => {
  it.each([
    ['Session not found', '源会话不存在或无权访问'],
    ['session is ended', '会话已结束或只读，无法交接'],
    ['HANDOFF_TARGET_UNAVAILABLE', '目标 Agent 当前不可用，请刷新后重试'],
    ['HANDOFF_SOURCE_UNAVAILABLE', '源会话暂不可交接（上下文未就绪或无工作目录）'],
    ['HANDOFF_SOURCE_UNSUPPORTED', '工作流节点会话与工作组角色会话不支持交接'],
    ['HANDOFF_CONTEXT_DELIVERY_FAILED', '交接上下文送达失败，请稍后重试'],
    ['BAD_USER_INPUT', '交接参数不合法，请检查后重试'],
  ])('错误码 %s 映射为中文文案', (code, expected) => {
    expect(handoffErrorMessage(new Error(code))).toBe(expected);
  });

  it('未知错误回落统一兜底文案', () => {
    expect(handoffErrorMessage(new Error('internal error'))).toBe(HANDOFF_ERROR_FALLBACK);
    expect(handoffErrorMessage(undefined)).toBe(HANDOFF_ERROR_FALLBACK);
  });
});
