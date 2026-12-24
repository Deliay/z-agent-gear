import { describe, it, expect } from 'vitest';
import { CallbackOutbox } from './callback-outbox.js';

describe('CallbackOutbox model', () => {
  it('defines cloudcallbackoutbox collection with field defaults and no timestamps', () => {
    const schema = CallbackOutbox.schema;
    expect(schema.get('collection')).toBe('cloudcallbackoutbox');
    expect((schema.get('timestamps') as boolean | undefined) ?? false).toBe(false);

    const defaults = (CallbackOutbox.schema.path('eventId') as unknown as { isRequired: boolean }).isRequired;
    expect(defaults).toBe(true);
    expect((schema.path('delivered') as unknown as { options: { default: unknown } }).options.default).toBe(false);
    expect((schema.path('failed') as unknown as { options: { default: unknown } }).options.default).toBe(false);
    expect((schema.path('attempts') as unknown as { options: { default: unknown } }).options.default).toBe(0);
    expect((schema.path('claimedAt') as unknown as { options: { default: unknown } }).options.default).toBe(null);
    expect((schema.path('claimedBy') as unknown as { options: { default: unknown } }).options.default).toBe(null);
    expect((schema.path('lastError') as unknown as { options: { default: unknown } }).options.default).toBe(null);
    expect((schema.path('deliveredAt') as unknown as { options: { default: unknown } }).options.default).toBe(null);

    const doc = new CallbackOutbox({
      eventId: 'cloud-host.ready:h1:c1',
      target: 'agent-api',
      eventType: 'cloud-host.ready',
      hostId: 'h1',
      containerId: 'c1',
      payload: {},
    });
    expect(doc.delivered).toBe(false);
    expect(doc.failed).toBe(false);
    expect(doc.attempts).toBe(0);
    expect(doc.nextAttemptAt).toBeInstanceOf(Date);
    expect(doc.createdAt).toBeInstanceOf(Date);
  });

  it('declares exactly 4 named indexes (unique eventId, claim, target-host order, TTL)', () => {
    const indexes = CallbackOutbox.schema.indexes() as Array<[Record<string, unknown>, Record<string, unknown>]>;
    const byName = new Map(indexes.map(([keys, options]) => [String(options.name), { keys, options }]));
    expect(byName.size).toBe(4);
    expect(indexes.filter(([, options]) => (options as { unique?: boolean }).unique).length).toBe(1);

    expect(byName.get('uniq_cloud_callback_event')).toEqual({
      keys: { eventId: 1 },
      options: expect.objectContaining({ unique: true }),
    });
    expect(byName.get('cloud_callback_claim')?.keys).toEqual({
      delivered: 1,
      failed: 1,
      nextAttemptAt: 1,
      createdAt: 1,
    });
    expect(byName.get('cloud_callback_target_host_order')?.keys).toEqual({
      target: 1,
      hostId: 1,
      delivered: 1,
      failed: 1,
      createdAt: 1,
    });
    expect(byName.get('cloud_callback_delivered_ttl')).toEqual({
      keys: { deliveredAt: 1 },
      options: expect.objectContaining({ expireAfterSeconds: 2592000 }),
    });

    const eventIdIndexes = indexes.filter(([keys]) => Object.keys(keys).length === 1 && keys.eventId === 1);
    expect(eventIdIndexes).toHaveLength(1);
  });
});
