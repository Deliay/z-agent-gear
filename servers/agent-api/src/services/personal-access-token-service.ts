import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { logger as rootLogger } from '../observability/logger.js';
import {
  PAT_MAX_PER_USER,
  PAT_PREFIX_HEX_LENGTH,
  PAT_SCOPES,
  PersonalAccessToken,
  derivePatStatus,
  type PatScope,
  type PatStatus,
} from '../models/personal-access-token.js';
import { workspaceService } from './workspace-service.js';

const logger = rootLogger.child({ component: 'pat' });

/** 错误文案白名单（contracts/pat.graphql 顶部声明，逐字；不新增变体）。 */
export const PAT_ERRORS = {
  workspaceRequired: 'at least one workspace is required',
  scopeRequired: 'at least one scope is required',
  expiryFuture: 'expiry must be in the future',
  notFound: 'personal access token not found',
  limitReached: 'personal access token limit reached',
  workspaceNotFound: 'workspace not found',
  invalidName: 'name must be 1-64 characters',
  invalidScope: 'invalid scope',
} as const;

/** 令牌形态：`zag_pat_1_<48hex>`（192-bit 熵，版本段便于未来轮换）。 */
export const PAT_TOKEN_PATTERN = /^zag_pat_1_[0-9a-f]{48}$/;
export const PAT_TOKEN_PREFIX = 'zag_pat_1_';

export interface PatAuth {
  patId: string;
  userId: string;
  tenantId: string;
  workspaceIds: string[];
  scopes: PatScope[];
}

export interface PatAuthFailure {
  code: 'PAT_INVALID' | 'PAT_EXPIRED' | 'PAT_REVOKED';
}

export type PatAuthResult = { ok: true; auth: PatAuth } | { ok: false; code: PatAuthFailure['code'] };

export interface CreatePatInput {
  name: string;
  workspaceIds: string[];
  scopes: PatScope[];
  expiresAt: string;
}

export interface PatView {
  id: string;
  name: string;
  tokenPrefix: string;
  workspaceIds: string[];
  scopes: PatScope[];
  status: PatStatus;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

type LeanPat = Record<string, unknown> & {
  _id: mongoose.Types.ObjectId;
  name: string;
  tokenPrefix: string;
  workspaceIds?: mongoose.Types.ObjectId[];
  scopes?: string[];
  expiresAt: Date;
  revokedAt?: Date | null;
  lastUsedAt?: Date | null;
  createdAt?: Date;
};

function iso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
  }
  return null;
}

/** 出参白名单装配：永不包含 `tokenHash` / `rawToken`。 */
export function mapPat(token: LeanPat, now: Date = new Date()): PatView {
  return {
    id: String(token._id),
    name: token.name,
    tokenPrefix: token.tokenPrefix,
    workspaceIds: (token.workspaceIds ?? []).map(String),
    scopes: (token.scopes ?? []) as PatScope[],
    status: derivePatStatus(token, now),
    expiresAt: iso(token.expiresAt) ?? '',
    revokedAt: iso(token.revokedAt),
    lastUsedAt: iso(token.lastUsedAt),
    createdAt: iso(token.createdAt) ?? '',
  };
}

