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
  /** 启动模式（旧 claims 缺省按 SHELL 处理）。 */
  launchMode?: 'SHELL' | 'TUI_ATTACH' | 'PTY_CLI';
  /** TUI_ATTACH 预分配 ptyId（与 ptyId 同值）。 */
  takeoverPtyId?: string;
  /** 仅 TUI_ATTACH 携带的已解析 argv（不暴露给浏览器）。 */
  command?: string[];
}

export const PTY_LAUNCH_MODES = ['SHELL', 'TUI_ATTACH', 'PTY_CLI'] as const;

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
function validateClaimsShape(parsed: Partial<PtyTokenClaims>): boolean {
  const mode = parsed.launchMode;
  if (mode !== undefined && !(PTY_LAUNCH_MODES as readonly string[]).includes(mode)) return false;
  if (parsed.takeoverPtyId !== undefined && typeof parsed.takeoverPtyId !== 'string') return false;
  if (parsed.command !== undefined) {
    if (!Array.isArray(parsed.command) || !parsed.command.every((item) => typeof item === 'string')) {
      return false;
    }
  }
  if (String(parsed.launchMode) !== 'TUI_ATTACH') {
    if (parsed.command !== undefined || parsed.takeoverPtyId !== undefined) return false;
  }
  return true;
}

export async function issuePtyToken(
  claims: PtyTokenClaims,
): Promise<IssuedPtyToken> {
  if (!validateClaimsShape(claims)) throw new Error('invalid pty token claims');
  const token = randomPtyToken();
  const ptyId = claims.ptyId || allocatePtyId(claims.sessionId);
  const payload: PtyTokenClaims = { ...claims, ptyId };
  if (payload.launchMode === 'TUI_ATTACH' && !payload.takeoverPtyId) {
    payload.takeoverPtyId = ptyId;
  }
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
    if (parsed.launchMode !== undefined && !(PTY_LAUNCH_MODES as readonly string[]).includes(parsed.launchMode)) {
      return null;
    }
    if (!validateClaimsShape(parsed)) return null;
    const claims: PtyTokenClaims = parsed as PtyTokenClaims;
    if (!claims.resourceScopeId) delete claims.resourceScopeId;
    return claims;
  } catch {
    return null;
  }
}
