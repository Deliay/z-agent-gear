import mongoose from 'mongoose';
import { Model } from '../../models/model.js';
import { Provider } from '../../models/provider.js';
import { getWorkspaceContext, sharedVisibleWorkspaceIds } from '../workspace-context.js';
import { mapModel } from '../model.js';
import { BOT_ERRORS, createBotError } from './bot-errors.js';
import {
  resolveGatewayCatalog,
  type GatewayCatalogEntry,
  type GatewayModelLike,
  type GatewayProviderLike,
  type GatewayRejection,
} from './gateway-model-policy.js';
import { ModelResolutionError, type ModelResolutionErrorCode } from './model-resolution-error.js';
import type { ResolvedBotModel } from './bot-model-resolver.js';

export interface CatalogModelRecord extends GatewayModelLike {
  _id: string;
  name: string;
  providerId: string;
  isCustom?: boolean | null;
  contextLength?: number | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
  [key: string]: unknown;
}

export interface CatalogProviderRecord extends GatewayProviderLike {
  _id: string;
  name?: string | null;
  type?: string | null;
  isEnabled?: boolean | null;
  scope?: string | null;
  tenantId?: unknown;
  workspaceId?: unknown;
}

export interface BotModelCatalogResult {
  catalog: Array<GatewayCatalogEntry<CatalogModelRecord, CatalogProviderRecord>>;
  rejected: Record<string, GatewayRejection>;
  providerById: Map<string, CatalogProviderRecord>;
}

export interface BotModelCandidateView extends ReturnType<typeof mapModel> {
  provider: {
    id: string;
    name: string;
    type: string;
    isEnabled: boolean;
    scope: 'user' | 'global';
  } | null;
}

interface ProviderSummary {
  id: string;
  name: string;
  type: string;
  isEnabled: boolean;
  scope: 'user' | 'global';
}

function normalizeProviderScope(value: unknown): 'user' | 'global' {
  return value === 'global' ? 'global' : 'user';
}

function toProviderSummary(provider: CatalogProviderRecord): ProviderSummary {
  return {
    id: String(provider._id),
    name: String(provider.name ?? ''),
    type: String(provider.type ?? 'OpenAI'),
    isEnabled: provider.isEnabled !== false,
    scope: normalizeProviderScope(provider.scope),
  };
}

function requireWorkspaceContext() {
  const ctx = getWorkspaceContext();
  if (!ctx) {
    throw createBotError(BOT_ERRORS.workspaceNotFound);
  }
  return ctx;
}

function modelVisibleInContext(
  model: { scope?: string | null; tenantId?: unknown; workspaceId?: unknown },
  ctx: { tenantId: string; visibleWorkspaceIds: string[] },
): boolean {
  if (model.scope === 'global') return true;
  if (model.tenantId == null || model.workspaceId == null) return false;
  return (
    String(model.tenantId) === ctx.tenantId &&
    ctx.visibleWorkspaceIds.includes(String(model.workspaceId))
  );
}

function toResolvedModel(
  model: Pick<CatalogModelRecord, '_id' | 'name' | 'providerId' | 'scope'>,
): ResolvedBotModel {
  return {
    id: String(model._id),
    name: model.name,
    providerId: String(model.providerId),
    scope: model.scope === 'global' ? 'global' : 'user',
  };
}

