import type { Request, Response } from 'express';
import { personalAccessTokenService } from '../personal-access-token-service.js';
import { auditAuthFailure } from './audit.js';
import type { ControlPlaneAuth } from './types.js';

/**
 * 仅从 `Authorization: Bearer` 提取令牌：不接受 query / cookie 传递（防日志与 Referer 泄漏）。
 * 非 `Bearer ` 前缀（含登录 JWT 的 Bearer）统一交给 PAT 校验器按形态拒绝。
 */
export function extractBearerToken(req: Request): string {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return '';
  return header.slice('Bearer '.length).trim();
}

/**
 * 控制面 Bearer PAT 鉴权。失败直接写 401 `{error,code}` 并返回 null；
 * 成功返回 `ControlPlaneAuth`（不含令牌原文）。
 */
export async function authenticateControlPlane(
  req: Request,
  res: Response,
): Promise<ControlPlaneAuth | null> {
  const rawToken = extractBearerToken(req);
  const result = await personalAccessTokenService.authenticate(rawToken);
  if (!result.ok) {
    auditAuthFailure(result.code);
    res.status(401).json({ error: 'unauthorized', code: result.code });
    return null;
  }
  return result.auth;
}
