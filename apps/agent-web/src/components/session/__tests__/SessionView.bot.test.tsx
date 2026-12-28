import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import SessionView from '../SessionView';
import { GET_SESSION, GET_CONTROLLERS, GET_MODELS } from '../../../graphql/queries';
import { GET_BOT, GET_PROJECT_BOT_MEMORY } from '../../../graphql/bot';
import { GET_SESSION_REVIEWS } from '../../../graphql/preview';
import type { BotData, SessionData } from '../../../graphql/types';
import { destroyPreviewStore, getPreviewStore } from '../../../stores/preview';
import { toast } from 'sonner';

const mockUseQuery = vi.fn();
const mockMutation = vi.fn();
const headerProps: { value: Record<string, unknown> | null } = { value: null };
const inputProps: { value: Record<string, unknown> | null } = { value: null };
const previewProps: { value: Record<string, unknown> | null } = { value: null };

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
  useMutation: () => [mockMutation, { loading: false }],
  useApolloClient: () => ({
    query: vi.fn().mockResolvedValue({ data: { session: null } }),
    cache: { updateQuery: vi.fn(), evict: vi.fn() },
  }),
}));

vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => ({ readOnly: false }),
}));

vi.mock('../SessionHeader', () => ({
  default: (props: Record<string, unknown>) => {
    headerProps.value = props;
    return (
      <div data-testid="session-header-stub">
        {(props.botHeader as React.ReactNode) ?? null}
        <span data-testid="hosted-flag">{String(props.hosted)}</span>
      </div>
    );
  },
}));

