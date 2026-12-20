import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import {
  GET_WORKING_DIRECTORIES,
} from '@/graphql/queries';
import {
  GET_CONFIGURED_WORKFLOWS,
  REPO_WORKFLOW_TEMPLATES,
} from '@/graphql/workflow';

const h = vi.hoisted(() => ({
  useQuery: vi.fn(),
  home: vi.fn(),
  useMutation: vi.fn(),
  deleteConfigured: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => h.useQuery(...args),
  useMutation: (...args: unknown[]) => h.useMutation(...args),
}));

vi.mock('../../workflow/ConfigureRepoWorkflowDialog', () => ({
  default: ({ open, template }: { open: boolean; template: { fileName: string } | null }) =>
    open ? <div data-testid="stub-configure-dialog">{template?.fileName}</div> : null,
}));

vi.mock('../../workflow/ConfigureWorkflowDialog', () => ({
  default: ({
    open,
    editing,
    onOpenChange,
    onSaved,
  }: {
    open: boolean;
    editing: { id: string; name: string } | null;
    onOpenChange: (open: boolean) => void;
    onSaved?: () => void;
  }) =>
    open ? (
      <div data-testid="stub-edit-workflow-dialog">
        <span>
          {editing?.id}:{editing?.name}
        </span>
        <button type="button" onClick={() => onSaved?.()}>
          触发编辑保存完成
        </button>
        <button type="button" onClick={() => onOpenChange(false)}>
          关闭编辑弹窗
        </button>
      </div>
    ) : null,
}));

vi.mock('@/stores/homeOverview', () => ({
  useHomeOverview: () => h.home(),
}));

import RepoWorkflowSection from '../RepoWorkflowSection';

const workspaces = [
  {
    id: 'ws-default',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    name: 'project',
    path: '/home/worker/workspace/project',
    isEnabled: true,
    createdAt: '',
    updatedAt: '',
  },
  {
    id: 'ws-other',
    userId: 'user-1',
    controllerId: 'ctrl-1',
    name: 'other',
    path: '/home/worker/other',
    isEnabled: true,
    createdAt: '',
    updatedAt: '',
  },
];

const validTemplate = {
  fileName: 'dev.json',
  name: '开发流程',
  description: null,
  nodeCount: 2,
  valid: true,
  errors: [],
  nodes: [],
};

const invalidTemplate = {
  fileName: 'broken.json',
  name: null,
  description: null,
  nodeCount: null,
  valid: false,
  errors: ['不是合法的 JSON 文件'],
  nodes: [],
};

function setupQueries(overrides: {
  templates?: unknown[];
  configured?: unknown[];
  templatesLoading?: boolean;
  refetchTemplates?: ReturnType<typeof vi.fn>;
  workspaceList?: Array<Record<string, unknown>>;
} = {}) {
  const refetchTemplates = overrides.refetchTemplates ?? vi.fn();
  const refetchHome = vi.fn();
  const workspaceList = overrides.workspaceList ?? workspaces;
  h.home.mockReturnValue({
    data: {
      configuredWorkflows: (overrides.configured ?? []).map((workflow) => ({
        controllerId: 'ctrl-1',
        ...(workflow as Record<string, unknown>),
      })),
    },
    loading: false,
    refetch: refetchHome,
  });
  h.useQuery.mockImplementation((query: unknown) => {
    if (query === GET_WORKING_DIRECTORIES) {
      return { data: { workingDirectories: workspaceList }, loading: false, refetch: vi.fn() };
    }
    if (query === REPO_WORKFLOW_TEMPLATES) {
      return {
        data: { repoWorkflowTemplates: overrides.templates ?? [] },
        loading: overrides.templatesLoading ?? false,
        refetch: refetchTemplates,
      };
    }
    if (query === GET_CONFIGURED_WORKFLOWS) {
      return { data: { configuredWorkflows: overrides.configured ?? [] }, loading: false, refetch: vi.fn() };
    }
    return { data: null, loading: false, refetch: vi.fn() };
  });
  h.useMutation.mockReturnValue([h.deleteConfigured]);
  return { refetchTemplates, refetchHome };
}

const baseProps = {
  controllerId: 'ctrl-1',
  controllerVersion: '2.18.0',
  cloudHost: { status: 'RUNNING', deletedAt: null, defaultWorkingDirectory: '/home/worker/workspace/project' },
};

beforeEach(() => {
  vi.clearAllMocks();
  h.deleteConfigured.mockResolvedValue({ data: { deleteConfiguredWorkflow: true } });
});

