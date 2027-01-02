import { describe, expect, it } from 'vitest';
import type {
  BotImChannelBindingData,
  ImAppConnectionData,
  ImChannelTestResultData,
  ImConnectivityTestResultData,
} from '@/graphql/types';
import {
  allowedImRouteTypes,
  buildCreateBotImChannelBindingInput,
  buildCreateImAppConnectionInput,
  buildUpdateBotImChannelBindingInput,
  buildUpdateImAppConnectionInput,
  emptyImAppConnectionForm,
  emptyImChannelBindingForm,
  formatImChannelTestResult,
  formatImConnectivityTestResult,
  imAppConnectionFormFromConnection,
  imChannelBindingFormFromBinding,
  imCredentialFieldsFor,
  imModesForPlatform,
  imPublicConfigFieldsFor,
  isImDefaultDmAllowed,
  isImRedactionForced,
  resolveImChannelId,
  validateImAppConnectionForm,
  validateImChannelBindingForm,
  type ImAppConnectionFormValues,
  type ImChannelBindingFormValues,
} from '../im-form';

function slackConnection(overrides: Partial<ImAppConnectionData> = {}): ImAppConnectionData {
  return {
    id: 'conn-1',
    platform: 'SLACK',
    name: '研发机器人',
    mode: 'EVENTS_API',
    enabled: true,
    publicConfig: { clientId: 'client-123' },
    configuredCredentials: ['botToken', 'signingSecret'],
    callbackEndpoints: [
      { purpose: 'EVENTS', url: 'https://example.com/api/im/conn-1/slack/events' },
    ],
    status: 'CONNECTED',
    lastEventAt: null,
    lastErrorCode: null,
    healthUpdatedAt: null,
    createdByUserId: 'u1',
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    ...overrides,
  };
}

function binding(overrides: Partial<BotImChannelBindingData> = {}): BotImChannelBindingData {
  return {
    id: 'b-1',
    botId: 'bot-1',
    workspaceId: 'ws-1',
    appConnectionId: 'conn-1',
    platform: 'SLACK',
    appName: '研发机器人',
    routeType: 'DM',
    channelId: 'dm-1',
    channelName: null,
    enabled: true,
    redactSensitiveContent: true,
    lastMessageAt: null,
    createdByUserId: 'u1',
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    ...overrides,
  };
}

function slackForm(overrides: Partial<ImAppConnectionFormValues> = {}): ImAppConnectionFormValues {
  return {
    platform: 'SLACK',
    name: '研发机器人',
    mode: 'EVENTS_API',
    enabled: true,
    credentials: { botToken: 'xoxb-1', signingSecret: 'sec-1' },
    publicConfig: {},
    ...overrides,
  };
}

function qqForm(overrides: Partial<ImAppConnectionFormValues> = {}): ImAppConnectionFormValues {
  return {
    platform: 'QQ',
    name: 'QQ 机器人',
    mode: 'WEBHOOK',
    enabled: true,
    credentials: { appSecret: 'qq-app-secret' },
    publicConfig: { appId: '10240001' },
    ...overrides,
  };
}

