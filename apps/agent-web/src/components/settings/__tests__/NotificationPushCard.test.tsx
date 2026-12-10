import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  REGISTER_PUSH_SUBSCRIPTION,
  TEST_PUSH_NOTIFICATION,
  UNREGISTER_PUSH_SUBSCRIPTION,
} from '@/graphql/mutations';
import type { PushStatusData } from '@/graphql/types';

const { mockUseMutation, mockToast, pwaState } = vi.hoisted(() => ({
  mockUseMutation: vi.fn(),
  mockToast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
  pwaState: {
    supported: true,
    permission: 'default' as NotificationPermission | 'unsupported',
    subscribePush: vi.fn(),
    unsubscribePush: vi.fn(),
  },
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}));

vi.mock('sonner', () => ({ toast: mockToast }));

vi.mock('@/lib/pwa', () => ({
  isPushSupported: () => pwaState.supported,
  permissionState: () => pwaState.permission,
  subscribePush: (...args: unknown[]) => pwaState.subscribePush(...args),
  unsubscribePush: () => pwaState.unsubscribePush(),
  getExistingSubscription: vi.fn(),
  registerServiceWorker: vi.fn(),
}));

import NotificationPushCard from '../NotificationPushCard';

const REGISTER = vi.fn();
const UNREGISTER = vi.fn();
const TEST_PUSH = vi.fn();
const onRefresh = vi.fn();

function installMutations() {
  mockUseMutation.mockImplementation((document: unknown) => {
    if (document === REGISTER_PUSH_SUBSCRIPTION) return [REGISTER, { loading: false }];
    if (document === UNREGISTER_PUSH_SUBSCRIPTION) return [UNREGISTER, { loading: false }];
    if (document === TEST_PUSH_NOTIFICATION) return [TEST_PUSH, { loading: false }];
    return [vi.fn(), { loading: false }];
  });
}

const PUSH_READY: PushStatusData = {
  enabled: true,
  vapidPublicKey: 'BPublicKey',
  subscriptions: [
    {
      id: 'ps1',
      userAgent: 'Chrome on Linux',
      createdAt: '2026-12-10T08:00:00.000Z',
      lastUsedAt: null,
    },
  ],
};

const PUSH_DISABLED: PushStatusData = {
  enabled: false,
  vapidPublicKey: 'BPublicKey',
  subscriptions: [],
};

const PUSH_NO_VAPID: PushStatusData = {
  enabled: false,
  vapidPublicKey: null,
  subscriptions: [],
};

