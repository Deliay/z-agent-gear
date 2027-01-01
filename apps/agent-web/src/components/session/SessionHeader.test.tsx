import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SessionHeader from './SessionHeader';
import { useIsMobile } from '../../hooks/useIsMobile';

vi.mock('../../hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(() => false),
}));

afterEach(() => {
  vi.mocked(useIsMobile).mockReturnValue(false);
});

describe('SessionHeader 终端入口（T-PTYW3）', () => {
  const baseSession = {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'My Dev Machine',
    acpServerType: 'opencode',
    status: 'running',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: '2026-05-19T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    endedAt: null,
  };
  const noop = vi.fn();

  it('能力可用：桌面端渲染「终端」按钮，点击打开终端', () => {
    const onOpenTerminal = vi.fn();
    render(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={noop}
        onDelete={noop}
        ptyAvailable
        onOpenTerminal={onOpenTerminal}
      />,
    );
    const button = screen.getByTestId('session-terminal');
    expect(button).not.toBeDisabled();
    expect(button).not.toHaveAttribute('aria-disabled');
    fireEvent.click(button);
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  });

  it('ptyAvailable=false：aria-disabled + 可聚焦原因说明（键盘/读屏可达）', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={noop}
        onDelete={noop}
        ptyAvailable={false}
        onOpenTerminal={noop}
      />,
    );
    const button = screen.getByTestId('session-terminal');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('title', '当前控制器不支持交互式终端');
    expect(button).toHaveAttribute('aria-describedby', 'session-terminal-reason');
    expect(document.getElementById('session-terminal-reason')?.textContent).toBe('当前控制器不支持交互式终端');
    // 禁用态不明显依赖 `disabled`，仍可聚焦并由读屏朗读原因
    button.focus();
    expect(document.activeElement).toBe(button);
  });

  it('只读会话：aria-disabled + 无写权限原因（优先于能力原因）', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={noop}
        onDelete={noop}
        ptyAvailable
        readOnly
        readOnlyReason="CLOUD_HOST_DESTROYED"
        onOpenTerminal={noop}
      />,
    );
    const button = screen.getByTestId('session-terminal');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('title', '会话无写权限');
    expect(document.getElementById('session-terminal-reason')?.textContent).toBe('会话无写权限');
  });

  it('令牌申请中：aria-disabled + 加载态', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={noop}
        onDelete={noop}
        ptyAvailable
        terminalOpening
        onOpenTerminal={noop}
      />,
    );
    expect(screen.getByTestId('session-terminal')).toHaveAttribute('aria-disabled', 'true');
  });

  it('未注入终端入口且能力未知：不渲染按钮', () => {
    render(<SessionHeader session={baseSession} status="idling" onClose={noop} onDelete={noop} />);
    expect(screen.queryByTestId('session-terminal')).toBeNull();
  });
});

