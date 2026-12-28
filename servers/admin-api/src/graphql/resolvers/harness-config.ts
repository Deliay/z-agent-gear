import { GraphQLError } from 'graphql';
import { harnessConfigService, type HarnessRuntimeConfigInput } from '../../services/harness-config.js';
import { notifyHarnessRegistryChanged } from '../../services/harness-registry-refresh.js';
import { assertAdmin } from './guard.js';
import type { AdminAuthContext } from './auth.js';

function mapError(err: unknown): never {
  if (err instanceof GraphQLError) throw err;
  const message = (err as Error).message;
  if ((err as { code?: number }).code === 11000) {
    throw new GraphQLError('invalid harness key');
  }
  throw new GraphQLError(message);
}

export const harnessConfigResolvers = {
  Query: {
    adminHarnessConfigs: async (
      _parent: unknown,
      _args: unknown,
      context: AdminAuthContext,
    ) => {
      assertAdmin(context);
      try {
        return await harnessConfigService.listConfigs();
      } catch (err) {
        mapError(err);
      }
    },
  },
  Mutation: {
    upsertHarnessConfig: async (
      _parent: unknown,
      args: { harnessKey: string; compactCommand: string; runtime?: HarnessRuntimeConfigInput | null },
      context: AdminAuthContext,
    ) => {
      assertAdmin(context);
      try {
        const view =
          args.runtime === undefined || args.runtime === null
            ? await harnessConfigService.upsertConfig(args.harnessKey, args.compactCommand)
            : await harnessConfigService.upsertConfig(args.harnessKey, args.compactCommand, args.runtime);
        void notifyHarnessRegistryChanged(args.harnessKey);
        return view;
      } catch (err) {
        mapError(err);
      }
    },
  },
};
