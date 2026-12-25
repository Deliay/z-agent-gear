import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import BotChatPage from '../BotChatPage';
import type { BotData, BotSessionSummaryData } from '@/graphql/types';

const { mockNavigate, mockParams, mockOpen, capturedSessionView } = vi.hoisted(() => ({
  mockNavigate: vi.fn(),
  mockParams: { id: 'bot-1' },
  mockOpen: vi.fn(),
  capturedSessionView: { props: null as null | Record<string, unknown> },
}));

vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: mockParams.id }),
  useNavigate: () => mockNavigate,
}));

vi.mock('@/components/session/SessionView', () => ({
  default: (props: Record<string, unknown>) => {
    capturedSessionView.props = props;
    return <div data-testid="session-view-stub">session:{String(props.sessionId)}</div>;
  },
}));

const queryState: Record<string, { data?: unknown; loading?: boolean; error?: unknown; refetch?: ReturnType<typeof vi.fn> }> = {};
function docName(doc: unknown): string {
  return (doc as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name?.value ?? 'unknown';
}
const fallbackRefetch = vi.fn().mockResolvedValue({});
vi.mock('@apollo/client/react', () => ({
  useQuery: (doc: unknown) => {
    const state = queryState[docName(doc)] ?? {};
    return {
      data: state.data,
      loading: state.loading ?? false,
      error: state.error,
      refetch: state.refetch ?? fallbackRefetch,
    };
  },
  useMutation: (doc: unknown) => {
    expect(docName(doc)).toBe('OpenBotSession');
    return [mockOpen, { loading: false }];
  },
}));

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

function session(overrides: Partial<BotSessionSummaryData> = {}): BotSessionSummaryData {
  return {
    id: 'sess-1',
    title: 'Bot 会话',
    status: 'idling',
    runtimeKind: 'HOSTED_TOOL_LOOP',
    botId: 'bot-1',
    controllerId: null,
    controllerName: null,
    acpServerType: null,
    archived: false,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T00:00:00Z',
    endedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockParams.id = 'bot-1';
  capturedSessionView.props = null;
  for (const key of Object.keys(queryState)) delete queryState[key];
  queryState.GetBot = { data: { bot: bot() }, loading: false, refetch: vi.fn().mockResolvedValue({}) };
  mockOpen.mockResolvedValue({
    data: {
      openBotSession: {
        session: session(),
        reused: true,
        errorCode: null,
        errorMessage: null,
      },
    },
  });
});

describe('BotChatPage', () => {
  it('打开 Bot 会话并渲染 SessionView，托管 Bot 发送前不重复打开会话', async () => {
    render(<BotChatPage />);
    expect(await screen.findByTestId('session-view-stub')).toHaveTextContent('session:sess-1');
    await waitFor(() =>
      expect(mockOpen).toHaveBeenCalledWith({ variables: { botId: 'bot-1', forceNew: false } }),
    );
    expect(capturedSessionView.props?.bot).toMatchObject({ id: 'bot-1' });
    const beforeSend = capturedSessionView.props?.onBeforeSend as (id: string) => Promise<string | null>;
    await expect(beforeSend('sess-1')).resolves.toBe('sess-1');
    expect(mockOpen).toHaveBeenCalledTimes(1);
  });

  it('打开失败展示 CONTROLLER_OFFLINE 可读提示并可重试', async () => {
    mockOpen
      .mockResolvedValueOnce({
        data: {
          openBotSession: {
            session: null,
            reused: false,
            errorCode: 'CONTROLLER_OFFLINE',
            errorMessage: null,
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          openBotSession: {
            session: session({ runtimeKind: 'ACP_CONTROLLER' }),
            reused: false,
            errorCode: null,
            errorMessage: null,
          },
        },
      });
    render(<BotChatPage />);
    expect(await screen.findByTestId('bot-chat-error')).toHaveTextContent('控制器离线，请启动控制器后重试');
    expect(screen.queryByTestId('session-view-stub')).toBeNull();
    screen.getByTestId('bot-chat-retry').click();
    expect(await screen.findByTestId('session-view-stub')).toBeInTheDocument();
  });

  it('云电脑自动唤醒中展示唤醒提示，成功后就绪', async () => {
    queryState.GetBot = {
      data: {
        bot: bot({
          scope: 'PROJECT',
          runtimeMode: 'CONTROLLER',
          slug: 'proj-bot',
          controllerId: 'ctrl-1',
          workingDirectoryId: 'wd-1',
          controllerOnline: false,
          autoWakeCloudHost: true,
        }),
      },
      loading: false,
    };
    let resolveOpen: (value: unknown) => void = () => {};
    mockOpen.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOpen = resolve;
      }),
    );
    render(<BotChatPage />);
    expect(await screen.findByTestId('bot-chat-opening')).toHaveTextContent('正在唤醒云电脑…');
    resolveOpen({
      data: {
        openBotSession: {
          session: session({ runtimeKind: 'ACP_CONTROLLER', botId: 'bot-1', controllerId: 'ctrl-1' }),
          reused: false,
          errorCode: null,
          errorMessage: null,
        },
      },
    });
    expect(await screen.findByTestId('session-view-stub')).toBeInTheDocument();
  });

  it('项目/控制器 Bot 发送前调用 openBotSession 校验就绪，失败返回 null 且保留输入', async () => {
    queryState.GetBot = {
      data: {
        bot: bot({
          scope: 'PROJECT',
          runtimeMode: 'CONTROLLER',
          slug: 'proj-bot',
          controllerId: 'ctrl-1',
          workingDirectoryId: 'wd-1',
          controllerOnline: true,
        }),
      },
      loading: false,
    };
    render(<BotChatPage />);
    expect(await screen.findByTestId('session-view-stub')).toBeInTheDocument();
    mockOpen.mockResolvedValueOnce({
      data: {
        openBotSession: {
          session: null,
          reused: false,
          errorCode: 'CONTROLLER_OFFLINE',
          errorMessage: null,
        },
      },
    });
    const beforeSend = capturedSessionView.props?.onBeforeSend as (id: string) => Promise<string | null>;
    await expect(beforeSend('sess-1')).resolves.toBeNull();
    expect(await screen.findByTestId('bot-chat-error')).toHaveTextContent('控制器离线');
    // 发送前检查失败不卸载会话视图（输入草稿保留）
    expect(screen.getByTestId('session-view-stub')).toBeInTheDocument();
  });

  it('新建会话使用 forceNew=true，全局只读错误展示可读提示', async () => {
    render(<BotChatPage />);
    expect(await screen.findByTestId('session-view-stub')).toBeInTheDocument();
    mockOpen.mockResolvedValueOnce({
      data: {
        openBotSession: {
          session: session({ id: 'sess-2' }),
          reused: false,
          errorCode: null,
          errorMessage: null,
        },
      },
    });
    const onNewSession = capturedSessionView.props?.onNewSession as () => void;
    onNewSession();
    await waitFor(() =>
      expect(mockOpen).toHaveBeenLastCalledWith({ variables: { botId: 'bot-1', forceNew: true } }),
    );
    expect(await screen.findByTestId('session-view-stub')).toHaveTextContent('session:sess-2');
    expect(capturedSessionView.props?.mapSendError).toBeTypeOf('function');
  });

  it('只读工作区错误码映射与 Bot 不可见错误页', async () => {
    mockOpen.mockResolvedValueOnce({
      data: {
        openBotSession: {
          session: null,
          reused: false,
          errorCode: 'WORKSPACE_READ_ONLY',
          errorMessage: null,
        },
      },
    });
    const { unmount } = render(<BotChatPage />);
    expect(await screen.findByTestId('bot-chat-error')).toHaveTextContent('只读');
    unmount();

    queryState.GetBot = { data: { bot: null }, loading: false, error: new Error('Bot not found') };
    render(<BotChatPage />);
    expect(screen.getByTestId('bot-chat-unavailable')).toHaveTextContent('Bot 不存在或无权访问');
  });

  it('发送消息触发云电脑唤醒时透传「正在唤醒云电脑…」进度状态', async () => {
    queryState.GetBot = {
      data: {
        bot: bot({
          scope: 'PROJECT',
          runtimeMode: 'CONTROLLER',
          slug: 'proj-bot',
          controllerId: 'ctrl-1',
          workingDirectoryId: 'wd-1',
          controllerOnline: false,
          autoWakeCloudHost: true,
        }),
      },
      loading: false,
    };
    render(<BotChatPage />);
    expect(await screen.findByTestId('session-view-stub')).toBeInTheDocument();
    let resolveOpen: (value: unknown) => void = () => {};
    mockOpen.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOpen = resolve;
      }),
    );
    const beforeSend = capturedSessionView.props?.onBeforeSend as (id: string) => Promise<string | null>;
    const pending = beforeSend('sess-1');
    await waitFor(() => {
      expect(capturedSessionView.props?.sessionPreparing).toBe(true);
      expect(capturedSessionView.props?.sessionPreparingLabel).toBe('正在唤醒云电脑…');
    });
    resolveOpen({
      data: {
        openBotSession: {
          session: session({ runtimeKind: 'ACP_CONTROLLER', controllerId: 'ctrl-1' }),
          reused: false,
          errorCode: null,
          errorMessage: null,
        },
      },
    });
    await expect(pending).resolves.toBe('sess-1');
    await waitFor(() => expect(capturedSessionView.props?.sessionPreparing).toBe(false));
  });

  it('唤醒/打开成功后 refetch Bot 状态：controllerOnline 变为 true，后续发送不再显示唤醒文案', async () => {
    const initialBot = bot({
      scope: 'PROJECT',
      runtimeMode: 'CONTROLLER',
      slug: 'proj-bot',
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
      controllerOnline: false,
      autoWakeCloudHost: true,
    });
    const refreshedBot = { ...initialBot, controllerOnline: true };
    const refetchBot = vi.fn().mockImplementation(async () => {
      queryState.GetBot.data = { bot: refreshedBot };
      return { data: { bot: refreshedBot } };
    });
    queryState.GetBot = { data: { bot: initialBot }, loading: false, refetch: refetchBot };
    mockOpen.mockResolvedValue({
      data: {
        openBotSession: {
          session: session({ runtimeKind: 'ACP_CONTROLLER', controllerId: 'ctrl-1' }),
          reused: false,
          errorCode: null,
          errorMessage: null,
        },
      },
    });
    render(<BotChatPage />);
    expect(await screen.findByTestId('session-view-stub')).toBeInTheDocument();
    await waitFor(() => expect(refetchBot).toHaveBeenCalled());
    await waitFor(() =>
      expect(capturedSessionView.props?.bot).toMatchObject({ controllerOnline: true }),
    );
    expect(capturedSessionView.props?.sessionPreparingLabel).toBe('正在准备 Bot 会话…');

    // 后续发送流程（openBotSession 挂起）展示准备中而非唤醒中
    let resolveOpen: (value: unknown) => void = () => {};
    mockOpen.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOpen = resolve;
      }),
    );
    const beforeSend = capturedSessionView.props?.onBeforeSend as (id: string) => Promise<string | null>;
    const pending = beforeSend('sess-1');
    await waitFor(() => {
      expect(capturedSessionView.props?.sessionPreparing).toBe(true);
      expect(capturedSessionView.props?.sessionPreparingLabel).toBe('正在准备 Bot 会话…');
    });
    expect(capturedSessionView.props?.sessionPreparingLabel).not.toBe('正在唤醒云电脑…');
    resolveOpen({
      data: {
        openBotSession: {
          session: session({ runtimeKind: 'ACP_CONTROLLER', controllerId: 'ctrl-1' }),
          reused: true,
          errorCode: null,
          errorMessage: null,
        },
      },
    });
    await expect(pending).resolves.toBe('sess-1');
  });
});
