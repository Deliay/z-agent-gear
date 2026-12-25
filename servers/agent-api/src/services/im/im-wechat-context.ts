import type { Redis } from 'ioredis';
import { config } from '../../config/index.js';
import { getRedisClient } from '../../middleware/redis.js';
import { decrypt, encrypt } from '../crypto.js';

export function wechatContextTokenKey(bindingId: string): string {
  return `im:wechat:context-token:${bindingId}`;
}

export class WechatContextService {
  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  async set(bindingId: string, contextToken: string, ttlSeconds = config.imWechatContextTokenTtlSeconds): Promise<void> {
    try {
      const encrypted = encrypt(JSON.stringify({ context_token: contextToken }));
      await this.redisFactory().set(
        wechatContextTokenKey(bindingId),
        JSON.stringify(encrypted),
        'EX',
        ttlSeconds,
      );
    } catch {
      // best-effort cache; outbound will degrade to SKIPPED when missing
    }
  }

  async get(bindingId: string): Promise<string | null> {
    try {
      const raw = await this.redisFactory().get(wechatContextTokenKey(bindingId));
      if (!raw) return null;
      const encrypted = JSON.parse(raw) as { iv: string; ciphertext: string; tag: string };
      const plain = JSON.parse(decrypt(encrypted)) as { context_token?: string };
      return typeof plain.context_token === 'string' && plain.context_token ? plain.context_token : null;
    } catch {
      return null;
    }
  }

  async delete(bindingId: string): Promise<void> {
    try {
      await this.redisFactory().del(wechatContextTokenKey(bindingId));
    } catch {
      // ignore cache failures
    }
  }
}

export const wechatContextService = new WechatContextService();
