import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { WorkgroupData } from '@/graphql/workgroup';
import WorkgroupEnvironmentSummary from '../WorkgroupEnvironmentSummary';

function makeWorkgroup(overrides: Partial<WorkgroupData> = {}): WorkgroupData {
  return {
    id: 'wg-1',
    name: '发布协作组',
    status: 'ACTIVE',
    controllerId: 'ctrl-1',
    workspaceId: 'ws-1',
    worktreeMode: 'PER_MEMBER',
    initNewWorktree: true,
    worktreePath: null,
    worktreeBranch: null,
    worktreeCleanupState: 'NONE',
    worktreeCleanupError: null,
    worktreeCleanupAttemptedAt: null,
    worktreeRemovedAt: null,
    unreadForHuman: 0,
    createdAt: '2026-12-01T00:00:00.000Z',
    members: [],
    messages: [],
    goal: '第一行目标\n第二行补充说明',
    agentConfig: {
      acpServerType: 'opencode',
      modeId: 'build',
      modelId: 'claude-sonnet-4',
    },
    projectWorkspace: {
      id: 'ws-1',
      name: '主仓库',
      path: '/home/worker/workspace/Deliay/z-agent-gear',
      controllerName: '本机',
    },
    ...overrides,
  };
}

describe('WorkgroupEnvironmentSummary（T-WGFB-WEB1）', () => {
  it('默认折叠展示目标首行与环境胶囊，展开后展示完整目标/默认配置/工作区/控制器/工作目录策略', () => {
    render(<WorkgroupEnvironmentSummary workgroup={makeWorkgroup()} />);

    const toggle = screen.getByTestId('workgroup-environment-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTestId('workgroup-environment-goal-summary')).toHaveTextContent(
      '第一行目标',
    );
    expect(screen.queryByTestId('workgroup-environment-details')).not.toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('workgroup-environment-goal')).toHaveTextContent(
      '第一行目标 第二行补充说明',
    );
    expect(screen.getByTestId('workgroup-environment-default-config')).toHaveTextContent(
      'OpenCode · build · claude-sonnet-4',
    );
    expect(screen.getByTestId('workgroup-environment-workspace')).toHaveTextContent('主仓库');
    expect(screen.getByTestId('workgroup-environment-workspace')).toHaveTextContent(
      '/home/worker/workspace/Deliay/z-agent-gear',
    );
    expect(screen.getByTestId('workgroup-environment-workspace')).toHaveTextContent(
      '控制器：本机',
    );
    expect(screen.getByTestId('workgroup-environment-worktree-mode')).toHaveTextContent(
      '每个成员独立 Worktree',
    );
  });

  it('历史缺失目标与组默认配置时降级「未记录」，空模式/模型展示默认', () => {
    render(
      <WorkgroupEnvironmentSummary
        workgroup={makeWorkgroup({
          goal: '',
          agentConfig: { acpServerType: 'codex', modeId: null, modelId: '' },
        })}
      />,
    );
    fireEvent.click(screen.getByTestId('workgroup-environment-toggle'));

    expect(screen.getByTestId('workgroup-environment-goal')).toHaveTextContent('未记录');
    expect(screen.getByTestId('workgroup-environment-default-config')).toHaveTextContent(
      'Codex · 默认模式 · 默认模型',
    );
  });

  it('目标以空行开头时折叠摘要取首个非空行，不误报「未记录」', () => {
    render(
      <WorkgroupEnvironmentSummary
        workgroup={makeWorkgroup({ goal: '\n\n第一行目标\n第二行补充说明' })}
      />,
    );

    expect(screen.getByTestId('workgroup-environment-goal-summary')).toHaveTextContent(
      '第一行目标',
    );
    expect(screen.getByTestId('workgroup-environment-goal-summary')).not.toHaveTextContent(
      '未记录',
    );
  });

  it('组默认配置与项目工作区缺失时降级，不阻塞其余内容查看', () => {
    render(
      <WorkgroupEnvironmentSummary
        workgroup={makeWorkgroup({ agentConfig: null, projectWorkspace: null })}
      />,
    );
    fireEvent.click(screen.getByTestId('workgroup-environment-toggle'));

    expect(screen.getByTestId('workgroup-environment-default-config')).toHaveTextContent(
      '组默认配置未记录',
    );
    expect(screen.getByTestId('workgroup-environment-workspace')).toHaveTextContent(
      '项目工作区不可用或已删除',
    );
  });

  it('控制器行缺失时仅展示工作区，控制器显示不可用', () => {
    render(
      <WorkgroupEnvironmentSummary
        workgroup={makeWorkgroup({
          projectWorkspace: {
            id: 'ws-1',
            name: '主仓库',
            path: '/repo',
            controllerName: null,
          },
        })}
      />,
    );
    fireEvent.click(screen.getByTestId('workgroup-environment-toggle'));

    expect(screen.getByTestId('workgroup-environment-workspace')).toHaveTextContent(
      '控制器：不可用',
    );
  });

  it('目标与配置无编辑入口（创建后只读）', () => {
    render(<WorkgroupEnvironmentSummary workgroup={makeWorkgroup()} />);
    expect(screen.getByTestId('workgroup-environment-summary').querySelector('input')).toBeNull();
    expect(screen.getByTestId('workgroup-environment-summary').querySelector('textarea')).toBeNull();
    fireEvent.click(screen.getByTestId('workgroup-environment-toggle'));
    expect(screen.getByTestId('workgroup-environment-summary').querySelector('input')).toBeNull();
  });
});
