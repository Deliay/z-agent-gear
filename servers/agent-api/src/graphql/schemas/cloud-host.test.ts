import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { cloudHostTypeDefs } from './cloud-host.js';

/**
 * 契约 ↔ 实现逐字段对齐（无 mock）：`contracts/cloud-host.graphql` 与
 * `graphql/schemas/cloud-host.ts` 的 CloudHost 相关类型与 Query/Mutation 必须逐字一致
 * （本需求新增 `CloudHostAgentGearVersion` / `CloudHostAgentGearUpgradeResult` 与升级变更，
 * 借机建立 cloud-host 双写守卫，计划 D11）。
 */

const CONTRACT_PATH = resolve(process.cwd(), '../../contracts/cloud-host.graphql');

const COMPARED_DEFINITIONS = [
  'CloudHostAgentGearVersion',
  'CloudHostAgentGearUpgradeResult',
  'CloudHost',
  'CloudHostCapabilities',
  'CloudHostHarnessOption',
  'CloudHostWorkloadDependency',
  'CloudHostWorkloadItem',
  'HarnessConfigSource',
  'CreateCloudHostInput',
  'Query',
  'Mutation',
] as const;

const DEFINITION_KINDS: string[] = [
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_EXTENSION,
  Kind.INPUT_OBJECT_TYPE_EXTENSION,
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
      `${name} not found in ${documentSource === cloudHostTypeDefs ? 'schema' : 'contract'}`,
    );
  }
  return print(definition);
}

describe('cloud-host schema 契约对齐（T-UPG-SC1）', () => {
  it.each(COMPARED_DEFINITIONS)('%s 与契约逐字段一致', (name) => {
    const contract = readFileSync(CONTRACT_PATH, 'utf-8');
    expect(definitionPrint(cloudHostTypeDefs, name)).toBe(definitionPrint(contract, name));
  });
});

describe('CloudHostHarnessOption containerKey 双写守卫（T-AG-SC1）', () => {
  it('契约与运行时 schema 均声明可空 containerKey: String（非 String!）', () => {
    const contract = readFileSync(CONTRACT_PATH, 'utf-8');
    expect(cloudHostTypeDefs).toMatch(/type CloudHostHarnessOption \{[^}]*\bcontainerKey: String\b[^}]*\}/);
    expect(contract).toMatch(/type CloudHostHarnessOption \{[^}]*\bcontainerKey: String\b[^}]*\}/);
    expect(cloudHostTypeDefs).not.toMatch(
      /type CloudHostHarnessOption \{[^}]*\bcontainerKey: String![^}]*\}/,
    );
    expect(contract).not.toMatch(/type CloudHostHarnessOption \{[^}]*\bcontainerKey: String![^}]*\}/);
    // CreateCloudHostInput.containerKey 既有可空定义保持不变
    expect(cloudHostTypeDefs).toMatch(/input CreateCloudHostInput \{[^}]*\bcontainerKey: String\b[^}]*\}/);
    expect(contract).toMatch(/input CreateCloudHostInput \{[^}]*\bcontainerKey: String\b[^}]*\}/);
  });
});

describe('CloudHostWorkloadDependency 与 dependsOnWorkloads 双写守卫（T-AG-SC2）', () => {
  it('契约与运行时 schema 均声明四字段非空依赖类型与 dependsOnWorkloads 非空列表，并保留 dependsOnWorkloadIds', () => {
    const contract = readFileSync(CONTRACT_PATH, 'utf-8');
    for (const [label, source] of [
      ['schema', cloudHostTypeDefs],
      ['contract', contract],
    ] as const) {
      expect(source, label).toMatch(
        /type CloudHostWorkloadDependency \{\s*workloadId: ID!\s*name: String!\s*displayName: String!\s*workloadKind: CloudWorkloadKind!\s*\}/,
      );
      const itemType = source.match(/type CloudHostWorkloadItem \{([^}]*)\}/)?.[1] ?? '';
      expect(itemType, label).toMatch(/\bworkloadId: ID!/);
      expect(itemType, label).toMatch(/\bname: String!/);
      expect(itemType, label).toMatch(/\bdisplayName: String!/);
      expect(itemType, label).toMatch(/\bworkloadKind: CloudWorkloadKind!/);
      expect(itemType, label).toMatch(/\bparamSchema: JSON!/);
      expect(itemType, label).toMatch(/\bdependsOnWorkloadIds: \[ID!\]!/);
      expect(itemType, label).toMatch(/\bdependsOnWorkloads: \[CloudHostWorkloadDependency!\]!/);
      expect(itemType, label).toContain('dependsOnWorkloadIds: [ID!]!');
      expect(source, label).toMatch(
        /type CloudHostWorkloadItem \{[^}]*\bdependsOnWorkloadIds: \[ID!\]![^}]*\}/,
      );
    }
  });
});

