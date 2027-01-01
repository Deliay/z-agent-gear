import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config/index.js';
import { BillingApiCall } from '../models/billing-api-call.js';
import { Model } from '../models/model.js';
import { Provider } from '../models/provider.js';
import { billingKeyAuth, openAiError, type BillingRequest } from '../middleware/billing-key-auth.js';
import {
  evaluateGatewayModel,
  resolveGatewayCatalog,
  type GatewayModelLike,
  type GatewayProviderLike,
} from '../services/gateway-model-policy.js';
import {
  gatewayModelScopeResolver,
  type GatewayModelScope,
} from '../services/gateway-model-scope.js';
import { creditCheckService } from '../services/billing/credit-check.js';
import { decrypt } from '../services/crypto.js';
import { tokenCostCents } from '../services/billing/money.js';
import { splitAbortedInput } from '../services/billing/usage-split.js';
import type { BillingEventMessage } from '../services/billing/mq/publisher.js';
import type { MqLogger } from '../services/billing/mq/connection.js';

interface PublisherLike {
  enqueue(event: BillingEventMessage): Promise<void>;
}

export interface BillingOpenAiRouterDeps {
  publisher: PublisherLike;
  logger: MqLogger;
}

export interface ModelPricingCents {
  inputPerMillion: number;
  cachedInputPerMillion: number;
  outputPerMillion: number;
  isBillable: boolean;
}

interface Usage {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

const RATE_LIMIT_PER_MINUTE = 60;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

/**
 * 透传下游请求头到上游（如 opencode 供应商路由所需的 `x-opencode-session`）。
 * 排除逐跳头、由网关/上游 SDK 自行生成的鉴权与报文头，避免覆盖供应商凭据或破坏请求体。
 */
const NOT_FORWARDED_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
  'content-type',
  'accept-encoding',
  'authorization',
  'x-api-key',
  'cookie',
  'set-cookie',
]);

export function forwardableHeaders(
  headers: Record<string, string | string[] | undefined>,
): Record<string, string> {
  const forwarded: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (NOT_FORWARDED_HEADERS.has(lower)) continue;
    forwarded[lower] = Array.isArray(value) ? value.join(', ') : value;
  }
  return forwarded;
}

function allowRequest(keyId: string): boolean {
  const now = Date.now();
  // C5：定期清理过期桶，避免 Map 无限增长。
  if (rateBuckets.size > 10_000) {
    for (const [key, value] of rateBuckets) {
      if (value.resetAt <= now) rateBuckets.delete(key);
    }
  }
  const bucket = rateBuckets.get(keyId);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(keyId, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  if (bucket.count >= RATE_LIMIT_PER_MINUTE) return false;
  bucket.count += 1;
  return true;
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const record = part as Record<string, unknown>;
          if (typeof record.text === 'string') return record.text;
        }
        return '';
      })
      .join('');
  }
  return '';
}

/** 缺失用量兜底用的文本估算（保持历史口径，仅用于 output 兜底）。 */
function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * R10-1：**预检**输入估算必须构成实际费用的上界。
 *
 * 采用 UTF-8 字节数 / 可配置倍率（默认 1 token/字节）：
 * - 每个 token 至少消费 1 字节，因此字节数不会低于真实 token 数；
 * - CJK 每字 3 字节，天然覆盖「1 字 ≈ 1 token」甚至更差的 tokenizer；
 * - 倍率只允许调大（降低保守程度），默认不得低于 1。
 */
export function estimatePromptTextTokens(text: string): number {
  if (!text) return 0;
  const divisor = Math.max(1, config.modelTokenEstimateBytesPerToken);
  return Math.max(1, Math.ceil(Buffer.byteLength(text, 'utf8') / divisor));
}

function conservativeJsonTokens(value: unknown, minimum = 0): number {
  if (value === undefined || value === null) return minimum;
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? '';
  } catch {
    serialized = String(value);
  }
  return Math.max(minimum, estimatePromptTextTokens(serialized));
}

/**
 * 单条消息 content 的保守 token 上界。R10-1：
 * - 文本按 UTF-8 字节估算；
 * - image / audio / file 等非文本块按固定高估系数（≥ 数千 token）；
 * - tool/function 参数与结果既计固定开销也计入序列化字节。
 */
