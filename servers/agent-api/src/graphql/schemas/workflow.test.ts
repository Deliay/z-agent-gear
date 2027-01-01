import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'graphql';
import { workflowTypeDefs } from './workflow.js';

const CONTRACT = readFileSync(resolve(process.cwd(), '../../contracts/workflow.graphql'), 'utf-8');

/**
 * T-SCHEMA1：契约双写守卫。
 * `contracts/workflow.graphql` 与 `graphql/schemas/workflow.ts` 的
 * `WorkflowNodeSessionBehavior` 枚举 + 六处 4 字段必须逐字对齐。
 */
describe('workflow schema 会话行为双写守卫', () => {
  const fields = [
    'reworkSessionBehavior',
    'reworkCompactOriginalContext',
    'resumeSessionBehavior',
    'resumeCompactOriginalContext',
  ];

  function countOccurrences(source: string, needle: string): number {
    return source.split(needle).length - 1;
  }

  it('契约与手写 schema 均可解析（SDL 语法有效）', () => {
    expect(() => parse(CONTRACT)).not.toThrow();
    expect(() => parse(workflowTypeDefs)).not.toThrow();
  });

  it('枚举 WorkflowNodeSessionBehavior 双写一致', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      expect(source).toContain('enum WorkflowNodeSessionBehavior');
      expect(source).toMatch(/enum WorkflowNodeSessionBehavior\s*\{[^}]*NEW_SESSION[^}]*ORIGINAL_SESSION[^}]*\}/s);
    }
  });

  it('六处类型/Input 各含 4 字段（双写）', () => {
    for (const field of fields) {
      // 六处 = 3 个输出类型 + 3 个 Input
      expect(countOccurrences(CONTRACT, `${field}:`)).toBe(6);
      expect(countOccurrences(workflowTypeDefs, `${field}:`)).toBe(6);
    }
  });

  it('T-MNF-SCHEMA failNode 变更与 failInfo.source=MANUAL 注释双写一致', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      expect(source).toContain('failNode(instanceId: ID!, nodeId: ID!, reason: String): WorkflowNode!');
      expect(source).toContain('MANUAL（人工「立即失败」）');
    }
  });

  it('六处所在类型与契约一致', () => {
    const names = [
      'WorkflowTemplateNode',
      'ConfiguredWorkflowNode',
      'WorkflowNode',
      'WorkflowTemplateNodeInput',
      'ConfiguredWorkflowNodeInput',
      'WorkflowNodeUpdateInput',
    ];
    for (const name of names) {
      for (const source of [CONTRACT, workflowTypeDefs]) {
        const match = source.match(new RegExp(`(?:type|input) ${name} \\{([\\s\\S]*?)\\n\\s*\\}`, 'm'));
        expect(match, `${name} 应存在于两份 schema`).not.toBeNull();
        const body = match![1];
        for (const field of fields) {
          expect(body, `${name}.${field}`).toContain(`${field}:`);
        }
      }
    }
  });
});

/**
 * T-WCLP-SCHEMA1：节点 Token + 列表连接契约双写守卫。
 * `WorkflowNode.tokenUsage: Int`、`WorkflowInstanceConnection` 三字段与
 * `workflowInstances(first: Int = 20, after: String)` 在两份 SDL 中必须一致。
 */
