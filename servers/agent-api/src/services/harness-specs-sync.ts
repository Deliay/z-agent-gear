import { config } from '../config/index.js';
import { publish } from '../middleware/publish.js';
import { getRedisClient } from '../middleware/redis.js';
import { Controller } from '../models/controller.js';
import { logger as rootLogger } from '../observability/logger.js';
import {
  assembleHarnessSpecsForSync,
  newHarnessRequestId,
} from './harness-runtime.js';

const logger = rootLogger.child({ component: 'harness-specs-sync' });

export interface HarnessSyncOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export class HarnessSpecsSyncService {
  private subscriber: ReturnType<ReturnType<typeof getRedisClient>['duplicate']> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingControllerIds = new Set<string>();
  private started = false;

  async syncHarnessSpecsToController(
    controllerId: string,
    options: HarnessSyncOptions = {},
  ): Promise<{ success: boolean; count: number; skipped?: Array<{ key: string; reason: string }>; error?: string }> {
    const controller = await Controller.findById(controllerId).lean();
    if (!controller || controller.type === 'cloud' || controller.status !== 'online') {
      return { success: false, count: 0, error: 'controller unavailable' };
    }
    const { specs, skipped } = await assembleHarnessSpecsForSync();
    const requestId = newHarnessRequestId();
    await publish('session:command', {
      type: 'harness:specs:sync',
      requestId,
      controllerId,
      specs,
    });
    const timeoutMs = options.timeoutMs ?? config.harnessSpecsSyncTimeoutMs;
    const pollIntervalMs = options.pollIntervalMs ?? 1000;
    const deadline = Date.now() + timeoutMs;
    const redis = getRedisClient();
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      const raw = await redis.get(`harness:specs:${requestId}`);
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw) as {
          success?: boolean;
          count?: number;
          skipped?: Array<{ key: string; reason: string }>;
          error?: string;
        };
        return {
          success: parsed.success === true,
          count: Number(parsed.count ?? 0),
          ...(parsed.skipped ? { skipped: parsed.skipped } : {}),
          ...(parsed.error ? { error: parsed.error } : {}),
        };
      } catch {
        return { success: false, count: 0, error: 'invalid result' };
      }
    }
    logger.warn(
      { component: 'harness-specs-sync', controllerId, requestId, timeoutMs },
      'harness specs sync timed out',
    );
    return { success: false, count: 0, error: 'timeout' };
  }

  async syncHarnessSpecsToLocalControllers(options: HarnessSyncOptions = {}): Promise<void> {
    const controllers = (await Controller.find({
      type: { $ne: 'cloud' },
      status: 'online',
    })
      .select('_id')
      .lean()) as Array<{ _id: unknown }>;
    await Promise.allSettled(
      controllers.map((c) =>
        this.syncHarnessSpecsToController(String(c._id), options).catch((err) => {
          logger.warn(
            { component: 'harness-specs-sync', controllerId: String(c._id), err },
            'local harness sync failed',
          );
        }),
      ),
    );
  }

  async invalidateWarmCapabilities(controllerIds?: string[]): Promise<void> {
    let ids = controllerIds;
    if (!ids) {
      const rows = (await Controller.find({}).select('_id').lean()) as Array<{ _id: unknown }>;
      ids = rows.map((row) => String(row._id));
    }
    await Promise.allSettled(
      ids.map((controllerId) =>
        publish('session:command', {
          type: 'acp:cache:invalidate',
          controllerId,
        }).catch((err) => {
          logger.warn(
            { component: 'harness-specs-sync', controllerId, err },
            'capability cache invalidate failed',
          );
        }),
      ),
    );
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    try {
      const subscriber = getRedisClient().duplicate();
      this.subscriber = subscriber;
      const channel = 'controller:registered';
      void subscriber.subscribe(channel).catch((err) => {
        logger.warn({ component: 'harness-specs-sync', err }, 'subscribe controller:registered failed');
      });
      subscriber.on('message', (ch: string, message: string) => {
        if (ch !== channel) return;
        try {
          const parsed = JSON.parse(message) as { controllerId?: string; type?: string };
          if (!parsed.controllerId || parsed.type === 'cloud') return;
          this.pendingControllerIds.add(parsed.controllerId);
          if (this.debounceTimer) clearTimeout(this.debounceTimer);
          this.debounceTimer = setTimeout(() => {
            const ids = [...this.pendingControllerIds];
            this.pendingControllerIds.clear();
            this.debounceTimer = null;
            for (const id of ids) {
              void this.syncHarnessSpecsToController(id, { timeoutMs: 5000 }).catch(() => {});
            }
          }, 1000);
        } catch {
          // ignore malformed
        }
      });
    } catch (err) {
      logger.warn({ component: 'harness-specs-sync', err }, 'start harness specs sync failed');
    }
  }

  stop(): void {
    this.started = false;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.subscriber) {
      try {
        this.subscriber.disconnect();
      } catch {
        // ignore
      }
      this.subscriber = null;
    }
  }
}

export const harnessSpecsSyncService = new HarnessSpecsSyncService();
