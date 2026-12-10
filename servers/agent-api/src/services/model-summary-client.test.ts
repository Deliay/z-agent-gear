import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./billing-client.js', () => ({
  billingClient: {
    getOrCreateAccount: vi.fn(),
    createSessionApiKey: vi.fn(),
    revokeApiKeyById: vi.fn(),
  },
  InsufficientBalanceError: class InsufficientBalanceError extends Error {
    readonly code = 'INSUFFICIENT_BALANCE';
  },
}));

vi.mock('./llm-api.js', () => ({
  llmApiService: { chatCompletion: vi.fn() },
}));

vi.mock('../config/index.js', () => ({
  config: { cloudHostModelBaseUrl: 'http://model-gateway' },
}));

import { billingClient, InsufficientBalanceError } from './billing-client.js';
import { llmApiService } from './llm-api.js';
import { ModelSummaryError, modelSummaryClient } from './model-summary-client.js';

const input = () => ({
  sessionId: 'sess-1',
  tenantId: 'tenant-1',
  candidates: ['preferred-model', 'session-model', 'fallback-model'],
  messages: [{ role: 'user' as const, content: 'summarize' }],
  timeoutMs: 1_000,
  name: 'handoff-summary:sess-1',
});

describe('model-summary-client（T-HOFX3）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(billingClient.getOrCreateAccount).mockResolvedValue({ id: 'acc-1' } as never);
    vi.mocked(billingClient.createSessionApiKey).mockResolvedValue({
      secret: 'sk-test',
      apiKey: { id: 'key-1' },
    } as never);
    vi.mocked(billingClient.revokeApiKeyById).mockResolvedValue(undefined);
  });

  it('首选模型命中即返回，并在 finally 吊销 Key', async () => {
    vi.mocked(llmApiService.chatCompletion).mockResolvedValue({ content: '摘要', model: 'preferred-model' });
    const result = await modelSummaryClient.generateText(input());
    expect(result).toEqual({ content: '摘要', model: 'preferred-model' });
    expect(llmApiService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(billingClient.revokeApiKeyById).toHaveBeenCalledWith('key-1');
  });

  it('回退链逐级尝试（前一模型失败后尝试下一模型）', async () => {
    vi.mocked(llmApiService.chatCompletion)
      .mockRejectedValueOnce(new Error('model not found'))
      .mockResolvedValueOnce({ content: '兜底摘要', model: 'session-model' });
    const result = await modelSummaryClient.generateText(input());
    expect(result.model).toBe('session-model');
    expect(llmApiService.chatCompletion).toHaveBeenCalledTimes(2);
    expect(vi.mocked(llmApiService.chatCompletion).mock.calls[1][0].model).toBe('session-model');
    expect(billingClient.revokeApiKeyById).toHaveBeenCalledWith('key-1');
  });

  it('402 归一 INSUFFICIENT_BALANCE 且不继续尝试后续模型，Key 仍吊销', async () => {
    vi.mocked(llmApiService.chatCompletion).mockRejectedValue(
      Object.assign(new Error('payment required'), { status: 402 }),
    );
    await expect(modelSummaryClient.generateText(input())).rejects.toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
    });
    expect(llmApiService.chatCompletion).toHaveBeenCalledTimes(1);
    expect(billingClient.revokeApiKeyById).toHaveBeenCalledWith('key-1');
  });

  it('InsufficientBalanceError 同样归一 INSUFFICIENT_BALANCE', async () => {
    vi.mocked(llmApiService.chatCompletion).mockRejectedValue(new InsufficientBalanceError(0));
    await expect(modelSummaryClient.generateText(input())).rejects.toBeInstanceOf(ModelSummaryError);
  });

  it('全部模型失败归一 MODEL_UNAVAILABLE，Key 仍吊销', async () => {
    vi.mocked(llmApiService.chatCompletion).mockRejectedValue(new Error('gateway down'));
    await expect(modelSummaryClient.generateText(input())).rejects.toMatchObject({
      code: 'MODEL_UNAVAILABLE',
    });
    expect(llmApiService.chatCompletion).toHaveBeenCalledTimes(3);
    expect(billingClient.revokeApiKeyById).toHaveBeenCalledWith('key-1');
  });

  it('超时（AbortError）失败后同样吊销 Key', async () => {
    vi.mocked(llmApiService.chatCompletion).mockRejectedValue(
      Object.assign(new Error('timed out'), { name: 'APIConnectionTimeoutError' }),
    );
    await expect(modelSummaryClient.generateText(input())).rejects.toMatchObject({
      code: 'MODEL_UNAVAILABLE',
    });
    expect(billingClient.revokeApiKeyById).toHaveBeenCalledWith('key-1');
  });

  it('缺 baseUrl / 模型候选时直接 MODEL_UNAVAILABLE 且不铸造 Key', async () => {
    await expect(
      modelSummaryClient.generateText({ ...input(), candidates: [] }),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    await expect(
      modelSummaryClient.generateText({ ...input(), baseUrl: '' }),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(billingClient.createSessionApiKey).not.toHaveBeenCalled();
  });
});