export function hashPat(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export class PersonalAccessTokenService {
  /** 进程内 `lastUsedAt` 节流表（patId → 上次写库时间戳；60s 内至多一次） */
  private readonly lastUsedWrittenAt = new Map<string, number>();
  /** 节流窗口（毫秒） */
  private readonly lastUsedThrottleMs = 60_000;

  /** 签发：校验 → 生成 → 只存哈希 + 前缀 → 原文仅返回一次。 */
  async create(
    userId: string,
    tenantId: string,
    input: CreatePatInput,
  ): Promise<{ token: PatView; rawToken: string }> {
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (name.length === 0 || name.length > 64) {
      throw new Error(PAT_ERRORS.invalidName);
    }

    const scopes = Array.from(new Set(input.scopes ?? []));
    if (scopes.length === 0) throw new Error(PAT_ERRORS.scopeRequired);
    if (scopes.some((scope) => !PAT_SCOPES.includes(scope))) {
      throw new Error(PAT_ERRORS.invalidScope);
    }

    const requestedWorkspaceIds = Array.from(new Set((input.workspaceIds ?? []).map(String)));
    if (requestedWorkspaceIds.length === 0) throw new Error(PAT_ERRORS.workspaceRequired);
    const accessible = await workspaceService.accessibleWorkspaces(userId);
    const allowed = new Set(
      accessible
        .filter((entry) => String(entry.workspace.tenantId) === String(tenantId))
        .map((entry) => String(entry.workspace._id)),
    );
    for (const workspaceId of requestedWorkspaceIds) {
      if (!mongoose.isValidObjectId(workspaceId) || !allowed.has(workspaceId)) {
        throw new Error(PAT_ERRORS.workspaceNotFound);
      }
    }

    const expiresAt = new Date(input.expiresAt);
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
      throw new Error(PAT_ERRORS.expiryFuture);
    }

    const existing = await PersonalAccessToken.countDocuments({ userId, revokedAt: null });
    if (existing >= PAT_MAX_PER_USER) {
      throw new Error(PAT_ERRORS.limitReached);
    }

    const rawToken = `${PAT_TOKEN_PREFIX}${crypto.randomBytes(24).toString('hex')}`;
    const tokenHash = hashPat(rawToken);
    const tokenPrefix = `${PAT_TOKEN_PREFIX}${rawToken.slice(PAT_TOKEN_PREFIX.length, PAT_TOKEN_PREFIX.length + PAT_PREFIX_HEX_LENGTH)}…`;

    const created = await PersonalAccessToken.create({
      userId,
      tenantId,
      name,
      tokenHash,
      tokenPrefix,
      workspaceIds: requestedWorkspaceIds.map((id) => new mongoose.Types.ObjectId(id)),
      scopes,
      expiresAt,
      revokedAt: null,
      lastUsedAt: null,
    });

    const plain = (typeof created.toObject === 'function' ? created.toObject() : created) as LeanPat;
    logger.info({ patId: String(plain._id), userId }, 'personal access token created');
    return { token: mapPat(plain), rawToken };
  }

  /** 当前用户当前租户令牌列表（创建时间倒序；不含原文）。 */
  async listByUser(userId: string): Promise<PatView[]> {
    const tokens = (await PersonalAccessToken.find({ userId })
      .sort({ createdAt: -1 })
      .lean()) as unknown as LeanPat[];
    return tokens.map((token) => mapPat(token));
  }

  /** 撤销（幂等）：归属校验；已撤销返回当前态，不重复写 revokedAt。 */
  async revoke(userId: string, id: string): Promise<PatView> {
    if (!mongoose.isValidObjectId(id)) throw new Error(PAT_ERRORS.notFound);
    const token = (await PersonalAccessToken.findOne({ _id: id, userId }).lean()) as unknown as
      | LeanPat
      | null;
    if (!token) throw new Error(PAT_ERRORS.notFound);
    if (token.revokedAt) return mapPat(token);

    const updated = (await PersonalAccessToken.findOneAndUpdate(
      { _id: id, userId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
      { new: true },
    ).lean()) as unknown as LeanPat | null;
    if (!updated) {
      // 并发撤销：以当前态为准（幂等）
      const current = (await PersonalAccessToken.findOne({ _id: id, userId }).lean()) as unknown as
        | LeanPat
        | null;
      if (!current) throw new Error(PAT_ERRORS.notFound);
      return mapPat(current);
    }
    logger.info({ patId: String(updated._id), userId }, 'personal access token revoked');
    return mapPat(updated);
  }

  /**
   * 鉴权：形态前缀识别 → sha256 → `findOne({ tokenHash })`（不带 userId，属既有
   * tenant-scope 豁免面）→ revoked/expired 判定 → 节流更新 lastUsedAt。
   */
  async authenticate(rawToken: unknown): Promise<PatAuthResult> {
    if (typeof rawToken !== 'string' || !PAT_TOKEN_PATTERN.test(rawToken)) {
      return { ok: false, code: 'PAT_INVALID' };
    }
    const tokenHash = hashPat(rawToken);
    const token = (await PersonalAccessToken.findOne({ tokenHash }).lean()) as unknown as
      | LeanPat
      | null;
    if (!token) return { ok: false, code: 'PAT_INVALID' };
    if (token.revokedAt) return { ok: false, code: 'PAT_REVOKED' };
    if (new Date(token.expiresAt).getTime() <= Date.now()) return { ok: false, code: 'PAT_EXPIRED' };

    const patId = String(token._id);
    const now = Date.now();
    if (this.lastUsedWrittenAt.size > 1000) {
      const cutoff = now - this.lastUsedThrottleMs;
      for (const [key, writtenAt] of this.lastUsedWrittenAt) {
        if (writtenAt < cutoff) this.lastUsedWrittenAt.delete(key);
      }
    }
    const lastWritten = this.lastUsedWrittenAt.get(patId) ?? 0;
    if (now - lastWritten >= this.lastUsedThrottleMs) {
      this.lastUsedWrittenAt.set(patId, now);
      // 鉴权在 MCP 请求上下文之外，不挂 ALS；显式 {_id} 点查避免 tenant-scope 注入歧义
      PersonalAccessToken.updateOne({ _id: token._id }, { $set: { lastUsedAt: new Date(now) } }).catch(
        (err: unknown) => {
          logger.warn({ err, patId }, 'failed to update personal access token lastUsedAt');
        },
      );
    }

    return {
      ok: true,
      auth: {
        patId,
        userId: String(token.userId),
        tenantId: String(token.tenantId),
        workspaceIds: (token.workspaceIds ?? []).map(String),
        scopes: (token.scopes ?? []) as PatScope[],
      },
    };
  }

  /** 测试辅助：清空进程内 lastUsedAt 节流表。 */
  resetThrottle(): void {
    this.lastUsedWrittenAt.clear();
  }
}

export const personalAccessTokenService = new PersonalAccessTokenService();