describe('WorkflowNode.tokenUsage 与 workflowInstances 连接双写守卫（T-WCLP-SCHEMA1）', () => {
  function objectFields(source: string, name: string) {
    const doc = parse(source);
    const definition = doc.definitions.find(
      (item) =>
        (item.kind === 'ObjectTypeDefinition' || item.kind === 'ObjectTypeExtension') &&
        item.name.value === name,
    );
    if (!definition || (definition.kind !== 'ObjectTypeDefinition' && definition.kind !== 'ObjectTypeExtension')) {
      throw new Error(`${name} missing`);
    }
    return new Map(definition.fields?.map((field) => [field.name.value, field]));
  }

  it('两份 SDL 均可解析', () => {
    expect(() => parse(CONTRACT)).not.toThrow();
    expect(() => parse(workflowTypeDefs)).not.toThrow();
  });

  it('WorkflowNode.tokenUsage 在两份 schema 均为可选 Int', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const node = objectFields(source, 'WorkflowNode');
      const tokenUsage = node.get('tokenUsage');
      expect(tokenUsage, 'WorkflowNode.tokenUsage 应存在').toBeDefined();
      expect(tokenUsage!.type.kind).toBe('NamedType');
      if (tokenUsage!.type.kind === 'NamedType') {
        expect(tokenUsage!.type.name.value).toBe('Int');
      }
    }
  });

  it('WorkflowInstanceConnection 三字段双写一致', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const connection = objectFields(source, 'WorkflowInstanceConnection');
      expect([...connection.keys()]).toEqual(['items', 'nextCursor', 'hasNextPage']);
      expect(connection.get('items')!.type).toMatchObject({
        kind: 'NonNullType',
        type: { kind: 'ListType' },
      });
      expect(connection.get('nextCursor')!.type).toMatchObject({
        kind: 'NamedType',
        name: { value: 'String' },
      });
      expect(connection.get('hasNextPage')!.type).toMatchObject({
        kind: 'NonNullType',
        type: { kind: 'NamedType', name: { value: 'Boolean' } },
      });
    }
  });

  it('workflowInstances 参数含 first 默认 20 / after，返回 WorkflowInstanceConnection!', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const query = objectFields(source, 'Query');
      const field = query.get('workflowInstances');
      expect(field, 'workflowInstances 应存在').toBeDefined();
      const args = new Map(field!.arguments?.map((arg) => [arg.name.value, arg]));
      expect([...args.keys()]).toEqual(['workingDirectoryId', 'workspaceId', 'controllerId', 'archived', 'first', 'after']);
      const first = args.get('first')!;
      expect(first.type).toMatchObject({ kind: 'NamedType', name: { value: 'Int' } });
      expect(first.defaultValue).toMatchObject({ kind: 'IntValue', value: '20' });
      expect(args.get('after')!.type).toMatchObject({
        kind: 'NamedType',
        name: { value: 'String' },
      });
      expect(field!.type).toMatchObject({
        kind: 'NonNullType',
        type: { kind: 'NamedType', name: { value: 'WorkflowInstanceConnection' } },
      });
    }
  });

  it('不存在 first: Int! 或数组返回残留', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      expect(source).not.toMatch(/workflowInstances\([^)]*first:\s*Int!/s);
      expect(source).not.toMatch(/workflowInstances\([^)]*\):\s*\[WorkflowInstance/);
    }
  });
});

/**
 * T-WCIP-SCHEMA1：已配置工作流优先执行模式契约双写守卫。
 * `WorkflowIsolationPreference` 枚举与 `preferredIsolationMode` 字段/入参在两份 SDL 必须一致。
 */
describe('WorkflowIsolationPreference 契约双写守卫（T-WCIP-SCHEMA1）', () => {
  function definitions(source: string) {
    return parse(source).definitions;
  }

  function objectFields(source: string, name: string) {
    const definition = definitions(source).find(
      (item) =>
        (item.kind === 'ObjectTypeDefinition' || item.kind === 'ObjectTypeExtension' || item.kind === 'InputObjectTypeDefinition') &&
        item.name.value === name,
    );
    if (
      !definition ||
      (definition.kind !== 'ObjectTypeDefinition' &&
        definition.kind !== 'ObjectTypeExtension' &&
        definition.kind !== 'InputObjectTypeDefinition')
    ) {
      throw new Error(`${name} missing`);
    }
    return new Map(definition.fields?.map((field) => [field.name.value, field]));
  }

  function enumValues(source: string, name: string) {
    const definition = definitions(source).find(
      (item) => item.kind === 'EnumTypeDefinition' && item.name.value === name,
    );
    if (!definition || definition.kind !== 'EnumTypeDefinition') {
      throw new Error(`${name} missing`);
    }
    return definition.values?.map((value) => value.name.value) ?? [];
  }

  it('两份 SDL 均含 WorkflowIsolationPreference 两个枚举值', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      expect(enumValues(source, 'WorkflowIsolationPreference').sort()).toEqual([
        'SHARED',
        'SUB_WORKER_PREFERRED',
      ]);
    }
  });

  it('ConfiguredWorkflow.preferredIsolationMode 为非空枚举字段', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const field = objectFields(source, 'ConfiguredWorkflow').get('preferredIsolationMode');
      expect(field, 'ConfiguredWorkflow.preferredIsolationMode 应存在').toBeDefined();
      expect(field!.type).toMatchObject({
        kind: 'NonNullType',
        type: { kind: 'NamedType', name: { value: 'WorkflowIsolationPreference' } },
      });
    }
  });

  it('ConfigureWorkflowInput / ConfigureRepoWorkflowInput 的 preferredIsolationMode 为可选枚举', () => {
    for (const name of ['ConfigureWorkflowInput', 'ConfigureRepoWorkflowInput']) {
      for (const source of [CONTRACT, workflowTypeDefs]) {
        const field = objectFields(source, name).get('preferredIsolationMode');
        expect(field, `${name}.preferredIsolationMode 应存在`).toBeDefined();
        expect(field!.type).toMatchObject({
          kind: 'NamedType',
          name: { value: 'WorkflowIsolationPreference' },
        });
      }
    }
  });
});

