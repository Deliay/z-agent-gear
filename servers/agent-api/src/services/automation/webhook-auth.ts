import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { decrypt, encrypt, type EncryptedData } from '../crypto.js';
import type {
  AutomationSignatureFormat,
  AutomationWebhookAuthMode,
} from '../../models/automation-trigger.js';

export const WEBHOOK_SECRET_PREFIX = 'zag_whsec_';
export const DEFAULT_HMAC_SIGNATURE_HEADER = 'X-ZAG-Signature-256';
export const DEFAULT_BEARER_SIGNATURE_HEADER = 'Authorization';
export const DEFAULT_SIGNATURE_FORMAT: AutomationSignatureFormat = 'SHA256_HEX_PREFIXED';

const HEADER_NAME_RE = /^[A-Za-z0-9-]{1,64}$/;
const RESERVED_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'expect',
  'te',
  'trailer',
  'keep-alive',
  'proxy-connection',
]);

export function generateWebhookSecret(): string {
  return `${WEBHOOK_SECRET_PREFIX}${randomBytes(32).toString('base64url')}`;
}

export function encryptWebhookSecret(secret: string): EncryptedData {
  return encrypt(secret);
}

export function decryptWebhookSecret(encrypted: EncryptedData): string {
  return decrypt(encrypted);
}

export function webhookSecretHint(secret: string): string {
  return `...${secret.slice(-4)}`;
}

export function isValidSignatureHeader(header: string): boolean {
  if (!HEADER_NAME_RE.test(header)) return false;
  return !RESERVED_HEADERS.has(header.toLowerCase());
}

export function assertValidSignatureHeader(header: string): string {
  if (!isValidSignatureHeader(header)) {
    throw new Error('invalid signature header name');
  }
  return header;
}

function safeEqualString(actual: string, expected: string): boolean {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(actual, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** HMAC-SHA256 原始字节验签（3 种格式；十六进制大小写不敏感归一 + 常量时间比较）。 */
export function verifyHmacSignature(
  rawBody: Buffer,
  secret: string,
  format: AutomationSignatureFormat,
  providedValue: string | undefined,
): boolean {
  if (typeof providedValue !== 'string' || !providedValue) return false;
  const digest = createHmac('sha256', secret).update(rawBody).digest();
  const provided = providedValue.trim();
  if (format === 'SHA256_HEX_PREFIXED') {
    if (!/^sha256=/i.test(provided)) return false;
    const actualHex = provided.slice(provided.indexOf('=') + 1).trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(actualHex)) return false;
    return safeEqualString(actualHex, digest.toString('hex'));
  }
  if (format === 'HEX') {
    const actualHex = provided.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(actualHex)) return false;
    return safeEqualString(actualHex, digest.toString('hex'));
  }
  if (format === 'BASE64') {
    const expectedBase64 = digest.toString('base64');
    return safeEqualString(provided, expectedBase64);
  }
  return false;
}

/** BEARER_TOKEN 验签：Authorization 要求 `Bearer <secret>`；自定义头原值比对。 */
export function verifyBearerToken(
  secret: string,
  headerName: string,
  providedValue: string | undefined,
): boolean {
  if (typeof providedValue !== 'string') return false;
  const trimmed = providedValue.trim();
  if (headerName.toLowerCase() === 'authorization') {
    if (!trimmed.startsWith('Bearer ')) return false;
    const token = trimmed.slice('Bearer '.length);
    return safeEqualString(token, secret);
  }
  return safeEqualString(trimmed, secret);
}

export interface WebhookAuthTriggerLike {
  authMode: AutomationWebhookAuthMode | null;
  signatureHeader: string | null;
  signatureFormat: AutomationSignatureFormat | null;
  webhookSecretEncrypted: EncryptedData | null;
}

function readHeader(
  headers: Record<string, unknown> | { get?: (name: string) => unknown },
  headerName: string,
): string | undefined {
  const lower = headerName.toLowerCase();
  const fromObject = (headers as Record<string, unknown>)[lower];
  if (typeof fromObject === 'string') return fromObject;
  if (Array.isArray(fromObject) && typeof fromObject[0] === 'string') return fromObject[0];
  const getter = (headers as { get?: (name: string) => unknown }).get;
  if (typeof getter === 'function') {
    const value = getter.call(headers, lower);
    if (typeof value === 'string') return value;
  }
  return undefined;
}

/**
 * 统一验签入口：解密密钥后按 authMode 校验（异常时安全返回 false，不向外泄露细节）。
 * 调用方对 false 统一返回 401 `{"error":"unauthorized"}`。
 */
export function verifyAutomationWebhookSignature(
  trigger: WebhookAuthTriggerLike,
  rawBody: Buffer,
  headers: Record<string, unknown> | { get?: (name: string) => unknown },
): { ok: boolean; decryptFailed?: boolean } {
  if (!trigger.webhookSecretEncrypted || !trigger.authMode) return { ok: false };
  let secret: string;
  try {
    secret = decryptWebhookSecret(trigger.webhookSecretEncrypted);
  } catch {
    return { ok: false, decryptFailed: true };
  }
  if (!secret) return { ok: false };
  const headerName =
    trigger.signatureHeader ||
    (trigger.authMode === 'BEARER_TOKEN'
      ? DEFAULT_BEARER_SIGNATURE_HEADER
      : DEFAULT_HMAC_SIGNATURE_HEADER);
  const provided = readHeader(headers, headerName);
  if (trigger.authMode === 'BEARER_TOKEN') {
    return { ok: verifyBearerToken(secret, headerName, provided) };
  }
  const format = trigger.signatureFormat ?? DEFAULT_SIGNATURE_FORMAT;
  return { ok: verifyHmacSignature(rawBody, secret, format, provided) };
}
