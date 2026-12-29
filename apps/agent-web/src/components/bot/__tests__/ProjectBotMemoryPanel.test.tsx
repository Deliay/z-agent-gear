import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import ProjectBotMemoryPanel from '../ProjectBotMemoryPanel';
import type { BotData } from '@/graphql/types';

const { mockToast, mockNavigate } = vi.hoisted(() => ({
  mockToast: { success: vi.fn(), error: vi.fn() },
  mockNavigate: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: mockToast }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mockNavigate }));

const queryState: Record<string, { data?: unknown; loading?: boolean; error?: unknown; refetch?: ReturnType<typeof vi.fn> }> = {};
const mutationState: Record<string, { fn: ReturnType<typeof vi.fn>; loading: boolean }> = {};

function docName(doc: unknown): string {
  return (doc as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value ?? 'unknown';
}

vi.mock('@apollo/client/react', () => ({
  useQuery: (doc: unknown) => {
    const state = queryState[docName(doc)] ?? {};
    return {
      data: state.data,
      loading: state.loading ?? false,
      error: state.error,
      refetch: state.refetch ?? vi.fn(),
    };
  },
  useMutation: (doc: unknown) => {
    const state = mutationState[docName(doc)] ?? { fn: vi.fn(), loading: false };
    return [state.fn, { loading: state.loading }];
  },
}));

function bot(overrides: Partial<BotData> = {}): BotData {
  return {
    id: 'bot-p',
    workspaceId: 'ws-1',
    scope: 'PROJECT',
    slug: 'proj-bot',
    name: '项目助手',
    description: null,
    avatar: null,
    soulMarkdown: '你是项目助手',
    runtimeMode: 'CONTROLLER',
    controllerId: 'ctrl-1',
    workingDirectoryId: 'wd-1',
    controllerName: '开发机',
    workingDirectoryName: '主仓库',
    controllerOnline: true,
    soulSyncedAt: '2026-12-24T01:00:00Z',
    memorySyncedAt: '2026-12-24T01:00:00Z',
    defaultHarnessKey: null,
    defaultModelId: null,
    defaultModeId: null,
    enabledToolGroups: ['control_plane'],
    autoDistillMemory: false,
    autoWakeCloudHost: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T00:00:00Z',
    ...overrides,
  };
}

function setup(memoryOverrides: Record<string, unknown> = {}) {
  queryState.GetProjectBotMemory = {
    data: {
      projectBotMemory: {
        botId: 'bot-p',
        contentMarkdown: '旧仓库记忆',
        sha256: 'abc123def456abc123def456',
        syncedAt: '2026-12-24T01:00:00Z',
        isOfflineSnapshot: false,
        notice: null,
        ...memoryOverrides,
      },
    },
    refetch: vi.fn().mockResolvedValue({}),
  };
  mutationState.UpdateProjectBotMemory = {
    fn: vi.fn().mockResolvedValue({
      data: {
        updateProjectBotMemory: {
          botId: 'bot-p',
          contentMarkdown: '新仓库记忆',
          sha256: 'newsha',
          syncedAt: '2026-12-24T02:00:00Z',
          isOfflineSnapshot: false,
          notice: null,
        },
      },
    }),
    loading: false,
  };
  mutationState.UpdateBot = {
    fn: vi.fn().mockResolvedValue({
      data: { updateBot: bot({ soulMarkdown: '新仓库人设' }) },
    }),
    loading: false,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(queryState)) delete queryState[key];
  for (const key of Object.keys(mutationState)) delete mutationState[key];
});

