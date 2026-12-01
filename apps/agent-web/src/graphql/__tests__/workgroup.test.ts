import { describe, expect, it } from 'vitest';
import { print } from 'graphql';
import {
  ARCHIVE_WORKGROUP,
  DELETE_WORKGROUP,
  DESTROY_WORKGROUP_WORKTREE,
  DESTROY_WORKGROUP_WORKTREES,
  GET_WORKGROUP,
  GET_WORKGROUPS,
  GET_WORKGROUP_WORKTREES,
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
