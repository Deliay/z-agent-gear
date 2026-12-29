import type { Redis } from 'ioredis';
import { getRedisClient } from '../middleware/redis.js';
import { logger as rootLogger } from '../observability/logger.js';
import { extractTraceparent, withSpan } from '../observability/trace.js';
import { terminalTakeoverService, type TakeoverEvent } from './terminal-takeover.js';

const CHANNEL = 'session:takeover';
const logger = rootLogger.child({ component: 'terminal-takeover' });

export class TerminalTakeoverSubscriber {
  private subscriber: Redis | null = null;

  start(): void {
    if (this.subscriber) return;
    const subscriber = getRedisClient().duplicate();
    this.subscriber = subscriber;
    void subscriber.subscribe(CHANNEL).catch((err: unknown) => {
      logger.error({ component: 'terminal-takeover', err, channel: CHANNEL }, 'subscribe session:takeover failed');
    });
    subscriber.on('message', (channel: string, message: string) => {
      if (channel !== CHANNEL) return;
      let parsed: TakeoverEvent & { _meta?: unknown };
      try {
        parsed = JSON.parse(message) as TakeoverEvent & { _meta?: unknown };
      } catch {
        return;
      }
      const parent = extractTraceparent(parsed._meta);
      void withSpan(
        'session:takeover handle',
        { 'messaging.destination.name': CHANNEL, sessionId: parsed.sessionId },
        async () => {
          await terminalTakeoverService.handleTakeoverEvent(parsed);
        },
        { parent },
      ).catch((err: unknown) => {
        logger.warn({ component: 'terminal-takeover', err, sessionId: parsed.sessionId }, 'session takeover event failed');
      });
    });
  }

  async stop(): Promise<void> {
    if (!this.subscriber) return;
    try {
      await this.subscriber.unsubscribe(CHANNEL);
      this.subscriber.disconnect();
    } catch {
      // ignore
    }
    this.subscriber = null;
  }
}

export const terminalTakeoverSubscriber = new TerminalTakeoverSubscriber();
