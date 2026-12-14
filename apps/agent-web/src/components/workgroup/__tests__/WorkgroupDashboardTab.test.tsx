import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WorkgroupMemberData } from '@/graphql/workgroup';
import WorkgroupDashboardTab from '../WorkgroupDashboardTab';

function member(overrides: Partial<WorkgroupMemberData> = {}): WorkgroupMemberData {
  return {
    id: 'm-1',
    slug: 'backend',
    kind: 'MEMBER',
    subject: '后端开发',
    statusSubject: '实现接口',
    statusDescription: '等待测试',
    state: 'ACTIVE',
    sessionId: 's-1',
    statusUpdatedAt: new Date().toISOString(),
    sessionStatus: 'idling',
    lastSessionActivityAt: new Date().toISOString(),
    idleActionCount: 0,
    idleActionAt: null,
    idleStalled: false,
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    destroyedAt: null,
    ...overrides,
  };
}

describe('WorkgroupDashboardTab 运行态与催促入口（#761 / T-WGWEB5）', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('空闲成员显示「空闲中」、最后活动与「申报更新于」，而不是「工作中」', () => {
    render(<WorkgroupDashboardTab members={[member()]} onSelectMember={vi.fn()} />);

    const row = screen.getByTestId('workgroup-member-row-backend');
    expect(within(row).getByText('空闲中')).toBeInTheDocument();
    expect(within(row).queryByText('工作中')).not.toBeInTheDocument();

    const runtime = screen.getByTestId('workgroup-member-runtime-backend');
    expect(runtime).toHaveTextContent('最后活动于');

    const statusUpdated = screen.getByTestId('workgroup-member-status-updated-backend');
    expect(statusUpdated).toHaveTextContent('申报更新于');
    expect(statusUpdated).not.toHaveTextContent('尚未申报');
    expect(statusUpdated).not.toHaveTextContent('申报状态：');
  });

  it('T-WGWEB5c: 申报更新时间对所有非 HUMAN 成员展示，最后活动仅空闲 / 停滞行', () => {
    render(
      <WorkgroupDashboardTab
        members={[
          member({ id: 'm-running', slug: 'running', sessionStatus: 'running' }),
          member({ id: 'm-human', slug: 'human', kind: 'HUMAN', sessionId: null }),
        ]}
        onSelectMember={vi.fn()}
      />,
    );

    expect(screen.getByTestId('workgroup-member-status-updated-running')).toHaveTextContent(
      '申报更新于',
    );
    expect(screen.queryByTestId('workgroup-member-runtime-running')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-member-status-updated-human')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-member-runtime-human')).not.toBeInTheDocument();
  });

  it('T-WGWEB5b: 本地 tick 推进「最后活动于」，不依赖 Apollo 轮询重渲染', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T10:00:00.000Z'));
    const lastActivity = new Date(Date.now() - 5 * 60_000).toISOString();

    render(
      <WorkgroupDashboardTab
        members={[member({ lastSessionActivityAt: lastActivity })]}
        onSelectMember={vi.fn()}
      />,
    );

    const runtime = screen.getByTestId('workgroup-member-runtime-backend');
    expect(runtime).toHaveTextContent('5 分钟前');

    act(() => {
      vi.advanceTimersByTime(60_000);
    });

    expect(runtime).toHaveTextContent('6 分钟前');
  });

  it('停滞成员显示「停滞」徽标与自动处理次数 / 最近处理时间', () => {
    render(
      <WorkgroupDashboardTab
        members={[
          member({
            idleActionCount: 2,
            idleActionAt: '2026-12-02T03:04:00.000Z',
            idleStalled: true,
          }),
        ]}
        onSelectMember={vi.fn()}
      />,
    );

    const row = screen.getByTestId('workgroup-member-row-backend');
    expect(within(row).getByText('停滞')).toBeInTheDocument();
    const stalled = screen.getByTestId('workgroup-member-stalled-backend');
    expect(stalled).toHaveTextContent('已自动处理 2/2 次');
    expect(stalled).toHaveTextContent('最近处理于');
  });

  it('仅 ACTIVE + idling 且未归档时渲染「催促继续」入口', () => {
    const { rerender } = render(
      <WorkgroupDashboardTab
        members={[
          member({ id: 'm-idle', slug: 'idle' }),
          member({ id: 'm-running', slug: 'running', sessionStatus: 'running' }),
          member({ id: 'm-failed', slug: 'failed', state: 'FAILED' }),
          member({ id: 'm-human', slug: 'human', kind: 'HUMAN', sessionId: null }),
        ]}
        onSelectMember={vi.fn()}
        onNudgeMember={vi.fn(async () => undefined)}
      />,
    );

    expect(screen.getByTestId('workgroup-member-nudge-idle')).toHaveTextContent('催促继续');
    expect(screen.queryByTestId('workgroup-member-nudge-running')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-member-nudge-failed')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-member-nudge-human')).not.toBeInTheDocument();

    rerender(
      <WorkgroupDashboardTab
        members={[member({ id: 'm-idle', slug: 'idle' })]}
        onSelectMember={vi.fn()}
        onNudgeMember={vi.fn(async () => undefined)}
        archived
      />,
    );
    expect(screen.queryByTestId('workgroup-member-nudge-idle')).not.toBeInTheDocument();
  });

  it('点击「催促继续」打开备注弹窗，提交备注并互斥禁用入口', async () => {
    let resolveNudge: () => void = () => undefined;
    const onNudgeMember = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveNudge = resolve;
        }),
    );

    render(
      <WorkgroupDashboardTab
        members={[
          member({ id: 'm-idle', slug: 'idle' }),
          member({ id: 'm-other', slug: 'other' }),
        ]}
        onSelectMember={vi.fn()}
        onNudgeMember={onNudgeMember}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-member-nudge-idle'));

    const dialog = await screen.findByTestId('workgroup-nudge-dialog');
    expect(dialog).toHaveTextContent('催促继续');
    expect(dialog).toHaveTextContent('@idle');

    fireEvent.change(screen.getByTestId('workgroup-nudge-note'), {
      target: { value: '请继续补充测试\n并汇报进展' },
    });
    expect((screen.getByTestId('workgroup-nudge-note') as HTMLTextAreaElement).value).toBe(
      '请继续补充测试 并汇报进展',
    );

    fireEvent.click(screen.getByTestId('workgroup-nudge-submit'));
    fireEvent.click(screen.getByTestId('workgroup-nudge-submit'));

    await waitFor(() => expect(onNudgeMember).toHaveBeenCalledTimes(1));
    expect(onNudgeMember).toHaveBeenCalledWith(
      expect.objectContaining({ slug: 'idle' }),
      '请继续补充测试 并汇报进展',
    );
    // 提交中：两个成员的催促入口同步禁用
    expect(screen.getByTestId('workgroup-member-nudge-idle')).toBeDisabled();
    expect(screen.getByTestId('workgroup-member-nudge-other')).toBeDisabled();

    resolveNudge();
    await waitFor(() =>
      expect(screen.queryByTestId('workgroup-nudge-dialog')).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId('workgroup-member-nudge-other')).toBeEnabled();
  });

  it('催促失败时弹窗就地展示服务端文案且不关闭', async () => {
    const onNudgeMember = vi.fn(async () => {
      throw new Error('成员会话不处于空闲状态，无法催促');
    });

    render(
      <WorkgroupDashboardTab
        members={[member({ id: 'm-idle', slug: 'idle' })]}
        onSelectMember={vi.fn()}
        onNudgeMember={onNudgeMember}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-member-nudge-idle'));
    fireEvent.click(await screen.findByTestId('workgroup-nudge-submit'));

    const error = await screen.findByTestId('workgroup-nudge-error');
    expect(error).toHaveTextContent('成员会话不处于空闲状态，无法催促');
    expect(screen.getByTestId('workgroup-nudge-dialog')).toBeInTheDocument();
  });
});

