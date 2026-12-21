import {
  RELEASE_OR_CONTINUE_SCRIPT,
  RELEASE_SCRIPT,
  RENEW_SCRIPT,
  TRY_ACQUIRE_OR_MARK_PENDING_SCRIPT,
  type RedisLockClient,
} from './distributed-lock.js';

interface Entry {
  value: string;
  expiresAt: number | null;
}

/** 与 Lua 语义等价的内存 Redis 替身（供分布式锁/模型刷新/巡检单测注入）。 */
export class FakeRedis implements RedisLockClient {
  private readonly entries = new Map<string, Entry>();
  public unavailable = false;
  public evalLog: Array<{ script: string; keys: string[]; argv: Array<string | number> }> = [];
  public setLog: Array<{ key: string; value: string; args: Array<string | number> }> = [];

  constructor(private readonly now: () => number = () => Date.now()) {}

  private purge(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  get(key: string): string | null {
    return this.purge(key)?.value ?? null;
  }

  pttl(key: string): number {
    const entry = this.purge(key);
    if (!entry) return -2;
    if (entry.expiresAt === null) return -1;
    return Math.max(0, entry.expiresAt - this.now());
  }

  exists(key: string): boolean {
    return this.purge(key) !== undefined;
  }

  del(key: string): number {
    return this.entries.delete(key) ? 1 : 0;
  }

  seed(key: string, value: string, ttlMs?: number): void {
    this.entries.set(key, {
      value,
      expiresAt: ttlMs !== undefined ? this.now() + ttlMs : null,
    });
  }

  clear(): void {
    this.entries.clear();
    this.evalLog = [];
    this.setLog = [];
  }

  private ensureAvailable(): void {
    if (this.unavailable) throw new Error('redis connection refused');
  }

  async set(key: string, value: string, ...args: Array<string | number>): Promise<string | null> {
    this.ensureAvailable();
    this.setLog.push({ key, value, args: [...args] });
    const upper = args.map((arg) => String(arg).toUpperCase());
    const nx = upper.includes('NX');
    let expiresAt: number | null = null;
    const pxIndex = upper.indexOf('PX');
    if (pxIndex >= 0) {
      expiresAt = this.now() + Number(args[pxIndex + 1]);
    }
    if (nx && this.exists(key)) return null;
    this.entries.set(key, { value, expiresAt });
    return 'OK';
  }

  async eval(
    script: string,
    numkeys: number,
    ...args: Array<string | number>
  ): Promise<unknown> {
    this.ensureAvailable();
    const keys = args.slice(0, numkeys).map(String);
    const argv = args.slice(numkeys);
    this.evalLog.push({ script, keys, argv: [...argv] });

    if (script === RELEASE_SCRIPT) {
      const [key] = keys;
      const [token] = argv;
      if (this.get(key!) === String(token)) {
        this.entries.delete(key!);
        return 1;
      }
      return 0;
    }
    if (script === RENEW_SCRIPT) {
      const [key] = keys;
      const [token, ttlMs] = argv;
      if (this.get(key!) === String(token)) {
        const entry = this.entries.get(key!)!;
        entry.expiresAt = this.now() + Number(ttlMs);
        return 1;
      }
      return 0;
    }
    if (script === TRY_ACQUIRE_OR_MARK_PENDING_SCRIPT) {
      const [lockKey, pendingKey] = keys;
      const [token, ttlMs, pendingTtlMs] = argv;
      if (!this.exists(lockKey!)) {
        this.entries.set(lockKey!, {
          value: String(token),
          expiresAt: this.now() + Number(ttlMs),
        });
        this.entries.delete(pendingKey!);
        return 'ACQUIRED';
      }
      this.entries.set(pendingKey!, {
        value: '1',
        expiresAt: this.now() + Number(pendingTtlMs),
      });
      return 'MARKED_PENDING';
    }
    if (script === RELEASE_OR_CONTINUE_SCRIPT) {
      const [lockKey, pendingKey] = keys;
      const [token] = argv;
      if (this.get(lockKey!) !== String(token)) return 'LOST';
      if (this.exists(pendingKey!)) {
        this.entries.delete(pendingKey!);
        return 'CONTINUE';
      }
      this.entries.delete(lockKey!);
      return 'RELEASED';
    }
    throw new Error('FakeRedis: unsupported script');
  }
}
