import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BotData, BotImChannelBindingData, ImBindableAppData } from '@/graphql/types';

const hoisted = vi.hoisted(() => ({
  queryState: {} as Record<string, { data?: unknown; loading?: boolean; error?: unknown; refetch?: ReturnType<typeof vi.fn> }>,
  queryCalls: [] as Array<{ name: string; options: Record<string, unknown> }>,
  mutationState: {} as Record<string, { fn: ReturnType<typeof vi.fn>; loading: boolean }>,
}));

function docName(doc: unknown): string {
  return (
    (doc as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name
      ?.value ?? 'unknown'
  );
}

vi.mock('@apollo/client/react', () => ({
  useQuery: (doc: unknown, options: Record<string, unknown>) => {
    const name = docName(doc);
    hoisted.queryCalls.push({ name, options });
    const state = hoisted.queryState[name] ?? {};
    return {
      data: state.data,
      loading: state.loading ?? false,
      error: state.error,
      refetch: state.refetch ?? vi.fn(),
    };
  },
  useMutation: (doc: unknown) => {
    const state = hoisted.mutationState[docName(doc)] ?? { fn: vi.fn(), loading: false };
    return [state.fn, { loading: state.loading }];
  },
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock('../BotImChannelBindingDialog', () => ({
  default: ({
    open,
    editing,
    readOnly,
    onOpenChange,
  }: {
    open: boolean;
    editing: BotImChannelBindingData | null;
    readOnly?: boolean;
    onOpenChange: (open: boolean) => void;
  }) =>
    open ? (
      <div data-testid="channel-binding-dialog-stub">
        {editing ? editing.id : 'create'}:{String(readOnly)}
        <button type="button" onClick={() => onOpenChange(false)}>
          关闭弹窗
        </button>
      </div>
    ) : null,
}));

import BotImChannelBindingsPanel from '../BotImChannelBindingsPanel';

const bot: BotData = {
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
};

const apps: ImBindableAppData[] = [
  {
    appConnectionId: 'conn-1',
    platform: 'SLACK',
    name: '研发机器人',
    mode: 'EVENTS_API',
    bindMethods: ['LINK_CODE', 'OAUTH'],
  },
];

function binding(overrides: Partial<BotImChannelBindingData> = {}): BotImChannelBindingData {
  return {
    id: 'b-1',
    botId: 'bot-1',
    workspaceId: 'ws-1',
    appConnectionId: 'conn-1',
    platform: 'SLACK',
    appName: '研发机器人',
    routeType: 'GROUP',
    channelId: 'group-1',
    channelName: '研发群',
    enabled: true,
    redactSensitiveContent: true,
    lastMessageAt: '2026-12-25T01:00:00Z',
    createdByUserId: 'u1',
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.queryCalls = [];
  for (const key of Object.keys(hoisted.queryState)) delete hoisted.queryState[key];
  for (const key of Object.keys(hoisted.mutationState)) delete hoisted.mutationState[key];
  hoisted.queryState.GetBotImChannelBindings = {
    data: { botImChannelBindings: [binding()] },
    loading: false,
    refetch: vi.fn(),
  };
  hoisted.queryState.GetImBindableApps = {
    data: { imBindableApps: apps },
    loading: false,
    refetch: vi.fn(),
  };
  hoisted.mutationState.UpdateBotImChannelBinding = {
    fn: vi.fn().mockResolvedValue({ data: { updateBotImChannelBinding: binding({ enabled: false }) } }),
    loading: false,
  };
  hoisted.mutationState.DeleteBotImChannelBinding = {
    fn: vi.fn().mockResolvedValue({ data: { deleteBotImChannelBinding: true } }),
    loading: false,
  };
  hoisted.mutationState.TestBotImChannelBinding = {
    fn: vi.fn().mockResolvedValue({
      data: {
        testBotImChannelBinding: {
          success: true,
          errorCode: null,
          errorMessage: null,
          durationMs: 33,
        },
      },
    }),
    loading: false,
  };
  hoisted.mutationState.CreateBotImChannelBinding = {
    fn: vi.fn().mockResolvedValue({ data: { createBotImChannelBinding: binding({ id: 'b-new' }) } }),
    loading: false,
  };
});

describe('BotImChannelBindingsPanel 绑定 IM 频道标签页', () => {
  it('查询 botImChannelBindings(botId) 与 imBindableApps，展示路由/默认私聊/强制脱敏/最近活动', () => {
    render(<BotImChannelBindingsPanel bot={bot} />);
    expect(screen.getByTestId('bot-im-channel-bindings-panel')).toBeInTheDocument();
    const bindingsCall = hoisted.queryCalls.find((c) => c.name === 'GetBotImChannelBindings');
    expect(bindingsCall?.options.variables).toEqual({ botId: 'bot-1' });
    expect(hoisted.queryCalls.some((c) => c.name === 'GetImBindableApps')).toBe(true);
    expect(screen.getByTestId('bot-im-binding-b-1')).toHaveTextContent('研发机器人');
    expect(screen.getByTestId('bot-im-binding-b-1')).toHaveTextContent('群组');
    expect(screen.getByTestId('bot-im-binding-b-1')).toHaveTextContent('强制脱敏');
    expect(screen.getByTestId('bot-im-binding-b-1')).toHaveTextContent('标识：group-1');
    expect(screen.getByTestId('bot-im-binding-b-1')).toHaveTextContent('最近活动：');
  });

  it('新增/编辑打开表单弹窗（编辑携带原绑定）', () => {
    render(<BotImChannelBindingsPanel bot={bot} />);
    fireEvent.click(screen.getByTestId('bot-im-binding-create'));
    expect(screen.getByTestId('channel-binding-dialog-stub')).toHaveTextContent('create:false');
    fireEvent.click(screen.getByTestId('bot-im-binding-edit-b-1'));
    expect(screen.getByTestId('channel-binding-dialog-stub')).toHaveTextContent('b-1:false');
  });

  it('启停开关调用 updateBotImChannelBinding 并刷新', async () => {
    render(<BotImChannelBindingsPanel bot={bot} />);
    fireEvent.click(screen.getByRole('switch', { name: '启用路由 研发群' }));
    await waitFor(() =>
      expect(hoisted.mutationState.UpdateBotImChannelBinding.fn).toHaveBeenCalledWith({
        variables: { id: 'b-1', input: { enabled: false } },
      }),
    );
    expect(hoisted.queryState.GetBotImChannelBindings.refetch).toHaveBeenCalled();
  });

  it('测试消息成功/失败内联展示脱敏结果并带耗时', async () => {
    render(<BotImChannelBindingsPanel bot={bot} />);
    fireEvent.click(screen.getByTestId('bot-im-binding-test-b-1'));
    const result = await screen.findByTestId('bot-im-binding-test-result-b-1');
    expect(result).toHaveTextContent('测试消息已发送');
    expect(result).toHaveTextContent('（耗时 33ms）');
    expect(result).toHaveAttribute('role', 'status');

    hoisted.mutationState.TestBotImChannelBinding.fn.mockResolvedValueOnce({
      data: {
        testBotImChannelBinding: {
          success: false,
          errorCode: 'IM_CHANNEL_TEST_FAILED',
          errorMessage: '默认私聊路由需当前用户已绑定该平台账号',
          durationMs: 8,
        },
      },
    });
    fireEvent.click(screen.getByTestId('bot-im-binding-test-b-1'));
    await waitFor(() =>
      expect(screen.getByTestId('bot-im-binding-test-result-b-1')).toHaveTextContent(
        '默认私聊路由需当前用户已绑定该平台账号',
      ),
    );
    expect(screen.getByTestId('bot-im-binding-test-result-b-1')).toHaveAttribute('role', 'alert');
  });

  it('删除二次确认后调用 deleteBotImChannelBinding 并刷新', async () => {
    render(<BotImChannelBindingsPanel bot={bot} />);
    fireEvent.click(screen.getByTestId('bot-im-binding-delete-b-1'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('删除 IM 频道绑定？');
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() =>
      expect(hoisted.mutationState.DeleteBotImChannelBinding.fn).toHaveBeenCalledWith({
        variables: { id: 'b-1' },
      }),
    );
    expect(hoisted.queryState.GetBotImChannelBindings.refetch).toHaveBeenCalled();
  });

  it('接入停用/删除后（imBindableApps 不含对应 appConnectionId）展示接入不可用并禁用测试消息', () => {
    hoisted.queryState.GetImBindableApps = {
      data: { imBindableApps: [] },
      loading: false,
      refetch: vi.fn(),
    };
    render(<BotImChannelBindingsPanel bot={bot} />);
    expect(screen.getByTestId('bot-im-binding-unavailable-b-1')).toHaveTextContent('接入不可用');
    expect(screen.getByTestId('bot-im-binding-b-1')).toHaveTextContent(
      '对应 IM 平台接入已停用或删除，此绑定不可用',
    );
    expect(screen.getByTestId('bot-im-binding-test-b-1')).toBeDisabled();
    // 编辑/删除仍可用于清理或调整绑定
    expect(screen.getByTestId('bot-im-binding-edit-b-1')).not.toBeDisabled();
    expect(screen.getByTestId('bot-im-binding-delete-b-1')).not.toBeDisabled();
  });

  it('删除失败（返回 false / 抛错）关闭确认弹窗并在页面可见区展示错误', async () => {
    hoisted.mutationState.DeleteBotImChannelBinding.fn.mockResolvedValueOnce({
      data: { deleteBotImChannelBinding: false },
    });
    const view = render(<BotImChannelBindingsPanel bot={bot} />);
    fireEvent.click(screen.getByTestId('bot-im-binding-delete-b-1'));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(screen.queryByText('删除 IM 频道绑定？')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent('删除频道绑定失败，请稍后重试');
    view.unmount();

    hoisted.mutationState.DeleteBotImChannelBinding.fn.mockRejectedValueOnce(
      new Error('im channel binding not found'),
    );
    render(<BotImChannelBindingsPanel bot={bot} />);
    fireEvent.click(screen.getByTestId('bot-im-binding-delete-b-1'));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(screen.queryByText('删除 IM 频道绑定？')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent('IM 频道绑定不存在或无权访问');
  });

  it('imBindableApps 单查询失败展示独立错误与重试入口，保留绑定列表且不误报可用', async () => {
    const appsRefetch = vi.fn();
    hoisted.queryState.GetImBindableApps = {
      data: undefined,
      loading: false,
      error: new Error('apps down'),
      refetch: appsRefetch,
    };
    render(<BotImChannelBindingsPanel bot={bot} />);
    const appsError = screen.getByTestId('bot-im-apps-error');
    expect(appsError).toHaveTextContent('可绑定平台接入加载失败，请重试。');
    expect(screen.getByTestId('bot-im-binding-b-1')).toBeInTheDocument();
    expect(screen.queryByTestId('bot-im-binding-unavailable-b-1')).toBeNull();
    fireEvent.click(within(appsError).getByRole('button', { name: '重试' }));
    expect(appsRefetch).toHaveBeenCalledTimes(1);
  });

  it('有缓存 appsData 时后台刷新失败仍按缓存标识接入不可用并展示刷新失败提示与重试', () => {
    const appsRefetch = vi.fn();
    hoisted.queryState.GetImBindableApps = {
      data: { imBindableApps: [] },
      loading: false,
      error: new Error('refresh failed'),
      refetch: appsRefetch,
    };
    render(<BotImChannelBindingsPanel bot={bot} />);
    expect(screen.getByTestId('bot-im-binding-unavailable-b-1')).toHaveTextContent('接入不可用');
    expect(screen.getByTestId('bot-im-binding-test-b-1')).toBeDisabled();
    const refreshError = screen.getByTestId('bot-im-apps-refresh-error');
    expect(refreshError).toHaveTextContent('可绑定平台接入刷新失败，已展示缓存数据。');
    fireEvent.click(within(refreshError).getByRole('button', { name: '重试' }));
    expect(appsRefetch).toHaveBeenCalledTimes(1);
  });

  it('只读工作区禁用全部写操作并展示只读胶囊/提示，仍可浏览列表', () => {
    render(<BotImChannelBindingsPanel bot={bot} readOnly />);
    expect(screen.getByTestId('bot-im-bindings-readonly-note')).toBeInTheDocument();
    expect(screen.getByTestId('bot-im-binding-create')).toBeDisabled();
    expect(screen.getByRole('switch', { name: '启用路由 研发群' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByTestId('bot-im-binding-test-b-1')).toBeDisabled();
    expect(screen.getByTestId('bot-im-binding-edit-b-1')).toBeDisabled();
    expect(screen.getByTestId('bot-im-binding-delete-b-1')).toBeDisabled();
  });

  it('展示默认私聊与未脱敏徽标；空态/骨架/错误重试', () => {
    hoisted.queryState.GetBotImChannelBindings = {
      data: {
        botImChannelBindings: [
          binding({
            id: 'b-default',
            routeType: 'DM',
            channelId: '*',
            channelName: null,
            redactSensitiveContent: true,
          }),
          binding({ id: 'b-dm', routeType: 'DM', channelId: 'dm-1', redactSensitiveContent: false }),
        ],
      },
      loading: false,
      refetch: vi.fn(),
    };
    const { rerender } = render(<BotImChannelBindingsPanel bot={bot} />);
    expect(screen.getByTestId('bot-im-binding-b-default')).toHaveTextContent('默认私聊');
    expect(screen.getByTestId('bot-im-binding-b-dm')).toHaveTextContent('未脱敏');

    hoisted.queryState.GetBotImChannelBindings = {
      data: { botImChannelBindings: [] },
      loading: false,
      refetch: vi.fn(),
    };
    rerender(<BotImChannelBindingsPanel bot={bot} />);
    expect(screen.getByTestId('bot-im-bindings-empty')).toBeInTheDocument();

    hoisted.queryState.GetBotImChannelBindings = {
      data: undefined,
      loading: true,
      refetch: vi.fn(),
    };
    rerender(<BotImChannelBindingsPanel bot={bot} />);
    expect(screen.getByTestId('bot-im-bindings-skeleton')).toBeInTheDocument();

    hoisted.queryState.GetBotImChannelBindings = {
      data: undefined,
      loading: false,
      error: new Error('network'),
      refetch: vi.fn(),
    };
    hoisted.queryState.GetImBindableApps = {
      data: undefined,
      loading: false,
      error: new Error('network'),
      refetch: vi.fn(),
    };
    rerender(<BotImChannelBindingsPanel bot={bot} />);
    expect(screen.getByTestId('bot-im-bindings-error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(hoisted.queryState.GetBotImChannelBindings.refetch).toHaveBeenCalled();
  });
});