describe('RepoWorkflowSection 模板列表（T-RW-WEB1）', () => {
  it('合法模板可配置；不合法项灰色并展示原因', () => {
    setupQueries({ templates: [validTemplate, invalidTemplate] });

    render(<RepoWorkflowSection {...baseProps} />);

    expect(screen.getByText('开发流程')).toBeInTheDocument();
    expect(screen.getByText('dev.json')).toBeInTheDocument();
    expect(screen.getByText('2 个节点')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '配置' })).toBeInTheDocument();

    expect(screen.getByTestId('repo-template-broken.json')).toHaveTextContent('broken.json');
    expect(screen.getByText('不是合法的 JSON 文件')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '配置' })).toHaveLength(1);
  });

  it('无模板展示空态文案', () => {
    setupQueries({ templates: [] });
    render(<RepoWorkflowSection {...baseProps} />);
    expect(screen.getByText('未检测到项目工作流模板')).toBeInTheDocument();
  });
});

describe('RepoWorkflowSection 状态与版本（T-RW-WEB2）', () => {
  it('非 RUNNING 整区块只读提示', () => {
    setupQueries();
    render(
      <RepoWorkflowSection
        {...baseProps}
        cloudHost={{ ...baseProps.cloudHost, status: 'STOPPED' }}
      />,
    );
    expect(screen.getByText('云容器运行中才可检测与配置')).toBeInTheDocument();
  });

  it('控制器版本不足提示升级', () => {
    setupQueries();
    render(<RepoWorkflowSection {...baseProps} controllerVersion="2.17.0" />);
    expect(screen.getByText('升级云容器工作组件后可检测项目模板')).toBeInTheDocument();
  });

  it('T-LRW-WEB4 云容器 soft-delete（cloudHost=null）仍按云类型展示，不误判为本地', () => {
    setupQueries();
    render(
      <RepoWorkflowSection
        controllerId="ctrl-1"
        controllerType="cloud"
        controllerVersion="2.18.0"
        controllerStatus="online"
        cloudHost={null}
      />,
    );
    expect(screen.getByText('云容器运行中才可检测与配置')).toBeInTheDocument();
    expect(screen.queryByText('本地控制器在线才可检测与配置')).toBeNull();
  });

  it('T-LRW-WEB4b 本地类型（cloudHost=null）展示本地在线/升级文案', () => {
    setupQueries();
    render(
      <RepoWorkflowSection
        controllerId="ctrl-1"
        controllerType="local"
        controllerVersion="2.17.0"
        controllerStatus="online"
        cloudHost={null}
      />,
    );
    expect(screen.getByText('升级本地控制器 agent-gear 后可检测项目模板')).toBeInTheDocument();
  });
});

