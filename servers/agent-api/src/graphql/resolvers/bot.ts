import { GraphQLError } from 'graphql';
import { botService, type CreateBotInput, type UpdateBotInput } from '../../services/bot/bot-service.js';
import { workspaceBotMemoryService } from '../../services/bot/workspace-bot-memory-service.js';
import { listBotToolGroupMetas } from '../../services/bot/bot-tool-groups.js';
import { projectBotRuntime } from '../../services/bot/project-bot-runtime.js';
import { botDistillService } from '../../services/bot/bot-distill-service.js';
import { botModelCatalog } from '../../services/bot/bot-model-catalog.js';
import { BOT_ERRORS, toBotGraphQLError } from '../../services/bot/bot-errors.js';
import { ensureBotRuntimeWired } from '../../services/bot/bootstrap.js';
import type { BotScope } from '../../models/bot.js';

export interface AuthContext {
  currentUser?: { id: string; tenantId?: string; name?: string } | null;
}

function requireUser(context: AuthContext): { id: string; name: string } {
  if (!context.currentUser) {
    throw new GraphQLError(BOT_ERRORS.notAuthenticated);
  }
  return {
    id: context.currentUser.id,
    name: context.currentUser.name || '',
  };
}

export const botResolvers = {
  Query: {
    botModelCandidates: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      requireUser(context);
      try {
        return await botModelCatalog.listCandidates();
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    bots: async (
      _parent: unknown,
      args: { scope?: BotScope | null; workingDirectoryId?: string | null },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      try {
        return await botService.list(user.id, args);
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    bot: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      const user = requireUser(context);
      try {
        return await botService.findById(user.id, args.id);
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    botToolGroups: async (_parent: unknown, _args: unknown, context: AuthContext) => {
      requireUser(context);
      return listBotToolGroupMetas();
    },
    workspaceBotMemory: async (
      _parent: unknown,
      args: { botId: string },
      context: AuthContext,
    ) => {
      requireUser(context);
      try {
        return await workspaceBotMemoryService.getMemory(args.botId);
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    workspaceBotMemoryEvents: async (
      _parent: unknown,
      args: { botId: string; limit?: number | null; before?: string | null },
      context: AuthContext,
    ) => {
      requireUser(context);
      try {
        return await workspaceBotMemoryService.getEvents(
          args.botId,
          args.limit ?? 50,
          args.before ?? null,
        );
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    projectBotMemory: async (
      _parent: unknown,
      args: { botId: string },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      ensureBotRuntimeWired();
      try {
        return await projectBotRuntime.readProjectMemory(user.id, args.botId);
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
  },
  Mutation: {
    createBot: async (
      _parent: unknown,
      args: { input: CreateBotInput },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      ensureBotRuntimeWired();
      try {
        return await botService.create(user.id, user.name, args.input);
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    updateBot: async (
      _parent: unknown,
      args: { id: string; input: UpdateBotInput },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      ensureBotRuntimeWired();
      try {
        return await botService.update(user.id, args.id, args.input);
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    deleteBot: async (_parent: unknown, args: { id: string }, context: AuthContext) => {
      const user = requireUser(context);
      ensureBotRuntimeWired();
      try {
        return await botService.delete(user.id, args.id);
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    openBotSession: async (
      _parent: unknown,
      args: { botId: string; forceNew?: boolean | null },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      ensureBotRuntimeWired();
      try {
        return await projectBotRuntime.openBotSession(user.id, args.botId, Boolean(args.forceNew));
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    updateWorkspaceBotMemory: async (
      _parent: unknown,
      args: {
        botId: string;
        contentMarkdown: string;
        summary?: string | null;
        expectedVersion?: number | null;
      },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      try {
        return await workspaceBotMemoryService.update({
          botId: args.botId,
          contentMarkdown: args.contentMarkdown,
          summary: args.summary ?? null,
          expectedVersion: args.expectedVersion ?? null,
          actor: { id: user.id, name: user.name },
        });
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    revertWorkspaceBotMemory: async (
      _parent: unknown,
      args: { botId: string; targetVersion: number },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      try {
        return await workspaceBotMemoryService.revert({
          botId: args.botId,
          targetVersion: args.targetVersion,
          actor: { id: user.id, name: user.name },
        });
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    updateProjectBotMemory: async (
      _parent: unknown,
      args: { botId: string; contentMarkdown: string; expectedSha256?: string | null },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      ensureBotRuntimeWired();
      try {
        return await projectBotRuntime.writeProjectMemory(
          user.id,
          args.botId,
          args.contentMarkdown,
          args.expectedSha256 ?? null,
        );
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
    distillBotMemory: async (
      _parent: unknown,
      args: {
        sessionId: string;
        botId: string;
        previewOnly?: boolean | null;
        proposalId?: string | null;
        summary?: string | null;
      },
      context: AuthContext,
    ) => {
      const user = requireUser(context);
      ensureBotRuntimeWired();
      try {
        return await botDistillService.distill({
          userId: user.id,
          sessionId: args.sessionId,
          botId: args.botId,
          previewOnly: args.previewOnly ?? true,
          proposalId: args.proposalId ?? null,
          summary: args.summary ?? null,
        });
      } catch (err) {
        throw toBotGraphQLError(err);
      }
    },
  },
  Bot: {
    soulMarkdown: (parent: { soulMarkdown?: string | null }) => parent.soulMarkdown ?? '',
    soulSyncedAt: (parent: { soulSyncedAt?: string | null }) => parent.soulSyncedAt ?? null,
    memorySyncedAt: (parent: { memorySyncedAt?: string | null }) => parent.memorySyncedAt ?? null,
    controllerName: (parent: { controllerName?: string | null }) => parent.controllerName ?? null,
    workingDirectoryName: (parent: { workingDirectoryName?: string | null }) =>
      parent.workingDirectoryName ?? null,
    controllerOnline: (parent: { controllerOnline?: boolean | null }) =>
      typeof parent.controllerOnline === 'boolean' ? parent.controllerOnline : null,
  },
};
