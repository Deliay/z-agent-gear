import { describe, expect, it } from 'vitest';
import type { CloudWorkloadData } from '@/graphql/types';
import {
  collectReachableContainerNodes,
  CONTAINER_IMAGE_INVALID_MESSAGE,
  CONTAINER_IMAGE_MAX_LENGTH,
  CONTAINER_KEY_INVALID_MESSAGE,
  CONTAINER_KEY_REQUIRED_MESSAGE,
  extractBaseImageCatalog,
  filterExecutableWorkloads,
  findAffectedMultiContainerConflicts,
  isWorkloadCompatibleWithContainer,
  resolveDefaultContainerKey,
  validateContainerDisplayName,
  validateContainerImage,
  validateContainerKey,
  type WorkloadContainerDefinition,
} from '../workload-container';

function workload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
    id: 'w',
    name: 'workload',
    initScript: 'echo init',
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    workloadKind: 'STANDARD',
    visibility: 'PUBLIC',
    visibleTenantIds: [],
    createdAt: '',
    updatedAt: '',
    ...overrides,
  };
}

function def(
  id: string,
  name: string,
  overrides: Partial<WorkloadContainerDefinition> = {},
): WorkloadContainerDefinition {
  return { id, name, dependsOnWorkloadIds: [], ...overrides };
}

const ubuntu = workload({
  id: 'img-u',
  name: 'Ubuntu',
  workloadKind: 'CONTAINER',
  containerKey: 'ubuntu-container',
  containerImage: 'ubuntu:22.04',
  displayName: 'Ubuntu 22.04',
});
const nixos = workload({
  id: 'img-n',
  name: 'NixOS',
  workloadKind: 'CONTAINER',
  containerKey: 'nixos-container',
  containerImage: 'nixos:latest',
  displayName: 'NixOS',
});

describe('workload-container 字段校验', () => {
  it('T-CL-VAL1: 校验镜像标识必填/格式边界', () => {
    expect(validateContainerKey('')).toBe(CONTAINER_KEY_REQUIRED_MESSAGE);
    expect(validateContainerKey('   ')).toBe(CONTAINER_KEY_REQUIRED_MESSAGE);
    expect(validateContainerKey('ubuntu-container')).toBeNull();
    expect(validateContainerKey(' a1-b_c ')).toBeNull();
    expect(validateContainerKey('Ubuntu')).toBe(CONTAINER_KEY_INVALID_MESSAGE);
    expect(validateContainerKey('1ubuntu')).toBe(CONTAINER_KEY_INVALID_MESSAGE);
    expect(validateContainerKey('a'.repeat(33))).toBe(CONTAINER_KEY_INVALID_MESSAGE);
    expect(validateContainerKey('a'.repeat(32))).toBeNull();
  });

  it('T-CL-VAL2: 校验镜像地址必填/512/空白/控制字符', () => {
    expect(validateContainerImage('')).toBe('容器镜像地址必填');
    expect(validateContainerImage('   ')).toBe('容器镜像地址必填');
    expect(validateContainerImage('ubuntu:22.04')).toBeNull();
    expect(validateContainerImage('a'.repeat(CONTAINER_IMAGE_MAX_LENGTH))).toBeNull();
    expect(validateContainerImage('a'.repeat(CONTAINER_IMAGE_MAX_LENGTH + 1))).toBe(
      CONTAINER_IMAGE_INVALID_MESSAGE,
    );
    expect(validateContainerImage('ubuntu 22.04')).toBe(CONTAINER_IMAGE_INVALID_MESSAGE);
    expect(validateContainerImage('ubuntu\t22')).toBe(CONTAINER_IMAGE_INVALID_MESSAGE);
    expect(validateContainerImage('ubuntu\n22')).toBe(CONTAINER_IMAGE_INVALID_MESSAGE);
    expect(validateContainerImage('ubuntu\u000022')).toBe(CONTAINER_IMAGE_INVALID_MESSAGE);
  });

  it('T-CL-VAL3: 校验显示名称可空且上限 64', () => {
    expect(validateContainerDisplayName('')).toBeNull();
    expect(validateContainerDisplayName('Ubuntu')).toBeNull();
    expect(validateContainerDisplayName('x'.repeat(64))).toBeNull();
    expect(validateContainerDisplayName('x'.repeat(65))).toBe('显示名称最多 64 个字符');
  });
});

