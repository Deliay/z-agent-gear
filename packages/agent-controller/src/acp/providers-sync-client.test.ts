import { describe, it, expect } from 'vitest';
import { buildAcpInitResult, providersSyncHostGateEnabled } from '../socketio-client.js';

describe('providers sync 客户端口径（T-PRVS1）', () => {
  it('主机灰度与门：on/true/1 开启，其余关闭', () => {
    expect(providersSyncHostGateEnabled({ ZAG_ACP_PROVIDERS_SYNC: 'on' } as NodeJS.ProcessEnv)).toBe(true);
    expect(providersSyncHostGateEnabled({ ZAG_ACP_PROVIDERS_SYNC: 'true' } as NodeJS.ProcessEnv)).toBe(true);
    expect(providersSyncHostGateEnabled({ ZAG_ACP_PROVIDERS_SYNC: '1' } as NodeJS.ProcessEnv)).toBe(true);
    expect(providersSyncHostGateEnabled({ ZAG_ACP_PROVIDERS_SYNC: 'off' } as NodeJS.ProcessEnv)).toBe(false);
    expect(providersSyncHostGateEnabled({} as NodeJS.ProcessEnv)).toBe(false);
  });

  it('acp:start:result 透出 providersInjected/providerAccessMode', () => {
    const result = buildAcpInitResult({
      modes: [],
      availableModels: [],
      configOptions: [],
      providersInjected: true,
      providerAccessMode: 'protocol',
    });
    expect(result.providersInjected).toBe(true);
    expect(result.providerAccessMode).toBe('protocol');

    const omitted = buildAcpInitResult({ modes: [], availableModels: [], configOptions: [] });
    expect('providersInjected' in omitted).toBe(false);
    expect('providerAccessMode' in omitted).toBe(false);
  });
});
