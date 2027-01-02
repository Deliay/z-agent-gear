import { describe, it, expect } from 'vitest';
import { resolveQqSecret, resolveQqVerificationPublicKey } from './qq-secret.js';
import { deriveQqPublicKeyFromSecret } from './im-verifiers/qq-verifier.js';

describe('qq-secret', () => {
  it('resolveQqSecret: appSecret 去空白优先，空/缺失回退历史 botSecret，两者空返回空串', () => {
    expect(resolveQqSecret({ appSecret: '  app-secret  ', botSecret: 'legacy-bot' })).toBe('app-secret');
    expect(resolveQqSecret({ appSecret: '   ', botSecret: ' legacy-bot ' })).toBe('legacy-bot');
    expect(resolveQqSecret({ botSecret: 'legacy-only' })).toBe('legacy-only');
    expect(resolveQqSecret({ appSecret: 'a', botSecret: 'b' })).toBe('a');
    expect(resolveQqSecret({ appSecret: '  ', botSecret: '  ' })).toBe('');
    expect(resolveQqSecret({})).toBe('');
    expect(resolveQqSecret(null)).toBe('');
    expect(resolveQqSecret(undefined)).toBe('');
  });

  it('resolveQqVerificationPublicKey: 显式 publicKey 去空白优先且不回退派生；留空由有效密钥派生；均无返回空串', () => {
    const secret = 'qq-secret-for-derive';
    const explicit = 'explicit-public-key';
    expect(resolveQqVerificationPublicKey({ publicKey: '  explicit-public-key  ' }, secret)).toBe(explicit);
    expect(resolveQqVerificationPublicKey({ publicKey: '   ' }, secret)).toBe(deriveQqPublicKeyFromSecret(secret));
    expect(resolveQqVerificationPublicKey({}, secret)).toBe(deriveQqPublicKeyFromSecret(secret));
    expect(resolveQqVerificationPublicKey(null, secret)).toBe(deriveQqPublicKeyFromSecret(secret));
    expect(resolveQqVerificationPublicKey(undefined, secret)).toBe(deriveQqPublicKeyFromSecret(secret));
    expect(resolveQqVerificationPublicKey({}, '')).toBe('');
    expect(resolveQqVerificationPublicKey({ publicKey: '   ' }, '   ')).toBe('');
    expect(resolveQqVerificationPublicKey({ publicKey: explicit }, '')).toBe(explicit);
  });
});
