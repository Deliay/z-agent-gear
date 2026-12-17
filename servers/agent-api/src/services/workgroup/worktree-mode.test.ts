import { describe, it, expect } from 'vitest';
import { WorkgroupError } from './errors.js';
import {
  WORKGROUP_MEMBER_WORKTREE_MODES,
  WORKTREE_MODES,
  deriveGroupWorktreeMode,
  deriveMemberWorktreeScope,
  mirrorInitNewWorktree,
  resolveGroupWorktreeMode,
  resolveMemberWorktreeMode,
  resolveMemberWorktreeScope,
  toStoredMemberWorktreeMode,
} from './worktree-mode.js';
import { config } from '../../config/index.js';

/** T-WGWTM1~3：组级三态解析、成员生效矩阵与存量派生（纯函数） */
describe('resolveGroupWorktreeMode（T-WGWTM1）', () => {
  it('worktreeMode 优先且三态原样返回', () => {
    for (const mode of WORKTREE_MODES) {
      expect(resolveGroupWorktreeMode({ worktreeMode: mode })).toBe(mode);
    }
  });

  it('仅给 initNewWorktree：true → PER_MEMBER，false → NONE', () => {
    expect(resolveGroupWorktreeMode({ initNewWorktree: true })).toBe('PER_MEMBER');
    expect(resolveGroupWorktreeMode({ initNewWorktree: false })).toBe('NONE');
  });

  it('都不给 → PER_MEMBER（与现状一致）', () => {
    expect(resolveGroupWorktreeMode({})).toBe('PER_MEMBER');
    expect(resolveGroupWorktreeMode({ worktreeMode: null, initNewWorktree: null })).toBe(
      'PER_MEMBER',
    );
  });

  it('两者同时给出且映射一致 → 采用该模式', () => {
    expect(resolveGroupWorktreeMode({ worktreeMode: 'PER_MEMBER', initNewWorktree: true })).toBe(
      'PER_MEMBER',
    );
    expect(resolveGroupWorktreeMode({ worktreeMode: 'NONE', initNewWorktree: false })).toBe('NONE');
  });

  it('两者同时给出且语义冲突 → INVALID_PARAMS（文案含冲突）', () => {
    expect(() =>
      resolveGroupWorktreeMode({ worktreeMode: 'GROUP_SHARED', initNewWorktree: false }),
    ).toThrowError('worktreeMode 与 initNewWorktree 不能同时指定且语义冲突');
    expect(() =>
      resolveGroupWorktreeMode({ worktreeMode: 'NONE', initNewWorktree: true }),
    ).toThrow(WorkgroupError);
  });

  it('非法值 → INVALID_PARAMS 且回带允许集合', () => {
    try {
      resolveGroupWorktreeMode({ worktreeMode: 'SHARED' });
      throw new Error('expected throw');
    } catch (err) {
      expect(err).toBeInstanceOf(WorkgroupError);
      const error = err as WorkgroupError;
      expect(error.code).toBe('INVALID_PARAMS');
      expect(error.message).toContain('NONE / GROUP_SHARED / PER_MEMBER');
      expect(error.details?.allowed).toEqual([...WORKTREE_MODES]);
    }
  });
});

