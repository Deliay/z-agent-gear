import crypto from 'node:crypto';
import { pkcs7Pad, pkcs7Unpad, timingSafeEqualString, verifyTimestampWindow } from '../im-verify.js';

export interface WecomVerifyInput {
  token: string;
  encodingAesKey: string;
  msgSignature?: string;
  timestamp?: string;
  nonce?: string;
  encrypt: string;
  nowMs?: number;
}

export interface WecomVerifyResult {
  ok: boolean;
  reason?: 'IM_SIGNATURE_INVALID' | 'IM_TIMESTAMP_OUT_OF_WINDOW' | 'IM_DECRYPT_FAILED';
  message?: string;
}

export function wecomSignature(
  token: string,
  timestamp: string,
  nonce: string,
  encrypt: string,
): string {
  const joined = [token, timestamp, nonce, encrypt].sort().join('');
  return crypto.createHash('sha1').update(joined).digest('hex');
}

function aesKeyFromEncoding(encodingAesKey: string): Buffer {
  const key = Buffer.from(`${encodingAesKey}=`.slice(0, 44), 'base64');
  if (key.length !== 32) throw new Error('IM_DECRYPT_FAILED');
  return key;
}

export function decryptWecom(encrypt: string, encodingAesKey: string): string {
  const key = aesKeyFromEncoding(encodingAesKey);
  const iv = key.subarray(0, 16);
  const data = Buffer.from(encrypt, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  decipher.setAutoPadding(false);
  const padded = Buffer.concat([decipher.update(data), decipher.final()]);
  const plain = pkcs7Unpad(padded, 32);
  if (plain.length < 20) throw new Error('IM_DECRYPT_FAILED');
  const msgLength = plain.readUInt32BE(16);
  if (20 + msgLength > plain.length) throw new Error('IM_DECRYPT_FAILED');
  return plain.subarray(20, 20 + msgLength).toString('utf8');
}

export function encryptWecom(message: string, encodingAesKey: string, receiveId = ''): string {
  const key = aesKeyFromEncoding(encodingAesKey);
  const iv = key.subarray(0, 16);
  const random = crypto.randomBytes(16);
  const msg = Buffer.from(message, 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(msg.length, 0);
  const plain = pkcs7Pad(Buffer.concat([random, len, msg, Buffer.from(receiveId, 'utf8')]), 32);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(plain), cipher.final()]).toString('base64');
}

export function verifyWecomRequest(input: WecomVerifyInput): WecomVerifyResult {
  if (!input.token || !input.encodingAesKey) {
    return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  }
  if (!verifyTimestampWindow(input.timestamp, input.nowMs)) {
    return { ok: false, reason: 'IM_TIMESTAMP_OUT_OF_WINDOW' };
  }
  if (!input.msgSignature || !input.timestamp || !input.nonce || !input.encrypt) {
    return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  }
  const expected = wecomSignature(
    input.token,
    input.timestamp,
    input.nonce,
    input.encrypt,
  );
  if (!timingSafeEqualString(input.msgSignature.trim().toLowerCase(), expected)) {
    return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  }
  try {
    return { ok: true, message: decryptWecom(input.encrypt, input.encodingAesKey) };
  } catch {
    return { ok: false, reason: 'IM_DECRYPT_FAILED' };
  }
}

export function buildWecomEncryptedReply(
  message: string,
  input: { token: string; encodingAesKey: string; timestamp: string; nonce: string; receiveId?: string },
): { encrypt: string; msgSignature: string; timestamp: string; nonce: string } {
  const encrypt = encryptWecom(message, input.encodingAesKey, input.receiveId ?? '');
  const msgSignature = wecomSignature(input.token, input.timestamp, input.nonce, encrypt);
  return { encrypt, msgSignature, timestamp: input.timestamp, nonce: input.nonce };
}