describe('ProjectBotMemoryPanel', () => {
  it('展示 SOUL/MEMORY 内容、同步时间与知识库入口', () => {
    setup();
    render(<ProjectBotMemoryPanel bot={bot()} />);
    expect(screen.getByTestId('project-bot-soul-view')).toHaveTextContent('你是项目助手');
    expect(screen.getByTestId('project-bot-memory-view')).toHaveTextContent('旧仓库记忆');
    expect(screen.getByTestId('project-bot-soul-synced-at')).toBeInTheDocument();
    expect(screen.getByText(/sha256: abc123def456/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('project-bot-open-kb'));
    expect(mockNavigate).toHaveBeenCalledWith(
      '/knowledge-bases/repo:wd-1:zag-bots:proj-bot/SOUL.md',
    );
  });

  it('在线编辑记忆：携带 expectedSha256，成功展示 Git notice 并刷新', async () => {
    setup();
    render(<ProjectBotMemoryPanel bot={bot()} />);
    fireEvent.click(screen.getByTestId('project-bot-edit-memory'));
    fireEvent.change(screen.getByTestId('project-bot-memory-editor'), {
      target: { value: '新仓库记忆' },
    });
    fireEvent.click(screen.getByTestId('project-bot-save-memory'));

    await waitFor(() =>
      expect(mutationState.UpdateProjectBotMemory.fn).toHaveBeenCalledWith({
        variables: {
          botId: 'bot-p',
          contentMarkdown: '新仓库记忆',
          expectedSha256: 'abc123def456abc123def456',
        },
      }),
    );
    expect(await screen.findByTestId('project-bot-notice')).toHaveTextContent(
      '已写入仓库 .zag/bots/proj-bot/MEMORY.md，请视需要自行提交到 Git',
    );
    expect(queryState.GetProjectBotMemory.refetch).toHaveBeenCalled();
  });

  it('sha 冲突提示刷新并保留编辑草稿', async () => {
    setup();
    mutationState.UpdateProjectBotMemory.fn.mockRejectedValue(new Error('MEMORY_VERSION_CONFLICT'));
    render(<ProjectBotMemoryPanel bot={bot()} />);
    fireEvent.click(screen.getByTestId('project-bot-edit-memory'));
    fireEvent.change(screen.getByTestId('project-bot-memory-editor'), {
      target: { value: '未保存草稿' },
    });
    fireEvent.click(screen.getByTestId('project-bot-save-memory'));

    expect(await screen.findByTestId('project-bot-conflict')).toHaveTextContent('记忆文件已被更新');
    expect(screen.getByTestId('project-bot-memory-editor')).toHaveValue('未保存草稿');
    fireEvent.click(screen.getByTestId('project-bot-refresh-button'));
    await waitFor(() => expect(queryState.GetProjectBotMemory.refetch).toHaveBeenCalled());
    expect(screen.getByTestId('project-bot-memory-editor')).toHaveValue('未保存草稿');
  });

  it('离线快照：展示离线横幅并禁用编辑/保存', () => {
    setup({ isOfflineSnapshot: true });
    render(<ProjectBotMemoryPanel bot={bot({ controllerOnline: false })} />);
    expect(screen.getByTestId('project-bot-offline-banner')).toHaveTextContent('控制器离线，展示最近同步内容');
    expect(screen.getByTestId('project-bot-edit-soul')).toBeDisabled();
    expect(screen.getByTestId('project-bot-edit-memory')).toBeDisabled();
    expect(screen.getByText('只读快照')).toBeInTheDocument();
  });

  it('编辑项目 Bot 人设需强提示确认，保存携带 repoWriteAcknowledged=true 并展示 SOUL notice', async () => {
    setup();
    render(<ProjectBotMemoryPanel bot={bot()} />);
    fireEvent.click(screen.getByTestId('project-bot-edit-soul'));
    expect(screen.getByTestId('project-bot-warning')).toBeInTheDocument();
    const save = screen.getByTestId('project-bot-save-soul');
    expect(save).toBeDisabled();

    fireEvent.change(screen.getByTestId('project-bot-soul-editor'), {
      target: { value: '新仓库人设' },
    });
    fireEvent.click(screen.getByTestId('project-bot-ack'));
    expect(save).not.toBeDisabled();
    fireEvent.click(save);

    await waitFor(() =>
      expect(mutationState.UpdateBot.fn).toHaveBeenCalledWith({
        variables: {
          id: 'bot-p',
          input: { soulMarkdown: '新仓库人设', repoWriteAcknowledged: true },
        },
        refetchQueries: expect.any(Array),
      }),
    );
    expect(await screen.findByTestId('project-bot-notice')).toHaveTextContent(
      '已写入仓库 .zag/bots/proj-bot/SOUL.md',
    );
  });

  it('只读态展示只读提示且禁用写操作', () => {
    setup();
    render(<ProjectBotMemoryPanel bot={bot()} readOnly />);
    expect(screen.getByTestId('project-bot-readonly-notice')).toHaveTextContent('只读');
    expect(screen.getByTestId('project-bot-edit-soul')).toBeDisabled();
    expect(screen.getByTestId('project-bot-edit-memory')).toBeDisabled();
  });

  it('保存写入失败映射旧控制器版本错误为升级提示', async () => {
    setup();
    mutationState.UpdateProjectBotMemory.fn.mockRejectedValue(
      new Error('unsupported controller version'),
    );
    render(<ProjectBotMemoryPanel bot={bot()} />);
    fireEvent.click(screen.getByTestId('project-bot-edit-memory'));
    fireEvent.change(screen.getByTestId('project-bot-memory-editor'), {
      target: { value: '新内容' },
    });
    fireEvent.click(screen.getByTestId('project-bot-save-memory'));
    expect(await screen.findByTestId('project-bot-error')).toHaveTextContent(
      '控制器版本过旧，请升级 agent-gear 后重试',
    );
  });

  it('编辑 SOUL 草稿期间后台刷新 bot.soulMarkdown 不覆盖未保存草稿', () => {
    setup();
    const { rerender } = render(<ProjectBotMemoryPanel bot={bot()} />);
    fireEvent.click(screen.getByTestId('project-bot-edit-soul'));
    fireEvent.change(screen.getByTestId('project-bot-soul-editor'), {
      target: { value: '编辑中的新人设草稿' },
    });
    rerender(<ProjectBotMemoryPanel bot={bot({ soulMarkdown: '服务端后台更新人设' })} />);
    expect(screen.getByTestId('project-bot-soul-editor')).toHaveValue('编辑中的新人设草稿');
  });
});
