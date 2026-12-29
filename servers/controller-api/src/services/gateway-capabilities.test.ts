import { describe, expect, it } from 'vitest';
import { normalizeGatewayCapabilities } from './gateway-capabilities.js';

describe('normalizeGatewayCapabilities', () => {
  it('defaults both flags to false for missing/null/non-object/invalid values', () => {
    const fallback = { concurrentHttp: false, wsProxy: false };
    for (const raw of [undefined, null, 'yes', 42, [], {}, { concurrentHttp: 'true', wsProxy: 1 }, { wsProxy: '1', concurrentHttp: null }]) {
      expect(normalizeGatewayCapabilities(raw)).toEqual(fallback);
    }
  });

  it('normalizes valid partial/boolean values strictly === true', () => {
    expect(normalizeGatewayCapabilities({ concurrentHttp: true })).toEqual({
      concurrentHttp: true,
      wsProxy: false,
    });
    expect(normalizeGatewayCapabilities({ wsProxy: true })).toEqual({
      concurrentHttp: false,
      wsProxy: true,
    });
    expect(normalizeGatewayCapabilities({ concurrentHttp: true, wsProxy: true })).toEqual({
      concurrentHttp: true,
      wsProxy: true,
    });
  });
});
