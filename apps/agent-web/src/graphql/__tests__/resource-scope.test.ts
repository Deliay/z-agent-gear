import { describe, expect, it } from 'vitest';
import { print } from 'graphql';
import {
  GET_WORKFLOW_INSTANCE,
  RELEASE_RESOURCE_SCOPE,
  RESOURCE_SCOPE_FIELDS,
  RETRY_RELEASE_RESOURCE_SCOPE,
  WORKFLOW_INSTANCE_LIST_FIELDS,
} from '../workflow';
import { HOME_OVERVIEW, HOME_WORKFLOW_INSTANCE_FIELDS } from '../home';
import { GET_CONTROLLERS } from '../queries';
import {
  CREATE_WORKGROUP,
  GET_WORKGROUP,
  GET_WORKGROUPS,
  GET_WORKGROUP_SUMMARIES,
} from '../workgroup';

const SCOPE_FIELDS = [
  'rootKind',
  'rootId',
  'rootName',
  'controllerId',
  'isolationMode',
  'status',
  'degradeReason',
  'releaseError',
  'activeSessionCount',
  'children',
  'gateways',
  'staleBindings',
  'canRelease',
  'canRetryRelease',
  'resourceUnreleased',
  'runtime',
  'releasedAt',
  'createdAt',
  'updatedAt',
];

describe('资源进程域 GraphQL 文档（T-WFRS-WEB1）', () => {
  it('HOME_OVERVIEW 控制器含资源进程域能力选择集', () => {
    const document = print(HOME_OVERVIEW);
    expect(document).toContain('resourceScopeCapabilities');
    for (const field of ['supported', 'cgroupV2', 'dockerProxy', 'platform']) {
      expect(document).toContain(field);
    }
  });

  it('GET_CONTROLLERS 控制器含资源进程域能力选择集', () => {
    const document = print(GET_CONTROLLERS);
    expect(document).toContain('resourceScopeCapabilities');
    for (const field of ['supported', 'cgroupV2', 'dockerProxy', 'platform']) {
      expect(document).toContain(field);
    }
  });

  it('HOME_WORKFLOW_INSTANCE_FIELDS 含三字段且不装配完整 resourceScope', () => {
    const document = print(HOME_WORKFLOW_INSTANCE_FIELDS);
    for (const field of ['resourceScopeRelation', 'isolationMode', 'resourceUnreleased']) {
      expect(document).toContain(field);
    }
    expect(document).not.toContain('resourceScope {');
  });

  it('工作流列表 fragment 含三字段、不选完整 resourceScope', () => {
    const document = print(WORKFLOW_INSTANCE_LIST_FIELDS);
    for (const field of ['resourceScopeRelation', 'isolationMode', 'resourceUnreleased']) {
      expect(document).toContain(field);
    }
    expect(document).not.toContain('resourceScope {');
    expect(document).not.toContain('ResourceScopeFields');
  });

  it('工作流详情选择 resourceScope 全字段且无宿主路径字段', () => {
    const document = print(GET_WORKFLOW_INSTANCE);
    for (const field of ['resourceScopeRelation', 'isolationMode', 'resourceUnreleased']) {
      expect(document).toContain(field);
    }
    expect(document).toContain('resourceScope {');
    expect(document).toContain('ResourceScopeFields');
    const fragment = print(RESOURCE_SCOPE_FIELDS);
    for (const field of SCOPE_FIELDS) {
      expect(fragment).toContain(field);
    }
    for (const secret of ['cgroupPath', 'tmpPath', 'proxySocket']) {
      expect(fragment).not.toContain(secret);
      expect(document).not.toContain(secret);
    }
    // Gateway 端点地址来自服务端唯一来源
    expect(fragment).toContain('endpoint');
  });

  it('释放/重试 mutation 文档变量与返回字段符合契约', () => {
    for (const [document, operation, field] of [
      [print(RELEASE_RESOURCE_SCOPE), 'releaseResourceScope', 'ReleaseResourceScope'],
      [print(RETRY_RELEASE_RESOURCE_SCOPE), 'retryReleaseResourceScope', 'RetryReleaseResourceScope'],
    ] as const) {
      expect(document).toContain(`mutation ${field}`);
      expect(document).toContain('$rootKind: ResourceScopeRootKind!');
      expect(document).toContain('$rootId: ID!');
      expect(document).toContain(`${operation}(rootKind: $rootKind, rootId: $rootId)`);
      expect(document).toContain('...ResourceScopeFields');
    }
  });

  it('工作组摘要/列表不装配完整 scope；详情装配 resourceScope 全字段', () => {
    const summaries = print(GET_WORKGROUP_SUMMARIES);
    expect(summaries).toContain('resourceUnreleased');
    expect(summaries).not.toContain('resourceScope {');

    const list = print(GET_WORKGROUPS);
    for (const field of ['resourceScopeRelation', 'isolationMode', 'resourceUnreleased']) {
      expect(list).toContain(field);
    }
    expect(list).not.toContain('resourceScope {');

    const detail = print(GET_WORKGROUP);
    expect(detail).toContain('resourceScope {');
    expect(detail).toContain('ResourceScopeFields');
    for (const field of [
      'resourceScopeRelation',
      'isolationMode',
      'resourceUnreleased',
      '...ResourceScopeFields',
    ]) {
      expect(detail).toContain(field);
    }
    for (const field of SCOPE_FIELDS) {
      expect(print(RESOURCE_SCOPE_FIELDS)).toContain(field);
    }
  });

  it('建组 mutation 接受 input（含 isolationMode 由契约定义）', () => {
    expect(print(CREATE_WORKGROUP)).toContain('createWorkgroup(input: $input)');
  });
});