describe('resolveMemberWorktreeScope（T-WGWTM2 3×3 矩阵）', () => {
  const matrix: Array<{
    group: 'NONE' | 'GROUP_SHARED' | 'PER_MEMBER';
    member: 'INHERIT' | 'ISOLATED' | 'WORKSPACE';
    scope: 'GROUP_SHARED' | 'MEMBER_ISOLATED' | null;
  }> = [
    { group: 'NONE', member: 'INHERIT', scope: null },
    { group: 'NONE', member: 'WORKSPACE', scope: null },
    { group: 'NONE', member: 'ISOLATED', scope: 'MEMBER_ISOLATED' },
    { group: 'GROUP_SHARED', member: 'INHERIT', scope: 'GROUP_SHARED' },
    { group: 'GROUP_SHARED', member: 'ISOLATED', scope: 'MEMBER_ISOLATED' },
    { group: 'GROUP_SHARED', member: 'WORKSPACE', scope: null },
    { group: 'PER_MEMBER', member: 'INHERIT', scope: 'MEMBER_ISOLATED' },
    { group: 'PER_MEMBER', member: 'ISOLATED', scope: 'MEMBER_ISOLATED' },
    { group: 'PER_MEMBER', member: 'WORKSPACE', scope: null },
  ];

  it.each(matrix)('$group × $member → $scope', ({ group, member, scope }) => {
    expect(resolveMemberWorktreeScope(group, member)).toBe(scope);
  });

  it('成员覆盖缺省 INHERIT；非法值回带允许集合', () => {
    expect(resolveMemberWorktreeMode(undefined)).toBe('INHERIT');
    expect(resolveMemberWorktreeMode(null)).toBe('INHERIT');
    for (const mode of WORKGROUP_MEMBER_WORKTREE_MODES) {
      expect(resolveMemberWorktreeMode(mode)).toBe(mode === 'WORKSPACE' ? 'WORKING_DIRECTORY' : mode);
    }
    try {
      resolveMemberWorktreeMode('SHARED');
      throw new Error('expected throw');
    } catch (err) {
      const error = err as WorkgroupError;
      expect(error.code).toBe('INVALID_PARAMS');
      expect(error.message).toContain('INHERIT / ISOLATED / WORKING_DIRECTORY');
      expect(error.details?.allowed).toEqual(['INHERIT', 'ISOLATED', 'WORKING_DIRECTORY']);
    }
  });
});

describe('存量派生（T-WGWTM3）', () => {
  it('组：缺失 worktreeMode 时按 initNewWorktree 解释', () => {
    expect(deriveGroupWorktreeMode({ agentConfig: { initNewWorktree: true } })).toBe('PER_MEMBER');
    expect(deriveGroupWorktreeMode({ agentConfig: { initNewWorktree: false } })).toBe('NONE');
    expect(deriveGroupWorktreeMode({ agentConfig: {} })).toBe('PER_MEMBER');
    expect(deriveGroupWorktreeMode({ agentConfig: { initNewWorktree: null } })).toBe('PER_MEMBER');
  });

  it('组：已有 worktreeMode 时以权威值为准（即使镜像陈旧）', () => {
    expect(
      deriveGroupWorktreeMode({
        worktreeMode: 'GROUP_SHARED',
        agentConfig: { initNewWorktree: true },
      }),
    ).toBe('GROUP_SHARED');
  });

  it('成员：scope 优先；缺失时 branch → MEMBER_ISOLATED、path → GROUP_SHARED、否则 null', () => {
    expect(deriveMemberWorktreeScope({ worktreeScope: 'GROUP_SHARED', worktreeBranch: 'x' })).toBe(
      'GROUP_SHARED',
    );
    expect(deriveMemberWorktreeScope({ worktreeBranch: 'ws/dev', worktreePath: '/p' })).toBe(
      'MEMBER_ISOLATED',
    );
    expect(deriveMemberWorktreeScope({ worktreePath: '/p' })).toBe('GROUP_SHARED');
    expect(deriveMemberWorktreeScope({})).toBeNull();
  });

  it('镜像恒等于 mode === PER_MEMBER', () => {
    expect(mirrorInitNewWorktree('PER_MEMBER')).toBe(true);
    expect(mirrorInitNewWorktree('GROUP_SHARED')).toBe(false);
    expect(mirrorInitNewWorktree('NONE')).toBe(false);
  });
});

describe('toStoredMemberWorktreeMode 兼容写值开关', () => {
  it('flag=false writes legacy WORKSPACE for canonical WORKING_DIRECTORY; flag=true writes canonical', () => {
    const original = config.workgroupMemberWorktreeModeWriteCanonical;
    try {
      config.workgroupMemberWorktreeModeWriteCanonical = false;
      expect(toStoredMemberWorktreeMode('WORKING_DIRECTORY')).toBe('WORKSPACE');
      expect(toStoredMemberWorktreeMode('INHERIT')).toBe('INHERIT');
      expect(toStoredMemberWorktreeMode('ISOLATED')).toBe('ISOLATED');
      config.workgroupMemberWorktreeModeWriteCanonical = true;
      expect(toStoredMemberWorktreeMode('WORKING_DIRECTORY')).toBe('WORKING_DIRECTORY');
    } finally {
      config.workgroupMemberWorktreeModeWriteCanonical = original;
    }
  });
});
