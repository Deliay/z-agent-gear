import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  parse,
  print,
  type DefinitionNode,
  type EnumTypeDefinitionNode,
  type FieldDefinitionNode,
  type ObjectTypeDefinitionNode,
  type ObjectTypeExtensionNode,
} from 'graphql';
import { homeTypeDefs } from './home.js';

const CONTRACT = readFileSync(resolve(process.cwd(), '../../contracts/home.graphql'), 'utf-8');

function fieldsOf(source: string, typeName: string): string[] {
  const doc = parse(source);
  const type = doc.definitions.find(
    (definition): definition is ObjectTypeDefinitionNode =>
      definition.kind === 'ObjectTypeDefinition' && definition.name.value === typeName,
  );
  return type?.fields?.map((field) => field.name.value) ?? [];
}

function fieldSignature(field: FieldDefinitionNode): string {
  const args = (field.arguments ?? []).map((arg) => print(arg)).join(', ');
  return `${field.name.value}${args ? `(${args})` : ''}: ${print(field.type)}`;
}

function typeSignatures(source: string, typeName: string): string[] {
  const doc = parse(source);
  const type = doc.definitions.find(
    (definition): definition is ObjectTypeDefinitionNode =>
      definition.kind === 'ObjectTypeDefinition' && definition.name.value === typeName,
  );
  return type?.fields?.map(fieldSignature) ?? [];
}

function enumValues(source: string, enumName: string): string[] {
  const doc = parse(source);
  const type = doc.definitions.find(
    (definition): definition is EnumTypeDefinitionNode =>
      definition.kind === 'EnumTypeDefinition' && definition.name.value === enumName,
  );
  return type?.values?.map((value) => value.name.value) ?? [];
}

function definitionsNamed(source: string, name: string): DefinitionNode[] {
  return parse(source).definitions.filter(
    (definition) =>
      'name' in definition && definition.name?.value === name,
  );
}

function queryExtensionFields(source: string): string[] {
  const doc = parse(source);
  const extensions = doc.definitions.filter(
    (definition): definition is ObjectTypeExtensionNode =>
      definition.kind === 'ObjectTypeExtension' && definition.name.value === 'Query',
  );
  return extensions.flatMap((extension) => extension.fields?.map(fieldSignature) ?? []);
}

function mutationDefinitions(source: string): DefinitionNode[] {
  const doc = parse(source);
  return doc.definitions.filter(
    (definition) =>
      (definition.kind === 'ObjectTypeDefinition' ||
        definition.kind === 'ObjectTypeExtension') &&
      definition.name.value === 'Mutation',
  );
}

const NEW_ENUMS = ['QuickJumpKind', 'NeedsYouKind'];
const NEW_TYPES = [
  'QuickJumpItem',
  'QuickJumpResult',
  'NeedsYouPermissionPayload',
  'NeedsYouElicitationPayload',
  'NeedsYouReviewPayload',
  'NeedsYouWorkflowHumanNodePayload',
  'NeedsYouWorkgroupStalledPayload',
  'NeedsYouItem',
  'NeedsYouInbox',
];

describe('home schema 契约双写守卫（T-SCHEMA3）', () => {
  it('契约与手写 schema 均可解析（SDL 语法有效）', () => {
    expect(() => parse(CONTRACT)).not.toThrow();
    expect(() => parse(homeTypeDefs)).not.toThrow();
  });

  it('HomeOverview 字段集与顺序双写一致，且已移除归档分支、新增三分支', () => {
    const contractFields = fieldsOf(CONTRACT, 'HomeOverview');
    expect(fieldsOf(homeTypeDefs, 'HomeOverview')).toEqual(contractFields);

    expect(contractFields).not.toContain('archivedSessions');
    expect(contractFields).not.toContain('archivedWorkflowInstances');
    expect(contractFields).toEqual(
      expect.arrayContaining(['configuredWorkflows', 'workflowTemplates', 'workspaceContext']),
    );
    expect(contractFields).toContain('sessionTotalCount');
  });

  it('WorkspaceContext 包络双写一致', () => {
    const contractFields = fieldsOf(CONTRACT, 'WorkspaceContext');
    expect(contractFields).toEqual(['myWorkspaces', 'myTenants']);
    expect(fieldsOf(homeTypeDefs, 'WorkspaceContext')).toEqual(contractFields);
  });
});

