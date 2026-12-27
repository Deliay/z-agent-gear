import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import WorkflowInstancePage from '../WorkflowInstancePage';
import { toast } from 'sonner';
import type { WorkflowInstanceData, WorkflowNodeData } from '@/graphql/workflow';
import { GET_WORKFLOW_INSTANCES } from '@/graphql/workflow';
import { HOME_OVERVIEW } from '@/graphql/home';
import { emitUserEvent } from '@/lib/user-event-bus';

const mockUseQuery = vi.fn();
const mockDelete = vi.fn().mockResolvedValue({});
const mockRename = vi.fn().mockResolvedValue({});
const mockRelease = vi.fn().mockResolvedValue({ data: {} });
const mockNavigate = vi.fn();
const {
  searchParamsRef,
  setSearchParamsMock,
  paramsRef,
  releaseMutationConfigs,
  mockHomeRefetch,
} = vi.hoisted(() => ({
  searchParamsRef: { current: new URLSearchParams('') },
  setSearchParamsMock: vi.fn(),
  paramsRef: { current: { id: 'inst-1' } },
  releaseMutationConfigs: [] as Array<Record<string, unknown> | undefined>,
  mockHomeRefetch: vi.fn().mockResolvedValue({}),
}));

vi.mock('@/stores/homeOverview', () => ({
  useHomeOverview: () => ({ refetch: mockHomeRefetch }),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  // 按 mutation 文档名区分：改名用独立 mock，其余沿用 mockDelete（删除/归档）
  useMutation: (
    doc: { definitions?: Array<{ name?: { value?: string } }> },
    options?: Record<string, unknown>,
  ) => {
    const name = doc?.definitions?.[0]?.name?.value;
    if (name === 'RenameWorkflowInstance') return [mockRename];
    if (name === 'ReleaseResourceScope' || name === 'RetryReleaseResourceScope') {
      releaseMutationConfigs.push(options);
      return [mockRelease];
    }
    return [mockDelete];
  },
}));

vi.mock('react-router-dom', () => ({
  useParams: () => paramsRef.current,
  useNavigate: () => mockNavigate,
  useSearchParams: () => [searchParamsRef.current, setSearchParamsMock],
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@/components/workflow/ContinueWorkflowDialog', () => ({
  default: ({
    open,
    instance,
    onOpenChange,
  }: {
    open: boolean
    instance: { name: string }
    onOpenChange: (open: boolean) => void
  }) =>
    open ? (
      <div role="dialog" data-testid="continue-workflow-dialog">
        {instance.name}
        <button type="button" onClick={() => onOpenChange(false)}>
          关闭接续
        </button>
      </div>
    ) : null,
}));

vi.mock('@/components/workflow/BlackboardPanel', () => ({
  default: () => <div data-testid="blackboard-panel" />,
}));

vi.mock('@/components/workflow/SessionSidePanel', () => ({
  default: () => null,
}));

vi.mock('@/components/workflow/WorkflowGraphView', () => ({
  default: ({
    instance,
    onOpenDetail,
  }: {
    instance?: WorkflowInstanceData
    onOpenDetail?: (target: { type: 'node'; nodeId: string }) => void
  }) => {
    const queued = instance?.nodes.find((node) => node.status === 'QUEUED')
    return (
      <div data-testid="workflow-graph-view" data-queued-node-id={queued?.id ?? ''}>
        {queued && (
          <span data-testid="graph-queued-summary">
            {queued.name} · 排队中
            {typeof queued.queuePosition === 'number' ? ` · 第 ${queued.queuePosition} 位` : ''}
            {queued.queuedAt ? ` · ${queued.queuedAt}` : ''}
          </span>
        )}
        <button type="button" onClick={() => onOpenDetail?.({ type: 'node', nodeId: 'n1' })}>
          图表节点
        </button>
      </div>
    )
  },
}));

vi.mock('@/components/workflow/NodeDetailDrawer', () => ({
  default: ({
    open,
    target,
    instance,
    onRestartNode,
    onEditNode,
  }: {
    open: boolean
    target: { type?: string; nodeId?: string } | null
    instance?: WorkflowInstanceData
    onRestartNode?: (node: { id: string; name: string; type: string; status: string }) => void
    onEditNode?: (node: { id: string; name: string; type: string; status: string }) => void
  }) => {
    const targetNode =
      target?.type === 'node' && target.nodeId && instance
        ? instance.nodes.find((node) => node.id === target.nodeId)
        : null
    return open ? (
      <div data-testid="node-detail-drawer">
        {JSON.stringify(target)}
        {targetNode?.status === 'QUEUED' && (
          <span data-testid="drawer-queued-summary">
            {targetNode.name} · 排队中
            {typeof targetNode.queuePosition === 'number' ? ` · 第 ${targetNode.queuePosition} 位` : ''}
            {targetNode.queuedAt ? ` · ${targetNode.queuedAt}` : ''}
          </span>
        )}
        <button
          type="button"
          onClick={() =>
            onRestartNode?.({ id: 'n2', name: '代码实现', type: 'AI', status: 'RETRY_FAILED' })
          }
        >
          抽屉重启
        </button>
        <button
          type="button"
          onClick={() =>
            onEditNode?.({ id: 'n3', name: '未开始节点', type: 'AI', status: 'READY' })
          }
        >
          抽屉编辑
        </button>
      </div>
    ) : null
  },
}));

vi.mock('@/components/workflow/EditInstanceNodeDialog', () => ({
  default: ({
    open,
    restartMode,
    node,
  }: {
    open: boolean
    restartMode?: boolean
    node?: { name: string }
  }) =>
    open ? (
      <div data-testid="edit-node-dialog" data-restart={String(restartMode ?? false)}>
        {node?.name}
      </div>
    ) : null,
}));

