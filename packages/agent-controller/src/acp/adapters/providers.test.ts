import { describe, it, expect } from 'vitest';
import { toSetProviderRequest, toWireApi } from './v2-adapter.js';
import { AcpV1Adapter } from './v1-adapter.js';
import type { AcpInitializeResult, GatewayProviderEntry } from './types.js';

const entry: GatewayProviderEntry = {
  id: 'zag',
  name: 'Agent Gear',
  api: 'openai-completions',
  url: 'http://admin-api:8002/v1',
  auth: { type: 'api_key', value: 'zag_sk_test' },
  models: [{ id: 'kimi-k2', contextLength: 262144 }, { id: 'gpt-5.1' }],
  enabled: true,
};

describe('providers/* canonical ↔ SDK wire（T-PRVA1/T-PRVA2）', () => {
  it('T-PRVA1: providers/set 逐字段映射，模型清单经 _meta 透传', () => {
    const wire = toSetProviderRequest(entry);
    expect(wire.providerId).toBe('zag');
    expect(wire.apiType).toBe('openai');
    expect(wire.baseUrl).toBe('http://admin-api:8002/v1');
    expect(wire.headers).toEqual({ Authorization: 'Bearer zag_sk_test' });
    expect(wire._meta).toEqual({
      name: 'Agent Gear',
      models: [{ id: 'kimi-k2', contextLength: 262144 }, { id: 'gpt-5.1' }],
    });
  });

  it('协议族映射：anthropic-messages → anthropic，gemini → google，其余 openai-completions', () => {
    expect(toWireApi('openai-completions')).toBe('openai');
    expect(toWireApi('anthropic-messages')).toBe('anthropic');
    expect(toWireApi('gemini')).toBe('google');
  });

  it('T-PRVA2: v1 适配器不注册 providers 面，调用即 PROVIDERS_UNSUPPORTED', async () => {
    const adapter = new AcpV1Adapter({} as AcpInitializeResult);
    await expect(adapter.listProviders()).rejects.toMatchObject({ code: 'PROVIDERS_UNSUPPORTED' });
    await expect(adapter.setProviders([entry])).rejects.toMatchObject({ code: 'PROVIDERS_UNSUPPORTED' });
    await expect(adapter.disableProviders(['x'])).rejects.toMatchObject({ code: 'PROVIDERS_UNSUPPORTED' });
  });
});
