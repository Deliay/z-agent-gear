import { describe, it, expect } from 'vitest';
import {
  resolveWorkloadPlan,
  assertWorkloadsCompatibleWithContainer,
  isContainerWorkloadKind,
  normalizeWorkloadParams,
  normalizeParamValue,
  MAX_EXPANDED_WORKLOADS,
  type WorkloadDefinitionSnapshot,
} from './workload-plan';

function def(
  id: string,
  dependsOnWorkloadIds: string[] = [],
  paramSchema: WorkloadDefinitionSnapshot['paramSchema'] = [],
): WorkloadDefinitionSnapshot {
  return { id, dependsOnWorkloadIds, paramSchema };
}

// Docker/.NET 无参数；Node.js 两种参数；Aspire 依赖 Docker → .NET
const docker = def('docker');
const dotnet = def('dotnet');
const node = def('node', [], [
  { key: 'version', label: '版本', type: 'text', options: [], defaultValue: '22' },
  {
    key: 'package_manager',
    label: '包管理器',
    type: 'multi_select',
    options: ['npm', 'pnpm', 'bun', 'yarn'],
    defaultValue: ['npm'],
  },
]);
const aspire = def('aspire', ['docker', 'dotnet']);

describe('resolveWorkloadPlan', () => {
  it('T-WP1: outputs dependencies before the dependant, in configured order', () => {
    const app = def('app', ['db', 'cache']);
    const db = def('db');
    const cache = def('cache');

    const plan = resolveWorkloadPlan([{ workloadId: 'app' }], [app, db, cache]);

    expect(plan.map((item) => item.workloadId)).toEqual(['db', 'cache', 'app']);
    expect(plan.map((item) => item.implicit)).toEqual([true, true, false]);
  });

  it('T-WP2: selecting only Aspire expands Docker → .NET → Aspire with deps implicit', () => {
    const plan = resolveWorkloadPlan([{ workloadId: 'aspire' }], [docker, dotnet, aspire]);

    expect(plan).toEqual([
      { workloadId: 'docker', params: {}, implicit: true, required: false },
      { workloadId: 'dotnet', params: {}, implicit: true, required: false },
      { workloadId: 'aspire', params: {}, implicit: false, required: false },
    ]);
  });

  it('T-WP3: explicit + implicit duplicate appears once, explicit wins (implicit=false, user params)', () => {
    const dep = def('dep', [], [
      { key: 'mode', label: '模式', type: 'select', options: ['a', 'b'], defaultValue: 'a' },
    ]);
    const main = def('main', ['dep']);

    const plan = resolveWorkloadPlan(
      [
        { workloadId: 'main' },
        { workloadId: 'dep', params: { mode: 'b' } },
      ],
      [main, dep],
    );

    expect(plan).toEqual([
      { workloadId: 'dep', params: { mode: 'b' }, implicit: false, required: false },
      { workloadId: 'main', params: {}, implicit: false, required: false },
    ]);
    // 只出现一次
    expect(plan.filter((item) => item.workloadId === 'dep')).toHaveLength(1);
  });

  it('T-WP4: multiple dependency paths to the same node dedupe (topological position)', () => {
    const a = def('a', ['b', 'c']);
    const b = def('b', ['d']);
    const c = def('c', ['d']);
    const d = def('d');

    const plan = resolveWorkloadPlan([{ workloadId: 'a' }], [a, b, c, d]);

    expect(plan.map((item) => item.workloadId)).toEqual(['d', 'b', 'c', 'a']);
  });

  it('T-WP5: throws a clear error with the cycle path on a dependency cycle', () => {
    const x = def('x', ['y']);
    const y = def('y', ['x']);

    expect(() => resolveWorkloadPlan([{ workloadId: 'x' }], [x, y])).toThrow(
      'dependency cycle detected: x -> y -> x',
    );
  });

  it('T-WP5: treats a self-dependency as a cycle', () => {
    const s = def('s', ['s']);
    expect(() => resolveWorkloadPlan([{ workloadId: 's' }], [s])).toThrow('dependency cycle detected');
  });

  it('T-WP5: throws when a dependency does not exist', () => {
    const z = def('z', ['missing']);
    expect(() => resolveWorkloadPlan([{ workloadId: 'z' }], [z])).toThrow(
      'dependency workload not found: missing',
    );
  });

  it('T-WP5: throws when an explicit selection does not exist', () => {
    expect(() => resolveWorkloadPlan([{ workloadId: 'ghost' }], [docker])).toThrow('workload not found');
  });

  it('rejects duplicate explicit selections', () => {
    expect(() =>
      resolveWorkloadPlan([{ workloadId: 'docker' }, { workloadId: 'docker' }], [docker]),
    ).toThrow('duplicate workload selection');
  });

  it('T-WP6: throws expanded workloads exceed 10 when explicit count exceeds the limit', () => {
    const definitions = Array.from({ length: 11 }, (_v, i) => def(`w${i}`));
    const selections = definitions.map((definition) => ({ workloadId: definition.id }));

    expect(() => resolveWorkloadPlan(selections, definitions)).toThrow(
      `expanded workloads exceed ${MAX_EXPANDED_WORKLOADS}`,
    );
  });

  it('T-WP6: throws expanded workloads exceed 10 when implicit expansion exceeds the limit', () => {
    // root 依赖 10 个叶子 → 展开后 11 个
    const leaves = Array.from({ length: 10 }, (_v, i) => def(`leaf${i}`));
    const root = def('root', leaves.map((leaf) => leaf.id));

    expect(() => resolveWorkloadPlan([{ workloadId: 'root' }], [root, ...leaves])).toThrow(
      'expanded workloads exceed 10',
    );
  });

  it('returns [] for an empty explicit selection', () => {
    expect(resolveWorkloadPlan([], [docker])).toEqual([]);
  });

  it('T-WP7: fills missing fields with defaults and uses defaults for implicit deps', () => {
    const plan = resolveWorkloadPlan([{ workloadId: 'node', params: { version: '20' } }], [node]);

    expect(plan).toEqual([
      {
        workloadId: 'node',
        params: { version: '20', package_manager: ['npm'] },
        implicit: false,
        required: false,
      },
    ]);
  });

  it('T-WP7: rejects unknown parameters with the key in the message', () => {
    expect(() =>
      resolveWorkloadPlan([{ workloadId: 'node', params: { bogus: 'x' } }], [node]),
    ).toThrow('unknown parameter: bogus');
  });

  it('T-WP7: rejects invalid values with the parameter key in the message', () => {
    expect(() =>
      resolveWorkloadPlan([{ workloadId: 'node', params: { package_manager: ['not-installed'] } }], [node]),
    ).toThrow('invalid value for parameter package_manager');
  });

  it('T-WP7: dedupes multi-select values and validates they are a subset of options', () => {
    const plan = resolveWorkloadPlan(
      [{ workloadId: 'node', params: { package_manager: ['pnpm', 'pnpm', 'npm'] } }],
      [node],
    );
    expect(plan[0].params.package_manager).toEqual(['pnpm', 'npm']);
  });

  it('T-WP7: allows an empty multi-select array', () => {
    const plan = resolveWorkloadPlan([{ workloadId: 'node', params: { package_manager: [] } }], [node]);
    expect(plan[0].params.package_manager).toEqual([]);
  });

  it('T-WP-REQ1: explicit required=true is passed through, others default false', () => {
    const plan = resolveWorkloadPlan(
      [
        { workloadId: 'aspire', required: true },
        { workloadId: 'node' },
      ],
      [docker, dotnet, aspire, node],
    );

    const byId = new Map(plan.map((item) => [item.workloadId, item]));
    expect(byId.get('aspire')?.required).toBe(true);
    expect(byId.get('node')?.required).toBe(false);
    expect(byId.get('docker')?.required).toBe(false);
    expect(byId.get('dotnet')?.required).toBe(false);
  });

  it('T-WP-REQ2: implicit dependencies are always required=false even if the dependant is required', () => {
    const plan = resolveWorkloadPlan([{ workloadId: 'aspire', required: true }], [docker, dotnet, aspire]);

    expect(plan).toEqual([
      { workloadId: 'docker', params: {}, implicit: true, required: false },
      { workloadId: 'dotnet', params: {}, implicit: true, required: false },
      { workloadId: 'aspire', params: {}, implicit: false, required: true },
    ]);
  });

  it('T-WP-REQ3: missing / undefined / null / non-boolean required normalize to false', () => {
    const plan = resolveWorkloadPlan(
      [
        { workloadId: 'docker', required: undefined },
        { workloadId: 'node', required: null as unknown as boolean },
        { workloadId: 'dotnet', required: 'true' as unknown as boolean },
      ],
      [docker, dotnet, node],
    );

    expect(plan.every((item) => item.required === false)).toBe(true);
  });

  it('T-WP-REQ4: required is kept even when the definition has no initScript', () => {
    // docker 无 initScript 快照信息（本纯函数不感知脚本），required 原样透传
    const plan = resolveWorkloadPlan([{ workloadId: 'docker', required: true }], [docker]);
    expect(plan).toEqual([
      { workloadId: 'docker', params: {}, implicit: false, required: true },
    ]);
  });
});

