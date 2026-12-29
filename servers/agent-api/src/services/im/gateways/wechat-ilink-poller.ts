import type { ImConnectionLike, ImCredentials } from '../im-platform-client.js';
import { getImPlatformClient } from '../im-platform-registry.js';

export interface WechatPollerCallbacks {
  getCursor: () => Promise<string | null>;
  saveCursor: (cursor: string | null) => Promise<void>;
  onMessages: (messages: Array<Record<string, unknown>>) => Promise<void>;
  onConnected?: () => void;
  onDisconnected?: (errorCode?: string) => void;
}

export class WechatIlinkPoller {
  private stopped = false;
  private running: Promise<void> | null = null;

  constructor(
    private readonly connection: ImConnectionLike,
    private readonly credentials: ImCredentials,
    private readonly callbacks: WechatPollerCallbacks,
  ) {}

  start(): void {
    if (this.running) return;
    this.stopped = false;
    this.running = this.loop();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.running?.catch(() => undefined);
    this.running = null;
  }

  private async loop(): Promise<void> {
    const client = getImPlatformClient('WECHAT');
    let cursor = await this.callbacks.getCursor().catch(() => null);
    let backoff = 200;
    while (!this.stopped) {
      try {
        const result = await client.getUpdates?.(this.connection, this.credentials, cursor);
        if (!result || !result.ok) {
          this.callbacks.onDisconnected?.('IM_PLATFORM_REQUEST_FAILED');
          await this.sleep(Math.min(backoff, 5_000));
          backoff = Math.min(backoff * 2, 5_000);
          continue;
        }
        backoff = 200;
        this.callbacks.onConnected?.();
        if (result.messages.length > 0) {
          await this.callbacks.onMessages(result.messages);
        }
        if (result.nextCursor && result.nextCursor !== cursor) {
          cursor = result.nextCursor;
          await this.callbacks.saveCursor(cursor);
        }
        if (result.messages.length === 0) {
          await this.sleep(500);
        }
      } catch (err) {
        this.callbacks.onDisconnected?.('IM_PLATFORM_REQUEST_FAILED');
        await this.sleep(Math.min(backoff, 5_000));
        backoff = Math.min(backoff * 2, 5_000);
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
  }
}
