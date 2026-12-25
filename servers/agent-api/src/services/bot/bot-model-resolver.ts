import mongoose from 'mongoose';
import { Model } from '../../models/model.js';
import { BOT_ERRORS, createBotError } from './bot-errors.js';

export interface ResolvedBotModel {
  id: string;
  name: string;
  providerId: string;
  scope: string;
}

export interface BotModelCandidate {
  _id: unknown;
  name: string;
  providerId: unknown;
  scope?: string | null;
  sortOrder?: number | null;
  createdAt?: Date | string | null;
  isEnabled?: boolean | null;
}

/**
 * 确定性默认模型排序：
 * scope='global' 优先 → sortOrder 升序 → createdAt 升序 → _id 升序。
 */
export function selectDefaultBotModel(candidates: readonly BotModelCandidate[]): ResolvedBotModel | null {
  const enabled = candidates.filter((m) => m.isEnabled !== false);
  if (enabled.length === 0) return null;

  const sorted = [...enabled].sort((a, b) => {
    const aGlobal = a.scope === 'global' ? 0 : 1;
    const bGlobal = b.scope === 'global' ? 0 : 1;
    if (aGlobal !== bGlobal) return aGlobal - bGlobal;

    const aOrder = typeof a.sortOrder === 'number' ? a.sortOrder : 0;
    const bOrder = typeof b.sortOrder === 'number' ? b.sortOrder : 0;
    if (aOrder !== bOrder) return aOrder - bOrder;

    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (aTime !== bTime) return aTime - bTime;

    return String(a._id).localeCompare(String(b._id));
  });

  const best = sorted[0];
  return {
    id: String(best._id),
    name: best.name,
    providerId: String(best.providerId),
    scope: best.scope ?? 'user',
  };
}

export async function resolveBotModel(defaultModelId?: string | null): Promise<ResolvedBotModel> {
  if (defaultModelId) {
    if (!mongoose.isValidObjectId(defaultModelId)) {
      throw createBotError(BOT_ERRORS.modelNotFound);
    }
    const model = await Model.findOne({ _id: defaultModelId, isEnabled: true }).lean();
    if (!model) {
      throw createBotError(BOT_ERRORS.modelNotFound);
    }
    return {
      id: String(model._id),
      name: model.name,
      providerId: String(model.providerId),
      scope: model.scope ?? 'user',
    };
  }

  const candidates = await Model.find({ isEnabled: true }).lean();
  const picked = selectDefaultBotModel(candidates as BotModelCandidate[]);
  if (!picked) {
    throw createBotError(BOT_ERRORS.modelUnavailable);
  }
  return picked;
}

export async function assertBotModelVisible(modelId: string): Promise<ResolvedBotModel> {
  return resolveBotModel(modelId);
}
