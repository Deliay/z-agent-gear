import { describe, expect, it } from 'vitest';
import { print } from 'graphql';
import {
  ARCHIVE_WORKGROUP,
  DELETE_WORKGROUP,
  DESTROY_WORKGROUP_SHARED_WORKTREE,
  DESTROY_WORKGROUP_WORKTREE,
  DESTROY_WORKGROUP_WORKTREES,
  GET_WORKGROUP,
  GET_WORKGROUPS,
  GET_WORKGROUP_SHARED_WORKTREE,
  GET_WORKGROUP_SUMMARIES,
  GET_WORKGROUP_WORKTREES,
  GET_WORKGROUP_WORKTREES_OVERVIEW,
  NUDGE_WORKGROUP_MEMBER,
  SEND_WORKGROUP_MESSAGE,
  SWITCH_WORKGROUP_MEMBER_MODEL,
} from '../workgroup';

describe('工作组优化（#648）GraphQL 文档', () => {
  it('GET_WORKGROUPS 支持 archived 状态过滤变量', () => {
    const document = print(GET_WORKGROUPS);
    expect(document).toContain('$archived: Boolean');
    expect(document).toContain('workgroups(archived: $archived)');
  });

  it('工作组成员选择集包含 agentConfig 三项快照', () => {
    for (const query of [GET_WORKGROUPS, GET_WORKGROUP]) {
      const document = print(query);
      expect(document).toContain('agentConfig');
      for (const field of ['acpServerType', 'modeId', 'modelId']) {
        expect(document).toContain(field);
      }
    }
  });

  it('GET_WORKGROUP_WORKTREES 选择集覆盖契约全部字段', () => {
    const document = print(GET_WORKGROUP_WORKTREES);
    expect(document).toContain('workgroupWorktrees(id: $id)');
    for (const field of [
      'memberSlug',
      'subject',
      'kind',
      'memberState',
      'sessionId',
      'sessionStatus',
      'acpServerType',
      'worktreeBranch',
      'worktreePath',
      'cleanupState',
      'cleanupError',
      'cleanupAttemptedAt',
      'removedAt',
    ]) {
      expect(document).toContain(field);
    }
  });

  it('销毁 mutation 选择集包含逐项结果与统计', () => {
    for (const document of [
      print(DESTROY_WORKGROUP_WORKTREE),
      print(DESTROY_WORKGROUP_WORKTREES),
    ]) {
      for (const field of [
        'destroyed',
        'failed',
        'skipped',
        'rejected',
        'results',
        'success',
        'error',
      ]) {
        expect(document).toContain(field);
      }
    }
    expect(print(DESTROY_WORKGROUP_WORKTREE)).toContain(
      'destroyWorkgroupWorktree(id: $id, memberId: $memberId)',
    );
    expect(print(DESTROY_WORKGROUP_WORKTREES)).toContain(
      'destroyWorkgroupWorktrees(id: $id)',
    );
  });

  it('归档 / 删除 mutation 携带 destroyWorktrees 变量', () => {
    expect(print(ARCHIVE_WORKGROUP)).toContain(
      'archiveWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees)',
    );
    expect(print(DELETE_WORKGROUP)).toContain(
      'deleteWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees)',
    );
  });
});

describe('工作组 Worktree 三态（#760）GraphQL 文档', () => {
  it('工作组与成员选择集覆盖组级三态 / 共享快照 / 成员覆盖字段', () => {
    for (const query of [GET_WORKGROUPS, GET_WORKGROUP]) {
      const document = print(query);
      for (const field of [
        'worktreeMode',
        'initNewWorktree',
        'worktreePath',
        'worktreeBranch',
        'worktreeCleanupState',
        'worktreeCleanupError',
        'worktreeCleanupAttemptedAt',
        'worktreeRemovedAt',
        'worktreeScope',
      ]) {
        expect(document).toContain(field);
      }
    }
  });

  it('成员 Worktree 选择集新增 activeSessionCount', () => {
    expect(print(GET_WORKGROUP_WORKTREES)).toContain('activeSessionCount');
  });

  it('Worktrees 概览查询在同一 operation 同时取成员行与组共享行', () => {
    const document = print(GET_WORKGROUP_WORKTREES_OVERVIEW);
    expect(document).toContain('workgroupWorktrees(id: $id)');
    expect(document).toContain('workgroupSharedWorktree(id: $id)');
    expect(document).toContain('activeSessionCount');
    expect(document).toContain('cleanupState');
  });

  it('组共享查询与销毁 mutation 选择集齐全', () => {
    const shared = print(GET_WORKGROUP_SHARED_WORKTREE);
    expect(shared).toContain('workgroupSharedWorktree(id: $id)');
    for (const field of [
      'worktreePath',
      'worktreeBranch',
      'activeSessionCount',
      'cleanupState',
      'cleanupError',
      'cleanupAttemptedAt',
      'removedAt',
    ]) {
      expect(shared).toContain(field);
    }

    const destroy = print(DESTROY_WORKGROUP_SHARED_WORKTREE);
    expect(destroy).toContain('destroyWorkgroupSharedWorktree(id: $id)');
    for (const field of ['success', 'skipped', 'rejected', 'error']) {
      expect(destroy).toContain(field);
    }
  });

  it('批量销毁结果选择集新增 shared 明细', () => {
    for (const document of [
      print(DESTROY_WORKGROUP_WORKTREE),
      print(DESTROY_WORKGROUP_WORKTREES),
    ]) {
      expect(document).toContain('shared');
      expect(document).toContain('success');
      expect(document).toContain('skipped');
      expect(document).toContain('rejected');
    }
  });
});

