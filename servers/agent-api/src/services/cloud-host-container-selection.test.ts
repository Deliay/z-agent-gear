import { describe, it, expect } from 'vitest';
import {
  resolveWorkloadContainerKeyMap,
  type CloudWorkloadCatalogItem,
} from './cloud-workload-catalog.js';
import { resolveCreateWorkloadPlan } from './cloud-host-workload-plan.js';

function makeItem(overrides: Partial<CloudWorkloadCatalogItem> & { id: string; name: string }): CloudWorkloadCatalogItem {
  return {
    displayName: overrides.name,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: true,
    workloadKind: 'standard',
    initScript: 'echo ok',
    ...overrides,
  };
}

describe('agent-api container image selection & compatibility', () => {
  const ubuntuContainer = makeItem({
    id: 'c-ubuntu',
    name: 'Ubuntu',
    workloadKind: 'container',
    containerKey: 'ubuntu-container',
    containerImage: 'registry.example.com/worker:latest',
    initScript: null,
  });
  const nixosContainer = makeItem({
    id: 'c-nixos',
    name: 'NixOS',
    workloadKind: 'container',
    containerKey: 'nixos-container',
    containerImage: 'registry.example.com/worker-nixos:latest',
    initScript: null,
  });
  const ubuntuDocker = makeItem({
    id: 'w-docker-ubuntu',
    name: 'Docker',
    dependsOnWorkloadIds: ['c-ubuntu'],
  });
  const nixosDocker = makeItem({
    id: 'w-docker-nixos',
    name: 'Docker (NixOS)',
    dependsOnWorkloadIds: ['c-nixos'],
  });
  const nixosDotnet = makeItem({
    id: 'w-dotnet-nixos',
    name: '.NET (NixOS)',
    dependsOnWorkloadIds: ['c-nixos'],
  });
  const nixosAspire = makeItem({
    id: 'w-aspire-nixos',
    name: 'Aspire (NixOS)',
    dependsOnWorkloadIds: ['w-docker-nixos', 'w-dotnet-nixos', 'c-nixos'],
  });
  const universalHarness = makeItem({
    id: 'h-opencode',
    name: 'OpenCode',
    workloadKind: 'harness',
    harnessKey: 'opencode',
    dependsOnWorkloadIds: [],
  });

  const all = [
    ubuntuContainer,
    nixosContainer,
    ubuntuDocker,
    nixosDocker,
    nixosDotnet,
    nixosAspire,
    universalHarness,
  ];

  it('T-AG-C1: resolves direct and transitive containerKey map accurately', () => {
    const map = resolveWorkloadContainerKeyMap(all);
    expect(map.get('c-ubuntu')).toBe('ubuntu-container');
    expect(map.get('c-nixos')).toBe('nixos-container');
    expect(map.get('w-docker-ubuntu')).toBe('ubuntu-container');
    expect(map.get('w-docker-nixos')).toBe('nixos-container');
    expect(map.get('w-aspire-nixos')).toBe('nixos-container');
    expect(map.get('h-opencode')).toBeNull();
  });

  it('T-AG-C4: strips container workload nodes from expanded workloadPlan while keeping real init deps', () => {
    const plan = resolveCreateWorkloadPlan({
      harnessPresets: [{ id: 'h-opencode' }],
      selectedIds: ['w-aspire-nixos'],
      standardCatalog: all,
      selectedContainerKey: 'nixos-container',
    });

    expect(plan.map((entry) => entry.workloadId)).toEqual([
      'h-opencode',
      'w-docker-nixos',
      'w-dotnet-nixos',
      'w-aspire-nixos',
    ]);
    expect(plan.some((entry) => entry.workloadId === 'c-nixos')).toBe(false);
  });

  it('T-AG-CAP0: resolves harness containerKey (direct/transitive) and null for generic/cycle/missing', () => {
    const ubuntuHarness = makeItem({
      id: 'h-ubuntu',
      name: 'Ubuntu Harness',
      workloadKind: 'harness',
      harnessKey: 'ubuntu_h',
      dependsOnWorkloadIds: ['c-ubuntu'],
    });
    const nixosStandard = makeItem({
      id: 'w-std-nixos',
      name: 'NixOS Standard',
      dependsOnWorkloadIds: ['c-nixos'],
    });
    const transitiveHarness = makeItem({
      id: 'h-transitive',
      name: 'Transitive Harness',
      workloadKind: 'harness',
      harnessKey: 'transitive_h',
      dependsOnWorkloadIds: ['w-std-nixos'],
    });
    const cycleA = makeItem({
      id: 'h-cycle-a',
      name: 'Cycle A',
      workloadKind: 'harness',
      harnessKey: 'cycle_a',
      dependsOnWorkloadIds: ['h-cycle-b'],
    });
    const cycleB = makeItem({
      id: 'h-cycle-b',
      name: 'Cycle B',
      workloadKind: 'harness',
      harnessKey: 'cycle_b',
      dependsOnWorkloadIds: ['h-cycle-a'],
    });
    const missingDep = makeItem({
      id: 'h-missing',
      name: 'Missing Dep Harness',
      workloadKind: 'harness',
      harnessKey: 'missing_dep_h',
      dependsOnWorkloadIds: ['missing-node'],
    });

    const map = resolveWorkloadContainerKeyMap([
      ...all,
      ubuntuHarness,
      nixosStandard,
      transitiveHarness,
      cycleA,
      cycleB,
      missingDep,
    ]);

    expect(map.get('h-ubuntu')).toBe('ubuntu-container');
    expect(map.get('h-transitive')).toBe('nixos-container');
    expect(map.get('h-opencode')).toBeNull();
    expect(map.get('h-cycle-a')).toBeNull();
    expect(map.get('h-cycle-b')).toBeNull();
    expect(map.get('h-missing')).toBeNull();
  });

  it('T-AG-C3: rejects workload whose container dependency conflicts with selected containerKey', () => {
    expect(() =>
      resolveCreateWorkloadPlan({
        harnessPresets: [],
        selectedIds: ['w-docker-ubuntu'],
        standardCatalog: all,
        selectedContainerKey: 'nixos-container',
      }),
    ).toThrow('workload is incompatible with selected container: Docker');
  });
});