export function estimateContentTokens(content: unknown): number {
  if (typeof content === 'string') return estimatePromptTextTokens(content);
  if (Array.isArray(content)) {
    return content.reduce<number>((total, part) => total + estimateContentTokens(part), 0);
  }
  if (!content || typeof content !== 'object') return 0;

  const record = content as Record<string, unknown>;
  const type = typeof record.type === 'string' ? record.type : '';
  if (type === 'text' || typeof record.text === 'string') {
    return estimatePromptTextTokens(String(record.text ?? ''));
  }
  // R11-4：固定常量只是下限；序列化体积更大时按体积计，避免超长音频/大文件低估。
  if (type === 'image_url' || type === 'image') {
    return Math.max(config.modelEstimateImageTokens, conservativeJsonTokens(record));
  }
  if (type === 'input_audio' || type === 'audio') {
    return Math.max(config.modelEstimateAudioTokens, conservativeJsonTokens(record));
  }
  if (type === 'file' || type === 'document') {
    return Math.max(config.modelEstimateFileTokens, conservativeJsonTokens(record));
  }
  if (type === 'tool_result' || type === 'tool_use' || type === 'function') {
    return (
      config.modelEstimateToolTokens +
      estimateContentTokens(record.content) +
      conservativeJsonTokens(record.input ?? record.arguments)
    );
  }
  // 未知非文本块：按工具开销 + 序列化字节高估，绝不返回 0。
  return Math.max(config.modelEstimateToolTokens, conservativeJsonTokens(record));
}

/**
 * R10-1：整轮请求（messages + tools + tool_calls）的保守 token 上界。
 * 作为 `creditCheck` 的同步预检额度，保证「估算 ≥ 实际」。
 */
export function estimateRequestTokens(
  messages: unknown[],
  tools?: unknown,
  functions?: unknown,
): number {
  let total = 0;
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    const record = message as Record<string, unknown>;
    // role/分隔符等结构开销。
    total += 4;
    total += estimateContentTokens(record.content);
    if (record.tool_calls !== undefined) {
      total += conservativeJsonTokens(record.tool_calls, config.modelEstimateToolTokens);
    }
    if (record.function_call !== undefined) {
      total += conservativeJsonTokens(record.function_call, config.modelEstimateToolTokens);
    }
    if (typeof record.name === 'string') total += estimatePromptTextTokens(record.name);
  }
  if (tools !== undefined) {
    total += conservativeJsonTokens(tools, config.modelEstimateToolTokens);
  }
  // R11-6：兼容 legacy `functions` 入参，避免其定义不进入预检估算。
  if (functions !== undefined) {
    total += conservativeJsonTokens(functions, config.modelEstimateToolTokens);
  }
  return Math.max(1, total);
}

export interface UsageFallbackInput {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
}

/**
 * 建议 15：缺失用量兜底。**逐段**补全，避免「input 有值、output=0 但已产生文本」被少计：
 * - 两段都为 0：input 用请求 prompt、output 用已产生文本估算（无文本则用请求上限）；
 * - 仅 output=0 且已有文本：按文本估算 output；
 * - 仅 input=0：用请求 prompt。
 * 返回 `estimated` 表示是否发生估算（调用方据此标记账单）。
 */
export function resolveUsageFallback(
  usage: UsageFallbackInput,
  promptTokens: number,
  maxOutputTokens: number,
  outputText: string,
  estimatedTokens: boolean,
): { usage: UsageFallbackInput; estimated: boolean } {
  let estimated = estimatedTokens;
  if (usage.inputTokens + usage.outputTokens === 0) {
    estimated = true;
    usage.inputTokens = promptTokens || 1;
    usage.outputTokens = estimateTokens(outputText) || maxOutputTokens;
  } else if (usage.outputTokens === 0 && outputText.length > 0) {
    estimated = true;
    usage.outputTokens = estimateTokens(outputText);
  }
  if (usage.inputTokens === 0) {
    estimated = true;
    usage.inputTokens = promptTokens || 1;
  }
  return { usage, estimated };
}

/**
 * 网关 `finalize` 审计成本直算（`BillingApiCall.cost`，随后被管线出账金额覆盖，
 * 但 reconciliation 会比对两者）。
 *
 * - `aborted`：与管线折后同口径——输入按 20% 未缓存 + 80% 缓存拆分（`splitAbortedInput` 唯一源），
 *   输出全价；逐段 `ceil`（取整策略与既有实现一致，±1 分差由对账既有容忍带覆盖）。
 * - `completed`：按实际缓存用量三段计价（口径零变化）。
 *
 * 入参 `usage` 始终是**实际用量**（落库与事件 payload 不受此函数影响）。
 */
export function finalizeCost(
  status: 'completed' | 'aborted',
  usage: UsageFallbackInput,
  pricing: ModelPricingCents,
): number {
  if (status === 'aborted') {
    const { nonCachedTokens, cachedTokens } = splitAbortedInput(usage.inputTokens);
    return (
      tokenCostCents(nonCachedTokens, pricing.inputPerMillion) +
      tokenCostCents(cachedTokens, pricing.cachedInputPerMillion) +
      tokenCostCents(usage.outputTokens, pricing.outputPerMillion)
    );
  }
  return (
    tokenCostCents(Math.max(0, usage.inputTokens - usage.cachedInputTokens), pricing.inputPerMillion) +
    tokenCostCents(usage.cachedInputTokens, pricing.cachedInputPerMillion) +
    tokenCostCents(usage.outputTokens, pricing.outputPerMillion)
  );
}

