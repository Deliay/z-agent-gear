import { describe, it, expect } from 'vitest';
import {
  buildMemberPrompt,
  buildOrchestratorPrompt,
  buildRecoveryPrompt,
} from './workgroup-prompts.js';

/**
 * 协作约定条件化（T-WGT-PROMPT）与恢复提示模板（T-WGR-PROMPT）单一来源守卫。
 *
 * 依据：实现计划 §5 测试矩阵、提案 §5.2-4/5。提示词是产品可见文案，逐字锁定关键约定。
 */
describe('Workgroup 协作约定条件化（T-WGT-PROMPT）', () => {
  const orchestrator = (initNewWorktree: boolean) =>
    buildOrchestratorPrompt({ workgroupName: 'Alpha', goal: 'ship it', initNewWorktree });
  const member = (initNewWorktree: boolean) =>
    buildMemberPrompt({
      workgroupName: 'Alpha',
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
      initNewWorktree,
    });

  it('initNewWorktree=true → 独立 Worktree 约定（编排者与成员同口径）', () => {
    for (const prompt of [orchestrator(true), member(true)]) {
      expect(prompt).toContain('每个角色在自己的 Git Worktree 中工作');
      expect(prompt).toContain('强制销毁 Worktree');
      expect(prompt).not.toContain('共享项目工作区目录');
    }
  });

  it('initNewWorktree=false → 共享目录约定（互斥替换，不复制独立约定）', () => {
    for (const prompt of [orchestrator(false), member(false)]) {
      expect(prompt).toContain('共享项目工作区目录');
      expect(prompt).toContain('改动相互可见');
      expect(prompt).not.toContain('每个角色在自己的 Git Worktree 中工作');
      expect(prompt).not.toContain('强制销毁 Worktree');
    }
  });

  it('缺省入参沿用独立 Worktree 约定（存量行为零回归）', () => {
    expect(buildOrchestratorPrompt({ workgroupName: 'Alpha', goal: 'ship it' })).toContain(
      '每个角色在自己的 Git Worktree 中工作',
    );
    expect(
      buildMemberPrompt({
        workgroupName: 'Alpha',
        slug: 'dev',
        subject: '开发',
        initialPrompt: '实现',
      }),
    ).toContain('每个角色在自己的 Git Worktree 中工作');
  });
});

describe('Workgroup 恢复提示模板（T-WGR-PROMPT）', () => {
  it('包含会话中断、未读查收与继续原任务指引（单一来源）', () => {
    const prompt = buildRecoveryPrompt();
    expect(prompt).toContain('会话曾中断');
    expect(prompt).toContain('messages_unread');
    expect(prompt).toContain('继续原任务');
  });
});