vi.mock('@/components/MobileBackButton', () => ({
  default: () => null,
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

function makeInstance(): WorkflowInstanceData {
  return {
    id: 'inst-1',
    configuredWorkflowId: 'cfg-1',
    controllerId: 'ctrl-1',
    workingDirectoryId: 'ws-1',
    name: '测试实例',
    currentNodeNames: ['评审'],
    lastNodeName: null,
    lastNodeStatus: null,
    archived: false,
    workingDirectory: null,
    controller: null,
    workflowWorktreePath: null,
    workflowWorktreeBranch: null,
    nodes: [
      {
        id: 'n1',
        nodeKey: 'review',
        type: 'HUMAN',
        name: '评审',
        description: null,
        status: 'RUNNING',
        stage: '验收',
        sessionId: null,
        prompts: null,
        artifactTitles: null,
        agentConfig: null,
        requiresWorktree: null,
        linkUpstreamPullRequest: false,
        sortOrder: null,
        dependsOn: [],
        createdAt: '2026-08-08T00:00:00Z',
        startedAt: null,
        reworkedAt: null,
        reworkCount: 0,
        retryCount: 0,
        nextRetryAt: null,
        rejectInfo: null,
        failInfo: null,
        tokenUsage: null,
        queuedAt: null,
        queuePosition: null,
      },
    ],
    blackboard: [],
    blackboardTrash: [],
    additionalPrompts: [],
    pullRequestLinks: [],
    createdAt: '2026-08-08T00:00:00Z',
    updatedAt: '2026-08-08T00:00:00Z',
  };
}

describe('WorkflowInstancePage 轮询刷新不打断输入', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    // D-07：默认视图改为画布；本组用例针对列表视图交互，显式固定为 list
    localStorage.setItem('workflow-view-mode', 'list');
  });

  it('轮询 refetch（loading=true 且已有数据）时保持内容渲染，不卸载成 spinner', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    const view = render(<WorkflowInstancePage />);

    const textarea = screen.getByLabelText('评审 完成输入');
    fireEvent.change(textarea, { target: { value: '正在输入评审意见' } });
    (textarea as HTMLTextAreaElement).focus();
    expect(document.activeElement).toBe(textarea);

    // 模拟轮询 refetch 进行中（Apollo v4 默认 notifyOnNetworkStatusChange=true 时 loading 反复置 true）
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: true });
    view.rerender(<WorkflowInstancePage />);

    // 内容不卸载、焦点不丢、输入不丢
    expect(screen.getByLabelText('评审 完成输入')).toHaveValue('正在输入评审意见');
    expect(document.activeElement).toBe(screen.getByLabelText('评审 完成输入'));

    // 轮询返回新数据
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    view.rerender(<WorkflowInstancePage />);
    expect(screen.getByLabelText('评审 完成输入')).toHaveValue('正在输入评审意见');
    expect(document.activeElement).toBe(screen.getByLabelText('评审 完成输入'));
  });

  it('首次加载（无数据）时显示 spinner', () => {
    mockUseQuery.mockReturnValue({ data: undefined, loading: true });
    const { container } = render(<WorkflowInstancePage />);
    expect(container.querySelector('.animate-spin')).toBeTruthy();
    expect(screen.queryByLabelText('评审 完成输入')).toBeNull();
  });
});

describe('WorkflowInstancePage 节点失败强提醒', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('workflow-view-mode', 'list');
  });

  function makeFailedInstance(): WorkflowInstanceData {
    const instance = makeInstance();
    instance.currentNodeNames = [];
    instance.nodes = [
      {
        ...(instance.nodes[0] as WorkflowNodeData),
        id: 'n2',
        type: 'AI',
        name: '代码实现',
        status: 'FAILED',
        failInfo: { reason: '环境不可用', source: 'LLM_REPORTED', at: '2026-08-08T00:00:00Z' },
      } as WorkflowNodeData,
    ];
    return instance;
  }

  it('存在 FAILED 节点时显示阻断 banner（节点名+原因+引导）并 toast 强提醒一次', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeFailedInstance() }, loading: false });
    const view = render(<WorkflowInstancePage />);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('1 个节点失败');
    expect(alert.textContent).toContain('代码实现');
    expect(alert.textContent).toContain('环境不可用');
    expect(alert.textContent).toContain('人工介入');
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.error).mock.calls[0][0]).toContain('代码实现');

    // 轮询再次返回同一失败状态：toast 不重复
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeFailedInstance() }, loading: false });
    view.rerender(<WorkflowInstancePage />);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('无 FAILED 节点时不显示 banner 也不 toast', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });
});


describe('WorkflowInstancePage 删除实例', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('workflow-view-mode', 'list');
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
  });

  it('点击「删除实例」弹确认框（说明停流程+删会话），确认后调用删除并跳转回会话列表', async () => {
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByTestId('workflow-more-actions'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /删除实例/ }));

    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('停止流程运转');
    expect(dialog.textContent).toContain('删除全部节点会话');
    expect(dialog.textContent).toContain('测试实例');

    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));

    await waitFor(() =>
      expect(mockDelete).toHaveBeenCalledWith(expect.objectContaining({ variables: { id: 'inst-1' } })),
    );
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/workflows'));
    expect(toast.success).toHaveBeenCalled();
  });

  it('取消删除不调用 mutation 也不跳转', async () => {
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByTestId('workflow-more-actions'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /删除实例/ }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));

    expect(mockDelete).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});


