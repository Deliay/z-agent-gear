import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  useQuery: vi.fn(),
  useMutation: vi.fn(),
  configure: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => h.useQuery(...args),
  useMutation: (...args: unknown[]) => h.useMutation(...args),
}));

vi.mock('../WorkflowGraphEditor', () => ({
  default: ({
    nodes,
    showAgentConfig,
    resetKey,
  }: {
    nodes: unknown[]
    showAgentConfig?: boolean
    resetKey?: string
  }) => (
    <div
      data-testid="stub-graph-editor"
      data-show-agent-config={showAgentConfig ? 'true' : 'false'}
      data-reset-key={resetKey}
    >
      {nodes.length} nodes
    </div>
  ),
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import ConfigureRepoWorkflowDialog from '../ConfigureRepoWorkflowDialog';

const humanOnlyTemplate = {
  fileName: 'dev.json',
  name: '开发流程',
  description: null,
  nodeCount: 1,
  valid: true,
  errors: [],
  nodes: [
    {
      nodeKey: 'requirement',
      type: 'HUMAN' as const,
      name: '产品需求',
      description: '输入需求',
      stage: '需求',
      prompts: null,
      artifactTitles: null,
      dependsOn: [],
      requiresWorktree: false,
      linkUpstreamPullRequest: false,
      sortOrder: null,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  h.useQuery.mockReturnValue({
    data: { acpCapabilities: [{ type: 'opencode', available: true }] },
    loading: false,
  });
  h.useMutation.mockReturnValue([h.configure]);
  h.configure.mockResolvedValue({ data: { configureRepoWorkflow: { id: 'cfg-1' } } });
});

describe('ConfigureRepoWorkflowDialog（T-RW-WEB7）', () => {
  it('以模板节点预填、名称默认模板名，提交映射 {workingDirectoryId, fileName, name, nodes}', async () => {
    const onOpenChange = vi.fn();
    const onConfigured = vi.fn();

    render(
      <ConfigureRepoWorkflowDialog
        open
        onOpenChange={onOpenChange}
        workingDirectoryId="ws-1"
        controllerId="ctrl-1"
        template={humanOnlyTemplate}
        onConfigured={onConfigured}
      />,
    );

    expect(screen.getByTestId('stub-graph-editor')).toHaveTextContent('1 nodes');
    expect(screen.getByLabelText('工作流名称')).toHaveValue('开发流程');

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => {
      expect(h.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            input: expect.objectContaining({
              workingDirectoryId: 'ws-1',
              fileName: 'dev.json',
              name: '开发流程',
              nodes: [
                expect.objectContaining({
                  nodeKey: 'requirement',
                  type: 'HUMAN',
                  name: '产品需求',
                  dependsOn: [],
                  agentConfig: null,
                }),
              ],
            }),
          },
        }),
      );
    });
    expect(onConfigured).toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('ConfigureRepoWorkflowDialog 编辑器透传（T-WFN 批量工具条复用）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.useQuery.mockReturnValue({
      data: { acpCapabilities: [{ type: 'opencode', available: true }] },
      loading: false,
    });
    h.useMutation.mockReturnValue([h.configure]);
  });

  it('透传 showAgentConfig 与 resetKey（仓库文件名），批量工具条由编辑器统一挂载', () => {
    const { rerender } = render(
      <ConfigureRepoWorkflowDialog
        open
        onOpenChange={vi.fn()}
        workingDirectoryId="ws-1"
        controllerId="ctrl-1"
        template={humanOnlyTemplate}
      />,
    );

    const editor = screen.getByTestId('stub-graph-editor');
    expect(editor).toHaveAttribute('data-show-agent-config', 'true');
    expect(editor).toHaveAttribute('data-reset-key', 'dev.json');

    rerender(
      <ConfigureRepoWorkflowDialog
        open
        onOpenChange={vi.fn()}
        workingDirectoryId="ws-1"
        controllerId="ctrl-1"
        template={{ ...humanOnlyTemplate, fileName: 'ops.json' }}
      />,
    );
    expect(screen.getByTestId('stub-graph-editor')).toHaveAttribute('data-reset-key', 'ops.json');
  });
});

describe('ConfigureRepoWorkflowDialog 布局与脏检查（T-WFUX12）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.useQuery.mockReturnValue({
      data: { acpCapabilities: [{ type: 'opencode', available: true }] },
      loading: true,
    });
    h.useMutation.mockReturnValue([h.configure]);
  });

  it('固定头尾 + 主体滚动，能力查询加载期交由编辑器展示加载态', () => {
    render(
      <ConfigureRepoWorkflowDialog
        open
        onOpenChange={vi.fn()}
        workingDirectoryId="ws-1"
        controllerId="ctrl-1"
        template={humanOnlyTemplate}
      />,
    );
    const content = document.querySelector('[data-slot="dialog-content"]') as HTMLElement;
    expect(content.className).toContain('flex');
    expect(content.className).toContain('max-h-app-viewport-inset');
    expect(content.className).toContain('flex-col');
    expect(content.className).toContain('overflow-hidden');
    expect(content.querySelector('.overflow-y-auto')).toBeTruthy();
  });

  it('有未保存改动时关闭弹出确认', () => {
    const onOpenChange = vi.fn();
    render(
      <ConfigureRepoWorkflowDialog
        open
        onOpenChange={onOpenChange}
        workingDirectoryId="ws-1"
        controllerId="ctrl-1"
        template={humanOnlyTemplate}
      />,
    );

    fireEvent.change(screen.getByLabelText('工作流名称'), { target: { value: '新名称' } });
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByText('放弃未保存的改动？')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '放弃并关闭' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('ConfigureRepoWorkflowDialog 优先执行模式（T-WCIP-WEB2）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.useQuery.mockReturnValue({
      data: { acpCapabilities: [{ type: 'opencode', available: true }] },
      loading: false,
    });
    h.useMutation.mockReturnValue([h.configure]);
    h.configure.mockResolvedValue({ data: { configureRepoWorkflow: { id: 'cfg-1' } } });
  });

  it('默认子工作隔离模式优先，切换普通共享模式后随 configureRepoWorkflow 提交', async () => {
    render(
      <ConfigureRepoWorkflowDialog
        open
        onOpenChange={vi.fn()}
        workingDirectoryId="ws-1"
        controllerId="ctrl-1"
        template={humanOnlyTemplate}
      />,
    );

    expect(screen.getByTestId('configured-isolation-preference')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '子工作隔离模式优先' })).toBeChecked();

    fireEvent.click(screen.getByRole('radio', { name: '普通共享模式' }));
    expect(screen.getByRole('radio', { name: '普通共享模式' })).toBeChecked();

    fireEvent.click(screen.getByRole('button', { name: '保存' }));
    await waitFor(() => {
      expect(h.configure).toHaveBeenCalledWith(
        expect.objectContaining({
          variables: {
            input: expect.objectContaining({
              workingDirectoryId: 'ws-1',
              fileName: 'dev.json',
              name: '开发流程',
              preferredIsolationMode: 'SHARED',
            }),
          },
        }),
      );
    });
  });

  it('仅修改优先执行模式也触发脏检查确认', () => {
    const onOpenChange = vi.fn();
    render(
      <ConfigureRepoWorkflowDialog
        open
        onOpenChange={onOpenChange}
        workingDirectoryId="ws-1"
        controllerId="ctrl-1"
        template={humanOnlyTemplate}
      />,
    );

    fireEvent.click(screen.getByRole('radio', { name: '普通共享模式' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByText('放弃未保存的改动？')).toBeInTheDocument();
  });
});
