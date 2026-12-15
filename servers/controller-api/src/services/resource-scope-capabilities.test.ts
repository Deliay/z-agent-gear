import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeResourceScopeCapabilities } from './resource-scope-capabilities.js';

const fixturePath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../contracts/fixtures/resource-scope-protocol.json',
);
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
  register: {
    capabilities: Record<string, unknown>;
    capabilitiesSupportedNoDocker: Record<string, unknown>;
    capabilitiesUnsupported: Record<string, unknown>;
  };
};

describe('resource-scope-capabilities 归一化（T-WFRS-CTL1）', () => {
  it('合法能力（与跨服务 fixture 同形）原样归一，仅保留白名单字段', () => {
    expect(normalizeResourceScopeCapabilities(fixture.register.capabilities)).toEqual({
      supported: true,
      cgroupV2: true,
      dockerProxy: true,
      platform: 'linux',
    });
    expect(normalizeResourceScopeCapabilities(fixture.register.capabilitiesSupportedNoDocker)).toEqual({
      supported: true,
      cgroupV2: true,
      dockerProxy: false,
      platform: 'linux',
    });
    expect(normalizeResourceScopeCapabilities({
      ...fixture.register.capabilitiesUnsupported,
      extra: 'ignored',
      command: 'rm -rf /',
    })).toEqual({
      supported: false,
      cgroupV2: false,
      dockerProxy: false,
      platform: 'darwin',
    });
  });

  it('platform 仅允许 linux/darwin/win32', () => {
    for (const platform of ['linux', 'darwin', 'win32']) {
      expect(normalizeResourceScopeCapabilities({
        supported: true,
        cgroupV2: true,
        dockerProxy: true,
        platform,
      })).toMatchObject({ platform });
    }
    for (const platform of ['Linux', 'freebsd', 'linux ', '', 'evil-platform-too-long', null, undefined, 123, {}, []]) {
      expect(normalizeResourceScopeCapabilities({
        supported: true,
        cgroupV2: true,
        dockerProxy: true,
        platform,
      })).toBeNull();
    }
  });

  it('布尔严格 === true：字符串 true/1/对象/缺省统一归一 false', () => {
    expect(normalizeResourceScopeCapabilities({
      supported: 'true',
      cgroupV2: 1,
      dockerProxy: true,
      platform: 'linux',
    })).toEqual({
      supported: false,
      cgroupV2: false,
      dockerProxy: true,
      platform: 'linux',
    });
    expect(normalizeResourceScopeCapabilities({ platform: 'win32' })).toEqual({
      supported: false,
      cgroupV2: false,
      dockerProxy: false,
      platform: 'win32',
    });
  });

  it('缺省/旧版/非对象/超长畸形载荷整体归一 null', () => {
    expect(normalizeResourceScopeCapabilities(undefined)).toBeNull();
    expect(normalizeResourceScopeCapabilities(null)).toBeNull();
    expect(normalizeResourceScopeCapabilities('linux')).toBeNull();
    expect(normalizeResourceScopeCapabilities([])).toBeNull();
    expect(normalizeResourceScopeCapabilities({})).toBeNull();
    expect(normalizeResourceScopeCapabilities({
      supported: true,
      cgroupV2: true,
      dockerProxy: true,
    })).toBeNull();
    expect(normalizeResourceScopeCapabilities({
      supported: true,
      cgroupV2: true,
      dockerProxy: true,
      platform: { value: 'linux' },
    })).toBeNull();
  });
});
