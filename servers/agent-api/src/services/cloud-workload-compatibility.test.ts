import { describe, it, expect } from 'vitest';
import {
  assertWorkloadCompatibleWithContainer,
  resolveHostContainerKey,
} from './cloud-workload-compatibility.js';
import {
  DEFAULT_CONTAINER_KEY,
  resolveWorkloadContainerKeyMap,
  type CloudWorkloadCatalogItem,
} from './cloud-workload-catalog.js';

function item(overrides: Partial<CloudWorkloadCatalogItem> & { id: string; name: string }): CloudWorkloadCatalogItem {
  return {
    displayName: overrides.name,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    workloadKind: 'standard',
    initScript: null,
    ...overrides,
  };
}

describe('cloud-workload-compatibility (T-AG-NPF-COMP1)', () => {
  it('resolveHostContainerKey 归一非空字符串并回退 ubuntu-container', () => {
    expect(DEFAULT_CONTAINER_KEY).toBe('ubuntu-container');
    expect(resolveHostContainerKey({ containerKey: '  nixos-container  ' })).toBe(
      'nixos-container',
    );
    expect(resolveHostContainerKey({ containerKey: 'custom-key' })).toBe('custom-key');
    expect(resolveHostContainerKey({})).toBe('ubuntu-container');
    expect(resolveHostContainerKey({ containerKey: null })).toBe('ubuntu-container');
    expect(resolveHostContainerKey({ containerKey: '' })).toBe('ubuntu-container');
    expect(resolveHostContainerKey({ containerKey: '   ' })).toBe('ubuntu-container');
    expect(resolveHostContainerKey({ containerKey: 123 })).toBe('ubuntu-container');
  });

  it('assertWorkloadCompatibleWithContainer：通用/匹配通过，不匹配抛逐字文案', () => {
    const workload = { id: 'w1', name: 'Ubuntu Tool' };
    const map = new Map<string, string | null>([
      ['w1', 'ubuntu-container'],
      ['w2', null],
    ]);
    expect(() =>
      assertWorkloadCompatibleWithContainer({
        workload,
        containerKeyMap: map,
        hostContainerKey: 'ubuntu-container',
      }),
    ).not.toThrow();
    expect(() =>
      assertWorkloadCompatibleWithContainer({
        workload: { id: 'w2', name: 'Generic' },
        containerKeyMap: map,
        hostContainerKey: 'nixos-container',
      }),
    ).not.toThrow();
    expect(() =>
      assertWorkloadCompatibleWithContainer({
        workload: { id: 'missing', name: 'Missing' },
        containerKeyMap: map,
        hostContainerKey: 'nixos-container',
      }),
    ).not.toThrow();
    expect(() =>
      assertWorkloadCompatibleWithContainer({
        workload,
        containerKeyMap: map,
        hostContainerKey: 'nixos-container',
      }),
    ).toThrow('workload is incompatible with selected container: Ubuntu Tool');
  });

  it('resolveWorkloadContainerKeyMap 兼容直接/传递/环/缺失依赖', () => {
    const map = resolveWorkloadContainerKeyMap([
      item({ id: 'ubuntu', name: 'Ubuntu', workloadKind: 'container', containerKey: 'ubuntu-container' }),
      item({ id: 'nixos', name: 'NixOS', workloadKind: 'container', containerKey: 'nixos-container' }),
      item({ id: 'direct', name: 'Direct', dependsOnWorkloadIds: ['nixos'] }),
      item({ id: 'transitive', name: 'Transitive', dependsOnWorkloadIds: ['direct'] }),
      item({ id: 'generic', name: 'Generic' }),
      item({ id: 'cycle-a', name: 'Cycle A', dependsOnWorkloadIds: ['cycle-b'] }),
      item({ id: 'cycle-b', name: 'Cycle B', dependsOnWorkloadIds: ['cycle-a'] }),
      item({ id: 'missing-dep', name: 'Missing dep', dependsOnWorkloadIds: ['nope'] }),
      item({ id: 'chain-missing', name: 'Chain missing', dependsOnWorkloadIds: ['missing-dep', 'ubuntu'] }),
    ]);
    expect(map.get('ubuntu')).toBe('ubuntu-container');
    expect(map.get('nixos')).toBe('nixos-container');
    expect(map.get('direct')).toBe('nixos-container');
    expect(map.get('transitive')).toBe('nixos-container');
    expect(map.get('generic')).toBeNull();
    expect(map.get('cycle-a')).toBeNull();
    expect(map.get('cycle-b')).toBeNull();
    expect(map.get('missing-dep')).toBeNull();
    expect(map.get('chain-missing')).toBe('ubuntu-container');
  });
});