vi.mock('../MessageList', () => ({ default: () => <div data-testid="message-list-stub" /> }));
vi.mock('../InputBox', () => ({
  default: (props: Record<string, unknown>) => {
    inputProps.value = props;
    return (
      <button
        type="button"
        data-testid="input-send-stub"
        onClick={() => {
          void (props.onSend as (parts: unknown[]) => Promise<boolean>)([
            { id: 'p1', type: 'text', text: '你好' },
          ]);
        }}
      >
        发送
      </button>
    );
  },
}));
vi.mock('../preview/PreviewPane', () => ({
  PreviewPane: (props: Record<string, unknown>) => {
    previewProps.value = props;
    return <div data-testid="preview-stub" />;
  },
  PreviewTabContent: (props: Record<string, unknown>) => {
    previewProps.value = props;
    return <div data-testid="preview-stub" data-tab-kind={(props as { tab?: { kind?: string } }).tab?.kind} />;
  },
}));
vi.mock('../QueuedPromptBar', () => ({ default: () => null }));
vi.mock('../QueuedPromptEditDialog', () => ({ default: () => null }));
vi.mock('../ResumeConfirmDialog', () => ({ default: () => null }));
vi.mock('../RevertConfirmDialog', () => ({ default: () => null }));
vi.mock('../HandoffSessionDialog', () => ({ default: () => null }));
vi.mock('../ReviewRecordsDialog', () => ({ default: () => null }));
vi.mock('../SubagentDrilldownPanel', () => ({ default: () => null }));
vi.mock('../PendingElicitationBanner', () => ({ PendingElicitationBanner: () => null }));
vi.mock('../HarnessLoginNudge', () => ({ default: () => null }));
vi.mock('../preview/ReviewNudgeBar', () => ({
  ReviewNudgeBar: ({ onView }: { onView: () => void }) => (
    <button type="button" data-testid="review-nudge-view" onClick={onView}>
      查看评审
    </button>
  ),
}));
vi.mock('../preview/MobileReviewView', () => ({ MobileReviewView: () => null }));
vi.mock('@/hooks/useSessionTerminals', () => ({
  useSessionTerminals: () => ({
    terminals: {},
    getBuffer: () => undefined,
    canceling: {},
    cancelErrors: {},
    applyTerminalUpdate: vi.fn(),
    applyTerminalOutput: vi.fn(),
    cancelTerminal: vi.fn(),
    refreshTerminals: vi.fn(),
  }),
}));
vi.mock('@/hooks/useLiveFileTracking', () => ({ useLiveFileTracking: vi.fn() }));
vi.mock('@/hooks/useAgentCapabilities', () => ({
  useAgentCapabilities: () => ({
    features: [],
    hasSnapshot: false,
    status: () => 'partial',
    detail: () => null,
    isBlocked: () => false,
  }),
}));
vi.mock('@/hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('@/hooks/useUrlSearch', () => ({ useUrlSearch: () => '' }));
vi.mock('@/hooks/useCommandState', () => ({ useCommandState: () => ({ commands: [] }) }));
vi.mock('@/lib/user-event-bus', () => ({ subscribeUserEvent: () => () => {} }));

class MockEventSource {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor(_url: string) {}
}
vi.stubGlobal('EventSource', MockEventSource);

function bot(overrides: Partial<BotData> = {}): BotData {
  return {
    id: 'bot-1',
    workspaceId: 'ws-1',
    scope: 'WORKSPACE',
    slug: 'ops-bot',
    name: '运维助手',
    description: null,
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

function session(overrides: Partial<SessionData> = {}): SessionData {
  return {
    id: 'sess-bot',
    userId: 'user-1',
    controllerId: null,
    controllerName: null,
    acpServerType: null,
    runtimeKind: 'HOSTED_TOOL_LOOP',
    botId: 'bot-1',
    status: 'idling',
    title: 'Bot 会话',
    externalSessionId: null,
    cwd: null,
    worktreePath: null,
    worktreeBranch: null,
    archived: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T00:00:00Z',
    endedAt: null,
    ...overrides,
  };
}

function setupQueries(sessionValue: SessionData = session(), botValue: BotData = bot()) {
  const reviewsData = {
    sessionReviews: [
      {
        id: 'rev-1',
        sessionId: sessionValue.id,
        files: ['src/a.ts'],
        status: 'PENDING' as const,
        fileReviews: null,
        comment: null,
        cancelReason: null,
        createdAt: '2026-12-24T00:00:00Z',
        resolvedAt: null,
      },
    ],
  };
  mockUseQuery.mockImplementation((query: unknown, options?: { skip?: boolean; variables?: Record<string, unknown> }) => {
    if (options?.skip) return { data: undefined, loading: false };
    if (query === GET_SESSION) return { data: { session: sessionValue }, loading: false };
    if (query === GET_BOT) return { data: { bot: botValue }, loading: false };
    if (query === GET_CONTROLLERS) return { data: { controllers: [] }, loading: false };
    if (query === GET_MODELS) {
      return {
        data: {
          models: [
            {
              id: 'model-1',
              providerId: null,
              name: 'GPT-4o',
              isCustom: false,
              isEnabled: true,
              sortOrder: 0,
              scope: 'global',
              workspaceId: null,
              createdAt: '2026-01-01T00:00:00Z',
              updatedAt: '2026-01-01T00:00:00Z',
            },
          ],
        },
        loading: false,
      };
    }
    if (query === GET_PROJECT_BOT_MEMORY) {
      return {
        data: {
          projectBotMemory: {
            botId: 'bot-1',
            contentMarkdown: '在线记忆内容',
            sha256: 'sha-online',
            syncedAt: '2026-12-25T00:00:00Z',
            isOfflineSnapshot: false,
            notice: null,
          },
        },
        loading: false,
      };
    }
    if (query === GET_SESSION_REVIEWS) {
      return { data: reviewsData, loading: false };
    }
    return { data: null, loading: false };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  headerProps.value = null;
  inputProps.value = null;
  previewProps.value = null;
  mockMutation.mockResolvedValue({ data: {} });
});

describe('SessionView Bot 对话集成', () => {
  it('托管会话渲染 Bot 顶栏，隐藏控制器专属入口并保留模型/停止/队列/审批/评审/语音输入能力', () => {
    setupQueries();
    render(<SessionView sessionId="sess-bot" />);

    expect(screen.getByTestId('bot-session-controls')).toHaveTextContent('运维助手');
    expect(screen.getByTestId('bot-session-controls')).toHaveTextContent('服务端托管');
    expect(screen.getByTestId('hosted-flag')).toHaveTextContent('true');
    const props = headerProps.value!;
    expect(props.onFork).toBeUndefined();
    expect(props.onHandoff).toBeUndefined();
    expect(props.onOpenTerminal).toBeUndefined();
    expect(props.onOpenGitChanges).toBeUndefined();
    expect(props.gitChanges).toBeNull();
    expect(props.splitMode).toBe('chat');
    expect(props.onContinue).toBeUndefined();

    const input = inputProps.value!;
    expect(input.onSend).toBeTypeOf('function');
    expect(input.onStop).toBeTypeOf('function');
    expect(input.onEnqueue).toBeTypeOf('function');
    expect(input.onSteer).toBeTypeOf('function');
    expect(input.modes).toEqual([]);
    expect(input.onSetMode).toBeUndefined();
    expect(input.onSetModel).toBeUndefined();
    expect(input.availableCommands).toEqual([]);
    expect(input.configOptions).toEqual([]);
    expect(input.onSetConfigOption).toBeUndefined();
  });

  it('发送前钩子返回目标会话 id 时向该会话发送；返回 null 时中止并保留输入', async () => {
    setupQueries();
    const onBeforeSend = vi.fn().mockResolvedValueOnce('sess-new').mockResolvedValueOnce(null);
    render(<SessionView sessionId="sess-bot" onBeforeSend={onBeforeSend} />);

    fireEvent.click(screen.getByTestId('input-send-stub'));
    await waitFor(() =>
      expect(mockMutation).toHaveBeenCalledWith({
        variables: {
          sessionId: 'sess-new',
          content: '你好',
          type: 'text',
          parts: [{ type: 'text', text: '你好' }],
        },
      }),
    );
    mockMutation.mockClear();

    fireEvent.click(screen.getByTestId('input-send-stub'));
    await waitFor(() => expect(onBeforeSend).toHaveBeenCalledTimes(2));
    expect(mockMutation).not.toHaveBeenCalled();
  });

  it('发送失败使用 mapSendError 映射 Bot 域错误码并保留输入', async () => {
    setupQueries();
    mockMutation.mockRejectedValue(new Error('CONTROLLER_OFFLINE'));
    render(
      <SessionView
        sessionId="sess-bot"
        mapSendError={() => '控制器离线，请启动控制器后重试'}
      />,
    );
    fireEvent.click(screen.getByTestId('input-send-stub'));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('控制器离线，请启动控制器后重试'),
    );
  });

  it('普通 ACP 会话保持控制器入口（回归）', () => {
    setupQueries(session({
      controllerId: 'ctrl-1',
      controllerName: '开发机',
      acpServerType: 'opencode',
      runtimeKind: 'ACP_CONTROLLER',
      botId: null,
    }), bot());
    render(<SessionView sessionId="sess-bot" />);
    expect(screen.queryByTestId('bot-session-controls')).toBeNull();
    const props = headerProps.value!;
    expect(props.onFork).toBeTypeOf('function');
    expect(props.onHandoff).toBeTypeOf('function');
    expect(props.onOpenTerminal).toBeTypeOf('function');
    expect(props.hosted).toBe(false);
  });

  it('托管会话桌面端评审入口可用：点击引导条后展开预览列并保持 Review 可见（hosted 过滤非评审标签）', () => {
    setupQueries();
    render(<SessionView sessionId="sess-bot" />);
    // 初始 chat 态预览列隐藏
    const column = screen.getByTestId('session-preview-column');
    expect(column.className).toContain('hidden');

    fireEvent.click(screen.getByTestId('review-nudge-view'));
    expect(headerProps.value?.splitMode).not.toBe('chat');
    const expandedColumn = screen.getByTestId('session-preview-column');
    expect(expandedColumn.className).not.toContain('hidden');
    expect(expandedColumn).toHaveAttribute('data-collapsed', 'false');
    expect(previewProps.value?.hosted).toBe(true);
    expect(previewProps.value?.gitStatus).toBeNull();
    expect(previewProps.value?.terminalAccess).toBeUndefined();
    expect(previewProps.value?.onNewTerminal).toBeUndefined();
  });

  it('桌面托管会话 Workbench 仅渲染 Review 标签（文件/Git/终端不挂载，预设控件隐藏）', async () => {
    setupQueries();
    destroyPreviewStore('sess-bot');
    const store = getPreviewStore('sess-bot');
    store.openGit();
    store.openFile({ filePath: 'secret.ts', pinned: true });
    store.openTerminal('secret-pty');
    store.openReview('review-1');
    render(<SessionView sessionId="sess-bot" />);
    fireEvent.click(screen.getByTestId('review-nudge-view'));
    await waitFor(() => expect(screen.getAllByTestId('preview-stub').length).toBeGreaterThan(0));
    const stubs = screen.getAllByTestId('preview-stub');
    expect(stubs.every((stub) => stub.getAttribute('data-tab-kind') === 'review')).toBe(true);
    expect(screen.getByTestId('session-preview-column')).toHaveAttribute('data-collapsed', 'false');
    expect(screen.queryByTestId('workbench-presets')).toBeNull();
  });

  it('托管会话通过 Bot 默认模型真实数据流展示模型徽标', () => {
    setupQueries(session(), bot({ defaultModelId: 'model-1' }));
    render(<SessionView sessionId="sess-bot" />);
    expect(headerProps.value?.modelLabel).toBe('GPT-4o');
    expect(mockUseQuery).toHaveBeenCalledWith(
      GET_MODELS,
      expect.objectContaining({ skip: false }),
    );
  });

  it('发送前唤醒/准备进度展示在 SessionView 提示条与 Bot 顶栏', () => {
    setupQueries();
    const { rerender } = render(
      <SessionView
        sessionId="sess-bot"
        sessionPreparing
        sessionPreparingLabel="正在唤醒云电脑…"
      />,
    );
    expect(screen.getByTestId('bot-session-preparing')).toHaveTextContent('正在唤醒云电脑…');
    expect(screen.getByTestId('bot-controls-preparing')).toHaveTextContent('正在唤醒云电脑…');

    rerender(<SessionView sessionId="sess-bot" />);
    expect(screen.queryByTestId('bot-session-preparing')).toBeNull();
  });

  it('项目 Bot 控制器上线后：顶栏解除离线、沉淀可用、记忆抽屉展示在线内容非离线快照', async () => {
    const offlineProjectBot = bot({
      scope: 'PROJECT',
      runtimeMode: 'CONTROLLER',
      slug: 'proj-bot',
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      controllerName: '开发机',
      workingDirectoryName: '主仓库',
      controllerOnline: false,
      autoWakeCloudHost: true,
    });
    const onlineProjectBot = { ...offlineProjectBot, controllerOnline: true };
    setupQueries(session({ runtimeKind: 'ACP_CONTROLLER', controllerId: 'ctrl-1', botId: 'bot-1' }), offlineProjectBot);
    const { rerender } = render(
      <SessionView sessionId="sess-bot" bot={offlineProjectBot} />,
    );
    expect(screen.getByTestId('bot-distill-button')).toBeDisabled();
    expect(screen.getByTestId('bot-binding-details')).toHaveTextContent('控制器离线');

    rerender(<SessionView sessionId="sess-bot" bot={onlineProjectBot} />);
    expect(screen.getByTestId('bot-distill-button')).not.toBeDisabled();
    expect(screen.getByTestId('bot-binding-details')).toHaveTextContent('控制器在线');
    expect(screen.getByTestId('bot-binding-details')).not.toHaveTextContent('控制器离线');

    fireEvent.click(screen.getByTestId('bot-memory-button'));
    expect(await screen.findByTestId('project-bot-memory-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('project-bot-offline-banner')).toBeNull();
    expect(screen.getByTestId('project-bot-edit-memory')).not.toBeDisabled();
    expect(screen.getByTestId('project-bot-edit-soul')).not.toBeDisabled();
  });
});