describe('IM 表单纯函数：平台模式与凭据/公开配置矩阵', () => {
  it('平台 → 合法模式矩阵与后端一致', () => {
    expect(imModesForPlatform('SLACK')).toEqual(['EVENTS_API', 'SOCKET_MODE']);
    expect(imModesForPlatform('FEISHU')).toEqual(['WEBHOOK', 'LONG_CONNECTION']);
    expect(imModesForPlatform('QQ')).toEqual(['WEBHOOK', 'WEBSOCKET']);
    expect(imModesForPlatform('WECOM')).toEqual(['WECOM_WS', 'WEBHOOK']);
    expect(imModesForPlatform('WECHAT')).toEqual(['ILINK_POLLING']);
  });

  it('凭据字段矩阵：SOCKET_MODE 额外必填 appToken，WECHAT 无凭据', () => {
    const slackEvents = imCredentialFieldsFor('SLACK', 'EVENTS_API');
    expect(slackEvents.map((f) => [f.key, f.required])).toEqual([
      ['botToken', true],
      ['signingSecret', true],
      ['appToken', false],
      ['clientSecret', false],
    ]);
    const slackSocket = imCredentialFieldsFor('SLACK', 'SOCKET_MODE');
    expect(slackSocket.find((f) => f.key === 'appToken')?.required).toBe(true);
    expect(imCredentialFieldsFor('FEISHU', 'WEBHOOK').map((f) => f.key)).toEqual([
      'appSecret',
      'verificationToken',
      'encryptKey',
    ]);
    expect(imCredentialFieldsFor('QQ', 'WEBHOOK').map((f) => [f.key, f.required])).toEqual([
      ['appSecret', true],
    ]);
    expect(imCredentialFieldsFor('QQ', 'WEBSOCKET').map((f) => [f.key, f.required])).toEqual([
      ['appSecret', true],
    ]);
    expect(imCredentialFieldsFor('WECOM', 'WECOM_WS').map((f) => f.key)).toEqual([
      'corpSecret',
      'token',
      'encodingAesKey',
    ]);
    expect(imCredentialFieldsFor('WECHAT', 'ILINK_POLLING')).toEqual([]);
  });

  it('公开配置字段矩阵覆盖白名单与必填项', () => {
    expect(imPublicConfigFieldsFor('SLACK').map((f) => [f.key, f.required])).toEqual([
      ['clientId', false],
    ]);
    expect(imPublicConfigFieldsFor('FEISHU').map((f) => [f.key, f.required])).toEqual([
      ['appId', true],
    ]);
    expect(imPublicConfigFieldsFor('QQ').map((f) => [f.key, f.type, f.required])).toEqual([
      ['appId', 'text', true],
      ['publicKey', 'text', false],
      ['interactiveButtons', 'boolean', false],
    ]);
    const qqPublicKey = imPublicConfigFieldsFor('QQ').find((f) => f.key === 'publicKey');
    expect(qqPublicKey?.hint).toContain('留空时自动使用 App Secret');
    expect(qqPublicKey?.hint).toContain('派生 Ed25519 公钥');
    expect(imPublicConfigFieldsFor('WECOM').map((f) => [f.key, f.required])).toEqual([
      ['corpId', true],
      ['agentId', true],
    ]);
    expect(imPublicConfigFieldsFor('WECHAT')).toEqual([]);
  });
});

