import crypto from 'node:crypto';

export const IM_VERIFY_MAX_DIFF_MS = 5 * 60 * 1000;

export function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyTimestampWindow(
  timestamp: string | undefined,
  nowMs = Date.now(),
  maxDiffMs = IM_VERIFY_MAX_DIFF_MS,
): boolean {
  if (!timestamp || !/^\d+$/.test(timestamp.trim())) return false;
  const value = Number(timestamp.trim()) * 1000;
  if (!Number.isFinite(value)) return false;
  return Math.abs(nowMs - value) <= maxDiffMs;
}

export function sha256Hex(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function pkcs7Unpad(buffer: Buffer, blockSize: number): Buffer {
  if (buffer.length === 0) return buffer;
  const pad = buffer[buffer.length - 1];
  if (pad < 1 || pad > blockSize || pad > buffer.length) return buffer;
  return buffer.subarray(0, buffer.length - pad);
}

export function pkcs7Pad(buffer: Buffer, blockSize: number): Buffer {
  const pad = blockSize - (buffer.length % blockSize);
  const padding = Buffer.alloc(pad, pad);
  return Buffer.concat([buffer, padding]);
}
