import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import type {
  ImAppConnectionData,
  ImBindableAppData,
  ImUserBindingData,
} from '@/graphql/types';

const hoisted = vi.hoisted(() => ({
  queryState: {} as Record<string, { data?: unknown; loading?: boolean; error?: unknown }>,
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
      refetch: vi.fn(),
    };
  },
  useMutation: (doc: unknown) => {
    const state = hoisted.mutationState[docName(doc)] ?? { fn: vi.fn(), loading: false };
    return [state.fn, { loading: state.loading }];
  },
}));

import type {
  WorkspaceData,
  TenantMembershipData,
} from '@/graphql/types';
import {
  resetWorkspaceStore,
  syncWorkspaceContext,
} from '@/stores/workspace';

import ImIntegrationSection from '../ImIntegrationSection';
import ImMemberBindingSection from '../ImMemberBindingSection';
import ImLinkCodeDialog from '../ImLinkCodeDialog';
import ImWechatQrDialog from '../ImWechatQrDialog';
import ImAppConnectionDialog from '../ImAppConnectionDialog';

function workspaceForAdmin(): WorkspaceData {
  return {
    id: 'ws-1',
    name: '团队工作区',
    type: 'normal',
    tenant: { id: 'tenant-1', name: '测试租户', type: 'team', memberCount: 2 },
    memberCount: 2,
    myRole: 'admin',
    readOnly: false,
    createdAt: '2026-12-25T00:00:00Z',
  };
}

function setupWorkspace(admin: boolean, tenantType: 'team' | 'personal' = 'team'): void {
  resetWorkspaceStore();
  const workspace: WorkspaceData = {
    ...workspaceForAdmin(),
    tenant: { id: 'tenant-1', name: '测试租户', type: tenantType, memberCount: 2 },
    myRole: admin ? 'admin' : 'developer',
    readOnly: !admin,
    type: admin ? 'normal' : 'global',
  };
  const tenants: TenantMembershipData[] = [
    {
      tenant: { id: 'tenant-1', name: '测试租户', type: tenantType, memberCount: 2 },
      role: admin ? 'admin' : 'developer',
    },
  ];
  syncWorkspaceContext({ workspaces: [workspace], tenants, userId: 'u1' });
}

const LONG_URL = `https://public.example.com/api/im/conn-long/slack/events?token=${'x'.repeat(120)}/${'segment-without-spaces'.repeat(6)}`;
const LONG_NAME = `超长接入名称-${'研发群机器人'.repeat(10)}`;

const connection: ImAppConnectionData = {
  id: 'conn-long',
  platform: 'SLACK',
  name: LONG_NAME,
  mode: 'EVENTS_API',
  enabled: true,
  publicConfig: { clientId: 'client-long' },
  configuredCredentials: ['botToken', 'signingSecret'],
  callbackEndpoints: [
    { purpose: 'EVENTS', url: LONG_URL },
    { purpose: 'INTERACTIONS', url: `${LONG_URL}/interactions` },
  ],
  status: 'CONNECTED',
  lastEventAt: '2026-12-25T01:02:03Z',
  lastErrorCode: 'IM_SIGNATURE_INVALID_RATE_LIMIT_EXCEEDED_LONG_REASON_CODE_WITHOUT_BREAK',
  healthUpdatedAt: '2026-12-25T01:02:03Z',
  createdByUserId: 'u1',
  createdAt: '2026-12-25T00:00:00Z',
  updatedAt: '2026-12-25T00:00:00Z',
};

const app: ImBindableAppData = {
  appConnectionId: 'conn-long',
  platform: 'SLACK',
  name: LONG_NAME,
  mode: 'EVENTS_API',
  bindMethods: ['LINK_CODE', 'OAUTH'],
};

const userBinding: ImUserBindingData = {
  id: 'bind-long',
  platform: 'SLACK',
  appConnectionId: 'conn-long',
  appName: LONG_NAME,
  externalUserId: `U_${'1234567890'.repeat(12)}`,
  displayName: `超长展示名-${'成员显示名称'.repeat(12)}`,
  bindMethod: 'LINK_CODE',
  status: 'ACTIVE',
  credentialSet: false,
  boundAt: '2026-12-25T00:00:00Z',
  lastUsedAt: '2026-12-25T01:00:00Z',
  revokedAt: null,
};

