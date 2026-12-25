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

  it('QQ: verifies Ed25519 signature and builds OpCode 13 response', () => {
    const botSecret = crypto.randomBytes(32).toString('hex');
    const publicKey = deriveQqPublicKeyFromSecret(botSecret);
    const prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
    const privateKey = crypto.createPrivateKey({
      key: Buffer.concat([prefix, Buffer.from(botSecret, 'hex')]),
      format: 'der',
      type: 'pkcs8',
    });
    const rawBody = Buffer.from(JSON.stringify({ op: 0, id: 'evt-1' }));
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.sign(null, Buffer.concat([Buffer.from(timestamp), rawBody]), privateKey).toString('hex');
    expect(
      verifyQqSignature({ rawBody, signature, timestamp, publicKey }).ok,
    ).toBe(true);
    expect(verifyQqSignature({ rawBody: Buffer.from('x'), signature, timestamp, publicKey }).reason).toBe(
      'IM_SIGNATURE_INVALID',
    );
    const op13 = buildQqOpCode13Response(
      { op: 13, d: { plain_token: 'token', event_ts: '1700000000' } },
      botSecret,
    );
    expect(op13?.plain_token).toBe('token');
    expect(op13?.signature).toMatch(/^[0-9a-f]+$/);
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
