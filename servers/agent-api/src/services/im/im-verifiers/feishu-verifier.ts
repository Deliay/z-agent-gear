import crypto from 'node:crypto';
import {
  pkcs7Unpad,
  sha256Hex,
  timingSafeEqualString,
  verifyTimestampWindow,
} from '../im-verify.js';

export interface FeishuVerifyResult {
  ok: boolean;
  reason?: 'IM_SIGNATURE_INVALID' | 'IM_TIMESTAMP_OUT_OF_WINDOW' | 'IM_DECRYPT_FAILED';
  payload?: Record<string, unknown>;
}

export interface FeishuVerifyInput {
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
  verificationToken: string;
  encryptKey?: string;
  nowMs?: number;
}

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function decryptFeishu(encrypted: string, encryptKey: string): Record<string, unknown> {
  let key: Buffer;
  try {
    key = Buffer.from(encryptKey, 'base64');
  } catch {
    throw new Error('IM_DECRYPT_FAILED');
  }
  if (key.length !== 32) {
    key = crypto.createHash('sha256').update(encryptKey).digest();
  }
  const buf = Buffer.from(encrypted, 'base64');
  if (buf.length <= 16) throw new Error('IM_DECRYPT_FAILED');
  const iv = buf.subarray(0, 16);
  const data = buf.subarray(16);
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  try {
    const plain = Buffer.concat([decipher.update(data), decipher.final()]);
    return JSON.parse(plain.toString('utf8')) as Record<string, unknown>;
  } catch {
    // fallback: some mocks produce padded plaintext without auto padding
    try {
      const decipherNoPad = crypto.createDecipheriv('aes-256-cbc', key, iv);
      decipherNoPad.setAutoPadding(false);
      const plain = pkcs7Unpad(
        Buffer.concat([decipherNoPad.update(data), decipherNoPad.final()]),
        16,
      );
      return JSON.parse(plain.toString('utf8')) as Record<string, unknown>;
    } catch {
      throw new Error('IM_DECRYPT_FAILED');
    }
  }
}

export function verifyFeishuRequest(input: FeishuVerifyInput): FeishuVerifyResult {
  if (!input.verificationToken || !input.verificationToken.trim()) {
    return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  }
  const headers = input.headers;
  const timestamp = headerValue(headers, 'x-lark-request-timestamp');
  const nonce = headerValue(headers, 'x-lark-request-nonce');
  const signature = headerValue(headers, 'x-lark-signature');

  if (!verifyTimestampWindow(timestamp, input.nowMs)) {
    return { ok: false, reason: 'IM_TIMESTAMP_OUT_OF_WINDOW' };
  }
  if (input.encryptKey) {
    if (!timestamp || !nonce || !signature) {
      return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
    }
    const expected = sha256Hex(
      `${timestamp}${nonce}${input.encryptKey}${input.rawBody.toString('utf8')}`,
    );
    if (!timingSafeEqualString(signature.trim().toLowerCase(), expected)) {
      return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
    }
  }

  let payload: Record<string, unknown> = {};
  try {
    const outer = JSON.parse(input.rawBody.toString('utf8')) as Record<string, unknown>;
    if (typeof outer.encrypt === 'string') {
      if (!input.encryptKey) return { ok: false, reason: 'IM_DECRYPT_FAILED' };
      payload = decryptFeishu(outer.encrypt, input.encryptKey);
    } else {
      payload = outer;
    }
  } catch (err) {
    if ((err as Error).message === 'IM_DECRYPT_FAILED') {
      return { ok: false, reason: 'IM_DECRYPT_FAILED' };
    }
    return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  }

  const token = payload.token ?? payload.header;
  if (input.verificationToken) {
    let tokenValue: unknown;
    if (typeof token === 'string') {
      tokenValue = token;
    } else if (token && typeof token === 'object') {
      const headerToken = (token as Record<string, unknown>).token;
      tokenValue = headerToken;
    }
    if (typeof tokenValue !== 'string' || !timingSafeEqualString(tokenValue, input.verificationToken)) {
      return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
    }
  }
  return { ok: true, payload };
}
