import {
  automationTriggerService,
  type CreateAutomationTriggerParams,
  type TestAutomationTriggerParams,
  type UpdateAutomationTriggerParams,
} from '../../services/automation/trigger-service.js';
import { toGraphQLError } from '../../services/automation/errors.js';
import type { AuthContext } from './auth.js';

function requireUser(context: AuthContext): string {
  if (!context.currentUser) throw new Error('Not authenticated');
  return context.currentUser.id;
}

async function wrap<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw toGraphQLError(err);
  }
}

export const automationResolvers = {
  Query: {
    automationTriggers: async (
      _parent: unknown,
      args: { kind?: string | null; enabled?: boolean | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(() => automationTriggerService.list(userId, args));
    },
    automationTrigger: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(() => automationTriggerService.get(args.id, userId));
    },
    automationRuns: async (
      _parent: unknown,
      args: { triggerId: string; first?: number | null; after?: string | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(() =>
        automationTriggerService.runs(userId, args.triggerId, {
          first: args.first,
          after: args.after,
        }),
      );
    },
    automationWebhookPresets: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      requireUser(context);
      return automationTriggerService.webhookPresets();
    },
    previewCronSchedule: async (
      _parent: unknown,
      args: { cronExpr: string; timezone: string; count?: number | null },
      context: AuthContext,
    ) => {
      requireUser(context);
      return automationTriggerService.previewCron(args.cronExpr, args.timezone, args.count ?? 5);
    },
  },
  Mutation: {
    createAutomationTrigger: async (
      _parent: unknown,
      args: { input: CreateAutomationTriggerParams },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(() => automationTriggerService.create(userId, args.input));
    },
    updateAutomationTrigger: async (
      _parent: unknown,
      args: { id: string; input: UpdateAutomationTriggerParams },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(() => automationTriggerService.update(userId, args.id, args.input));
    },
    deleteAutomationTrigger: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(() => automationTriggerService.delete(userId, args.id));
    },
    rotateAutomationWebhookSecret: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(() => automationTriggerService.rotateSecret(userId, args.id));
    },
    testAutomationTrigger: async (
      _parent: unknown,
      args: { id: string; input?: TestAutomationTriggerParams | null },
      context: AuthContext,
    ) => {
      const userId = requireUser(context);
      return wrap(() => automationTriggerService.test(userId, args.id, args.input ?? {}));
    },
  },
};
