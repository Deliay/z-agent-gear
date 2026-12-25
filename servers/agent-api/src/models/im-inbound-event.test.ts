import { describe, it, expect } from 'vitest';
import { ImInboundEvent } from './im-inbound-event.js';

describe('ImInboundEvent model', () => {
  it('declares dedupe unique, retry scan and TTL index', () => {
    expect(ImInboundEvent.collection.name).toBe('iminboundevents');
    expect(ImInboundEvent.schema.path('eventKind').options.enum).toEqual(['MESSAGE', 'ACTION_CALLBACK', 'CHALLENGE', 'OTHER']);
    expect(ImInboundEvent.schema.path('status').options.enum).toEqual(['PENDING', 'PROCESSING', 'DONE', 'FAILED', 'SKIPPED', 'DEAD_LETTER']);
    expect((ImInboundEvent.schema.path('status') as any).defaultValue).toBe('PENDING');
    expect((ImInboundEvent.schema.path('attempts') as any).defaultValue).toBe(0);
    const indexes = ImInboundEvent.schema.indexes();
    const unique = indexes.find(([, opt]) => opt.name === 'uniq_im_inbound_event_external');
    expect(unique?.[1].unique).toBe(true);
    const ttl = indexes.find(([, opt]) => opt.name === 'ttl_im_inbound_event_created_at');
    expect(ttl?.[1].expireAfterSeconds).toBe(604800);
    expect(indexes.some(([, opt]) => opt.name === 'im_inbound_event_status_next_retry')).toBe(true);
  });
});
