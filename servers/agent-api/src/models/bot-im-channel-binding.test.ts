import { describe, it, expect } from 'vitest';
import { BotImChannelBinding } from './bot-im-channel-binding.js';

describe('BotImChannelBinding model', () => {
  it('hard delete (no deletedAt), route enum/defaults/unique index, workspace scoped', () => {
    expect(BotImChannelBinding.collection.name).toBe('botimchannelbindings');
    expect(BotImChannelBinding.schema.path('deletedAt')).toBeUndefined();
    expect(BotImChannelBinding.schema.path('routeType').options.enum).toEqual(['DM', 'GROUP', 'CHANNEL']);
    expect((BotImChannelBinding.schema.path('enabled') as any).defaultValue).toBe(true);
    expect((BotImChannelBinding.schema.path('redactSensitiveContent') as any).defaultValue).toBe(true);
    const unique = BotImChannelBinding.schema.indexes().find(([, opt]) => opt.name === 'uniq_bot_im_channel_binding_route');
    expect(unique?.[1].unique).toBe(true);
    expect(unique?.[0]).toMatchObject({ tenantId: 1, appConnectionId: 1, platform: 1, routeType: 1, channelId: 1 });
  });
});
