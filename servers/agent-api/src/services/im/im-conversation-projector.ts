import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { config } from '../../config/index.js';
import { ImConversationMapping } from '../../models/im-conversation-mapping.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { imReplyService } from './im-reply-service.js';

const log = rootLogger.child({ component: 'im-gateway' });

export const IM_PROGRESS_TTL_SECONDS = 3_600;
export const IM_PROGRESS_MIN_INTERVAL_MS = 2_000;
export const IM_PROGRESS_MAX_MESSAGES = 10;

export function progressKey(botSessionId: string, contextKey: string): string {
  return `im:progress:${botSessionId}:${contextKey}`;
}

const RESERVE_PROGRESS_LUA = `
local raw = redis.call('GET', KEYS[1])
local count = 0
local last = 0
if raw then
  local ok, obj = pcall(cjson.decode, raw)
  if ok and type(obj) == 'table' then
    count = tonumber(obj.count) or 0
    last = tonumber(obj.lastAt) or 0
  end
end
local isFinal = tonumber(ARGV[1])
local max = tonumber(ARGV[2])
local interval = tonumber(ARGV[3])
local now = tonumber(ARGV[4])
if isFinal == 0 then
  if count >= max - 1 then return 0 end
  if count > 0 and (now - last) < interval then return 0 end
end
count = count + 1
redis.call('SET', KEYS[1], cjson.encode({count = count, lastAt = now}), 'EX', ARGV[5])
return count
`;

function truncate(value: string, max = 200): string {
  return value.length > max ? `${value.slice(0, max - 3)}...` : value;
}

function extractMessageText(message: Record<string, unknown>): string {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object') {
    const obj = content as Record<string, unknown>;
    const inner = (obj.content as Record<string, unknown> | undefined)?.text;
    if (typeof inner === 'string') return inner;
    if (typeof obj.text === 'string') return obj.text;
  }
  if (typeof message.text === 'string') return message.text;
  return '';
}

export class ImConversationProjector {
  private subscriber: Redis | null = null;
  private started = false;

  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    this.subscriber = this.redisFactory().duplicate();
    this.subscriber.subscribe('session:message', 'session:status', (err) => {
      if (err) log.error({ err }, 'im conversation projector subscribe failed');
    });
    this.subscriber.on('message', (channel: string, payload: string) => {
      void this.handleMessage(channel, payload).catch((err) => {
        log.warn({ err, channel }, 'im conversation projector handle failed');
      });
    });
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.subscriber) {
      await this.subscriber.unsubscribe('session:message', 'session:status').catch(() => undefined);
      this.subscriber.disconnect();
      this.subscriber = null;
    }
  }

  async handleMessage(channel: string, payload: string): Promise<void> {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      return;
    }
    const sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId : null;
    if (!sessionId) return;
    const mapping = (await ImConversationMapping.findOne({
      botSessionId: sessionId,
      status: 'ACTIVE',
    }).lean()) as unknown as Record<string, unknown> | null;
    if (!mapping) return;

    if (channel === 'session:message') {
      await this.handleSessionMessage(mapping, sessionId, parsed.message as Record<string, unknown> | undefined);
      return;
    }
    if (channel === 'session:status') {
      await this.handleSessionStatus(mapping, sessionId, parsed);
    }
  }

  private async handleSessionMessage(
    mapping: Record<string, unknown>,
    sessionId: string,
    message: Record<string, unknown> | undefined,
  ): Promise<void> {
    if (!message) return;
    const direction = String(message.direction ?? '');
    if (direction === 'input') return;
    const type = String(message.type ?? '');
    // 仅工具/规划阶段事件触发进度；不对文本 chunk / 图片逐条刷屏
    const isStageEvent = type === 'tool_call' || type === 'tool_result' || type === 'plan';
    if (!isStageEvent) return;

    const contextKey = String(mapping._id);
    const state = await this.reserveProgress(sessionId, contextKey, false);
    if (!state.allowed) return;

    const redact = await this.shouldRedact(mapping);
    const link = `${config.frontendUrl.replace(/\/+$/, '')}/sessions/${sessionId}`;
    const label =
      type === 'tool_call' ? '正在执行工具' : type === 'tool_result' ? '工具执行完成' : '正在规划步骤';
    // 仅阶段摘要 + 深链，无论 DM/公开频道均不下发代码正文、工具参数或完整对话
    const text = `${label}…\n查看详情：${link}`;
    await this.send(mapping, sessionId, text, false, redact);
  }

  private async handleSessionStatus(
    mapping: Record<string, unknown>,
    sessionId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const status = String(payload.status ?? '');
    const promptCompleted = payload.promptCompleted === true;
    const final = status === 'ended' || status === 'removed' || status === 'failed' || promptCompleted;
    if (!final) return;
    const contextKey = String(mapping._id);
    const state = await this.reserveProgress(sessionId, contextKey, true);
    if (!state.allowed) return;
    const redact = await this.shouldRedact(mapping);
    const link = `${config.frontendUrl.replace(/\/+$/, '')}/sessions/${sessionId}`;
    const failed = status === 'ended' || status === 'failed' || status === 'removed';
    const text = `${failed ? '任务已结束' : '任务已完成'}\n查看详情：${link}`;
    await this.send(mapping, sessionId, text, true, redact);
  }

  private async reserveProgress(
    botSessionId: string,
    contextKey: string,
    isFinal: boolean,
  ): Promise<{ allowed: boolean; count: number }> {
    try {
      const key = progressKey(botSessionId, contextKey);
      const result = Number(
        await this.redisFactory().eval(
          RESERVE_PROGRESS_LUA,
          1,
          key,
          isFinal ? '1' : '0',
          String(IM_PROGRESS_MAX_MESSAGES),
          String(IM_PROGRESS_MIN_INTERVAL_MS),
          String(Date.now()),
          String(IM_PROGRESS_TTL_SECONDS),
        ),
      );
      if (!Number.isFinite(result) || result <= 0) return { allowed: false, count: 0 };
      return { allowed: true, count: result };
    } catch {
      // Redis 不可用：非终态进度 fail-closed 跳过（防刷屏），终态深链必达
      return { allowed: isFinal, count: isFinal ? 1 : 0 };
    }
  }

  private async shouldRedact(mapping: Record<string, unknown>): Promise<boolean> {
    const routeType = String(mapping.routeType ?? 'DM');
    if (routeType === 'GROUP' || routeType === 'CHANNEL') return true;
    try {
      const binding = await import('../../models/bot-im-channel-binding.js').then(
        (m) => m.BotImChannelBinding.findById(mapping.channelBindingId).select('redactSensitiveContent').lean(),
      );
      return (binding as { redactSensitiveContent?: boolean } | null)?.redactSensitiveContent !== false;
    } catch {
      return true;
    }
  }

  private async send(
    mapping: Record<string, unknown>,
    sessionId: string,
    text: string,
    isFinal: boolean,
    redact: boolean,
  ): Promise<void> {
    const target = await imReplyService.resolveTargetForMapping(mapping);
    if (!target) return;
    target.redactSensitiveContent = redact;
    await imReplyService.sendProgressSnapshot(
      {
        ...target,
        mappingId: String(mapping._id),
        botSessionId: sessionId,
        isFinal,
      },
      text,
    );
    await imReplyService.touchMappingOutbound(mapping);
  }
}

export const imConversationProjector = new ImConversationProjector();
