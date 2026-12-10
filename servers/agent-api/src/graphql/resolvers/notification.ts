import { GraphQLError } from 'graphql';
import { NotificationError } from '../../services/notification/errors.js';
import { notificationSettingsService } from '../../services/notification/settings-service.js';
import { notificationPreferencesService } from '../../services/notification/preferences-service.js';
import { pushSubscriptionService } from '../../services/notification/push-service.js';
import { webhookEndpointService } from '../../services/notification/webhook-service.js';
import { presenceService } from '../../services/notification/presence-service.js';
import type { AuthContext } from './auth.js';

function requireUser(context: AuthContext): string {
  if (!context.currentUser) throw new GraphQLError('Not authenticated');
  return context.currentUser.id;
}

async function mapError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof NotificationError) {
      throw new GraphQLError(err.message, { extensions: { code: err.code } });
    }
    throw err;
  }
}

/** 通知设置薄 resolver：唯一委托 notification settings / push / preferences / webhook / presence 服务 */
export const notificationResolvers = {
  Query: {
    notificationSettings: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      const userId = requireUser(context);
      return notificationSettingsService.getNotificationSettings(userId);
    },
  },
  Mutation: {
    registerPushSubscription: async (
      _parent: unknown,
      args: { input: Parameters<typeof pushSubscriptionService.register>[1] },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return mapError(() =>
        pushSubscriptionService.register(userId, args.input, context.userAgent ?? null),
      );
    },
    unregisterPushSubscription: async (
      _parent: unknown,
      args: { endpoint: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return mapError(() => pushSubscriptionService.unregister(userId, args.endpoint));
    },
    testPushNotification: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      const userId = requireUser(context);
      return mapError(() => pushSubscriptionService.sendTest(userId));
    },
    updateNotificationPreferences: async (
      _parent: unknown,
      args: { input: Parameters<typeof notificationPreferencesService.update>[2] },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return mapError(() => notificationPreferencesService.update(userId, null, args.input));
    },
    touchNotificationActivity: async (
      _parent: unknown,
      args: { visible: boolean },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      await presenceService.touchActivity(userId, args.visible);
      return true;
    },
    createWebhookEndpoint: async (
      _parent: unknown,
      args: { input: Parameters<typeof webhookEndpointService.create>[1] },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return mapError(() => webhookEndpointService.create(userId, args.input));
    },
    updateWebhookEndpoint: async (
      _parent: unknown,
      args: { id: string; input: Parameters<typeof webhookEndpointService.update>[2] },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return mapError(() => webhookEndpointService.update(userId, args.id, args.input));
    },
    deleteWebhookEndpoint: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return mapError(() => webhookEndpointService.delete(userId, args.id));
    },
    testWebhookEndpoint: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      const userId = requireUser(context);
      return mapError(() => webhookEndpointService.test(userId, args.id));
    },
  },
};
