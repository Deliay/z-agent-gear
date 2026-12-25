import crypto from 'node:crypto';
import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';

const log = rootLogger.child({ component: 'im-gateway' });

export const IM_LEASE_TTL_MS = 30_000;
export const IM_LEASE_RENEW_INTERVAL_MS = 10_000;

const RENEW_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;
const RELEASE_LUA = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

export function connectionLeaseKey(connectionId: string): string {
  return `im:gateway:lease:${connectionId}`;
}

export function wechatLeaseKey(bindingId: string): string {
  return `im:gateway:lease:wechat:${bindingId}`;
}

export class ImLeaseService {
  constructor(
    private readonly redisFactory: () => Redis = () => getRedisClient(),
    private readonly ttlMs = IM_LEASE_TTL_MS,
  ) {}

  newToken(): string {
    return `${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  }

  async acquire(key: string, token: string): Promise<boolean> {
    try {
      const result = await this.redisFactory().set(key, token, 'PX', this.ttlMs, 'NX');
      return result === 'OK';
    } catch (err) {
      log.warn({ err, key }, 'im lease acquire failed; fail-closed');
      return false;
    }
  }

  async renew(key: string, token: string): Promise<boolean> {
    try {
      const result = await this.redisFactory().eval(RENEW_LUA, 1, key, token, String(this.ttlMs));
      return Number(result) === 1;
    } catch (err) {
      log.warn({ err, key }, 'im lease renew failed');
      return false;
    }
  }

  async release(key: string, token: string): Promise<boolean> {
    try {
      const result = await this.redisFactory().eval(RELEASE_LUA, 1, key, token);
      return Number(result) === 1;
    } catch (err) {
      log.warn({ err, key }, 'im lease release failed');
      return false;
    }
  }

  async forceRelease(key: string): Promise<void> {
    try {
      await this.redisFactory().del(key);
    } catch (err) {
      log.warn({ err, key }, 'im lease force release failed');
    }
  }

  async currentHolder(key: string): Promise<string | null> {
    try {
      return await this.redisFactory().get(key);
    } catch {
      return null;
    }
  }
}

export const imLeaseService = new ImLeaseService();
