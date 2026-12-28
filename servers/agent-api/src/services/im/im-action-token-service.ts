import crypto from 'node:crypto';
import type { Redis } from 'ioredis';
import { config } from '../../config/index.js';
import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';

const log = rootLogger.child({ component: 'im-action' });

export const IM_ACTION_TOKEN_DEFAULT_TTL_SECONDS = 1800;
export const IM_ACTION_CODE_TTL_MAX_SECONDS = 1800;

const CONSUME_LUA = `
local raw = redis.call('GET', KEYS[1])
if not raw then return '__MISSING__' end
local ok, obj = pcall(cjson.decode, raw)
if not ok then redis.call('DEL', KEYS[1]); return '__INVALID__' end
if obj.bindingId ~= ARGV[1] or obj.platform ~= ARGV[2] or obj.tenantId ~= ARGV[3] or obj.userId ~= ARGV[4] then
  return '__MISMATCH__'
end
if obj.expiresAt and tonumber(obj.expiresAt) <= tonumber(ARGV[5]) then
  redis.call('DEL', KEYS[1])
  return '__EXPIRED__'
end
redis.call('DEL', KEYS[1])
return raw
`;

export type ImActionTargetKind = 'PERMISSION' | 'ELICITATION' | 'WORKFLOW_HUMAN';

export interface ImActionTokenPayload {
  v: 1;
  targetKind: ImActionTargetKind;
  interactionId?: string | null;
  workflowInstanceId?: string | null;
  nodeId?: string | null;
  action: string;
  optionId?: string | null;
  userId: string;
  tenantId: string;
  workspaceId: string;
  bindingId: string;
  exp: number;
  nonce: string;
}

export interface ImActionCodePayload {
  targetKind: ImActionTargetKind;
  interactionId?: string | null;
  workflowInstanceId?: string | null;
  nodeId?: string | null;
  userId: string;
  tenantId: string;
  workspaceId: string;
  bindingId: string;
  platform: string;
  appConnectionId?: string | null;
  actionSet: string[];
  expiresAt: number;
}

export type ActionTokenVerifyResult =
  | { ok: true; payload: ImActionTokenPayload }
  | { ok: false; reason: 'IM_ACTION_TOKEN_INVALID' | 'IM_ACTION_TOKEN_EXPIRED' };

function derivedSecret(): Buffer {
  if (config.imActionTokenSecret) return Buffer.from(config.imActionTokenSecret, 'utf8');
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      Buffer.from(config.credentialEncryptionKey, 'hex'),
      Buffer.from('zag-im-action-token'),
      Buffer.from('v1'),
      32,
    ),
  );
}

function sign(data: string): string {
  return crypto.createHmac('sha256', derivedSecret()).update(data).digest('base64url');
}

function randomCode(length = 10): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

export function actionCodeKey(code: string): string {
  return `im:action:code:${code}`;
}

export class ImActionTokenService {
  constructor(private readonly redisFactory: () => Redis = () => getRedisClient()) {}

  signToken(
    input: Omit<ImActionTokenPayload, 'v' | 'exp' | 'nonce'> & { ttlSeconds?: number; maxExpiresAt?: Date | null },
  ): { token: string; expiresAt: string } {
    const nowSec = Math.floor(Date.now() / 1000);
    const requested = input.ttlSeconds ?? IM_ACTION_TOKEN_DEFAULT_TTL_SECONDS;
    let exp = nowSec + Math.max(1, Math.min(requested, 86_400));
    if (input.maxExpiresAt) {
      const maxSec = Math.floor(input.maxExpiresAt.getTime() / 1000) - 1;
      exp = Math.min(exp, maxSec);
    }
    const payload: ImActionTokenPayload = {
      v: 1,
      targetKind: input.targetKind,
      interactionId: input.interactionId ?? null,
      workflowInstanceId: input.workflowInstanceId ?? null,
      nodeId: input.nodeId ?? null,
      action: input.action,
      optionId: input.optionId ?? null,
      userId: input.userId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      bindingId: input.bindingId,
      exp,
      nonce: crypto.randomBytes(8).toString('base64url'),
    };
    const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const token = `${body}.${sign(body)}`;
    return { token, expiresAt: new Date(exp * 1000).toISOString() };
  }

