import { describe, it, expect } from 'vitest';
import { ImConversationMapping } from './im-conversation-mapping.js';

describe('ImConversationMapping model', () => {
  it('declares personal mapping key fields, status default and query indexes', () => {
    expect(ImConversationMapping.collection.name).toBe('imconversationmappings');
    expect(ImConversationMapping.schema.path('status').options.enum).toEqual(['ACTIVE', 'CLOSED']);
    expect((ImConversationMapping.schema.path('status') as any).defaultValue).toBe('ACTIVE');
    for (const field of ['userId', 'tenantId', 'workspaceId', 'appConnectionId', 'channelBindingId', 'botId', 'conversationKey', 'botSessionId']) {
      expect(ImConversationMapping.schema.path(field)).toBeTruthy();
    }
    const active = ImConversationMapping.schema.indexes().find(([, opt]) => opt.name === 'idx_im_conversation_active');
    expect(active?.[0]).toMatchObject({ tenantId: 1, appConnectionId: 1, platform: 1, channelId: 1, threadKey: 1, userId: 1, status: 1 });
    const uniqueActive = ImConversationMapping.schema.indexes().find(([, opt]) => opt.name === 'uniq_im_conversation_mapping_active');
    expect(uniqueActive?.[1]).toMatchObject({ unique: true, partialFilterExpression: { status: 'ACTIVE' } });
    expect(uniqueActive?.[0]).toMatchObject({ tenantId: 1, appConnectionId: 1, platform: 1, channelId: 1, threadKey: 1, userId: 1 });
  });
});
