import { describe, expect, it } from 'vitest';
import { print } from 'graphql';
import {
  BOT_IM_CHANNEL_BINDING_FIELDS,
  CREATE_BOT_IM_CHANNEL_BINDING,
  CREATE_IM_APP_CONNECTION,
  DELETE_BOT_IM_CHANNEL_BINDING,
  DELETE_IM_APP_CONNECTION,
  GENERATE_IM_USER_LINK_CODE,
  GET_BOT_IM_CHANNEL_BINDINGS,
  GET_IM_APP_CONNECTION,
  GET_IM_APP_CONNECTIONS,
  GET_IM_BINDABLE_APPS,
  GET_IM_USER_BINDINGS,
  GET_WECHAT_QR_AUTH_SESSION,
  IM_APP_CONNECTION_FIELDS,
  IM_BINDABLE_APP_FIELDS,
  IM_CALLBACK_ENDPOINT_FIELDS,
  IM_CHANNEL_TEST_RESULT_FIELDS,
  IM_CONNECTIVITY_TEST_RESULT_FIELDS,
  IM_LINK_CODE_PAYLOAD_FIELDS,
  IM_OAUTH_START_PAYLOAD_FIELDS,
  IM_USER_BINDING_FIELDS,
  REVOKE_IM_USER_BINDING,
  START_IM_OAUTH_BINDING,
  START_WECHAT_QR_AUTH,
  TEST_BOT_IM_CHANNEL_BINDING,
  TEST_IM_APP_CONNECTION,
  UPDATE_BOT_IM_CHANNEL_BINDING,
  UPDATE_IM_APP_CONNECTION,
  WECHAT_QR_AUTH_PAYLOAD_FIELDS,
} from '../im';

describe('IM GraphQL 文档选择集（L1 契约对齐）', () => {
  it('ImAppConnection / callback endpoint 选择集覆盖契约新字段且不选择密文字段', () => {
    const connection = print(IM_APP_CONNECTION_FIELDS);
    for (const field of [
      'id', 'platform', 'name', 'mode', 'enabled', 'publicConfig',
      'configuredCredentials', 'callbackEndpoints', 'status', 'lastEventAt',
      'lastErrorCode', 'healthUpdatedAt', 'createdByUserId', 'createdAt', 'updatedAt',
    ]) {
      expect(connection).toContain(field);
    }
    expect(print(IM_CALLBACK_ENDPOINT_FIELDS)).toContain('purpose');
    expect(print(IM_CALLBACK_ENDPOINT_FIELDS)).toContain('url');
    expect(connection).not.toContain('credentialsEncrypted');
    expect(connection).not.toContain('credentialSecret');
  });

  it('成员绑定 / 可绑定平台 / 绑定码 / 扫码 / OAuth / 测试结果选择集与契约一致', () => {
    const bindable = print(IM_BINDABLE_APP_FIELDS);
    for (const field of ['appConnectionId', 'platform', 'name', 'mode', 'bindMethods']) {
      expect(bindable).toContain(field);
    }
    const binding = print(IM_USER_BINDING_FIELDS);
    for (const field of [
      'id', 'platform', 'appConnectionId', 'appName', 'externalUserId',
      'displayName', 'bindMethod', 'status', 'credentialSet', 'boundAt',
      'lastUsedAt', 'revokedAt',
    ]) {
      expect(binding).toContain(field);
    }
    expect(binding).not.toContain('wechatCredentialEncrypted');
    const linkCode = print(IM_LINK_CODE_PAYLOAD_FIELDS);
    for (const field of ['code', 'expiresAt', 'instruction', 'platform', 'appConnectionId']) {
      expect(linkCode).toContain(field);
    }
    const qr = print(WECHAT_QR_AUTH_PAYLOAD_FIELDS);
    for (const field of ['qrId', 'status', 'qrContent', 'qrImageDataUrl', 'expiresAt', 'errorCode']) {
      expect(qr).toContain(field);
    }
    const oauth = print(IM_OAUTH_START_PAYLOAD_FIELDS);
    expect(oauth).toContain('authorizeUrl');
    expect(oauth).toContain('expiresAt');
    for (const doc of [
      print(IM_CONNECTIVITY_TEST_RESULT_FIELDS),
      print(IM_CHANNEL_TEST_RESULT_FIELDS),
    ]) {
      for (const field of ['success', 'errorCode', 'errorMessage', 'durationMs']) {
        expect(doc).toContain(field);
      }
    }
  });

  it('BotImChannelBinding 选择集覆盖契约全部字段', () => {
    const binding = print(BOT_IM_CHANNEL_BINDING_FIELDS);
    for (const field of [
      'id', 'botId', 'workspaceId', 'appConnectionId', 'platform', 'appName',
      'routeType', 'channelId', 'channelName', 'enabled', 'redactSensitiveContent',
      'lastMessageAt', 'createdByUserId', 'createdAt', 'updatedAt',
    ]) {
      expect(binding).toContain(field);
    }
  });

  it('查询与 mutation 名称/变量与契约一致', () => {
    expect(print(GET_IM_APP_CONNECTIONS)).toContain('imAppConnections');
    expect(print(GET_IM_APP_CONNECTION)).toContain('imAppConnection(id: $id)');
    expect(print(GET_IM_BINDABLE_APPS)).toContain('imBindableApps');
    expect(print(GET_IM_USER_BINDINGS)).toContain('imUserBindings(platform: $platform)');
    expect(print(GET_BOT_IM_CHANNEL_BINDINGS)).toContain('botImChannelBindings(botId: $botId)');
    expect(print(GET_WECHAT_QR_AUTH_SESSION)).toContain('wechatQrAuthSession(qrId: $qrId)');

    expect(print(CREATE_IM_APP_CONNECTION)).toContain('createImAppConnection(input: $input)');
    expect(print(UPDATE_IM_APP_CONNECTION)).toContain('updateImAppConnection(id: $id, input: $input)');
    expect(print(DELETE_IM_APP_CONNECTION)).toContain('deleteImAppConnection(id: $id)');
    expect(print(TEST_IM_APP_CONNECTION)).toContain(
      'testImAppConnection(id: $id, testUserBindingId: $testUserBindingId)',
    );
    expect(print(GENERATE_IM_USER_LINK_CODE)).toContain(
      'generateImUserLinkCode(appConnectionId: $appConnectionId)',
    );
    expect(print(REVOKE_IM_USER_BINDING)).toContain('revokeImUserBinding(id: $id)');
    expect(print(START_WECHAT_QR_AUTH)).toContain(
      'startWechatQrAuth(appConnectionId: $appConnectionId)',
    );
    expect(print(START_IM_OAUTH_BINDING)).toContain(
      'startImOAuthBinding(appConnectionId: $appConnectionId)',
    );
    expect(print(CREATE_BOT_IM_CHANNEL_BINDING)).toContain(
      'createBotImChannelBinding(botId: $botId, input: $input)',
    );
    expect(print(UPDATE_BOT_IM_CHANNEL_BINDING)).toContain(
      'updateBotImChannelBinding(id: $id, input: $input)',
    );
    expect(print(DELETE_BOT_IM_CHANNEL_BINDING)).toContain(
      'deleteBotImChannelBinding(id: $id)',
    );
    expect(print(TEST_BOT_IM_CHANNEL_BINDING)).toContain('testBotImChannelBinding(id: $id)');
  });
});