function pricingFromModel(pricing: unknown): ModelPricingCents | null {
  if (!pricing || typeof pricing !== 'object') return null;
  const p = pricing as Record<string, unknown>;
  return {
    inputPerMillion: Number(p.inputPerMillion ?? 0),
    cachedInputPerMillion: Number(p.cachedInputPerMillion ?? 0),
    outputPerMillion: Number(p.outputPerMillion ?? 0),
    isBillable: p.isBillable !== false,
  };
}

function isPricingComplete(pricing: ModelPricingCents): boolean {
  return (
    pricing.inputPerMillion > 0 ||
    pricing.cachedInputPerMillion > 0 ||
    pricing.outputPerMillion > 0
  );
}

/**
 * R10-1：预检费用上界。输入按 `max(input, cachedInput)` 单价计算，避免缓存单价更高时低估；
 * 输出受 `max_tokens` 硬上限约束，直接按上限计价。
 */
export function estimateCost(
  pricing: ModelPricingCents,
  promptTokens: number,
  maxOutputTokens: number,
): number {
  const maxInputRate = Math.max(pricing.inputPerMillion, pricing.cachedInputPerMillion);
  return (
    tokenCostCents(promptTokens, maxInputRate) +
    tokenCostCents(maxOutputTokens, pricing.outputPerMillion)
  );
}

function toApiError(
  res: Response,
  status: number,
  type: string,
  code: string,
  message: string,
): void {
  openAiError(res, status, { type, code, message });
}

/** 平台自有模型（global）与 account Key 列表的 `owned_by` 显示名（与云容器内 `Agent Gear` 分组同口径）。 */
const GLOBAL_OWNED_BY = 'Agent Gear';

function toModelEntry(
  model: {
    name: string;
    createdAt?: Date;
    contextLength?: number | null;
  },
  ownedBy: string,
): {
  id: string;
  object: string;
  owned_by: string;
  created: number;
  context_length?: number;
} {
  return {
    id: model.name,
    object: 'model',
    owned_by: ownedBy,
    created: Math.floor(new Date(model.createdAt ?? Date.now()).getTime() / 1000),
    // 未设置（null/undefined）时省略字段，下游视为「未知」
    ...(typeof model.contextLength === 'number' && model.contextLength >= 1
      ? { context_length: model.contextLength }
      : {}),
  };
}

/**
 * 按调用方作用域查询网关候选（模型 + 供应商各一次批量读取）并交给共享纯策略解析。
 * 作用域缺失/非法时仅查询 global 模型与 global 供应商（用户模型 fail-closed 排除）。
 */