describe('WorkflowInstancePage 实例状态与归档', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('workflow-view-mode', 'list');
  });

  it('无执行中节点时展示最后执行节点及其状态 badge', () => {
    const instance = makeInstance();
    instance.currentNodeNames = [];
    (instance as WorkflowInstanceData).lastNodeName = '完成开发';
    (instance as WorkflowInstanceData).lastNodeStatus = 'DONE';
    mockUseQuery.mockReturnValue({ data: { workflowInstance: instance }, loading: false });

    render(<WorkflowInstancePage />);

    expect(screen.getByText('完成开发 · 已完成')).toBeDefined();
    expect(screen.queryByText('暂无执行中的节点')).toBeNull();
  });

  it('点击「归档」调用归档 mutation 并跳转回会话列表', async () => {
    const instance = makeInstance();
    (instance as WorkflowInstanceData).archived = false;
    mockUseQuery.mockReturnValue({ data: { workflowInstance: instance }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByTestId('workflow-more-actions'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /归档/ }));

    await waitFor(() =>
      expect(mockDelete).toHaveBeenCalledWith(
        expect.objectContaining({ variables: { id: 'inst-1', archived: true } }),
      ),
    );
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/workflows'));
  });

  it('已归档实例显示「取消归档」，点击后调用 mutation 且不跳转', async () => {
    const instance = makeInstance();
    (instance as WorkflowInstanceData).archived = true;
    mockUseQuery.mockReturnValue({ data: { workflowInstance: instance }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByTestId('workflow-more-actions'));
    fireEvent.click(await screen.findByRole('menuitem', { name: '取消归档' }));

    await waitFor(() =>
      expect(mockDelete).toHaveBeenCalledWith(
        expect.objectContaining({ variables: { id: 'inst-1', archived: false } }),
      ),
    );
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe('WorkflowInstancePage 实例改名（T-RNWEB）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('workflow-view-mode', 'list');
    mockRename.mockResolvedValue({});
  });

  it('T-RNWEB1 点击重命名入口弹出对话框并预填当前名称', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByRole('button', { name: '重命名实例' }));

    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('重命名实例');
    expect(screen.getByLabelText('实例名称')).toHaveValue('测试实例');
  });

  it('T-RNWEB2 空白名称禁用提交并提示', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByRole('button', { name: '重命名实例' }));
    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: '   ' } });

    expect(screen.getByText('名称不能为空')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  });

  it('T-RNWEB2b 超长名称禁用提交并提示', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByRole('button', { name: '重命名实例' }));
    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: 'a'.repeat(65) } });

    expect(screen.getByText('名称最多 64 个字符')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  });

  it('T-RNWEB3 提交 trim 后名称、成功 toast、对话框关闭', async () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByRole('button', { name: '重命名实例' }));
    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: '  新名称  ' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(mockRename).toHaveBeenCalledWith({
        variables: { id: 'inst-1', name: '新名称' },
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('实例名称已更新'));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('T-RNWEB4 服务端错误文案展示且对话框保持打开', async () => {
    mockRename.mockRejectedValue(new Error('invalid workflow name'));
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByRole('button', { name: '重命名实例' }));
    fireEvent.change(screen.getByLabelText('实例名称'), { target: { value: '新名称' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(screen.getByText('invalid workflow name')).toBeInTheDocument());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe('WorkflowInstancePage 关联 Pull Request 与追加提示词', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem('workflow-view-mode', 'list');
  });

  it('渲染两个只读区块并可展开查看内容', () => {
    const instance = {
      ...makeInstance(),
      additionalPrompts: [{ key: 'github-pr', value: '## GitHub Pull Request 联动\n指引内容' }],
      pullRequestLinks: [
        {
          pullRequestId: 'Deliay/z-agent-gear#264',
          prUrl: 'https://github.com/Deliay/z-agent-gear/pull/264',
          nodeId: 'n1',
          nodeName: '评审',
          registeredAt: '2026-10-23T06:00:00Z',
          checkRunUrl: 'https://github.com/Deliay/z-agent-gear/runs/1001',
          lastSyncedCommitSha: 'deadbeefcafebabe',
          lastSyncAt: '2026-10-25T00:00:00.000Z',
          lastSyncError: '检查项写入权限不足',
        },
      ],
    };
    mockUseQuery.mockReturnValue({ data: { workflowInstance: instance }, loading: false });
    render(<WorkflowInstancePage />);

    // 列表视图不再常驻右栏：资源统一收敛到顶栏「实例资源」抽屉
    fireEvent.click(screen.getByTestId('workflow-inspector-toggle'));
    expect(screen.getByText('Deliay/z-agent-gear#264')).toBeInTheDocument();
    expect(screen.getByText('所属节点：评审')).toBeInTheDocument();
    // check-run 同步信息（链接 / 最近同步 / 写入提交短 sha / 失败提示）
    expect(
      screen.getByText('https://github.com/Deliay/z-agent-gear/runs/1001'),
    ).toBeInTheDocument();
    expect(screen.getByText(/最近同步：\d{2}-\d{2} \d{2}:\d{2}/)).toHaveAttribute(
      'title',
      '2026-10-25T00:00:00.000Z',
    );
    expect(screen.getByText(/写入提交：deadbee/)).toBeInTheDocument();
    expect(screen.getByText('检查项写入权限不足')).toBeInTheDocument();

    expect(screen.getByText('github-pr')).toBeInTheDocument();
    expect(screen.getByText(/指引内容/)).toBeInTheDocument();
  });

  it('T-UI4-GV1 图表模式隐藏右栏资源树，画布占满视图区', () => {
    localStorage.setItem('workflow-view-mode', 'graph');
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });

    const { container } = render(<WorkflowInstancePage />);

    expect(screen.getByTestId('workflow-graph-view')).toBeInTheDocument();
    expect(screen.queryByTestId('blackboard-panel')).not.toBeInTheDocument();
    expect(screen.queryByText(/关联 Pull Request/)).not.toBeInTheDocument();
    const outer = container.firstElementChild as HTMLElement;
    expect(outer.className).toContain('h-full');
    expect(outer.className).toContain('flex-col');
  });

  it('T-UI4-GV2 图表节点点击打开节点详情抽屉', () => {
    localStorage.setItem('workflow-view-mode', 'graph');
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByText('图表节点'));
    expect(screen.getByTestId('node-detail-drawer')).toHaveTextContent('"nodeId":"n1"');
  });

  it('T-UI4-GV3 列表视图移除冗余右栏，主区居中全宽（max-w-5xl）', () => {
    localStorage.setItem('workflow-view-mode', 'list');
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    const { container } = render(<WorkflowInstancePage />);

    expect(screen.queryByTestId('blackboard-panel')).not.toBeInTheDocument();
    expect(container.querySelector('.max-w-5xl')).toBeTruthy();
    expect(container.querySelector('.lg\\:grid-cols-\\[1fr_320px\\]')).toBeNull();
  });

  it('T-UI4-GV4 列表视图节点「详情」入口同样打开抽屉（功能点 6）', () => {
    localStorage.setItem('workflow-view-mode', 'list');
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByRole('button', { name: '评审 详情' }));
    expect(screen.getByTestId('node-detail-drawer')).toHaveTextContent('"nodeId":"n1"');
  });

  it('空态展示暂无关联与暂无', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByTestId('workflow-inspector-toggle'));
    fireEvent.click(screen.getByRole('button', { name: /关联 Pull Request（0）/ }));
    expect(screen.getByText('暂无关联')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /追加提示词（0）/ }));
    expect(screen.getByText('暂无')).toBeInTheDocument();
  });
});


