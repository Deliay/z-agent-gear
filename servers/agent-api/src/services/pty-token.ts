import crypto from 'node:crypto';
import { getRedisClient } from '../middleware/redis.js';
import { logger as rootLogger } from '../observability/logger.js';

/** 交互式 PTY 一次性令牌 TTL（提案 §4.2 冻结值）。 */
export const PTY_TOKEN_TTL_SECONDS = 60;

const PTY_TOKEN_PREFIX = 'pty:token:';

export interface PtyTokenClaims {
  userId: string;
  tenantId: string;
  workspaceId: string;
  sessionId: string;
  controllerId: string;
  /** 服务端锁定目录：`worktreePath ?? cwd`（客户端无目录选择权）。 */
  cwd: string;
  /** 平台预分配 PTY 标识：`{sessionId}:{uuid}`（一连接一令牌一 ptyId）。 */
  ptyId: string;
  /** 资源进程域（仅 ACTIVE && controller 匹配双门控满足时签发；旧 claims 可缺失）。 */
  resourceScopeId?: string;
}

export interface IssuedPtyToken {
  token: string;
  ptyId: string;
  /** ISO 8601（now + 60s）。 */
  expiresAt: string;
}

const logger = rootLogger.child({ component: 'pty-token' });

export function ptyTokenKey(token: string): string {
  return `${PTY_TOKEN_PREFIX}${token}`;
}

/** 生成不可猜的一次性令牌体（128bit+，令牌体即 jti，不引 JWT）。 */
export function randomPtyToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/** 平台预分配 PTY 标识（`{sessionId}:{uuid}`）。 */
export function allocatePtyId(sessionId: string): string {
  return `${sessionId}:${crypto.randomUUID()}`;
}

/**
 * 签发一次性 PTY 接入令牌（`SET ... EX 60`）；消费方 controller-api 以 `GETDEL` 一次性消费。
 * 审计仅记录元数据，令牌值不入日志。
 */
export async function issuePtyToken(
  claims: PtyTokenClaims,
): Promise<IssuedPtyToken> {
  const token = randomPtyToken();
  const ptyId = claims.ptyId || allocatePtyId(claims.sessionId);
  const payload: PtyTokenClaims = { ...claims, ptyId };
  const expiresAt = new Date(Date.now() + PTY_TOKEN_TTL_SECONDS * 1000).toISOString();

  await getRedisClient().set(
    ptyTokenKey(token),
    JSON.stringify(payload),
    'EX',
    PTY_TOKEN_TTL_SECONDS,
  );

  logger.info(
    {
      component: 'audit',
      action: 'session.pty-token.issue',
      userId: payload.userId,
      tenantId: payload.tenantId,
      workspaceId: payload.workspaceId,
      sessionId: payload.sessionId,
      controllerId: payload.controllerId,
      cwd: payload.cwd,
      ptyId,
    },
    'session pty token issued',
  );

  return { token, ptyId, expiresAt };
}

/** `GETDEL` 一次性消费令牌；不存在/过期/已消费/损坏统一返回 null。 */
export async function consumePtyToken(token: string): Promise<PtyTokenClaims | null> {
  if (!token) return null;
  const raw = await getRedisClient().getdel(ptyTokenKey(token));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PtyTokenClaims>;
    if (
      typeof parsed.userId !== 'string' ||
      typeof parsed.tenantId !== 'string' ||
      typeof parsed.workspaceId !== 'string' ||
      typeof parsed.sessionId !== 'string' ||
      typeof parsed.controllerId !== 'string' ||
      typeof parsed.cwd !== 'string' ||
      typeof parsed.ptyId !== 'string' ||
      (parsed.resourceScopeId !== undefined &&
        parsed.resourceScopeId !== null &&
        typeof parsed.resourceScopeId !== 'string')
    ) {
      return null;
    }
    const claims: PtyTokenClaims = parsed as PtyTokenClaims;
    if (!claims.resourceScopeId) delete claims.resourceScopeId;
    return claims;
  } catch {
    return null;
  }
}