  verifyToken(token: string): ActionTokenVerifyResult {
    if (!token || typeof token !== 'string') {
      return { ok: false, reason: 'IM_ACTION_TOKEN_INVALID' };
    }
    const [body, signature] = token.split('.');
    if (!body || !signature) return { ok: false, reason: 'IM_ACTION_TOKEN_INVALID' };
    const expected = sign(body);
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, reason: 'IM_ACTION_TOKEN_INVALID' };
    }
    let payload: ImActionTokenPayload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ImActionTokenPayload;
    } catch {
      return { ok: false, reason: 'IM_ACTION_TOKEN_INVALID' };
    }
    if (
      payload?.v !== 1 ||
      !payload.targetKind ||
      !payload.action ||
      !payload.userId ||
      !payload.tenantId ||
      !payload.workspaceId ||
      !payload.bindingId ||
      typeof payload.exp !== 'number'
    ) {
      return { ok: false, reason: 'IM_ACTION_TOKEN_INVALID' };
    }
    if (payload.exp <= Math.floor(Date.now() / 1000)) {
      return { ok: false, reason: 'IM_ACTION_TOKEN_EXPIRED' };
    }
    return { ok: true, payload };
  }

  async issueCode(
    input: Omit<ImActionCodePayload, 'expiresAt'> & { ttlSeconds: number },
  ): Promise<{ code: string; expiresAt: string }> {
    const ttl = Math.max(1, Math.min(Math.floor(input.ttlSeconds), 86_400));
    const expiresAtMs = Date.now() + ttl * 1000;
    const code = randomCode(10);
    const payload: ImActionCodePayload = {
      targetKind: input.targetKind,
      interactionId: input.interactionId ?? null,
      workflowInstanceId: input.workflowInstanceId ?? null,
      nodeId: input.nodeId ?? null,
      userId: input.userId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      bindingId: input.bindingId,
      platform: input.platform,
      appConnectionId: input.appConnectionId ?? null,
      actionSet: input.actionSet,
      expiresAt: expiresAtMs,
    };
    await this.redisFactory().set(actionCodeKey(code), JSON.stringify(payload), 'EX', ttl);
    return { code, expiresAt: new Date(expiresAtMs).toISOString() };
  }

  async inspectCode(
    code: string,
  ): Promise<
    | { ok: true; payload: ImActionCodePayload }
    | { ok: false; reason: 'invalid' | 'expired' }
  > {
    const normalized = String(code ?? '').trim().toUpperCase();
    if (!normalized) return { ok: false, reason: 'invalid' };
    try {
      const raw = await this.redisFactory().get(actionCodeKey(normalized));
      if (!raw) return { ok: false, reason: 'invalid' };
      const payload = JSON.parse(raw) as ImActionCodePayload;
      if (payload.expiresAt && payload.expiresAt <= Date.now()) {
        await this.redisFactory().del(actionCodeKey(normalized)).catch(() => undefined);
        return { ok: false, reason: 'expired' };
      }
      return { ok: true, payload };
    } catch (err) {
      log.warn({ err }, 'im action code inspect failed');
      return { ok: false, reason: 'invalid' };
    }
  }

  async peekCode(code: string): Promise<ImActionCodePayload | null> {
    const inspected = await this.inspectCode(code);
    return inspected.ok ? inspected.payload : null;
  }

  async consumeCode(
    code: string,
    expected: { bindingId: string; platform: string; tenantId: string; userId: string },
  ): Promise<
    | { ok: true; payload: ImActionCodePayload }
    | { ok: false; reason: 'invalid' | 'expired' | 'mismatch' }
  > {
    const normalized = String(code ?? '').trim().toUpperCase();
    if (!normalized) return { ok: false, reason: 'invalid' };
    try {
      const result = String(
        await this.redisFactory().eval(
          CONSUME_LUA,
          1,
          actionCodeKey(normalized),
          expected.bindingId,
          expected.platform,
          expected.tenantId,
          expected.userId,
          String(Date.now()),
        ),
      );
      if (result === '__MISSING__' || result === '__INVALID__') return { ok: false, reason: 'invalid' };
      if (result === '__MISMATCH__') return { ok: false, reason: 'mismatch' };
      if (result === '__EXPIRED__') return { ok: false, reason: 'expired' };
      const payload = JSON.parse(result) as ImActionCodePayload;
      return { ok: true, payload };
    } catch (err) {
      log.warn({ err }, 'im action code consume failed');
      return { ok: false, reason: 'invalid' };
    }
  }
}

export const imActionTokenService = new ImActionTokenService();
