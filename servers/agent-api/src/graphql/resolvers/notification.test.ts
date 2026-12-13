import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GraphQLError } from 'graphql';

vi.mock('../../services/notification/settings-service.js', () => ({
  notificationSettingsService: { getNotificationSettings: vi.fn() },
}));
vi.mock('../../services/notification/preferences-service.js', () => ({
  notificationPreferencesService: { update: vi.fn() },
}));
vi.mock('../../services/notification/push-service.js', () => ({
  pushSubscriptionService: {
    register: vi.fn(),
    unregister: vi.fn(),
    sendTest: vi.fn(),
  },
}));
vi.mock('../../services/notification/webhook-service.js', () => ({
  webhookEndpointService: {
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    test: vi.fn(),
  },
}));
vi.mock('../../services/notification/presence-service.js', () => ({
  presenceService: { touchActivity: vi.fn() },
}));

import { notificationResolvers } from './notification.js';
import { notificationSettingsService } from '../../services/notification/settings-service.js';
import { notificationPreferencesService } from '../../services/notification/preferences-service.js';
import { pushSubscriptionService } from '../../services/notification/push-service.js';
import { webhookEndpointService } from '../../services/notification/webhook-service.js';
import { presenceService } from '../../services/notification/presence-service.js';
import { NotificationError } from '../../services/notification/errors.js';

const context = { currentUser: { id: 'u1' }, userAgent: 'Jest Browser' } as never;

describe('notification resolvers（T-NTG1~4 薄层）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('未登录：Query 与 Mutation 均返回 Not authenticated', async () => {
    await expect(
      notificationResolvers.Query.notificationSettings({}, {}, { currentUser: null } as never),
    ).rejects.toMatchObject({ message: 'Not authenticated' });
    await expect(
      notificationResolvers.Mutation.touchNotificationActivity({}, { visible: true }, { currentUser: null } as never),
    ).rejects.toMatchObject({ message: 'Not authenticated' });
  });

  it('notificationSettings 委托 settings-service', async () => {
    vi.mocked(notificationSettingsService.getNotificationSettings).mockResolvedValue({ preferences: {} } as never);
    await expect(notificationResolvers.Query.notificationSettings({}, {}, context)).resolves.toEqual({ preferences: {} });
    expect(notificationSettingsService.getNotificationSettings).toHaveBeenCalledWith('u1');
  });

  it('registerPushSubscription 透传 userAgent 给 push-service', async () => {
    vi.mocked(pushSubscriptionService.register).mockResolvedValue({ id: 'sub-1' } as never);
    await notificationResolvers.Mutation.registerPushSubscription(
      {},
      { input: { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } } },
      context,
    );
    expect(pushSubscriptionService.register).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ endpoint: 'https://push.example/1' }),
      'Jest Browser',
    );
  });

  it('错误码逐字映射：NotificationError.code → extensions.code', async () => {
    vi.mocked(pushSubscriptionService.register).mockRejectedValueOnce(
      new NotificationError('PUSH_SUBSCRIPTION_INVALID', 'bad subscription'),
    );
    await expect(
      notificationResolvers.Mutation.registerPushSubscription({}, { input: {} as never }, context),
    ).rejects.toMatchObject({ extensions: { code: 'PUSH_SUBSCRIPTION_INVALID' } });
  });

  it('Webhook 错误码逐字映射', async () => {
    for (const code of ['WEBHOOK_URL_FORBIDDEN', 'WEBHOOK_ENDPOINT_NOT_FOUND', 'WEBHOOK_WRITE_FORBIDDEN']) {
      vi.mocked(webhookEndpointService.create).mockRejectedValueOnce(new NotificationError(code, code));
      await expect(
        notificationResolvers.Mutation.createWebhookEndpoint({}, { input: {} as never }, context),
      ).rejects.toMatchObject({ extensions: { code } });
    }
  });

  it('其余 Mutation 薄委托', async () => {
    vi.mocked(pushSubscriptionService.unregister).mockResolvedValue(true);
    vi.mocked(pushSubscriptionService.sendTest).mockResolvedValue(true);
    vi.mocked(notificationPreferencesService.update).mockResolvedValue({} as never);
    vi.mocked(webhookEndpointService.update).mockResolvedValue({ id: 'wh-1' } as never);
    vi.mocked(webhookEndpointService.delete).mockResolvedValue(true);
    vi.mocked(webhookEndpointService.test).mockResolvedValue({ success: true } as never);
    vi.mocked(presenceService.touchActivity).mockResolvedValue(undefined);

    await notificationResolvers.Mutation.unregisterPushSubscription({}, { endpoint: 'https://p/1' }, context);
    await notificationResolvers.Mutation.testPushNotification({}, {}, context);
    await notificationResolvers.Mutation.updateNotificationPreferences({}, { input: {} as never }, context);
    await notificationResolvers.Mutation.touchNotificationActivity({}, { visible: true }, context);
    await notificationResolvers.Mutation.createWebhookEndpoint({}, { input: {} as never }, context);
    await notificationResolvers.Mutation.updateWebhookEndpoint({}, { id: 'wh-1', input: {} as never }, context);
    await notificationResolvers.Mutation.deleteWebhookEndpoint({}, { id: 'wh-1' }, context);
    await notificationResolvers.Mutation.testWebhookEndpoint({}, { id: 'wh-1' }, context);

    expect(pushSubscriptionService.unregister).toHaveBeenCalledWith('u1', 'https://p/1');
    expect(pushSubscriptionService.sendTest).toHaveBeenCalledWith('u1');
    expect(notificationPreferencesService.update).toHaveBeenCalledWith('u1', null, {});
    expect(presenceService.touchActivity).toHaveBeenCalledWith('u1', true);
    expect(webhookEndpointService.update).toHaveBeenCalledWith('u1', 'wh-1', {});
    expect(webhookEndpointService.delete).toHaveBeenCalledWith('u1', 'wh-1');
    expect(webhookEndpointService.test).toHaveBeenCalledWith('u1', 'wh-1');
  });

  it('未知错误原样抛出（不伪造错误码）', async () => {
    vi.mocked(pushSubscriptionService.sendTest).mockRejectedValue(new Error('boom'));
    await expect(notificationResolvers.Mutation.testPushNotification({}, {}, context)).rejects.toThrow('boom');
    let caught: unknown;
    try {
      await notificationResolvers.Mutation.testPushNotification({}, {}, context);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(GraphQLError);
  });
});
