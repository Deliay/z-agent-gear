import { describe, it, expect } from 'vitest';
import {
  FEATURE_IDS,
  extractV1Capabilities,
  extractV2Capabilities,
} from './capabilities.js';

function input(overrides: Record<string, unknown> = {}) {
  return {
    protocolVersion: 2,
    agentInfo: { name: 'fake', version: '1.0.0' },
    agentCapabilities: {},
    authMethods: [],
    clientCapabilities: {},
    configOptions: [],
    modes: [],
    ...overrides,
  };
}

describe('providers.manage 能力归一化（T-PRVC1/T-PRVC2）', () => {
  it('v2 声明 agentCapabilities.providers={} → supported；快照固定 25 项', () => {
    const snapshot = extractV2Capabilities(
      input({ agentCapabilities: { providers: {} } }) as never,
    );
    expect(snapshot.features).toHaveLength(25);
    expect(FEATURE_IDS).toHaveLength(25);
    expect(snapshot.features.map((feature) => feature.id)).toEqual([...FEATURE_IDS]);
    const feature = snapshot.features.find((item) => item.id === 'providers.manage');
    expect(feature?.status).toBe('supported');
  });

  it('v2 未声明/声明 null → unsupported', () => {
    for (const providers of [undefined, null]) {
      const snapshot = extractV2Capabilities(
        input({ agentCapabilities: { providers } }) as never,
      );
      expect(
        snapshot.features.find((item) => item.id === 'providers.manage')?.status,
      ).toBe('unsupported');
    }
  });

  it('v1 恒 unsupported（不做主动探测）', () => {
    const snapshot = extractV1Capabilities(
      input({ protocolVersion: 1, agentCapabilities: { providers: {} } }) as never,
    );
    expect(snapshot.features).toHaveLength(25);
    expect(
      snapshot.features.find((item) => item.id === 'providers.manage')?.status,
    ).toBe('unsupported');
    expect(
      snapshot.features.find((item) => item.id === 'providers.manage')?.detail,
    ).toContain('agentCapabilities.providers');
  });
});
