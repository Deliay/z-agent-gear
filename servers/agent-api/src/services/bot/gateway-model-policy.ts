/**
 * 网关可调用模型纯策略（无 IO / 无框架依赖）。
 *
 * 与 `servers/admin-api/src/services/gateway-model-policy.ts` 保持同口径，
 * 由 `contracts/fixtures/gateway-model-policy-vectors.json` 共享向量约束两端结果一致。
 *
 * 规则：
 * - 候选集：启用 global 模型 ∪ 调用方作用域内（tenantId 匹配且 workspaceId ∈ visibleWorkspaceIds）
 *   的启用 user（含存量缺省 scope）模型；作用域缺失/非法时仅剩 global。
 * - 名称解析：按 name 精确分组；启用 global 优先且唯一；否则 user 按
 *   sortOrder asc → createdAt asc → _id asc 取第一条。
 * - 可调用：供应商存在且 isEnabled !== false（user 供应商需位于同作用域）；
 *   global 要求 pricing 对象存在且（isBillable === false 或三项单价至少一项 > 0）；
 *   user 不要求定价。
 * - 胜出者不可调用时该名称整体不可用（rejected，含 winnerId），不回退下位同名模型。
 * - 输出 catalog 排序：global 优先 → sortOrder asc → createdAt asc → _id asc。
 */

export type GatewayUnavailableReason = 'MODEL_NOT_FOUND' | 'MODEL_NOT_PRICED';
export type GatewayModelScopeKind = 'global' | 'user';

export interface GatewayPricingLike {
  inputPerMillion?: number | null;
  cachedInputPerMillion?: number | null;
  outputPerMillion?: number | null;
  isBillable?: boolean | null;
}

export interface GatewayModelLike {
  _id: unknown;
  name: string;
  providerId: unknown;
  scope?: string | null;
  isEnabled?: boolean | null;
  sortOrder?: number | null;
  createdAt?: Date | string | null;
  tenantId?: unknown;
  workspaceId?: unknown;
  pricing?: GatewayPricingLike | null;
}

export interface GatewayProviderLike {
  _id: unknown;
  name?: string | null;
  type?: string | null;
  isEnabled?: boolean | null;
  scope?: string | null;
  tenantId?: unknown;
  workspaceId?: unknown;
}

export interface GatewayModelScopeInput {
  tenantId?: string | null;
  visibleWorkspaceIds?: readonly string[] | null;
}

export interface GatewayPolicyInput extends GatewayModelScopeInput {
  models?: readonly GatewayModelLike[] | null;
  providers?: readonly GatewayProviderLike[] | null;
}

export interface GatewayCatalogEntry<
  TModel extends GatewayModelLike = GatewayModelLike,
  TProvider extends GatewayProviderLike = GatewayProviderLike,
> {
  model: TModel;
  provider: TProvider;
  scope: GatewayModelScopeKind;
  id: string;
  name: string;
}

export interface GatewayRejection {
  reason: GatewayUnavailableReason;
  winnerId: string;
}

export interface GatewayPolicyResult<
  TModel extends GatewayModelLike = GatewayModelLike,
  TProvider extends GatewayProviderLike = GatewayProviderLike,
> {
  catalog: Array<GatewayCatalogEntry<TModel, TProvider>>;
  rejected: Record<string, GatewayRejection>;
}

export interface GatewayModelEvaluation {
  callable: boolean;
  reason: GatewayUnavailableReason | null;
  scope: GatewayModelScopeKind;
}