describe('成员运行态与催促入口（#761 / T-WGWEB4）', () => {
  const RUNTIME_FIELDS = [
    'statusUpdatedAt',
    'sessionStatus',
    'lastSessionActivityAt',
    'idleActionCount',
    'idleActionAt',
    'idleStalled',
  ];

  it('GET_WORKGROUP 详情 fragment 请求全部 6 个运行态字段', () => {
    const document = print(GET_WORKGROUP);
    for (const field of RUNTIME_FIELDS) {
      expect(document).toContain(field);
    }
    expect(document).toContain('WorkgroupMemberRuntimeFields');
  });

  it('GET_WORKGROUPS 侧边栏基础 fragment 不请求运行态字段（零额外聚合）', () => {
    const document = print(GET_WORKGROUPS);
    for (const field of RUNTIME_FIELDS) {
      expect(document).not.toContain(field);
    }
    expect(document).not.toContain('WorkgroupMemberRuntimeFields');
    // 基础字段仍然完整
    expect(document).toContain('WorkgroupMemberFields');
    expect(document).toContain('agentConfig');
  });

  it('NUDGE_WORKGROUP_MEMBER mutation 携带 id / memberId / note 并返回消息元数据', () => {
    const document = print(NUDGE_WORKGROUP_MEMBER);
    expect(document).toContain('$id: ID!');
    expect(document).toContain('$memberId: ID!');
    expect(document).toContain('$note: String');
    expect(document).toContain('nudgeWorkgroupMember(id: $id, memberId: $memberId, note: $note)');
    for (const field of ['sender', 'receivers', 'unreadForHuman', 'createdAt']) {
      expect(document).toContain(field);
    }
  });
});

describe('工作组稳定性与耐用性加固（#763）GraphQL 文档', () => {
  it('GET_WORKGROUP_SUMMARIES 使用汇总读模型最小选择集（不含成员与消息明细）', () => {
    const document = print(GET_WORKGROUP_SUMMARIES);
    expect(document).toContain('$archived: Boolean');
    expect(document).toContain('workgroupSummaries(archived: $archived)');
    for (const field of ['id', 'name', 'status', 'createdAt', 'unreadForHuman', 'memberCount']) {
      expect(document).toContain(field);
    }
    // 列表请求体不随数据量放大
    expect(document).not.toContain('members');
    expect(document).not.toContain('messages');
  });

  it('消息选择集与发送 mutation 均携带投递方式 delivery', () => {
    expect(print(GET_WORKGROUP)).toContain('delivery');
    expect(print(SEND_WORKGROUP_MESSAGE)).toContain('delivery');
  });

  it('Worktree 读模型选择集携带 cleanupRetryable（成员级与组共享级）', () => {
    for (const query of [
      GET_WORKGROUP_WORKTREES,
      GET_WORKGROUP_WORKTREES_OVERVIEW,
      GET_WORKGROUP_SHARED_WORKTREE,
    ]) {
      expect(print(query)).toContain('cleanupRetryable');
    }
  });
});

const MODEL_FIELDS = [
  'effectiveModelId',
  'effectiveModeId',
  'availableModels',
  'availableModes',
] as const;

describe('工作组成员运行期更换模型（#762 / T-WGWEB10）GraphQL 文档', () => {
  it('GET_WORKGROUP 详情 fragment 请求契约 4 个模型字段（含 id/name/provider）', () => {
    const document = print(GET_WORKGROUP);
    for (const field of MODEL_FIELDS) {
      expect(document).toContain(field);
    }
    expect(document).toContain('WorkgroupMemberModelFields');
    // 模型 fragment 自身不夹带 acpServerType（契约无该字段，harness 展示取 agentConfig）
    const modelFragment = document
      .split('fragment WorkgroupMemberModelFields on WorkgroupMember')[1]
      ?.split('\n}')[0];
    expect(modelFragment).toBeTruthy();
    expect(modelFragment).not.toContain('acpServerType');
    for (const field of ['provider', 'description', 'id', 'name']) {
      expect(modelFragment).toContain(field);
    }
  });

  it('GET_WORKGROUPS 侧边栏基础 fragment 不请求模型字段（零额外装配）', () => {
    const document = print(GET_WORKGROUPS);
    for (const field of MODEL_FIELDS) {
      expect(document).not.toContain(field);
    }
    expect(document).not.toContain('WorkgroupMemberModelFields');
  });

  it('SWITCH_WORKGROUP_MEMBER_MODEL mutation 携带契约全部入参并返回成员模型 + 运行态', () => {
    const document = print(SWITCH_WORKGROUP_MEMBER_MODEL);
    for (const declaration of [
      '$id: ID!',
      '$memberId: ID!',
      '$modelId: String!',
      '$modeId: String',
      '$continuePrompt: String',
    ]) {
      expect(document).toContain(declaration);
    }
    expect(document).toContain('switchWorkgroupMemberModel(');
    for (const argument of [
      'workgroupId: $id',
      'memberId: $memberId',
      'modelId: $modelId',
      'modeId: $modeId',
      'continuePrompt: $continuePrompt',
    ]) {
      expect(document).toContain(argument);
    }
    for (const field of [
      ...MODEL_FIELDS,
      'sessionStatus',
      'state',
      'agentConfig',
      'acpServerType',
    ]) {
      expect(document).toContain(field);
    }
  });
});
