import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { BotImChannelBindingData, ImBindableAppData } from '@/graphql/types';

const hoisted = vi.hoisted(() => ({
  mutationState: {} as Record<string, { fn: ReturnType<typeof vi.fn>; loading: boolean }>,
  toast: { success: vi.fn(), error: vi.fn() },
}));

function docName(doc: unknown): string {
  return (
    (doc as { definitions?: Array<{ name?: { value?: string } }> })?.definitions?.[0]?.name
      ?.value ?? 'unknown'
  );
}

vi.mock('@apollo/client/react', () => ({
  useMutation: (doc: unknown) => {
    const state = hoisted.mutationState[docName(doc)] ?? { fn: vi.fn(), loading: false };
    return [state.fn, { loading: state.loading }];
  },
}));

vi.mock('sonner', () => ({ toast: hoisted.toast }));

import BotImChannelBindingDialog from '../BotImChannelBindingDialog';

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

function binding(overrides: Partial<BotImChannelBindingData> = {}): BotImChannelBindingData {
  return {
    id: 'b-1',
    botId: 'bot-1',
    workspaceId: 'ws-1',
    appConnectionId: 'conn-slack',
    platform: 'SLACK',
    appName: '研发机器人',
    routeType: 'GROUP',
    channelId: 'group-1',
    channelName: '研发群',
    enabled: true,
    redactSensitiveContent: true,
    lastMessageAt: null,
    createdByUserId: 'u1',
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(hoisted.mutationState)) delete hoisted.mutationState[key];
  hoisted.mutationState.CreateBotImChannelBinding = {
    fn: vi.fn().mockResolvedValue({ data: { createBotImChannelBinding: binding({ id: 'b-new' }) } }),
    loading: false,
  };
  hoisted.mutationState.UpdateBotImChannelBinding = {
    fn: vi.fn().mockResolvedValue({ data: { updateBotImChannelBinding: binding() } }),
    loading: false,
  };
});

