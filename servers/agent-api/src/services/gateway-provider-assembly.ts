import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import { billingClient } from './billing-client.js';
import { modelService } from './model.js';
import { providerService } from './provider.js';
import {
  buildModelProvision,
  ZAG_DISPLAY_NAME,
  ZAG_VENDOR_ID,
  type ModelProvision,
} from './model-provision.js';
import { workspaceService } from './workspace-service.js';
import { runWithWorkspace } from './workspace-context.js';

const logger = rootLogger.child({ component: 'acp-providers-sync' });

/** 会话级网关代理 Token 的固定 TTL（24h；与 admin-api 铸造端同口径）。 */
const SESSION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export type GatewayProviderApi = 'openai-completions' | 'anthropic-messages' | 'gemini';

export interface GatewayProviderSpec {
  version: 1;
  issuedAt: string;
  expiresAt: string;
  gateway: { baseUrl: string; dialect: 'openai-completions' };
  token: { type: 'api_key'; value: string };
  entries: Array<{
    id: string;
    name: string;
    api: GatewayProviderApi;
    url: string;
    auth: { type: 'api_key'; value: string };
    models: Array<{ id: string; contextLength?: number }>;
    enabled: true;
  }>;
}

/** 会话级 Token 铸造失败（上层按 `TOKEN_MINT_FAILED` 回退 file-sync）。 */
export class TokenMintFailedError extends Error {
  readonly code = 'TOKEN_MINT_FAILED';
  constructor(cause?: unknown) {
    super('session token mint failed', { cause });
    this.name = 'TokenMintFailedError';
  }
}

/** `ModelProvision` → `GatewayProviderSpec.entries` 纯投影（zag 恒首位、全量替换语义）。 */
export function projectProvisionToEntries(
  provision: ModelProvision,
): GatewayProviderSpec['entries'] {
  return provision.providers.map((provider) => ({
    id: provider.vendorId,
    name: provider.vendorId === ZAG_VENDOR_ID ? ZAG_DISPLAY_NAME : provider.displayName,
    api: 'openai-completions' as const,
    // url/auth 在 buildSpec 中按当前 token/baseUrl 填充（entry 投影保持纯函数）
    url: '',
    auth: { type: 'api_key' as const, value: '' },
    models: provider.models.map((model) =>
      typeof model.contextLength === 'number'
        ? { id: model.id, contextLength: model.contextLength }
        : { id: model.id },
    ),
    enabled: true as const,
  }));
}

/** 纯函数：把投影 entries 绑定网关入口与 token。 */
export function bindGatewayEntries(
  provision: ModelProvision,
  input: { baseUrl: string; token: string },
): GatewayProviderSpec['entries'] {
  return projectProvisionToEntries(provision).map((entry) => ({
    ...entry,
    url: input.baseUrl,
    auth: { type: 'api_key' as const, value: input.token },
  }));
}

export interface GatewayProviderAssemblyInput {
  sessionId: string;
  userId: string;
  tenantId: string;
  workspaceId?: string | null;
}

/**
 * 网关 Provider 配置装配（唯一构建口径）：
 * - 复用 `buildModelProvision` 投影（不另立目录口径）；
 * - 按会话工作区上下文筛选可见 Provider/模型；
 * - 铸造 `BillingApiKey scope=session`（TTL 24h），spec 顶层 token 与各 entry auth 同值；
 * - 任一前置缺失（网关入口/工作区上下文）返回 null，由上层走 file-sync。
 */
export class GatewayProviderAssemblyService {
  async buildSpec(input: GatewayProviderAssemblyInput): Promise<GatewayProviderSpec | null> {
    const baseUrl = config.cloudHostModelBaseUrl.trim();
    if (!baseUrl) {
      logger.warn({ sessionId: input.sessionId }, 'skip providers spec: gateway base url not configured');
      return null;
    }
    const workspaceId = input.workspaceId ? String(input.workspaceId) : '';
    if (!workspaceId) {
      logger.warn({ sessionId: input.sessionId }, 'skip providers spec: missing workspace');
      return null;
    }
    const context = await workspaceService.systemWorkspaceContext(workspaceId);
    if (!context) {
      logger.warn({ sessionId: input.sessionId, workspaceId }, 'skip providers spec: workspace context not resolved');
      return null;
    }
    const provision = await runWithWorkspace(context, async () => {
      const [models, providers] = await Promise.all([
        modelService.findAll(),
        providerService.findAll(),
      ]);
      return buildModelProvision(models, providers);
    });

    let secret: string;
    try {
      const account = await billingClient.getOrCreateAccount('tenant', input.tenantId);
      const created = await billingClient.createSessionApiKey({
        accountId: account.id,
        ownerType: 'tenant',
        ownerId: input.tenantId,
        name: `session:${input.sessionId}`.slice(0, 64),
        sessionId: input.sessionId,
      });
      secret = created.secret;
      logger.info({ sessionId: input.sessionId, tenantId: input.tenantId }, 'providers.token.minted');
    } catch (err) {
      throw new TokenMintFailedError(err);
    }

    const now = Date.now();
    return {
      version: 1,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + SESSION_TOKEN_TTL_MS).toISOString(),
      gateway: { baseUrl, dialect: 'openai-completions' },
      token: { type: 'api_key', value: secret },
      entries: bindGatewayEntries(provision, { baseUrl, token: secret }),
    };
  }
}

export const gatewayProviderAssemblyService = new GatewayProviderAssemblyService();
