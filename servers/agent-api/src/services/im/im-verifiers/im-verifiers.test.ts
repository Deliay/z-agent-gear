import crypto from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  verifySlackSignature,
  parseSlackPayload,
} from './slack-verifier.js';
import { verifyFeishuRequest } from './feishu-verifier.js';
import {
  buildQqOpCode13Response,
  deriveQqPublicKeyFromSecret,
  verifyQqSignature,
} from './qq-verifier.js';
import {
  buildWecomEncryptedReply,
  decryptWecom,
  verifyWecomRequest,
  wecomSignature,
} from './wecom-verifier.js';

describe('IM verifiers', () => {
  it('Slack: verifies v0 HMAC over raw bytes and time window', () => {
    const secret = 'slack-signing-secret';
    const body = Buffer.from(JSON.stringify({ type: 'event_callback' }));
    const ts = String(Math.floor(Date.now() / 1000));
    const sig =
      'v0=' +
      crypto.createHmac('sha256', secret).update(`v0:${ts}:${body.toString('utf8')}`).digest('hex');
    expect(verifySlackSignature({ rawBody: body, signature: sig, timestamp: ts, signingSecret: secret }).ok).toBe(true);
    expect(
      verifySlackSignature({ rawBody: Buffer.from('tampered'), signature: sig, timestamp: ts, signingSecret: secret }).reason,
    ).toBe('IM_SIGNATURE_INVALID');
    const oldTs = String(Math.floor(Date.now() / 1000) - 600);
    const oldSig = 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${oldTs}:${body.toString('utf8')}`).digest('hex');
    expect(verifySlackSignature({ rawBody: body, signature: oldSig, timestamp: oldTs, signingSecret: secret }).reason).toBe(
      'IM_TIMESTAMP_OUT_OF_WINDOW',
    );
    expect(parseSlackPayload(body).type).toBe('event_callback');
    // fail-closed：签名密钥缺失/为空一律拒绝（禁止空 key HMAC）
    expect(verifySlackSignature({ rawBody: body, signature: sig, timestamp: ts, signingSecret: '' }).ok).toBe(false);
  });

  it('Feishu: fail-closed when verificationToken missing', () => {
    const result = verifyFeishuRequest({
      rawBody: Buffer.from(JSON.stringify({ token: 'placeholder', type: 'url_verification', challenge: 'x' })),
      headers: {
        'x-lark-request-timestamp': String(Math.floor(Date.now() / 1000)),
        'x-lark-request-nonce': 'n',
      },
      verificationToken: '',
    });
    expect(result.ok).toBe(false);
  });

  it('Feishu: verifies token/signature and decrypts encrypted payload', () => {
    const token = 'verify-token';
    const encryptKey = crypto.randomBytes(32).toString('base64').slice(0, 43);
    const key = Buffer.from(`${encryptKey}=`, 'base64');
    const plain = JSON.stringify({ token, challenge: 'abc', type: 'url_verification' });
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
    const encrypted = Buffer.concat([iv, cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]).toString('base64');
    const rawBody = Buffer.from(JSON.stringify({ encrypt: encrypted }));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = 'nonce-1';
    const signature = crypto
      .createHash('sha256')
      .update(`${timestamp}${nonce}${encryptKey}${rawBody.toString('utf8')}`)
      .digest('hex');
    const result = verifyFeishuRequest({
      rawBody,
      headers: {
        'x-lark-request-timestamp': timestamp,
        'x-lark-request-nonce': nonce,
        'x-lark-signature': signature,
      },
      verificationToken: token,
      encryptKey,
    });
    expect(result.ok).toBe(true);
    expect(result.payload?.challenge).toBe('abc');
    expect(
      verifyFeishuRequest({
        rawBody,
        headers: {
          'x-lark-request-timestamp': timestamp,
          'x-lark-request-nonce': nonce,
          'x-lark-signature': 'bad',
        },
        verificationToken: token,
        encryptKey,
      }).reason,
    ).toBe('IM_SIGNATURE_INVALID');
  });

  it('QQ: Ed25519 seed 按 QQ Bot API v2 规范（UTF-8 字节循环至 32 字节）派生并验签', () => {
    const qqV2PrivateKey = (secret: string) => {
      const bytes = Buffer.from(secret.trim(), 'utf8');
      const seed = Buffer.alloc(32);
      for (let i = 0; i < 32; i += 1) seed[i] = bytes[i % bytes.length];
      const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
      return crypto.createPrivateKey({
        key: Buffer.concat([prefix, seed]),
        format: 'der',
        type: 'pkcs8',
      });
    };
    const qqV2PublicKeyRaw = (secret: string) => {
      const pub = crypto.createPublicKey(qqV2PrivateKey(secret));
      const der = pub.export({ format: 'der', type: 'spki' }) as Buffer;
      return Buffer.from(der.subarray(der.length - 32)).toString('base64');
    };
    const signWith = (secret: string, rawBody: Buffer, timestamp: string) =>
      crypto
        .sign(
          null,
          Buffer.concat([Buffer.from(timestamp, 'utf8'), rawBody]),
          qqV2PrivateKey(secret),
        )
        .toString('hex');

    // 短密钥循环填充、>=32 字节截断、非 ASCII UTF-8 多字节确定性
    expect(Buffer.from('abcabcabcabcabcabcabcabcabcabcab', 'utf8').length).toBe(32);
    const vectors = [
      'abc',
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      '密钥-🚀-secret',
      'a'.repeat(40),
    ];
    for (const secret of vectors) {
      expect(deriveQqPublicKeyFromSecret(secret)).toBe(qqV2PublicKeyRaw(secret));
      expect(deriveQqPublicKeyFromSecret(secret)).toBe(deriveQqPublicKeyFromSecret(secret));
      const publicKey = deriveQqPublicKeyFromSecret(secret);
      const rawBody = Buffer.from(JSON.stringify({ op: 0, id: `evt-${secret}` }));
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = signWith(secret, rawBody, timestamp);
      expect(verifyQqSignature({ rawBody, signature, timestamp, publicKey }).ok).toBe(true);
      expect(verifyQqSignature({ rawBody: Buffer.from('x'), signature, timestamp, publicKey }).reason).toBe(
        'IM_SIGNATURE_INVALID',
      );
    }

    // 旧算法（hex 解码 / base64 解码 / SHA-256 seed）不再互通
    const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
    const oldKeys = [
      crypto.createPrivateKey({
        key: Buffer.concat([prefix, Buffer.from('ab'.repeat(32), 'hex')]),
        format: 'der',
        type: 'pkcs8',
      }),
      crypto.createPrivateKey({
        key: Buffer.concat([prefix, Buffer.from(crypto.randomBytes(32).toString('base64'), 'base64')]),
        format: 'der',
        type: 'pkcs8',
      }),
      crypto.createPrivateKey({
        key: Buffer.concat([prefix, crypto.createHash('sha256').update('legacy-secret').digest()]),
        format: 'der',
        type: 'pkcs8',
      }),
    ];
    const oldSecrets = ['ab'.repeat(32), crypto.randomBytes(32).toString('base64'), 'legacy-secret'];
    for (let i = 0; i < oldKeys.length; i += 1) {
      const rawBody = Buffer.from(JSON.stringify({ op: 0, id: 'old-alg' }));
      const timestamp = String(Math.floor(Date.now() / 1000));
      const oldSignature = crypto
        .sign(null, Buffer.concat([Buffer.from(timestamp, 'utf8'), rawBody]), oldKeys[i])
        .toString('hex');
      expect(
        verifyQqSignature({
          rawBody,
          signature: oldSignature,
          timestamp,
          publicKey: deriveQqPublicKeyFromSecret(oldSecrets[i]),
        }).reason,
      ).toBe('IM_SIGNATURE_INVALID');
    }

    // OpCode 13 响应签名可用派生公钥验签；缺字段/空密钥返回 null
    const op13 = buildQqOpCode13Response(
      { op: 13, d: { plain_token: 'token', event_ts: '1700000000' } },
      'abc',
    );
    expect(op13?.plain_token).toBe('token');
    expect(op13?.signature).toMatch(/^[0-9a-f]+$/);
    const op13PublicKey = crypto.createPublicKey({
      key: Buffer.concat([
        Buffer.from('302a300506032b6570032100', 'hex'),
        Buffer.from(qqV2PublicKeyRaw('abc'), 'base64'),
      ]),
      format: 'der',
      type: 'spki',
    });
    expect(
      crypto.verify(
        null,
        Buffer.from('1700000000token', 'utf8'),
        op13PublicKey,
        Buffer.from(op13!.signature, 'hex'),
      ),
    ).toBe(true);
    expect(buildQqOpCode13Response({ op: 13, d: { plain_token: 'token' } }, 'abc')).toBeNull();
    expect(buildQqOpCode13Response({ op: 13, d: { plain_token: 'token', event_ts: '1' } }, '   ')).toBeNull();
    expect(buildQqOpCode13Response({ op: 13, d: {} }, '')).toBeNull();

    // 空白密钥派生抛错，不产生空 seed
    expect(() => deriveQqPublicKeyFromSecret('')).toThrow();
    expect(() => deriveQqPublicKeyFromSecret('   ')).toThrow();

    // 超窗/缺签名失败关闭
    const rawBody = Buffer.from(JSON.stringify({ op: 0, id: 'evt-window' }));
    const now = Date.now();
    const oldTs = String(Math.floor(now / 1000) - 600);
    const publicKey = deriveQqPublicKeyFromSecret('abc');
    const oldSignature = signWith('abc', rawBody, oldTs);
    expect(
      verifyQqSignature({ rawBody, signature: oldSignature, timestamp: oldTs, publicKey, nowMs: now }).reason,
    ).toBe('IM_TIMESTAMP_OUT_OF_WINDOW');
    expect(verifyQqSignature({ rawBody, publicKey }).reason).toBe('IM_TIMESTAMP_OUT_OF_WINDOW');
    expect(
      verifyQqSignature({
        rawBody,
        signature: signWith('abc', rawBody, String(Math.floor(now / 1000))),
        timestamp: String(Math.floor(now / 1000)),
        publicKey,
      }).ok,
    ).toBe(true);
  });

  it('WeCom: WXBizMsgCrypt SHA-1 signature, AES decrypt, echostr and encrypted reply', () => {
    const token = 'wecom-token';
    const encodingAesKey = crypto.randomBytes(32).toString('base64').slice(0, 43);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = 'nonce';
    const encrypted = buildWecomEncryptedReply('<xml><Content><![CDATA[hi]]></Content></xml>', {
      token,
      encodingAesKey,
      timestamp,
      nonce,
      receiveId: 'corp-1',
    });
    expect(decryptWecom(encrypted.encrypt, encodingAesKey)).toContain('hi');
    const signature = wecomSignature(token, timestamp, nonce, encrypted.encrypt);
    expect(signature).toBe(encrypted.msgSignature);
    const result = verifyWecomRequest({
      token,
      encodingAesKey,
      msgSignature: signature,
      timestamp,
      nonce,
      encrypt: encrypted.encrypt,
    });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('hi');
    expect(
      verifyWecomRequest({
        token: '',
        encodingAesKey,
        msgSignature: signature,
        timestamp,
        nonce,
        encrypt: encrypted.encrypt,
      }).ok,
    ).toBe(false);
    expect(
      verifyWecomRequest({
        token,
        encodingAesKey,
        msgSignature: 'bad',
        timestamp,
        nonce,
        encrypt: encrypted.encrypt,
      }).reason,
    ).toBe('IM_SIGNATURE_INVALID');
  });
});
