import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WorkgroupMemberData } from '@/graphql/workgroup';
import WorkgroupSwitchModelDialog from '../WorkgroupSwitchModelDialog';

function member(overrides: Partial<WorkgroupMemberData> = {}): WorkgroupMemberData {
  return {
    id: 'm-1',
    slug: 'backend',
    kind: 'MEMBER',
    subject: '后端开发',
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: 's-1',
    sessionStatus: 'idling',
    lastSessionActivityAt: '2026-12-01T00:00:00.000Z',
    idleActionCount: 0,
    idleActionAt: null,
    idleStalled: false,
    agentConfig: { acpServerType: 'opencode', modeId: 'build', modelId: 'claude-sonnet-4' },
    effectiveModelId: 'claude-sonnet-4',
    effectiveModeId: 'build',
    availableModels: [
      { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', provider: 'anthropic' },
      { id: 'claude-opus-4', name: 'Claude Opus 4', provider: 'anthropic' },
    ],
    availableModes: [
      { id: 'build', name: 'Build', description: '实现模式' },
      { id: 'plan', name: 'Plan', description: '规划模式' },
    ],
    worktreeMode: 'INHERIT',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    destroyedAt: null,
    ...overrides,
  };
}

function apolloError(message: string, extensions?: Record<string, unknown>): Error {
  return Object.assign(new Error(message), {
    graphQLErrors: [{ message, extensions }],
  });
}

function renderDialog(
  options: {
    member?: WorkgroupMemberData;
    onConfirm?: (input: {
      modelId: string;
      modeId?: string | null;
      continuePrompt?: string | null;
    }) => Promise<void>;
    onOpenChange?: (open: boolean) => void;
  } = {},
) {
  const onConfirm = options.onConfirm ?? vi.fn(async () => undefined);
  const onOpenChange = options.onOpenChange ?? vi.fn();
  render(
    <WorkgroupSwitchModelDialog
      open
      member={options.member ?? member()}
      onOpenChange={onOpenChange}
      onConfirm={onConfirm}
    />,
  );
  return { onConfirm, onOpenChange };
}

describe('WorkgroupSwitchModelDialog（#762 / T-WGWEB14）', () => {
  it('默认选中当前生效模型，展示提供方；无变更时禁用提交并提示', () => {
    renderDialog();

    const current = screen.getByTestId('workgroup-switch-model-current');
    expect(current).toHaveTextContent('Claude Sonnet 4');
    expect(current).toHaveTextContent('Build');

    expect(screen.getByTestId('workgroup-switch-model-option-claude-sonnet-4')).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByTestId('workgroup-switch-model-option-claude-opus-4')).toHaveTextContent(
      'anthropic',
    );

    expect(screen.getByTestId('workgroup-switch-model-noop')).toHaveTextContent('与当前模型相同');
    expect(screen.getByTestId('workgroup-switch-model-submit')).toBeDisabled();

    fireEvent.click(screen.getByTestId('workgroup-switch-model-option-claude-opus-4'));
    expect(screen.getByTestId('workgroup-switch-model-submit')).toBeEnabled();
    expect(screen.queryByTestId('workgroup-switch-model-noop')).not.toBeInTheDocument();
  });

  it('模式清单为空时不渲染模式区，仅更换模型仍可用', () => {
    renderDialog({ member: member({ availableModes: [] }) });

    expect(screen.queryByTestId('workgroup-switch-model-mode')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('workgroup-switch-model-option-claude-opus-4'));
    expect(screen.getByTestId('workgroup-switch-model-submit')).toBeEnabled();
  });

  it('模式清单存在时默认保持当前模式；仅切换模式也允许提交', () => {
    const { onConfirm } = renderDialog();

    const select = screen.getByTestId('workgroup-switch-model-mode') as HTMLSelectElement;
    expect(select.value).toBe('');
    expect(within(select).getByText('保持当前模式（Build）')).toBeInTheDocument();

    // 模型不变、模式改为 plan → 不是无变更
    fireEvent.change(select, { target: { value: 'plan' } });
    expect(screen.getByTestId('workgroup-switch-model-submit')).toBeEnabled();

    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));
    expect(onConfirm).toHaveBeenCalledWith({
      modelId: 'claude-sonnet-4',
      modeId: 'plan',
      continuePrompt: undefined,
    });
  });

  it('可选模型清单为空：不渲染空列表，禁用提交并给出可读提示', () => {
    renderDialog({ member: member({ availableModels: [], effectiveModelId: null }) });

    expect(screen.queryByTestId('workgroup-switch-model-option-claude-sonnet-4')).not.toBeInTheDocument();
    expect(screen.getByTestId('workgroup-switch-model-empty')).toHaveTextContent('暂未获得可选模型清单');
    expect(screen.getByTestId('workgroup-switch-model-submit')).toBeDisabled();
  });

  it('空闲成员从「切换模型」开始；提交中互斥且重复点击只提交一次', async () => {
    let resolveConfirm: () => void = () => undefined;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    renderDialog({ onConfirm });

    expect(screen.getByTestId('workgroup-switch-model-step-stop')).toHaveAttribute(
      'data-state',
      'done',
    );
    expect(screen.getByTestId('workgroup-switch-model-step-switch')).toHaveAttribute(
      'data-state',
      'active',
    );

    fireEvent.click(screen.getByTestId('workgroup-switch-model-option-claude-opus-4'));
    const submit = screen.getByTestId('workgroup-switch-model-submit');
    fireEvent.click(submit);
    fireEvent.click(submit);

    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('更换中');

    resolveConfirm();
  });

  it('执行中成员从「停止中」开始；成功提交后关闭弹窗并由父级刷新', async () => {
    const { onConfirm, onOpenChange } = renderDialog({
      member: member({ sessionStatus: 'running' }),
    });

    expect(screen.getByTestId('workgroup-switch-model-step-stop')).toHaveAttribute(
      'data-state',
      'active',
    );

    fireEvent.click(screen.getByTestId('workgroup-switch-model-option-claude-opus-4'));
    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));

    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith({
        modelId: 'claude-opus-4',
        modeId: undefined,
        continuePrompt: undefined,
      }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('失败时保持打开：按 extensions.code 标出失败步骤并保留前置完成态', async () => {
    const onConfirm = vi.fn(async () => {
      throw apolloError('目标模型不在可选清单', {
        code: 'MODEL_NOT_AVAILABLE',
        details: { availableModels: [{ id: 'claude-sonnet-4', name: 'Claude Sonnet 4' }] },
      });
    });
    const { onOpenChange } = renderDialog({ onConfirm });

    fireEvent.click(screen.getByTestId('workgroup-switch-model-option-claude-opus-4'));
    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));

    const error = await screen.findByTestId('workgroup-switch-model-error');
    expect(error).toHaveTextContent('目标模型不在可选清单');

    expect(screen.getByTestId('workgroup-switch-model-step-stop')).toHaveAttribute(
      'data-state',
      'done',
    );
    expect(screen.getByTestId('workgroup-switch-model-step-switch')).toHaveAttribute(
      'data-state',
      'failed',
    );
    expect(screen.getByTestId('workgroup-switch-model-dialog')).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByTestId('workgroup-switch-model-submit')).toBeEnabled();
  });

  it('停止超时失败落在「停止中」，续跑失败落在「继续对话」且文案说明模型已切换', async () => {
    const timeoutConfirm = vi.fn(async () => {
      throw apolloError('未能在时限内停止成员工作', { code: 'SESSION_STOP_TIMEOUT' });
    });
    const { unmount } = render(
      <WorkgroupSwitchModelDialog
        open
        member={member({ sessionStatus: 'running' })}
        onOpenChange={vi.fn()}
        onConfirm={timeoutConfirm}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-switch-model-option-claude-opus-4'));
    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('workgroup-switch-model-step-stop')).toHaveAttribute(
        'data-state',
        'failed',
      ),
    );
    unmount();

    const continueConfirm = vi.fn(async () => {
      throw apolloError('模型已切换，但续跑提示发送失败，请手动让成员继续', {
        code: 'CONTINUE_PROMPT_FAILED',
      });
    });
    render(
      <WorkgroupSwitchModelDialog
        open
        member={member()}
        onOpenChange={vi.fn()}
        onConfirm={continueConfirm}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-switch-model-option-claude-opus-4'));
    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));

    const error = await screen.findByTestId('workgroup-switch-model-error');
    expect(error).toHaveTextContent('模型已切换');
    expect(screen.getByTestId('workgroup-switch-model-step-switch')).toHaveAttribute(
      'data-state',
      'done',
    );
    expect(screen.getByTestId('workgroup-switch-model-step-continue')).toHaveAttribute(
      'data-state',
      'failed',
    );
  });

  it('续跑指令单行化且最多 500 字，留空提交 undefined', async () => {
    const { onConfirm } = renderDialog();

    const prompt = screen.getByTestId('workgroup-switch-model-prompt') as HTMLTextAreaElement;
    fireEvent.change(prompt, { target: { value: '第一行\n第二行' } });
    expect(prompt.value).toBe('第一行 第二行');

    fireEvent.change(prompt, { target: { value: 'x'.repeat(600) } });
    expect(prompt.value).toHaveLength(500);

    fireEvent.change(prompt, { target: { value: '  重点先补齐测试  ' } });
    fireEvent.click(screen.getByTestId('workgroup-switch-model-option-claude-opus-4'));
    fireEvent.click(screen.getByTestId('workgroup-switch-model-submit'));

    await waitFor(() =>
      expect(onConfirm).toHaveBeenCalledWith({
        modelId: 'claude-opus-4',
        modeId: undefined,
        continuePrompt: '重点先补齐测试',
      }),
    );
  });

  it('说明仅在同一 Harness 内更换模型', () => {
    renderDialog();
    expect(screen.getByTestId('workgroup-switch-model-dialog')).toHaveTextContent(
      '仅支持在同一 Harness 内更换模型',
    );
  });
});