describe('IM 接入表单校验与提交映射', () => {
  it('创建校验：名称长度/必填凭据/公开配置必填/WECHAT 无凭据', () => {
    expect(validateImAppConnectionForm(slackForm({ name: '   ' }))).toContain('接入名称');
    expect(
      validateImAppConnectionForm(slackForm({ credentials: { botToken: 'x' } })),
    ).toContain('Signing Secret');
    expect(
      validateImAppConnectionForm(
        slackForm({ mode: 'SOCKET_MODE', credentials: { botToken: 'x', signingSecret: 'y' } }),
      ),
    ).toContain('App Token');
    expect(
      validateImAppConnectionForm({
        platform: 'FEISHU',
        name: '飞书',
        mode: 'WEBHOOK',
        enabled: true,
        credentials: { appSecret: 'a', verificationToken: 'b' },
        publicConfig: {},
      }),
    ).toContain('App ID');
    expect(
      validateImAppConnectionForm({
        platform: 'WECHAT',
        name: '个人微信',
        mode: 'ILINK_POLLING',
        enabled: true,
        credentials: {},
        publicConfig: {},
      }),
    ).toBeNull();
  });

  it('QQ 表单：仅需 App ID 与 App Secret，缺 App Secret 文案不含 Bot Secret', () => {
    expect(validateImAppConnectionForm(qqForm())).toBeNull();
    expect(validateImAppConnectionForm(qqForm({ mode: 'WEBSOCKET' }))).toBeNull();
    expect(validateImAppConnectionForm(qqForm({ publicConfig: {} }))).toBe('请填写 App ID');
    expect(validateImAppConnectionForm(qqForm({ publicConfig: { appId: '   ' } }))).toBe(
      '请填写 App ID',
    );
    const missingSecret = validateImAppConnectionForm(qqForm({ credentials: {} }));
    expect(missingSecret).toBe('请填写必填凭据：App Secret');
    expect(missingSecret).not.toContain('Bot Secret');
    expect(
      validateImAppConnectionForm(qqForm({ credentials: { appSecret: '   ' } })),
    ).toBe('请填写必填凭据：App Secret');
  });

  it('QQ 创建/更新 payload：仅提交 App Secret，旧缓存 Bot Secret 不进入提交', () => {
    for (const mode of ['WEBHOOK', 'WEBSOCKET'] as const) {
      const create = buildCreateImAppConnectionInput(qqForm({ mode }));
      expect(create).toEqual({
        platform: 'QQ',
        name: 'QQ 机器人',
        mode,
        enabled: true,
        publicConfig: { appId: '10240001' },
        credentials: [{ key: 'appSecret', secret: 'qq-app-secret' }],
      });
    }

    const withLegacy = buildCreateImAppConnectionInput(
      qqForm({ credentials: { appSecret: 'qq-app-secret', botSecret: 'legacy-bot-secret' } }),
    );
    expect(withLegacy.credentials).toEqual([{ key: 'appSecret', secret: 'qq-app-secret' }]);

    const onlyLegacyCached = buildCreateImAppConnectionInput(
      qqForm({ credentials: { botSecret: 'legacy-bot-secret' } }),
    );
    expect(onlyLegacyCached.credentials).toEqual([]);

    const updateWithLegacy = buildUpdateImAppConnectionInput(
      qqForm({ credentials: { botSecret: 'legacy-bot-secret' } }),
    );
    expect(updateWithLegacy).not.toHaveProperty('credentials');

    const updateRotate = buildUpdateImAppConnectionInput(
      qqForm({
        publicConfig: { appId: '10240001', publicKey: '  derived-pub  ' },
        credentials: { appSecret: 'rotated-secret' },
      }),
    );
    expect(updateRotate.credentials).toEqual([{ key: 'appSecret', secret: 'rotated-secret' }]);
    expect(updateRotate.publicConfig).toEqual({ appId: '10240001', publicKey: 'derived-pub' });
  });

  it('QQ 编辑校验：已配置 App Secret 可留空；仅含历史 Bot Secret 时须补 App Secret', () => {
    expect(
      validateImAppConnectionForm(qqForm({ credentials: {} }), {
        isEdit: true,
        configuredCredentials: ['appSecret', 'botSecret'],
      }),
    ).toBeNull();
    expect(
      validateImAppConnectionForm(qqForm({ credentials: {} }), {
        isEdit: true,
        configuredCredentials: ['botSecret'],
      }),
    ).toBe('请填写必填凭据：App Secret');
    expect(
      validateImAppConnectionForm(qqForm({ credentials: {} }), {
        isEdit: true,
        configuredCredentials: [],
      }),
    ).toBe('请填写必填凭据：App Secret');
    expect(
      validateImAppConnectionForm(qqForm({ credentials: { appSecret: 'new-secret' } }), {
        isEdit: true,
        configuredCredentials: ['botSecret'],
      }),
    ).toBeNull();
  });

  it('更新校验：已配置键留空视为保留，模式变更重新校验必填凭据', () => {
    const updateNoSecret = slackForm({ credentials: {} });
    expect(
      validateImAppConnectionForm(updateNoSecret, {
        isEdit: true,
        configuredCredentials: ['botToken', 'signingSecret'],
      }),
    ).toBeNull();
    expect(
      validateImAppConnectionForm(updateNoSecret, {
        isEdit: true,
        configuredCredentials: ['botToken'],
      }),
    ).toContain('Signing Secret');
    expect(
      validateImAppConnectionForm(
        slackForm({ mode: 'SOCKET_MODE', credentials: {} }),
        { isEdit: true, configuredCredentials: ['botToken', 'signingSecret'] },
      ),
    ).toContain('App Token');
  });

  it('创建/更新 payload：空凭据不提交、WECHAT credentials=[]、公开配置白名单裁剪', () => {
    const create = buildCreateImAppConnectionInput({
      platform: 'SLACK',
      name: '  研发机器人  ',
      mode: 'EVENTS_API',
      enabled: true,
      credentials: { botToken: ' xoxb-1 ', signingSecret: 'sec-1', appToken: '   ' },
      publicConfig: { clientId: '  client-123  ', unknownKey: 'nope' },
    });
    expect(create).toEqual({
      platform: 'SLACK',
      name: '研发机器人',
      mode: 'EVENTS_API',
      enabled: true,
      publicConfig: { clientId: 'client-123' },
      credentials: [
        { key: 'botToken', secret: ' xoxb-1 ' },
        { key: 'signingSecret', secret: 'sec-1' },
      ],
    });

    const update = buildUpdateImAppConnectionInput({
      platform: 'SLACK',
      name: ' 改名 ',
      mode: 'SOCKET_MODE',
      enabled: false,
      credentials: { botToken: '', signingSecret: 'new-secret' },
      publicConfig: {},
    });
    expect(update).toEqual({
      name: '改名',
      mode: 'SOCKET_MODE',
      enabled: false,
      publicConfig: {},
      credentials: [{ key: 'signingSecret', secret: 'new-secret' }],
    });
    expect(update).not.toHaveProperty('channelId');

    const updateNoCreds = buildUpdateImAppConnectionInput(slackForm({ credentials: {} }));
    expect(updateNoCreds).not.toHaveProperty('credentials');

    const wechatCreate = buildCreateImAppConnectionInput({
      platform: 'WECHAT',
      name: '微信通道',
      mode: 'ILINK_POLLING',
      enabled: true,
      credentials: { botToken: 'should-ignore' },
      publicConfig: {},
    });
    expect(wechatCreate.credentials).toEqual([]);
    expect(wechatCreate.publicConfig).toEqual({});
  });

  it('从服务端接入回填表单不含任何密文/明文凭据', () => {
    const form = imAppConnectionFormFromConnection(
      slackConnection({ publicConfig: { clientId: 'client-123', extra: 5 } }),
    );
    expect(form.platform).toBe('SLACK');
    expect(form.name).toBe('研发机器人');
    expect(form.mode).toBe('EVENTS_API');
    expect(form.credentials).toEqual({});
    expect(form.publicConfig).toEqual({ clientId: 'client-123', extra: '5' });
    expect(emptyImAppConnectionForm('WECHAT').mode).toBe('ILINK_POLLING');
  });
});

