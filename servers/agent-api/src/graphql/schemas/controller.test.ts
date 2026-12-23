import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { controllerTypeDefs } from './controller.js';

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
