import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BotDetailPage from '../BotDetailPage';
import type { BotData } from '@/graphql/types';

const { mockNavigate, mockParams, access, mockToast, mockDelete } = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockParams: { id: 'bot-1' },
  access: { readOnly: false },
  mockToast: { success: vi.fn(), error: vi.fn() },
  mockDelete: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: mockParams.id }),
  useNavigate: () => mockNavigate,
}));
vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => ({ readOnly: access.readOnly }),
}));
vi.mock('sonner', () => ({ toast: mockToast }));
vi.mock('@/components/bot/WorkspaceBotMemoryPanel', () => ({
  default: ({ bot, readOnly }: { bot: BotData; readOnly?: boolean }) => (
    <div data-testid="workspace-memory-stub">{bot.id}:{String(readOnly)}</div>
  ),
}));
vi.mock('@/components/bot/ProjectBotMemoryPanel', () => ({
  default: ({ bot, readOnly }: { bot: BotData; readOnly?: boolean }) => (
    <div data-testid="project-memory-stub">{bot.id}:{String(readOnly)}</div>
  ),
}));
vi.mock('@/components/bot/BotImChannelBindingsPanel', () => ({
  default: ({ bot, readOnly }: { bot: BotData; readOnly?: boolean }) => (
    <div data-testid="im-bindings-stub">{bot.id}:{String(readOnly)}</div>
  ),
}));

