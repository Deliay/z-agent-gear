import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ImAppConnectionData, ImBindableAppData, ImUserBindingData } from '@/graphql/types';

const hoisted = vi.hoisted(() => ({
  access: { isAdmin: true, readOnly: false },
  queryDocs: [] as string[],
  queryState: {} as Record<string, { data?: unknown; loading?: boolean; error?: unknown; refetch?: ReturnType<typeof vi.fn> }>,
  mutationState: {} as Record<string, { fn: ReturnType<typeof vi.fn>; loading: boolean }>,
}));

function docName(doc: unknown): string {
  return (
    (doc as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name
      ?.value ?? 'unknown'
  );
}

vi.mock('@apollo/client/react', () => ({
  useQuery: (doc: unknown) => {
    const name = docName(doc);
    hoisted.queryDocs.push(name);
    const state = hoisted.queryState[name] ?? {};
    return {
      data: state.data,
      loading: state.loading ?? false,
      error: state.error,
      refetch: state.refetch ?? vi.fn(),
    };
  },
  useMutation: (doc: unknown) => {
    const state = hoisted.mutationState[docName(doc)] ?? {
      fn: vi.fn(),
      loading: false,
    };
    return [state.fn, { loading: state.loading }];
  },
}));

vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => hoisted.access,
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import ImIntegrationSection from '../ImIntegrationSection';

function connection(overrides: Partial<ImAppConnectionData> = {}): ImAppConnectionData {
  return {
    id: 'conn-1',
    platform: 'SLACK',
    name: '研发机器人',
    mode: 'EVENTS_API',
    enabled: true,
    publicConfig: { clientId: 'client-1' },
    configuredCredentials: ['botToken', 'signingSecret'],
    callbackEndpoints: [
      { purpose: 'EVENTS', url: 'https://example.com/api/im/conn-1/slack/events' },
      { purpose: 'INTERACTIONS', url: 'https://example.com/api/im/conn-1/slack/interactions' },
    ],
    status: 'CONNECTED',
    lastEventAt: '2026-12-25T01:02:03Z',
    lastErrorCode: null,
    healthUpdatedAt: '2026-12-25T01:02:03Z',
    createdByUserId: 'u1',
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    ...overrides,
  };
}

const slackApp: ImBindableAppData = {
  appConnectionId: 'conn-slack',
  platform: 'SLACK',
  name: '研发机器人',
  mode: 'EVENTS_API',
  bindMethods: ['LINK_CODE', 'OAUTH'],
};

const wechatApp: ImBindableAppData = {
  appConnectionId: 'conn-wx',
  platform: 'WECHAT',
  name: '个人微信通道',
  mode: 'ILINK_POLLING',
  bindMethods: ['QR'],
};

const userBinding: ImUserBindingData = {
  id: 'bind-1',
  platform: 'WECHAT',
  appConnectionId: 'conn-wx',
  appName: '个人微信通道',
  externalUserId: 'wx_user_1',
  displayName: '个人开发者',
  bindMethod: 'QR',
  status: 'ACTIVE',
  credentialSet: true,
  boundAt: '2026-12-25T00:00:00Z',
  lastUsedAt: '2026-12-25T01:00:00Z',
  revokedAt: null,
};

const writeText = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.access = { isAdmin: true, readOnly: false };
  hoisted.queryDocs = [];
  for (const key of Object.keys(hoisted.queryState)) delete hoisted.queryState[key];
  for (const key of Object.keys(hoisted.mutationState)) delete hoisted.mutationState[key];
  hoisted.queryState.GetImAppConnections = {
    data: { imAppConnections: [connection()] },
    loading: false,
    refetch: vi.fn(),
  };
  hoisted.mutationState.UpdateImAppConnection = {
    fn: vi.fn().mockResolvedValue({ data: { updateImAppConnection: connection() } }),
    loading: false,
  };
  hoisted.mutationState.DeleteImAppConnection = {
    fn: vi.fn().mockResolvedValue({ data: { deleteImAppConnection: true } }),
    loading: false,
  };
  hoisted.mutationState.TestImAppConnection = {
    fn: vi.fn().mockResolvedValue({
      data: {
        testImAppConnection: {
          success: true,
          errorCode: null,
          errorMessage: null,
          durationMs: 42,
        },
      },
    }),
    loading: false,
  };
  hoisted.mutationState.CreateImAppConnection = { fn: vi.fn(), loading: false };
  hoisted.queryState.GetImBindableApps = {
    data: { imBindableApps: [slackApp, wechatApp] },
    loading: false,
    refetch: vi.fn(),
  };
  hoisted.queryState.GetImUserBindings = {
    data: { imUserBindings: [userBinding] },
    loading: false,
    refetch: vi.fn(),
  };
  hoisted.mutationState.GenerateImUserLinkCode = {
    fn: vi.fn().mockResolvedValue({
      data: {
        generateImUserLinkCode: {
          code: 'ZAG-001',
          expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
          instruction: '在对应 IM 机器人私聊中发送 /zag link ZAG-001',
          platform: 'SLACK',
          appConnectionId: 'conn-slack',
        },
      },
    }),
    loading: false,
  };
  hoisted.mutationState.RevokeImUserBinding = {
    fn: vi.fn().mockResolvedValue({ data: { revokeImUserBinding: true } }),
    loading: false,
  };
  hoisted.mutationState.StartImOAuthBinding = {
    fn: vi.fn().mockResolvedValue({
      data: {
        startImOAuthBinding: {
          authorizeUrl: 'https://slack.com/oauth/v2/authorize?state=xyz',
          expiresAt: '2026-12-25T01:00:00Z',
        },
      },
    }),
    loading: false,
  };
  hoisted.mutationState.StartWechatQrAuth = {
    fn: vi.fn().mockResolvedValue({
      data: {
        startWechatQrAuth: {
          qrId: 'qr-1',
          status: 'EXPIRED',
          qrContent: null,
          qrImageDataUrl: null,
          expiresAt: '2026-12-25T01:00:00Z',
          errorCode: 'IM_QR_AUTH_EXPIRED',
        },
      },
    }),
    loading: false,
  };
  hoisted.queryState.GetWechatQrAuthSession = {
    data: { wechatQrAuthSession: null },
    loading: false,
    refetch: vi.fn(),
  };
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
});

