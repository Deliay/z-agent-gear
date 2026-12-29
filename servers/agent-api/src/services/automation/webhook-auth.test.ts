import { describe, it, expect } from 'vitest';
import {
  DEFAULT_HMAC_SIGNATURE_HEADER,
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
  isValidSignatureHeader,
  verifyAutomationWebhookSignature,
  verifyBearerToken,
  verifyHmacSignature,
  webhookSecretHint,
} from './webhook-auth.js';

describe('webhook-auth 密钥与原始字节验签', () => {
  const secret = 'zag_whsec_test_secret_value_a9f2';

  it('生成高熵前缀密钥、AES-256-GCM 加解密与末 4 位 hint', () => {
    const generated = generateWebhookSecret();
    expect(generated.startsWith('zag_whsec_')).toBe(true);
    const encrypted = encryptWebhookSecret(generated);
    expect(encrypted.ciphertext).not.toContain(generated);
    expect(decryptWebhookSecret(encrypted)).toBe(generated);
    expect(webhookSecretHint(generated)).toContain(generated.slice(-4));
  });

  it('signatureHeader 白名单与保留头拒绝', () => {
    expect(isValidSignatureHeader('X-ZAG-Signature-256')).toBe(true);
    expect(isValidSignatureHeader('Linear-Signature')).toBe(true);
    expect(isValidSignatureHeader('Host')).toBe(false);
    expect(isValidSignatureHeader('Content-Length')).toBe(false);
    expect(isValidSignatureHeader('Bad Header!')).toBe(false);
  });

  it('HMAC_SHA256 三种格式（原始字节敏感、hex 大小写不敏感）', async () => {
    const { createHmac } = await import('node:crypto');
    const body = Buffer.from('{\n  "id": 42  \n}', 'utf8');
    const digest = createHmac('sha256', secret).update(body).digest();
    const hex = digest.toString('hex');
    expect(verifyHmacSignature(body, secret, 'SHA256_HEX_PREFIXED', `sha256=${hex.toUpperCase()}`)).toBe(true);
    expect(verifyHmacSignature(body, secret, 'HEX', hex.toUpperCase())).toBe(true);
    expect(verifyHmacSignature(body, secret, 'BASE64', digest.toString('base64'))).toBe(true);
    const tampered = Buffer.from('{\n  "id": 42 \n}', 'utf8');
    expect(verifyHmacSignature(tampered, secret, 'SHA256_HEX_PREFIXED', `sha256=${hex}`)).toBe(false);
  });

  it('BEARER_TOKEN 标准 Authorization 与自定义 X-Gitlab-Token', () => {
    expect(verifyBearerToken(secret, 'Authorization', `Bearer ${secret}`)).toBe(true);
    expect(verifyBearerToken(secret, 'Authorization', secret)).toBe(false);
    expect(verifyBearerToken(secret, 'Authorization', `bearer ${secret}`)).toBe(false);
    expect(verifyBearerToken(secret, 'X-Gitlab-Token', secret)).toBe(true);
    expect(verifyBearerToken(secret, 'X-Gitlab-Token', 'wrong')).toBe(false);
  });

  it('统一验签入口：不存在/解密失败/错误签名统一 false', async () => {
    const encrypted = encryptWebhookSecret(secret);
    const body = Buffer.from('{}', 'utf8');
    const { createHmac } = await import('node:crypto');
    const sig = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    const ok = verifyAutomationWebhookSignature(
      {
        authMode: 'HMAC_SHA256',
        signatureHeader: DEFAULT_HMAC_SIGNATURE_HEADER,
        signatureFormat: 'SHA256_HEX_PREFIXED',
        webhookSecretEncrypted: encrypted,
      },
      body,
      { [DEFAULT_HMAC_SIGNATURE_HEADER.toLowerCase()]: sig },
    );
    expect(ok.ok).toBe(true);
    const bad = verifyAutomationWebhookSignature(
      {
        authMode: 'HMAC_SHA256',
        signatureHeader: DEFAULT_HMAC_SIGNATURE_HEADER,
        signatureFormat: 'SHA256_HEX_PREFIXED',
        webhookSecretEncrypted: encrypted,
      },
      body,
      { [DEFAULT_HMAC_SIGNATURE_HEADER.toLowerCase()]: 'sha256=deadbeef' },
    );
    expect(bad.ok).toBe(false);
  });
});
