import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { workgroupTypeDefs } from './workgroup.js';
import { sessionTypeDefs } from './session.js';

/**
 * T-WGSCHEMA1：契约 ↔ 实现双写守卫（无 mock）。
 * - `contracts/workgroup.graphql` 与 `graphql/schemas/workgroup.ts` 逐字段一致；
 * - `contracts/agent-session.graphql` 与 `graphql/schemas/session.ts` 的 Session
 *   `workgroupInstanceId` / `workgroupMemberId` 双向同现（D4）。
 */

const WORKGROUP_CONTRACT = resolve(process.cwd(), '../../contracts/workgroup.graphql');
const SESSION_CONTRACT = resolve(process.cwd(), '../../contracts/agent-session.graphql');

const COMPARED_DEFINITIONS = [
  'WorkgroupStatus',
  'WorkgroupMemberKind',
  'WorkgroupMemberState',
  'Workgroup',
  'WorkgroupMember',
  'WorkgroupMemberAgentConfig',
  'WorkgroupWorktreeCleanupState',
  'WorkgroupWorktree',
  'WorkgroupWorktreeItemResult',
  'WorkgroupWorktreeDestroyResult',
  'WorkgroupMessage',
  'WorkgroupMessageBody',
  'CreateWorkgroupInput',
  'WorkgroupMessageInput',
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
    throw new Error(`${name} not found`);
  }
  return print(definition);
}

describe('workgroup schema 契约对齐（T-WGSCHEMA1）', () => {
  it.each(COMPARED_DEFINITIONS)('%s 与契约逐字段一致', (name) => {
    const contract = readFileSync(WORKGROUP_CONTRACT, 'utf-8');
    expect(definitionPrint(workgroupTypeDefs, name)).toBe(definitionPrint(contract, name));
  });

  it('T-WGSCHEMA1: 建组 Worktree 可选三字段契约↔手写 schema 双向同现', () => {
    const contract = readFileSync(WORKGROUP_CONTRACT, 'utf-8');
    const createInput = definitionPrint(contract, 'CreateWorkgroupInput');
    const workgroup = definitionPrint(contract, 'Workgroup');
    const member = definitionPrint(contract, 'WorkgroupMember');

    // 契约侧（先红基线）
    expect(createInput).toContain('initNewWorktree: Boolean = true');
    expect(workgroup).toContain('initNewWorktree: Boolean!');
    expect(member).toContain('failReason: String');

    // 手写 schema 与契约逐字同形
    expect(definitionPrint(workgroupTypeDefs, 'CreateWorkgroupInput')).toContain(
      'initNewWorktree: Boolean = true',
    );
    expect(definitionPrint(workgroupTypeDefs, 'Workgroup')).toContain('initNewWorktree: Boolean!');
    expect(definitionPrint(workgroupTypeDefs, 'WorkgroupMember')).toContain('failReason: String');
  });

  it('T-WGSCHEMA1: 成员运行态 6 字段 + nudgeWorkgroupMember 契约↔手写 schema 双向同现', () => {
    // 契约侧（先红基线）：6 个只读运行态字段且非空修饰符正确
    const contract = readFileSync(WORKGROUP_CONTRACT, 'utf-8');
    const member = definitionPrint(contract, 'WorkgroupMember');
    expect(member).toContain('statusUpdatedAt: String');
    expect(member).toContain('sessionStatus: String');
    expect(member).toContain('lastSessionActivityAt: String');
    expect(member).toContain('idleActionCount: Int!');
    expect(member).toContain('idleActionAt: String');
    expect(member).toContain('idleStalled: Boolean!');

    // 手写 schema 逐字同形
    expect(definitionPrint(workgroupTypeDefs, 'WorkgroupMember')).toBe(member);

    // 催促 mutation 双向同现
    const mutation = definitionPrint(contract, 'Mutation');
    expect(mutation).toContain('nudgeWorkgroupMember(id: ID!, memberId: ID!, note: String): WorkgroupMessage!');
    expect(definitionPrint(workgroupTypeDefs, 'Mutation')).toBe(mutation);
  });

  it('Session 输出含 workgroupInstanceId / workgroupMemberId 且契约双向同现', () => {
    const contract = readFileSync(SESSION_CONTRACT, 'utf-8');
    for (const field of ['workgroupInstanceId', 'workgroupMemberId']) {
      expect(definitionPrint(sessionTypeDefs, 'Session')).toContain(`${field}: ID`);
      expect(definitionPrint(contract, 'Session')).toContain(`${field}: ID`);
    }
  });
});