describe('RepoWorkflowSection 操作（T-RW-WEB3 / T-RW-WEB8）', () => {
  it('「重新检测」触发 refetch；「配置」打开弹窗并以模板预填', () => {
    const { refetchTemplates } = setupQueries({ templates: [validTemplate] });

    render(<RepoWorkflowSection {...baseProps} />);
    fireEvent.click(screen.getByRole('button', { name: '重新检测' }));
    expect(refetchTemplates).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '配置' }));
    expect(screen.getByTestId('stub-configure-dialog')).toHaveTextContent('dev.json');
  });

  it('已配置列表仅展示 REPO 来源并展示来源路径；删除调用 mutation', async () => {
    setupQueries({
      templates: [],
      configured: [
        {
          id: 'repo-1',
          name: '项目开发流',
          controllerId: 'ctrl-1',
          sourceTemplateId: null,
          sourceTemplateVersion: null,
          sourceKind: 'REPO',
          sourceRepoPath: '.zag/workflow/templates/dev.json',
          sourceWorkingDirectoryId: 'ws-default',
          preferredIsolationMode: 'SUB_WORKER_PREFERRED',
          nodes: [],
          createdBy: 'HUMAN',
          createdAt: '',
          updatedAt: '',
        },
        {
          id: 'platform-1',
          name: '平台流',
          controllerId: 'ctrl-1',
          sourceTemplateId: null,
          sourceTemplateVersion: null,
          sourceKind: 'PLATFORM',
          sourceRepoPath: null,
          sourceWorkingDirectoryId: null,
          nodes: [],
          createdBy: 'HUMAN',
          createdAt: '',
          updatedAt: '',
        },
      ],
    });
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    render(<RepoWorkflowSection {...baseProps} />);

    expect(screen.getByText('项目开发流')).toBeInTheDocument();
    expect(screen.getByText('.zag/workflow/templates/dev.json')).toBeInTheDocument();
    expect(screen.queryByText('平台流')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    await waitFor(() => {
      expect(h.deleteConfigured).toHaveBeenCalledWith(
        expect.objectContaining({ variables: { id: 'repo-1' } }),
      );
    });
  });

  it('已配置项目条目展示优先执行模式并提供编辑入口，保存后刷新列表并通知父级', async () => {
    const { refetchHome } = setupQueries({
      templates: [],
      configured: [
        {
          id: 'repo-1',
          name: '项目开发流',
          controllerId: 'ctrl-1',
          sourceTemplateId: null,
          sourceTemplateVersion: null,
          sourceKind: 'REPO',
          sourceRepoPath: '.zag/workflow/templates/dev.json',
          sourceWorkingDirectoryId: 'ws-default',
          preferredIsolationMode: 'SUB_WORKER_PREFERRED',
          nodes: [],
          createdBy: 'HUMAN',
          createdAt: '',
          updatedAt: '',
        },
        {
          id: 'repo-2',
          name: '共享项目流',
          controllerId: 'ctrl-1',
          sourceTemplateId: null,
          sourceTemplateVersion: null,
          sourceKind: 'REPO',
          sourceRepoPath: '.zag/workflow/templates/shared.json',
          sourceWorkingDirectoryId: 'ws-default',
          preferredIsolationMode: 'SHARED',
          nodes: [],
          createdBy: 'HUMAN',
          createdAt: '',
          updatedAt: '',
        },
      ],
    });
    const onChanged = vi.fn();

    render(<RepoWorkflowSection {...baseProps} onChanged={onChanged} />);

    const row1 = screen.getByTestId('repo-configured-repo-1');
    expect(within(row1).getByText('子工作隔离模式优先')).toBeInTheDocument();
    expect(within(row1).getByRole('button', { name: '编辑' })).toBeInTheDocument();
    expect(within(row1).getByRole('button', { name: '删除' })).toBeInTheDocument();

    const row2 = screen.getByTestId('repo-configured-repo-2');
    expect(within(row2).getByText('普通共享模式')).toBeInTheDocument();

    fireEvent.click(within(row1).getByRole('button', { name: '编辑' }));
    expect(screen.getByTestId('stub-edit-workflow-dialog')).toHaveTextContent('repo-1:项目开发流');

    fireEvent.click(screen.getByRole('button', { name: '触发编辑保存完成' }));
    expect(refetchHome).toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '关闭编辑弹窗' }));
    expect(screen.queryByTestId('stub-edit-workflow-dialog')).not.toBeInTheDocument();
  });
});

describe('RepoWorkflowSection 本地控制器（T-LRW-WEB3）', () => {
  it('本地在线 + 版本支持：可检测；默认选中第一个启用工作区', () => {
    setupQueries({ templates: [validTemplate] });

    render(
      <RepoWorkflowSection
        controllerId="ctrl-1"
        controllerVersion="2.18.0"
        controllerStatus="online"
        cloudHost={null}
      />,
    );

    const select = screen.getByLabelText('工作目录') as HTMLSelectElement;
    expect(select.value).toBe('ws-default');
    expect(screen.getByText('开发流程')).toBeInTheDocument();
  });

  it('本地离线 → 「本地控制器在线才可检测与配置」；版本不足 → 升级提示', () => {
    setupQueries({ templates: [] });

    const { unmount } = render(
      <RepoWorkflowSection
        controllerId="ctrl-1"
        controllerVersion="2.18.0"
        controllerStatus="offline"
        cloudHost={null}
      />,
    );
    expect(screen.getByText('本地控制器在线才可检测与配置')).toBeInTheDocument();
    unmount();

    render(
      <RepoWorkflowSection
        controllerId="ctrl-1"
        controllerVersion="2.17.0"
        controllerStatus="online"
        cloudHost={null}
      />,
    );
    expect(
      screen.getByText('升级本地控制器 agent-gear 后可检测项目模板'),
    ).toBeInTheDocument();
  });

  it('T-LRW-WEB3b 本地首个工作区被停用 → 默认选中第一个启用工作区并跳过停用项', () => {
    setupQueries({
      templates: [validTemplate],
      workspaceList: [
        { ...workspaces[0], isEnabled: false },
        workspaces[1],
      ],
    });

    render(
      <RepoWorkflowSection
        controllerId="ctrl-1"
        controllerVersion="2.18.0"
        controllerStatus="online"
        cloudHost={null}
      />,
    );

    const select = screen.getByLabelText('工作目录') as HTMLSelectElement;
    expect([...select.options].map((option) => option.value)).toEqual(['ws-other']);
    expect(select.value).toBe('ws-other');
  });
});