async function resolveScopedGatewayCatalog(scope: GatewayModelScope) {
  const hasUserScope = Boolean(scope.tenantId) && scope.visibleWorkspaceIds.length > 0;
  const models = await Model.find({
    isEnabled: true,
    $or: [
      { scope: 'global' },
      ...(hasUserScope
        ? [
            {
              tenantId: scope.tenantId,
              workspaceId: { $in: scope.visibleWorkspaceIds },
              $or: [{ scope: 'user' }, { scope: { $exists: false } }],
            },
          ]
        : []),
    ],
  } as never).lean() as Array<Record<string, unknown> & { providerId?: unknown }>;
  const providerIds = [
    ...new Set(
      models
        .map((model) => (model.providerId != null ? String(model.providerId) : null))
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const providers =
    providerIds.length === 0
      ? []
      : await Provider.find({
          _id: { $in: providerIds },
          $or: [
            { scope: 'global' },
            ...(hasUserScope
              ? [
                  {
                    scope: 'user',
                    tenantId: scope.tenantId,
                    workspaceId: { $in: scope.visibleWorkspaceIds },
                  },
                  {
                    scope: { $exists: false },
                    tenantId: scope.tenantId,
                    workspaceId: { $in: scope.visibleWorkspaceIds },
                  },
                ]
              : []),
          ],
        } as never)
          .select({
            _id: 1,
            name: 1,
            type: 1,
            isEnabled: 1,
            scope: 1,
            tenantId: 1,
            workspaceId: 1,
          })
          .lean() as Array<Record<string, unknown>>;

  return resolveGatewayCatalog({
    models: models as unknown as GatewayModelLike[],
    providers: providers as unknown as GatewayProviderLike[],
    tenantId: scope.tenantId,
    visibleWorkspaceIds: scope.visibleWorkspaceIds,
  });
}

/** OpenAI 兼容计费网关：Key 鉴权 → 预扣费检查 → 转发 → 用量事件（outbox）。 */
export function createBillingOpenAiRouter(deps: BillingOpenAiRouterDeps): Router {
  const router = Router();
  const logger = deps.logger;

  /**
   * 批量查询供应商启用状态并返回 `id → name` 映射；列表与调用（404）口径共用。
   * - 仅启用供应商进入映射（禁用 = 不可列出/不可调用）；
   * - 名称用于 `/v1/models` 的 `owned_by`（user 模型 → 绑定供应商名称，一次查询避免 N+1）。
   */
  const enabledProviderIdSet = async (
    models: Array<{ providerId: unknown }>,
  ): Promise<Map<string, string>> => {
    const providerIds = [...new Set(models.map((model) => String(model.providerId)))];
    if (providerIds.length === 0) return new Map();
    const providers = await Provider.find({ _id: { $in: providerIds } })
      .select({ isEnabled: 1, name: 1 })
      .lean<Array<{ _id: unknown; isEnabled?: boolean; name?: string }>>();
    return new Map(
      providers
        .filter((provider) => provider.isEnabled !== false)
        .map((provider) => [String(provider._id), String(provider.name ?? '')]),
    );
  };

  router.get('/models', billingKeyAuth, async (req: Request, res: Response) => {
    const billing = (req as BillingRequest).billing!;
    // C5：契约声明 /v1/models 也受限流约束（429）。
    if (!allowRequest(billing.id)) {
      toApiError(res, 429, 'rate_limit_exceeded', 'rate_limit_exceeded', '请求过于频繁，请稍后重试');
      return;
    }
    if (billing.scope === 'cloud_host' || billing.scope === 'session') {
      // A4/B-7：cloud_host/session Key 与 /chat/completions 同口径——
      // 作用域内候选 → 网关同名解析 → 仅列出胜出且可调用模型（global 优先，不可调用不回退）。
      const keyScope = billing.scope;
      const scope = await gatewayModelScopeResolver.resolve({
        keyScope,
        tenantId: (req as BillingRequest).billingModelScope?.tenantId ?? null,
        workspaceId: (req as BillingRequest).billingModelScope?.workspaceId ?? null,
        billingKeyId: billing.id,
      });
      const { catalog } = await resolveScopedGatewayCatalog(scope);
      const data: Array<ReturnType<typeof toModelEntry>> = catalog.map((entry) => {
        const ownedBy =
          entry.scope === 'global'
            ? GLOBAL_OWNED_BY
            : String(entry.provider.name ?? '') || GLOBAL_OWNED_BY;
        return toModelEntry(
          entry.model as unknown as {
            name: string;
            createdAt?: Date;
            contextLength?: number | null;
          },
          ownedBy,
        );
      });
      res.json({ object: 'list', data });
      return;
    }
    const models = await Model.find({ scope: 'global', isEnabled: true }).lean();
    // R2-9：账号 Key 列表同样联查供应商启用状态，避免列出后调用 404。
    const enabledProviderIds = await enabledProviderIdSet(models);
    const data = models
      .filter((model) => {
        if (!enabledProviderIds.has(String(model.providerId))) return false;
        const pricing = pricingFromModel(model.pricing);
        return pricing && pricing.isBillable && isPricingComplete(pricing);
      })
      .map((model) =>
        toModelEntry(
          model as unknown as { name: string; createdAt?: Date; contextLength?: number | null },
          // 账号 Key 列表恒为平台模型 → Agent Gear
          GLOBAL_OWNED_BY,
        ),
      );
    res.json({ object: 'list', data });
  });

  router.post('/chat/completions', billingKeyAuth, async (req: Request, res: Response) => {
    const billing = (req as BillingRequest).billing!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const modelName = typeof body.model === 'string' ? body.model : '';
    const messages = Array.isArray(body.messages) ? body.messages : null;
    // R10-14：严格校验请求体，避免 `stream:"true"` 字符串走非流分支、空 messages 打到上游。
    if (body.stream !== undefined && typeof body.stream !== 'boolean') {
      toApiError(res, 400, 'invalid_request_error', 'invalid_request', 'stream 必须为布尔值');
      return;
    }
    if (
      body.max_tokens !== undefined &&
      (!Number.isInteger(body.max_tokens) || Number(body.max_tokens) < 1)
    ) {
      toApiError(res, 400, 'invalid_request_error', 'invalid_request', 'max_tokens 必须为正整数');
      return;
    }
    if (!modelName || !messages || messages.length === 0) {
      toApiError(res, 400, 'invalid_request_error', 'invalid_request', 'model 与 messages 为必填项');
      return;
    }

    // 解析顺序（契约 §/v1/chat/completions）：启用系统模型优先；未命中且 Key 为
    // cloud_host/session 时，在调用方作用域内查用户模型（按 sortOrder,createdAt,_id 第一条）。
    // 同名启用系统模型不可调用时不回退到同名用户模型；已禁用系统模型不遮蔽用户模型。
    const isUserScopedKey = billing.scope === 'cloud_host' || billing.scope === 'session';
    const scope: GatewayModelScope | null = isUserScopedKey
      ? await gatewayModelScopeResolver.resolve({
          keyScope: billing.scope as 'cloud_host' | 'session',
          tenantId: (req as BillingRequest).billingModelScope?.tenantId ?? null,
          workspaceId: (req as BillingRequest).billingModelScope?.workspaceId ?? null,
          billingKeyId: billing.id,
        })
      : null;
    const systemModel = await Model.findOne({
      scope: 'global',
      name: modelName,
      isEnabled: true,
    }).lean();
    const userModel =
      !systemModel && isUserScopedKey && scope && scope.tenantId && scope.visibleWorkspaceIds.length > 0
        ? await Model.findOne({
            name: modelName,
            isEnabled: true,
            tenantId: scope.tenantId,
            workspaceId: { $in: scope.visibleWorkspaceIds },
            $or: [{ scope: 'user' }, { scope: { $exists: false } }],
          })
            .sort({ sortOrder: 1, createdAt: 1, _id: 1 })
            .lean()
        : null;
    const model = systemModel ?? userModel;
    if (!model) {
      toApiError(res, 404, 'invalid_request_error', 'model_not_found', `模型不存在: ${modelName}`);
      return;
    }
    const provider = await Provider.findById(model.providerId).lean();
    if (!provider) {
      toApiError(res, 404, 'invalid_request_error', 'model_not_found', `模型供应商不可用: ${modelName}`);
      return;
    }
    const evaluation = evaluateGatewayModel(
      model as unknown as GatewayModelLike,
      provider as unknown as GatewayProviderLike,
      {
        tenantId: scope?.tenantId ?? null,
        visibleWorkspaceIds: scope?.visibleWorkspaceIds ?? [],
      },
    );
    if (!evaluation.callable) {
      if (evaluation.reason === 'MODEL_NOT_PRICED') {
        const pricingCheck = pricingFromModel(model.pricing);
        toApiError(
          res,
          400,
          'invalid_request_error',
          'model_not_priced',
          pricingCheck
            ? '模型定价不完整，请联系管理员补全'
            : '模型尚未配置定价，请联系管理员补全',
        );
      } else {
        toApiError(res, 404, 'invalid_request_error', 'model_not_found', `模型供应商不可用: ${modelName}`);
      }
      return;
    }

    let pricing: ModelPricingCents | null = null;
    let billable = false;
    if (model.scope === 'global') {
      pricing = pricingFromModel(model.pricing);
      if (!pricing) {
        toApiError(
          res,
          400,
          'invalid_request_error',
          'model_not_priced',
          '模型尚未配置定价，请联系管理员补全',
        );
        return;
      }
      billable = pricing.isBillable;
      if (billable && !isPricingComplete(pricing)) {
        toApiError(
          res,
          400,
          'invalid_request_error',
          'model_not_priced',
          '模型定价不完整，请联系管理员补全',
        );
        return;
      }
    }
    // 自定义模型（scope=user）：不要求定价，网关代转发且不计费（billable=false,cost=0）。

    if (!allowRequest(billing.id)) {
      toApiError(res, 429, 'rate_limit_exceeded', 'rate_limit_exceeded', '请求过于频繁，请稍后重试');
      return;
    }

    const requestId = crypto.randomUUID();
    // R10-1：预检使用 messages/tools 全量保守估算（含多模态、CJK、工具参数），不再只取文本 len/4。
    const promptTokens = estimateRequestTokens(messages, body.tools, body.functions);
    const maxOutputTokens = Math.max(
      1,
      Number(body.max_tokens ?? config.modelDefaultMaxOutputTokens) ||
        config.modelDefaultMaxOutputTokens,
    );
    // PRD §3.5：账户被冻结时拒绝新的模型调用（不区分是否计费模型）。
    // 未开启计费的模型不参与余额预检，但冻结闸门同样适用（余额检查仍仅对 billable 执行）。
    if (!billable) {
      const statusCheck = await creditCheckService.check({
        accountId: billing.accountId,
        estimatedCredits: 0,
        policy: 'reject-on-insufficient',
        ref: { type: 'model_call', id: requestId },
      });
      if (!statusCheck.allowed && statusCheck.reason === 'ACCOUNT_FROZEN') {
        toApiError(res, 402, 'account_frozen', 'account_frozen', '账户已冻结，请联系管理员处理');
        return;
      }
      if (!statusCheck.allowed && statusCheck.reason === 'NOT_FOUND') {
        // C6：非计费模型同样不得「忽略 NOT_FOUND」而放行到不存在的账户。
        toApiError(res, 402, 'account_not_found', 'account_not_found', '计费账户不存在，请联系管理员');
        return;
      }
    }
    if (billable && pricing) {
      const estimate = Math.max(1, estimateCost(pricing, promptTokens, maxOutputTokens));
      const check = await creditCheckService.check({
        accountId: billing.accountId,
        estimatedCredits: estimate,
        policy: 'reject-on-insufficient',
        // 与异步扣费 ref 口径一致（requestId），保证预检凭证可回溯同一调用
        ref: { type: 'model_call', id: requestId },
      });
      if (!check.allowed) {
        const reason = check.reason;
        if (reason === 'ACCOUNT_FROZEN') {
          toApiError(res, 402, 'account_frozen', 'account_frozen', '账户已冻结，请联系管理员处理');
        } else if (reason === 'NOT_FOUND') {
          // C6：账户缺失不得误报为「余额不足」。
          toApiError(res, 402, 'account_not_found', 'account_not_found', '计费账户不存在，请联系管理员');
        } else {
          toApiError(res, 402, 'insufficient_quota', 'insufficient_quota', '余额不足，请联系管理员充值');
        }
        return;
      }
    }

    const startedAt = new Date();
    await BillingApiCall.create({
      requestId,
      accountId: billing.accountId,
      apiKeyId: billing.id,
      cloudHostId: billing.cloudHostId ?? null,
      sessionId: billing.sessionId ?? null,
      billable,
      modelId: String(model._id),
      modelName: model.name,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      cost: 0,
      status: 'started',
      estimated: false,
      startedAt,
    });

    const stream = body.stream === true;
    const usage: Usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 };
    let outputText = '';
    let finalized = false;
    let aborted = false;
    let abortReason = '';
    let estimatedTokens = false;

    const finalize = async (status: 'completed' | 'aborted'): Promise<void> => {
      if (finalized) return;
      finalized = true;
      const resolved = resolveUsageFallback(usage, promptTokens, maxOutputTokens, outputText, estimatedTokens);
      const estimated = resolved.estimated;
      estimatedTokens = estimated;
      const cost = billable && pricing ? finalizeCost(status, usage, pricing) : 0;
      // R3：finalize 只负责「落事实」，绝不抛出——落库失败不得被外层 catch 当成 upstream_error
      // 而把正常完成的调用翻转为 aborted、换 eventType 重投双事实。此处原地重试 + 告警。
      const writeFinalize = async (): Promise<void> => {
        if (billable) {
          await deps.publisher.enqueue({
            eventId: `model_call.${status === 'aborted' ? 'aborted' : 'completed'}:${requestId}`,
            eventType: status === 'aborted' ? 'model_call.aborted' : 'model_call.completed',
            occurredAt: new Date().toISOString(),
            accountId: billing.accountId,
            resourceId: requestId,
            payload: {
              modelId: String(model._id),
              sessionId: billing.sessionId ?? null,
              inputTokens: usage.inputTokens,
              cachedInputTokens: usage.cachedInputTokens,
              outputTokens: usage.outputTokens,
              estimated,
              estimatedInputTokens: usage.inputTokens,
              estimatedOutputTokens: usage.outputTokens,
              ...(status === 'aborted' ? { reason: abortReason || 'client_aborted' } : {}),
            },
          });
        }
        await BillingApiCall.updateOne(
          { requestId },
          {
            $set: {
              inputTokens: usage.inputTokens,
              cachedInputTokens: usage.cachedInputTokens,
              outputTokens: usage.outputTokens,
              cost,
              status: status === 'aborted' ? 'aborted' : 'completed',
              estimated,
              finishedAt: new Date(),
            },
          },
        );
      };
      try {
        await writeFinalize();
      } catch (err) {
        logger.warn({ err }, '[billing-gateway] finalize failed (retrying)');
        try {
          await writeFinalize();
        } catch (retryErr) {
          // 不翻转状态、不换 eventType 重投；仅告警，由对账/重放兜底。
          logger.warn(
            { err: retryErr, requestId },
            '[billing-gateway] finalize retry failed',
          );
          // P3-④：落账彻底失败的兜底——best-effort 标记 `failed`（区别于 completed/aborted），
          // 避免记录永久停留 `started`；该尝试失败则放弃（对账可见）。
          await BillingApiCall.updateOne(
            { requestId },
            { $set: { status: 'failed', finishedAt: new Date() } },
          ).catch(() => undefined);
        }
      }
    };

    let apiKey: string;
    try {
      apiKey = decrypt(provider.encryptedCredential);
    } catch (err) {
      // C2：供应商凭据解密失败只记服务端日志，对外固定文案，避免内部错误信息泄漏。
      logger.warn({ err }, '[billing-gateway] provider credential error');
      toApiError(res, 500, 'server_error', 'provider_credential_error', '模型服务配置异常，请联系管理员');
      return;
    }

    const abortController = new AbortController();
    // C1：Node 16+ 的 `req.on('close')` 在请求消息完成时即触发（非连接断开），会误判/漏判；
    // 正确检测客户端中断应为 `res.on('close')` 且响应尚未写完（`!res.writableEnded`）。
    res.on('close', () => {
      if (res.writableEnded) return;
      aborted = true;
      abortReason = 'client_aborted';
      abortController.abort();
    });
    // R6：注册监听前的若干 DB 往返窗口内若已断开，`close` 事件不会重放，这里以 `res.destroyed` 兜底。
    if (res.destroyed) {
      aborted = true;
      abortReason = 'client_aborted';
      abortController.abort();
    }

    const basePayload = {
      ...body,
      model: model.name,
      // R10-1：预检按 `maxOutputTokens` 计价，必须把它变成上游的硬上限；
      // 缺省时注入默认值，避免上游按自身默认生成更长的输出击穿上界。
      ...(body.max_tokens === undefined ? { max_tokens: maxOutputTokens } : {}),
      ...(stream ? { stream_options: { include_usage: true } } : {}),
    };
    delete (basePayload as Record<string, unknown>).stream_options;

    // 透传下游请求头（鉴权/逐跳头已过滤），供需要路由标识的上游使用。
    const upstreamHeaders = forwardableHeaders(
      req.headers as Record<string, string | string[] | undefined>,
    );

    try {
      if (provider.type === 'Anthropic') {
        const result = await forwardAnthropic({
          provider: provider as unknown as { endpoint: string },
          apiKey,
          headers: upstreamHeaders,
          modelName: model.name,
          messages,
          maxOutputTokens,
          stream,
          signal: abortController.signal,
          res,
          usage,
          onText: (text) => {
            outputText += text;
          },
        });
        if (!stream) {
          // R10-8：与 OpenAI 路径同标准，客户端中断后不得再写已销毁的响应。
          if (!aborted && !res.writableEnded) res.json(result);
        }
        await finalize(aborted ? 'aborted' : 'completed');
        return;
      }

      const client = new OpenAI({
        apiKey,
        baseURL: provider.endpoint,
        timeout: 300_000,
        defaultHeaders: upstreamHeaders,
      });
      if (!stream) {
        const completion = (await client.chat.completions.create(basePayload as never, {
          signal: abortController.signal,
        })) as unknown as {
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            prompt_tokens_details?: { cached_tokens?: number };
          };
          choices?: Array<{ message?: { content?: string } }>;
        };
        usage.inputTokens = Number(completion.usage?.prompt_tokens ?? 0);
        usage.cachedInputTokens = Number(completion.usage?.prompt_tokens_details?.cached_tokens ?? 0);
        usage.outputTokens = Number(completion.usage?.completion_tokens ?? 0);
        outputText = completion.choices?.[0]?.message?.content ?? '';
        if (!aborted && !res.writableEnded) res.json(completion);
        await finalize(aborted ? 'aborted' : 'completed');
        return;
      }

      // SSE 流式：透传 chunk，采集 usage 与文本
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();

      const streamPayload = { ...basePayload, stream: true, stream_options: { include_usage: true } };
      const completionStream = (await client.chat.completions.create(streamPayload as never, {
        signal: abortController.signal,
      })) as unknown as AsyncIterable<Record<string, unknown>>;

      for await (const chunk of completionStream) {
        const chunkUsage = chunk.usage as
          | {
              prompt_tokens?: number;
              completion_tokens?: number;
              prompt_tokens_details?: { cached_tokens?: number };
            }
          | undefined;
        if (chunkUsage) {
          usage.inputTokens = Number(chunkUsage.prompt_tokens ?? usage.inputTokens);
          usage.cachedInputTokens = Number(
            chunkUsage.prompt_tokens_details?.cached_tokens ?? usage.cachedInputTokens,
          );
          usage.outputTokens = Number(chunkUsage.completion_tokens ?? usage.outputTokens);
        }
        const choices = chunk.choices as
          | Array<{ delta?: { content?: string } }>
          | undefined;
        const delta = choices?.[0]?.delta?.content;
        if (typeof delta === 'string') outputText += delta;
        if (!aborted) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      }
      if (!aborted) {
        res.write('data: [DONE]\n\n');
        res.end();
      }
      await finalize(aborted ? 'aborted' : 'completed');
    } catch (err) {
      if (aborted) {
        await finalize('aborted');
        if (!res.writableEnded) res.end();
        return;
      }
      logger.warn({ err }, '[billing-gateway] upstream call failed');
      // 上游报错/超时同样按「中断」计费并标注，不得伪装成 completed
      aborted = true;
      abortReason = 'upstream_error';
      estimatedTokens = true;
      await finalize('aborted');
      if (!res.headersSent) {
        toApiError(res, 502, 'server_error', 'upstream_error', '模型服务暂时不可用');
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return router;
}

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/**
 * R10-9：Anthropic 的 `input_tokens` **不含**缓存 token，而本管线统一按 OpenAI 语义
 * （`prompt_tokens` 包含 cached）处理。这里把缓存读写回加到 input，保证 `cached ⊆ input`，
 * 避免未来支持 prompt caching 后系统性少计费。
 */
export function applyAnthropicUsage(target: Usage, usage?: AnthropicUsage): void {
  if (!usage) return;
  const cacheRead = Number(usage.cache_read_input_tokens ?? 0);
  const cacheCreation = Number(usage.cache_creation_input_tokens ?? 0);
  const uncachedInput = Number(usage.input_tokens ?? 0);
  target.inputTokens = uncachedInput + cacheRead + cacheCreation;
  target.cachedInputTokens = cacheRead;
  if (usage.output_tokens !== undefined) {
    target.outputTokens = Number(usage.output_tokens ?? 0);
  }
}

/** Anthropic 形状转换：OpenAI messages → Anthropic messages，响应/流式 → OpenAI 形状。 */
async function forwardAnthropic(input: {
  provider: { endpoint: string };
  apiKey: string;
  headers: Record<string, string>;
  modelName: string;
  messages: unknown[];
  maxOutputTokens: number;
  stream: boolean;
  signal: AbortSignal;
  res: Response;
  usage: Usage;
  onText: (text: string) => void;
}): Promise<unknown> {
  const client = new Anthropic({
    apiKey: input.apiKey,
    baseURL: input.provider.endpoint,
    defaultHeaders: input.headers,
  });
  const system = input.messages
    .filter((message) => (message as { role?: string }).role === 'system')
    .map((message) => contentText((message as { content?: unknown }).content))
    .join('\n');
  const messages = input.messages
    .filter((message) => (message as { role?: string }).role !== 'system')
    .map((message) => {
      const role = (message as { role?: string }).role;
      return {
        role: role === 'assistant' ? ('assistant' as const) : ('user' as const),
        content: contentText((message as { content?: unknown }).content),
      };
    });

  const request = {
    model: input.modelName,
    max_tokens: input.maxOutputTokens,
    messages,
    ...(system ? { system } : {}),
  };

  const id = `chatcmpl-${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const created = Math.floor(Date.now() / 1000);

  if (!input.stream) {
    const response = (await client.messages.create(request as never, {
      signal: input.signal,
    })) as unknown as {
      content?: Array<{ type: string; text?: string }>;
      stop_reason?: string;
      usage?: AnthropicUsage;
    };
    const text = (response.content ?? [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text ?? '')
      .join('');
    applyAnthropicUsage(input.usage, response.usage);
    input.onText(text);
    return {
      id,
      object: 'chat.completion',
      created,
      model: input.modelName,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: text },
          finish_reason: response.stop_reason ?? 'stop',
        },
      ],
      usage: {
        prompt_tokens: input.usage.inputTokens,
        completion_tokens: input.usage.outputTokens,
        total_tokens: input.usage.inputTokens + input.usage.outputTokens,
        prompt_tokens_details: { cached_tokens: input.usage.cachedInputTokens },
      },
    };
  }

  input.res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  input.res.setHeader('Cache-Control', 'no-cache, no-transform');
  input.res.setHeader('Connection', 'keep-alive');
  input.res.flushHeaders?.();

  const stream = (await client.messages.create({ ...request, stream: true } as never, {
    signal: input.signal,
  })) as unknown as AsyncIterable<Record<string, unknown>>;

  for await (const event of stream) {
    const type = event.type as string;
    if (type === 'message_start') {
      const message = event.message as { usage?: AnthropicUsage } | undefined;
      applyAnthropicUsage(input.usage, message?.usage);
    } else if (type === 'content_block_delta') {
      const delta = event.delta as { text?: string } | undefined;
      if (delta?.text) {
        input.onText(delta.text);
        // R10-8：客户端中断后不再写已销毁的响应（与 OpenAI 流式路径一致）。
        if (!input.signal.aborted && !input.res.writableEnded) {
          input.res.write(
            `data: ${JSON.stringify({
              id,
              object: 'chat.completion.chunk',
              created,
              model: input.modelName,
              choices: [{ index: 0, delta: { content: delta.text } }],
            })}\n\n`,
          );
        }
      }
    } else if (type === 'message_delta') {
      const deltaUsage = event.usage as { output_tokens?: number } | undefined;
      input.usage.outputTokens = Number(deltaUsage?.output_tokens ?? input.usage.outputTokens);
    }
  }
  if (!input.signal.aborted && !input.res.writableEnded) {
    input.res.write(
      `data: ${JSON.stringify({
        id,
        object: 'chat.completion.chunk',
        created,
        model: input.modelName,
        choices: [],
        usage: {
          prompt_tokens: input.usage.inputTokens,
          completion_tokens: input.usage.outputTokens,
          total_tokens: input.usage.inputTokens + input.usage.outputTokens,
        },
      })}\n\n`,
    );
    input.res.write('data: [DONE]\n\n');
    input.res.end();
  }
  return null;
}