export class BotModelCatalogService {
  /**
   * 读取当前工作区上下文的网关可调用模型目录（无缓存，实时查库）。
   * 模型与供应商各一次批量查询；user 模型按 tenantId + visibleWorkspaceIds 显式收敛。
   */
  async catalog(): Promise<BotModelCatalogResult> {
    const ctx = requireWorkspaceContext();
    const visibleWorkspaceIds = sharedVisibleWorkspaceIds(ctx);
    const models = await Model.find({
      isEnabled: true,
      $or: [
        { scope: 'global' },
        { scope: 'user' },
        { scope: { $exists: false } },
      ],
    }).lean();

    const providerIds = [
      ...new Set(
        models
          .map((model) => (model.providerId != null ? String(model.providerId) : null))
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    const providers =
      providerIds.length > 0
        ? await Provider.find({ _id: { $in: providerIds } })
            .select('name type isEnabled scope tenantId workspaceId')
            .lean()
        : [];

    const providerById = new Map<string, CatalogProviderRecord>();
    for (const provider of providers) {
      providerById.set(String(provider._id), provider as unknown as CatalogProviderRecord);
    }

    const { catalog, rejected } = resolveGatewayCatalog<CatalogModelRecord, CatalogProviderRecord>({
      models: models as unknown as CatalogModelRecord[],
      providers: [...providerById.values()],
      tenantId: ctx.tenantId,
      visibleWorkspaceIds,
    });
    return { catalog, rejected, providerById };
  }

  /**
   * GraphQL `botModelCandidates`：仅返回胜出且可调用的模型，按默认选型顺序，
   * 投影为 Model 形状并预装配 provider 摘要（global 恒 null；不逐条查库）。
   */
  async listCandidates(): Promise<BotModelCandidateView[]> {
    const { catalog, providerById } = await this.catalog();
    return catalog.map((entry) => {
      const mapped = mapModel(entry.model as unknown as Record<string, unknown>);
      let provider: ProviderSummary | null = null;
      if (entry.scope !== 'global') {
        const raw = providerById.get(String(entry.model.providerId));
        provider = raw ? toProviderSummary(raw) : null;
      }
      return { ...mapped, provider };
    });
  }

  /**
   * 保存校验（createBot/updateBot 显式 defaultModelId）：
   * - 非法 id / 不存在 / 不可见 → `model not found`（不泄露存在性）；
   * - 可见但不在可调用目录（禁用/供应商不可用/未定价/被遮蔽等）→ `MODEL_UNAVAILABLE`。
   */
  async validateDefaultModel(modelId: string): Promise<ResolvedBotModel> {
    const ctx = requireWorkspaceContext();
    const visibleWorkspaceIds = sharedVisibleWorkspaceIds(ctx);
    if (!modelId || !mongoose.isValidObjectId(modelId)) {
      throw createBotError(BOT_ERRORS.modelNotFound);
    }
    const model = (await Model.findOne({ _id: modelId }).lean()) as unknown as
      | CatalogModelRecord
      | null;
    if (
      !model ||
      !modelVisibleInContext(model, { tenantId: ctx.tenantId, visibleWorkspaceIds })
    ) {
      throw createBotError(BOT_ERRORS.modelNotFound);
    }
    if (model.isEnabled === false) {
      throw createBotError(BOT_ERRORS.modelUnavailable);
    }
    const { catalog } = await this.catalog();
    const hit = catalog.find((entry) => String(entry.model._id) === String(model._id));
    if (!hit) {
      throw createBotError(BOT_ERRORS.modelUnavailable);
    }
    return toResolvedModel(hit.model);
  }

  /**
   * 运行时解析（HostedRunner / distill）：
   * - 显式 defaultModelId：不存在/不可见/禁用/供应商不可用/被遮蔽 → MODEL_NOT_FOUND；
   *   仅目标本身为未定价/定价不完整的 global 胜出者 → MODEL_NOT_PRICED；
   * - 未指定：取可调用目录第一项；空目录 → MODEL_UNAVAILABLE。
   */
  async resolveRuntimeModel(defaultModelId?: string | null): Promise<ResolvedBotModel> {
    const ctx = requireWorkspaceContext();
    const visibleWorkspaceIds = sharedVisibleWorkspaceIds(ctx);
    if (defaultModelId) {
      if (!mongoose.isValidObjectId(defaultModelId)) {
        throw new ModelResolutionError('MODEL_NOT_FOUND');
      }
      const model = (await Model.findOne({ _id: defaultModelId }).lean()) as unknown as
        | CatalogModelRecord
        | null;
      if (
        !model ||
        !modelVisibleInContext(model, { tenantId: ctx.tenantId, visibleWorkspaceIds }) ||
        model.isEnabled === false
      ) {
        throw new ModelResolutionError('MODEL_NOT_FOUND');
      }
      const { catalog, rejected } = await this.catalog();
      const hit = catalog.find((entry) => String(entry.model._id) === String(model._id));
      if (hit) return toResolvedModel(hit.model);
      const rejection = rejected[model.name];
      if (
        rejection &&
        rejection.winnerId === String(model._id) &&
        rejection.reason === 'MODEL_NOT_PRICED'
      ) {
        throw new ModelResolutionError('MODEL_NOT_PRICED');
      }
      throw new ModelResolutionError('MODEL_NOT_FOUND');
    }
    const { catalog } = await this.catalog();
    const first = catalog[0];
    if (!first) {
      throw new ModelResolutionError('MODEL_UNAVAILABLE');
    }
    return toResolvedModel(first.model);
  }
}

export const botModelCatalog = new BotModelCatalogService();

export type { ModelResolutionErrorCode };