describe('SessionHeader', () => {
  const baseSession = {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'My Dev Machine',
    acpServerType: 'opencode',
    status: 'running',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: '2026-05-19T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    endedAt: null,
  };

  const noop = vi.fn();

  it('should display controller name', () => {
    render(<SessionHeader session={baseSession} status="running" onClose={noop} onDelete={noop} />);
    expect(screen.getAllByText('My Dev Machine').length).toBeGreaterThan(0);
  });

  it('should display running status badge', () => {
    render(<SessionHeader session={baseSession} status="running" onClose={noop} onDelete={noop} />);
    expect(screen.getByText('工作中')).toBeDefined();
  });

  it('should display idling status badge', () => {
    render(<SessionHeader session={baseSession} status="idling" onClose={noop} onDelete={noop} />);
    expect(screen.getByText('空闲')).toBeDefined();
  });

  it('should display OpenCode label for opencode server type', () => {
    render(<SessionHeader session={baseSession} status="running" onClose={noop} onDelete={noop} />);
    expect(screen.getByText('OpenCode')).toBeDefined();
  });

  it('should display GitHub Copilot label for github_copilot server type', () => {
    const copilotSession = { ...baseSession, acpServerType: 'github_copilot' };
    render(<SessionHeader session={copilotSession} status="running" onClose={noop} onDelete={noop} />);
    expect(screen.getByText('GitHub Copilot')).toBeDefined();
  });

  it('should display MiMo Code label for mimo_code server type', () => {
    const mimoSession = { ...baseSession, acpServerType: 'mimo_code' };
    render(<SessionHeader session={mimoSession} status="running" onClose={noop} onDelete={noop} />);
    expect(screen.getByText('MiMo Code')).toBeDefined();
  });

  it('should display Kimi Code label for kimi_code server type', () => {
    const kimiSession = { ...baseSession, acpServerType: 'kimi_code' };
    render(<SessionHeader session={kimiSession} status="running" onClose={noop} onDelete={noop} />);
    expect(screen.getByText('Kimi Code')).toBeDefined();
  });

  it('should display DeepSeek Harness label for deepseek_harness server type', () => {
    const deepseekSession = { ...baseSession, acpServerType: 'deepseek_harness' };
    render(<SessionHeader session={deepseekSession} status="running" onClose={noop} onDelete={noop} />);
    expect(screen.getByText('DeepSeek Harness')).toBeDefined();
  });

  it('should display cwd inside environment popover when capsule is clicked', () => {
    render(<SessionHeader session={baseSession} status="running" onClose={noop} onDelete={noop} />);
    expect(screen.queryByTestId('session-env-popover')).toBeNull();
    fireEvent.click(screen.getByTestId('session-env-capsule'));
    expect(within(screen.getByTestId('session-env-popover')).getByText('/home/user/project')).toBeDefined();
  });

  it('should display formatted createdAt inside environment popover when capsule is clicked', () => {
    render(<SessionHeader session={baseSession} status="running" onClose={noop} onDelete={noop} />);
    fireEvent.click(screen.getByTestId('session-env-capsule'));
    expect(within(screen.getByTestId('session-env-popover')).getByText(/2026/)).toBeDefined();
  });

  it('should show Close button when status is running', async () => {
    render(<SessionHeader session={baseSession} status="running" onClose={noop} onDelete={noop} />);
    fireEvent.click(screen.getByTestId('session-header-desktop-more'));
    expect(await screen.findByTestId('session-header-close')).toBeDefined();
  });

  it('should show Close button when status is idling', async () => {
    render(<SessionHeader session={baseSession} status="idling" onClose={noop} onDelete={noop} />);
    fireEvent.click(screen.getByTestId('session-header-desktop-more'));
    expect(await screen.findByTestId('session-header-close')).toBeDefined();
  });

  it('should show Continue button instead of Close when status is disconnected', () => {
    render(<SessionHeader session={baseSession} status="disconnected" onClose={noop} onDelete={noop} onContinue={noop} controllerOnline />);
    expect(screen.queryByTestId('session-header-close')).toBeNull();
    expect(screen.getByText('继续')).toBeDefined();
  });

  it('should hide Close button when status is ended', () => {
    render(<SessionHeader session={baseSession} status="ended" onClose={noop} onDelete={noop} />);
    expect(screen.queryByTestId('session-header-close')).toBeNull();
  });

  it('should hide Close button when status is creating', () => {
    render(<SessionHeader session={baseSession} status="creating" onClose={noop} onDelete={noop} />);
    expect(screen.queryByTestId('session-header-close')).toBeNull();
  });

  it('should always show Delete button', async () => {
    render(<SessionHeader session={baseSession} status="ended" onClose={noop} onDelete={noop} />);
    fireEvent.click(screen.getByTestId('session-header-desktop-more'));
    expect(await screen.findByTestId('session-header-delete')).toBeDefined();
  });

  it('should show Continue button when status is ended', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={noop}
        onDelete={noop}
        onContinue={noop}
        controllerOnline={true}
      />,
    );
    expect(screen.getByText('继续')).toBeDefined();
  });

  it('should hide Continue button when status is not ended', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="running"
        onClose={noop}
        onDelete={noop}
        onContinue={noop}
        controllerOnline={true}
      />,
    );
    expect(screen.queryByText('继续')).toBeNull();
  });

  it('should disable Continue button when controller is offline', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={noop}
        onDelete={noop}
        onContinue={noop}
        controllerOnline={false}
      />,
    );
    const btn = screen.getByText('继续') as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it('should disable Continue button when resuming', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={noop}
        onDelete={noop}
        onContinue={noop}
        controllerOnline={true}
        resuming={true}
      />,
    );
    const btn = screen.getByText('继续中...');
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  it('should show Continuing... text when resuming', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={noop}
        onDelete={noop}
        onContinue={noop}
        controllerOnline={true}
        resuming={true}
      />,
    );
    expect(screen.getByText('继续中...')).toBeDefined();
    expect(screen.queryByText('继续')).toBeNull();
  });

  it('should call onContinue when Continue clicked', () => {
    const onContinue = vi.fn();
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={noop}
        onDelete={noop}
        onContinue={onContinue}
        controllerOnline={true}
      />,
    );
    screen.getByText('继续').click();
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it('should call onClose when Close button clicked', async () => {
    const onClose = vi.fn();
    render(<SessionHeader session={baseSession} status="running" onClose={onClose} onDelete={noop} />);
    fireEvent.click(screen.getByTestId('session-header-desktop-more'));
    fireEvent.click(await screen.findByTestId('session-header-close'));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('should call onDelete when Delete button clicked', async () => {
    const onDelete = vi.fn();
    render(<SessionHeader session={baseSession} status="running" onClose={noop} onDelete={onDelete} />);
    fireEvent.click(screen.getByTestId('session-header-desktop-more'));
    fireEvent.click(await screen.findByTestId('session-header-delete'));
    expect(onDelete).toHaveBeenCalledOnce();
  });

  it('should display running status dot with pulse animation', () => {
    render(<SessionHeader session={baseSession} status="running" onClose={noop} onDelete={noop} />);
    const dot = screen.getByTestId('session-status-dot');
    expect(dot.className).toContain('animate-pulse');
    expect(dot.className).toContain('bg-info');
  });

  it('T-SESS-H1: 单行 h-12 顶栏 + 状态圆点 + 分支胶囊', () => {
    render(
      <SessionHeader
        session={{ ...baseSession, worktreeBranch: 'feat/ui-rework' }}
        status="running"
        onClose={noop}
        onDelete={noop}
      />,
    );
    expect(screen.getByTestId('session-header').className).toContain('md:h-12');
    const badge = screen.getByTestId('session-status-badge');
    expect(badge).toHaveTextContent('工作中');
    expect(screen.getByTestId('session-status-dot')).toBeInTheDocument();
    expect(screen.getByTestId('session-branch')).toHaveTextContent('feat/ui-rework');
  });

  it('T-SESS-H1: 顶栏标题渲染会话标题（Session.title），控制器名仅收进环境胶囊', () => {
    render(
      <SessionHeader
        session={{ ...baseSession, title: '修复登录流程' }}
        status="running"
        onClose={noop}
        onDelete={noop}
      />,
    );
    const title = screen.getByTestId('session-title');
    expect(title).toHaveTextContent('修复登录流程');
    expect(title).not.toHaveTextContent('My Dev Machine');
    expect(screen.getByTestId('session-env-capsule')).toHaveTextContent('My Dev Machine');
  });

  it('T-SESS-H1: 环境胶囊收敛为紧凑 Popover，展开显示控制器 / Harness / 运行目录 / Worktree / 时间', () => {
    render(
      <SessionHeader
        session={{ ...baseSession, worktreePath: '/home/user/.worktrees/wt-1' }}
        status="running"
        onClose={noop}
        onDelete={noop}
      />,
    );
    const capsule = screen.getByTestId('session-env-capsule');
    expect(capsule).toHaveTextContent('My Dev Machine');
    expect(capsule).toHaveTextContent('OpenCode');
    expect(capsule).not.toHaveTextContent('/home/user/project');
    expect(capsule.getAttribute('title')).toContain('控制器');
    expect(screen.getByTestId('session-env-controller')).toHaveTextContent('My Dev Machine');

    fireEvent.click(capsule);
    const popover = screen.getByTestId('session-env-popover');
    expect(popover).toHaveTextContent('My Dev Machine');
    expect(popover).toHaveTextContent('OpenCode');
    expect(popover).toHaveTextContent('/home/user/project');
    expect(popover).toHaveTextContent('/home/user/.worktrees/wt-1');
    expect(popover).toHaveTextContent('运行目录');
    expect(popover).toHaveTextContent('Worktree');
    expect(popover).toHaveTextContent(/2026/);
  });

  it('should display disconnected status badge', () => {
    render(<SessionHeader session={baseSession} status="disconnected" onClose={noop} onDelete={noop} />);
    expect(screen.getByText('已断连')).toBeDefined();
  });

  it('should show 会话 fallback when session is null', () => {
    render(<SessionHeader session={null} status="connecting" onClose={noop} onDelete={noop} />);
    expect(screen.getByText('会话')).toBeDefined();
  });
});

describe('SessionHeader - 能力入口与门控', () => {
  const baseSession = {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'My Dev Machine',
    acpServerType: 'opencode',
    status: 'ended',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: '2026-05-19T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    endedAt: null,
  };

  function makeCapabilities(blockedIds: string[]) {
    return {
      features: blockedIds.map((id) => ({ id, status: 'unsupported' as const, detail: `未声明 ${id}` })),
      hasSnapshot: true,
      status: (id: string) => (blockedIds.includes(id) ? 'unsupported' as const : 'supported' as const),
      detail: (id: string) => (blockedIds.includes(id) ? `未声明 ${id}` : null),
      isBlocked: (id: string) => blockedIds.includes(id),
    };
  }

  it('渲染能力清单入口按钮', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onContinue={vi.fn()}
        controllerOnline
        capabilities={makeCapabilities([])}
      />,
    );
    expect(screen.getByLabelText('能力清单')).toBeDefined();
  });

  it('T-W11: resume+load 均 unsupported 时「继续」禁用', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onContinue={vi.fn()}
        controllerOnline
        capabilities={makeCapabilities(['session.resume', 'session.load'])}
      />,
    );

    const continueButton = screen.getByText('继续') as HTMLButtonElement;
    expect(continueButton.disabled).toBe(true);
    expect(continueButton.getAttribute('title')).toBe('当前 Agent 不支持会话恢复');
  });

  it('T-W11b: 仅 load supported（resume unsupported）时「继续」可用', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onContinue={vi.fn()}
        controllerOnline
        capabilities={makeCapabilities(['session.resume'])}
      />,
    );

    const continueButton = screen.getByText('继续') as HTMLButtonElement;
    expect(continueButton.disabled).toBe(false);
  });

  it('should render export button and trigger callback', () => {
    const onExport = vi.fn();
    render(<SessionHeader session={baseSession} status="running" onClose={vi.fn()} onDelete={vi.fn()} onExport={onExport} />);

    fireEvent.click(screen.getByRole('button', { name: '导出对话' }));
    expect(onExport).toHaveBeenCalledOnce();
  });

  it('should hide export button when no callback is provided', () => {
    render(<SessionHeader session={baseSession} status="running" onClose={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.queryByRole('button', { name: '导出对话' })).toBeNull();
  });
});