describe('BotImChannelBindingDialog 频道绑定表单', () => {
  it('新增：勾选默认私聊后通道标识固定为 *，提交 channelId=* 且脱敏保持可配', async () => {
    const onSaved = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <BotImChannelBindingDialog
        open
        onOpenChange={onOpenChange}
        botId="bot-1"
        apps={[slackApp]}
        bindings={[]}
        editing={null}
        onSaved={onSaved}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: '默认私聊（所有未单独绑定的私聊）' }));
    const channelInput = screen.getByLabelText('频道/私聊标识');
    expect(channelInput).toHaveValue('*');
    expect(channelInput).toBeDisabled();
    fireEvent.change(screen.getByLabelText('频道/群组名称'), { target: { value: ' 默认私聊 ' } });
    fireEvent.click(screen.getByTestId('im-channel-binding-submit'));
    await waitFor(() =>
      expect(hoisted.mutationState.CreateBotImChannelBinding.fn).toHaveBeenCalledWith({
        variables: {
          botId: 'bot-1',
          input: {
            appConnectionId: 'conn-slack',
            routeType: 'DM',
            channelId: '*',
            channelName: '默认私聊',
            enabled: true,
            redactSensitiveContent: true,
          },
        },
      }),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(hoisted.toast.success).toHaveBeenCalledWith('IM 频道绑定已创建');
  });

  it('GROUP：默认私聊选项禁用、脱敏强制开启置灰不可关闭，并提示', () => {
    render(
      <BotImChannelBindingDialog
        open
        onOpenChange={vi.fn()}
        botId="bot-1"
        apps={[slackApp]}
        bindings={[]}
        editing={null}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText('路由类型'), { target: { value: 'GROUP' } });
    expect(screen.getByRole('checkbox', { name: '默认私聊（所有未单独绑定的私聊）' })).toHaveAttribute('aria-disabled', 'true');
    const redactionSwitch = screen.getByRole('switch', { name: '脱敏敏感内容' });
    expect(redactionSwitch).toHaveAttribute('aria-disabled', 'true');
    expect(redactionSwitch).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/公开频道\/群组强制脱敏/)).toBeInTheDocument();
  });

  it('个人微信仅 DM 且默认勾选默认私聊，路由类型禁用', () => {
    render(
      <BotImChannelBindingDialog
        open
        onOpenChange={vi.fn()}
        botId="bot-1"
        apps={[slackApp, wechatApp]}
        bindings={[]}
        editing={null}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText('IM 平台接入'), { target: { value: 'conn-wx' } });
    const routeSelect = screen.getByLabelText('路由类型');
    expect(routeSelect).toBeDisabled();
    expect(routeSelect).toHaveValue('DM');
    expect(screen.getByRole('checkbox', { name: '默认私聊（所有未单独绑定的私聊）' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByLabelText('频道/私聊标识')).toHaveValue('*');
    expect(screen.getByText('个人微信仅支持私聊路由。')).toBeInTheDocument();
  });

  it('校验拦截：默认私聊已有占用、缺少频道标识、冲突错误映射中文内联', async () => {
    render(
      <BotImChannelBindingDialog
        open
        onOpenChange={vi.fn()}
        botId="bot-1"
        apps={[slackApp]}
        bindings={[binding({ id: 'b-default', routeType: 'DM', channelId: '*', channelName: null })]}
        editing={null}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: '默认私聊（所有未单独绑定的私聊）' }));
    fireEvent.click(screen.getByTestId('im-channel-binding-submit'));
    expect(await screen.findByRole('alert')).toHaveTextContent('默认私聊路由已被占用');
    expect(hoisted.mutationState.CreateBotImChannelBinding.fn).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('checkbox', { name: '默认私聊（所有未单独绑定的私聊）' }));
    fireEvent.click(screen.getByTestId('im-channel-binding-submit'));
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写频道/私聊标识');

    fireEvent.change(screen.getByLabelText('频道/私聊标识'), { target: { value: 'group-2' } });
    hoisted.mutationState.CreateBotImChannelBinding.fn.mockRejectedValueOnce(
      new Error('BOT_IM_CHANNEL_CONFLICT'),
    );
    fireEvent.click(screen.getByTestId('im-channel-binding-submit'));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        '该路由已绑定到其他 Bot，或默认私聊已被占用',
      ),
    );
  });

  it('编辑：路由/频道标识只读展示，仅提交 channelName/enabled/redactSensitiveContent', async () => {
    render(
      <BotImChannelBindingDialog
        open
        onOpenChange={vi.fn()}
        botId="bot-1"
        apps={[slackApp]}
        bindings={[binding()]}
        editing={binding()}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('IM 平台接入')).toBeNull();
    expect(screen.queryByLabelText('频道/私聊标识')).toBeNull();
    expect(screen.getByText('group-1')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('频道/群组名称'), { target: { value: '新群名' } });
    fireEvent.click(screen.getByRole('switch', { name: '启用绑定' }));
    fireEvent.click(screen.getByTestId('im-channel-binding-submit'));
    await waitFor(() =>
      expect(hoisted.mutationState.UpdateBotImChannelBinding.fn).toHaveBeenCalledWith({
        variables: {
          id: 'b-1',
          input: { channelName: '新群名', enabled: false, redactSensitiveContent: true },
        },
      }),
    );
    expect(hoisted.toast.success).toHaveBeenCalledWith('IM 频道绑定已更新');
  });

  it('appsError 且无数据时展示接入列表加载失败而非业务空态，提交禁用', () => {
    render(
      <BotImChannelBindingDialog
        open
        onOpenChange={vi.fn()}
        botId="bot-1"
        apps={[]}
        appsError
        bindings={[]}
        editing={null}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByTestId('im-channel-apps-error')).toHaveTextContent(
      '可绑定平台接入加载失败',
    );
    expect(screen.queryByText(/当前租户没有已启用的 IM 平台接入/)).toBeNull();
    expect(screen.getByTestId('im-channel-binding-submit')).toBeDisabled();
  });

  it('appsLoading 且无数据时展示加载中而非业务空态，提交禁用', () => {
    render(
      <BotImChannelBindingDialog
        open
        onOpenChange={vi.fn()}
        botId="bot-1"
        apps={[]}
        appsLoading
        bindings={[]}
        editing={null}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByTestId('im-channel-apps-loading')).toHaveTextContent(
      '正在加载可用的 IM 平台接入',
    );
    expect(screen.queryByText(/当前租户没有已启用的 IM 平台接入/)).toBeNull();
    expect(screen.getByTestId('im-channel-binding-submit')).toBeDisabled();
  });

  it('appsError 但有缓存接入时可继续使用缓存并提示刷新失败', () => {
    render(
      <BotImChannelBindingDialog
        open
        onOpenChange={vi.fn()}
        botId="bot-1"
        apps={[slackApp]}
        appsError
        bindings={[]}
        editing={null}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByText(/可绑定平台接入刷新失败，已展示缓存数据/)).toBeInTheDocument();
    expect(screen.getByText(/Slack · 研发机器人/)).toBeInTheDocument();
    expect(screen.getByTestId('im-channel-binding-submit')).not.toBeDisabled();
  });

  it('只读工作区展示提示并禁用提交；无可用接入时表单提示', () => {
    const { rerender } = render(
      <BotImChannelBindingDialog
        open
        onOpenChange={vi.fn()}
        botId="bot-1"
        apps={[slackApp]}
        bindings={[]}
        editing={null}
        readOnly
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByText(/当前工作区为只读/)).toBeInTheDocument();
    expect(screen.getByTestId('im-channel-binding-submit')).toBeDisabled();

    rerender(
      <BotImChannelBindingDialog
        open
        onOpenChange={vi.fn()}
        botId="bot-1"
        apps={[]}
        bindings={[]}
        editing={null}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByText(/当前租户没有已启用的 IM 平台接入/)).toBeInTheDocument();
    expect(screen.getByTestId('im-channel-binding-submit')).toBeDisabled();
  });
});
