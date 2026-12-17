import { describe, it, expect } from 'vitest';
import {
  buildContinueNudge,
  buildHumanNudgeMessage,
  buildIdleAlertNotice,
  buildIdleEscalation,
  buildMemberPrompt,
  buildModelSwitchedPrompt,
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
      expect(prompt).not.toContain('共享工作目录');
      expect(prompt).not.toContain('组共享 Git Worktree 约定');
    }
  });

  it('GROUP_SHARED → 组共享副本约定（不再出现「每个角色有自己的 Worktree」）', () => {
    for (const prompt of [orchestrator('GROUP_SHARED'), member('GROUP_SHARED')]) {
      expect(prompt).toContain('组共享 Git Worktree 约定');
      expect(prompt).toContain('复用同一份组共享 Worktree');
      expect(prompt).not.toContain('每个角色在自己的 Git Worktree 中工作');
      expect(prompt).not.toContain('共享工作目录');
    }
  });

  it('scope=null → 工作目录约定（互斥替换）', () => {
    for (const prompt of [orchestrator(null), member(null)]) {
      expect(prompt).toContain('共享工作目录');
      expect(prompt).toContain('改动相互可见');
      expect(prompt).not.toContain('每个角色在自己的 Git Worktree 中工作');
      expect(prompt).not.toContain('强制销毁 Worktree');
      expect(prompt).not.toContain('组共享 Git Worktree 约定');
    }
  });

  it('缺省 scope 沿用共享工作目录约定（安全缺省）', () => {
    expect(buildOrchestratorPrompt({ workgroupName: 'Alpha', goal: 'ship it' })).toContain(
      '共享工作目录',
    );
    expect(
      buildMemberPrompt({
        workgroupName: 'Alpha',
        slug: 'dev',
        subject: '开发',
        initialPrompt: '实现',
      }),
    ).toContain('共享工作目录');
  });

  it('成员覆盖 ≠ INHERIT 追加覆盖声明（实际工作目录类型 + 风险提示）', () => {
    const isolated = member('MEMBER_ISOLATED', 'ISOLATED');
    expect(isolated).toContain('工作目录覆盖声明');
    expect(isolated).toContain('成员独立 Worktree');
    expect(isolated).toContain('主动提交并推送');

    const workspace = member(null, 'WORKSPACE');
    expect(workspace).toContain('工作目录覆盖声明');
    expect(workspace).toContain('工作目录');
    expect(workspace).toContain('相互影响');

    expect(member('GROUP_SHARED', 'INHERIT')).not.toContain('工作目录覆盖声明');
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
    expect(prompt).toContain('WORKING_DIRECTORY 直接工作目录');
    expect(prompt).not.toContain('项目工作区');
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

describe('Workgroup 恢复提示模板（T-WGWTM19 / T-WGR-PROMPT）', () => {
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
    expect(buildRecoveryPrompt(null)).toContain('工作目录');
  });
});

describe('T-WGSTB23: 投递纪律提示词', () => {
  it('三套提示词均含投递纪律；不出现旧「广播立即打断全部接收者」口径', () => {
    const collaborationPrompts = [
      buildOrchestratorPrompt({ workgroupName: 'Alpha', goal: 'ship' }),
      buildMemberPrompt({
        workgroupName: 'Alpha',
        slug: 'dev',
        subject: '开发',
        initialPrompt: '实现',
      }),
    ];
    for (const prompt of collaborationPrompts) {
      expect(prompt).toContain('delivery=queue');
      expect(prompt).toContain('delivery=interrupt');
      expect(prompt).not.toContain('广播会立即打断全部接收者');
    }
    // 恢复提示只指引查收消息，不重复投递纪律
    expect(buildRecoveryPrompt('MEMBER_ISOLATED')).toContain('messages_unread');
  });
});

describe('Workgroup 成员换模型续跑提示（T-WGPR5，#762）', () => {
  it('T-WGPR5: 说明模型已切换、检查未读、继续未完成并汇报（单一来源）', () => {
    const prompt = buildModelSwitchedPrompt({
      previousModelId: 'mimo',
      modelId: 'gpt',
      modeId: 'plan',
    });
    expect(prompt).toContain('模型已切换');
    expect(prompt).toContain('gpt');
    expect(prompt).toContain('mimo');
    expect(prompt).toContain('messages_unread');
    expect(prompt).toContain('继续未完成');
    expect(prompt).toContain('status_update');
    expect(prompt).toContain('受阻');
  });

  it('T-WGPR5: 自定义指令单行化后以「附加指令」追加；空指令不追加', () => {
    const withNote = buildModelSwitchedPrompt({
      previousModelId: null,
      modelId: 'gpt',
      modeId: null,
      continuePrompt: '重点：\n先补测试',
    });
    expect(withNote).toContain('附加指令：重点： 先补测试');
    expect(withNote).not.toContain('重点：\n先补测试');

    const withoutNote = buildModelSwitchedPrompt({
      previousModelId: null,
      modelId: 'gpt',
      modeId: null,
      continuePrompt: '   ',
    });
    expect(withoutNote).not.toContain('附加指令');
    // 上一模型缺省时说明由默认继承推出，不出现空括号
    expect(withoutNote).not.toContain('上一模型');
  });
});