describe('SessionHeader 归档入口（T-WEB1）', () => {
  const baseSession = {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'My Dev Machine',
    acpServerType: 'opencode',
    status: 'ended',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: '2026-05-19T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    endedAt: '2026-05-19T11:00:00.000Z',
  };

  it('未传 onArchiveToggle 时不渲染归档按钮（工作流节点会话口径）', () => {
    render(<SessionHeader session={baseSession} status="ended" onClose={vi.fn()} onDelete={vi.fn()} />);

    expect(screen.queryByRole('button', { name: '归档' })).toBeNull();
    expect(screen.queryByRole('button', { name: '取消归档' })).toBeNull();
  });

  it('传入 onArchiveToggle 时渲染「归档」按钮，位置在「导出对话」之后', () => {
    const onArchiveToggle = vi.fn();
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onExport={vi.fn()}
        onArchiveToggle={onArchiveToggle}
      />,
    );

    const labels = screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'));
    expect(labels.indexOf('归档')).toBeGreaterThan(labels.indexOf('导出对话'));

    fireEvent.click(screen.getByRole('button', { name: '归档' }));
    expect(onArchiveToggle).toHaveBeenCalledOnce();
  });

  it('已归档会话显示「已归档」徽标并把入口切换为「取消归档」', () => {
    render(
      <SessionHeader
        session={{ ...baseSession, archived: true }}
        status="ended"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onArchiveToggle={vi.fn()}
      />,
    );

    expect(screen.getByText('已归档')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消归档' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '归档' })).toBeNull();
  });

  it('归档进行中（archiving）按钮禁用', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onArchiveToggle={vi.fn()}
        archiving
      />,
    );

    expect(screen.getByRole('button', { name: '归档' })).toBeDisabled();
  });
});