describe('T-NTF2 浏览器推送卡片', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installMutations();
    pwaState.supported = true;
    pwaState.permission = 'default';
    pwaState.subscribePush.mockResolvedValue({
      endpoint: 'https://push.example/1',
      keys: { p256dh: 'p', auth: 'a' },
      expirationTime: null,
    });
    pwaState.unsubscribePush.mockResolvedValue('https://push.example/1');
    REGISTER.mockResolvedValue({ data: { registerPushSubscription: { id: 'ps1' } } });
    UNREGISTER.mockResolvedValue({ data: { unregisterPushSubscription: true } });
    TEST_PUSH.mockResolvedValue({ data: { testPushNotification: true } });
  });

  it('服务端未配置 VAPID 时禁用开关并展示降级提示', () => {
    render(<NotificationPushCard push={PUSH_NO_VAPID} onRefresh={onRefresh} />);

    expect(screen.getByText('服务端未配置 Web Push')).toBeInTheDocument();
    expect(screen.getByRole('switch')).toHaveAttribute('aria-disabled', 'true');
  });

  it('浏览器不支持推送时禁用开关并给出能力说明', () => {
    pwaState.supported = false;
    render(<NotificationPushCard push={PUSH_DISABLED} onRefresh={onRefresh} />);

    expect(screen.getByText('当前浏览器不支持 Web Push')).toBeInTheDocument();
    expect(screen.getByRole('switch')).toHaveAttribute('aria-disabled', 'true');
  });

  it('授权被拒时展示重新开启引导', () => {
    pwaState.permission = 'denied';
    render(<NotificationPushCard push={PUSH_DISABLED} onRefresh={onRefresh} />);

    expect(screen.getByText(/浏览器通知权限已被拒绝/)).toBeInTheDocument();
    expect(screen.getByText(/浏览器设置/)).toBeInTheDocument();
  });

  it('开启推送时注册订阅并刷新设置', async () => {
    render(<NotificationPushCard push={PUSH_DISABLED} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('switch'));

    await waitFor(() => expect(REGISTER).toHaveBeenCalledTimes(1));
    expect(pwaState.subscribePush).toHaveBeenCalledWith('BPublicKey');
    expect(REGISTER).toHaveBeenCalledWith({
      variables: {
        input: {
          endpoint: 'https://push.example/1',
          keys: { p256dh: 'p', auth: 'a' },
          expirationTime: null,
        },
      },
    });
    expect(mockToast.success).toHaveBeenCalledWith('浏览器推送已开启');
    expect(onRefresh).toHaveBeenCalled();
  });

  it('关闭推送时注销当前浏览器 endpoint 并刷新设置', async () => {
    render(<NotificationPushCard push={PUSH_READY} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('switch'));

    await waitFor(() => expect(UNREGISTER).toHaveBeenCalledTimes(1));
    expect(pwaState.unsubscribePush).toHaveBeenCalled();
    expect(UNREGISTER).toHaveBeenCalledWith({
      variables: { endpoint: 'https://push.example/1' },
    });
    expect(mockToast.success).toHaveBeenCalledWith('浏览器推送已关闭');
  });

  it('发送测试通知成功与失败均有反馈', async () => {
    render(<NotificationPushCard push={PUSH_READY} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('button', { name: '发送测试通知' }));
    await waitFor(() => expect(TEST_PUSH).toHaveBeenCalledTimes(1));
    expect(mockToast.success).toHaveBeenCalledWith('测试通知已发送');

    TEST_PUSH.mockRejectedValueOnce(new Error('push unavailable'));
    fireEvent.click(screen.getByRole('button', { name: '发送测试通知' }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
    expect(mockToast.error.mock.calls[0][0]).toContain('测试通知发送失败');
  });

  it('展示已订阅设备列表', () => {
    render(<NotificationPushCard push={PUSH_READY} onRefresh={onRefresh} />);
    expect(screen.getByText('Chrome on Linux')).toBeInTheDocument();
    expect(screen.getByTestId('push-subscription-ps1')).toBeInTheDocument();
  });

  it('服务端未配置 VAPID 时测试通知按钮同样禁用', () => {
    render(<NotificationPushCard push={PUSH_NO_VAPID} onRefresh={onRefresh} />);
    expect(screen.getByRole('button', { name: '发送测试通知' })).toBeDisabled();
  });

  it('服务端返回 false（全部投递失败）时告警而非成功', async () => {
    TEST_PUSH.mockResolvedValueOnce({ data: { testPushNotification: false } });
    render(<NotificationPushCard push={PUSH_READY} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('button', { name: '发送测试通知' }));

    await waitFor(() => expect(mockToast.warning).toHaveBeenCalled());
    expect(mockToast.warning).toHaveBeenCalledWith(
      expect.stringContaining('未成功投递'),
    );
    expect(mockToast.success).not.toHaveBeenCalled();
  });

  it('当前浏览器无本地订阅时关闭开关提示未订阅且不调用注销', async () => {
    pwaState.unsubscribePush.mockResolvedValueOnce(null);
    render(<NotificationPushCard push={PUSH_READY} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('switch'));

    await waitFor(() => expect(mockToast.info).toHaveBeenCalledWith(
      expect.stringContaining('当前浏览器未订阅推送'),
    ));
    expect(UNREGISTER).not.toHaveBeenCalled();
    expect(mockToast.success).not.toHaveBeenCalled();
  });
});
