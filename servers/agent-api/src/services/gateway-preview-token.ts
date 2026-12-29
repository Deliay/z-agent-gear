import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import { buildGatewayBasePath, buildGatewayEndpoint } from './gateway-endpoint.js';

/**
 * 端口网关无状态预览令牌（Issue #891 / 提案 §3.1、§4.2、TD7）。
 *
 * - 专用 HMAC-SHA256 签名密钥：显式 `GATEWAY_PREVIEW_SECRET` 优先，否则由 `JWT_SECRET`
 *   经 SHA-256 域分离派生，绝不复签普通登录 JWT；
 * - 强校验 `typ === 'gateway-preview'` 与绑定四元组（用户/租户/工作区/控制器/网关名）；
 * - 纯无状态，不落 Mongo/Redis，多副本天然可验签。
 */

export const GATEWAY_PREVIEW_TYP = 'gateway-preview';
const PREVIEW_KEY_DOMAIN = 'zag:gateway-preview:v1';

export interface GatewayPreviewTokenClaims {
  typ: typeof GATEWAY_PREVIEW_TYP;
  sub: string;
  tenantId: string;
  workspaceId: string | null;
  controllerId: string;
  gatewayName: string;
  sessionId: string | null;
  previewNonce: string;
  iat: number;
  exp: number;
}

export interface SignGatewayPreviewInput {
  userId: string;
  tenantId: string;
  workspaceId: string | null;
  controllerId: string;
  gatewayName: string;
  sessionId?: string | null;
}

export interface VerifyGatewayPreviewExpected {
  userId: string;
  tenantId: string;
  workspaceId: string | null;
  controllerId: string;
  gatewayName: string;
}

export interface SignedGatewayPreviewToken {
  token: string;
  previewNonce: string;
  basePath: string;
  endpoint: string;
  expiresAt: string;
}

export function derivePreviewSigningKey(
  jwtSecret: string = config.jwtSecret,
  explicitSecret: string = config.gatewayPreviewSecret,
): string {
  if (explicitSecret && explicitSecret.trim() !== '') return explicitSecret;
  return crypto
    .createHmac('sha256', jwtSecret)
    .update(PREVIEW_KEY_DOMAIN)
    .digest('hex');
}

export function signGatewayPreviewToken(
  input: SignGatewayPreviewInput,
  options: {
    ttlSeconds?: number;
    jwtSecret?: string;
    explicitSecret?: string;
    publicBaseUrl?: string;
    nowMs?: number;
  } = {},
): SignedGatewayPreviewToken {
  const ttlSeconds = options.ttlSeconds ?? config.gatewayPreviewTokenTtlSeconds;
  const key = derivePreviewSigningKey(
    options.jwtSecret ?? config.jwtSecret,
    options.explicitSecret ?? config.gatewayPreviewSecret,
  );
  const nowMs = options.nowMs ?? Date.now();
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + ttlSeconds;
  const previewNonce = crypto.randomBytes(16).toString('hex');
  const publicBaseUrl = options.publicBaseUrl ?? config.publicBaseUrl;
  const basePath = buildGatewayBasePath(input.controllerId, input.gatewayName);
  const endpoint = buildGatewayEndpoint(publicBaseUrl, input.controllerId, input.gatewayName);

  const payload: GatewayPreviewTokenClaims = {
    typ: GATEWAY_PREVIEW_TYP,
    sub: input.userId,
    tenantId: input.tenantId,
    workspaceId: input.workspaceId ?? null,
    controllerId: input.controllerId,
    gatewayName: input.gatewayName,
    sessionId: input.sessionId ?? null,
    previewNonce,
    iat,
    exp,
  };

  const token = jwt.sign(payload, key, { algorithm: 'HS256', noTimestamp: true });
  return {
    token,
    previewNonce,
    basePath,
    endpoint,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

function invalid(): never {
  throw new Error('Invalid preview token');
}

export function verifyGatewayPreviewToken(
  token: string,
  expected: VerifyGatewayPreviewExpected,
  options: { jwtSecret?: string; explicitSecret?: string } = {},
): GatewayPreviewTokenClaims {
  if (typeof token !== 'string' || token.length === 0) invalid();
  const key = derivePreviewSigningKey(
    options.jwtSecret ?? config.jwtSecret,
    options.explicitSecret ?? config.gatewayPreviewSecret,
  );
  let decoded: unknown;
  try {
    decoded = jwt.verify(token, key, { algorithms: ['HS256'] });
  } catch {
    invalid();
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) invalid();
  const claims = decoded as Partial<GatewayPreviewTokenClaims>;
  if (claims.typ !== GATEWAY_PREVIEW_TYP) invalid();
  if (typeof claims.sub !== 'string' || claims.sub !== expected.userId) invalid();
  if (typeof claims.tenantId !== 'string' || claims.tenantId !== expected.tenantId) invalid();
  if (claims.workspaceId !== expected.workspaceId) invalid();
  if (typeof claims.controllerId !== 'string' || claims.controllerId !== expected.controllerId) invalid();
  if (typeof claims.gatewayName !== 'string' || claims.gatewayName !== expected.gatewayName) invalid();
  if (typeof claims.previewNonce !== 'string' || claims.previewNonce.length === 0) invalid();
  if (typeof claims.exp !== 'number') invalid();
  return claims as GatewayPreviewTokenClaims;
}