describe('HomeOverview 工作目录命名契约双写守卫（#482）', () => {
  it('HomeOverview 同时输出 workingDirectories 与 deprecated workspaces', () => {
    for (const text of [homeTypeDefs, CONTRACT]) {
      expect(text).toContain('workingDirectories: [WorkingDirectory!]!');
      expect(text).toMatch(/workspaces: \[ControllerWorkspace!\]! @deprecated/);
    }
  });

  it('WorkingDirectory.worktrees 与 ControllerWorkspace.worktrees 旧别名均声明', () => {
    for (const text of [homeTypeDefs, CONTRACT]) {
      expect(text).toMatch(/extend type WorkingDirectory[\s\S]*worktrees: \[WorkingDirectoryWorktree!\]!/);
      expect(text).toMatch(/extend type ControllerWorkspace[\s\S]*worktrees: \[WorkspaceWorktree!\]!/);
    }
  });
});

describe('工作台多窗格与 Needs You 契约双写守卫（#894）', () => {
  it('QuickJumpKind / NeedsYouKind 枚举值与顺序双写一致', () => {
    for (const enumName of NEW_ENUMS) {
      expect(enumValues(homeTypeDefs, enumName)).toEqual(enumValues(CONTRACT, enumName));
      expect(enumValues(CONTRACT, enumName).length).toBeGreaterThan(0);
    }
    expect(enumValues(CONTRACT, 'QuickJumpKind')).toEqual([
      'SESSION',
      'BOT',
      'CONTROLLER',
      'WORKING_DIRECTORY',
      'WORKFLOW_INSTANCE',
      'WORKGROUP',
      'KNOWLEDGE_BASE_DOCUMENT',
    ]);
    expect(enumValues(CONTRACT, 'NeedsYouKind')).toEqual([
      'PERMISSION',
      'ELICITATION',
      'SESSION_REVIEW',
      'WORKFLOW_HUMAN_NODE',
      'WORKGROUP_STALLED',
    ]);
  });

  it('新增类型字段名、顺序、可空与标量逐项与契约一致', () => {
    for (const typeName of NEW_TYPES) {
      expect(typeSignatures(homeTypeDefs, typeName)).toEqual(typeSignatures(CONTRACT, typeName));
      expect(typeSignatures(CONTRACT, typeName).length).toBeGreaterThan(0);
    }
  });

  it('HomeOverview 在原类型体内追加 needsYouCount，无重复 type/extend 声明', () => {
    for (const source of [homeTypeDefs, CONTRACT]) {
      const defs = definitionsNamed(source, 'HomeOverview');
      expect(defs).toHaveLength(1);
      expect(defs[0].kind).toBe('ObjectTypeDefinition');
      const fields = fieldsOf(source, 'HomeOverview');
      expect(fields[fields.length - 1]).toBe('needsYouCount');
      expect(typeSignatures(source, 'HomeOverview')).toContain('needsYouCount: Int!');
    }
    expect(fieldsOf(homeTypeDefs, 'HomeOverview')).toEqual(fieldsOf(CONTRACT, 'HomeOverview'));
  });

  it('Query 扩展字段 quickJumpSearch / needsYouInbox 双写一致', () => {
    const contractFields = queryExtensionFields(CONTRACT);
    expect(queryExtensionFields(homeTypeDefs)).toEqual(contractFields);
    expect(contractFields).toEqual(
      expect.arrayContaining([
        'quickJumpSearch(query: String!, limit: Int = 20): QuickJumpResult!',
        'needsYouInbox(limit: Int = 50): NeedsYouInbox!',
      ]),
    );
  });

  it('不新增 Mutation 字段（契约与手写 schema 均无 Mutation 定义/扩展）', () => {
    expect(mutationDefinitions(CONTRACT)).toHaveLength(0);
    expect(mutationDefinitions(homeTypeDefs)).toHaveLength(0);
  });
});
