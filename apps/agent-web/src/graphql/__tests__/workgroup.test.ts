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
  GET_WORKGROUP_WORKTREES,
  GET_WORKGROUP_WORKTREES_OVERVIEW,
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
