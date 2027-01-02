import crypto from 'node:crypto';
import { verifyTimestampWindow } from '../im-verify.js';

export interface QqVerifyResult {
  ok: boolean;
  reason?: 'IM_SIGNATURE_INVALID' | 'IM_TIMESTAMP_OUT_OF_WINDOW';
  payload?: Record<string, unknown>;
}

function loadPublicKey(publicKey: string): crypto.KeyObject | null {
  const trimmed = publicKey.trim();
  if (!trimmed) return null;
  try {
    if (trimmed.includes('BEGIN PUBLIC KEY')) {
      return crypto.createPublicKey(trimmed);
    }
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === 32) {
      // raw ed25519 public key -> wrap in SPKI DER prefix
      const prefix = Buffer.from('302a300506032b6570032100', 'hex');
      return crypto.createPublicKey({ key: Buffer.concat([prefix, decoded]), format: 'der', type: 'spki' });
    }
    return crypto.createPublicKey({ key: decoded, format: 'der', type: 'spki' });
  } catch {
    try {
      const hex = Buffer.from(trimmed, 'hex');
      if (hex.length === 32) {
        const prefix = Buffer.from('302a300506032b6570032100', 'hex');
        return crypto.createPublicKey({ key: Buffer.concat([prefix, hex]), format: 'der', type: 'spki' });
      }
    } catch {
      return null;
    }
    return null;
  }
}

export function verifyQqSignature(input: {
  rawBody: Buffer;
  signature?: string;
  timestamp?: string;
  publicKey: string;
  nowMs?: number;
}): QqVerifyResult {
  if (!verifyTimestampWindow(input.timestamp, input.nowMs)) {
    return { ok: false, reason: 'IM_TIMESTAMP_OUT_OF_WINDOW' };
  }
  if (!input.signature || !input.timestamp) {
    return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  }
  const key = loadPublicKey(input.publicKey);
  if (!key) return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  const message = Buffer.concat([
    Buffer.from(input.timestamp, 'utf8'),
    input.rawBody,
  ]);
  let signature: Buffer;
  try {
    signature = Buffer.from(input.signature, 'hex');
  } catch {
    return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  }
  try {
    const ok = crypto.verify(null, message, key, signature);
    if (!ok) return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
    return { ok: true };
  } catch {
    return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  }
}

function privateKeyFromSecret(secret: string): crypto.KeyObject {
  const trimmed = String(secret ?? '').trim();
  if (!trimmed) throw new Error('QQ secret is required');
  // QQ Bot API v2: UTF-8 字节循环重复至 >= 32 字节后截取前 32 字节作为 Ed25519 seed
  const bytes = Buffer.from(trimmed, 'utf8');
  const seed = Buffer.alloc(32);
  for (let i = 0; i < 32; i += 1) seed[i] = bytes[i % bytes.length];
  const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
  return crypto.createPrivateKey({ key: Buffer.concat([prefix, seed]), format: 'der', type: 'pkcs8' });
}

export function deriveQqPublicKeyFromSecret(secret: string): string {
  const priv = privateKeyFromSecret(secret);
  const pub = crypto.createPublicKey(priv);
  const der = pub.export({ format: 'der', type: 'spki' }) as Buffer;
  return Buffer.from(der.subarray(der.length - 32)).toString('base64');
}

/**
 * QQ OpCode 13 回调地址校验响应：原样回传 challenge，并用有效 App Secret（历史回退 botSecret）
 * 按 QQ Bot API v2 seed 规则派生 Ed25519 私钥签名 `event_ts + plain_token`。
 */
export function buildQqOpCode13Response(
  payload: Record<string, unknown>,
  secret: string,
): { plain_token: string; signature: string } | null {
  if (!String(secret ?? '').trim()) return null;
  const d = (payload.d ?? {}) as Record<string, unknown>;
  const plainToken = typeof d.plain_token === 'string' ? d.plain_token : null;
  const eventTs = typeof d.event_ts === 'string' ? d.event_ts : null;
  if (!plainToken || !eventTs) return null;
  const privateKey = privateKeyFromSecret(secret);
  const signature = crypto
    .sign(null, Buffer.from(`${eventTs}${plainToken}`, 'utf8'), privateKey)
    .toString('hex');
  return { plain_token: plainToken, signature };
}
