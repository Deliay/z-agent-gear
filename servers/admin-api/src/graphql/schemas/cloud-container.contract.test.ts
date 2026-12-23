import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { cloudContainerTypeDefs } from './cloud-container.js';

/**
 * 契约双写守卫（实现方案 §3.1 / §5）：运行时 admin 云容器 SDL 与
 * `contracts/admin-cloud-container.graphql` 逐字段一致（仅允许 `extend` 前缀差异）。
 */
const CONTRACT = readFileSync(
  resolve(process.cwd(), '../../contracts/admin-cloud-container.graphql'),
  'utf-8',
);

const DEFINITION_KINDS: string[] = [
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.ENUM_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_EXTENSION,
];

function definitionPrint(source: string, name: string): string {
  const document = parse(source);
  const definition = document.definitions.find(
    (entry) =>
      DEFINITION_KINDS.includes(entry.kind) &&
      (entry as { name?: { value: string } }).name?.value === name,
  );
  if (!definition) throw new Error(`${name} not found`);
  return print(definition).replace(/^extend /, '');
}

function enumValues(source: string, name: string): string[] {
  const document = parse(source);
  const definition = document.definitions.find(
    (entry) =>
      entry.kind === Kind.ENUM_TYPE_DEFINITION &&
      (entry as { name?: { value: string } }).name?.value === name,
  ) as { values?: Array<{ name: { value: string } }> } | undefined;
  return (definition?.values ?? []).map((value) => value.name.value);
}

describe('admin cloud-container schema 契约对齐', () => {
  it.each([
    'CloudContainer',
    'CloudContainerInstalledWorkload',
    'CloudContainerControlPlane',
    'CloudContainerStatus',
    'CloudContainerPurpose',
    'Query',
    'Mutation',
  ])('%s 与契约逐字段一致', (name) => {
    expect(definitionPrint(cloudContainerTypeDefs, name)).toBe(definitionPrint(CONTRACT, name));
  });

  it('CloudContainerPurpose 值域含 HARNESS 且与契约完全一致', () => {
    expect(enumValues(cloudContainerTypeDefs, 'CloudContainerPurpose')).toEqual([
      'IDLE',
      'HARNESS',
      'ADMIN_TASK',
      'WORKFLOW',
      'SESSION',
    ]);
    expect(enumValues(cloudContainerTypeDefs, 'CloudContainerPurpose')).toEqual(
      enumValues(CONTRACT, 'CloudContainerPurpose'),
    );
  });

  it('adminStartCloudContainer 参数类型不变并继续声明仅 IDLE 语义注释', () => {
    const mutation = parse(cloudContainerTypeDefs).definitions.find(
      (entry) =>
        entry.kind === Kind.OBJECT_TYPE_EXTENSION &&
        (entry as { name?: { value: string } }).name?.value === 'Mutation',
    ) as
      | {
          fields?: Array<{
            name: { value: string };
            arguments?: Array<{ name: { value: string }; type: unknown }>;
          }>;
        }
      | undefined;
    const start = mutation?.fields?.find((field) => field.name.value === 'adminStartCloudContainer');
    expect(start).toBeTruthy();
    expect(start?.arguments?.map((arg) => arg.name.value)).toEqual(
      expect.arrayContaining(['purpose', 'workloadIds', 'workloads', 'billingAccountId']),
    );
    expect(CONTRACT).toContain('本期 purpose 仅支持 IDLE');
  });
});