const queryState: Record<string, { data?: unknown; loading?: boolean; error?: unknown; refetch?: ReturnType<typeof vi.fn> }> = {};
const mutationState: Record<string, { fn: ReturnType<typeof vi.fn>; loading: boolean }> = {};
function docName(doc: unknown): string {
  return (doc as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value ?? 'unknown';
}
vi.mock('@apollo/client/react', () => ({
  useQuery: (doc: unknown) => {
    const state = queryState[docName(doc)] ?? {};
    return { data: state.data, loading: state.loading ?? false, error: state.error, refetch: state.refetch ?? vi.fn() };
  },
  useMutation: (doc: unknown) => {
    const state = mutationState[docName(doc)] ?? { fn: mockDelete, loading: false };
    return [state.fn, { loading: state.loading }];
  },
}));

function bot(overrides: Partial<BotData> = {}): BotData {
  return {
    id: 'bot-1',
    workspaceId: 'ws-1',
    scope: 'WORKSPACE',
    slug: 'ops-bot',
    name: '运维助手',
    description: '管家',
    avatar: null,
    soulMarkdown: '',
    runtimeMode: 'HOSTED',
    controllerId: null,
    workingDirectoryId: null,
    controllerName: null,
    workingDirectoryName: null,
    controllerOnline: null,
    soulSyncedAt: null,
    memorySyncedAt: null,
    defaultHarnessKey: null,
    defaultModelId: null,
    defaultModeId: null,
    enabledToolGroups: [],
    autoDistillMemory: false,
    autoWakeCloudHost: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockParams.id = 'bot-1';
  access.readOnly = false;
  for (const key of Object.keys(queryState)) delete queryState[key];
  for (const key of Object.keys(mutationState)) delete mutationState[key];
  queryState.GetBot = { data: { bot: bot() }, loading: false, refetch: vi.fn() };
  queryState.GetBotToolGroups = {
    data: {
      botToolGroups: [
        { key: 'control_plane', label: '平台控制面', description: '控制面', defaultEnabled: true, reserved: false },
        { key: 'bot_memory', label: 'Bot 长期记忆', description: '记忆', defaultEnabled: false, reserved: false },
      ],
    },
  };
  queryState.GetModels = {
    data: {
      models: [
        { id: 'model-1', providerId: null, name: 'GPT-4o', isCustom: false, isEnabled: true, sortOrder: 0, scope: 'global', workspaceId: null, createdAt: '', updatedAt: '' },
      ],
    },
  };
  mutationState.DeleteBot = { fn: mockDelete, loading: false };
  mockDelete.mockResolvedValue({ data: { deleteBot: true } });
});

describe('BotDetailPage', () => {
  it('工作区 Bot：展示详情与独立记忆面板，开始对话/编辑跳转', () => {
    queryState.GetBot = {
      data: {
        bot: bot({
          defaultModelId: 'model-1',
          defaultHarnessKey: 'opencode',
          enabledToolGroups: ['control_plane', 'bot_memory'],
          autoDistillMemory: true,
        }),
      },
      loading: false,
      refetch: vi.fn(),
    };
    render(<BotDetailPage />);
    expect(screen.getByTestId('bot-detail-page')).toBeInTheDocument();
    expect(screen.getByTestId('bot-detail-header')).toHaveTextContent('运维助手');
    expect(screen.getByTestId('workspace-memory-stub')).toHaveTextContent('bot-1:false');
    // 配置摘要：工具组名称/数量、默认模型/Harness/自动开关
    expect(screen.getByTestId('bot-config-summary')).toBeInTheDocument();
    expect(screen.getByTestId('bot-tool-group-count')).toHaveTextContent('2');
    expect(screen.getByTestId('bot-tool-group-summary')).toHaveTextContent('平台控制面');
    expect(screen.getByTestId('bot-tool-group-summary')).toHaveTextContent('Bot 长期记忆');
    expect(screen.getByTestId('bot-default-model')).toHaveTextContent('GPT-4o');
    expect(screen.getByTestId('bot-default-harness')).toHaveTextContent('opencode');
    expect(screen.getByTestId('bot-auto-distill-status')).toHaveTextContent('已开启');

    fireEvent.click(screen.getByTestId('bot-start-chat'));
    expect(mockNavigate).toHaveBeenCalledWith('/bots/bot-1/chat');
    fireEvent.click(screen.getByTestId('bot-edit-config'));
    expect(mockNavigate).toHaveBeenCalledWith('/bots/bot-1/edit');
  });

  it('工作区 Bot 删除确认文案清理独立记忆并保留历史会话，确认后删除并返回列表', async () => {
    render(<BotDetailPage />);
    fireEvent.click(screen.getByTestId('bot-delete-button'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('清理其独立记忆与版本历史');
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() =>
      expect(mockDelete).toHaveBeenCalledWith({
        variables: { id: 'bot-1' },
        refetchQueries: expect.any(Array),
      }),
    );
    expect(mockToast.success).toHaveBeenCalledWith('Bot 已删除');
    expect(mockNavigate).toHaveBeenCalledWith('/bots');
  });

  it('项目 Bot：展示项目记忆面板与知识库入口，删除文案明确不删仓库文件', async () => {
    queryState.GetBot = {
      data: {
        bot: bot({
          scope: 'PROJECT',
          runtimeMode: 'CONTROLLER',
          controllerId: 'ctrl-1',
          workingDirectoryId: 'wd-1',
          controllerName: '开发机',
          workingDirectoryName: '主仓库',
          controllerOnline: false,
        }),
      },
      loading: false,
      refetch: vi.fn(),
    };
    render(<BotDetailPage />);
    expect(screen.getByTestId('project-memory-stub')).toHaveTextContent('bot-1:false');
    expect(screen.getByTestId('bot-project-binding')).toHaveTextContent('开发机');
    expect(screen.getByTestId('bot-project-binding')).toHaveTextContent('离线');
    expect(screen.getByTestId('bot-auto-wake-status')).toHaveTextContent('已关闭');
    fireEvent.click(screen.getByTestId('bot-open-knowledge-base'));
    expect(mockNavigate).toHaveBeenCalledWith(
      '/knowledge-bases/repo:wd-1:zag-bots:ops-bot/SOUL.md',
    );

    fireEvent.click(screen.getByTestId('bot-delete-button'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('不会删除仓库 .zag/bots/<slug>/ 文件');
  });

  it('只读态隐藏编辑/删除，项目 Bot 开始对话禁用', () => {
    access.readOnly = true;
    queryState.GetBot = {
      data: { bot: bot({ scope: 'PROJECT', runtimeMode: 'CONTROLLER', controllerId: 'ctrl-1', workingDirectoryId: 'wd-1' }) },
      loading: false,
      refetch: vi.fn(),
    };
    render(<BotDetailPage />);
    expect(screen.getByTestId('bot-detail-readonly-notice')).toBeInTheDocument();
    expect(screen.queryByTestId('bot-edit-config')).toBeNull();
    expect(screen.queryByTestId('bot-delete-button')).toBeNull();
    expect(screen.getByTestId('bot-start-chat')).toBeDisabled();
    expect(screen.getByTestId('project-memory-stub')).toHaveTextContent('bot-1:true');
  });

  it('不存在/不可见展示友好错误页', () => {
    queryState.GetBot = { data: { bot: null }, loading: false, error: new Error('Bot not found') };
    render(<BotDetailPage />);
    expect(screen.getByTestId('bot-detail-unavailable')).toHaveTextContent('Bot 不存在或无权访问');
  });

  it('Bot 记忆与绑定 IM 频道标签页切换，按需懒加载并透传 readOnly', () => {
    access.readOnly = true;
    render(<BotDetailPage />);
    expect(screen.getByTestId('workspace-memory-stub')).toHaveTextContent('bot-1:true');
    expect(screen.queryByTestId('im-bindings-stub')).toBeNull();

    fireEvent.click(screen.getByTestId('bot-detail-tab-im'));
    expect(screen.getByTestId('im-bindings-stub')).toHaveTextContent('bot-1:true');
    expect(screen.queryByTestId('workspace-memory-stub')).toBeNull();

    fireEvent.click(screen.getByTestId('bot-detail-tab-memory'));
    expect(screen.getByTestId('workspace-memory-stub')).toHaveTextContent('bot-1:true');
    expect(screen.queryByTestId('im-bindings-stub')).toBeNull();
  });
});
