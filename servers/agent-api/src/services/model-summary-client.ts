import { config } from '../config/index.js';
import { billingClient, InsufficientBalanceError } from './billing-client.js';
import { llmApiService } from './llm-api.js';
import { logger as rootLogger } from '../observability/logger.js';

const logger = rootLogger.child({ component: 'model-summary' });

export type ModelSummaryErrorCode = 'INSUFFICIENT_BALANCE' | 'MODEL_UNAVAILABLE';

/** 平台侧代调模型网关的统一错误（402 → INSUFFICIENT_BALANCE；其余 → MODEL_UNAVAILABLE）。 */
export class ModelSummaryError extends Error {
  constructor(readonly code: ModelSummaryErrorCode, message?: string) {
    super(message ?? code);
    this.name = 'ModelSummaryError';
  }
}

export interface GenerateTextMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GenerateTextInput {
  /** 归属会话（`BillingApiKey` 绑定与吊销口径） */
  sessionId: string;
  tenantId: string;
  /** 模型回退链（按顺序尝试；空值自动跳过） */
  candidates: Array<string | null | undefined>;
  messages: GenerateTextMessage[];
  timeoutMs?: number;
  /** 铸造 Key 的名称前缀（≤64） */
  name?: string;
  /** 覆盖模型网关入口（缺省 `config.cloudHostModelBaseUrl`） */
  baseUrl?: string;
}

export interface GenerateTextResult {
  content: string;
  model: string;
}

/**
 * 平台侧代调模型网关的共享客户端（#722 提交说明 / #726 增量摘要复用）。
 *
 * 统一口径：模型回退链 → 租户计费账户 → 按次铸造 `BillingApiKey` → `chatCompletion`
 * → **`finally` `revokeApiKeyById` 即用即销**（成功 / 失败 / 超时均回收）。
 * 不写业务策略：402 是否降级由调用方决定。
 */
export class ModelSummaryClient {
  async generateText(input: GenerateTextInput): Promise<GenerateTextResult> {
    const baseUrl = input.baseUrl ?? config.cloudHostModelBaseUrl;
    const candidates = Array.from(
      new Set(
        input.candidates
          .map((value) => (typeof value === 'string' ? value.trim() : ''))
          .filter((value) => value.length > 0),
      ),
    );
    if (!baseUrl || candidates.length === 0 || !input.tenantId) {
      throw new ModelSummaryError('MODEL_UNAVAILABLE', 'model gateway unavailable');
    }

    let created: Awaited<ReturnType<typeof billingClient.createSessionApiKey>> | null = null;
    try {
      const account = await billingClient.getOrCreateAccount('tenant', input.tenantId);
      created = await billingClient.createSessionApiKey({
        accountId: account.id,
        ownerType: 'tenant',
        ownerId: input.tenantId,
        name: (input.name ?? `summary:${input.sessionId}`).slice(0, 64),
        sessionId: input.sessionId,
      });

      let lastError: unknown = null;
      for (const model of candidates) {
        try {
          const completion = await llmApiService.chatCompletion({
            baseUrl,
            apiKey: created.secret,
            model,
            messages: input.messages,
            timeoutMs: input.timeoutMs,
            maxRetries: 0,
          });
          return { content: completion.content ?? '', model: completion.model || model };
        } catch (err) {
          if (isInsufficientBalance(err)) throw err;
          lastError = err;
          logger.warn(
            { event: 'model-candidate-failed', sessionId: input.sessionId, model, err },
            'model candidate failed, trying next',
          );
        }
      }
      throw new ModelSummaryError(
        'MODEL_UNAVAILABLE',
        lastError instanceof Error ? lastError.message : 'model unavailable',
      );
    } catch (err) {
      if (err instanceof ModelSummaryError) throw err;
      if (isInsufficientBalance(err)) {
        throw new ModelSummaryError('INSUFFICIENT_BALANCE', 'insufficient balance');
      }
      throw new ModelSummaryError(
        'MODEL_UNAVAILABLE',
        err instanceof Error ? err.message : 'model unavailable',
      );
    } finally {
      if (created) {
        try {
          await billingClient.revokeApiKeyById(created.apiKey.id);
        } catch {
          // 即用即销：吊销失败不覆盖主流程结果（Key 仍会在 24h 后自然过期）
        }
      }
    }
  }
}

function isInsufficientBalance(err: unknown): boolean {
  return err instanceof InsufficientBalanceError || (err as { status?: number })?.status === 402;
}

export const modelSummaryClient = new ModelSummaryClient();
