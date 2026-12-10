import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

/**
 * 个人访问令牌作用域（GraphQL `PatScope` 同源枚举）。
 *
 * 细粒度授权单位；产品面收敛为「查看」（SESSIONS_READ + WORKFLOWS_READ）与
 * 「调度」（全部 5 个）两档预设。`list_workspaces` 无 scope 门控。
 */
export const PAT_SCOPES = [
  'SESSIONS_READ',
  'SESSIONS_WRITE',
  'WORKFLOWS_READ',
  'WORKFLOWS_TRIGGER',
  'WORKGROUPS_DISPATCH',
] as const;
export type PatScope = (typeof PAT_SCOPES)[number];

export const PAT_STATUSES = ['ACTIVE', 'EXPIRED', 'REVOKED'] as const;
export type PatStatus = (typeof PAT_STATUSES)[number];

/** 每用户 / 每租户未撤销令牌上限（D9）。 */
export const PAT_MAX_PER_USER = 20;

/** 令牌可读前缀长度（`zag_pat_1_` + 前 8 位 hex + `…`）。 */
export const PAT_PREFIX_HEX_LENGTH = 8;

const personalAccessTokenSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    name: { type: String, required: true, minlength: 1, maxlength: 64 },
    // 原文零外泄：仅存 SHA-256 hex，unique 索引作为鉴权点查主键
    tokenHash: { type: String, required: true, unique: true },
    tokenPrefix: { type: String, required: true },
    // 显式 allowlist（非空）；不设「空 = 全部」语义，故不挂 workspace-scope 插件
    workspaceIds: {
      type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Workspace' }],
      default: undefined,
      validate: {
        validator: (value: unknown[]) => Array.isArray(value) && value.length > 0,
        message: 'at least one workspace is required',
      },
    },
    scopes: {
      type: [{ type: String, enum: PAT_SCOPES }],
      default: undefined,
      validate: {
        validator: (value: unknown[]) => Array.isArray(value) && value.length > 0,
        message: 'at least one scope is required',
      },
    },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    lastUsedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// 索引声明与迁移 037 常量逐字一致（生产 autoIndex=false，迁移用 ensureIndex 幂等兜底）
personalAccessTokenSchema.index(
  { tokenHash: 1 },
  { unique: true, name: 'pat_token_hash_unique' },
);
personalAccessTokenSchema.index({ userId: 1, createdAt: -1 }, { name: 'pat_user_created' });
personalAccessTokenSchema.index({ tenantId: 1 }, { name: 'pat_tenant' });

applyTenantScope(personalAccessTokenSchema);

export const PersonalAccessToken = mongoose.model(
  'PersonalAccessToken',
  personalAccessTokenSchema,
);
export type IPersonalAccessToken = mongoose.InferSchemaType<typeof personalAccessTokenSchema>;

/**
 * 状态派生：`REVOKED`（revokedAt 非空）> `EXPIRED`（expiresAt <= now）> `ACTIVE`。
 * 无状态字段、无状态机迁移（避免 CAS 面）。
 */
export function derivePatStatus(
  token: { revokedAt?: Date | null; expiresAt?: Date | string | null },
  now: Date = new Date(),
): PatStatus {
  if (token.revokedAt) return 'REVOKED';
  const expiresAt = token.expiresAt instanceof Date ? token.expiresAt : new Date(token.expiresAt ?? 0);
  if (!Number.isNaN(expiresAt.getTime()) && expiresAt.getTime() <= now.getTime()) return 'EXPIRED';
  return 'ACTIVE';
}
