import { describe, expect, it } from 'vitest';
import {
  botErrorMessage,
  botOpenSessionErrorMessage,
  mapBotErrorMessage,
} from '../bot-error-messages';

describe('bot-error-messages', () => {
  it('映射常见服务端错误文案为中文可读提示', () => {
    expect(mapBotErrorMessage('Bot slug already exists')).toBe('短标识已被占用，请更换后重试');
    expect(mapBotErrorMessage('REPO_WRITE_CONFIRMATION_REQUIRED')).toContain('确认');
    expect(mapBotErrorMessage('CONTROLLER_OFFLINE')).toBe('控制器离线，请启动控制器后重试');
    expect(mapBotErrorMessage('MEMORY_VERSION_CONFLICT')).toBe('记忆已被更新，请刷新后重试');
    expect(mapBotErrorMessage('memory content too large')).toContain('200,000');
    expect(mapBotErrorMessage('distill proposal expired')).toContain('重新生成预览');
    expect(mapBotErrorMessage('distill proposal mismatch')).toContain('重新生成预览');
    expect(mapBotErrorMessage('INSUFFICIENT_BALANCE')).toBe('账户余额不足或账户不可用，请充值或联系管理员后重试');
    expect(mapBotErrorMessage('MODEL_UNAVAILABLE')).toBe('模型不可用，请检查模型配置后重试');
    expect(mapBotErrorMessage('MODEL_NOT_FOUND')).toBe('当前默认模型不存在或不可用，请在 Bot 设置中重新选择模型');
    expect(mapBotErrorMessage('MODEL_NOT_PRICED')).toBe('当前模型尚未配置完整定价，请联系管理员补全后重试');
    expect(mapBotErrorMessage('model not found')).toBe('模型不存在或无权访问');
    expect(mapBotErrorMessage('global workspace is read-only')).toContain('只读');
    expect(mapBotErrorMessage('WORKSPACE_READ_ONLY')).toContain('只读');
    expect(mapBotErrorMessage('CLOUD_HOST_WAKE_IN_PROGRESS')).toContain('唤醒中');
    expect(mapBotErrorMessage('CLOUD_HOST_WAKE_FAILED')).toContain('唤醒失败');
    expect(mapBotErrorMessage('invalid bot slug')).toContain('短标识格式');
    expect(mapBotErrorMessage('harness not available: opencode')).toBe('Harness 不可用：opencode');
    expect(mapBotErrorMessage('unsupported controller version')).toBe('控制器版本过旧，请升级 agent-gear 后重试');
    expect(mapBotErrorMessage('Session not found')).toBe('会话不存在或无权访问');
    expect(mapBotErrorMessage('workspace is not empty')).toBe('工作区非空，无法删除');
    expect(mapBotErrorMessage('invalid tool group: browser')).toBe('工具组无效：browser');
  });

  it('未知英文错误与服务端堆栈统一中文兜底，不透出内部信息', () => {
    const message = botErrorMessage(new Error('TypeError: cannot read properties of undefined at stack'));
    expect(message).toBe('操作失败，请重试');
    expect(message).not.toContain('TypeError');
    expect(botErrorMessage(new Error('boom'), '保存失败')).toBe('保存失败');
  });

  it('GraphQL 错误数组与中文本地错误处理', () => {
    const graphQLError = {
      graphQLErrors: [{ message: 'Bot slug already exists', extensions: { code: 'BAD_USER_INPUT' } }],
      message: 'Response not successful',
    };
    expect(botErrorMessage(graphQLError)).toBe('短标识已被占用，请更换后重试');
    expect(botErrorMessage(new Error('请先勾选确认项'))).toBe('请先勾选确认项');
  });

  it('openBotSession 错误码/文案优先错误码', () => {
    expect(botOpenSessionErrorMessage('CONTROLLER_OFFLINE', 'anything')).toBe(
      '控制器离线，请启动控制器后重试',
    );
    expect(botOpenSessionErrorMessage('CLOUD_HOST_WAKE_FAILED', null)).toBe(
      '云电脑唤醒失败，请稍后重试',
    );
    expect(botOpenSessionErrorMessage('WORKSPACE_READ_ONLY', null)).toContain('只读');
    expect(botOpenSessionErrorMessage('HARNESS_NOT_AVAILABLE', null)).toContain('Harness');
    expect(botOpenSessionErrorMessage(null, 'session is ended')).toBe('会话已结束，请重新打开 Bot 对话');
    expect(botOpenSessionErrorMessage(null, null)).toBe('打开 Bot 会话失败，请稍后重试');
    expect(botErrorMessage(new Error('unsupported controller version'))).toBe(
      '控制器版本过旧，请升级 agent-gear 后重试',
    );
  });
});
