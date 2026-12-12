import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { cloudWorkloadTypeDefs } from './cloud-workload.js';
import { harnessConfigTypeDefs } from './harness-config.js';

/**
 * 契约双写守卫（plan §3.1）：admin 工作负载/Harness 配置 SDL 与 contracts 逐字段一致。
 */
const DEFINITION_KINDS: string[] = [
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_EXTENSION,
  Kind.INPUT_OBJECT_TYPE_EXTENSION,
  Kind.ENUM_TYPE_DEFINITION,
];

function definitionPrint(source: string, name: string): string {
  const document = parse(source);
  const definition = document.definitions.find(
    (entry) =>
      DEFINITION_KINDS.includes(entry.kind) &&
      (entry as { name?: { value: string } }).name?.value === name,
  );
  if (!definition) throw new Error(`${name} not found`);
  return print(definition);
}

describe('admin cloud-workload/harness-config schema 契约对齐', () => {
  const workloadContract = readFileSync(
    resolve(process.cwd(), '../../contracts/admin-cloud-workload.graphql'),
    'utf-8',
  );
  const harnessContract = readFileSync(
    resolve(process.cwd(), '../../contracts/admin-harness.graphql'),
    'utf-8',
  );

  it.each([
    'CloudWorkload',
    'CreateCloudWorkloadInput',
    'UpdateCloudWorkloadInput',
    'CloudWorkloadVisibility',
  ])('%s 与契约逐字段一致', (name) => {
    expect(definitionPrint(cloudWorkloadTypeDefs, name)).toBe(
      definitionPrint(workloadContract, name),
    );
  });

  it('UpdateCloudWorkloadInput 含 compactCommand（内置/自定义 Harness 编辑链路）', () => {
    const document = parse(cloudWorkloadTypeDefs);
    const input = document.definitions.find(
      (entry) =>
        entry.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === 'UpdateCloudWorkloadInput',
    ) as { fields?: Array<{ name: { value: string } }> } | undefined;
    expect(input?.fields?.map((field) => field.name.value)).toContain('compactCommand');
  });

  it.each(['HarnessConfig', 'HarnessConfigSource'])(
    '%s 与 harness 契约逐字段一致',
    (name) => {
      expect(definitionPrint(harnessConfigTypeDefs, name)).toBe(
        definitionPrint(harnessContract, name),
      );
    },
  );
});
