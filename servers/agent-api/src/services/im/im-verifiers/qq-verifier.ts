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
  let seed: Buffer | null = null;
  const trimmed = secret.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    seed = Buffer.from(trimmed, 'hex');
  } else {
    const b64 = Buffer.from(trimmed, 'base64');
    if (b64.length === 32) seed = b64;
  }
  if (!seed) seed = crypto.createHash('sha256').update(trimmed).digest();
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
 * QQ OpCode 13 回调地址校验响应：原样回传 challenge，并用应用 secret 派生 Ed25519 私钥签名
 * `event_ts + plain_token`。
 */
export function buildQqOpCode13Response(
  payload: Record<string, unknown>,
  botSecret: string,
): { plain_token: string; signature: string } | null {
  const d = (payload.d ?? {}) as Record<string, unknown>;
  const plainToken = typeof d.plain_token === 'string' ? d.plain_token : null;
  const eventTs = typeof d.event_ts === 'string' ? d.event_ts : null;
  if (!plainToken || !eventTs) return null;
  const privateKey = privateKeyFromSecret(botSecret);
  const signature = crypto
    .sign(null, Buffer.from(`${eventTs}${plainToken}`, 'utf8'), privateKey)
    .toString('hex');
  return { plain_token: plainToken, signature };
}
