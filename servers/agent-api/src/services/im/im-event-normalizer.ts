import crypto from 'node:crypto';
import type { ImPlatform } from '../../models/im-app-connection.js';

export type ImInboundEventKind = 'MESSAGE' | 'ACTION_CALLBACK' | 'CHALLENGE' | 'OTHER';
export type ImRouteTypeHint = 'DM' | 'GROUP' | 'CHANNEL';

export interface NormalizedImInboundEvent {
  platform: ImPlatform;
  connectionId: string;
  externalEventId: string;
  eventKind: ImInboundEventKind;
  externalUserId?: string | null;
  displayName?: string | null;
  channelId?: string | null;
  threadKey?: string | null;
  routeTypeHint?: ImRouteTypeHint | null;
  mentionBot: boolean;
  text?: string | null;
  actionPayload?: Record<string, unknown> | null;
  actionToken?: string | null;
  messageId?: string | null;
  qqMsgId?: string | null;
  contextToken?: string | null;
  callbackToken?: string | null;
  rawType?: string | null;
  challenge?: string | null;
  opcode?: number | null;
}

export interface NormalizeInput {
  platform: ImPlatform;
  connectionId: string;
  payload: Record<string, unknown>;
  eventKindHint?: ImInboundEventKind;
}

function hashId(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function stableId(...parts: Array<unknown>): string {
  return parts.map((part) => String(part ?? '')).join(':');
}

/** 仅输出哈希的稳定事件 id：禁止把 Action Token / 验证令牌 / 正文拼入持久化 externalEventId */
function hashedId(prefix: string, ...parts: Array<unknown>): string {
  return `${prefix}-${hashId(parts.map((part) => String(part ?? '')).join('|')).slice(0, 32)}`;
}

function parseSlack(input: NormalizeInput): NormalizedImInboundEvent[] {
  const payload = input.payload;
  const type = String(payload.type ?? '');

  if (type === 'url_verification') {
    return [
      {
        platform: 'SLACK',
        connectionId: input.connectionId,
        externalEventId: hashedId('slack-challenge', payload.challenge),
        eventKind: 'CHALLENGE',
        mentionBot: false,
        challenge: typeof payload.challenge === 'string' ? payload.challenge : null,
        rawType: type,
      },
    ];
  }

  if (type === 'event_callback') {
    const event = (payload.event ?? {}) as Record<string, unknown>;
    const eventId =
      (typeof payload.event_id === 'string' && payload.event_id) ||
      stableId(payload.team_id, event.event_ts ?? event.ts);
    if (event.bot_id || event.subtype === 'bot_message') return [];
    if (!['message', 'app_mention'].includes(String(event.type ?? ''))) return [];
    const text = typeof event.text === 'string' ? event.text : '';
    const channelType = String(event.channel_type ?? '');
    const isIm = channelType === 'im' || String(event.channel ?? '').startsWith('D');
    return [
      {
        platform: 'SLACK',
        connectionId: input.connectionId,
        externalEventId: eventId,
        eventKind: 'MESSAGE',
        externalUserId: typeof event.user === 'string' ? event.user : null,
        channelId: typeof event.channel === 'string' ? event.channel : null,
        threadKey: typeof event.thread_ts === 'string' ? event.thread_ts : null,
        routeTypeHint: isIm ? 'DM' : channelType === 'channel' ? 'CHANNEL' : 'GROUP',
        mentionBot: String(event.type) === 'app_mention' || /<@[A-Z0-9]+>/.test(text),
        text,
        messageId: typeof event.ts === 'string' ? event.ts : null,
        rawType: String(event.type ?? 'message'),
      },
    ];
  }

  // Slack interactions (block_actions / view_submission)
  if (payload.user || payload.actions) {
    const user = (payload.user ?? {}) as Record<string, unknown>;
    const channel = (payload.channel ?? {}) as Record<string, unknown>;
    const actions = Array.isArray(payload.actions) ? (payload.actions as Array<Record<string, unknown>>) : [];
    const action = actions[0] ?? {};
    const rawValue = action.value ?? action.selected_option ?? payload.value;
    let parsedValue: Record<string, unknown> = {};
    if (typeof rawValue === 'string') {
      try {
        const parsed = JSON.parse(rawValue);
        if (parsed && typeof parsed === 'object') parsedValue = parsed as Record<string, unknown>;
        else parsedValue = { value: rawValue };
      } catch {
        parsedValue = { value: rawValue };
      }
    } else if (rawValue && typeof rawValue === 'object') {
      parsedValue = rawValue as Record<string, unknown>;
    }
    const actionToken = typeof parsedValue.at === 'string' ? parsedValue.at : null;
    const message = (payload.message ?? {}) as Record<string, unknown>;
    return [
      {
        platform: 'SLACK',
        connectionId: input.connectionId,
        externalEventId: hashedId(
          'slack-action',
          user.id,
          action.action_ts,
          action.action_id,
          message.ts,
          payload.trigger_id,
        ),
        eventKind: 'ACTION_CALLBACK',
        externalUserId: typeof user.id === 'string' ? user.id : null,
        displayName: typeof user.username === 'string' ? user.username : null,
        channelId: typeof channel.id === 'string' ? channel.id : null,
        threadKey:
          typeof message.thread_ts === 'string'
            ? message.thread_ts
            : typeof message.ts === 'string'
              ? message.ts
              : null,
        routeTypeHint: typeof channel.id === 'string' && channel.id.startsWith('D') ? 'DM' : null,
        mentionBot: true,
        actionPayload: {
          action: parsedValue.action ?? action.action_id ?? null,
          optionId: parsedValue.optionId ?? parsedValue.option ?? (action.selected_option as Record<string, unknown> | undefined)?.value ?? null,
          at: actionToken,
          value: parsedValue,
          input: parsedValue.input ?? null,
          reason: parsedValue.reason ?? null,
          responseUrl: payload.response_url ?? null,
          messageTs: message.ts ?? null,
          triggerId: payload.trigger_id ?? null,
        },
        actionToken,
        callbackToken: payload.token ? String(payload.token) : null,
        messageId: typeof message.ts === 'string' ? message.ts : null,
        rawType: type || 'block_actions',
      },
    ];
  }

  return [];
}

function parseFeishu(input: NormalizeInput): NormalizedImInboundEvent[] {
  const payload = input.payload;
  const header = (payload.header ?? {}) as Record<string, unknown>;
  const eventType = String(header.event_type ?? payload.type ?? '');

  if (eventType === 'url_verification' || payload.type === 'url_verification') {
    return [
      {
        platform: 'FEISHU',
        connectionId: input.connectionId,
        externalEventId: hashedId('feishu-challenge', payload.challenge ?? payload.token),
        eventKind: 'CHALLENGE',
        mentionBot: false,
        challenge: typeof payload.challenge === 'string' ? payload.challenge : null,
        callbackToken: typeof payload.token === 'string' ? payload.token : null,
        rawType: 'url_verification',
      },
    ];
  }

  // Card callback shape (v1 顶层 action/open_id 与 v2 card.action.trigger: event.action/event.operator.open_id)
  const eventObj = (payload.event ?? {}) as Record<string, unknown>;
  const isCardAction =
    Boolean(payload.action) ||
    Boolean(payload.open_id) ||
    Boolean(eventObj.action) ||
    /card\.action/i.test(eventType);
  if (isCardAction) {
    const action = (payload.action ?? eventObj.action ?? {}) as Record<string, unknown>;
    const operator = (payload.operator ?? eventObj.operator ?? {}) as Record<string, unknown>;
    const contextObj = (payload.context ?? eventObj.context ?? {}) as Record<string, unknown>;
    const value = (action.value ?? payload.value ?? {}) as Record<string, unknown>;
    let parsedValue: Record<string, unknown> = value;
    if (typeof value === 'string') {
      try {
        parsedValue = JSON.parse(value) as Record<string, unknown>;
      } catch {
        parsedValue = { value };
      }
    }
    const actionToken =
      typeof parsedValue.at === 'string'
        ? parsedValue.at
        : typeof parsedValue.key === 'string' && parsedValue.key.includes('.')
          ? parsedValue.key
          : null;
    const openId = payload.open_id ?? payload.openId ?? operator.open_id ?? eventObj.open_id;
    const channelId =
      (payload.open_chat_id as string) ??
      (contextObj.open_chat_id as string) ??
      (payload.chat_id as string) ??
      null;
    const cardToken =
      (typeof payload.token === 'string' && payload.token) ||
      (typeof eventObj.token === 'string' && eventObj.token) ||
      (typeof header.token === 'string' && header.token) ||
      null;
    return [
      {
        platform: 'FEISHU',
        connectionId: input.connectionId,
        externalEventId:
          (typeof header.event_id === 'string' && header.event_id) ||
          hashedId(
            'feishu-action',
            openId,
            action.tag ?? action.name ?? action.action_id,
            actionToken,
            contextObj.open_message_id,
          ),
        eventKind: 'ACTION_CALLBACK',
        externalUserId: typeof openId === 'string' ? openId : null,
        channelId,
        mentionBot: true,
        actionPayload: {
          action: parsedValue.action ?? action.tag ?? action.name ?? action.action_id ?? null,
          optionId: parsedValue.optionId ?? parsedValue.option ?? null,
          at: actionToken,
          value: parsedValue,
          input: parsedValue.input ?? (eventObj.input as unknown) ?? null,
          reason: parsedValue.reason ?? null,
        },
        actionToken,
        callbackToken: cardToken,
        messageId: typeof contextObj.open_message_id === 'string' ? contextObj.open_message_id : null,
        rawType: eventType || 'card.action.trigger',
      },
    ];
  }

  const event = (payload.event ?? {}) as Record<string, unknown>;
  const message = (event.message ?? {}) as Record<string, unknown>;
  const sender = (event.sender ?? {}) as Record<string, unknown>;
  const senderId = (sender.sender_id ?? {}) as Record<string, unknown>;
  const externalUserId =
    (typeof senderId.open_id === 'string' && senderId.open_id) ||
    (typeof senderId.user_id === 'string' && senderId.user_id) ||
    (typeof senderId.union_id === 'string' && senderId.union_id) ||
    null;
  const eventId =
    (typeof header.event_id === 'string' && header.event_id) ||
    (typeof payload.uuid === 'string' && payload.uuid) ||
    hashedId('feishu', message.message_id, externalUserId, message.create_time);
  if (!event.message) {
    return [
      {
        platform: 'FEISHU',
        connectionId: input.connectionId,
        externalEventId: eventId,
        eventKind: 'OTHER',
        externalUserId,
        mentionBot: false,
        rawType: eventType,
      },
    ];
  }
  let text = '';
  const contentRaw = message.content;
  if (typeof contentRaw === 'string') {
    try {
      const content = JSON.parse(contentRaw) as Record<string, unknown>;
      text = typeof content.text === 'string' ? content.text : JSON.stringify(content);
    } catch {
      text = contentRaw;
    }
  }
  const chatType = String(message.chat_type ?? '');
  const mentions = Array.isArray(message.mentions) ? message.mentions : [];
  return [
    {
      platform: 'FEISHU',
      connectionId: input.connectionId,
      externalEventId: eventId,
      eventKind: 'MESSAGE',
      externalUserId,
      channelId: (message.chat_id as string) ?? null,
      threadKey: (message.thread_id as string) ?? (message.root_id as string) ?? null,
      routeTypeHint: chatType === 'p2p' ? 'DM' : 'GROUP',
      mentionBot: mentions.length > 0 || eventType.includes('mention') || /@_user_1/.test(text),
      text,
      messageId: (message.message_id as string) ?? null,
      rawType: eventType || 'im.message.receive_v1',
    },
  ];
}

function parseQq(input: NormalizeInput): NormalizedImInboundEvent[] {
  const payload = input.payload;
  const op = typeof payload.op === 'number' ? payload.op : null;
  if (op === 13) {
    return [
      {
        platform: 'QQ',
        connectionId: input.connectionId,
        externalEventId: hashedId('qq-op13', (payload.d as Record<string, unknown>)?.event_ts),
        eventKind: 'CHALLENGE',
        mentionBot: false,
        opcode: 13,
        actionPayload: payload as Record<string, unknown>,
        rawType: 'op13',
      },
    ];
  }
  const d = (payload.d ?? payload) as Record<string, unknown>;
  const author = (d.author ?? {}) as Record<string, unknown>;
  if (author.bot) return [];
  const t = String(payload.t ?? d.event_type ?? '');
  const isInteraction = t === 'INTERACTION_CREATE' || d.type === 'interaction';
  const externalUserId =
    (typeof author.user_openid === 'string' && author.user_openid) ||
    (typeof author.id === 'string' && author.id) ||
    (typeof author.member_openid === 'string' && author.member_openid) ||
    (typeof d.member_openid === 'string' && d.member_openid) ||
    (typeof d.user_openid === 'string' && d.user_openid) ||
    (typeof d.user_id === 'string' && d.user_id) ||
    null;

  // 官方目标类型建模：C2C=DM；GROUP_AT_MESSAGE_CREATE/GROUP_MESSAGE_CREATE=GROUP；
  // AT_MESSAGE_CREATE/MESSAGE_CREATE（guild/channel）=CHANNEL。DM 不把 externalUserId 当 channelId。
  const isGroupEvent = t === 'GROUP_AT_MESSAGE_CREATE' || t === 'GROUP_MESSAGE_CREATE' || Boolean(d.group_openid);
  const isGuildChannel = Boolean(d.channel_id || d.guild_id) || t === 'AT_MESSAGE_CREATE' || t === 'MESSAGE_CREATE';
  const isC2c = t === 'C2C_MESSAGE_CREATE' || (!isGroupEvent && !isGuildChannel && Boolean(d.user_openid || d.user_id || author.user_openid));
  const routeTypeHint: ImRouteTypeHint = isGroupEvent
    ? 'GROUP'
    : isGuildChannel
      ? 'CHANNEL'
      : 'DM';
  const channelId = isGroupEvent
    ? (typeof d.group_openid === 'string' ? d.group_openid : null)
    : isGuildChannel
      ? (typeof d.channel_id === 'string'
          ? d.channel_id
          : typeof d.guild_id === 'string'
            ? d.guild_id
            : null)
      : null;
  const mentionBot =
    t === 'GROUP_AT_MESSAGE_CREATE' ||
    t === 'AT_MESSAGE_CREATE' ||
    (Array.isArray(d.mentions) && (d.mentions as unknown[]).length > 0) ||
    /<@!?[0-9A-Za-z_-]+>/.test(String(d.content ?? '')) ||
    /@bot\b/i.test(String(d.content ?? ''));
  const eventId = String(
    payload.id ??
      d.id ??
      d.msg_id ??
      hashedId('qq', t, externalUserId, d.timestamp, channelId, String(d.content ?? '').slice(0, 64)),
  );

  if (isInteraction) {
    const data = (d.data ?? d) as Record<string, unknown>;
    let resolved: Record<string, unknown> = {};
    const rawValue = data.value ?? data.action ?? d.value;
    if (typeof rawValue === 'string') {
      try {
        resolved = JSON.parse(rawValue) as Record<string, unknown>;
      } catch {
        resolved = { value: rawValue };
      }
    } else if (rawValue && typeof rawValue === 'object') {
      resolved = rawValue as Record<string, unknown>;
    }
    return [
      {
        platform: 'QQ',
        connectionId: input.connectionId,
        externalEventId: eventId,
        eventKind: 'ACTION_CALLBACK',
        externalUserId,
        channelId,
        routeTypeHint,
        mentionBot: true,
        actionPayload: {
          action: resolved.action ?? data.action ?? null,
          optionId: resolved.optionId ?? data.optionId ?? null,
          at: resolved.at ?? null,
          value: resolved,
          input: resolved.input ?? null,
          reason: resolved.reason ?? null,
          interactionId: d.id ?? data.id ?? null,
        },
        actionToken: typeof resolved.at === 'string' ? resolved.at : null,
        messageId: typeof d.id === 'string' ? d.id : null,
        qqMsgId: typeof d.msg_id === 'string' ? d.msg_id : null,
        rawType: t || 'INTERACTION_CREATE',
      },
    ];
  }

  const supportedTypes = new Set([
    'MESSAGE_CREATE',
    'AT_MESSAGE_CREATE',
    'GROUP_AT_MESSAGE_CREATE',
    'GROUP_MESSAGE_CREATE',
    'C2C_MESSAGE_CREATE',
    'MESSAGE_REACTION_ADD',
    '',
  ]);
  if (!supportedTypes.has(t) && !d.content) {
    return [
      {
        platform: 'QQ',
        connectionId: input.connectionId,
        externalEventId: eventId,
        eventKind: 'OTHER',
        externalUserId,
        channelId,
        routeTypeHint,
        mentionBot: false,
        rawType: t,
      },
    ];
  }
  return [
    {
      platform: 'QQ',
      connectionId: input.connectionId,
      externalEventId: eventId,
      eventKind: 'MESSAGE',
      externalUserId,
      displayName:
        typeof author.username === 'string'
          ? author.username
          : typeof author.nickname === 'string'
            ? author.nickname
            : null,
      channelId,
      threadKey: isGuildChannel && typeof d.channel_id === 'string' ? d.channel_id : null,
      routeTypeHint,
      mentionBot: isC2c ? false : mentionBot,
      text: typeof d.content === 'string' ? d.content.trim() : '',
      messageId: typeof d.id === 'string' ? d.id : null,
      qqMsgId: typeof d.id === 'string' ? d.id : null,
      rawType: t || 'MESSAGE_CREATE',
    },
  ];
}

function xmlField(xml: string, tag: string): string | null {
  const match = new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`).exec(xml);
  return match ? match[1] : null;
}

function parseWecom(input: NormalizeInput): NormalizedImInboundEvent[] {
  const payload = input.payload;
  let parsed: Record<string, unknown> = {};
  if (typeof payload._xml === 'string') {
    const xml = payload._xml;
    parsed = {
      MsgId: xmlField(xml, 'MsgId'),
      FromUserName: xmlField(xml, 'FromUserName'),
      ToUserName: xmlField(xml, 'ToUserName'),
      MsgType: xmlField(xml, 'MsgType'),
      Content: xmlField(xml, 'Content'),
      ChatId: xmlField(xml, 'ChatId'),
      AgentID: xmlField(xml, 'AgentID'),
      Event: xmlField(xml, 'Event'),
      EventKey: xmlField(xml, 'EventKey'),
      Token: xmlField(xml, 'Token'),
      EchoStr: xmlField(xml, 'EchoStr'),
    };
  } else {
    parsed = payload;
  }
  const msgType = String(parsed.MsgType ?? parsed.msgtype ?? parsed.type ?? '');
  const from = (parsed.FromUserName ?? parsed.from ?? parsed.userid ?? null) as string | null;
  const chatId = (parsed.ChatId ?? parsed.chatid ?? parsed.chat_id ?? from) as string | null;
  const msgId = (parsed.MsgId ?? parsed.msgid ?? parsed.id ?? hashedId('wecom', from, parsed.CreateTime, parsed.Content)) as string;
  if (String(parsed.Event ?? '').toLowerCase() === 'template_card_event' || parsed.action || parsed.card) {
    const action = (parsed.action ?? parsed) as Record<string, unknown>;
    const value = (action.value ?? {}) as Record<string, unknown>;
    let parsedValue = value;
    if (typeof value === 'string') {
      try {
        parsedValue = JSON.parse(value) as Record<string, unknown>;
      } catch {
        parsedValue = { value };
      }
    }
    const eventKeyRaw = parsed.EventKey ?? parsed.event_key ?? parsed.key;
    let actionToken = typeof parsedValue.at === 'string' ? parsedValue.at : null;
    if (typeof eventKeyRaw === 'string' && eventKeyRaw) {
      let keyParsed: unknown = null;
      try {
        keyParsed = JSON.parse(eventKeyRaw);
      } catch {
        keyParsed = null;
      }
      if (keyParsed && typeof keyParsed === 'object' && !Array.isArray(keyParsed)) {
        parsedValue = { ...parsedValue, ...(keyParsed as Record<string, unknown>) };
        if (typeof parsedValue.at === 'string') actionToken = parsedValue.at;
        else if (typeof parsedValue.key === 'string' && parsedValue.key.includes('.')) actionToken = parsedValue.key;
      } else if (eventKeyRaw.includes('.')) {
        actionToken = eventKeyRaw;
        parsedValue = { ...parsedValue, at: eventKeyRaw };
      }
    }
    return [
      {
        platform: 'WECOM',
        connectionId: input.connectionId,
        externalEventId: hashedId(
          'wecom-action',
          msgId,
          typeof eventKeyRaw === 'string' ? eventKeyRaw : actionToken,
          actionToken,
        ),
        eventKind: 'ACTION_CALLBACK',
        externalUserId: from,
        channelId: chatId,
        routeTypeHint: chatId && chatId !== from ? 'GROUP' : 'DM',
        mentionBot: true,
        actionPayload: {
          action: parsedValue.action ?? action.event ?? parsed.EventKey ?? null,
          optionId: parsedValue.optionId ?? null,
          at: actionToken,
          value: parsedValue,
          input: parsedValue.input ?? null,
          reason: parsedValue.reason ?? null,
        },
        actionToken,
        messageId: typeof parsed.msgid === 'string' ? parsed.msgid : msgId,
        rawType: String(parsed.Event ?? 'template_card_event'),
      },
    ];
  }
  const content = String(parsed.Content ?? parsed.content ?? parsed.text ?? '');
  return [
    {
      platform: 'WECOM',
      connectionId: input.connectionId,
      externalEventId: msgId,
      eventKind: msgType === 'event' ? 'OTHER' : 'MESSAGE',
      externalUserId: from,
      channelId: chatId,
      routeTypeHint: chatId && from && chatId !== from ? 'GROUP' : 'DM',
      mentionBot: msgType === 'event' || content.includes('@'),
      text: content,
      messageId: typeof parsed.MsgId === 'string' ? parsed.MsgId : msgId,
      rawType: msgType,
    },
  ];
}

function parseWechat(input: NormalizeInput): NormalizedImInboundEvent[] {
  const payload = input.payload;
  const messages = Array.isArray(payload.msgs)
    ? (payload.msgs as Array<Record<string, unknown>>)
    : payload.message
      ? [payload.message as Record<string, unknown>]
      : [payload];
  const results: NormalizedImInboundEvent[] = [];
  for (const msg of messages) {
    if (msg.from_user_id && msg.to_user_id && msg.from_user_id === msg.to_user_id) continue;
    const items = Array.isArray(msg.item_list) ? (msg.item_list as Array<Record<string, unknown>>) : [];
    const textItem = items.find((item) => item.type === 1 || item.text_item) as
      | { text_item?: { text?: string } }
      | undefined;
    const text =
      textItem?.text_item?.text ??
      (typeof msg.text === 'string' ? msg.text : '');
    const externalUserId =
      (typeof msg.from_user_id === 'string' && msg.from_user_id) ||
      (typeof msg.fromUserId === 'string' && msg.fromUserId) ||
      (typeof msg.ilink_user_id === 'string' && msg.ilink_user_id) ||
      (typeof msg.user_id === 'string' && msg.user_id) ||
      null;
    const messageId =
      (typeof msg.message_id === 'string' && msg.message_id) ||
      (typeof msg.msg_id === 'string' && msg.msg_id) ||
      (typeof msg.id === 'string' && msg.id) ||
      hashedId('wechat', externalUserId, msg.create_time, text);
    results.push({
      platform: 'WECHAT',
      connectionId: input.connectionId,
      externalEventId: messageId,
      eventKind: 'MESSAGE',
      externalUserId,
      channelId: externalUserId,
      threadKey: null,
      routeTypeHint: 'DM',
      mentionBot: true,
      text,
      messageId,
      contextToken:
        typeof msg.context_token === 'string'
          ? msg.context_token
          : typeof payload.context_token === 'string'
            ? payload.context_token
            : null,
      rawType: 'message',
    });
  }
  return results;
}

export function normalizeImInboundEvent(input: NormalizeInput): NormalizedImInboundEvent[] {
  try {
    let events: NormalizedImInboundEvent[];
    switch (input.platform) {
      case 'SLACK':
        events = parseSlack(input);
        break;
      case 'FEISHU':
        events = parseFeishu(input);
        break;
      case 'QQ':
        events = parseQq(input);
        break;
      case 'WECOM':
        events = parseWecom(input);
        break;
      case 'WECHAT':
        events = parseWechat(input);
        break;
      default:
        events = [];
    }
    if (input.eventKindHint) {
      for (const event of events) {
        if (event.eventKind === 'OTHER') event.eventKind = input.eventKindHint;
      }
    }
    return events.filter((event) => event.externalEventId && event.externalEventId.length <= 256);
  } catch {
    return [];
  }
}

/**
 * 入站事件持久化载荷白名单（contracts/im-webhook.md §6）：仅保留路由/去重所需的非敏感元数据；
 * 消息正文、Action Token/回调验证 token、完整 actionPayload（按钮 value/at）与短码不入库，
 * 由 Redis 加密 sidecar 短时承载供 Worker 处理。
 */
export function extractInboundSensitivePayload(event: NormalizedImInboundEvent): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  if (event.text !== undefined && event.text !== null) result.text = String(event.text);
  if (event.actionPayload) result.actionPayload = event.actionPayload;
  if (event.actionToken) result.actionToken = event.actionToken;
  if (event.callbackToken) result.callbackToken = event.callbackToken;
  return result;
}

function trimString(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return null;
  const text = String(value);
  return text.length > max ? text.slice(0, max) : text;
}

export function sanitizeInboundPayload(event: NormalizedImInboundEvent): Record<string, unknown> {
  const minimal: Record<string, unknown> = {
    platform: event.platform,
    connectionId: event.connectionId,
    externalEventId: trimString(event.externalEventId, 256),
    eventKind: event.eventKind,
    externalUserId: trimString(event.externalUserId, 256),
    displayName: trimString(event.displayName, 128),
    sensitiveSidecarRequired: Object.keys(extractInboundSensitivePayload(event)).length > 0,
    channelId: trimString(event.channelId, 256),
    threadKey: trimString(event.threadKey, 256),
    routeTypeHint: event.routeTypeHint ?? null,
    mentionBot: Boolean(event.mentionBot),
    messageId: trimString(event.messageId, 256),
    qqMsgId: trimString(event.qqMsgId, 256),
    rawType: trimString(event.rawType, 64),
    ...(event.opcode !== undefined && event.opcode !== null ? { opcode: event.opcode } : {}),
  };
  const maxBytes = 64 * 1024;
  if (Buffer.byteLength(JSON.stringify(minimal), 'utf8') <= maxBytes) {
    return minimal;
  }
  // 超限时按固定顺序丢弃可选元数据，仍超限则继续裁剪长字符串（硬上限 64KB）
  delete minimal.rawType;
  delete minimal.threadKey;
  delete minimal.messageId;
  delete minimal.qqMsgId;
  delete minimal.opcode;
  // displayName 保留在可恢复载荷中（长度受控，非令牌/正文），避免绑定后昵称丢失
  if (Buffer.byteLength(JSON.stringify(minimal), 'utf8') <= maxBytes) return minimal;
  delete minimal.routeTypeHint;
  minimal.threadKey = null;
  minimal.messageId = null;
  minimal.qqMsgId = null;
  const shrink = (field: string, max: number) => {
    const value = minimal[field];
    if (typeof value === 'string' && value.length > max) minimal[field] = value.slice(0, max);
  };
  shrink('externalUserId', 64);
  shrink('displayName', 128);
  shrink('channelId', 64);
  shrink('threadKey', 64);
  shrink('messageId', 64);
  shrink('qqMsgId', 64);
  shrink('externalEventId', 128);
  if (Buffer.byteLength(JSON.stringify(minimal), 'utf8') <= maxBytes) return minimal;
  return {
    platform: event.platform,
    connectionId: trimString(event.connectionId, 64),
    externalEventId: trimString(event.externalEventId, 128),
    eventKind: event.eventKind,
    externalUserId: trimString(event.externalUserId, 64),
    displayName: trimString(event.displayName, 128),
    sensitiveSidecarRequired: Object.keys(extractInboundSensitivePayload(event)).length > 0,
    channelId: trimString(event.channelId, 64),
    mentionBot: Boolean(event.mentionBot),
  };
}

export function inboundDedupeHash(eventId: string): string {
  return hashId(eventId);
}
