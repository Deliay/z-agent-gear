import { GraphQLError } from 'graphql';
import type { ImPlatform } from '../../models/im-app-connection.js';
import { imAppConnectionService } from '../../services/im/im-app-connection-service.js';
import { imUserBindingService } from '../../services/im/im-user-binding-service.js';
import { imChannelBindingService } from '../../services/im/im-channel-binding-service.js';
import { wechatQrAuthService } from '../../services/im/wechat-qr-auth-service.js';
import { toImGraphQLError, IM_ERRORS } from '../../services/im/im-errors.js';
import type { AuthContext } from './auth.js';

function requireUser(context: AuthContext): { userId: string; tenantId: string } {
  if (!context.currentUser) throw new GraphQLError(IM_ERRORS.notAuthenticated);
  const userId = context.currentUser.id;
  const tenantId =
    context.workspaceAccess?.tenantId ??
    context.tenantId ??
    context.currentUser.tenantId ??
    context.currentUser.id;
  return { userId, tenantId };
}

async function run<T>(
  context: AuthContext,
  scope: string,
  fn: (auth: { userId: string; tenantId: string }) => Promise<T>,
): Promise<T> {
  const auth = requireUser(context);
  try {
    return await fn(auth);
  } catch (err) {
    throw toImGraphQLError(err, { scope, userId: auth.userId });
  }
}

export const imResolvers = {
  Query: {
    imAppConnections: (_parent: unknown, _args: unknown, context: AuthContext) =>
      run(context, 'imAppConnections', (auth) =>
        imAppConnectionService.list(auth.userId, auth.tenantId),
      ),
    imAppConnection: (_parent: unknown, args: { id: string }, context: AuthContext) =>
      run(context, 'imAppConnection', (auth) =>
        imAppConnectionService.get(auth.userId, auth.tenantId, args.id),
      ),
    imBindableApps: (_parent: unknown, _args: unknown, context: AuthContext) =>
      run(context, 'imBindableApps', (auth) =>
        imAppConnectionService.listBindableApps(auth.userId, auth.tenantId),
      ),
    imUserBindings: (
      _parent: unknown,
      args: { platform?: ImPlatform | null },
      context: AuthContext,
    ) =>
      run(context, 'imUserBindings', (auth) =>
        imUserBindingService.listForUser(auth.userId, auth.tenantId, args.platform ?? null),
      ),
    botImChannelBindings: (
      _parent: unknown,
      args: { botId: string },
      context: AuthContext,
    ) =>
      run(context, 'botImChannelBindings', (auth) =>
        imChannelBindingService.listByBot(auth.userId, auth.tenantId, args.botId),
      ),
    wechatQrAuthSession: (_parent: unknown, args: { qrId: string }, context: AuthContext) =>
      run(context, 'wechatQrAuthSession', (auth) =>
        wechatQrAuthService.getSession(auth.userId, auth.tenantId, args.qrId),
      ),
  },
  Mutation: {
    createImAppConnection: (
      _parent: unknown,
      args: { input: Parameters<typeof imAppConnectionService.create>[2] },
      context: AuthContext,
    ) =>
      run(context, 'createImAppConnection', (auth) =>
        imAppConnectionService.create(auth.userId, auth.tenantId, args.input),
      ),
    updateImAppConnection: (
      _parent: unknown,
      args: { id: string; input: Parameters<typeof imAppConnectionService.update>[3] },
      context: AuthContext,
    ) =>
      run(context, 'updateImAppConnection', (auth) =>
        imAppConnectionService.update(auth.userId, auth.tenantId, args.id, args.input),
      ),
    deleteImAppConnection: (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) =>
      run(context, 'deleteImAppConnection', (auth) =>
        imAppConnectionService.delete(auth.userId, auth.tenantId, args.id),
      ),
    testImAppConnection: (
      _parent: unknown,
      args: { id: string; testUserBindingId?: string | null },
      context: AuthContext,
    ) =>
      run(context, 'testImAppConnection', (auth) =>
        imAppConnectionService.testConnection(
          auth.userId,
          auth.tenantId,
          args.id,
          args.testUserBindingId ?? null,
        ),
      ),
    generateImUserLinkCode: (
      _parent: unknown,
      args: { appConnectionId: string },
      context: AuthContext,
    ) =>
      run(context, 'generateImUserLinkCode', (auth) =>
        imUserBindingService.generateLinkCode(
          auth.userId,
          auth.tenantId,
          args.appConnectionId,
        ),
      ),
    revokeImUserBinding: (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) =>
      run(context, 'revokeImUserBinding', (auth) =>
        imUserBindingService.revoke(auth.userId, auth.tenantId, args.id),
      ),
    startWechatQrAuth: (
      _parent: unknown,
      args: { appConnectionId: string },
      context: AuthContext,
    ) =>
      run(context, 'startWechatQrAuth', (auth) =>
        wechatQrAuthService.start(auth.userId, auth.tenantId, args.appConnectionId),
      ),
    startImOAuthBinding: (
      _parent: unknown,
      args: { appConnectionId: string },
      context: AuthContext,
    ) =>
      run(context, 'startImOAuthBinding', (auth) =>
        imUserBindingService.startOAuthBinding(
          auth.userId,
          auth.tenantId,
          args.appConnectionId,
        ),
      ),
    createBotImChannelBinding: (
      _parent: unknown,
      args: { botId: string; input: Parameters<typeof imChannelBindingService.create>[3] },
      context: AuthContext,
    ) =>
      run(context, 'createBotImChannelBinding', (auth) =>
        imChannelBindingService.create(auth.userId, auth.tenantId, args.botId, args.input),
      ),
    updateBotImChannelBinding: (
      _parent: unknown,
      args: { id: string; input: Parameters<typeof imChannelBindingService.update>[3] },
      context: AuthContext,
    ) =>
      run(context, 'updateBotImChannelBinding', (auth) =>
        imChannelBindingService.update(auth.userId, auth.tenantId, args.id, args.input),
      ),
    deleteBotImChannelBinding: (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) =>
      run(context, 'deleteBotImChannelBinding', (auth) =>
        imChannelBindingService.delete(auth.userId, auth.tenantId, args.id),
      ),
    testBotImChannelBinding: (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) =>
      run(context, 'testBotImChannelBinding', (auth) =>
        imChannelBindingService.test(auth.userId, auth.tenantId, args.id),
      ),
  },
};