describe('CloudHostWorkloadItem presetKey 双写守卫（T-AG-NPF-SC1）', () => {
  it('契约与运行时 schema 均声明可空 presetKey: String（非 String!），既有 containerKey 定义不变', () => {
    const contract = readFileSync(CONTRACT_PATH, 'utf-8');
    expect(cloudHostTypeDefs).toMatch(
      /type CloudHostWorkloadItem \{[^}]*\bpresetKey: String\b[^}]*\}/,
    );
    expect(contract).toMatch(
      /type CloudHostWorkloadItem \{[^}]*\bpresetKey: String\b[^}]*\}/,
    );
    expect(cloudHostTypeDefs).not.toMatch(
      /type CloudHostWorkloadItem \{[^}]*\bpresetKey: String![^}]*\}/,
    );
    expect(contract).not.toMatch(
      /type CloudHostWorkloadItem \{[^}]*\bpresetKey: String![^}]*\}/,
    );
    expect(cloudHostTypeDefs).toMatch(
      /type CloudHostWorkloadItem \{[^}]*\bcontainerKey: String\b[^}]*\}/,
    );
    expect(contract).toMatch(
      /type CloudHostWorkloadItem \{[^}]*\bcontainerKey: String\b[^}]*\}/,
    );
    expect(cloudHostTypeDefs).toMatch(
      /input CreateCloudHostInput \{[^}]*\bcontainerKey: String\b[^}]*\}/,
    );
    expect(contract).toMatch(
      /input CreateCloudHostInput \{[^}]*\bcontainerKey: String\b[^}]*\}/,
    );
  });
});

describe('CloudHost 工作目录命名契约双写守卫（#482）', () => {
  it('CloudHost 暴露 canonical 与 legacy 默认目录字段，资源工作区字段保持租户语义', () => {
    expect(cloudHostTypeDefs).toContain('workingDirectoryId: ID');
    expect(cloudHostTypeDefs).toContain('defaultWorkingDirectory: String!');
    expect(cloudHostTypeDefs).toContain('hasDefaultWorkingDirectory: Boolean!');
    expect(cloudHostTypeDefs).toContain('defaultWorkspace: String! @deprecated');
    expect(cloudHostTypeDefs).toContain('hasDefaultWorkspace: Boolean! @deprecated');
    expect(cloudHostTypeDefs).toContain('workspaceId: ID!');
    const contract = readFileSync(CONTRACT_PATH, 'utf-8');
    expect(contract).toContain('workspaceId: ID!');
    expect(contract).toContain('workingDirectoryId: ID');
    expect(contract).toContain('defaultWorkspace: String! @deprecated');
  });

  it('CloudHostIssuesLinkage 与输入类型保留 controllerWorkspaceId 旧别名 deprecated', () => {
    expect(cloudHostTypeDefs).toMatch(/controllerWorkspaceId: ID[^\n]*@deprecated/);
    expect(cloudHostTypeDefs).toMatch(/CloudHostIssuesLinkageInput[\s\S]*controllerWorkspaceId: ID[^\n]*@deprecated/);
    expect(readFileSync(CONTRACT_PATH, 'utf-8')).toMatch(/controllerWorkspaceId: ID[^\n]*@deprecated/);
  });
});