describe('workload-container 基础镜像目录', () => {
  it('T-CL-CAT1: 过滤空 key/image 与非法行，displayName 缺省回退 name，保持加载顺序', () => {
    const catalog = extractBaseImageCatalog([
      ubuntu,
      workload({
        id: 'empty-key',
        workloadKind: 'CONTAINER',
        containerKey: ' ',
        containerImage: 'image:1',
      }),
      workload({
        id: 'empty-image',
        workloadKind: 'CONTAINER',
        containerKey: 'custom',
        containerImage: null,
      }),
      nixos,
      workload({ id: 'std', workloadKind: 'STANDARD' }),
    ]);
    expect(catalog).toEqual([
      { key: 'ubuntu-container', name: 'Ubuntu 22.04', image: 'ubuntu:22.04' },
      { key: 'nixos-container', name: 'NixOS', image: 'nixos:latest' },
    ]);
  });

  it('T-CL-CAT2: 默认镜像优先 ubuntu-container，缺失取首个，空目录为 null', () => {
    const catalog = extractBaseImageCatalog([nixos, ubuntu]);
    expect(resolveDefaultContainerKey(catalog)).toBe('ubuntu-container');
    expect(resolveDefaultContainerKey(extractBaseImageCatalog([nixos]))).toBe('nixos-container');
    expect(resolveDefaultContainerKey([])).toBeNull();
  });
});

describe('workload-container 兼容性与过滤', () => {
  const ubuntuDef = def('img-u', 'Ubuntu', {
    workloadKind: 'CONTAINER',
    containerKey: 'ubuntu-container',
  });
  const nixosDef = def('img-n', 'NixOS', {
    workloadKind: 'CONTAINER',
    containerKey: 'nixos-container',
  });
  const same = def('same', 'Same', { dependsOnWorkloadIds: ['img-u'] });
  const generic = def('generic', 'Generic');
  const other = def('other', 'Other', { dependsOnWorkloadIds: ['img-n'] });
  const multi = def('multi', 'Multi', { dependsOnWorkloadIds: ['img-u', 'img-n'] });
  const transitive = def('trans', 'Trans', { dependsOnWorkloadIds: ['same'] });
  const defs = [ubuntuDef, nixosDef, same, generic, other, multi, transitive];

  it('T-CL-COMP1: 四类兼容判定（同镜像/通用/其他镜像/多容器非法）与传递依赖', () => {
    expect(isWorkloadCompatibleWithContainer(same, defs, 'ubuntu-container')).toBe(true);
    expect(isWorkloadCompatibleWithContainer(generic, defs, 'ubuntu-container')).toBe(true);
    expect(isWorkloadCompatibleWithContainer(other, defs, 'ubuntu-container')).toBe(false);
    expect(isWorkloadCompatibleWithContainer(other, defs, 'nixos-container')).toBe(true);
    expect(isWorkloadCompatibleWithContainer(multi, defs, 'ubuntu-container')).toBe(false);
    expect(isWorkloadCompatibleWithContainer(transitive, defs, 'ubuntu-container')).toBe(true);
    expect(isWorkloadCompatibleWithContainer(transitive, defs, 'nixos-container')).toBe(false);
  });

  it('T-CL-COMP2: collectReachableContainerNodes 处理环且不丢节点', () => {
    const a = def('a', 'A', { dependsOnWorkloadIds: ['b'] });
    const b = def('b', 'B', { dependsOnWorkloadIds: ['a', 'img-u'] });
    expect(
      collectReachableContainerNodes('a', [ubuntuDef, a, b]).map((item) => item.id),
    ).toEqual(['img-u']);
  });

  it('T-CL-FILTER1: filterExecutableWorkloads 排除 CONTAINER 并按所选镜像过滤', () => {
    const items = [
      ubuntu,
      nixos,
      workload({ id: 'same', name: 'Same', dependsOnWorkloadIds: ['img-u'] }),
      workload({ id: 'generic', name: 'Generic' }),
      workload({ id: 'other', name: 'Other', dependsOnWorkloadIds: ['img-n'] }),
      workload({
        id: 'multi',
        name: 'Multi',
        dependsOnWorkloadIds: ['img-u', 'img-n'],
      }),
    ];
    expect(filterExecutableWorkloads(items, 'ubuntu-container').map((item) => item.id)).toEqual([
      'same',
      'generic',
    ]);
    expect(filterExecutableWorkloads(items, null).map((item) => item.id)).toEqual([
      'same',
      'generic',
      'other',
      'multi',
    ]);
  });
});