describe('WorkflowInstancePage 重试用尽（T-FE4）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('workflow-view-mode', 'list');
  });

  function makeRetryFailedInstance(): WorkflowInstanceData {
    const instance = makeInstance();
    instance.currentNodeNames = [];
    instance.nodes = [
      {
        ...(instance.nodes[0] as WorkflowNodeData),
        id: 'n2',
        type: 'AI',
        name: '代码实现',
        status: 'RETRY_FAILED',
        retryCount: 10,
        nextRetryAt: null,
        failInfo: {
          reason: '中断自动重试 10 次仍未推进，需要人工介入',
          source: 'RETRY_EXHAUSTED',
          at: '2026-08-08T00:00:00Z',
        },
      } as WorkflowNodeData,
    ];
    return instance;
  }

  it('T-FE4a: RETRY_FAILED 进入阻断 banner（文案区别于 FAILED）且 toast 每节点仅一次', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeRetryFailedInstance() }, loading: false });
    const view = render(<WorkflowInstancePage />);

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('中断自动重试用尽');
    expect(alert.textContent).toContain('代码实现');
    expect(alert.textContent).not.toContain('个节点失败');
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.error).mock.calls[0][0]).toContain('中断自动重试用尽');

    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeRetryFailedInstance() }, loading: false });
    view.rerender(<WorkflowInstancePage />);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('T-FE4b: 抽屉「重启节点」打开 EditInstanceNodeDialog(restartMode)', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeRetryFailedInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByRole('button', { name: '代码实现 详情' }));
    expect(screen.getByTestId('node-detail-drawer')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '抽屉重启' }));
    const dialog = screen.getByTestId('edit-node-dialog');
    expect(dialog).toHaveAttribute('data-restart', 'true');
    expect(dialog.textContent).toContain('代码实现');
  });
});

describe('WorkflowInstancePage 视图默认与文案（D-07）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('无持久化偏好时默认进入画布视图', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    expect(screen.getByTestId('workflow-graph-view')).toBeInTheDocument();
    expect(screen.queryByTestId('blackboard-panel')).not.toBeInTheDocument();
  });

  it('视图切换文案为「画布 / 列表」，默认画布选中', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    expect(screen.getByRole('radio', { name: '画布' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: '列表' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('radio', { name: '拓扑图' })).not.toBeInTheDocument();
  });

  it('已持久化列表偏好时仍进入列表视图', () => {
    localStorage.setItem('workflow-view-mode', 'list');
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    expect(screen.queryByTestId('workflow-graph-view')).not.toBeInTheDocument();
    expect(screen.getByText('评审')).toBeInTheDocument();
  });
});

describe('WorkflowInstancePage 不可用与接续（T-WEB5）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('workflow-view-mode', 'list');
    searchParamsRef.current = new URLSearchParams('')
  });

  function makeUnavailable(reason: 'CONTROLLER_OFFLINE' | 'CONTROLLER_DELETED'): WorkflowInstanceData {
    return { ...makeInstance(), unavailableReason: reason };
  }

  it('T-WEB5a 控制器离线：提示条两态文案 + 接续按钮 + 残留 Worktree 说明', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeUnavailable('CONTROLLER_OFFLINE') }, loading: false });
    render(<WorkflowInstancePage />);

    const notice = screen.getByTestId('workflow-unavailable-notice');
    expect(notice).toHaveTextContent('控制器离线，实例当前不可用');
    expect(notice).toHaveTextContent('已完成节点与产物保留');
    expect(notice).toHaveTextContent('残留 Worktree');
    expect(screen.getByRole('button', { name: '接续' })).toBeInTheDocument();
    expect(screen.queryByTestId('continue-workflow-dialog')).not.toBeInTheDocument();
  });

  it('T-WEB5b 控制器已删除：提示条文案切换', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeUnavailable('CONTROLLER_DELETED') }, loading: false });
    render(<WorkflowInstancePage />);
    expect(screen.getByTestId('workflow-unavailable-notice')).toHaveTextContent('控制器已删除，实例当前不可用');
  });

  it('T-WEB5c ?continue=1 自动打开对话框，关闭后清除参数', () => {
    searchParamsRef.current = new URLSearchParams('continue=1');
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeUnavailable('CONTROLLER_OFFLINE') }, loading: false });
    render(<WorkflowInstancePage />);

    expect(screen.getByTestId('continue-workflow-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭接续' }));
    expect(setSearchParamsMock).toHaveBeenCalled();
    const [nextParams, options] = setSearchParamsMock.mock.calls[0];
    expect((nextParams as URLSearchParams).get('continue')).toBeNull();
    expect(options).toEqual({ replace: true });
  });

  it('T-WEB5d 不可用实例禁用流转类操作，归档/删除保持可用', async () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeUnavailable('CONTROLLER_OFFLINE') }, loading: false });
    render(<WorkflowInstancePage />);

    expect(screen.getByLabelText('评审 完成输入')).toBeDisabled();
    expect(screen.getByRole('button', { name: '完成' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '打回' })).toBeDisabled();
    fireEvent.click(screen.getByTestId('workflow-more-actions'));
    expect(await screen.findByRole('menuitem', { name: /归档/ })).not.toHaveAttribute('data-disabled');
    expect(await screen.findByRole('menuitem', { name: /删除实例/ })).not.toHaveAttribute('data-disabled');
  });

  it('T-WEB5e 可用实例零变化：无提示条无接续按钮', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);
    expect(screen.queryByTestId('workflow-unavailable-notice')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '接续' })).not.toBeInTheDocument();
  });
});

