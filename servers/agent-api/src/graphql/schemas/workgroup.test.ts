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
  'WorktreeMode',
  'WorkgroupMemberWorktreeMode',
  'WorkgroupWorktreeScope',
  'WorkgroupMemberKind',
  'WorkgroupMemberState',
  'Workgroup',
  'WorkgroupMember',
  'WorkgroupMemberAgentConfig',
  'WorkgroupAgentConfig',
  'WorkgroupProjectWorkspace',
  'WorkgroupMessagesReadResult',
  'WorkgroupMemberModelOption',
  'WorkgroupMemberModeOption',
  'WorkgroupWorktreeCleanupState',
  'WorkgroupWorktree',
  'WorkgroupSharedWorktree',
  'WorkgroupSharedWorktreeDestroyResult',
  'WorkgroupWorktreeItemResult',
  'WorkgroupWorktreeDestroyResult',
  'WorkgroupMessage',
  'WorkgroupMessageBody',
  'WorkgroupMessageDelivery',
  'WorkgroupSummary',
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

  it('T-WGSTB22: delivery / WorkgroupSummary / workgroupSummaries / cleanupRetryable 契约↔手写 schema 双向同现', () => {
    const contract = readFileSync(WORKGROUP_CONTRACT, 'utf-8');
    for (const source of [contract, workgroupTypeDefs]) {
      const message = definitionPrint(source, 'WorkgroupMessage');
      const input = definitionPrint(source, 'WorkgroupMessageInput');
      const summary = definitionPrint(source, 'WorkgroupSummary');
      const query = definitionPrint(source, 'Query');
      const worktree = definitionPrint(source, 'WorkgroupWorktree');
      const shared = definitionPrint(source, 'WorkgroupSharedWorktree');
      expect(definitionPrint(source, 'WorkgroupMessageDelivery')).toContain('QUEUE');
      expect(definitionPrint(source, 'WorkgroupMessageDelivery')).toContain('INTERRUPT');
      expect(message).toContain('delivery: WorkgroupMessageDelivery!');
      expect(input).toContain('delivery: WorkgroupMessageDelivery');
      expect(summary).toContain('id: ID!');
      expect(summary).toContain('unreadForHuman: Int!');
      expect(summary).toContain('memberCount: Int!');
      expect(query).toContain('workgroupSummaries(archived: Boolean): [WorkgroupSummary!]!');
      expect(worktree).toContain('cleanupRetryable: Boolean!');
      expect(shared).toContain('cleanupRetryable: Boolean!');
    }
  });

  it('T-WGSCHEMA1: 建组 Worktree 三态契约↔手写 schema 双向同现', () => {
    const contract = readFileSync(WORKGROUP_CONTRACT, 'utf-8');
    const createInput = definitionPrint(contract, 'CreateWorkgroupInput');
    const workgroup = definitionPrint(contract, 'Workgroup');
    const member = definitionPrint(contract, 'WorkgroupMember');

    // 契约侧：worktreeMode 与可空 initNewWorktree（无 GraphQL 默认值，避免误判冲突，D1）
    expect(createInput).toContain('worktreeMode: WorktreeMode');
    expect(createInput).toContain('initNewWorktree: Boolean\n');
    expect(createInput).not.toContain('initNewWorktree: Boolean = true');
    expect(workgroup).toContain('worktreeMode: WorktreeMode!');
    expect(workgroup).toContain('initNewWorktree: Boolean!');
    expect(workgroup).toContain('worktreeCleanupState: WorkgroupWorktreeCleanupState!');
    expect(member).toContain('worktreeMode: WorkgroupMemberWorktreeMode!');
    expect(member).toContain('worktreeScope: WorkgroupWorktreeScope');
    expect(member).toContain('failReason: String');

    // 手写 schema 与契约逐字同形
    const schemaInput = definitionPrint(workgroupTypeDefs, 'CreateWorkgroupInput');
    expect(schemaInput).toContain('worktreeMode: WorktreeMode');
    expect(schemaInput).not.toContain('initNewWorktree: Boolean = true');
    expect(definitionPrint(workgroupTypeDefs, 'Workgroup')).toContain(
      'worktreeMode: WorktreeMode!',
    );
    expect(definitionPrint(workgroupTypeDefs, 'WorkgroupMember')).toContain(
      'worktreeMode: WorkgroupMemberWorktreeMode!',
    );
  });

  it('T-WGWTM20: 共享读模型/变更与 activeSessionCount 契约↔手写 schema 双向同现', () => {
    const contract = readFileSync(WORKGROUP_CONTRACT, 'utf-8');
    for (const source of [contract, workgroupTypeDefs]) {
      const worktree = definitionPrint(source, 'WorkgroupWorktree');
      const destroyResult = definitionPrint(source, 'WorkgroupWorktreeDestroyResult');
      const shared = definitionPrint(source, 'WorkgroupSharedWorktree');
      const sharedDestroy = definitionPrint(source, 'WorkgroupSharedWorktreeDestroyResult');
      const query = definitionPrint(source, 'Query');
      const mutation = definitionPrint(source, 'Mutation');
      expect(worktree).toContain('activeSessionCount: Int!');
      expect(destroyResult).toContain('shared: WorkgroupSharedWorktreeDestroyResult');
      expect(shared).toContain('activeSessionCount: Int!');
      expect(sharedDestroy).toContain('rejected: Boolean!');
      expect(query).toContain('workgroupSharedWorktree(id: ID!): WorkgroupSharedWorktree');
      expect(mutation).toContain(
        'destroyWorkgroupSharedWorktree(id: ID!): WorkgroupSharedWorktreeDestroyResult!',
      );
    }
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

  it('T-WGFB9: 目标/组默认配置/项目工作区与三个新变更契约↔手写 schema 双向同现', () => {
    const contract = readFileSync(WORKGROUP_CONTRACT, 'utf-8');
    for (const source of [contract, workgroupTypeDefs]) {
      const workgroup = definitionPrint(source, 'Workgroup');
      const mutation = definitionPrint(source, 'Mutation');
      const createInput = definitionPrint(source, 'CreateWorkgroupInput');
      const agentConfig = definitionPrint(source, 'WorkgroupAgentConfig');
      const projectWorkspace = definitionPrint(source, 'WorkgroupProjectWorkspace');
      const workingDirectory = definitionPrint(source, 'WorkgroupWorkingDirectory');
      const readResult = definitionPrint(source, 'WorkgroupMessagesReadResult');

      // 只读投影：goal 非空，组默认配置与项目工作区摘要可空
      expect(workgroup).toContain('goal: String!');
      expect(workgroup).toContain('agentConfig: WorkgroupAgentConfig\n');
      expect(workgroup).toContain('workingDirectory: WorkgroupWorkingDirectory');
      expect(workgroup).toContain('projectWorkspace: WorkgroupProjectWorkspace');
      expect(agentConfig).toContain('acpServerType: String!');
      expect(agentConfig).toContain('modeId: String');
      expect(agentConfig).toContain('modelId: String');
      expect(workingDirectory).toContain('id: ID!');
      expect(workingDirectory).toContain('name: String!');
      expect(workingDirectory).toContain('path: String!');
      expect(workingDirectory).toContain('controllerName: String');
      expect(projectWorkspace).toContain('id: ID!');
      expect(projectWorkspace).toContain('name: String!');
      expect(projectWorkspace).toContain('path: String!');
      expect(projectWorkspace).toContain('controllerName: String');
      expect(readResult).toContain('markedCount: Int!');
      expect(readResult).toContain('unreadForHuman: Int!');

      // 三个受控写入口
      expect(mutation).toContain(
        'destroyWorkgroupMember(id: ID!, memberId: ID!): WorkgroupMember!',
      );
      expect(mutation).toContain(
        'retryWorkgroupMember(id: ID!, memberId: ID!): WorkgroupMember!',
      );
      expect(mutation).toContain(
        'markWorkgroupMessagesRead(id: ID!): WorkgroupMessagesReadResult!',
      );

      // 目标上限注释口径（类型不变）
      expect(createInput).toContain('goal: String!');
    }
  });

  it('T-WGSCHEMA1(#762): 成员模型读模型 4 字段 + 2 类型 + 换模型 mutation 双向同现', () => {
    const contract = readFileSync(WORKGROUP_CONTRACT, 'utf-8');
    for (const source of [contract, workgroupTypeDefs]) {
      const member = definitionPrint(source, 'WorkgroupMember');
      expect(member).toContain('effectiveModelId: String');
      expect(member).toContain('effectiveModeId: String');
      expect(member).toContain('availableModels: [WorkgroupMemberModelOption!]');
      expect(member).toContain('availableModes: [WorkgroupMemberModeOption!]');
      // 契约边界：GraphQL WorkgroupMember 不含 acpServerType
      expect(member).not.toContain('acpServerType');

      const modelOption = definitionPrint(source, 'WorkgroupMemberModelOption');
      expect(modelOption).toContain('id: String!');
      expect(modelOption).toContain('name: String!');
      expect(modelOption).toContain('provider: String');
      expect(modelOption).not.toContain('provider: String!');

      const modeOption = definitionPrint(source, 'WorkgroupMemberModeOption');
      expect(modeOption).toContain('id: String!');
      expect(modeOption).toContain('name: String!');
      expect(modeOption).toContain('description: String');

      const mutation = definitionPrint(source, 'Mutation');
      expect(mutation).toContain(
        'switchWorkgroupMemberModel(workgroupId: ID!, memberId: ID!, modelId: String!, modeId: String, continuePrompt: String): WorkgroupMember!',
      );
    }
  });

  it('Session 输出含 workgroupInstanceId / workgroupMemberId 且契约双向同现', () => {
    const contract = readFileSync(SESSION_CONTRACT, 'utf-8');
    for (const field of ['workgroupInstanceId', 'workgroupMemberId']) {
      expect(definitionPrint(sessionTypeDefs, 'Session')).toContain(`${field}: ID`);
      expect(definitionPrint(contract, 'Session')).toContain(`${field}: ID`);
    }
  });
});
