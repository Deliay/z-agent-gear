import { describe, it, expect, vi } from 'vitest';
import { AgentApiClient } from './agent-api-client.js';

describe('AgentApiClient.notifyHarnessRegistryCacheInvalidate', () => {
  it('POST /internal/harness-registry/cache-invalidate 带 Bearer 与 controllerKeyId；失败不抛', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, text: async () => '' })) as unknown as typeof fetch;
    const client = new AgentApiClient({ baseUrl: 'http://agent', token: 'tok', fetchImpl });
    await client.notifyHarnessRegistryCacheInvalidate({ controllerKeyId: 'ck1' });
    expect(fetchImpl).toHaveBeenCalledWith('http://agent/internal/harness-registry/cache-invalidate', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer tok' }),
      body: JSON.stringify({ controllerKeyId: 'ck1' }),
    }));
    const failing = new AgentApiClient({ baseUrl: 'http://agent', token: 'tok', fetchImpl: vi.fn(async () => { throw new Error('down'); }) as never });
    await expect(failing.notifyHarnessRegistryCacheInvalidate({ controllerKeyId: 'ck1' })).resolves.toBeUndefined();
  });
});