describe('Bot IM 频道绑定表单纯函数', () => {
  it('路由矩阵：WECHAT 仅 DM；默认私聊仅 DM；公开频道/群组强制脱敏', () => {
    expect(allowedImRouteTypes('WECHAT')).toEqual(['DM']);
    expect(allowedImRouteTypes('SLACK')).toEqual(['DM', 'GROUP', 'CHANNEL']);
    expect(isImDefaultDmAllowed('DM')).toBe(true);
    expect(isImDefaultDmAllowed('GROUP')).toBe(false);
    expect(isImDefaultDmAllowed('CHANNEL')).toBe(false);
    expect(isImRedactionForced('DM')).toBe(false);
    expect(isImRedactionForced('GROUP')).toBe(true);
    expect(isImRedactionForced('CHANNEL')).toBe(true);
  });

  it('校验：默认私聊/个人微信/公开脱敏/标识长度/默认私聊冲突', () => {
    const base: ImChannelBindingFormValues = {
      ...emptyImChannelBindingForm('conn-1', 'SLACK'),
      channelId: 'C123',
    };
    expect(validateImChannelBindingForm(base, { platform: 'SLACK' })).toBeNull();
    expect(
      validateImChannelBindingForm({ ...base, routeType: 'GROUP', channelName: '群' }, { platform: 'WECHAT' }),
    ).toContain('个人微信仅支持私聊');
    expect(
      validateImChannelBindingForm({ ...base, routeType: 'GROUP', defaultDm: true }, { platform: 'SLACK' }),
    ).toContain('默认私聊仅支持私聊');
    expect(
      validateImChannelBindingForm(
        { ...base, routeType: 'CHANNEL', channelId: 'C1', redactSensitiveContent: false },
        { platform: 'SLACK' },
      ),
    ).toContain('必须开启敏感内容脱敏');
    expect(
      validateImChannelBindingForm({ ...base, channelId: '   ' }, { platform: 'SLACK' }),
    ).toContain('请填写频道/私聊标识');
    expect(
      validateImChannelBindingForm({ ...base, channelId: 'x'.repeat(257) }, { platform: 'SLACK' }),
    ).toContain('256');
    expect(
      validateImChannelBindingForm(
        { ...base, routeType: 'GROUP', channelId: '*', defaultDm: false },
        { platform: 'SLACK' },
      ),
    ).toContain('仅支持私聊');
    expect(
      validateImChannelBindingForm(
        { ...base, routeType: 'DM', defaultDm: true, channelId: '' },
        { platform: 'SLACK', bindings: [binding({ id: 'b-default', channelId: '*' })] },
      ),
    ).toContain('默认私聊路由已被占用');
    expect(
      validateImChannelBindingForm(
        { ...base, routeType: 'DM', defaultDm: true, channelId: '' },
        {
          platform: 'SLACK',
          bindings: [binding({ id: 'b-self', channelId: '*' })],
          editingId: 'b-self',
        },
      ),
    ).toBeNull();
    expect(
      validateImChannelBindingForm(
        { ...base, appConnectionId: '' },
        { platform: 'SLACK' },
      ),
    ).toContain('请选择已启用的 IM 平台接入');
  });

  it('resolve/build payload：默认私聊写入 *，公开频道强制 redact=true，更新仅含可变字段', () => {
    expect(
      resolveImChannelId({ routeType: 'DM', defaultDm: true, channelId: 'ignored' }),
    ).toBe('*');
    expect(
      resolveImChannelId({ routeType: 'DM', defaultDm: false, channelId: '  dm-1 ' }),
    ).toBe('dm-1');

    const createGroup = buildCreateBotImChannelBindingInput({
      appConnectionId: 'conn-1',
      routeType: 'GROUP',
      channelId: ' group-1 ',
      channelName: ' 研发群 ',
      defaultDm: false,
      enabled: true,
      redactSensitiveContent: false,
    });
    expect(createGroup).toEqual({
      appConnectionId: 'conn-1',
      routeType: 'GROUP',
      channelId: 'group-1',
      channelName: '研发群',
      enabled: true,
      redactSensitiveContent: true,
    });

    const createDefault = buildCreateBotImChannelBindingInput({
      appConnectionId: 'conn-wx',
      routeType: 'DM',
      channelId: '',
      channelName: '',
      defaultDm: true,
      enabled: true,
      redactSensitiveContent: false,
    });
    expect(createDefault.channelId).toBe('*');
    expect(createDefault.channelName).toBeNull();
    expect(createDefault.redactSensitiveContent).toBe(false);

    const update = buildUpdateBotImChannelBindingInput({
      appConnectionId: 'conn-1',
      routeType: 'CHANNEL',
      channelId: 'C1',
      channelName: ' ',
      defaultDm: false,
      enabled: false,
      redactSensitiveContent: false,
    });
    expect(update).toEqual({
      channelName: null,
      enabled: false,
      redactSensitiveContent: true,
    });
    expect(update).not.toHaveProperty('channelId');
    expect(update).not.toHaveProperty('appConnectionId');
  });

  it('回填表单保留默认私聊标记且不把 * 填入可编辑标识', () => {
    const form = imChannelBindingFormFromBinding(
      binding({ routeType: 'DM', channelId: '*', channelName: '默认 DM', redactSensitiveContent: true }),
    );
    expect(form.defaultDm).toBe(true);
    expect(form.channelId).toBe('');
    expect(form.channelName).toBe('默认 DM');
    const exact = imChannelBindingFormFromBinding(binding({ routeType: 'GROUP', channelId: 'G1' }));
    expect(exact.defaultDm).toBe(false);
    expect(exact.channelId).toBe('G1');
  });
});

