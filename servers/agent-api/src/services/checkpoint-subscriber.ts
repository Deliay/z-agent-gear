import type { Redis } from 'ioredis';
import { getRedisClient } from '../middleware/redis.js';
import { logger as rootLogger } from '../observability/logger.js';
import { extractTraceparent, withSpan } from '../observability/trace.js';
import { checkpointService, type CheckpointService } from './checkpoint-service.js';

const CHECKPOINT_INGEST_CHANNEL = 'session:checkpoint:ingest';

const logger = rootLogger.child({ component: 'checkpoint-subscriber' });

/**
 * 轮次快照上报落库订阅者（`session:checkpoint:ingest`，controller-api → agent-api 专用）。
 *
 * Redis Pub/Sub 广播语义下多副本会并发消费同一条上报；`recordCreated` 依赖
 * `{sessionId, turnSeq}` 唯一索引幂等（仅首次插入成功者二次发布 SSE 信封）。
 * **不订阅** `session:checkpoint`（该频道仅 agent-api 发布、session-sse 订阅回环）。
 */
export class CheckpointSubscriber {
  private subscriber: Redis | null = null;

  constructor(private readonly service: CheckpointService = checkpointService) {}

  start(): void {
    if (this.subscriber) return;
    this.subscriber = getRedisClient().duplicate();
    this.subscriber.subscribe(CHECKPOINT_INGEST_CHANNEL).catch((err: Error) => {
      logger.error({ err, channel: CHECKPOINT_INGEST_CHANNEL }, 'failed to subscribe to checkpoint ingest channel');
    });

    this.subscriber.on('message', async (_channel: string, message: string) => {
      let parsed: {
        sessionId?: string;
        event?: string;
        checkpoint?: {
          turnSeq?: number;
          commitSha?: string;
          treeSha?: string;
          baseHeadSha?: string | null;
          changedFilesCount?: number;
          partial?: boolean;
          skippedPaths?: string[];
          turnMessageId?: string;
        };
        _meta?: unknown;
      };
      try {
        parsed = JSON.parse(message);
      } catch {
        return;
      }
      if (parsed.event !== 'created' || !parsed.sessionId || !parsed.checkpoint) return;
      if (typeof parsed.checkpoint.turnSeq !== 'number'
        || typeof parsed.checkpoint.commitSha !== 'string'
        || typeof parsed.checkpoint.treeSha !== 'string') {
        return;
      }

      const parent = extractTraceparent(parsed._meta);
      await withSpan(
        `${CHECKPOINT_INGEST_CHANNEL} handle`,
        {
          'messaging.destination.name': CHECKPOINT_INGEST_CHANNEL,
          sessionId: parsed.sessionId,
          turnSeq: parsed.checkpoint.turnSeq,
        },
        async () => {
          try {
            await this.service.recordCreated({
              sessionId: parsed.sessionId as string,
              checkpoint: {
                turnSeq: parsed.checkpoint!.turnSeq as number,
                commitSha: parsed.checkpoint!.commitSha as string,
                treeSha: parsed.checkpoint!.treeSha as string,
                baseHeadSha: parsed.checkpoint!.baseHeadSha ?? null,
                changedFilesCount: parsed.checkpoint!.changedFilesCount,
                partial: parsed.checkpoint!.partial,
                skippedPaths: parsed.checkpoint!.skippedPaths,
                turnMessageId: parsed.checkpoint!.turnMessageId,
              },
            });
          } catch (err) {
            logger.error({ err, sessionId: parsed.sessionId, turnSeq: parsed.checkpoint?.turnSeq }, 'failed to record checkpoint');
          }
        },
        { parent },
      );
    });
  }

  async stop(): Promise<void> {
    if (!this.subscriber) return;
    await this.subscriber.unsubscribe(CHECKPOINT_INGEST_CHANNEL);
    this.subscriber.disconnect();
    this.subscriber = null;
  }
}

export const checkpointSubscriber = new CheckpointSubscriber();
