import { describe, it, expect } from 'vitest';
import {
  buildEventId,
  classifyHttpStatus,
  computeBackoffMs,
  eventPriority,
  truncateLastError,
} from './callback-delivery.js';

describe('callback-delivery helpers', () => {
  it('classifies HTTP statuses (2xx ok, 408/429/5xx retryable, other 4xx permanent)', () => {
    expect(classifyHttpStatus(200)).toEqual({ ok: true, retryable: false });
    expect(classifyHttpStatus(204)).toEqual({ ok: true, retryable: false });
    for (const status of [400, 401, 403, 404, 422]) {
      expect(classifyHttpStatus(status)).toEqual({ ok: false, retryable: false });
    }
    for (const status of [408, 429, 500, 503]) {
      expect(classifyHttpStatus(status)).toEqual({ ok: false, retryable: true });
    }
  });

  it('builds deterministic event ids per event type', () => {
    expect(buildEventId('cloud-host.ready', 'h1', 'c1')).toBe('cloud-host.ready:h1:c1');
    expect(buildEventId('cloud-host.terminal', 'h1', 'c1')).toBe(
      'cloud-host.terminal:h1:c1',
    );
    expect(buildEventId('billing.revoke-by-host', 'h1', 'c1')).toBe(
      'billing.revoke-by-host:h1:c1',
    );
  });

  it('truncates lastError to <=500 chars and strips credentials', () => {
    const raw = `failed Authorization: Bearer secret-token-123 ${'x'.repeat(600)}`;
    const result = truncateLastError(raw);
    expect(result.length).toBeLessThanOrEqual(500);
    expect(result).not.toContain('secret-token-123');
    expect(result).toContain('[REDACTED]');
    expect(truncateLastError(new Error('short error'))).toBe('short error');
  });

  it('orders ready before terminal', () => {
    expect(eventPriority('cloud-host.ready')).toBeLessThan(eventPriority('cloud-host.terminal'));
    expect(eventPriority('cloud-host.ready')).toBe(0);
    expect(eventPriority('cloud-host.terminal')).toBe(1);
  });

  it('computes exponential backoff with bounded base and ±20% jitter', () => {
    expect(computeBackoffMs(1, 60000, () => 0)).toBe(800);
    expect(computeBackoffMs(1, 60000, () => 0.5)).toBe(1000);
    expect(computeBackoffMs(1, 60000, () => 1)).toBe(1200);
    expect(computeBackoffMs(2, 60000, () => 0.5)).toBe(2000);
    expect(computeBackoffMs(3, 60000, () => 0.5)).toBe(4000);
    // base 上限 60000，抖动 ±20%
    expect(computeBackoffMs(10, 60000, () => 0.5)).toBe(60000);
    expect(computeBackoffMs(10, 60000, () => 0)).toBe(48000);
    expect(computeBackoffMs(10, 60000, () => 1)).toBe(72000);
  });
});
