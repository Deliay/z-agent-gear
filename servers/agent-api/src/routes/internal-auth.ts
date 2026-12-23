import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config/index.js';

/** 恒定时间字符串比较（长度不等直接拒绝；不记录凭证明文）。 */
export function timingSafeEquals(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * 服务间内部 Bearer 令牌校验：`INTERNAL_API_TOKEN` 未配置或请求头不匹配一律拒绝。
 * 只做字节长度 + 恒定时间比较，不解析/不记录 Authorization 头。
 */
export function isInternalBearerAuthorized(req: Request): boolean {
  const token = config.internalApiToken;
  if (!token) return false;
  const header = req.headers.authorization;
  if (typeof header !== 'string') return false;
  return timingSafeEquals(header, `Bearer ${token}`);
}

/** Express 内部回调鉴权中间件：失败统一 401 `{"error":"UNAUTHORIZED"}`，不进入业务。 */
export function requireInternalBearer(req: Request, res: Response, next: NextFunction): void {
  if (!isInternalBearerAuthorized(req)) {
    res.status(401).json({ error: 'UNAUTHORIZED' });
    return;
  }
  next();
}