describe('SessionHeader 响应式操作收纳（T-SESS-H2，锚点保留 / 行为改断点驱动）', () => {
  const baseSession = {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'My Dev Machine',
    acpServerType: 'opencode',
    status: 'running',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: '2026-05-19T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    endedAt: null,
  };

  it('T-SESS-H2: 按档位条件渲染（wide 仅完整工具栏；compact/narrow 仅更多操作菜单）', () => {
    const { rerender } = render(<SessionHeader session={baseSession} status="running" onClose={vi.fn()} onDelete={vi.fn()} onExport={vi.fn()} splitMode="vertical" onSplitModeChange={vi.fn()} layout="wide" />);
    expect(screen.getByTestId('session-header-toolbar')).toBeInTheDocument();
    expect(screen.queryByTestId('session-header-overflow')).toBeNull();
    expect(screen.getByTestId('split-mode-buttons')).toBeInTheDocument();

    rerender(<SessionHeader session={baseSession} status="running" onClose={vi.fn()} onDelete={vi.fn()} onExport={vi.fn()} splitMode="vertical" onSplitModeChange={vi.fn()} layout="compact" />);
    expect(screen.getByTestId('session-header-overflow')).toBeInTheDocument();
    expect(screen.queryByTestId('session-header-toolbar')).toBeNull();
    expect(screen.queryByTestId('split-mode-buttons')).toBeNull();
  });

  it('T-SESS-H2: 源码层移除 TOOLBAR_MIN_INFO_WIDTH 机制', () => {
    const sources = import.meta.glob('./SessionHeader.tsx', {
      query: '?raw',
      import: 'default',
      eager: true,
    }) as Record<string, string>;
    const text = Object.values(sources)[0] ?? '';
    expect(text).not.toContain('TOOLBAR_MIN_INFO_WIDTH');
    expect(text).not.toContain('toolbarNaturalWidthRef');
  });

  it('移动端溢出菜单不提供终端入口（终端为桌面端专属，T-PTYW3 返工）', async () => {
    vi.mocked(useIsMobile).mockReturnValue(true);
    const onOpenTerminal = vi.fn();
    render(
      <MemoryRouter>
        <SessionHeader
          session={baseSession}
          status="running"
          onClose={vi.fn()}
          onDelete={vi.fn()}
          ptyAvailable
          onOpenTerminal={onOpenTerminal}
          layout="narrow"
        />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('session-header-overflow'));
    const menu = await screen.findByTestId('session-header-overflow-menu');
    expect(within(menu).queryByText('终端')).toBeNull();
    expect(within(menu).queryByTestId('overflow-terminal')).toBeNull();
    expect(onOpenTerminal).not.toHaveBeenCalled();
  });

  it('桌面 narrow 档溢出菜单提供终端入口并触发打开', async () => {
    const onOpenTerminal = vi.fn();
    render(
      <SessionHeader
        session={baseSession}
        status="running"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        ptyAvailable
        onOpenTerminal={onOpenTerminal}
        layout="narrow"
      />,
    );
    fireEvent.click(screen.getByTestId('session-header-overflow'));
    const menu = await screen.findByTestId('session-header-overflow-menu');
    const terminal = within(menu).getByTestId('overflow-terminal');
    expect(terminal.textContent).toContain('终端');
    fireEvent.click(terminal);
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  });

  it('下拉承载完整操作并触发导出（不包含左右分栏与布局预设）', async () => {
    const onExport = vi.fn();
    render(<SessionHeader session={baseSession} status="running" onClose={vi.fn()} onDelete={vi.fn()} onExport={onExport} onArchiveToggle={vi.fn()} splitMode="vertical" onSplitModeChange={vi.fn()} live onLiveChange={vi.fn()} layout="narrow" />);

    fireEvent.click(screen.getByTestId('session-header-overflow'));
    expect(await screen.findByTestId('session-header-overflow-menu')).toBeInTheDocument();
    const menu = screen.getByTestId('session-header-overflow-menu');
    for (const label of ['能力清单', '仅会话', '上下分栏', '实况跟随', '导出对话', '归档', '关闭', '删除']) {
      expect(within(menu).getByText(label)).toBeInTheDocument();
    }
    expect(within(menu).queryByText('左右分栏')).toBeNull();
    expect(within(menu).queryByTestId('overflow-split-mode-horizontal')).toBeNull();
    expect(within(menu).queryByTestId('overflow-preset-coding')).toBeNull();
    fireEvent.click(within(menu).getByText('导出对话'));
    expect(onExport).toHaveBeenCalledOnce();
  });

  it('下拉中的分屏切换触发 onSplitModeChange', async () => {
    const onSplitModeChange = vi.fn();
    render(<SessionHeader session={baseSession} status="running" onClose={vi.fn()} onDelete={vi.fn()} splitMode="vertical" onSplitModeChange={onSplitModeChange} live onLiveChange={vi.fn()} layout="narrow" />);

    fireEvent.click(screen.getByTestId('session-header-overflow'));
    await screen.findByTestId('session-header-overflow-menu');
    fireEvent.click(within(screen.getByTestId('session-header-overflow-menu')).getByText('仅会话'));
    expect(onSplitModeChange).toHaveBeenCalledWith('chat');
  });

  it('已归档会话下拉入口为「取消归档」，归档中禁用', async () => {
    render(<SessionHeader session={{ ...baseSession, archived: true }} status="ended" onClose={vi.fn()} onDelete={vi.fn()} onArchiveToggle={vi.fn()} archiving layout="narrow" />);

    fireEvent.click(screen.getByTestId('session-header-overflow'));
    await screen.findByTestId('session-header-overflow-menu');

    const item = within(screen.getByTestId('session-header-overflow-menu')).getByText('归档中...');
    expect(item).toBeInTheDocument();
    expect(item.closest('[data-disabled], [aria-disabled="true"]')).not.toBeNull();
    expect(within(screen.getByTestId('session-header-overflow-menu')).queryByText('取消归档')).toBeNull();
    expect(within(screen.getByTestId('session-header-overflow-menu')).queryByText('归档')).toBeNull();
  });

  it('已归档但非进行中：下拉入口为「取消归档」且可点击', async () => {
    const onArchiveToggle = vi.fn();
    render(<SessionHeader session={{ ...baseSession, archived: true }} status="ended" onClose={vi.fn()} onDelete={vi.fn()} onArchiveToggle={onArchiveToggle} layout="narrow" />);

    fireEvent.click(screen.getByTestId('session-header-overflow'));
    await screen.findByTestId('session-header-overflow-menu');
    fireEvent.click(within(screen.getByTestId('session-header-overflow-menu')).getByText('取消归档'));
    expect(onArchiveToggle).toHaveBeenCalledOnce();
  });

  it('下拉中「继续」受能力门控与控制器在线状态禁用', async () => {
    render(
      <SessionHeader
        session={baseSession}
        status="ended"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onContinue={vi.fn()}
        controllerOnline={false}
        layout="narrow"
      />,
    );

    fireEvent.click(screen.getByTestId('session-header-overflow'));
    await screen.findByTestId('session-header-overflow-menu');

    const item = within(screen.getByTestId('session-header-overflow-menu')).getByText('继续');
    expect(item.closest('[data-disabled], [aria-disabled="true"]')).not.toBeNull();
  });
});

