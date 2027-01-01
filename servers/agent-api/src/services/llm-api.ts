import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';

export type ProviderType = 'OpenAI' | 'Anthropic';

/** 服务端补全调用入参（OpenAI 兼容网关）。 */
export interface ChatCompletionInput {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  timeoutMs?: number;
  /** SDK 自动重试次数（摘要链路自管回退链，传 0 避免超时被放大 N 倍） */
  maxRetries?: number;
}

export interface ChatCompletionResult {
  content: string;
  model: string;
}

export interface StreamToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface StreamToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export type StreamChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content?: string | null; tool_calls?: StreamToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface StreamChatCompletionInput {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: StreamChatMessage[];
  tools?: StreamToolDefinition[];
  toolChoice?: 'auto' | 'none';
  signal?: AbortSignal;
  timeoutMs?: number;
  maxRetries?: number;
}

export type StreamChatEvent =
  | { type: 'text_delta'; delta: string }
  | {
      type: 'done';
      content: string;
      toolCalls: StreamToolCall[];
      finishReason: string | null;
      model: string;
      usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
      } | null;
    };

/** 上游模型清单条目（`contextLength` 为尽力获取，取不到为 undefined）。 */
export interface ProviderModelEntry {
  name: string;
  contextLength?: number;
}

const TIMEOUT_MS = 10_000;

/**
 * 上下文长度字段白名单（顺序即优先级，命中即取）。
 *
 * 只收「上下文窗口」语义字段：`max_tokens` / `max_output_tokens` 是**输出上限**，
 * 混入会污染上下文长度导致请求被错误截断（D15）。
 */
const CONTEXT_LENGTH_FIELDS = [
  'context_length',
  'context_window',
  'max_context_length',
  'max_input_tokens',
  'input_token_limit',
] as const;

/** 仅正整数（0/负数/小数/字符串/NaN → 未提供）。 */
function toPositiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined;
}

