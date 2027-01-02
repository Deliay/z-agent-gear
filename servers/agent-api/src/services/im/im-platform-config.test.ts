import { describe, it, expect } from 'vitest';
import {
  assertPlatformCapability,
  assertPlatformMode,
  assertRequiredCredentials,
  buildCallbackEndpoints,
  getPlatformCapabilities,
  isOAuthConfigured,
  validateCredentialKeys,
  validatePublicConfig,
} from './im-platform-config.js';

describe('im-platform-config', () => {
  it('enforces platform/mode matrix', () => {
    expect(() => assertPlatformMode('SLACK', 'EVENTS_API')).not.toThrow();
    expect(() => assertPlatformMode('SLACK', 'SOCKET_MODE')).not.toThrow();
    expect(() => assertPlatformMode('SLACK', 'WEBHOOK')).toThrow('IM_INVALID_CONNECTION_MODE');
    expect(() => assertPlatformMode('FEISHU', 'LONG_CONNECTION')).not.toThrow();
    expect(() => assertPlatformMode('WECHAT', 'ILINK_POLLING')).not.toThrow();
    expect(() => assertPlatformMode('WECHAT', 'WEBHOOK')).toThrow('IM_INVALID_CONNECTION_MODE');
    expect(() => assertPlatformMode('WECOM', 'WECOM_WS')).not.toThrow();
  });

  it('validates credential keys and required sets', () => {
    expect(() =>
      validateCredentialKeys('SLACK', [
        { key: 'botToken', secret: 'x' },
        { key: 'signingSecret', secret: 'y' },
      ]),
    ).not.toThrow();
    expect(() => validateCredentialKeys('SLACK', [{ key: 'unknown', secret: 'x' }])).toThrow(
      'im credential key invalid',
    );
    expect(() => validateCredentialKeys('SLACK', [{ key: 'botToken', secret: '  ' }])).toThrow(
      'im credentials required',
    );
    expect(() =>
      assertRequiredCredentials('SLACK', 'SOCKET_MODE', { botToken: 'a', signingSecret: 'b' }),
    ).toThrow('im credentials required');
    expect(() =>
      assertRequiredCredentials('WECHAT', 'ILINK_POLLING', {}),
    ).not.toThrow();
  });

  it('validates publicConfig whitelist and required keys', () => {
    expect(validatePublicConfig('WECHAT', undefined)).toEqual({});
    expect(validatePublicConfig('FEISHU', { appId: 'cli_1' })).toEqual({ appId: 'cli_1' });
    expect(() => validatePublicConfig('FEISHU', {})).toThrow('IM_INVALID_CONFIGURATION');
    expect(() => validatePublicConfig('FEISHU', { appId: 'x', bad: 1 })).toThrow(
      'IM_INVALID_CONFIGURATION',
    );
    expect(validatePublicConfig('QQ', { appId: 'a', interactiveButtons: false })).toEqual({
      appId: 'a',
      interactiveButtons: false,
    });
    expect(validatePublicConfig('QQ', { appId: 'a', publicKey: 'x', interactiveButtons: false })).toEqual({
      appId: 'a',
      publicKey: 'x',
      interactiveButtons: false,
    });
  });

  it('OAuth 可用性按实际配置判定（Slack clientId+clientSecret / 飞书 appId+appSecret）', () => {
    expect(isOAuthConfigured('SLACK', {}, ['botToken', 'signingSecret'])).toBe(false);
    expect(isOAuthConfigured('SLACK', { clientId: 'cid' }, ['botToken'])).toBe(false);
    expect(isOAuthConfigured('SLACK', { clientId: 'cid' }, ['clientSecret'])).toBe(true);
    expect(isOAuthConfigured('SLACK', {}, { clientSecret: 'cs' })).toBe(false);
    expect(isOAuthConfigured('SLACK', { clientId: 'cid' }, { clientSecret: 'cs' })).toBe(true);
    expect(isOAuthConfigured('FEISHU', { appId: 'cli_1' }, ['verificationToken'])).toBe(false);
    expect(isOAuthConfigured('FEISHU', { appId: 'cli_1' }, ['appSecret'])).toBe(true);
    expect(isOAuthConfigured('QQ', { appId: 'a' }, ['appSecret'])).toBe(false);
    expect(isOAuthConfigured('QQ', { appId: 'a' }, ['appSecret', 'botSecret'])).toBe(false);
  });

  it('QQ 凭据白名单与必填键收敛为仅 appSecret；两轮遍历先校验全部键再校验 secret 非空', () => {
    expect(() => validateCredentialKeys('QQ', [{ key: 'appSecret', secret: 'x' }])).not.toThrow();
    expect(() => validateCredentialKeys('QQ', [{ key: 'botSecret', secret: 'legacy' }])).toThrow(
      'im credential key invalid',
    );
    expect(() =>
      validateCredentialKeys('QQ', [
        { key: 'appSecret', secret: 'A' },
        { key: 'botSecret', secret: 'B' },
      ]),
    ).toThrow('im credential key invalid');
    expect(() =>
      validateCredentialKeys('QQ', [
        { key: 'appSecret', secret: '   ' },
        { key: 'botSecret', secret: 'B' },
      ]),
    ).toThrow('im credential key invalid');
    expect(() => validateCredentialKeys('QQ', [{ key: 'appSecret', secret: '   ' }])).toThrow(
      'im credentials required',
    );
    expect(() => validateCredentialKeys('QQ', [{ key: 'appSecret', secret: 'A' }, { key: 'appSecret', secret: 'B' }])).toThrow(
      'im credential key invalid',
    );
    expect(() => assertRequiredCredentials('QQ', 'WEBHOOK', { appSecret: 'x' })).not.toThrow();
    expect(() => assertRequiredCredentials('QQ', 'WEBSOCKET', { appSecret: 'x' })).not.toThrow();
    expect(() => assertRequiredCredentials('QQ', 'WEBHOOK', {})).toThrow('im credentials required');
    expect(() => assertRequiredCredentials('QQ', 'WEBHOOK', { appSecret: '  ' })).toThrow(
      'im credentials required',
    );
    expect(() => assertRequiredCredentials('QQ', 'WEBHOOK', { botSecret: 'x' })).toThrow(
      'im credentials required',
    );
  });

  it('builds callback endpoints only for callback modes', () => {
    const slack = buildCallbackEndpoints({ _id: 'c1', platform: 'SLACK', mode: 'EVENTS_API' });
    expect(slack.map((e) => e.purpose)).toEqual(['EVENTS', 'INTERACTIONS', 'OAUTH_CALLBACK']);
    expect(slack[0].url).toContain('/api/im/c1/slack/events');
    expect(buildCallbackEndpoints({ _id: 'c1', platform: 'SLACK', mode: 'SOCKET_MODE' })).toEqual([]);
    expect(buildCallbackEndpoints({ _id: 'c1', platform: 'FEISHU', mode: 'WEBHOOK' }).map((e) => e.purpose)).toEqual(['EVENTS', 'CARD_CALLBACK', 'OAUTH_CALLBACK']);
    expect(buildCallbackEndpoints({ _id: 'c1', platform: 'WECHAT', mode: 'ILINK_POLLING' })).toEqual([]);
  });

  it('exposes capabilities and binding methods per platform', () => {
    expect(getPlatformCapabilities('SLACK').editMessage).toBe(true);
    expect(getPlatformCapabilities('WECHAT').requiresContextToken).toBe(true);
    expect(getPlatformCapabilities('WECHAT').interactiveButtons).toBe(false);
    expect(getPlatformCapabilities('QQ').passiveWindow).toBe(true);
    expect(() => assertPlatformCapability('QQ', 'supportsOAuth')).toThrow('IM_OAUTH_NOT_SUPPORTED');
    expect(() => assertPlatformCapability('WECHAT', 'supportsLinkCode')).toThrow('IM_NOT_SUPPORTED');
    expect(() => assertPlatformCapability('WECHAT', 'supportsQrAuth')).not.toThrow();
  });
});
