import { describe, expect, it } from 'vitest';
import {
  extractImErrorRaw,
  imChannelTestErrorMessage,
  imConnectivityErrorMessage,
  imErrorMessage,
  mapImErrorMessage,
  wechatQrFailureMessage,
  wechatQrStartErrorMessage,
} from '../im-errors';

describe('IM 错误白名单映射', () => {
  it('contracts/im-integration.graphql 头部错误码/文案逐项映射为中文', () => {
    const cases: Array<[string, string]> = [
      ['Not authenticated', '未登录，请重新登录后重试'],
      ['workspace not found', '工作区不存在或无权访问'],
      ['global workspace is read-only', '全局工作区为只读，无法执行写操作'],
      ['IM_ADMIN_REQUIRED', '仅租户管理员可管理 IM 集成'],
      ['Im connection not found', 'IM 接入不存在或无权访问'],
      ['IM_INVALID_CONNECTION_MODE', '当前平台不支持所选接入模式'],
      ['IM_INVALID_CONFIGURATION', 'IM 接入配置无效，请检查后重试'],
      ['im credentials required', '请填写该平台模式所需的凭据'],
      ['im credential key invalid', '存在无效的凭据键名'],
      ['Im connection not enabled', 'IM 接入未启用'],
      ['IM_CONNECTIVITY_TEST_FAILED', '连通性测试失败，请检查接入配置'],
      ['IM_LINK_CODE_INVALID', '绑定码无效或已过期'],
      ['IM_BINDING_NOT_FOUND', 'IM 账号绑定不存在或无权访问'],
      ['IM_BINDING_CONFLICT', '该 IM 账号已绑定其他用户'],
      ['BOT_IM_CHANNEL_CONFLICT', '该路由已绑定到其他 Bot，或默认私聊已被占用'],
      ['Bot not found', 'Bot 不存在或无权访问'],
      ['IM_WECHAT_DM_ONLY', '个人微信仅支持私聊路由'],
      ['IM_PUBLIC_CHANNEL_REDACTION_REQUIRED', '公开频道/群组必须开启敏感内容脱敏'],
      ['IM_CHANNEL_ID_INVALID', '频道/私聊标识无效'],
      ['IM_WORKSPACE_ACCESS_DENIED', '无权访问该工作区'],
      ['im channel binding not found', 'IM 频道绑定不存在或无权访问'],
      ['IM_CHANNEL_TEST_FAILED', '测试消息发送失败'],
      ['IM_QR_AUTH_NOT_FOUND', '扫码授权会话不存在或无权访问'],
      ['IM_QR_AUTH_EXPIRED', '二维码已过期，请重新生成'],
      ['IM_OAUTH_NOT_SUPPORTED', '该平台不支持 OAuth 绑定'],
      ['IM_PLATFORM_MISMATCH', '平台不匹配，请确认绑定目标与平台一致'],
      ['IM_NOT_SUPPORTED', '当前操作不受支持'],
    ];
    for (const [raw, mapped] of cases) {
      expect(mapImErrorMessage(raw), raw).toBe(mapped);
    }
  });
});

