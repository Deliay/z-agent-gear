import { describe, it, expect } from 'vitest';
import {
  buildMemberPrompt,
  buildOrchestratorPrompt,
  buildRecoveryPrompt,
} from './workgroup-prompts.js';

/**
 * 协作约定按生效范围条件化（T-WGWTM19）与恢复提示模板单一来源守卫。
 *
 * 依据：实现计划 §5 测试矩阵、提案 §5.6。提示词是产品可见文案，逐字锁定关键约定。
 */
describe('Workgroup 协作约定按生效范围条件化（T-WGWTM19）', () => {
  const orchestrator = (worktreeScope: 'GROUP_SHARED' | 'MEMBER_ISOLATED' | null) =>
    buildOrchestratorPrompt({ workgroupName: 'Alpha', goal: 'ship it', worktreeScope });
  const member = (
    worktreeScope: 'GROUP_SHARED' | 'MEMBER_ISOLATED' | null,
    memberWorktreeMode?: 'INHERIT' | 'ISOLATED' | 'WORKSPACE',
  ) =>
    buildMemberPrompt({
      workgroupName: 'Alpha',
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
      worktreeScope,
      memberWorktreeMode,
    });

  it('MEMBER_ISOLATED → 独立 Worktree 约定（编排者与成员同口径）', () => {
    for (const prompt of [orchestrator('MEMBER_ISOLATED'), member('MEMBER_ISOLATED')]) {
      expect(prompt).toContain('每个角色在自己的 Git Worktree 中工作');
      expect(prompt).toContain('强制销毁 Worktree');
      expect(prompt).not.toContain('共享项目工作区目录');
      expect(prompt).not.toContain('组共享 Git Worktree 约定');
    }
  });

  it('GROUP_SHARED → 组共享副本约定（不再出现「每个角色有自己的 Worktree」）', () => {
    for (const prompt of [orchestrator('GROUP_SHARED'), member('GROUP_SHARED')]) {
      expect(prompt).toContain('组共享 Git Worktree 约定');
      expect(prompt).toContain('复用同一份组共享 Worktree');
      expect(prompt).not.toContain('每个角色在自己的 Git Worktree 中工作');
      expect(prompt).not.toContain('共享项目工作区目录');
    }
  });

  it('scope=null → 项目工作区目录约定（互斥替换）', () => {
    for (const prompt of [orchestrator(null), member(null)]) {
      expect(prompt).toContain('共享项目工作区目录');
      expect(prompt).toContain('改动相互可见');
      expect(prompt).not.toContain('每个角色在自己的 Git Worktree 中工作');
      expect(prompt).not.toContain('强制销毁 Worktree');
      expect(prompt).not.toContain('组共享 Git Worktree 约定');
    }
  });

  it('缺省 scope 沿用项目工作区约定（安全缺省）', () => {
    expect(buildOrchestratorPrompt({ workgroupName: 'Alpha', goal: 'ship it' })).toContain(
      '共享项目工作区目录',
    );
    expect(
      buildMemberPrompt({
        workgroupName: 'Alpha',
        slug: 'dev',
        subject: '开发',
        initialPrompt: '实现',
      }),
    ).toContain('共享项目工作区目录');
  });

  it('成员覆盖 ≠ INHERIT 追加覆盖声明（实际工作目录类型 + 风险提示）', () => {
    const isolated = member('MEMBER_ISOLATED', 'ISOLATED');
    expect(isolated).toContain('工作目录覆盖声明');
    expect(isolated).toContain('成员独立 Worktree');
    expect(isolated).toContain('主动提交并推送');

    const workspace = member(null, 'WORKSPACE');
    expect(workspace).toContain('工作目录覆盖声明');
    expect(workspace).toContain('项目工作区目录');
    expect(workspace).toContain('相互影响');

    expect(member('GROUP_SHARED', 'INHERIT')).not.toContain('工作目录覆盖声明');
  });
});

describe('Workgroup 恢复提示模板（T-WGWTM19）', () => {
  it('包含会话中断、未读查收与继续原任务指引（单一来源）', () => {
    const prompt = buildRecoveryPrompt();
    expect(prompt).toContain('会话曾中断');
    expect(prompt).toContain('messages_unread');
    expect(prompt).toContain('继续原任务');
    expect(prompt).not.toContain('当前工作目录类型');
  });

  it('按生效范围追加「按当前工作目录类型继续」', () => {
    expect(buildRecoveryPrompt('GROUP_SHARED')).toContain('组共享 Worktree');
    expect(buildRecoveryPrompt('MEMBER_ISOLATED')).toContain('成员独立 Worktree');
    expect(buildRecoveryPrompt(null)).toContain('项目工作区目录');
  });
});