/** 读取单条模型 id；元数据异常返回 null（只影响该条目，T-CAT1）。 */
function readModelId(model: unknown): string | null {
  try {
    if (!model || typeof model !== 'object') return null;
    const id = (model as { id?: unknown }).id;
    return typeof id === 'string' && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

/** OpenAI 兼容条目的上下文长度：逐字段白名单探测，命中即取正整数。 */
function readOpenAIContextLength(model: unknown): number | undefined {
  if (!model || typeof model !== 'object') return undefined;
  const record = model as Record<string, unknown>;
  for (const field of CONTEXT_LENGTH_FIELDS) {
    try {
      const value = toPositiveInteger(record[field]);
      if (value !== undefined) return value;
    } catch {
      // 单条/单字段读取异常不影响其余字段与条目
    }
  }
  return undefined;
}

export class LLMAPIService {
  /**
   * 上游模型清单（含尽力获取的上下文长度）。
   * - OpenAI 兼容：逐条白名单字段映射，单条元数据异常只影响该条目；
   * - Anthropic：`models.list()` 无上下文元数据，恒 undefined。
   */
  async fetchModelCatalog(
    type: ProviderType,
    endpoint: string,
    apiKey: string,
  ): Promise<ProviderModelEntry[]> {
    switch (type) {
      case 'OpenAI':
        return this.fetchOpenAIModelCatalog(endpoint, apiKey);
      case 'Anthropic':
        return this.fetchAnthropicModelCatalog(endpoint, apiKey);
      default:
        throw new Error(`Unsupported provider type: ${type}`);
    }
  }

  /** 兼容既有调用点：仅模型名，顺序不变（D15）。 */
  async fetchModels(type: ProviderType, endpoint: string, apiKey: string): Promise<string[]> {
    const entries = await this.fetchModelCatalog(type, endpoint, apiKey);
    return entries.map((entry) => entry.name);
  }

  /**
   * 服务端 chat completions（AI 生成提交说明；agent-api 首个服务端补全调用）。
   * 失败错误保留 SDK `status`，供上层归一 `INSUFFICIENT_BALANCE` / `MODEL_UNAVAILABLE`。
   */
  async chatCompletion(input: ChatCompletionInput): Promise<ChatCompletionResult> {
    if (!input.baseUrl) throw new Error('model gateway unavailable');
    const client = new OpenAI({
      apiKey: input.apiKey,
      baseURL: input.baseUrl,
      timeout: input.timeoutMs ?? TIMEOUT_MS,
      ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
    });
    const completion = await client.chat.completions.create({
      model: input.model,
      messages: input.messages,
    });
    const content = completion.choices?.[0]?.message?.content ?? '';
    return {
      content: typeof content === 'string' ? content : '',
      model: completion.model || input.model,
    };
  }

  /**
   * 服务端流式 chat completions（支持 Tool Calling 与 usage 聚合；供 HostedRunner 使用）。
   * 失败不吞/不改写 SDK 抛出错误：保留 `status` 与网关 `error.code`（不解析本地化 message），
   * 供上层 `ModelErrorClassifier` 分类透传；调用取消由调用方 `AbortSignal` 控制。
   */
  async *streamChatCompletion(
    input: StreamChatCompletionInput,
  ): AsyncGenerator<StreamChatEvent, void, void> {
    if (!input.baseUrl) throw new Error('model gateway unavailable');
    const client = new OpenAI({
      apiKey: input.apiKey,
      baseURL: input.baseUrl,
      timeout: input.timeoutMs ?? TIMEOUT_MS,
      ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
    });

    const stream = await client.chat.completions.create(
      {
        model: input.model,
        messages: input.messages as OpenAI.Chat.Completions.ChatCompletionMessageParam[],
        stream: true,
        stream_options: { include_usage: true },
        ...(input.tools && input.tools.length > 0
          ? { tools: input.tools as OpenAI.Chat.Completions.ChatCompletionTool[], tool_choice: input.toolChoice ?? 'auto' }
          : {}),
      },
      input.signal ? { signal: input.signal } : undefined,
    );

    let fullContent = '';
    let model = input.model;
    let finishReason: string | null = null;
    let usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null = null;
    const toolCallsByIndex = new Map<number, { id: string; name: string; arguments: string }>();

    for await (const chunk of stream) {
      if (chunk.model) model = chunk.model;
      const choice = chunk.choices?.[0];
      if (choice?.delta?.content) {
        const delta = choice.delta.content;
        fullContent += delta;
        yield { type: 'text_delta', delta };
      }
      if (choice?.delta?.tool_calls) {
        for (const tc of choice.delta.tool_calls) {
          const idx = typeof tc.index === 'number' ? tc.index : 0;
          const prev = toolCallsByIndex.get(idx) ?? { id: '', name: '', arguments: '' };
          if (tc.id) prev.id = tc.id;
          if (tc.function?.name) prev.name += tc.function.name;
          if (tc.function?.arguments) prev.arguments += tc.function.arguments;
          toolCallsByIndex.set(idx, prev);
        }
      }
      if (choice?.finish_reason) {
        finishReason = choice.finish_reason;
      }
      if (chunk.usage) {
        usage = {
          promptTokens: chunk.usage.prompt_tokens ?? 0,
          completionTokens: chunk.usage.completion_tokens ?? 0,
          totalTokens: chunk.usage.total_tokens ?? 0,
        };
      }
    }

    const toolCalls: StreamToolCall[] = Array.from(toolCallsByIndex.entries())
      .sort(([a], [b]) => a - b)
      .map(([, tc], i) => ({
        id: tc.id || `call_${i}_${Date.now()}`,
        type: 'function' as const,
        function: {
          name: tc.name,
          arguments: tc.arguments || '{}',
        },
      }));

    yield {
      type: 'done',
      content: fullContent,
      toolCalls,
      finishReason,
      model,
      usage,
    };
  }

  private async fetchOpenAIModelCatalog(
    endpoint: string,
    apiKey: string,
  ): Promise<ProviderModelEntry[]> {
    const client = new OpenAI({
      apiKey,
      baseURL: endpoint,
      timeout: TIMEOUT_MS,
    });

    const entries: ProviderModelEntry[] = [];
    for await (const model of client.models.list()) {
      try {
        const name = readModelId(model);
        if (!name) continue;
        const contextLength = readOpenAIContextLength(model);
        entries.push(contextLength === undefined ? { name } : { name, contextLength });
      } catch {
        // 单条元数据异常（getter 抛错等）不影响其余条目
      }
    }
    return entries;
  }

  private async fetchAnthropicModelCatalog(
    endpoint: string,
    apiKey: string,
  ): Promise<ProviderModelEntry[]> {
    const client = new Anthropic({
      apiKey,
      baseURL: endpoint,
      timeout: TIMEOUT_MS,
    });

    const entries: ProviderModelEntry[] = [];
    for await (const modelInfo of client.models.list()) {
      const name = readModelId(modelInfo);
      if (!name) continue;
      entries.push({ name });
    }
    return entries;
  }
}

export const llmApiService = new LLMAPIService();
