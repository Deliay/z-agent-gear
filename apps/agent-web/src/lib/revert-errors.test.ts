import { describe, it, expect } from 'vitest';
import {
  getRevertErrorMessage,
  getRevertPayloadErrorMessage,
  mapRevertErrorText,
} from './revert-errors';

describe('revert-errors 错误文案映射（服务端错误码不直接透出）', () => {
  it('白名单错误码映射为中文可读文案', () => {
    expect(getRevertErrorMessage(new Error('revert in progress'))).toContain('回滚正在进行中');
    expect(getRevertErrorMessage(new Error('checkpoint has no turn message'))).toContain('缺少原始消息');
    expect(getRevertErrorMessage(new Error('Session not found'))).toContain('会话不存在');
    expect(getRevertErrorMessage(new Error('session is not idling'))).toContain('正在运行');
    expect(getRevertErrorMessage(new Error('workspace is shared by other active sessions'))).toContain('Worktree');
    expect(getRevertErrorMessage(new Error('undo is only available for code-only revert'))).toContain('不支持撤销');
  });

  it('未知英文/内部错误统一中文兜底，绝不回显原文', () => {
    expect(getRevertErrorMessage(new Error('internal error'))).toBe('回滚失败，请稍后重试。');
    expect(getRevertErrorMessage(new Error('some unexpected english failure'))).toBe('回滚失败，请稍后重试。');
    expect(getRevertErrorMessage(undefined)).toBe('回滚失败，请稍后重试。');
  });

  it('payload.error 走同一映射；未知英文用「已自动恢复」兜底，中文错误可透传', () => {
    expect(getRevertPayloadErrorMessage('checkpoint not found')).toContain('快照不存在');
    expect(getRevertPayloadErrorMessage('acp rebuild failed')).toBe('回滚失败，代码已自动恢复到回滚前状态。');
    expect(getRevertPayloadErrorMessage('对话运行环境重建失败')).toBe('对话运行环境重建失败');
    expect(getRevertPayloadErrorMessage(null)).toBe('回滚失败，代码已自动恢复到回滚前状态。');
  });

  it('mapRevertErrorText 支持自定义兜底文案', () => {
    expect(mapRevertErrorText('unknown', '自定义兜底')).toBe('自定义兜底');
    expect(mapRevertErrorText('', '自定义兜底')).toBe('自定义兜底');
  });
});
