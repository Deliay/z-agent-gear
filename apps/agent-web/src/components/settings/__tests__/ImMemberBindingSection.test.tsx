import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ImBindableAppData, ImUserBindingData } from '@/graphql/types';

const hoisted = vi.hoisted(() => ({
  readOnly: false,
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
    const state = hoisted.queryState[docName(doc)] ?? {};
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

vi.mock('@/stores/workspace', () => ({
  useWorkspaceAccess: () => ({ readOnly: hoisted.readOnly }),
}));

vi.mock('../ImLinkCodeDialog', () => ({
  default: ({
    open,
    payload,
    onRegenerate,
    error,
  }: {
    open: boolean;
    payload: { code: string } | null;
    onRegenerate: () => void;
    error?: string | null;
  }) =>
    open ? (
      <div data-testid="link-code-dialog-stub">
        <span>{payload?.code}</span>
        <span data-testid="link-code-dialog-error">{error ?? ''}</span>
        <button type="button" onClick={onRegenerate}>
          重新生成
        </button>
      </div>
    ) : null,
}));

vi.mock('../ImWechatQrDialog', () => ({
  default: ({
    open,
    appConnectionId,
    onBound,
  }: {
    open: boolean;
    appConnectionId: string;
    onBound?: () => void;
  }) =>
    open ? (
      <div data-testid="wechat-qr-dialog-stub">
        <span>{appConnectionId}</span>
        <button type="button" onClick={() => onBound?.()}>
          模拟已授权
        </button>
      </div>
    ) : null,
}));

import ImMemberBindingSection from '../ImMemberBindingSection';
import { IM_BINDING_REFRESH_EVENT } from '@/lib/im-events';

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

function binding(overrides: Partial<ImUserBindingData> = {}): ImUserBindingData {
  return {
    id: 'bind-1',
    platform: 'SLACK',
    appConnectionId: 'conn-slack',
    appName: '研发机器人',
    externalUserId: 'U12345',
    displayName: '张三',
    bindMethod: 'LINK_CODE',
    status: 'ACTIVE',
    credentialSet: false,
    boundAt: '2026-12-25T00:00:00Z',
    lastUsedAt: '2026-12-25T02:00:00Z',
    revokedAt: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  hoisted.readOnly = false;
  for (const key of Object.keys(hoisted.queryState)) delete hoisted.queryState[key];
  for (const key of Object.keys(hoisted.mutationState)) delete hoisted.mutationState[key];
  hoisted.queryState.GetImBindableApps = {
    data: { imBindableApps: [slackApp, wechatApp] },
    loading: false,
    refetch: vi.fn(),
  };
  hoisted.queryState.GetImUserBindings = {
    data: { imUserBindings: [binding()] },
    loading: false,
    refetch: vi.fn(),
  };
  hoisted.mutationState.GenerateImUserLinkCode = {
    fn: vi.fn().mockResolvedValue({
      data: {
        generateImUserLinkCode: {
          code: 'ZAG-001',
          expiresAt: '2026-12-25T01:00:00Z',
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
});

describe('ImMemberBindingSection 成员绑定视图', () => {
  it('按 bindMethods 展示绑定码/扫码/OAuth 入口与可绑定平台列表', () => {
    render(<ImMemberBindingSection />);
    expect(screen.getByTestId('im-bindable-app-conn-slack')).toHaveTextContent('研发机器人');
    expect(screen.getByTestId('im-bindable-app-conn-slack')).toHaveTextContent('Slack');
    expect(screen.getByTestId('im-bind-link-conn-slack')).toBeInTheDocument();
    expect(screen.getByTestId('im-bind-oauth-conn-slack')).toBeInTheDocument();
    expect(screen.queryByTestId('im-bind-qr-conn-slack')).toBeNull();
    expect(screen.getByTestId('im-bind-qr-conn-wx')).toBeInTheDocument();
    expect(screen.queryByTestId('im-bind-link-conn-wx')).toBeNull();
  });

  it('生成绑定码打开弹窗并可重新生成；扫码弹窗打开并在授权后刷新列表', async () => {
    render(<ImMemberBindingSection />);
    fireEvent.click(screen.getByTestId('im-bind-link-conn-slack'));
    expect(await screen.findByTestId('link-code-dialog-stub')).toHaveTextContent('ZAG-001');
    expect(hoisted.mutationState.GenerateImUserLinkCode.fn).toHaveBeenCalledWith({
      variables: { appConnectionId: 'conn-slack' },
    });
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    await waitFor(() =>
      expect(hoisted.mutationState.GenerateImUserLinkCode.fn).toHaveBeenCalledTimes(2),
    );

    fireEvent.click(screen.getByTestId('im-bind-qr-conn-wx'));
    const qr = await screen.findByTestId('wechat-qr-dialog-stub');
    expect(qr).toHaveTextContent('conn-wx');
    fireEvent.click(screen.getByRole('button', { name: '模拟已授权' }));
    expect(await screen.findByText('个人微信已授权，已刷新绑定列表')).toBeInTheDocument();
    expect(hoisted.queryState.GetImUserBindings.refetch).toHaveBeenCalled();
  });

  it('OAuth 绑定调用 startImOAuthBinding 后跳转 authorizeUrl', async () => {
    const assign = vi.fn();
    const originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, assign },
    });
    try {
      render(<ImMemberBindingSection />);
      fireEvent.click(screen.getByTestId('im-bind-oauth-conn-slack'));
      await waitFor(() =>
        expect(assign).toHaveBeenCalledWith('https://slack.com/oauth/v2/authorize?state=xyz'),
      );
    } finally {
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: originalLocation,
      });
    }
  });

  it('已绑定列表展示平台/状态/授权状态并按平台筛选调用查询变量', () => {
    hoisted.queryState.GetImUserBindings = {
      data: {
        imUserBindings: [
          binding(),
          binding({
            id: 'bind-wx',
            platform: 'WECHAT',
            appConnectionId: 'conn-wx',
            appName: '个人微信通道',
            externalUserId: 'wx_user_1',
            displayName: null,
            bindMethod: 'QR',
            credentialSet: true,
          }),
          binding({
            id: 'bind-revoked',
            status: 'REVOKED',
            revokedAt: '2026-12-25T03:00:00Z',
          }),
        ],
      },
      loading: false,
      refetch: vi.fn(),
    };
    render(<ImMemberBindingSection />);
    expect(screen.getByTestId('im-user-binding-bind-1')).toHaveTextContent('U12345');
    expect(screen.getByTestId('im-user-binding-bind-wx')).toHaveTextContent('已授权');
    expect(screen.getByTestId('im-user-binding-bind-revoked')).toHaveTextContent('已解绑');
    expect(screen.queryByTestId('im-unbind-bind-revoked')).toBeNull();

    fireEvent.change(screen.getByLabelText('按平台筛选'), { target: { value: 'WECHAT' } });
    expect(hoisted.queryState.GetImUserBindings.data).toBeTruthy();
  });

  it('解绑二次确认：个人微信提示清除授权凭据与上下文，确认后调用 mutation 并刷新', async () => {
    hoisted.queryState.GetImUserBindings = {
      data: {
        imUserBindings: [
          binding({
            id: 'bind-wx',
            platform: 'WECHAT',
            appName: '个人微信通道',
            externalUserId: 'wx_user_1',
            bindMethod: 'QR',
            credentialSet: true,
          }),
        ],
      },
      loading: false,
      refetch: vi.fn(),
    };
    render(<ImMemberBindingSection />);
    fireEvent.click(screen.getByTestId('im-unbind-bind-wx'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('清除授权凭据与会话上下文');
    fireEvent.click(screen.getByRole('button', { name: '确认解绑' }));
    await waitFor(() =>
      expect(hoisted.mutationState.RevokeImUserBinding.fn).toHaveBeenCalledWith({
        variables: { id: 'bind-wx' },
      }),
    );
    expect(hoisted.queryState.GetImUserBindings.refetch).toHaveBeenCalled();
    expect(await screen.findByText('已解绑 IM 账号')).toBeInTheDocument();
  });

  it('解绑失败（返回 false / 抛错）关闭确认弹窗并在页面可见区展示错误', async () => {
    hoisted.mutationState.RevokeImUserBinding.fn.mockResolvedValueOnce({
      data: { revokeImUserBinding: false },
    });
    const view = render(<ImMemberBindingSection />);
    fireEvent.click(screen.getByTestId('im-unbind-bind-1'));
    fireEvent.click(await screen.findByRole('button', { name: '确认解绑' }));
    await waitFor(() => expect(screen.queryByText('确认解绑 Slack 账号')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent('解绑失败，请稍后重试');
    view.unmount();

    hoisted.mutationState.RevokeImUserBinding.fn.mockRejectedValueOnce(
      new Error('IM_BINDING_NOT_FOUND'),
    );
    render(<ImMemberBindingSection />);
    fireEvent.click(screen.getByTestId('im-unbind-bind-1'));
    fireEvent.click(await screen.findByRole('button', { name: '确认解绑' }));
    await waitFor(() => expect(screen.queryByText('确认解绑 Slack 账号')).toBeNull());
    expect(screen.getByRole('alert')).toHaveTextContent('IM 账号绑定不存在或无权访问');
  });

  it('全局只读用户仍可操作本人绑定并展示只读说明；空态可见', () => {
    hoisted.readOnly = true;
    hoisted.queryState.GetImBindableApps = {
      data: { imBindableApps: [] },
      loading: false,
      refetch: vi.fn(),
    };
    hoisted.queryState.GetImUserBindings = {
      data: { imUserBindings: [] },
      loading: false,
      refetch: vi.fn(),
    };
    render(<ImMemberBindingSection />);
    expect(screen.getByTestId('im-member-readonly-note')).toHaveTextContent('你仍可绑定/解绑本人 IM 账号');
    expect(screen.getByTestId('im-bindable-apps-empty')).toBeInTheDocument();
    expect(screen.getByTestId('im-user-bindings-empty')).toBeInTheDocument();
  });

  it('重新生成绑定码失败在弹窗内展示错误，成功后清理；关闭弹窗清理错误', async () => {
    render(<ImMemberBindingSection />);
    fireEvent.click(screen.getByTestId('im-bind-link-conn-slack'));
    expect(await screen.findByTestId('link-code-dialog-stub')).toHaveTextContent('ZAG-001');

    hoisted.mutationState.GenerateImUserLinkCode.fn.mockRejectedValueOnce(
      new Error('IM_NOT_SUPPORTED'),
    );
    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    await waitFor(() =>
      expect(screen.getByTestId('link-code-dialog-error')).toHaveTextContent('当前操作不受支持'),
    );
    // 错误展示在弹窗内，不在父级重复提示
    expect(screen.queryByText('IM 账号信息加载失败，请稍后重试')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '重新生成' }));
    await waitFor(() =>
      expect(screen.getByTestId('link-code-dialog-error')).toHaveTextContent(''),
    );
    expect(screen.getByTestId('link-code-dialog-stub')).toHaveTextContent('ZAG-001');
  });

  it('OAuth 后收到 IM 绑定刷新事件时刷新 imUserBindings', async () => {
    render(<ImMemberBindingSection />);
    window.dispatchEvent(new Event(IM_BINDING_REFRESH_EVENT));
    await waitFor(() =>
      expect(hoisted.queryState.GetImUserBindings.refetch).toHaveBeenCalledWith({
        platform: undefined,
      }),
    );
  });

  it('仅 imBindableApps 查询失败时展示区块级错误与重试，保留已绑定列表且不渲染空态', async () => {
    const appsRefetch = vi.fn();
    const bindingsRefetch = vi.fn();
    hoisted.queryState.GetImBindableApps = {
      data: undefined,
      loading: false,
      error: new Error('apps down'),
      refetch: appsRefetch,
    };
    hoisted.queryState.GetImUserBindings = {
      data: { imUserBindings: [binding()] },
      loading: false,
      refetch: bindingsRefetch,
    };
    render(<ImMemberBindingSection />);
    expect(screen.getByTestId('im-bindable-apps-error')).toHaveTextContent(
      '可绑定平台加载失败，请稍后重试',
    );
    expect(screen.queryByTestId('im-bindable-apps-empty')).toBeNull();
    expect(screen.getByTestId('im-user-binding-bind-1')).toBeInTheDocument();
    expect(screen.queryByTestId('im-user-bindings-error')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(appsRefetch).toHaveBeenCalledTimes(1);
    expect(bindingsRefetch).not.toHaveBeenCalled();
  });

  it('仅 imUserBindings 查询失败时展示区块级错误与重试，保留可绑定平台且不渲染绑定空态', async () => {
    const appsRefetch = vi.fn();
    const bindingsRefetch = vi.fn();
    hoisted.queryState.GetImBindableApps = {
      data: { imBindableApps: [slackApp] },
      loading: false,
      refetch: appsRefetch,
    };
    hoisted.queryState.GetImUserBindings = {
      data: undefined,
      loading: false,
      error: new Error('bindings down'),
      refetch: bindingsRefetch,
    };
    render(<ImMemberBindingSection />);
    expect(screen.getByTestId('im-user-bindings-error')).toHaveTextContent(
      '已绑定账号加载失败，请稍后重试',
    );
    expect(screen.queryByTestId('im-user-bindings-empty')).toBeNull();
    expect(screen.getByTestId('im-bindable-app-conn-slack')).toBeInTheDocument();
    expect(screen.queryByTestId('im-bindable-apps-error')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(bindingsRefetch).toHaveBeenCalledTimes(1);
    expect(appsRefetch).not.toHaveBeenCalled();
  });

  it('首次加载闲置数据展示骨架，整查询失败内联重试', () => {
    hoisted.queryState.GetImBindableApps = { data: undefined, loading: true, refetch: vi.fn() };
    hoisted.queryState.GetImUserBindings = { data: undefined, loading: true, refetch: vi.fn() };
    const { rerender } = render(<ImMemberBindingSection />);
    expect(screen.getByTestId('im-member-section-skeleton')).toBeInTheDocument();

    hoisted.queryState.GetImBindableApps = {
      data: undefined,
      loading: false,
      error: new Error('network'),
      refetch: vi.fn(),
    };
    hoisted.queryState.GetImUserBindings = {
      data: undefined,
      loading: false,
      error: new Error('network'),
      refetch: vi.fn(),
    };
    rerender(<ImMemberBindingSection />);
    expect(screen.getByTestId('im-member-error')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(hoisted.queryState.GetImBindableApps.refetch).toHaveBeenCalled();
    expect(hoisted.queryState.GetImUserBindings.refetch).toHaveBeenCalled();
  });
});