describe('WorkflowInstancePage 查询三态与实例维度重置（T-WFUX10）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('workflow-view-mode', 'list');
    paramsRef.current = { id: 'inst-1' };
    searchParamsRef.current = new URLSearchParams('');
  });

  it('查询失败展示错误 + 重试，不误报「实例不存在」', () => {
    const refetch = vi.fn();
    mockUseQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: new Error('network'),
      refetch,
    });
    render(<WorkflowInstancePage />);

    expect(screen.getByTestId('workflow-instance-error')).toHaveTextContent('加载失败');
    expect(screen.queryByText('工作流实例不存在')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('请求成功但实例为 null 时展示「实例不存在」', () => {
    mockUseQuery.mockReturnValue({
      data: { workflowInstance: null },
      loading: false,
      error: undefined,
      refetch: vi.fn(),
    });
    render(<WorkflowInstancePage />);
    expect(screen.getByTestId('workflow-instance-not-found')).toHaveTextContent('工作流实例不存在');
    expect(screen.queryByTestId('workflow-instance-error')).not.toBeInTheDocument();
  });

  it('路由 id 变化时关闭上一实例的详情抽屉等浮层', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    const view = render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByRole('button', { name: '评审 详情' }));
    expect(screen.getByTestId('node-detail-drawer')).toBeInTheDocument();

    paramsRef.current = { id: 'inst-2' };
    view.rerender(<WorkflowInstancePage />);
    expect(screen.queryByTestId('node-detail-drawer')).not.toBeInTheDocument();
  });

  it('失败提醒去重键包含失败 episode：同一 episode 不重复，重启后再次失败仍提醒', () => {
    const failed = makeInstance();
    failed.currentNodeNames = [];
    failed.nodes = [
      {
        ...(failed.nodes[0] as WorkflowNodeData),
        id: 'n2',
        type: 'AI',
        name: '代码实现',
        status: 'FAILED',
        startedAt: '2026-12-11T00:00:00Z',
        retryCount: 0,
        failInfo: { reason: '环境不可用', source: 'LLM_REPORTED', at: '2026-12-11T00:00:00Z' },
      } as WorkflowNodeData,
    ];
    mockUseQuery.mockReturnValue({ data: { workflowInstance: failed }, loading: false });
    const view = render(<WorkflowInstancePage />);
    expect(toast.error).toHaveBeenCalledTimes(1);

    view.rerender(<WorkflowInstancePage />);
    expect(toast.error).toHaveBeenCalledTimes(1);

    // 手动重启后再次失败：agent-api 不更新 startedAt、retryCount 重置为 0，
    // 仅 failInfo.at 刷新（真实运行期字段）；仍必须再次提醒
    const restarted = structuredClone(failed);
    restarted.nodes[0].failInfo = {
      reason: '重启后仍然失败',
      source: 'LLM_REPORTED',
      at: '2026-12-11T01:00:00Z',
    };
    mockUseQuery.mockReturnValue({ data: { workflowInstance: restarted }, loading: false });
    view.rerender(<WorkflowInstancePage />);
    expect(toast.error).toHaveBeenCalledTimes(2);
  });

  it('失败横幅「重启节点」打开唯一编辑弹窗的 restartMode', () => {
    const failed = makeInstance();
    failed.currentNodeNames = [];
    failed.nodes = [
      {
        ...(failed.nodes[0] as WorkflowNodeData),
        id: 'n2',
        type: 'AI',
        name: '代码实现',
        status: 'FAILED',
        sessionId: 'sess-1',
        failInfo: { reason: '环境不可用', source: 'LLM_REPORTED', at: '' },
      } as WorkflowNodeData,
    ];
    mockUseQuery.mockReturnValue({ data: { workflowInstance: failed }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByRole('button', { name: '重启节点' }));
    const dialog = screen.getByTestId('edit-node-dialog');
    expect(dialog).toHaveAttribute('data-restart', 'true');
    expect(dialog.textContent).toContain('代码实现');
  });

  it('抽屉「编辑节点」打开编辑模式（非重启）弹窗', () => {
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByRole('button', { name: '评审 详情' }));
    fireEvent.click(screen.getByRole('button', { name: '抽屉编辑' }));
    expect(screen.getByTestId('edit-node-dialog')).toHaveAttribute('data-restart', 'false');
  });
});

describe('WorkflowInstancePage · 用户级 SSE 收口（T-RXP-WEB18）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('workflow-view-mode', 'list');
    paramsRef.current = { id: 'inst-1' };
    searchParamsRef.current = new URLSearchParams('');
  });

  it('不再直接建 SSE；订阅 session-interaction 后 refetch，卸载取消订阅', () => {
    const refetch = vi.fn();
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeInstance() }, loading: false, refetch });

    const { unmount } = render(<WorkflowInstancePage />);
    emitUserEvent('session-interaction', {
      sessionId: 'sess-1',
      interactionId: 'req-1',
      kind: 'PERMISSION',
      status: 'PENDING',
    });
    expect(refetch).toHaveBeenCalledTimes(1);

    unmount();
    emitUserEvent('session-interaction', {
      sessionId: 'sess-1',
      interactionId: 'req-2',
      kind: 'PERMISSION',
      status: 'PENDING',
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});

