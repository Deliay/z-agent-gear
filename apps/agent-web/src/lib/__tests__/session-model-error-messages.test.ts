import { describe, expect, it } from 'vitest';
import { formatSessionModelError } from '../session-model-error-messages';

describe('session-model-error-messages', () => {
  it('四类托管模型错误精确映射为简体中文原因与建议', () => {
    expect(formatSessionModelError('MODEL_NOT_FOUND')).toBe(
      '当前默认模型不存在或不可用，请在 Bot 设置中重新选择模型',
    );
    expect(formatSessionModelError('MODEL_NOT_PRICED')).toBe(
      '当前模型尚未配置完整定价，请联系管理员补全后重试',
    );
    expect(formatSessionModelError('INSUFFICIENT_BALANCE')).toBe(
      '账户余额不足或账户不可用，请充值或联系管理员后重试',
    );
    expect(formatSessionModelError('MODEL_UNAVAILABLE')).toBe('模型不可用，请检查模型配置后重试');
  });

  it('带前后空格的分类按 trim 判定，仍返回对应中文提示', () => {
    expect(formatSessionModelError('  MODEL_NOT_FOUND  ')).toBe(
      '当前默认模型不存在或不可用，请在 Bot 设置中重新选择模型',
    );
    expect(formatSessionModelError('\nMODEL_UNAVAILABLE\t')).toBe('模型不可用，请检查模型配置后重试');
  });

  it('非四类的任意文本原样返回，不误命中前缀或套用通用兜底', () => {
    expect(formatSessionModelError('Bot not found')).toBe('Bot not found');
    expect(formatSessionModelError('Something failed')).toBe('Something failed');
    expect(formatSessionModelError('模型调用失败')).toBe('模型调用失败');
    expect(formatSessionModelError('MODEL_NOT_FOUND: extra detail')).toBe('MODEL_NOT_FOUND: extra detail');
    expect(formatSessionModelError('prefix MODEL_UNAVAILABLE')).toBe('prefix MODEL_UNAVAILABLE');
    expect(formatSessionModelError('model not found')).toBe('model not found');
    expect(formatSessionModelError('')).toBe('');
  });
});