describe('resolveWorkloadPlan container awareness', () => {
  const snapshot = (
    id: string,
    overrides: Partial<WorkloadDefinitionSnapshot> = {},
  ): WorkloadDefinitionSnapshot => ({
    id,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    ...overrides,
  });

  it('skips explicit and implicit container workloads without counting them toward the quota', () => {
    const ubuntu = snapshot('ubuntu', {
      name: 'Ubuntu Container',
      workloadKind: 'CONTAINER',
      containerKey: 'ubuntu-container',
      paramSchema: [
        { key: 'ignored', type: 'text', options: [], defaultValue: 'x' },
      ],
    });
    const executables = Array.from({ length: 10 }, (_, i) =>
      snapshot(`w${i}`, {
        workloadKind: 'STANDARD',
        dependsOnWorkloadIds: [ubuntu.id],
      }),
    );

    const withExplicitContainer = resolveWorkloadPlan(
      [
        ...executables.map((item) => ({ workloadId: item.id })),
        { workloadId: ubuntu.id, params: { bogus: 'x' } },
      ],
      [ubuntu, ...executables],
    );
    expect(withExplicitContainer.map((item) => item.workloadId)).toEqual(
      executables.map((item) => item.id),
    );

    const implicitOnly = resolveWorkloadPlan(
      [{ workloadId: 'w0' }],
      [
        snapshot('ubuntu', { workloadKind: 'container', containerKey: 'ubuntu-container' }),
        ...executables,
      ],
    );
    expect(implicitOnly.map((item) => item.workloadId)).toEqual(['w0']);
  });

  it('returns [] when only container workloads are explicitly selected', () => {
    const ubuntu = snapshot('ubuntu', {
      workloadKind: 'CONTAINER',
      containerKey: 'ubuntu-container',
    });
    expect(resolveWorkloadPlan([{ workloadId: 'ubuntu' }], [ubuntu])).toEqual([]);
  });

  it('still rejects 11 executable workloads after skipping containers', () => {
    const ubuntu = snapshot('ubuntu', {
      workloadKind: 'CONTAINER',
      containerKey: 'ubuntu-container',
    });
    const executables = Array.from({ length: 11 }, (_, i) =>
      snapshot(`w${i}`, { workloadKind: 'STANDARD' }),
    );
    expect(() =>
      resolveWorkloadPlan(
        [...executables.map((item) => ({ workloadId: item.id })), { workloadId: 'ubuntu' }],
        [ubuntu, ...executables],
      ),
    ).toThrow('expanded workloads exceed 10');
  });

  it('recognizes container workloadKind case-insensitively', () => {
    expect(isContainerWorkloadKind('container')).toBe(true);
    expect(isContainerWorkloadKind('CONTAINER')).toBe(true);
    expect(isContainerWorkloadKind('standard')).toBe(false);
    expect(isContainerWorkloadKind(null)).toBe(false);
    expect(isContainerWorkloadKind(undefined)).toBe(false);
  });
});

