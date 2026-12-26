import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { renderWithProviders, setViewport, expectNoHorizontalOverflow } from '@/test/browser';
import type {
  BotData,
  BotImChannelBindingData,
  ImBindableAppData,
} from '@/graphql/types';

const hoisted = vi.hoisted(() => ({
  queryState: {} as Record<string, { data?: unknown; loading?: boolean; error?: unknown }>,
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
  useMutation: () => [vi.fn(), { loading: false }],
}));

import BotImChannelBindingsPanel from '../BotImChannelBindingsPanel';
import BotImChannelBindingDialog from '../BotImChannelBindingDialog';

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

const LONG_CHANNEL_ID = `C_${'0123456789abcdef'.repeat(10)}`;
const LONG_CHANNEL_NAME = `超长频道名称-${'研发协作频道'.repeat(12)}`;

const app: ImBindableAppData = {
  appConnectionId: 'conn-1',
  platform: 'SLACK',
  name: `超长接入名称-${'研发机器人'.repeat(10)}`,
  mode: 'EVENTS_API',
  bindMethods: ['LINK_CODE', 'OAUTH'],
};

const binding: BotImChannelBindingData = {
  id: 'b-long',
  botId: 'bot-1',
  workspaceId: 'ws-1',
  appConnectionId: 'conn-1',
  platform: 'SLACK',
  appName: app.name,
  routeType: 'CHANNEL',
  channelId: LONG_CHANNEL_ID,
  channelName: LONG_CHANNEL_NAME,
  enabled: true,
  redactSensitiveContent: true,
  lastMessageAt: '2026-12-25T01:00:00Z',
  createdByUserId: 'u1',
  createdAt: '2026-12-25T00:00:00Z',
  updatedAt: '2026-12-25T00:00:00Z',
};

beforeEach(() => {
  localStorage.clear();
  hoisted.queryState = {
    GetBotImChannelBindings: {
      data: { botImChannelBindings: [binding] },
      loading: false,
    },
    GetImBindableApps: {
      data: { imBindableApps: [app] },
      loading: false,
    },
  };
});

describe('Bot 详情绑定 IM 频道真实浏览器布局（L2 browser）', () => {
  it('320px 窄视口下长频道名/标识/接入名与只读提示无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    await renderWithProviders(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <BotImChannelBindingsPanel bot={bot} readOnly />
      </div>,
      { theme: 'dark' },
    );
    await expect.element(page.getByTestId('bot-im-binding-b-long')).toBeVisible();
    await expect.element(page.getByTestId('bot-im-bindings-readonly-note')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      page.getByTestId('bot-im-binding-b-long').element() as HTMLElement,
    );
    const channelNode = page.getByText(`标识：${LONG_CHANNEL_ID}`);
    await expect.element(channelNode).toBeVisible();
    expect(Number.parseFloat(getComputedStyle(channelNode.element()).fontSize)).toBeGreaterThanOrEqual(12);
  });

  it('320px 窄视口下停用/删除接入后的「接入不可用」提示无横向溢出且测试按钮禁用', async () => {
    await setViewport('MOBILE_NARROW');
    hoisted.queryState.GetImBindableApps = {
      data: { imBindableApps: [] },
      loading: false,
    };
    await renderWithProviders(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <BotImChannelBindingsPanel bot={bot} />
      </div>,
      { theme: 'dark' },
    );
    await expect.element(page.getByTestId('bot-im-binding-unavailable-b-long')).toBeVisible();
    await expect.element(page.getByText(/对应 IM 平台接入已停用或删除/)).toBeVisible();
    expect((page.getByTestId('bot-im-binding-test-b-long').element() as HTMLButtonElement).disabled).toBe(true);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      page.getByTestId('bot-im-binding-b-long').element() as HTMLElement,
    );
  });

  it('320px 窄视口下可绑定平台接入加载失败提示与重试按钮无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    hoisted.queryState.GetImBindableApps = {
      data: undefined,
      loading: false,
      error: new Error('apps down'),
    };
    await renderWithProviders(
      <div className="min-h-dvh w-full min-w-0 bg-background p-3">
        <BotImChannelBindingsPanel bot={bot} />
      </div>,
      { theme: 'dark' },
    );
    await expect.element(page.getByTestId('bot-im-apps-error')).toBeVisible();
    await expect.element(page.getByText('可绑定平台接入加载失败，请重试。')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      page.getByTestId('bot-im-apps-error').element() as HTMLElement,
    );
  });

  it('320px 窄视口下频道绑定弹窗（公开频道强制脱敏）无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    await renderWithProviders(
      <BotImChannelBindingDialog
        open
        onOpenChange={vi.fn()}
        botId="bot-1"
        apps={[app]}
        bindings={[binding]}
        editing={binding}
        onSaved={vi.fn()}
      />,
      { theme: 'dark' },
    );
    await expect.element(page.getByTestId('im-channel-binding-dialog')).toBeVisible();
    await expect.element(page.getByText('公开频道/群组强制脱敏（仅摘要与深链），不可关闭。')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      page.getByTestId('im-channel-binding-dialog').element() as HTMLElement,
    );
  });
});