describe('WorkflowInstancePage 实例资源抽屉与归档提醒（T-WFNR-WEB6）', () => {
  function makeScope(overrides: Record<string, unknown> = {}) {
    return {
      id: 'scope-1',
      rootKind: 'WORKFLOW',
      rootId: 'inst-1',
      rootName: '测试实例',
      controllerId: 'ctrl-1',
      isolationMode: 'SUB_WORKER',
      status: 'ACTIVE',
      degradeReason: null,
      releaseError: null,
      activeSessionCount: 2,
      children: [{ kind: 'WORKGROUP', id: 'wg-1', name: '子组' }],
      gateways: [
        {
          id: 'gw-1',
          controllerId: 'ctrl-1',
          name: 'web',
          port: 3000,
          status: 'active',
          createdAt: '',
          endpoint: 'https://host/api/gateway/ctrl-1/web/',
          resourceScopeId: 'scope-1',
        },
      ],
      staleBindings: [],
      canRelease: true,
      canRetryRelease: false,
      resourceUnreleased: true,
      runtime: { cgroupV2: true, dockerProxy: false },
      releasedAt: null,
      createdAt: '',
      updatedAt: '',
      ...overrides,
    };
  }

  function makeOwnedInstance(overrides: Partial<WorkflowInstanceData> = {}): WorkflowInstanceData {
    return {
      ...makeInstance(),
      resourceScopeRelation: 'OWNED',
      isolationMode: 'SUB_WORKER',
      resourceUnreleased: true,
      resourceScope: makeScope() as never,
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.setItem('workflow-view-mode', 'list');
    paramsRef.current = { id: 'inst-1' };
    searchParamsRef.current = new URLSearchParams('');
    mockDelete.mockResolvedValue({});
    mockRelease.mockResolvedValue({ data: {} });
    mockHomeRefetch.mockResolvedValue({});
    releaseMutationConfigs.length = 0;
  });

  function expectReleaseCachesConfigured() {
    const configs = releaseMutationConfigs.filter(Boolean);
    expect(configs.length).toBeGreaterThan(0);
    for (const config of configs) {
      const queries = config?.refetchQueries as Array<unknown> | undefined;
      expect(Array.isArray(queries)).toBe(true);
      expect(queries).toHaveLength(2);
      const includesHome = queries!.some(
        (item) => item === HOME_OVERVIEW || (item as { query?: unknown })?.query === HOME_OVERVIEW,
      );
      const includesList = queries!.some(
        (item) =>
          item === GET_WORKFLOW_INSTANCES ||
          (item as { query?: unknown })?.query === GET_WORKFLOW_INSTANCES,
      );
      expect(includesHome).toBe(true);
      expect(includesList).toBe(true);
    }
  }

  it('根 OWNED 实例首屏顶部无资源区/锚点；顶栏未释放入口打开抽屉并展示 drawer 面板', () => {
    const scrollSpy = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollSpy as unknown as typeof Element.prototype.scrollIntoView;
    try {
      mockUseQuery.mockReturnValue({
        data: { workflowInstance: makeOwnedInstance() },
        loading: false,
        refetch: vi.fn(),
      });
      render(<WorkflowInstancePage />);

      expect(screen.queryByTestId('workflow-resource-scope-section')).not.toBeInTheDocument();
      expect(screen.queryByTestId('workflow-resource-scope-anchor')).not.toBeInTheDocument();
      expect(screen.queryByTestId('resource-scope-panel')).not.toBeInTheDocument();
      expect(screen.queryByTestId('inherited-scope-badge')).not.toBeInTheDocument();
      expect(document.getElementById('workflow-resource-scope-anchor')).toBeNull();

      const entry = screen.getByTestId('workflow-topbar-resource-unreleased');
      expect(entry).toHaveTextContent('资源未释放');
      expect(entry).toHaveAttribute('title', '查看实例资源');
      fireEvent.click(entry);
      expect(scrollSpy).not.toHaveBeenCalled();

      const drawer = screen.getByTestId('workflow-inspector-drawer');
      expect(drawer).toHaveTextContent('进程资源域');
      const panel = within(drawer).getByTestId('resource-scope-panel');
      expect(within(panel).getByTestId('resource-scope-status-badge')).toHaveTextContent('生效中');
      expect(within(panel).getByTestId('resource-scope-active-sessions')).toHaveTextContent('2');
      expect(within(panel).getByTestId('resource-scope-children-count')).toHaveTextContent('1');
      expect(within(panel).getByTestId('resource-scope-gateways-count')).toHaveTextContent('1');
      expect(within(panel).getByTestId('resource-scope-unreleased-badge')).toHaveTextContent(
        '资源未释放',
      );
      expect(within(panel).getByTestId('resource-scope-details-toggle')).toHaveAttribute(
        'aria-expanded',
        'false',
      );
      expect(within(panel).queryByTestId('resource-scope-details')).not.toBeInTheDocument();
      expect(within(panel).getByTestId('resource-scope-release-button')).toBeInTheDocument();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it('顶栏「实例资源」按钮与未释放入口打开同一抽屉，重复点击幂等', () => {
    mockUseQuery.mockReturnValue({
      data: { workflowInstance: makeOwnedInstance() },
      loading: false,
      refetch: vi.fn(),
    });
    render(<WorkflowInstancePage />);

    const toggle = screen.getByTestId('workflow-inspector-toggle');
    fireEvent.click(toggle);
    expect(screen.getAllByTestId('workflow-inspector-drawer')).toHaveLength(1);
    expect(screen.getByTestId('workflow-inspector-drawer')).toHaveTextContent('资源进程域');

    fireEvent.click(toggle);
    expect(screen.getAllByTestId('workflow-inspector-drawer')).toHaveLength(1);
    expect(
      within(screen.getByTestId('workflow-inspector-drawer')).getByTestId('resource-scope-panel'),
    ).toBeInTheDocument();
  });

  it('子流程 INHERITED 首屏无继承横幅，抽屉内展示继承提示与根链接且无释放按钮', () => {
    mockUseQuery.mockReturnValue({
      data: {
        workflowInstance: {
          ...makeInstance(),
          resourceScopeRelation: 'INHERITED',
          isolationMode: 'SUB_WORKER',
          resourceUnreleased: false,
          resourceScope: makeScope({ rootId: 'root-1', rootName: '根流程' }),
        },
      },
      loading: false,
      refetch: vi.fn(),
    });
    render(<WorkflowInstancePage />);

    expect(screen.queryByTestId('inherited-scope-badge')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workflow-resource-scope-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('workflow-topbar-resource-unreleased')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('workflow-inspector-toggle'));
    const drawer = screen.getByTestId('workflow-inspector-drawer');
    expect(within(drawer).getByTestId('inherited-scope-badge')).toHaveTextContent(
      '继承自根流程进程域',
    );
    expect(within(drawer).getByTestId('inherited-scope-badge')).toHaveTextContent('根流程');
    expect(within(drawer).getByTestId('inherited-scope-root-link')).toHaveAttribute(
      'href',
      '/workflows/root-1',
    );
    expect(within(drawer).queryByTestId('resource-scope-panel')).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId('resource-scope-release-button')).not.toBeInTheDocument();
  });

  it('普通共享模式无 scope 首屏与抽屉均不渲染资源区也不展示降级误报', () => {
    mockUseQuery.mockReturnValue({
      data: {
        workflowInstance: {
          ...makeInstance(),
          resourceScopeRelation: null,
          isolationMode: 'SHARED',
          resourceUnreleased: false,
          resourceScope: null,
        },
      },
      loading: false,
      refetch: vi.fn(),
    });
    render(<WorkflowInstancePage />);

    expect(screen.queryByTestId('workflow-resource-scope-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('inherited-scope-badge')).not.toBeInTheDocument();
    expect(screen.queryByText(/已降级|仅回收平台侧资源/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('workflow-inspector-toggle'));
    const drawer = screen.getByTestId('workflow-inspector-drawer');
    expect(within(drawer).queryByTestId('resource-scope-panel')).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId('inherited-scope-badge')).not.toBeInTheDocument();
    expect(within(drawer).queryByText(/已降级|仅回收平台侧资源/)).not.toBeInTheDocument();
    expect(within(drawer).getByTestId('blackboard-panel')).toBeInTheDocument();
  });

  it('归档仍有未释放资源的实例：弹出提醒、快捷释放不归档，仍要归档提交', async () => {
    const updatedScope = makeScope({
      status: 'RELEASED',
      canRelease: false,
      canRetryRelease: false,
      resourceUnreleased: false,
    });
    mockRelease.mockResolvedValueOnce({ data: { releaseResourceScope: updatedScope } });
    const refetch = vi.fn().mockResolvedValue({});
    mockUseQuery.mockReturnValue({
      data: {
        workflowInstance: makeOwnedInstance(),
      },
      loading: false,
      refetch,
    });
    render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByTestId('workflow-more-actions'));
    fireEvent.click(await screen.findByRole('menuitem', { name: /归档/ }));

    expect(screen.getByTestId('archive-resource-unreleased-reminder')).toHaveTextContent(
      '该工作流仍有未释放的后台进程/服务、子流程或网关资源',
    );
    expect(mockDelete).not.toHaveBeenCalled();

    expectReleaseCachesConfigured();

    fireEvent.click(screen.getByTestId('archive-quick-release'));
    await waitFor(() =>
      expect(mockRelease).toHaveBeenCalledWith({
        variables: { rootKind: 'WORKFLOW', rootId: 'inst-1' },
      }),
    );
    await waitFor(() => expect(mockHomeRefetch).toHaveBeenCalled());
    expect(refetch).toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '仍要归档' }));
    await waitFor(() =>
      expect(mockDelete).toHaveBeenCalledWith(
        expect.objectContaining({ variables: { id: 'inst-1', archived: true } }),
      ),
    );
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/workflows'));
  });

  it('已归档实例首屏无资源面板，抽屉内可查看失败原因并重试', () => {
    mockUseQuery.mockReturnValue({
      data: {
        workflowInstance: makeOwnedInstance({
          archived: true,
          resourceScope: makeScope({
            status: 'RELEASE_FAILED',
            releaseError: 'offline',
            canRelease: false,
            canRetryRelease: true,
          }) as never,
        }),
      },
      loading: false,
      refetch: vi.fn(),
    });
    render(<WorkflowInstancePage />);

    expect(screen.queryByTestId('resource-scope-panel')).not.toBeInTheDocument();
    expect(screen.getByTestId('workflow-topbar-resource-unreleased')).toHaveTextContent('资源未释放');

    fireEvent.click(screen.getByTestId('workflow-topbar-resource-unreleased'));
    const drawer = screen.getByTestId('workflow-inspector-drawer');
    expect(within(drawer).getByTestId('resource-scope-release-error')).toHaveTextContent('offline');
    expect(within(drawer).getByTestId('resource-scope-retry-button')).toHaveTextContent('重试释放');
  });

  it('抽屉内释放成功后刷新详情与首页/列表查询、面板即时收敛且抽屉保持打开', async () => {
    const updatedScope = makeScope({
      status: 'RELEASED',
      canRelease: false,
      canRetryRelease: false,
      resourceUnreleased: false,
      activeSessionCount: 0,
      children: [],
      gateways: [],
    });
    mockRelease.mockResolvedValueOnce({ data: { releaseResourceScope: updatedScope } });
    const refetch = vi.fn().mockResolvedValue({});
    const queryResult = {
      data: { workflowInstance: makeOwnedInstance() },
      loading: false,
      refetch,
    };
    mockUseQuery.mockReturnValue(queryResult);
    const view = render(<WorkflowInstancePage />);

    fireEvent.click(screen.getByTestId('workflow-inspector-toggle'));
    const drawer = screen.getByTestId('workflow-inspector-drawer');
    expectReleaseCachesConfigured();

    fireEvent.click(within(drawer).getByTestId('resource-scope-release-button'));
    await waitFor(() =>
      expect(mockRelease).toHaveBeenCalledWith({
        variables: { rootKind: 'WORKFLOW', rootId: 'inst-1' },
      }),
    );
    await waitFor(() => expect(refetch).toHaveBeenCalled());
    await waitFor(() => expect(mockHomeRefetch).toHaveBeenCalled());
    expect(screen.getByTestId('workflow-inspector-drawer')).toBeInTheDocument();
    expect(within(drawer).getByTestId('resource-scope-status-badge')).toHaveTextContent('已释放');
    expect(within(drawer).queryByTestId('resource-scope-release-button')).not.toBeInTheDocument();
    expect(within(drawer).queryByTestId('resource-scope-unreleased-badge')).not.toBeInTheDocument();

    // 模拟 refetch 返回最新实例：顶栏警示收敛且抽屉保持打开
    mockUseQuery.mockReturnValue({
      data: {
        workflowInstance: makeOwnedInstance({
          resourceUnreleased: false,
          resourceScope: updatedScope as never,
        }),
      },
      loading: false,
      refetch,
    });
    view.rerender(<WorkflowInstancePage />);
    expect(screen.queryByTestId('workflow-topbar-resource-unreleased')).not.toBeInTheDocument();
    const rerenderedDrawer = screen.getByTestId('workflow-inspector-drawer');
    expect(within(rerenderedDrawer).getByTestId('resource-scope-status-badge')).toHaveTextContent(
      '已释放',
    );
    expect(within(rerenderedDrawer).queryByTestId('resource-scope-unreleased-badge')).not.toBeInTheDocument();
  });

  it('RELEASING 状态短间隔轮询（2000ms），回到终态恢复 5000ms', async () => {
    mockUseQuery.mockReturnValue({
      data: {
        workflowInstance: makeOwnedInstance({
          resourceScope: makeScope({ status: 'RELEASING', canRelease: false }) as never,
        }),
      },
      loading: false,
      refetch: vi.fn(),
    });
    const view = render(<WorkflowInstancePage />);

    const getInstancePollIntervals = () =>
      mockUseQuery.mock.calls
        .filter(([doc]) => {
          const defs = (doc as { definitions?: Array<{ name?: { value?: string } }> }).definitions ?? [];
          return defs[0]?.name?.value === 'GetWorkflowInstance';
        })
        .map(([, options]) => (options as { pollInterval?: number }).pollInterval);

    await waitFor(() => expect(getInstancePollIntervals().at(-1)).toBe(2000));

    mockUseQuery.mockReturnValue({
      data: {
        workflowInstance: makeOwnedInstance({
          resourceUnreleased: false,
          resourceScope: makeScope({
            status: 'RELEASED',
            canRelease: false,
            resourceUnreleased: false,
          }) as never,
        }),
      },
      loading: false,
      refetch: vi.fn(),
    });
    view.rerender(<WorkflowInstancePage />);
    await waitFor(() => expect(getInstancePollIntervals().at(-1)).toBe(5000));
  });

  it('轮询刷新（loading=true 且已有数据）期间实例资源抽屉与资源面板保持渲染', () => {
    mockUseQuery.mockReturnValue({
      data: { workflowInstance: makeOwnedInstance() },
      loading: false,
      refetch: vi.fn(),
    });
    const view = render(<WorkflowInstancePage />);
    fireEvent.click(screen.getByTestId('workflow-inspector-toggle'));
    expect(
      within(screen.getByTestId('workflow-inspector-drawer')).getByTestId('resource-scope-panel'),
    ).toBeInTheDocument();

    mockUseQuery.mockReturnValue({
      data: { workflowInstance: makeOwnedInstance() },
      loading: true,
      refetch: vi.fn(),
    });
    view.rerender(<WorkflowInstancePage />);
    expect(screen.getByTestId('workflow-inspector-drawer')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('workflow-inspector-drawer')).getByTestId('resource-scope-panel'),
    ).toBeInTheDocument();
  });

  it('路由实例 id 变化关闭实例资源抽屉并重置状态', () => {
    mockUseQuery.mockReturnValue({
      data: { workflowInstance: makeOwnedInstance() },
      loading: false,
      refetch: vi.fn(),
    });
    const view = render(<WorkflowInstancePage />);
    fireEvent.click(screen.getByTestId('workflow-inspector-toggle'));
    expect(screen.getByTestId('workflow-inspector-drawer')).toBeInTheDocument();

    paramsRef.current = { id: 'inst-2' };
    view.rerender(<WorkflowInstancePage />);
    expect(screen.queryByTestId('workflow-inspector-drawer')).not.toBeInTheDocument();
  });
});