describe('NodeHarnessMappingInput 接续 Mode/Model 双写守卫', () => {
  function blockOf(source: string, name: string): string {
    const match = source.match(new RegExp(`input ${name} \\{([\\s\\S]*?)\\n\\s*\\}`, 'm'));
    expect(match, `${name} 应存在于两份 schema`).not.toBeNull();
    return match![1];
  }

  it('两份 SDL 的 NodeHarnessMappingInput 均含可选 modeId / modelId', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const body = blockOf(source, 'NodeHarnessMappingInput');
      expect(body).toMatch(/\bmodeId: String(?!\!)/);
      expect(body).toMatch(/\bmodelId: String(?!\!)/);
    }
  });

  it('ContinueWorkflowInstanceInput.harnessMappings 类型不变', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const body = blockOf(source, 'ContinueWorkflowInstanceInput');
      expect(body).toMatch(/harnessMappings:\s*\[NodeHarnessMappingInput!\]!/);
    }
  });

  it('modeId / modelId 不得为必填（String!）', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const body = blockOf(source, 'NodeHarnessMappingInput');
      expect(body).not.toMatch(/\bmodeId: String!/);
      expect(body).not.toMatch(/\bmodelId: String!/);
    }
  });
});

describe('WorkflowNodeStatus.QUEUED 与排队字段契约双写守卫（T-WCQ-SCHEMA1）', () => {
  it('两份 SDL 的 WorkflowNodeStatus 均含 QUEUED 且 WorkflowNode 含 queuedAt/queuePosition 可空字段', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const doc = parse(source);
      const enumDef = doc.definitions.find(
        (item) => item.kind === 'EnumTypeDefinition' && item.name.value === 'WorkflowNodeStatus',
      );
      expect(enumDef).toBeDefined();
      const values =
        enumDef && enumDef.kind === 'EnumTypeDefinition'
          ? enumDef.values?.map((value) => value.name.value) ?? []
          : [];
      expect(values).toContain('QUEUED');
      const node = doc.definitions.find(
        (item) => item.kind === 'ObjectTypeDefinition' && item.name.value === 'WorkflowNode',
      );
      expect(node).toBeDefined();
      const fields =
        node && node.kind === 'ObjectTypeDefinition'
          ? new Map(node.fields?.map((field) => [field.name.value, field]))
          : new Map();
      for (const name of ['queuedAt', 'queuePosition']) {
        const field = fields.get(name);
        expect(field, `WorkflowNode.${name}`).toBeDefined();
        expect(field!.type.kind).toBe('NamedType');
        if (field!.type.kind === 'NamedType') {
          expect(field!.type.name.value).toBe(name === 'queuedAt' ? 'String' : 'Int');
        }
      }
    }
  });
});

/**
 * T-CWF-SCHEMA1：CreateWorkflowFromIssueInput / createWorkflowFromIssue /
 * WorkflowNode.prefilledInput 契约双写守卫（提案 §3.1）。
 */