describe('workload-container 候选图多容器冲突预检', () => {
  const ubuntuDef = def('img-u', 'Ubuntu 镜像', {
    workloadKind: 'CONTAINER',
    containerKey: 'ubuntu-container',
  });
  const nixosDef = def('img-n', 'NixOS 镜像', {
    workloadKind: 'CONTAINER',
    containerKey: 'nixos-container',
  });
  const otherImageDef = def('img-other', 'Other 镜像', {
    workloadKind: 'CONTAINER',
    containerKey: 'other-container',
  });

  it('T-CL-CONFLICT1: 直接依赖两个容器镜像冲突', () => {
    const conflicts = findAffectedMultiContainerConflicts(
      'w1',
      ['img-u', 'img-n'],
      [ubuntuDef, nixosDef, def('w1', 'App')],
    );
    expect(conflicts).toEqual([
      { workloadId: 'w1', workloadName: 'App', containerNames: ['Ubuntu 镜像', 'NixOS 镜像'] },
    ]);
  });

  it('T-CL-CONFLICT2: 传递依赖导致冲突', () => {
    const dep = def('dep', 'Dep', {
      workloadKind: 'STANDARD',
      dependsOnWorkloadIds: ['img-u'],
    });
    const conflicts = findAffectedMultiContainerConflicts(
      'w1',
      ['dep', 'img-n'],
      [ubuntuDef, nixosDef, dep, def('w1', 'App')],
    );
    expect(conflicts.map((item) => item.workloadId)).toEqual(['w1']);
    expect(conflicts[0].containerNames).toContain('Ubuntu 镜像');
    expect(conflicts[0].containerNames).toContain('NixOS 镜像');
  });

  it('T-CL-CONFLICT3: 同镜像多路径不算冲突；仅共享同一容器允许', () => {
    const left = def('left', 'Left', { dependsOnWorkloadIds: ['img-u'] });
    const right = def('right', 'Right', { dependsOnWorkloadIds: ['img-u'] });
    const conflicts = findAffectedMultiContainerConflicts(
      'w1',
      ['left', 'right'],
      [ubuntuDef, left, right, def('w1', 'App')],
    );
    expect(conflicts).toEqual([]);
  });

  it('T-CL-CONFLICT4: 反向可达上游多跳冲突被检测', () => {
    const app = def('app', 'App', { dependsOnWorkloadIds: ['mid'] });
    const mid = def('mid', 'Mid', { dependsOnWorkloadIds: ['w1'] });
    const conflicts = findAffectedMultiContainerConflicts(
      'w1',
      ['img-u', 'img-n'],
      [ubuntuDef, nixosDef, app, mid, def('w1', 'Leaf')],
    );
    expect(conflicts.map((item) => item.workloadId)).toEqual(['w1', 'mid', 'app']);
  });

  it('T-CL-CONFLICT5: 无关历史脏节点不阻断当前编辑', () => {
    const dirty = def('dirty', 'Dirty', {
      workloadKind: 'STANDARD',
      dependsOnWorkloadIds: ['img-u', 'img-n'],
    });
    const conflicts = findAffectedMultiContainerConflicts(
      'clean',
      ['img-u'],
      [ubuntuDef, nixosDef, dirty, def('clean', 'Clean')],
    );
    expect(conflicts).toEqual([]);
  });

  it('T-CL-CONFLICT6: 上游已有另一个镜像时与当前节点新镜像叠加冲突', () => {
    const upstream = def('up', 'Upstream', {
      workloadKind: 'HARNESS',
      dependsOnWorkloadIds: ['w1', 'img-u'],
    });
    const conflicts = findAffectedMultiContainerConflicts(
      'w1',
      ['img-n'],
      [
        ubuntuDef,
        nixosDef,
        otherImageDef,
        upstream,
        def('w1', 'Leaf', { dependsOnWorkloadIds: ['img-u'] }),
      ],
    );
    expect(conflicts.map((item) => item.workloadId)).toEqual(['up']);
    expect(conflicts[0].containerNames).toContain('Ubuntu 镜像');
    expect(conflicts[0].containerNames).toContain('NixOS 镜像');
  });

  it('T-CL-CONFLICT7: 环不导致无限循环', () => {
    const a = def('a', 'A', { dependsOnWorkloadIds: ['b'] });
    const b = def('b', 'B', { dependsOnWorkloadIds: ['a'] });
    const conflicts = findAffectedMultiContainerConflicts('a', ['b', 'img-u', 'img-n'], [
      ubuntuDef,
      nixosDef,
      a,
      b,
    ]);
    expect(conflicts.length).toBeGreaterThanOrEqual(1);
  });

  it('T-CL-CONFLICT8: 新建节点仅检查当前节点集合', () => {
    const conflicts = findAffectedMultiContainerConflicts(
      null,
      ['img-u', 'img-n'],
      [ubuntuDef, nixosDef],
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].workloadId).toBe('__new_workload__');
  });
});