describe('SessionHeader ACP 登出入口（T-WEB3）', () => {
  const authSession = {
    id: 'sess-auth',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'My Dev Machine',
    acpServerType: 'opencode',
    status: 'idling',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: '2026-05-19T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    endedAt: null,
    authMethods: [{ id: 'env', kind: 'env_var' }],
  };

  it('authMethods 非空时展示「登出」入口；空/缺失时不渲染', async () => {
    const { rerender } = render(
      <SessionHeader session={authSession} status="idling" onClose={vi.fn()} onDelete={vi.fn()} onLogout={vi.fn()} />,
    );
    fireEvent.click(screen.getByTestId('session-header-desktop-more'));
    expect(await screen.findByTestId('session-header-logout')).toBeInTheDocument();

    rerender(
      <SessionHeader
        session={{ ...authSession, authMethods: [] }}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onLogout={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('session-header-logout')).toBeNull();
  });

  it('认证状态徽标：未登录 / 已认证 持久展示，且仅 authMethods 非空渲染', () => {
    const { rerender } = render(
      <SessionHeader session={authSession} status="idling" authRequired onClose={vi.fn()} onDelete={vi.fn()} onLogout={vi.fn()} />,
    );
    const pendingBadge = screen.getByTestId('session-auth-status-badge');
    expect(pendingBadge).toHaveTextContent('未登录');
    expect(pendingBadge).toHaveAttribute('data-auth-required', 'true');

    rerender(
      <SessionHeader
        session={authSession}
        status="idling"
        authRequired={false}
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onLogout={vi.fn()}
      />,
    );
    const authedBadge = screen.getByTestId('session-auth-status-badge');
    expect(authedBadge).toHaveTextContent('已认证');
    expect(authedBadge).toHaveAttribute('data-auth-required', 'false');

    rerender(
      <SessionHeader
        session={{ ...authSession, authMethods: [] }}
        status="idling"
        authRequired
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onLogout={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('session-auth-status-badge')).toBeNull();
  });

  it('未传 onLogout 时不渲染入口（零新增展示）', () => {
    render(<SessionHeader session={authSession} status="idling" onClose={vi.fn()} onDelete={vi.fn()} />);
    expect(screen.queryByTestId('session-header-logout')).toBeNull();
  });

  it('点击登出打开二次确认，确认后才回调 onLogout（取消无变化）', async () => {
    const onLogout = vi.fn();
    render(
      <SessionHeader session={authSession} status="idling" onClose={vi.fn()} onDelete={vi.fn()} onLogout={onLogout} />,
    );

    fireEvent.click(screen.getByTestId('session-header-desktop-more'));
    fireEvent.click(await screen.findByTestId('session-header-logout'));
    await screen.findByText('登出当前认证？');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(onLogout).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('session-header-desktop-more'));
    fireEvent.click(await screen.findByTestId('session-header-logout'));
    fireEvent.click(await screen.findByRole('button', { name: '确认登出' }));
    expect(onLogout).toHaveBeenCalledOnce();
  });

  it('移动端下拉菜单含「登出」入口', async () => {
    const onLogout = vi.fn();
    render(
      <SessionHeader session={authSession} status="idling" onClose={vi.fn()} onDelete={vi.fn()} onLogout={onLogout} layout="narrow" />,
    );

    fireEvent.click(screen.getByTestId('session-header-overflow'));
    await screen.findByTestId('session-header-overflow-menu');
    fireEvent.click(within(screen.getByTestId('session-header-overflow-menu')).getByText('登出'));
    expect(await screen.findByText('登出当前认证？')).toBeInTheDocument();
  });
});

describe('SessionHeader 就地改名（T-SXPW-TTL）', () => {
  const session = {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'My Dev Machine',
    title: '原始标题',
    acpServerType: 'opencode',
    status: 'idling',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: '2026-05-19T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    endedAt: null,
  };

  it('点击标题进入编辑，保存后调用改名回调', async () => {
    const onRenameTitle = vi.fn().mockResolvedValue({ title: '新标题', syncedToAgent: true });
    render(
      <SessionHeader session={session} status="idling" onClose={vi.fn()} onDelete={vi.fn()} onRenameTitle={onRenameTitle} />,
    );

    fireEvent.click(screen.getByText('原始标题'));
    const input = screen.getByTestId('session-title-input') as HTMLInputElement;
    expect(input.value).toBe('原始标题');

    fireEvent.change(input, { target: { value: '  新标题  ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(onRenameTitle).toHaveBeenCalledWith('新标题'));
    await waitFor(() => expect(screen.queryByTestId('session-title-input')).toBeNull());
  });

  it('空标题内联校验且不提交', async () => {
    const onRenameTitle = vi.fn();
    render(
      <SessionHeader session={session} status="idling" onClose={vi.fn()} onDelete={vi.fn()} onRenameTitle={onRenameTitle} />,
    );

    fireEvent.click(screen.getByText('原始标题'));
    fireEvent.change(screen.getByTestId('session-title-input'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getByTestId('session-title-error').textContent).toContain('标题不能为空');
    expect(onRenameTitle).not.toHaveBeenCalled();
  });

  it('超长标题内联校验且不提交', async () => {
    const onRenameTitle = vi.fn();
    render(
      <SessionHeader session={session} status="idling" onClose={vi.fn()} onDelete={vi.fn()} onRenameTitle={onRenameTitle} />,
    );

    fireEvent.click(screen.getByText('原始标题'));
    fireEvent.change(screen.getByTestId('session-title-input'), { target: { value: 'a'.repeat(201) } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getByTestId('session-title-error').textContent).toContain('200');
    expect(onRenameTitle).not.toHaveBeenCalled();
  });

  it('未传改名回调时不渲染编辑入口', () => {
    render(<SessionHeader session={session} status="idling" onClose={vi.fn()} onDelete={vi.fn()} />);

    fireEvent.click(screen.getByText('原始标题'));
    expect(screen.queryByTestId('session-title-input')).toBeNull();
  });
});

describe('SessionHeader 分叉入口与来源（T-SXPW-TTL/OVF）', () => {
  const session = {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'My Dev Machine',
    title: '原始标题',
    acpServerType: 'opencode',
    status: 'idling',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: '2026-05-19T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    endedAt: null,
  };

  function capabilities(blocked: boolean) {
    return {
      features: [],
      hasSnapshot: true,
      status: () => 'supported' as const,
      detail: () => null,
      isBlocked: (id: string) => blocked && id === 'session.fork',
    };
  }

  it('能力支持时展示分叉入口并可点击', () => {
    const onFork = vi.fn();
    render(
      <SessionHeader
        session={session}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        capabilities={capabilities(false)}
        onFork={onFork}
      />,
    );

    fireEvent.click(screen.getByTestId('session-fork'));
    expect(onFork).toHaveBeenCalledOnce();
  });

  it('session.fork 明确 unsupported 时隐藏入口', () => {
    render(
      <SessionHeader
        session={session}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        capabilities={capabilities(true)}
        onFork={vi.fn()}
        layout="narrow"
      />,
    );

    expect(screen.queryByTestId('session-fork')).toBeNull();
    fireEvent.click(screen.getByTestId('session-header-overflow'));
    expect(within(screen.getByTestId('session-header-overflow-menu')).queryByText('分叉会话')).toBeNull();
  });

  it('缺少能力快照时放行分叉入口（不误判不支持）', () => {
    render(
      <SessionHeader
        session={session}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        onFork={vi.fn()}
      />,
    );

    expect(screen.getByTestId('session-fork')).toBeDefined();
  });

  it('分叉会话展示「分叉自 源标题」', () => {
    render(
      <SessionHeader
        session={session}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        forkedFromSessionId="source-1"
        forkedFromTitle="源会话标题"
      />,
    );

    expect(screen.getByTestId('session-forked-from').textContent).toContain('分叉自 源会话标题');
  });

  it('源会话不可读时降级为「分叉自 会话」', () => {
    render(
      <SessionHeader
        session={session}
        status="idling"
        onClose={vi.fn()}
        onDelete={vi.fn()}
        forkedFromSessionId="source-1"
        forkedFromTitle={null}
      />,
    );

    expect(screen.getByTestId('session-forked-from').textContent).toContain('分叉自 会话');
  });
});

describe('SessionHeader · Git 变更入口（T-GDCW5）', () => {
  const baseSession = {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'My Dev Machine',
    acpServerType: 'opencode',
    status: 'running',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: '2026-05-19T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    endedAt: null,
  };
  const noop = vi.fn();

  it('非 Git 会话隐藏入口', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="running"
        onClose={noop}
        onDelete={noop}
        gitChanges={{ isGitRepo: false, totalCount: 0 }}
        onOpenGitChanges={noop}
      />,
    );
    expect(screen.queryByTestId('session-git-changes')).toBeNull();
  });

  it('Git 会话展示入口与变更文件数角标，点击打开面板', () => {
    const onOpen = vi.fn();
    render(
      <SessionHeader
        session={baseSession}
        status="running"
        onClose={noop}
        onDelete={noop}
        gitChanges={{ isGitRepo: true, totalCount: 3 }}
        onOpenGitChanges={onOpen}
      />,
    );
    expect(screen.getByTestId('session-git-changes-badge').textContent).toBe('3');
    fireEvent.click(screen.getByTestId('session-git-changes'));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('无变更时隐藏角标', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="running"
        onClose={noop}
        onDelete={noop}
        gitChanges={{ isGitRepo: true, totalCount: 0 }}
        onOpenGitChanges={noop}
      />,
    );
    expect(screen.getByTestId('session-git-changes')).toBeDefined();
    expect(screen.queryByTestId('session-git-changes-badge')).toBeNull();
  });
});

describe('SessionHeader · 交接到其他 Agent（T-HOFW3）', () => {
  const baseSession = {
    id: 'sess-1',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    controllerName: 'My Dev Machine',
    acpServerType: 'opencode',
    status: 'running',
    externalSessionId: null,
    cwd: '/home/user/project',
    createdAt: '2026-05-19T10:00:00.000Z',
    updatedAt: '2026-05-19T10:00:00.000Z',
    endedAt: null,
  };
  const noop = vi.fn();

  it('与分叉并列展示入口，点击打开交接弹窗', () => {
    const onHandoff = vi.fn();
    const { unmount } = render(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={noop}
        onDelete={noop}
        onFork={vi.fn()}
        onHandoff={onHandoff}
        layout="wide"
      />,
    );

    expect(screen.getByTestId('session-fork')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('session-handoff'));
    expect(onHandoff).toHaveBeenCalledOnce();
    unmount();

    render(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={noop}
        onDelete={noop}
        onFork={vi.fn()}
        onHandoff={onHandoff}
        layout="narrow"
      />,
    );
    fireEvent.click(screen.getByTestId('session-header-overflow'));
    const menu = screen.getByTestId('session-header-overflow-menu');
    expect(within(menu).getByTestId('overflow-handoff')).toBeInTheDocument();
    fireEvent.click(within(menu).getByTestId('overflow-handoff'));
    expect(onHandoff).toHaveBeenCalledTimes(2);
  });

  it('未注入 onHandoff 时隐藏入口', () => {
    render(<SessionHeader session={baseSession} status="idling" onClose={noop} onDelete={noop} layout="narrow" />);

    expect(screen.queryByTestId('session-handoff')).toBeNull();
    fireEvent.click(screen.getByTestId('session-header-overflow'));
    expect(screen.queryByTestId('overflow-handoff')).toBeNull();
  });

  it('接力会话展示「接力自 源标题」，点击回跳源会话', () => {
    const onOpen = vi.fn();
    render(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={noop}
        onDelete={noop}
        handedOffFromSessionId="source-1"
        handedOffFromTitle="源会话标题"
        onOpenHandedOffFrom={onOpen}
      />,
    );

    const badge = screen.getByTestId('session-handed-off-from');
    expect(badge.textContent).toContain('接力自 源会话标题');
    fireEvent.click(badge);
    expect(onOpen).toHaveBeenCalledWith('source-1');
  });

  it('源会话不可读时降级为「接力自 会话」', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={noop}
        onDelete={noop}
        handedOffFromSessionId="source-1"
        handedOffFromTitle={null}
      />,
    );

    expect(screen.getByTestId('session-handed-off-from').textContent).toContain('接力自 会话');
  });

  it('交接进行中禁用入口', () => {
    render(
      <SessionHeader
        session={baseSession}
        status="idling"
        onClose={noop}
        onDelete={noop}
        onHandoff={vi.fn()}
        handoffing
      />,
    );

    expect(screen.getByTestId('session-handoff')).toBeDisabled();
  });
});
