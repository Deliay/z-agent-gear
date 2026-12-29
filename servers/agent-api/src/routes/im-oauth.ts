import express from 'express';
import mongoose from 'mongoose';
import { config } from '../config/index.js';
import { ImAppConnection } from '../models/im-app-connection.js';
import { logger as rootLogger } from '../observability/logger.js';
import { runWithWorkspace } from '../services/workspace-context.js';
import { decryptConnectionCredentialsStrict } from '../services/im/im-app-connection-service.js';
import { getPlatformCapabilities, isOAuthConfigured } from '../services/im/im-platform-config.js';
import { getImPlatformClient } from '../services/im/im-platform-registry.js';
import { imUserBindingService } from '../services/im/im-user-binding-service.js';
import { IM_ERRORS } from '../services/im/im-errors.js';

const log = rootLogger.child({ component: 'im-webhook' });

function frontendSettingsUrl(params: Record<string, string>): string {
  const url = new URL(`${config.frontendUrl.replace(/\/+$/, '')}/settings`);
  url.searchParams.set('category', 'im');
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

function redirectError(res: express.Response, code: string): void {
  res.redirect(302, frontendSettingsUrl({ imBind: 'error', imError: code }));
}

export const imOauthRouter = express.Router();

imOauthRouter.get('/im/oauth/:connectionId/callback', async (req, res) => {
  const connectionId = String(req.params.connectionId ?? '');
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  if (!mongoose.isValidObjectId(connectionId)) {
    redirectError(res, IM_ERRORS.connectionNotFound);
    return;
  }
  const connection = await runWithWorkspace(undefined, async () =>
    ImAppConnection.findOne({ _id: connectionId, deletedAt: null }).lean(),
  );
  if (!connection) {
    redirectError(res, IM_ERRORS.connectionNotFound);
    return;
  }
  if (!connection.enabled) {
    redirectError(res, IM_ERRORS.connectionNotEnabled);
    return;
  }
  const platform = connection.platform;
  if (!getPlatformCapabilities(platform).supportsOAuth) {
    redirectError(res, IM_ERRORS.oauthNotSupported);
    return;
  }
  if (!code || !state) {
    redirectError(res, IM_ERRORS.oauthNotSupported);
    return;
  }
  try {
    let credentials: Record<string, string>;
    try {
      credentials = decryptConnectionCredentialsStrict(connection as never);
    } catch {
      redirectError(res, IM_ERRORS.oauthNotSupported);
      return;
    }
    if (
      !isOAuthConfigured(
        platform,
        (connection.publicConfig ?? {}) as Record<string, unknown>,
        credentials,
      )
    ) {
      redirectError(res, IM_ERRORS.oauthNotSupported);
      return;
    }
    const payload = await imUserBindingService.consumeOAuthState(state, connectionId);
    if (String(payload.tenantId) !== String(connection.tenantId)) {
      redirectError(res, IM_ERRORS.platformMismatch);
      return;
    }
    const client = getImPlatformClient(platform);
    const redirectUri = `${config.publicBaseUrl.replace(/\/+$/, '')}/api/im/oauth/${connectionId}/callback`;
    const exchanged = await client.exchangeOAuth?.(
      connection as never,
      credentials,
      { code, state, redirectUri },
    );
    if (!exchanged?.ok || !exchanged.externalUserId) {
      redirectError(res, IM_ERRORS.platformMismatch);
      return;
    }
    await imUserBindingService.bindViaOAuth({
      userId: payload.userId,
      tenantId: payload.tenantId,
      appConnectionId: connectionId,
      platform,
      externalUserId: exchanged.externalUserId,
      displayName: exchanged.displayName ?? null,
    });
    res.redirect(
      302,
      frontendSettingsUrl({ imBind: 'success' }),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : '';
    const whitelisted = Object.values(IM_ERRORS) as string[];
    const codeOut = whitelisted.includes(message) ? message : IM_ERRORS.platformMismatch;
    log.warn(
      { connectionId, platform, errorCode: codeOut },
      'im oauth callback failed',
    );
    redirectError(res, codeOut);
  }
});
