import { deriveQqPublicKeyFromSecret } from './im-verifiers/qq-verifier.js';

/**
 * QQ 有效密钥解析：appSecret 去空白优先；为空时只读回退历史 botSecret（去空白）。
 * 均为空返回空串（视为无有效密钥）。不缓存、不写日志。
 */
export function resolveQqSecret(
  credentials: Record<string, string> | null | undefined,
): string {
  const appSecret = String(credentials?.appSecret ?? '').trim();
  if (appSecret) return appSecret;
  const botSecret = String(credentials?.botSecret ?? '').trim();
  if (botSecret) return botSecret;
  return '';
}

/**
 * QQ 有效验签公钥：显式 publicConfig.publicKey 去空白非空时优先且不回退派生；
 * 留空时由有效密钥按 QQ Bot API v2 规则派生；均无返回空串（供 fail-closed）。
 */
export function resolveQqVerificationPublicKey(
  publicConfig: Record<string, unknown> | null | undefined,
  effectiveSecret: string,
): string {
  const explicit =
    typeof publicConfig?.publicKey === 'string' ? publicConfig.publicKey.trim() : '';
  if (explicit) return explicit;
  const secret = String(effectiveSecret ?? '').trim();
  if (!secret) return '';
  return deriveQqPublicKeyFromSecret(secret);
}