describe('ImIntegrationSection 管理员/成员视图', () => {
  it('管理员默认进入接入配置页签，同时提供「我的 IM 账号」入口且按页签渲染', () => {
    render(<ImIntegrationSection />);
    expect(screen.getByTestId('im-integration-section')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '接入配置' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '我的 IM 账号' })).toHaveAttribute(
      'aria-selected',
      'false',
    );
    expect(screen.getByTestId('im-connection-card-conn-1')).toBeInTheDocument();
    expect(screen.getByTestId('im-connection-status-conn-1')).toHaveTextContent('已连接');
    expect(screen.getByTestId('im-configured-credentials-conn-1')).toHaveTextContent('botToken 已配置');
    expect(screen.getByTestId('im-configured-credentials-conn-1')).toHaveTextContent('signingSecret 已配置');
    expect(screen.getByText('https://example.com/api/im/conn-1/slack/events')).toBeInTheDocument();
    const card = screen.getByTestId('im-connection-card-conn-1');
    expect(within(card).getByText('Slack')).toBeInTheDocument();
    expect(within(card).getByText('Events API')).toBeInTheDocument();
    expect(hoisted.queryDocs).toContain('GetImAppConnections');

    fireEvent.click(screen.getByRole('tab', { name: '我的 IM 账号' }));
    expect(screen.getByRole('tab', { name: '我的 IM 账号' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByTestId('im-member-binding-section')).toBeInTheDocument();
    expect(hoisted.queryDocs).toContain('GetImBindableApps');
    expect(hoisted.queryDocs).toContain('GetImUserBindings');
    expect(screen.queryByTestId('im-connection-card-conn-1')).toBeNull();
  });

  it('管理员/个人租户 admin 可在「我的 IM 账号」页签完成绑定码、扫码与解绑操作', async () => {
    render(<ImIntegrationSection />);
    fireEvent.click(screen.getByRole('tab', { name: '我的 IM 账号' }));

    expect(screen.getByTestId('im-bindable-app-conn-slack')).toBeInTheDocument();
    expect(screen.getByTestId('im-bindable-app-conn-wx')).toBeInTheDocument();
    expect(screen.getByTestId('im-user-binding-bind-1')).toHaveTextContent('个人微信通道');

    fireEvent.click(screen.getByTestId('im-bind-link-conn-slack'));
    expect(await screen.findByTestId('im-link-code-dialog')).toHaveTextContent('ZAG-001');
    expect(hoisted.mutationState.GenerateImUserLinkCode.fn).toHaveBeenCalledWith({
      variables: { appConnectionId: 'conn-slack' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: '关闭' })[0]);
    await waitFor(() => expect(screen.queryByTestId('im-link-code-dialog')).toBeNull());

    fireEvent.click(screen.getByTestId('im-bind-qr-conn-wx'));
    expect(await screen.findByTestId('im-wechat-qr-dialog')).toBeInTheDocument();
    expect(hoisted.mutationState.StartWechatQrAuth.fn).toHaveBeenCalledWith({
      variables: { appConnectionId: 'conn-wx' },
    });
    fireEvent.click(screen.getAllByRole('button', { name: '关闭' })[0]);
    await waitFor(() => expect(screen.queryByTestId('im-wechat-qr-dialog')).toBeNull());

    fireEvent.click(screen.getByTestId('im-unbind-bind-1'));
    fireEvent.click(await screen.findByRole('button', { name: '确认解绑' }));
    await waitFor(() =>
      expect(hoisted.mutationState.RevokeImUserBinding.fn).toHaveBeenCalledWith({
        variables: { id: 'bind-1' },
      }),
    );
    expect(await screen.findByText('已解绑 IM 账号')).toBeInTheDocument();
  });

  it('普通成员仅展示成员绑定区块，不出现管理员页签且不查询管理员配置列表', () => {
    hoisted.access = { isAdmin: false, readOnly: false };
    render(<ImIntegrationSection />);
    expect(screen.getByTestId('im-member-binding-section')).toBeInTheDocument();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(hoisted.queryDocs).not.toContain('GetImAppConnections');
  });

  it('回调地址一键复制调用剪贴板并提示结果', async () => {
    render(<ImIntegrationSection />);
    fireEvent.click(screen.getByTestId('im-callback-copy-conn-1-EVENTS'));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        'https://example.com/api/im/conn-1/slack/events',
      ),
    );
    expect(await screen.findByText('已复制事件回调地址')).toBeInTheDocument();
  });

  it('连通测试结果内联展示成功/耗时；失败映射脱敏中文', async () => {
    render(<ImIntegrationSection />);
    fireEvent.click(screen.getByTestId('im-test-conn-1'));
    const result = await screen.findByTestId('im-test-result-conn-1');
    expect(result).toHaveTextContent('连通性测试成功');
    expect(result).toHaveTextContent('（耗时 42ms）');
    expect(result).toHaveAttribute('role', 'status');

    hoisted.mutationState.TestImAppConnection.fn.mockResolvedValueOnce({
      data: {
        testImAppConnection: {
          success: false,
          errorCode: 'IM_CONNECTIVITY_TEST_FAILED',
          errorMessage: null,
          durationMs: 17,
        },
      },
    });
    fireEvent.click(screen.getByTestId('im-test-conn-1'));
    await waitFor(() =>
      expect(screen.getByTestId('im-test-result-conn-1')).toHaveTextContent(
        '连通性测试失败，请检查接入配置',
      ),
    );
    expect(screen.getByTestId('im-test-result-conn-1')).toHaveAttribute('role', 'alert');
  });

  it('启停开关调用 updateImAppConnection 并刷新列表', async () => {
    render(<ImIntegrationSection />);
    fireEvent.click(screen.getByRole('switch', { name: '启用 研发机器人' }));
    await waitFor(() =>
      expect(hoisted.mutationState.UpdateImAppConnection.fn).toHaveBeenCalledWith({
        variables: { id: 'conn-1', input: { enabled: false } },
      }),
    );
    expect(hoisted.queryState.GetImAppConnections.refetch).toHaveBeenCalled();
  });

  it('删除接入二次确认后调用 mutation 并刷新', async () => {
    render(<ImIntegrationSection />);
    fireEvent.click(screen.getByTestId('im-delete-conn-1'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('删除 IM 接入「研发机器人」？');
    fireEvent.click(screen.getByRole('button', { name: '确认删除' }));
    await waitFor(() =>
      expect(hoisted.mutationState.DeleteImAppConnection.fn).toHaveBeenCalledWith({
        variables: { id: 'conn-1' },
      }),
    );
    expect(hoisted.queryState.GetImAppConnections.refetch).toHaveBeenCalled();
  });

  it('删除接入失败（返回 false / 抛错）关闭确认弹窗并在页面可见区展示错误', async () => {
    hoisted.mutationState.DeleteImAppConnection.fn.mockResolvedValueOnce({
      data: { deleteImAppConnection: false },
    });
    const view = render(<ImIntegrationSection />);
    fireEvent.click(screen.getByTestId('im-delete-conn-1'));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(screen.queryByText('删除 IM 接入「研发机器人」？')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent('删除 IM 接入失败，请稍后重试');
    view.unmount();

    hoisted.mutationState.DeleteImAppConnection.fn.mockRejectedValueOnce(
      new Error('Im connection not found'),
    );
    render(<ImIntegrationSection />);
    fireEvent.click(screen.getByTestId('im-delete-conn-1'));
    fireEvent.click(await screen.findByRole('button', { name: '确认删除' }));
    await waitFor(() => expect(screen.queryByText('删除 IM 接入「研发机器人」？')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent('IM 接入不存在或无权访问');
  });

  it('首次加载且无数据展示骨架，失败展示内联重试', () => {
    hoisted.queryState.GetImAppConnections = {
      data: undefined,
      loading: true,
      refetch: vi.fn(),
    };
    const { rerender } = render(<ImIntegrationSection />);
    expect(screen.getByTestId('im-integration-skeleton')).toBeInTheDocument();

    hoisted.queryState.GetImAppConnections = {
      data: undefined,
      loading: false,
      error: new Error('network down'),
      refetch: vi.fn(),
    };
    rerender(<ImIntegrationSection />);
    expect(screen.getByTestId('im-integration-error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(hoisted.queryState.GetImAppConnections.refetch).toHaveBeenCalled();
  });

  it('列表卡片如实展示历史 QQ 接入的 botSecret 已配置徽标且不暴露明文', () => {
    hoisted.queryState.GetImAppConnections = {
      data: {
        imAppConnections: [
          connection({
            id: 'conn-qq-legacy',
            platform: 'QQ',
            mode: 'WEBHOOK',
            name: '历史 QQ 机器人',
            publicConfig: { appId: '10240001' },
            configuredCredentials: ['botSecret'],
            callbackEndpoints: [
              { purpose: 'EVENTS', url: 'https://example.com/api/im/conn-qq-legacy/qq/events' },
            ],
          }),
          connection({
            id: 'conn-qq-both',
            platform: 'QQ',
            mode: 'WEBSOCKET',
            name: '历史 QQ 双键机器人',
            publicConfig: { appId: '10240002' },
            configuredCredentials: ['appSecret', 'botSecret'],
            callbackEndpoints: [],
          }),
        ],
      },
      loading: false,
      refetch: vi.fn(),
    };
    render(<ImIntegrationSection />);
    const legacy = screen.getByTestId('im-configured-credentials-conn-qq-legacy');
    expect(legacy).toHaveTextContent('botSecret 已配置');
    expect(legacy).not.toHaveTextContent('appSecret 已配置');
    const both = screen.getByTestId('im-configured-credentials-conn-qq-both');
    expect(both).toHaveTextContent('appSecret 已配置');
    expect(both).toHaveTextContent('botSecret 已配置');
    expect(screen.queryByTestId('im-credential-configured-botSecret')).toBeNull();
  });

  it('空列表展示空态与新建入口；个人微信无凭据展示说明', () => {
    hoisted.queryState.GetImAppConnections = {
      data: { imAppConnections: [] },
      loading: false,
      refetch: vi.fn(),
    };
    const { rerender } = render(<ImIntegrationSection />);
    expect(screen.getByTestId('im-connections-empty')).toBeInTheDocument();
    expect(screen.getByTestId('im-create-connection')).toBeInTheDocument();

    hoisted.queryState.GetImAppConnections = {
      data: {
        imAppConnections: [
          connection({
            platform: 'WECHAT',
            mode: 'ILINK_POLLING',
            name: '个人微信通道',
            configuredCredentials: [],
            callbackEndpoints: [],
          }),
        ],
      },
      loading: false,
      refetch: vi.fn(),
    };
    rerender(<ImIntegrationSection />);
    expect(screen.getByText(/个人微信接入无需租户凭据/)).toBeInTheDocument();
    expect(screen.getByText(/无需配置回调地址/)).toBeInTheDocument();
  });
});
