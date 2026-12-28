import { describe, expect, it } from 'vitest';
import {
  IM_BINDING_METHOD_LABELS,
  IM_CONNECTION_MODE_LABELS,
  IM_CONNECTION_STATUS_LABELS,
  IM_CONNECTION_STATUS_TONE,
  IM_ENDPOINT_PURPOSE_LABELS,
  IM_PLATFORM_LABELS,
  IM_PLATFORM_ORDER,
  IM_ROUTE_TYPE_LABELS,
  IM_USER_BINDING_STATUS_LABELS,
  IM_USER_BINDING_STATUS_TONE,
  WECHAT_QR_STATUS_LABELS,
  WECHAT_QR_STATUS_TONE,
  imBindingMethodLabel,
  imConnectionStatusLabel,
  imConnectionStatusTone,
  imEndpointPurposeLabel,
  imModeLabel,
  imPlatformLabel,
  imRouteTypeLabel,
  imUserBindingStatusLabel,
  imUserBindingStatusTone,
  isWechatQrTerminal,
  wechatQrStatusLabel,
  wechatQrStatusTone,
} from '../im-labels';

describe('IM 标签与语义色映射', () => {
  it('平台/模式/状态/路由/绑定方式/扫码状态中文标签完整', () => {
    expect(IM_PLATFORM_ORDER).toEqual(['SLACK', 'FEISHU', 'QQ', 'WECHAT', 'WECOM']);
    expect(IM_PLATFORM_LABELS.SLACK).toBe('Slack');
    expect(IM_PLATFORM_LABELS.FEISHU).toBe('飞书');
    expect(IM_PLATFORM_LABELS.QQ).toBe('QQ');
    expect(IM_PLATFORM_LABELS.WECHAT).toBe('个人微信');
    expect(IM_PLATFORM_LABELS.WECOM).toBe('企业微信');
    expect(IM_CONNECTION_MODE_LABELS.EVENTS_API).toBe('Events API');
    expect(IM_CONNECTION_MODE_LABELS.SOCKET_MODE).toBe('Socket Mode');
    expect(IM_CONNECTION_MODE_LABELS.WEBHOOK).toBeTruthy();
    expect(IM_CONNECTION_MODE_LABELS.LONG_CONNECTION).toBeTruthy();
    expect(IM_CONNECTION_MODE_LABELS.WEBSOCKET).toBeTruthy();
    expect(IM_CONNECTION_MODE_LABELS.WECOM_WS).toBeTruthy();
    expect(IM_CONNECTION_MODE_LABELS.ILINK_POLLING).toBeTruthy();
    for (const status of ['DISABLED', 'CONNECTING', 'CONNECTED', 'DISCONNECTED', 'ERROR'] as const) {
      expect(IM_CONNECTION_STATUS_LABELS[status]).toBeTruthy();
      expect(IM_CONNECTION_STATUS_TONE[status]).toBeTruthy();
    }
    expect(IM_ROUTE_TYPE_LABELS.DM).toBe('私聊');
    expect(IM_ROUTE_TYPE_LABELS.GROUP).toBe('群组');
    expect(IM_ROUTE_TYPE_LABELS.CHANNEL).toBe('频道');
    expect(IM_BINDING_METHOD_LABELS.LINK_CODE).toBe('绑定码');
    expect(IM_BINDING_METHOD_LABELS.OAUTH).toBeTruthy();
    expect(IM_BINDING_METHOD_LABELS.QR).toBeTruthy();
    expect(IM_USER_BINDING_STATUS_LABELS.ACTIVE).toBe('已绑定');
    expect(IM_USER_BINDING_STATUS_LABELS.REVOKED).toBe('已解绑');
    expect(IM_USER_BINDING_STATUS_TONE.ACTIVE).toBe('success');
    expect(IM_USER_BINDING_STATUS_TONE.REVOKED).toBe('secondary');
    expect(WECHAT_QR_STATUS_LABELS.PENDING).toBe('等待扫码');
    expect(WECHAT_QR_STATUS_LABELS.SCANNED).toBe('已扫码，等待确认');
    expect(WECHAT_QR_STATUS_LABELS.CONFIRMED).toBe('已绑定');
    expect(WECHAT_QR_STATUS_LABELS.EXPIRED).toBe('二维码已过期');
    expect(WECHAT_QR_STATUS_LABELS.FAILED).toBe('授权失败');
    expect(WECHAT_QR_STATUS_TONE.CONFIRMED).toBe('success');
  });

  it('语义状态色映射只使用 Badge 语义 variant，未知值安全兜底', () => {
    expect(imConnectionStatusTone('CONNECTED')).toBe('success');
    expect(imConnectionStatusTone('ERROR')).toBe('destructive');
    expect(imConnectionStatusTone('CONNECTING')).toBe('info');
    expect(imConnectionStatusTone('DISABLED')).toBe('secondary');
    expect(imUserBindingStatusTone('ACTIVE')).toBe('success');
    expect(imUserBindingStatusTone('REVOKED')).toBe('secondary');
    expect(wechatQrStatusTone('SCANNED')).toBe('warning');
    expect(wechatQrStatusTone('EXPIRED')).toBe('secondary');
    expect(wechatQrStatusTone('FAILED')).toBe('destructive');

    expect(imPlatformLabel('SLACK')).toBe('Slack');
    expect(imPlatformLabel('UNKNOWN')).toBe('UNKNOWN');
    expect(imModeLabel('ILINK_POLLING')).toBe('iLink 长轮询');
    expect(imModeLabel('UNKNOWN')).toBe('UNKNOWN');
    expect(imConnectionStatusLabel('CONNECTED')).toBe('已连接');
    expect(imRouteTypeLabel('DM')).toBe('私聊');
    expect(imBindingMethodLabel('QR')).toBe('扫码绑定');
    expect(imUserBindingStatusLabel('ACTIVE')).toBe('已绑定');
    expect(wechatQrStatusLabel('PENDING')).toBe('等待扫码');
    expect(IM_ENDPOINT_PURPOSE_LABELS.EVENTS).toBe('事件回调');
    expect(imEndpointPurposeLabel('CUSTOM')).toBe('CUSTOM');
    expect(isWechatQrTerminal('CONFIRMED')).toBe(true);
    expect(isWechatQrTerminal('EXPIRED')).toBe(true);
    expect(isWechatQrTerminal('FAILED')).toBe(true);
    expect(isWechatQrTerminal('PENDING')).toBe(false);
    expect(isWechatQrTerminal('SCANNED')).toBe(false);
  });
});
