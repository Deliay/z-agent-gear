import { describe, it, expect } from 'vitest';
import {
  bindGatewayEntries,
  projectProvisionToEntries,
} from './gateway-provider-assembly.js';
import type { ModelProvision } from './model-provision.js';
import { sessionSupportsProviders } from './providers-sync-push.js';

const provision: ModelProvision = {
  providers: [
    {
      vendorId: 'zag',
      displayName: 'Agent Gear',
      models: [{ id: 'kimi-k2', contextLength: 262144 }, { id: 'gpt-5.1' }],
    },
    {
      vendorId: '66a000000000000000000001',
      displayName: 'My Provider',
      models: [{ id: 'custom-model' }],
    },
  ],
};

describe('GatewayProviderSpec 装配投影（T-PRVAS1）', () => {
  it('entries 与 ModelProvision 同序同口径：zag 恒首位、contextLength 仅正整数值携带', () => {
    const entries = projectProvisionToEntries(provision);
    expect(entries.map((entry) => entry.id)).toEqual([
      'zag',
      '66a000000000000000000001',
    ]);
    expect(entries[0].name).toBe('Agent Gear');
    expect(entries[1].name).toBe('My Provider');
    expect(entries[0].api).toBe('openai-completions');
    expect(entries[0].models).toEqual([
      { id: 'kimi-k2', contextLength: 262144 },
      { id: 'gpt-5.1' },
    ]);
    expect(entries.every((entry) => entry.enabled === true)).toBe(true);
  });

  it('绑定网关入口与会话级 Token：顶层 token 与每个 entry auth 同值', () => {
    const entries = bindGatewayEntries(provision, {
      baseUrl: 'http://admin-api:8002/v1',
      token: 'zag_sk_test',
    });
    for (const entry of entries) {
      expect(entry.url).toBe('http://admin-api:8002/v1');
      expect(entry.auth).toEqual({ type: 'api_key', value: 'zag_sk_test' });
    }
  });
});

describe('动态同步候选过滤（T-PRVPUSH1）', () => {
  it('仅 providers.manage=supported 的会话参与下发', () => {
    expect(
      sessionSupportsProviders({
        agentCapabilities: {
          features: [{ id: 'providers.manage', status: 'supported' }],
        },
      }),
    ).toBe(true);
    expect(
      sessionSupportsProviders({
        agentCapabilities: {
          features: [{ id: 'providers.manage', status: 'unsupported' }],
        },
      }),
    ).toBe(false);
    expect(sessionSupportsProviders({ agentCapabilities: null })).toBe(false);
    expect(sessionSupportsProviders({})).toBe(false);
  });
});
