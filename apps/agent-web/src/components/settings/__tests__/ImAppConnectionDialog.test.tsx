import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ImAppConnectionData } from '@/graphql/types';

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

import ImAppConnectionDialog from '../ImAppConnectionDialog';

function connection(overrides: Partial<ImAppConnectionData> = {}): ImAppConnectionData {
  return {
    id: 'conn-1',
    platform: 'SLACK',
    name: '研发机器人',
    mode: 'EVENTS_API',
    enabled: true,
    publicConfig: { clientId: 'client-1' },
    configuredCredentials: ['botToken', 'signingSecret'],
    callbackEndpoints: [],
    status: 'CONNECTED',
    lastEventAt: null,
    lastErrorCode: null,
    healthUpdatedAt: null,
    createdByUserId: 'u1',
    createdAt: '2026-12-25T00:00:00Z',
    updatedAt: '2026-12-25T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const key of Object.keys(hoisted.mutationState)) delete hoisted.mutationState[key];
  hoisted.mutationState.CreateImAppConnection = {
    fn: vi.fn().mockResolvedValue({
      data: { createImAppConnection: connection({ id: 'conn-new' }) },
    }),
    loading: false,
  };
  hoisted.mutationState.UpdateImAppConnection = {
    fn: vi.fn().mockResolvedValue({ data: { updateImAppConnection: connection() } }),
    loading: false,
  };
});

