import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, buildASTSchema, parse, print, validateSchema } from 'graphql';
import { controllerTypeDefs } from './controller.js';
import { typeDefs } from './index.js';

/**
 * 契约 ↔ 实现逐字段对齐（T-LCP-SCH1 双写守卫）：
 * `contracts/agent-controller.graphql` 与 `graphql/schemas/controller.ts` 的
 * 「type Controller / extend type Controller / AgentGearVersion」必须逐字一致。
 *
 * Query/Mutation 不参与比较：契约里是 `type Query` 基类型定义，本服务用 `extend type Query`。
 */

const CONTRACT_PATH = resolve(process.cwd(), '../../contracts/agent-controller.graphql');

const COMPARED_DEFINITIONS = [
  'ControllerType',
  'ControllerStatus',
  'ControllerKeyStatus',
  'ControllerKey',
  'Controller',
  'ControllerDefaultMcp',
  'ControllerWorkflowConcurrency',
  'ControllerWorkflowQueueEntry',
  'AgentGearVersion',
  'CreateKeyInput',
  'RenameInput',
  'RegenerateControllerKeyInput',
  'CreateKeyPayload',
] as const;

const DEFINITION_KINDS: string[] = [
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_EXTENSION,
  Kind.ENUM_TYPE_DEFINITION,
];

function definitionPrint(documentSource: string, name: string): string {
  const document = parse(documentSource);
  const definition = document.definitions.find(
    (entry) =>
      DEFINITION_KINDS.includes(entry.kind) &&
      (entry as { name?: { value: string } }).name?.value === name,
  );
  if (!definition) {
    throw new Error(
      `${name} not found in ${documentSource === controllerTypeDefs ? 'schema' : 'contract'}`,
    );
  }
  return print(definition);
}

describe('agent-controller schema 契约对齐（T-LCP-SCH1）', () => {
  it.each(COMPARED_DEFINITIONS)('%s 与契约逐字段一致', (name) => {
    const contract = readFileSync(CONTRACT_PATH, 'utf-8');
    expect(definitionPrint(controllerTypeDefs, name)).toBe(definitionPrint(contract, name));
  });

  it('Controller 类型与 extend 分置后仍含 defaultMcp / agentGearVersion / 并发字段', () => {
    const document = parse(controllerTypeDefs);
    const base = document.definitions.find(
      (definition) =>
        definition.kind === Kind.OBJECT_TYPE_DEFINITION &&
        (definition as { name?: { value: string } }).name?.value === 'Controller',
    );
    const extension = document.definitions.find(
      (definition) =>
        definition.kind === Kind.OBJECT_TYPE_EXTENSION &&
        (definition as { name?: { value: string } }).name?.value === 'Controller',
    );
    const baseFields = ((base as { fields?: Array<{ name: { value: string } }> }).fields ?? []).map(
      (field) => field.name.value,
    );
    const extensionFields = (
      (extension as { fields?: Array<{ name: { value: string } }> }).fields ?? []
    ).map((field) => field.name.value);
    expect(baseFields).not.toContain('defaultMcp');
    expect(extensionFields).toEqual(['defaultMcp', 'agentGearVersion', 'maxConcurrentWorkflows', 'workflowConcurrency']);
  });
});

describe('Controller.ptyAvailable 契约双写守卫（T-PTYSEQ1）', () => {
  it('契约与手写 schema 均声明 ptyAvailable: Boolean! 且类型一致', () => {
    const contract = readFileSync(CONTRACT_PATH, 'utf-8');
    const contractDocument = parse(contract);
    const schemaDocument = parse(controllerTypeDefs);
    function fieldType(document: ReturnType<typeof parse>) {
      const definition = document.definitions.find(
        (entry) =>
          entry.kind === Kind.OBJECT_TYPE_DEFINITION &&
          (entry as { name?: { value: string } }).name?.value === 'Controller',
      );
      const fields =
        (definition as { fields?: Array<{ name: { value: string }; type: unknown }> }).fields ?? [];
      const field = fields.find((entry) => entry.name.value === 'ptyAvailable');
      return field ? print(field.type as never) : undefined;
    }
    expect(fieldType(contractDocument)).toBe('Boolean!');
    expect(fieldType(schemaDocument)).toBe('Boolean!');
  });
});


function controllerFieldPrints(source: string): string[] {
  const document = parse(source);
  const fields: any[] = [];
  for (const definition of document.definitions) {
    if (
      (definition.kind === Kind.OBJECT_TYPE_DEFINITION || definition.kind === Kind.OBJECT_TYPE_EXTENSION) &&
      (definition as any).name?.value === 'Controller'
    ) {
      fields.push(...(((definition as any).fields ?? []) as any[]));
    }
  }
  return fields.map((field) => print(field));
}

describe('agent-controller 契约 SDL 合法性（防重复定义漏检）', () => {
  it('contracts/agent-controller.graphql 无重复 type Controller 且保留 extend Controller 字段', () => {
    const contract = readFileSync(CONTRACT_PATH, 'utf-8');
    const document = parse(contract);
    const objectDefs = document.definitions.filter(
      (d) => d.kind === Kind.OBJECT_TYPE_DEFINITION && (d as any).name?.value === 'Controller',
    );
    expect(objectDefs).toHaveLength(1);
    const extensions = document.definitions.filter(
      (d) => d.kind === Kind.OBJECT_TYPE_EXTENSION && (d as any).name?.value === 'Controller',
    );
    expect(extensions).toHaveLength(1);
    const extFields = ((extensions[0] as any).fields ?? []).map((f: any) => f.name.value);
    expect(extFields).toEqual(['defaultMcp', 'agentGearVersion', 'maxConcurrentWorkflows', 'workflowConcurrency']);
    const ptyFeaturesDefs = document.definitions.filter(
      (d) => (d.kind === Kind.OBJECT_TYPE_DEFINITION || d.kind === Kind.OBJECT_TYPE_EXTENSION) && (d as any).name?.value === 'ControllerPtyFeatures',
    );
    expect(ptyFeaturesDefs).toHaveLength(1);
  });

  it('真实全量 schema 类型集 buildASTSchema/validateSchema 通过，Controller 全部字段与契约逐项 print 一致', () => {
    const schema = buildASTSchema(parse(typeDefs.join('\n')));
    expect(validateSchema(schema)).toEqual([]);
    expect(schema.getType('Controller')).toBeTruthy();
    expect(schema.getType('ControllerResourceScopeCapabilities')).toBeTruthy();
    const contract = readFileSync(CONTRACT_PATH, 'utf-8');
    const contractFields = controllerFieldPrints(contract);
    const schemaFields = controllerFieldPrints(controllerTypeDefs);
    expect(schemaFields).toEqual(contractFields);
    expect(schemaFields.length).toBe(18);
    const names = schemaFields.map((field) => field.trim().split(/[(:\s]/)[0]);
    expect(names).toEqual([
      'id', 'name', 'hostname', 'type', 'status', 'keyId', 'version', 'worktreeDir',
      'lastHeartbeatAt', 'ptyAvailable', 'ptyFeatures', 'resourceScopeCapabilities',
      'createdAt', 'updatedAt', 'defaultMcp', 'agentGearVersion', 'maxConcurrentWorkflows',
      'workflowConcurrency',
    ]);
    for (const field of schemaFields) expect(contractFields).toContain(field);
  });
});
