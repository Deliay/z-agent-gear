import { describe, it, expect } from 'vitest';
import {
  normalizeImInboundEvent,
  sanitizeInboundPayload,
  inboundDedupeHash,
} from './im-event-normalizer.js';

describe('im-event-normalizer', () => {
  it('normalizes Slack message/challenge/interactions with stable dedupe keys', () => {
    const message = normalizeImInboundEvent({
      platform: 'SLACK',
      connectionId: 'c1',
      payload: {
        type: 'event_callback',
        event_id: 'Ev1',
        team_id: 'T1',
        event: { type: 'message', user: 'U1', channel: 'D1', channel_type: 'im', text: 'hello', ts: '1.1' },
      },
    });
    expect(message).toHaveLength(1);
    expect(message[0]).toMatchObject({
      externalEventId: 'Ev1',
      eventKind: 'MESSAGE',
      externalUserId: 'U1',
      channelId: 'D1',
      routeTypeHint: 'DM',
      text: 'hello',
    });
    const challenge = normalizeImInboundEvent({
      platform: 'SLACK',
      connectionId: 'c1',
      payload: { type: 'url_verification', challenge: 'ch' },
    });
    expect(challenge[0]).toMatchObject({ eventKind: 'CHALLENGE', challenge: 'ch' });
    const interaction = normalizeImInboundEvent({
      platform: 'SLACK',
      connectionId: 'c1',
      payload: {
        type: 'block_actions',
        trigger_id: 'tr1',
        user: { id: 'U1' },
        channel: { id: 'D1' },
        actions: [{ action_id: 'approve', value: JSON.stringify({ at: 'token-1', action: 'approve' }) }],
      },
    });
    expect(interaction[0]).toMatchObject({
      eventKind: 'ACTION_CALLBACK',
      externalUserId: 'U1',
      actionToken: 'token-1',
    });
  });

  it('normalizes Feishu, QQ, WeCom and WeChat events; strips context_token from stored payload', () => {
    const feishu = normalizeImInboundEvent({
      platform: 'FEISHU',
      connectionId: 'c1',
      payload: {
        header: { event_id: 'fe1', event_type: 'im.message.receive_v1' },
        event: {
          sender: { sender_id: { open_id: 'ou1' } },
          message: { message_id: 'om1', chat_id: 'oc1', chat_type: 'p2p', content: JSON.stringify({ text: 'hi' }) },
        },
      },
    });
    expect(feishu[0]).toMatchObject({ externalEventId: 'fe1', externalUserId: 'ou1', routeTypeHint: 'DM', text: 'hi' });

    const qq = normalizeImInboundEvent({
      platform: 'QQ',
      connectionId: 'c1',
      payload: { op: 0, id: 'qq1', t: 'AT_MESSAGE_CREATE', d: { id: 'm1', content: 'hi qq', author: { id: 'u1' }, group_openid: 'g1' } },
    });
    expect(qq[0]).toMatchObject({ externalEventId: 'qq1', eventKind: 'MESSAGE', routeTypeHint: 'GROUP', mentionBot: true, qqMsgId: 'm1' });

    const wecom = normalizeImInboundEvent({
      platform: 'WECOM',
      connectionId: 'c1',
      payload: { _xml: '<xml><MsgId>wm1</MsgId><FromUserName>u1</FromUserName><MsgType>text</MsgType><Content>hi</Content><ChatId>u1</ChatId></xml>' },
    });
    expect(wecom[0]).toMatchObject({ externalEventId: 'wm1', externalUserId: 'u1', text: 'hi', routeTypeHint: 'DM' });

    const wechat = normalizeImInboundEvent({
      platform: 'WECHAT',
      connectionId: 'c1',
      payload: {
        message_id: 'wx1',
        from_user_id: 'wxu1',
        item_list: [{ type: 1, text_item: { text: 'hi wx' } }],
        context_token: 'secret-ctx',
      },
    });
    expect(wechat[0]).toMatchObject({ externalEventId: 'wx1', externalUserId: 'wxu1', contextToken: 'secret-ctx', routeTypeHint: 'DM' });
    expect(JSON.stringify(sanitizeInboundPayload(wechat[0]))).not.toContain('secret-ctx');
    expect(inboundDedupeHash('wx1')).toHaveLength(64);
  });

  it('Feishu v2 card.action.trigger 与 WeCom EventKey Action Token 归一化', () => {
    const feishu = normalizeImInboundEvent({
      platform: 'FEISHU',
      connectionId: 'c1',
      payload: {
        header: { event_id: 'ev-card-v2', event_type: 'card.action.trigger', token: 'vt-token' },
        event: {
          operator: { open_id: 'ou-v2' },
          action: { tag: 'button', value: { action: 'approve', at: 'action-token-v2' } },
          context: { open_chat_id: 'oc-v2', open_message_id: 'om-v2' },
        },
      },
    });
    expect(feishu[0]).toMatchObject({
      eventKind: 'ACTION_CALLBACK', externalEventId: 'ev-card-v2', externalUserId: 'ou-v2', channelId: 'oc-v2',
      actionToken: 'action-token-v2', messageId: 'om-v2',
    });
    expect(feishu[0].actionPayload).toMatchObject({ action: 'approve', at: 'action-token-v2' });

    const wecom = normalizeImInboundEvent({
      platform: 'WECOM',
      connectionId: 'c1',
      payload: {
        MsgId: 'wm-act-1', FromUserName: 'u1', ChatId: 'u1', Event: 'template_card_event',
        EventKey: JSON.stringify({ at: 'wecom-action-token' }),
      },
    });
    expect(wecom[0]).toMatchObject({
      eventKind: 'ACTION_CALLBACK', actionToken: 'wecom-action-token',
    });
    expect(wecom[0].actionPayload).toMatchObject({ at: 'wecom-action-token' });
  });
});
