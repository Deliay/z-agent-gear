import { describe, it, expect } from 'vitest';
import {
  buildContinueNudge,
  buildHumanNudgeMessage,
  buildIdleAlertNotice,
  buildIdleEscalation,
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

describe('Workgroup 汇报/处置纪律与三类注入文案（T-WGPR1~4）', () => {
  it('T-WGPR1: 成员提示词要求回合结束前汇报，受阻声明仅当前回合有效', () => {
    const prompt = buildMemberPrompt({
      workgroupName: 'Alpha',
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    expect(prompt).toContain('每轮结束前必须用 `status_update` 或 `message_send` 向 @orchestrator 汇报本轮结果');
    expect(prompt).toContain('受阻声明仅当前回合有效');
  });

  it('T-WGPR2: 编排者提示词要求先 members_list 核对再处置，不得无脑重复催促', () => {
    const prompt = buildOrchestratorPrompt({ workgroupName: 'Alpha', goal: 'ship it' });
    expect(prompt).toContain('先调用 `members_list`');
    expect(prompt).toContain('不得无脑重复催促');
    expect(prompt).toContain('已声明受阻的成员应协助');
    expect(prompt).toContain('`members_list`');
  });

  it('T-WGPR3: 第 1 层催促文案要求继续并汇报，受阻需再次声明', () => {
    const prompt = buildContinueNudge();
    expect(prompt).toContain('请继续当前任务');
    expect(prompt).toContain('status_update');
    expect(prompt).toContain('受阻声明仅当前回合有效');
  });

  it('T-WGPR4: 第 2 层告警含成员/最后活动/已处理次数/申报状态；升级文案只含元数据', () => {
    const notice = buildIdleAlertNotice({
      memberSlug: 'dev',
      memberSubject: '开发',
      lastSessionActivityAt: '2026-12-12T08:00:00.000Z',
      idleActionCount: 2,
      statusSubject: '已完成初评',
      statusDescription: '等待补充测试',
    });
    expect(notice).toContain('dev');
    expect(notice).toContain('最后活动时间：2026-12-12T08:00:00.000Z');
    expect(notice).toContain('已自动处理 2 次');
    expect(notice).toContain('已完成初评');

    const escalation = buildIdleEscalation({
      workgroupName: 'Alpha',
      memberSlug: 'dev',
      memberSubject: '开发',
      idleActionCount: 2,
    });
    expect(escalation.summary).toContain('Alpha');
    expect(escalation.summary).toContain('dev');
    expect(escalation.summary).not.toContain('等待补充测试');
  });

  it('T-WGPR4: 人工催促文案单行化备注、缺省可用', () => {
    expect(buildHumanNudgeMessage()).toContain('请继续当前任务');
    expect(buildHumanNudgeMessage('  请补充\n测试  ')).toContain('备注：请补充 测试');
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
