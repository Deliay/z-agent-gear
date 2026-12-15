import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { resourceScopeTypeDefs } from './resource-scope.js';
import { workflowTypeDefs } from './workflow.js';
import { workgroupTypeDefs } from './workgroup.js';
import { controllerTypeDefs } from './controller.js';
import { gatewayTypeDefs } from './gateway.js';

const CONTRACTS = resolve(process.cwd(), '../../contracts');

const DEFINITION_KINDS: string[] = [
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_EXTENSION,
  Kind.INPUT_OBJECT_TYPE_EXTENSION,
  Kind.ENUM_TYPE_DEFINITION,
];

function definitionPrint(source: string, name: string): string {
  const doc = parse(source);
  const def = doc.definitions.find(
    (entry) =>
      DEFINITION_KINDS.includes(entry.kind) &&
      (entry as { name?: { value: string } }).name?.value === name,
  );
  if (!def) throw new Error(`${name} not found`);
  return print(def);
}

describe('resource-scope schema 契约双写守卫（T-WFRS15）', () => {
  const contract = readFileSync(resolve(CONTRACTS, 'resource-scope.graphql'), 'utf-8');

  it.each([
    'ResourceScopeStatus',
    'ResourceScopeIsolationMode',
    'ResourceScopeRelation',
    'ResourceScopeRootKind',
    'ResourceScopeStaleBindingStatus',
    'ResourceScopeStaleBinding',
    'ResourceScopeChild',
    'ResourceScopeRuntime',
    'ResourceScope',
    'ControllerResourceScopeCapabilities',
    'Mutation',
  ])('%s 契约 ↔ 手写 schema 逐字段一致', (name) => {
    expect(definitionPrint(resourceScopeTypeDefs, name)).toBe(definitionPrint(contract, name));
  });

  it('workflow/workgroup/controller/gateway 新增字段双向同现', () => {
    const workflowContract = readFileSync(resolve(CONTRACTS, 'workflow.graphql'), 'utf-8');
    const workgroupContract = readFileSync(resolve(CONTRACTS, 'workgroup.graphql'), 'utf-8');
    const controllerContract = readFileSync(resolve(CONTRACTS, 'agent-controller.graphql'), 'utf-8');
    const gatewayContract = readFileSync(resolve(CONTRACTS, 'gateway.graphql'), 'utf-8');

    for (const source of [workflowContract, workflowTypeDefs]) {
      const body = definitionPrint(source, 'WorkflowInstance');
      expect(body).toContain('resourceScope: ResourceScope');
      expect(body).toContain('resourceScopeRelation: ResourceScopeRelation');
      expect(body).toContain('isolationMode: ResourceScopeIsolationMode');
      expect(body).toContain('resourceUnreleased: Boolean!');
      expect(definitionPrint(source, 'InstantiateWorkflowInput')).toContain(
        'isolationMode: ResourceScopeIsolationMode',
      );
    }
    for (const source of [workgroupContract, workgroupTypeDefs]) {
      const body = definitionPrint(source, 'Workgroup');
      expect(body).toContain('resourceScope: ResourceScope');
      expect(body).toContain('resourceUnreleased: Boolean!');
      expect(definitionPrint(source, 'WorkgroupSummary')).toContain('resourceUnreleased: Boolean!');
      expect(definitionPrint(source, 'CreateWorkgroupInput')).toContain(
        'isolationMode: ResourceScopeIsolationMode',
      );
    }
    for (const source of [controllerContract, controllerTypeDefs]) {
      expect(definitionPrint(source, 'Controller')).toContain(
        'resourceScopeCapabilities: ControllerResourceScopeCapabilities',
      );
    }
    for (const source of [gatewayContract, gatewayTypeDefs]) {
      expect(definitionPrint(source, 'Gateway')).toContain('resourceScopeId: ID');
    }
  });
});