const MODEL_OPTIONS = [
  { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', provider: 'anthropic' },
  { id: 'claude-opus-4', name: 'Claude Opus 4', provider: 'anthropic' },
];

const MODE_OPTIONS = [
  { id: 'build', name: 'Build', description: '实现模式' },
  { id: 'plan', name: 'Plan', description: '规划模式' },
];

describe('WorkgroupDashboardTab 成员当前生效模型与更换入口（#762 / T-WGWEB15）', () => {
  it('成员行展示当前生效模型与模式（名称优先，回退 id），并区分继承 / 覆盖', () => {
    render(
      <WorkgroupDashboardTab
        members={[
          member({
            id: 'm-inherit',
            slug: 'inherit',
            agentConfig: null,
            effectiveModelId: 'claude-opus-4',
            effectiveModeId: 'plan',
            availableModels: MODEL_OPTIONS,
            availableModes: MODE_OPTIONS,
          }),
          member({
            id: 'm-override',
            slug: 'override',
            agentConfig: { acpServerType: 'opencode', modeId: 'build', modelId: 'claude-sonnet-4' },
            effectiveModelId: 'claude-sonnet-4',
            effectiveModeId: 'build',
            availableModels: MODEL_OPTIONS,
            availableModes: MODE_OPTIONS,
          }),
        ]}
        onSelectMember={vi.fn()}
      />,
    );

    const inherited = screen.getByTestId('workgroup-member-config-inherit');
    expect(inherited).toHaveTextContent('继承');
    expect(inherited).toHaveTextContent('Claude Opus 4');
    expect(inherited).toHaveTextContent('Plan');

    const override = screen.getByTestId('workgroup-member-config-override');
    expect(override).toHaveTextContent('覆盖');
    expect(override).toHaveTextContent('Claude Sonnet 4');
    expect(override).toHaveTextContent('Build');
  });

  it('清单未就绪时回退模型 id，空模式显示「默认模式」', () => {
    render(
      <WorkgroupDashboardTab
        members={[
          member({
            effectiveModelId: 'unknown-model-x',
            effectiveModeId: null,
            availableModels: null,
            availableModes: null,
          }),
        ]}
        onSelectMember={vi.fn()}
      />,
    );

    const capsule = screen.getByTestId('workgroup-member-config-backend');
    expect(capsule).toHaveTextContent('unknown-model-x');
    expect(capsule).toHaveTextContent('默认模式');
  });

  it('仅执行中 / 空闲中且可操作的成员渲染「更换模型」入口', () => {
    const { rerender } = render(
      <WorkgroupDashboardTab
        members={[
          member({ id: 'm-idle', slug: 'idle' }),
          member({ id: 'm-running', slug: 'running', sessionStatus: 'running' }),
          member({ id: 'm-failed', slug: 'failed', state: 'FAILED' }),
          member({ id: 'm-connecting', slug: 'connecting', sessionStatus: 'connecting' }),
          member({ id: 'm-human', slug: 'human', kind: 'HUMAN', sessionId: null }),
        ]}
        onSelectMember={vi.fn()}
        onSwitchMemberModel={vi.fn(async () => undefined)}
      />,
    );

    expect(screen.getByTestId('workgroup-member-switch-model-idle')).toBeInTheDocument();
    expect(screen.getByTestId('workgroup-member-switch-model-running')).toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-member-switch-model-failed')).not.toBeInTheDocument();
    expect(
      screen.queryByTestId('workgroup-member-switch-model-connecting'),
    ).not.toBeInTheDocument();
    expect(screen.queryByTestId('workgroup-member-switch-model-human')).not.toBeInTheDocument();

    rerender(
      <WorkgroupDashboardTab
        members={[member({ id: 'm-idle', slug: 'idle' })]}
        onSelectMember={vi.fn()}
        onSwitchMemberModel={vi.fn(async () => undefined)}
        archived
      />,
    );
    expect(screen.queryByTestId('workgroup-member-switch-model-idle')).not.toBeInTheDocument();
  });

  it('点击入口打开弹窗，提交目标模型与续跑指令并调用父级', async () => {
    const onSwitchMemberModel = vi.fn(async () => undefined);
    render(
      <WorkgroupDashboardTab
        members={[
          member({
            effectiveModelId: 'claude-sonnet-4',
            effectiveModeId: 'build',
            availableModels: MODEL_OPTIONS,
            availableModes: MODE_OPTIONS,
          }),
        ]}
        onSelectMember={vi.fn()}
        onSwitchMemberModel={onSwitchMemberModel}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-member-switch-model-backend'));
    const dialog = await screen.findByTestId('workgroup-switch-model-dialog');
    expect(dialog).toHaveTextContent('后端开发');

    fireEvent.click(screen.getByTestId('workgroup-switch-model-option-claude-opus-4'));
    fireEvent.change(screen.getByTestId('workgroup-switch-model-prompt'), {
      target: { value: '重点补齐测试' },
    });
    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));

    await waitFor(() =>
      expect(onSwitchMemberModel).toHaveBeenCalledWith(
        expect.objectContaining({ slug: 'backend' }),
        {
          modelId: 'claude-opus-4',
          modeId: undefined,
          continuePrompt: '重点补齐测试',
        },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByTestId('workgroup-switch-model-dialog')).not.toBeInTheDocument(),
    );
  });

  it('更换失败时弹窗就地展示原因且不关闭；其他成员操作进行中时本入口禁用', async () => {
    const onSwitchMemberModel = vi.fn(async () => {
      throw new Error('会话不可写');
    });
    const { rerender } = render(
      <WorkgroupDashboardTab
        members={[
          member({
            id: 'm-idle',
            slug: 'idle',
            effectiveModelId: 'claude-sonnet-4',
            availableModels: MODEL_OPTIONS,
          }),
          member({ id: 'm-other', slug: 'other' }),
        ]}
        onSelectMember={vi.fn()}
        onSwitchMemberModel={onSwitchMemberModel}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-member-switch-model-idle'));
    fireEvent.click(await screen.findByTestId('workgroup-switch-model-option-claude-opus-4'));
    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));

    expect(await screen.findByTestId('workgroup-switch-model-error')).toHaveTextContent(
      '会话不可写',
    );
    expect(screen.getByTestId('workgroup-switch-model-dialog')).toBeInTheDocument();

    // 页面级切换中（switchingSlug 由父级维护）：所有成员入口禁用
    rerender(
      <WorkgroupDashboardTab
        members={[
          member({ id: 'm-idle', slug: 'idle' }),
          member({ id: 'm-other', slug: 'other' }),
        ]}
        onSelectMember={vi.fn()}
        onSwitchMemberModel={onSwitchMemberModel}
        switchingSlug="other"
      />,
    );

    const idleSwitch = screen.getByTestId('workgroup-member-switch-model-idle');
    expect(idleSwitch).toBeDisabled();
    expect(idleSwitch).toHaveAttribute('title', '正在处理其他成员，请稍候');
  });
});