export function normalizeGatewayModelScope(scope: unknown): GatewayModelScopeKind {
  return scope === 'global' ? 'global' : 'user';
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toTime(value: unknown): number {
  if (!value) return 0;
  const t = value instanceof Date ? value.getTime() : new Date(value as string | number).getTime();
  return Number.isFinite(t) ? t : 0;
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function isGatewayPricingUsable(pricing: GatewayPricingLike | null | undefined): boolean {
  if (!pricing || typeof pricing !== 'object' || Array.isArray(pricing)) return false;
  if (pricing.isBillable === false) return true;
  return (
    toFiniteNumber(pricing.inputPerMillion) > 0 ||
    toFiniteNumber(pricing.cachedInputPerMillion) > 0 ||
    toFiniteNumber(pricing.outputPerMillion) > 0
  );
}

function isProviderInCallerScope(
  provider: GatewayProviderLike,
  tenantId: string | null,
  visibleWorkspaceIds: ReadonlySet<string>,
): boolean {
  const providerScope = provider.scope ?? null;
  if (providerScope === 'global') return false;
  const providerTenant = provider.tenantId != null ? String(provider.tenantId) : null;
  const providerWorkspace = provider.workspaceId != null ? String(provider.workspaceId) : null;
  if (tenantId && providerTenant !== null && providerTenant !== tenantId) return false;
  if (providerWorkspace !== null && !visibleWorkspaceIds.has(providerWorkspace)) return false;
  // 明确标注为 user 作用域但既无租户也无工作区的脏/历史供应商：存在调用方作用域时 fail-closed。
  if (providerScope === 'user' && providerTenant === null && providerWorkspace === null) {
    return !tenantId && visibleWorkspaceIds.size === 0;
  }
  return true;
}

export function evaluateGatewayModel(
  model: GatewayModelLike,
  provider: GatewayProviderLike | null | undefined,
  scopeInput: GatewayModelScopeInput = {},
): GatewayModelEvaluation {
  const scope = normalizeGatewayModelScope(model.scope);
  if (!provider || provider.isEnabled === false) {
    return { callable: false, reason: 'MODEL_NOT_FOUND', scope };
  }
  const tenantId = scopeInput.tenantId != null ? String(scopeInput.tenantId) : null;
  const visible = new Set((scopeInput.visibleWorkspaceIds ?? []).map((id) => String(id)));
  if (scope === 'user' && !isProviderInCallerScope(provider, tenantId, visible)) {
    return { callable: false, reason: 'MODEL_NOT_FOUND', scope };
  }
  if (scope === 'global' && !isGatewayPricingUsable(model.pricing)) {
    return { callable: false, reason: 'MODEL_NOT_PRICED', scope };
  }
  return { callable: true, reason: null, scope };
}

function compareModelsForGroup(a: GatewayModelLike, b: GatewayModelLike): number {
  const orderA = toFiniteNumber(a.sortOrder);
  const orderB = toFiniteNumber(b.sortOrder);
  if (orderA !== orderB) return orderA - orderB;
  const timeA = toTime(a.createdAt);
  const timeB = toTime(b.createdAt);
  if (timeA !== timeB) return timeA - timeB;
  return compareText(String(a._id), String(b._id));
}

function compareCatalogEntries(a: GatewayCatalogEntry, b: GatewayCatalogEntry): number {
  const scopeA = a.scope === 'global' ? 0 : 1;
  const scopeB = b.scope === 'global' ? 0 : 1;
  if (scopeA !== scopeB) return scopeA - scopeB;
  return compareModelsForGroup(a.model, b.model);
}

function isUserModelVisible(
  model: GatewayModelLike,
  tenantId: string | null,
  visibleWorkspaceIds: ReadonlySet<string>,
): boolean {
  if (!tenantId || visibleWorkspaceIds.size === 0) return false;
  if (model.tenantId == null || model.workspaceId == null) return false;
  return (
    String(model.tenantId) === tenantId &&
    visibleWorkspaceIds.has(String(model.workspaceId))
  );
}

export function resolveGatewayCatalog<TModel extends GatewayModelLike, TProvider extends GatewayProviderLike>(
  input: GatewayPolicyInput & { models?: readonly TModel[] | null; providers?: readonly TProvider[] | null },
): GatewayPolicyResult<TModel, TProvider> {
  const tenantId = input.tenantId != null ? String(input.tenantId) : null;
  const visibleWorkspaceIds = new Set(
    (input.visibleWorkspaceIds ?? []).map((id) => String(id)),
  );
  const providersByModel = new Map<string, TProvider>();
  for (const provider of input.providers ?? []) {
    if (!provider || provider._id == null) continue;
    providersByModel.set(String(provider._id), provider);
  }

  const groups = new Map<string, { globals: TModel[]; users: TModel[] }>();
  for (const model of input.models ?? []) {
    if (!model || model.isEnabled !== true) continue;
    if (typeof model.name !== 'string' || model.name.length === 0) continue;
    const scope = normalizeGatewayModelScope(model.scope);
    if (scope === 'user' && !isUserModelVisible(model, tenantId, visibleWorkspaceIds)) continue;
    let group = groups.get(model.name);
    if (!group) {
      group = { globals: [], users: [] };
      groups.set(model.name, group);
    }
    if (scope === 'global') group.globals.push(model);
    else group.users.push(model);
  }

  const catalog: Array<GatewayCatalogEntry<TModel, TProvider>> = [];
  const rejected: Record<string, GatewayRejection> = {};

  for (const [name, group] of groups) {
    const pool = group.globals.length > 0 ? group.globals : group.users;
    const sorted = [...pool].sort(compareModelsForGroup);
    const winner = sorted[0];
    const provider = providersByModel.get(String(winner.providerId)) ?? null;
    const evaluation = evaluateGatewayModel(winner, provider, {
      tenantId,
      visibleWorkspaceIds: [...visibleWorkspaceIds],
    });
    if (!evaluation.callable || !provider) {
      rejected[name] = {
        reason: evaluation.reason ?? 'MODEL_NOT_FOUND',
        winnerId: String(winner._id),
      };
      continue;
    }
    catalog.push({
      model: winner,
      provider,
      scope: evaluation.scope,
      id: String(winner._id),
      name,
    });
  }

  catalog.sort(compareCatalogEntries);
  return { catalog, rejected };
}
