import { describe, expect, it } from 'vitest';
import {
  buildHumanUnreadFlags,
  countHumanUnread,
  isHumanUnread,
} from './human-unread.js';

describe('人类未读判定（T-WGO10）', () => {
  it('定向给 human 未读、广播未读、定向他人不未读', () => {
    expect(isHumanUnread({ _id: 'm1', senderSlug: 'dev', receiverSlugs: ['human'] }, false)).toBe(
      true,
    );
    expect(isHumanUnread({ _id: 'm2', senderSlug: 'dev', receiverSlugs: [] }, false)).toBe(true);
    expect(isHumanUnread({ _id: 'm3', senderSlug: 'dev', receiverSlugs: ['qa'] }, false)).toBe(
      false,
    );
  });

  it('排除 @人类 自己发送的消息（含广播）', () => {
    expect(isHumanUnread({ _id: 'm1', senderSlug: 'human', receiverSlugs: [] }, false)).toBe(false);
    expect(
      isHumanUnread({ _id: 'm2', senderSlug: 'human', receiverSlugs: ['human'] }, false),
    ).toBe(false);
  });

  it('已读记录排除', () => {
    expect(isHumanUnread({ _id: 'm1', senderSlug: 'dev', receiverSlugs: ['human'] }, true)).toBe(
      false,
    );
  });

  it('聚合计数与单条标记同口径', () => {
    const messages = [
      { _id: 'm1', senderSlug: 'dev', receiverSlugs: [] },
      { _id: 'm2', senderSlug: 'dev', receiverSlugs: ['human'] },
      { _id: 'm3', senderSlug: 'human', receiverSlugs: [] },
      { _id: 'm4', senderSlug: 'dev', receiverSlugs: ['qa'] },
      { _id: 'm5', senderSlug: 'qa', receiverSlugs: ['human'] },
    ];
    expect(countHumanUnread(messages, ['m2'])).toBe(2);
    const flags = buildHumanUnreadFlags(messages, ['m2']);
    expect(flags.count).toBe(2);
    expect(Object.fromEntries(flags.messageUnread)).toEqual({
      m1: true,
      m2: false,
      m3: false,
      m4: false,
      m5: true,
    });
  });
});
