import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { NOTIFICATION_SETTINGS } from '@/graphql/queries';
import type { NotificationSettingsData } from '@/graphql/types';

const { mockUseQuery } = vi.hoisted(() => ({ mockUseQuery: vi.fn() }));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mockUseQuery(...args),
}));

vi.mock('../NotificationPushCard', () => ({
  default: () => <div data-testid="push-card" />,
}));
vi.mock('../NotificationPreferencesCard', () => ({
  default: () => <div data-testid="preferences-card" />,
}));
vi.mock('../NotificationWebhookCard', () => ({
  default: () => <div data-testid="webhook-card" />,
}));

import NotificationSection from '../NotificationSection';

const SETTINGS: NotificationSettingsData = {
  preferences: {
    categories: [],
    quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' },
    webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 },
  },
  push: { enabled: false, vapidPublicKey: null, subscriptions: [] },
  webhooks: [],
};

const refetch = vi.fn();

describe('T-NTF2 通知设置区块', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('首次加载且无数据时只展示骨架，不卸载整页', () => {
    mockUseQuery.mockReturnValue({ data: undefined, loading: true, error: undefined, refetch });

    render(<NotificationSection />);

    expect(mockUseQuery).toHaveBeenCalledWith(NOTIFICATION_SETTINGS, expect.any(Object));
    expect(screen.getByTestId('notification-section-skeleton')).toBeInTheDocument();
    expect(screen.queryByTestId('push-card')).toBeNull();
  });

  it('后台刷新（loading 且已有数据）保留三张卡片', () => {
    mockUseQuery.mockReturnValue({
      data: { notificationSettings: SETTINGS },
      loading: true,
      error: undefined,
      refetch,
    });

    render(<NotificationSection />);

    expect(screen.queryByTestId('notification-section-skeleton')).toBeNull();
    expect(screen.getByTestId('push-card')).toBeInTheDocument();
    expect(screen.getByTestId('preferences-card')).toBeInTheDocument();
    expect(screen.getByTestId('webhook-card')).toBeInTheDocument();
  });

  it('整查询失败时局部降级提示并支持重试', () => {
    mockUseQuery.mockReturnValue({
      data: undefined,
      loading: false,
      error: new Error('network down'),
      refetch,
    });

    render(<NotificationSection />);

    expect(screen.getByText(/通知设置加载失败/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(refetch).toHaveBeenCalled();
  });
});