describe('WorkflowInstancePage 排队中节点联动（T-WFQ-PAGE）', () => {
  const queuedAt = new Date(2026, 11, 23, 8, 30).toISOString();

  function makeQueuedInstance(): WorkflowInstanceData {
    const instance = makeInstance();
    instance.currentNodeNames = [];
    instance.lastNodeName = '代码实现';
    instance.lastNodeStatus = 'QUEUED';
    instance.nodes = [
      {
        ...(instance.nodes[0] as WorkflowNodeData),
        id: 'n1',
        nodeKey: 'implement',
        type: 'AI',
        name: '代码实现',
        status: 'QUEUED',
        queuedAt,
        queuePosition: 2,
        sessionId: null,
        startedAt: null,
        agentConfig: {
          acpServerType: 'opencode',
          modeId: null,
          modelId: 'gpt-4o',
          initNewWorktree: false,
        },
      } as WorkflowNodeData,
    ];
    return instance;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('列表视图：节点树展示排队中排位/进入时间，隐藏编辑/重启入口并联动抽屉', () => {
    localStorage.setItem('workflow-view-mode', 'list');
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeQueuedInstance() }, loading: false });

    render(<WorkflowInstancePage />);

    const card = screen.getByTestId('workflow-list-node-n1');
    expect(card).toHaveAttribute('data-status', 'QUEUED');
    expect(card).toHaveTextContent('排队中 · 第 2 位');
    expect(screen.getByTestId('node-queued-at-n1')).toHaveTextContent('进入排队 12-23 08:30');
    expect(screen.queryByRole('button', { name: '编辑' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重启' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '代码实现 详情' }));
    expect(screen.getByTestId('drawer-queued-summary')).toHaveTextContent(
      '代码实现 · 排队中 · 第 2 位',
    );
    expect(screen.getByTestId('drawer-queued-summary')).toHaveTextContent(queuedAt);
  });

  it('画布视图：排队节点信息透传画布并点击打开抽屉展示排位/时间', () => {
    localStorage.setItem('workflow-view-mode', 'graph');
    mockUseQuery.mockReturnValue({ data: { workflowInstance: makeQueuedInstance() }, loading: false });

    render(<WorkflowInstancePage />);

    expect(screen.getByTestId('workflow-graph-view')).toHaveAttribute('data-queued-node-id', 'n1');
    expect(screen.getByTestId('graph-queued-summary')).toHaveTextContent(
      `代码实现 · 排队中 · 第 2 位 · ${queuedAt}`,
    );

    fireEvent.click(screen.getByText('图表节点'));
    expect(screen.getByTestId('node-detail-drawer')).toHaveTextContent('"nodeId":"n1"');
    expect(screen.getByTestId('drawer-queued-summary')).toHaveTextContent(
      '代码实现 · 排队中 · 第 2 位',
    );
    expect(screen.getByTestId('drawer-queued-summary')).toHaveTextContent(queuedAt);
  });
});
