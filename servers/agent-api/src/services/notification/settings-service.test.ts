import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('./preferences-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./preferences-service.js')>();
  return { ...actual, notificationPreferencesService: { get: vi.fn() } };
});
vi.mock('./push-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./push-service.js')>();
  return { ...actual, pushSubscriptionService: { status: vi.fn() } };
});
vi.mock('./webhook-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./webhook-service.js')>();
  return { ...actual, webhookEndpointService: { list: vi.fn() } };
});

import { notificationPreferencesService } from './preferences-service.js';
import { pushSubscriptionService } from './push-service.js';
import { webhookEndpointService } from './webhook-service.js';
import { NotificationSettingsService } from './settings-service.js';
import { DEFAULT_QUIET_HOURS, DEFAULT_WEB_ACTIVE_SUPPRESSION } from './preferences-service.js';
import { runWithWorkspace } from '../workspace-context.js';

const prefs = {
  categories: [{ category: 'PERMISSION_REQUEST' as const, enabled: true }],
  quietHours: { ...DEFAULT_QUIET_HOURS },
  webActiveSuppression: { ...DEFAULT_WEB_ACTIVE_SUPPRESSION },
};

describe('NotificationSettingsService（T-NTS8 / T-NTG3 三分支降级）', () => {
  const service = new NotificationSettingsService();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(notificationPreferencesService.get).mockResolvedValue(prefs);
    vi.mocked(pushSubscriptionService.status).mockResolvedValue({
      enabled: false,
      vapidPublicKey: null,
      subscriptions: [],
    });
    vi.mocked(webhookEndpointService.list).mockResolvedValue([]);
  });

  it('三分支聚合并按工作区上下文传 tenantId', async () => {
    const context = {
      id: 'ws-1',
      tenantId: 'tenant-1',
      type: 'normal' as const,
      role: 'developer' as const,
      readOnly: false,
      globalWorkspaceId: 'ws-global',
    };
    const result = await runWithWorkspace(context, () => service.getNotificationSettings('u1'));
    expect(result).toMatchObject({ preferences: prefs, push: { enabled: false }, webhooks: [] });
    expect(notificationPreferencesService.get).toHaveBeenCalledWith('u1', 'tenant-1');
  });

  it('偏好分支异常 → 10 类全开默认值，不拖垮整页', async () => {
    vi.mocked(notificationPreferencesService.get).mockRejectedValueOnce(new Error('mongo down'));
    const result = await service.getNotificationSettings('u1');
    expect(result.preferences.categories).toHaveLength(10);
    expect(result.preferences.categories.every((entry) => entry.enabled)).toBe(true);
    expect(result.preferences.quietHours).toEqual(DEFAULT_QUIET_HOURS);
  });

  it('推送分支异常 → 未启用 + vapidPublicKey=null；Webhook 分支保留', async () => {
    vi.mocked(pushSubscriptionService.status).mockRejectedValueOnce(new Error('push down'));
    vi.mocked(webhookEndpointService.list).mockResolvedValueOnce([{ id: 'wh-1' } as never]);
    const result = await service.getNotificationSettings('u1');
    expect(result.push).toEqual({ enabled: false, vapidPublicKey: null, subscriptions: [] });
    expect(result.webhooks).toEqual([{ id: 'wh-1' }]);
  });

  it('Webhook 分支异常 → 空列表，偏好与推送保留', async () => {
    vi.mocked(webhookEndpointService.list).mockRejectedValueOnce(new Error('webhook down'));
    const result = await service.getNotificationSettings('u1');
    expect(result.webhooks).toEqual([]);
    expect(result.preferences).toBe(prefs);
  });
});