describe('ImAppConnectionDialog 新建/编辑 IM 接入', () => {
  it('新建 Slack 接入：填写名称与凭据提交 payload，成功后关闭并通知刷新', async () => {
    const onSaved = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <ImAppConnectionDialog open onOpenChange={onOpenChange} connection={null} onSaved={onSaved} />,
    );
    fireEvent.change(screen.getByLabelText('接入名称'), { target: { value: ' 研发机器人 ' } });
    fireEvent.change(screen.getByLabelText('Bot Token'), { target: { value: 'xoxb-secret' } });
    fireEvent.change(screen.getByLabelText('Signing Secret'), { target: { value: 'sign-secret' } });
    // 可选凭据留空不提交
    fireEvent.change(screen.getByLabelText('Client ID（OAuth 绑定可选）'), {
      target: { value: 'client-123' },
    });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    await waitFor(() =>
      expect(hoisted.mutationState.CreateImAppConnection.fn).toHaveBeenCalledWith({
        variables: {
          input: {
            platform: 'SLACK',
            name: '研发机器人',
            mode: 'EVENTS_API',
            enabled: true,
            publicConfig: { clientId: 'client-123' },
            credentials: [
              { key: 'botToken', secret: 'xoxb-secret' },
              { key: 'signingSecret', secret: 'sign-secret' },
            ],
          },
        },
      }),
    );
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(hoisted.toast.success).toHaveBeenCalledWith('IM 接入已创建');
  });

  it('个人微信 WECHAT：隐藏凭据/扫码表单仅展示成员扫码说明，提交 credentials=[]', async () => {
    render(
      <ImAppConnectionDialog open onOpenChange={vi.fn()} connection={null} onSaved={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText('平台'), { target: { value: 'WECHAT' } });
    expect(screen.getByTestId('im-wechat-channel-hint')).toHaveTextContent(
      '通道已启用，成员可在设置中心扫码绑定个人微信',
    );
    expect(screen.queryByLabelText('Bot Token')).toBeNull();
    expect(screen.queryByLabelText('Signing Secret')).toBeNull();
    expect(screen.queryByText('平台凭据')).toBeNull();
    fireEvent.change(screen.getByLabelText('接入名称'), { target: { value: '微信通道' } });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    await waitFor(() =>
      expect(hoisted.mutationState.CreateImAppConnection.fn).toHaveBeenCalledWith({
        variables: {
          input: {
            platform: 'WECHAT',
            name: '微信通道',
            mode: 'ILINK_POLLING',
            enabled: true,
            publicConfig: {},
            credentials: [],
          },
        },
      }),
    );
  });

  it('编辑接入：平台不可变，已配置凭据仅显示已配置徽标，留空保持；填写新值提示轮换并仅提交新值', async () => {
    render(
      <ImAppConnectionDialog
        open
        onOpenChange={vi.fn()}
        connection={connection()}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('平台')).toBeDisabled();
    expect(screen.getByTestId('im-credential-configured-botToken')).toHaveTextContent('已配置');
    expect(screen.getByLabelText('Bot Token')).toHaveAttribute(
      'placeholder',
      '已配置，留空保持不变',
    );
    expect(screen.getByLabelText('Bot Token')).toHaveValue('');

    fireEvent.change(screen.getByLabelText('Signing Secret'), {
      target: { value: 'rotated-secret' },
    });
    expect(await screen.findByText(/旧凭据立即失效/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    // 轮换凭据必须先二次确认，确认前不调用 mutation
    const confirmDialog = await screen.findByText('确认轮换凭据？');
    expect(confirmDialog.closest('[role="dialog"]')).toHaveTextContent('旧凭据立即失效且无法恢复');
    expect(hoisted.mutationState.UpdateImAppConnection.fn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '确认轮换并保存' }));
    await waitFor(() =>
      expect(hoisted.mutationState.UpdateImAppConnection.fn).toHaveBeenCalledWith({
        variables: {
          id: 'conn-1',
          input: {
            name: '研发机器人',
            mode: 'EVENTS_API',
            enabled: true,
            publicConfig: { clientId: 'client-1' },
            credentials: [{ key: 'signingSecret', secret: 'rotated-secret' }],
          },
        },
      }),
    );
    expect(hoisted.toast.success).toHaveBeenCalledWith('IM 接入已更新');
  });

  it('轮换凭据二次确认取消时不调用 mutation 并保留表单草稿', async () => {
    render(
      <ImAppConnectionDialog
        open
        onOpenChange={vi.fn()}
        connection={connection()}
        onSaved={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText('Signing Secret'), {
      target: { value: 'rotated-secret' },
    });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    const confirmTitle = await screen.findByText('确认轮换凭据？');
    const confirmDialog = confirmTitle.closest('[role="dialog"]') as HTMLElement;
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '取消' }));
    expect(hoisted.mutationState.UpdateImAppConnection.fn).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Signing Secret')).toHaveValue('rotated-secret');
  });

  it('本地校验拦截缺失必填凭据与必填公开配置，不调用 mutation', async () => {
    render(
      <ImAppConnectionDialog open onOpenChange={vi.fn()} connection={null} onSaved={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText('接入名称'), { target: { value: '缺凭据' } });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写必填凭据：Bot Token');
    expect(hoisted.mutationState.CreateImAppConnection.fn).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('平台'), { target: { value: 'FEISHU' } });
    fireEvent.change(screen.getByLabelText('接入名称'), { target: { value: '飞书接入' } });
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'secret' } });
    fireEvent.change(screen.getByLabelText('Verification Token'), { target: { value: 'token' } });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写 App ID');
    expect(hoisted.mutationState.CreateImAppConnection.fn).not.toHaveBeenCalled();
  });

  it('新建 QQ 接入：仅展示 App Secret 与自动派生说明，不含 Bot Secret，仅 App ID+App Secret 可提交', async () => {
    render(
      <ImAppConnectionDialog open onOpenChange={vi.fn()} connection={null} onSaved={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText('平台'), { target: { value: 'QQ' } });
    expect(screen.getByLabelText('App ID')).toBeInTheDocument();
    expect(screen.getByLabelText('App Secret')).toBeInTheDocument();
    expect(screen.queryByLabelText('Bot Secret')).toBeNull();
    expect(screen.queryByText(/Bot Secret/)).toBeNull();
    expect(
      screen.getByText('留空时自动使用 App Secret 按 QQ 官方规范派生 Ed25519 公钥'),
    ).toBeInTheDocument();
    expect(screen.getByLabelText('回调公钥（Ed25519，可选）')).toHaveAttribute(
      'placeholder',
      '留空自动派生',
    );

    // WebSocket 模式同样不出现 Bot Secret
    fireEvent.change(screen.getByLabelText('接入模式'), { target: { value: 'WEBSOCKET' } });
    expect(screen.queryByLabelText('Bot Secret')).toBeNull();
    expect(screen.queryByText(/Bot Secret/)).toBeNull();
    fireEvent.change(screen.getByLabelText('接入模式'), { target: { value: 'WEBHOOK' } });

    fireEvent.change(screen.getByLabelText('接入名称'), { target: { value: 'QQ 机器人' } });
    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: '10240001' } });
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'qq-secret' } });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    await waitFor(() =>
      expect(hoisted.mutationState.CreateImAppConnection.fn).toHaveBeenCalledWith({
        variables: {
          input: {
            platform: 'QQ',
            name: 'QQ 机器人',
            mode: 'WEBHOOK',
            enabled: true,
            publicConfig: { appId: '10240001' },
            credentials: [{ key: 'appSecret', secret: 'qq-secret' }],
          },
        },
      }),
    );
    expect(hoisted.toast.success).toHaveBeenCalledWith('IM 接入已创建');
  });

  it('新建 QQ 接入缺 App Secret / App ID 时本地拦截且不调用 mutation', async () => {
    render(
      <ImAppConnectionDialog open onOpenChange={vi.fn()} connection={null} onSaved={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText('平台'), { target: { value: 'QQ' } });
    fireEvent.change(screen.getByLabelText('接入名称'), { target: { value: 'QQ 机器人' } });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    const secretAlert = await screen.findByRole('alert');
    expect(secretAlert).toHaveTextContent('请填写必填凭据：App Secret');
    expect(secretAlert).not.toHaveTextContent('Bot Secret');
    expect(hoisted.mutationState.CreateImAppConnection.fn).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'qq-secret' } });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写 App ID');
    expect(hoisted.mutationState.CreateImAppConnection.fn).not.toHaveBeenCalled();
  });

  it('编辑历史 QQ 接入（App Secret + Bot Secret）：弹窗仅显示 App Secret 已配置，只改名称不提交凭据', async () => {
    render(
      <ImAppConnectionDialog
        open
        onOpenChange={vi.fn()}
        connection={connection({
          id: 'conn-qq',
          platform: 'QQ',
          name: '历史 QQ 机器人',
          mode: 'WEBHOOK',
          publicConfig: { appId: '10240001', publicKey: 'explicit-public-key' },
          configuredCredentials: ['appSecret', 'botSecret'],
        })}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('App Secret')).toBeInTheDocument();
    expect(screen.getByTestId('im-credential-configured-appSecret')).toHaveTextContent('已配置');
    expect(screen.queryByLabelText('Bot Secret')).toBeNull();
    expect(screen.queryByText(/Bot Secret/)).toBeNull();
    expect(screen.queryByTestId('im-credential-configured-botSecret')).toBeNull();

    fireEvent.change(screen.getByLabelText('接入名称'), { target: { value: '改名 QQ 机器人' } });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    await waitFor(() =>
      expect(hoisted.mutationState.UpdateImAppConnection.fn).toHaveBeenCalledWith({
        variables: {
          id: 'conn-qq',
          input: {
            name: '改名 QQ 机器人',
            mode: 'WEBHOOK',
            enabled: true,
            publicConfig: { appId: '10240001', publicKey: 'explicit-public-key' },
          },
        },
      }),
    );
    const updateInput = hoisted.mutationState.UpdateImAppConnection.fn.mock.calls[0][0].variables.input;
    expect(updateInput).not.toHaveProperty('credentials');
  });

  it('编辑仅含历史 Bot Secret 的 QQ 接入：本地要求补 App Secret，填写后仅提交 appSecret', async () => {
    render(
      <ImAppConnectionDialog
        open
        onOpenChange={vi.fn()}
        connection={connection({
          id: 'conn-qq-legacy',
          platform: 'QQ',
          name: '旧 QQ 机器人',
          mode: 'WEBHOOK',
          publicConfig: { appId: '10240001' },
          configuredCredentials: ['botSecret'],
        })}
        onSaved={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText('Bot Secret')).toBeNull();
    expect(screen.queryByTestId('im-credential-configured-appSecret')).toBeNull();
    expect(screen.queryByTestId('im-credential-configured-botSecret')).toBeNull();

    fireEvent.click(screen.getByTestId('im-connection-submit'));
    expect(await screen.findByRole('alert')).toHaveTextContent('请填写必填凭据：App Secret');
    expect(hoisted.mutationState.UpdateImAppConnection.fn).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'filled-secret' } });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    fireEvent.click(await screen.findByRole('button', { name: '确认轮换并保存' }));
    await waitFor(() =>
      expect(hoisted.mutationState.UpdateImAppConnection.fn).toHaveBeenCalledWith({
        variables: {
          id: 'conn-qq-legacy',
          input: {
            name: '旧 QQ 机器人',
            mode: 'WEBHOOK',
            enabled: true,
            publicConfig: { appId: '10240001' },
            credentials: [{ key: 'appSecret', secret: 'filled-secret' }],
          },
        },
      }),
    );
  });

  it('服务端错误映射为中文内联提示且保持弹窗不关闭', async () => {
    hoisted.mutationState.CreateImAppConnection.fn.mockRejectedValueOnce(
      new Error('IM_INVALID_CONFIGURATION'),
    );
    const onOpenChange = vi.fn();
    render(
      <ImAppConnectionDialog open onOpenChange={onOpenChange} connection={null} onSaved={vi.fn()} />,
    );
    fireEvent.change(screen.getByLabelText('接入名称'), { target: { value: '研发机器人' } });
    fireEvent.change(screen.getByLabelText('Bot Token'), { target: { value: 'x' } });
    fireEvent.change(screen.getByLabelText('Signing Secret'), { target: { value: 'y' } });
    fireEvent.click(screen.getByTestId('im-connection-submit'));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('IM 接入配置无效，请检查后重试'),
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