describe('从 Issue 创建工作流契约双写守卫（T-CWF-SCHEMA1）', () => {
  function findDefinition(source: string, name: string) {
    const doc = parse(source);
    return doc.definitions.find(
      (item) =>
        (item.kind === 'ObjectTypeDefinition' ||
          item.kind === 'ObjectTypeExtension' ||
          item.kind === 'InputObjectTypeDefinition') &&
        item.name.value === name,
    );
  }

  function inputFields(source: string, name: string) {
    const definition = findDefinition(source, name);
    if (!definition || definition.kind !== 'InputObjectTypeDefinition') {
      throw new Error(`${name} is not input`);
    }
    return new Map((definition.fields ?? []).map((field) => [field.name.value, field]));
  }

  function outputFields(source: string, name: string) {
    const doc = parse(source);
    const definitions = doc.definitions.filter(
      (item) =>
        (item.kind === 'ObjectTypeDefinition' || item.kind === 'ObjectTypeExtension') &&
        item.name.value === name,
    );
    const fields = new Map<string, any>();
    for (const definition of definitions) {
      if (definition.kind === 'ObjectTypeDefinition' || definition.kind === 'ObjectTypeExtension') {
        for (const field of definition.fields ?? []) fields.set(field.name.value, field);
      }
    }
    return fields;
  }

  function typeOf(_source: string, field: any): string {
    function render(type: any): string {
      if (type.kind === 'NonNullType') return `${render(type.type)}!`;
      if (type.kind === 'ListType') return `[${render(type.type)}]`;
      return type.name.value;
    }
    return render(field.type);
  }

  it('两份 SDL 均新增 CreateWorkflowFromIssueInput 且字段/类型完全一致', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const fields = inputFields(source, 'CreateWorkflowFromIssueInput');
      const actual = Object.fromEntries(
        [...fields.entries()].map(([key, field]) => [key, typeOf(source, field)]),
      );
      expect(actual).toEqual({
        repoFullName: 'String!',
        issueNumber: 'Int!',
        source: 'InstantiateSource!',
        configuredWorkflowId: 'ID',
        templateId: 'ID',
        controllerId: 'ID!',
        workingDirectoryId: 'ID!',
        name: 'String',
        nodes: '[ConfiguredWorkflowNodeInput!]!',
        createWorkflowWorktree: 'Boolean',
        isolationMode: 'ResourceScopeIsolationMode',
      });
    }
  });

  it('Mutation.createWorkflowFromIssue(input: CreateWorkflowFromIssueInput!): WorkflowInstance! 双写', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const mutationFields = outputFields(source, 'Mutation');
      const field = mutationFields.get('createWorkflowFromIssue');
      expect(field, 'createWorkflowFromIssue 应存在').toBeDefined();
      const args = new Map(
        (field!.arguments ?? []).map((arg: any) => [arg.name.value, typeOf(source, arg)]),
      );
      expect(Object.fromEntries(args)).toEqual({ input: 'CreateWorkflowFromIssueInput!' });
      expect(typeOf(source, field!)).toBe('WorkflowInstance!');
    }
  });

  it('WorkflowNode.prefilledInput: String 可空字段双写', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const nodeFields = outputFields(source, 'WorkflowNode');
      const field = nodeFields.get('prefilledInput');
      expect(field, 'WorkflowNode.prefilledInput 应存在').toBeDefined();
      expect(typeOf(source, field!)).toBe('String');
    }
  });

  it('InstantiateWorkflowInput 未暴露任何内部预填字段', () => {
    for (const source of [CONTRACT, workflowTypeDefs]) {
      const fields = inputFields(source, 'InstantiateWorkflowInput');
      expect(fields.has('firstHumanPrefilledInput')).toBe(false);
      expect(fields.has('prefilledInput')).toBe(false);
      expect([...fields.keys()]).toEqual([
        'source',
        'configuredWorkflowId',
        'templateId',
        'controllerId',
        'workingDirectoryId',
        'workspaceId',
        'name',
        'nodes',
        'createWorkflowWorktree',
        'isolationMode',
      ]);
    }
  });
});