describe('assertWorkloadsCompatibleWithContainer', () => {
  const snapshot = (
    id: string,
    overrides: Partial<WorkloadDefinitionSnapshot> = {},
  ): WorkloadDefinitionSnapshot => ({
    id,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    ...overrides,
  });

  const ubuntu = snapshot('ubuntu', {
    name: 'Ubuntu',
    workloadKind: 'CONTAINER',
    containerKey: 'ubuntu-container',
  });
  const nixos = snapshot('nixos', {
    name: 'NixOS',
    workloadKind: 'CONTAINER',
    containerKey: 'nixos-container',
  });
  const generic = snapshot('generic', { name: 'Generic', workloadKind: 'STANDARD' });
  const ubuntuTool = snapshot('ubuntu-tool', {
    name: 'Ubuntu Tool',
    workloadKind: 'STANDARD',
    dependsOnWorkloadIds: [ubuntu.id],
  });
  const nixosTool = snapshot('nixos-tool', {
    name: 'NixOS Tool',
    workloadKind: 'STANDARD',
    dependsOnWorkloadIds: [nixos.id],
  });
  const all = [ubuntu, nixos, generic, ubuntuTool, nixosTool];

  it('allows generic workloads with any target container', () => {
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['generic'], all, 'ubuntu-container'),
    ).not.toThrow();
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['generic'], all, 'nixos-container'),
    ).not.toThrow();
  });

  it('allows workloads bound directly or transitively to the target container', () => {
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['ubuntu-tool'], all, 'ubuntu-container'),
    ).not.toThrow();
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['ubuntu'], all, 'ubuntu-container'),
    ).not.toThrow();
  });

  it('rejects incompatible workloads naming the explicit selected workload', () => {
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['nixos-tool'], all, 'ubuntu-container'),
    ).toThrow('workload is incompatible with selected container: NixOS Tool');
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['nixos'], all, 'ubuntu-container'),
    ).toThrow('workload is incompatible with selected container: NixOS');
  });

  it('rejects direct and transitive multi-container dependencies', () => {
    const dirtyDirect = snapshot('dirty-direct', {
      name: 'Dirty Direct',
      workloadKind: 'STANDARD',
      dependsOnWorkloadIds: [ubuntu.id, nixos.id],
    });
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['dirty-direct'], [...all, dirtyDirect], 'ubuntu-container'),
    ).toThrow('workload cannot depend on multiple containers');

    const dirtyTransitive = snapshot('dirty-transitive', {
      name: 'Dirty Transitive',
      workloadKind: 'STANDARD',
      dependsOnWorkloadIds: [ubuntuTool.id, nixosTool.id],
    });
    expect(() =>
      assertWorkloadsCompatibleWithContainer(
        ['dirty-transitive'],
        [...all, dirtyTransitive],
        'ubuntu-container',
      ),
    ).toThrow('workload cannot depend on multiple containers');
  });

  it('rejects missing explicit/workload dependency definitions', () => {
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['ghost'], all, 'ubuntu-container'),
    ).toThrow('workload not found');

    const orphan = snapshot('orphan', {
      name: 'Orphan',
      workloadKind: 'STANDARD',
      dependsOnWorkloadIds: ['missing-dep'],
    });
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['orphan'], [...all, orphan], 'ubuntu-container'),
    ).toThrow('dependency workload not found: missing-dep');
  });

  it('rejects dependency cycles with the cycle path', () => {
    const a = snapshot('a', { workloadKind: 'STANDARD', dependsOnWorkloadIds: ['b'] });
    const b = snapshot('b', { workloadKind: 'STANDARD', dependsOnWorkloadIds: ['a'] });
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['a'], [a, b], 'ubuntu-container'),
    ).toThrow('dependency cycle detected: a -> b -> a');
  });

  it('treats missing workloadKind as standard (legacy fixtures)', () => {
    const legacy = { id: 'legacy', paramSchema: [], dependsOnWorkloadIds: [] };
    expect(() =>
      assertWorkloadsCompatibleWithContainer(['legacy'], [legacy], 'ubuntu-container'),
    ).not.toThrow();
  });
});

describe('normalizeWorkloadParams', () => {
  it('uses defaults for every field when no user params are given', () => {
    expect(normalizeWorkloadParams(node, {})).toEqual({
      version: '22',
      package_manager: ['npm'],
    });
  });

  it('honours boolean false and empty string (presence-based, not truthy)', () => {
    const definition = def('d', [], [
      { key: 'enabled', label: '启用', type: 'boolean', options: [], defaultValue: true },
      { key: 'note', label: '备注', type: 'text', options: [], defaultValue: 'x' },
    ]);
    expect(normalizeWorkloadParams(definition, { enabled: false, note: '' })).toEqual({
      enabled: false,
      note: '',
    });
  });
});

describe('normalizeParamValue', () => {
  it('validates select membership', () => {
    const field = { key: 'mode', type: 'select', options: ['a'] };
    expect(normalizeParamValue(field, 'a')).toBe('a');
    expect(() => normalizeParamValue(field, 'b')).toThrow('invalid value for parameter mode');
  });

  it('rejects text longer than 1024 characters', () => {
    const field = { key: 'note', type: 'text', options: [] };
    expect(() => normalizeParamValue(field, 'a'.repeat(1025))).toThrow('invalid value for parameter note');
  });
});