beforeEach(() => {
  localStorage.clear();
  setupWorkspace(true);
  hoisted.queryState = {};
  hoisted.mutationState = {};
  hoisted.queryState.GetImAppConnections = {
    data: { imAppConnections: [connection] },
    loading: false,
  };
  hoisted.queryState.GetImBindableApps = {
    data: { imBindableApps: [app] },
    loading: false,
  };
  hoisted.queryState.GetImUserBindings = {
    data: { imUserBindings: [userBinding] },
    loading: false,
  };
});

describe('IM 集成设置区块真实浏览器布局（L2 browser）', () => {
  it('320px 窄视口 + 暗色主题下管理员长名称/回调地址/错误无横向溢出且字号达标', async () => {
    await setViewport('MOBILE_NARROW');
    await renderWithProviders(<div className="min-h-dvh w-full min-w-0 bg-background p-3"><ImIntegrationSection /></div>, {
      theme: 'dark',
    });
    await expect.element(page.getByTestId('im-connection-card-conn-long')).toBeVisible();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(page.getByTestId('im-connection-card-conn-long').element() as HTMLElement);

    const urlNode = page.getByText(LONG_URL).first();
    await expect.element(urlNode).toBeVisible();
    const fontSize = Number.parseFloat(getComputedStyle(urlNode.element()).fontSize);
    expect(fontSize).toBeGreaterThanOrEqual(12);
  });

  it('320px 窄视口下个人租户 admin 可切换「我的 IM 账号」并触发生成本人绑定码', async () => {
    await setViewport('MOBILE_NARROW');
    setupWorkspace(true, 'personal');
    hoisted.mutationState.GenerateImUserLinkCode = {
      fn: vi.fn().mockResolvedValue({
        data: {
          generateImUserLinkCode: {
            code: 'ZAG-ADMIN01',
            expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
            instruction: '在对应 IM 机器人私聊中发送 /zag link ZAG-ADMIN01',
            platform: 'SLACK',
            appConnectionId: 'conn-long',
          },
        },
      }),
      loading: false,
    };
    await renderWithProviders(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <ImIntegrationSection />
      </div>,
      { theme: 'light' },
    );
    await expect.element(page.getByTestId('im-tab-connections')).toBeVisible();
    await expect.element(page.getByTestId('im-tab-account')).toBeVisible();
    await page.getByTestId('im-tab-account').click();
    await expect.element(page.getByTestId('im-member-binding-section')).toBeVisible();
    await expect.element(page.getByTestId('im-bindable-app-conn-long')).toBeVisible();
    await expect.element(page.getByTestId('im-user-binding-bind-long')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    await page.getByTestId('im-bind-link-conn-long').click();
    await expect.element(page.getByTestId('im-link-code-dialog')).toHaveTextContent('ZAG-ADMIN01');
    expect(hoisted.mutationState.GenerateImUserLinkCode.fn).toHaveBeenCalledWith({
      variables: { appConnectionId: 'conn-long' },
    });
    expectNoHorizontalOverflow(page.getByTestId('im-link-code-dialog').element() as HTMLElement);
  });

  it('320px 窄视口下成员视图长平台名/平台标识/绑定名无横向溢出，只读说明可见', async () => {
    await setViewport('MOBILE_NARROW');
    setupWorkspace(false);
    await renderWithProviders(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <ImMemberBindingSection />
      </div>,
      { theme: 'light' },
    );
    await expect.element(page.getByTestId('im-user-binding-bind-long')).toBeVisible();
    await expect.element(page.getByTestId('im-member-readonly-note')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      page.getByTestId('im-user-binding-bind-long').element() as HTMLElement,
    );
    const valueNode = page.getByText(/U_1234567890/);
    await expect.element(valueNode).toBeVisible();
    expect(Number.parseFloat(getComputedStyle(valueNode.element()).fontSize)).toBeGreaterThanOrEqual(12);
  });

  it('320px 窄视口下长引导语/一次性绑定码弹窗无横向溢出且倒计时使用等宽数字', async () => {
    await setViewport('MOBILE_NARROW');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    await renderWithProviders(
      <ImLinkCodeDialog
        open
        onOpenChange={vi.fn()}
        payload={{
          code: `ZAG-${'A1B2C3D4'.repeat(8)}`,
          expiresAt,
          instruction: `在对应 IM 机器人私聊中发送 /zag link ZAG-${'A1B2C3D4'.repeat(8)}`,
          platform: 'SLACK',
          appConnectionId: 'conn-long',
        }}
        onRegenerate={vi.fn()}
      />,
      { theme: 'dark' },
    );
    await expect.element(page.getByTestId('im-link-code-dialog')).toBeVisible();
    const countdown = page.getByTestId('im-link-code-countdown');
    await expect.element(countdown).toBeVisible();
    expect(getComputedStyle(countdown.element()).fontVariantNumeric).toContain('tabular-nums');
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(page.getByTestId('im-link-code-dialog').element() as HTMLElement);
  });

  it('扫码轮询状态 SCANNED→CONFIRMED 非终态不卸载二维码，终态隐藏二维码区（暗色窄视口无溢出）', async () => {
    await setViewport('MOBILE_NARROW');
    const pending = {
      qrId: 'qr-long',
      status: 'PENDING' as const,
      qrContent: `https://weixin.example.com/qr?payload=${'x'.repeat(120)}`,
      qrImageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      expiresAt: '2026-12-25T01:00:00Z',
      errorCode: null,
    };
    hoisted.mutationState.StartWechatQrAuth = {
      fn: vi.fn().mockResolvedValue({ data: { startWechatQrAuth: pending } }),
      loading: false,
    };
    hoisted.queryState.GetWechatQrAuthSession = {
      data: { wechatQrAuthSession: pending },
      loading: false,
    };
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      appConnectionId: 'conn-wx',
      appName: `个人微信通道-${'超长名称'.repeat(12)}`,
      pollIntervalMs: 50,
    };
    const view = await renderWithProviders(<ImWechatQrDialog {...props} />, { theme: 'dark' });
    await expect.element(page.getByTestId('im-wechat-qr-image')).toBeVisible();
    const dialogEl = page.getByTestId('im-wechat-qr-dialog').element() as HTMLElement;
    const imageEl = page.getByTestId('im-wechat-qr-image').element() as HTMLElement;
    const contentEl = page.getByTestId('im-wechat-qr-content').element() as HTMLElement;

    hoisted.queryState.GetWechatQrAuthSession = {
      data: {
        // 契约：SCANNED 轮询响应不再返回 qrContent/qrImageDataUrl
        wechatQrAuthSession: { ...pending, status: 'SCANNED', qrContent: null, qrImageDataUrl: null },
      },
      loading: false,
    };
    await view.rerender(<ImWechatQrDialog {...props} />);
    await expect.element(page.getByTestId('im-wechat-qr-status')).toHaveTextContent('已扫码，等待确认');
    expect(page.getByTestId('im-wechat-qr-dialog').element()).toBe(dialogEl);
    expect(page.getByTestId('im-wechat-qr-image').element()).toBe(imageEl);
    expect(page.getByTestId('im-wechat-qr-content').element()).toBe(contentEl);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(dialogEl);

    hoisted.queryState.GetWechatQrAuthSession = {
      data: {
        wechatQrAuthSession: {
          ...pending,
          status: 'CONFIRMED',
          qrContent: null,
          qrImageDataUrl: null,
        },
      },
      loading: false,
    };
    await view.rerender(<ImWechatQrDialog {...props} />);
    await expect.element(page.getByTestId('im-wechat-qr-confirmed')).toBeVisible();
    await expect.element(page.getByTestId('im-wechat-qr-status')).toHaveTextContent('已绑定');
    expect(document.querySelector('[data-testid="im-wechat-qr-image"]')).toBeNull();
    expect(document.querySelector('[data-testid="im-wechat-qr-content"]')).toBeNull();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(dialogEl);
  });

  it('扫码二维码图片加载失败在暗色窄视口下降级为提示与重新生成按钮且无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    const pending = {
      qrId: 'qr-image-error',
      status: 'PENDING' as const,
      qrContent: `https://weixin.example.com/qr?payload=${'x'.repeat(120)}`,
      qrImageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      expiresAt: '2026-12-25T01:00:00Z',
      errorCode: null,
    };
    hoisted.mutationState.StartWechatQrAuth = {
      fn: vi.fn().mockResolvedValue({ data: { startWechatQrAuth: pending } }),
      loading: false,
    };
    hoisted.queryState.GetWechatQrAuthSession = {
      data: { wechatQrAuthSession: pending },
      loading: false,
    };
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      appConnectionId: 'conn-wx',
      appName: `个人微信通道-${'超长名称'.repeat(12)}`,
      pollIntervalMs: 50,
    };
    await renderWithProviders(<ImWechatQrDialog {...props} />, { theme: 'dark' });
    const imageEl = page.getByTestId('im-wechat-qr-image').element() as HTMLElement;
    imageEl.dispatchEvent(new Event('error'));
    await expect.element(page.getByTestId('im-wechat-qr-image-error')).toBeVisible();
    expect(document.querySelector('[data-testid="im-wechat-qr-image"]')).toBeNull();
    expect(page.getByTestId('im-wechat-qr-image-error').element().textContent).toContain(
      '二维码加载失败，请重新生成',
    );
    await expect.element(page.getByTestId('im-wechat-qr-regenerate')).toBeVisible();
    expect(Number.parseFloat(
      getComputedStyle(page.getByTestId('im-wechat-qr-image-error').element()).fontSize,
    )).toBeGreaterThanOrEqual(12);
    const dialogEl = page.getByTestId('im-wechat-qr-dialog').element() as HTMLElement;
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(dialogEl);
  });

  it('320px 窄视口 + 暗色主题下 QQ 新建弹窗无 Bot Secret、自动派生提示可见且无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    await renderWithProviders(
      <ImAppConnectionDialog open onOpenChange={vi.fn()} connection={null} onSaved={vi.fn()} />,
      { theme: 'dark' },
    );
    const dialog = page.getByTestId('im-app-connection-dialog');
    await expect.element(dialog).toBeVisible();
    await userEvent.selectOptions(
      page.getByLabelText('平台', { exact: true }).element() as HTMLSelectElement,
      'QQ',
    );
    await expect.element(page.getByLabelText('App ID')).toBeVisible();
    await expect.element(page.getByLabelText('App Secret')).toBeVisible();
    await expect.element(page.getByText(/Bot Secret/)).not.toBeInTheDocument();

    const hint = page.getByTestId('im-public-publicKey-hint');
    await expect.element(hint).toBeVisible();
    expect(hint.element().textContent).toContain(
      '留空时自动使用 App Secret 按 QQ 官方规范派生 Ed25519 公钥',
    );
    expect(hint.element().className).toContain('break-words');
    expect(Number.parseFloat(getComputedStyle(hint.element()).fontSize)).toBeGreaterThanOrEqual(12);
    const dialogEl = dialog.element() as HTMLElement;
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(dialogEl);
  });

  it('后台刷新（rerender）不丢接入表单草稿输入', async () => {
    await setViewport('MOBILE_NARROW');
    const props = {
      open: true,
      onOpenChange: vi.fn(),
      connection: null,
      onSaved: vi.fn(),
    };
    const view = await renderWithProviders(<ImAppConnectionDialog {...props} />, {
      theme: 'dark',
    });
    const nameInput = page.getByLabelText('接入名称');
    await expect.element(nameInput).toBeVisible();
    await nameInput.fill('研发机器人草稿');
    await page.getByLabelText('Bot Token').fill('xoxb-draft-secret');
    await view.rerender(<ImAppConnectionDialog {...props} />);
    expect((page.getByLabelText('接入名称').element() as HTMLInputElement).value).toBe(
      '研发机器人草稿',
    );
    expect((page.getByLabelText('Bot Token').element() as HTMLInputElement).value).toBe(
      'xoxb-draft-secret',
    );
    expectNoHorizontalOverflow(document.documentElement);
  });
});
