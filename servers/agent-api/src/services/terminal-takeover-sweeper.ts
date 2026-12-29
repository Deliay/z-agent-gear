import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import { terminalTakeoverService } from './terminal-takeover.js';

const logger = rootLogger.child({ component: 'terminal-takeover' });

export class TerminalTakeoverSweeper {
  private timer: ReturnType<typeof setInterval> | null = null;

  start(): void {
    if (this.timer) return;
    if (config.takeoverSweepIntervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.runOnce();
    }, config.takeoverSweepIntervalMs);
    this.timer.unref?.();
  }

  async runOnce(): Promise<number> {
    try {
      return await terminalTakeoverService.sweepExpiredTakeovers(config.takeoverSweepBatchSize);
    } catch (err) {
      logger.warn({ component: 'terminal-takeover', err }, 'takeover sweep failed');
      return 0;
    }
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const terminalTakeoverSweeper = new TerminalTakeoverSweeper();