describe('imErrorMessage / 结果错误文案', () => {
  it('从 Apollo/GraphQL/网络/字符串错误提取并映射，未知英文兜底不透出内部文案', () => {
    expect(imErrorMessage(new Error('IM_ADMIN_REQUIRED'))).toBe('仅租户管理员可管理 IM 集成');
    expect(
      imErrorMessage({
        graphQLErrors: [{ message: 'BOT_IM_CHANNEL_CONFLICT', extensions: { code: 'FORBIDDEN' } }],
      }),
    ).toBe('该路由已绑定到其他 Bot，或默认私聊已被占用');
    expect(imErrorMessage(new Error('internal english stack trace'))).toBe('操作失败，请重试');
    expect(imErrorMessage(new Error('internal english stack trace'), '自定义兜底')).toBe('自定义兜底');
    expect(imErrorMessage(new Error('本地中文校验提示'))).toBe('本地中文校验提示');
    expect(imErrorMessage(null)).toBe('操作失败，请重试');
    expect(extractImErrorRaw({ networkError: { message: 'IM_QR_AUTH_EXPIRED' } })).toBe('IM_QR_AUTH_EXPIRED');
  });

  it('连通性/频道测试结果错误映射优先 errorMessage 再 errorCode', () => {
    expect(imConnectivityErrorMessage('IM_CONNECTIVITY_TEST_FAILED', null)).toBe(
      '连通性测试失败，请检查接入配置',
    );
    expect(
      imConnectivityErrorMessage('IM_CONNECTIVITY_TEST_FAILED', '测试绑定暂无有效会话上下文'),
    ).toBe('测试绑定暂无有效会话上下文');
    expect(imConnectivityErrorMessage(null, null)).toBe('连通性测试失败，请检查接入配置');
    expect(imChannelTestErrorMessage('IM_CHANNEL_TEST_FAILED', null)).toBe('测试消息发送失败');
    expect(imChannelTestErrorMessage(null, '默认私聊路由需当前用户已绑定该平台账号')).toBe(
      '默认私聊路由需当前用户已绑定该平台账号',
    );
    expect(imChannelTestErrorMessage(null, null)).toBe('测试消息发送失败');
  });
});

describe('个人微信扫码场景专用错误文案（不改全局映射）', () => {
  it('全局 imErrorMessage 对扫码相关错误码保持既有文案', () => {
    expect(imErrorMessage('IM_CONNECTIVITY_TEST_FAILED')).toBe('连通性测试失败，请检查接入配置');
    expect(imErrorMessage('IM_QR_AUTH_NOT_FOUND')).toBe('扫码授权会话不存在或无权访问');
    expect(imErrorMessage('Im connection not enabled')).toBe('IM 接入未启用');
  });

  it('wechatQrStartErrorMessage：start 阶段 IM_QR_AUTH_NOT_FOUND 使用扫码专用文案，其余走全局映射', () => {
    expect(wechatQrStartErrorMessage(new Error('IM_QR_AUTH_NOT_FOUND'))).toBe(
      '生成授权二维码失败，请稍后重试',
    );
    expect(
      wechatQrStartErrorMessage({
        graphQLErrors: [{ message: 'IM_QR_AUTH_NOT_FOUND', extensions: { code: 'BAD_USER_INPUT' } }],
      }),
    ).toBe('生成授权二维码失败，请稍后重试');
    expect(wechatQrStartErrorMessage(new Error('Im connection not enabled'))).toBe('IM 接入未启用');
    expect(wechatQrStartErrorMessage(new Error('unknown english error'))).toBe(
      '生成授权二维码失败，请稍后重试',
    );
    expect(wechatQrStartErrorMessage(new Error('unknown english error'), '自定义兜底')).toBe(
      '自定义兜底',
    );
  });

  it('wechatQrFailureMessage：IM_CONNECTIVITY_TEST_FAILED 使用扫码专用文案，其余沿用全局映射', () => {
    expect(wechatQrFailureMessage('IM_CONNECTIVITY_TEST_FAILED')).toBe('授权失败，请重新生成二维码');
    expect(wechatQrFailureMessage('Im connection not enabled')).toBe('IM 接入未启用');
    expect(wechatQrFailureMessage('IM_BINDING_CONFLICT')).toBe('该 IM 账号已绑定其他用户');
    expect(wechatQrFailureMessage('IM_QR_AUTH_EXPIRED')).toBe('二维码已过期，请重新生成');
    expect(wechatQrFailureMessage(null)).toBe('授权失败，请重新生成二维码');
    expect(wechatQrFailureMessage(undefined, '自定义失败兜底')).toBe('自定义失败兜底');
  });
});