describe('IM 测试结果展示映射', () => {
  it('连通性测试成功/失败展示脱敏中文与耗时', () => {
    const success: ImConnectivityTestResultData = {
      success: true,
      errorCode: null,
      errorMessage: null,
      durationMs: 42,
    };
    expect(formatImConnectivityTestResult(success)).toEqual({
      ok: true,
      message: '连通性测试成功',
      durationMs: 42,
    });
    const wechatOk = formatImConnectivityTestResult({
      success: true,
      errorCode: null,
      errorMessage: '通道配置有效；请成员扫码绑定个人微信',
      durationMs: 8,
    });
    expect(wechatOk.ok).toBe(true);
    expect(wechatOk.message).toContain('通道配置有效');
    const failure = formatImConnectivityTestResult({
      success: false,
      errorCode: 'IM_CONNECTIVITY_TEST_FAILED',
      errorMessage: null,
      durationMs: 12,
    });
    expect(failure.ok).toBe(false);
    expect(failure.message).toBe('连通性测试失败，请检查接入配置');
  });

  it('频道测试成功/失败展示中文与耗时', () => {
    const success: ImChannelTestResultData = {
      success: true,
      errorCode: null,
      errorMessage: null,
      durationMs: 55,
    };
    expect(formatImChannelTestResult(success)).toEqual({
      ok: true,
      message: '测试消息已发送',
      durationMs: 55,
    });
    const failure = formatImChannelTestResult({
      success: false,
      errorCode: 'IM_CHANNEL_TEST_FAILED',
      errorMessage: '默认私聊路由需当前用户已绑定该平台账号',
      durationMs: 9,
    });
    expect(failure.ok).toBe(false);
    expect(failure.message).toContain('默认私聊路由需当前用户已绑定该平台账号');
  });
});
