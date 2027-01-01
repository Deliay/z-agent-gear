import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { Workspace } from '../models/workspace.js';

export type GatewayKeyScope = 'cloud_host' | 'session';

export interface GatewayModelScopeInput {
  keyScope: GatewayKeyScope;
  tenantId?: string | null;
  workspaceId?: string | null;
  /** 仅用于告警日志定位（不记录 Key 明文）。 */
  billingKeyId?: string | null;
}

export interface GatewayModelScope {
  keyScope: GatewayKeyScope;
  tenantId: string | null;
  workspaceId: string | null;
  visibleWorkspaceIds: string[];
}

export interface GatewayModelScopeResolverDeps {
  logger?: ObservationLogger;
}

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

function normalizeId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const s = String(value);
  return s.length > 0 ? s : null;
}

/**
 * 从 `session` / `cloud_host` Key 绑定的会话/云容器读取作用域，推导用户模型可见工作区集合：
 * - 缺失/非法 tenantId 或 workspaceId → fail-closed（visibleWorkspaceIds = []）；
 * - 当前工作区必须存在且归属该租户（跨租户/不存在同样 fail-closed）；
 * - 当前工作区为租户 global → [workspaceId]；
 * - 普通工作区 → [workspaceId, 租户全局工作区 id]；查不到全局工作区时退化为 [workspaceId] 并 warn。
 *
 * 不缓存；每次请求随鉴权阶段读取的字段解析。`account` Key 不调用本解析器。
 */
export class GatewayModelScopeResolver {
  private readonly deps: GatewayModelScopeResolverDeps;

  constructor(deps: GatewayModelScopeResolverDeps = {}) {
    this.deps = deps;
  }

  private get log(): ObservationLogger {
    return this.deps.logger ?? rootLogger.child({ component: 'gateway-model-scope' });
  }

  private warn(
    input: GatewayModelScopeInput,
    reason: string,
    extra: Record<string, unknown> = {},
  ): void {
    this.log.warn(
      {
        billingKeyId: input.billingKeyId ?? null,
        scope: input.keyScope,
        reason,
        tenantId: normalizeId(input.tenantId),
        workspaceId: normalizeId(input.workspaceId),
        ...extra,
      },
      'gateway.model_scope_unresolved',
    );
  }

  async resolve(input: GatewayModelScopeInput): Promise<GatewayModelScope> {
    const tenantId = normalizeId(input.tenantId);
    const workspaceId = normalizeId(input.workspaceId);
    const base = { keyScope: input.keyScope, tenantId, workspaceId };

    if (!tenantId) {
      this.warn(input, 'missing_tenant');
      return { ...base, visibleWorkspaceIds: [] };
    }
    if (!OBJECT_ID_RE.test(tenantId)) {
      this.warn(input, 'invalid_tenant');
      return { ...base, visibleWorkspaceIds: [] };
    }
    if (!workspaceId) {
      this.warn(input, 'missing_workspace');
      return { ...base, visibleWorkspaceIds: [] };
    }
    if (!OBJECT_ID_RE.test(workspaceId)) {
      this.warn(input, 'invalid_workspace');
      return { ...base, visibleWorkspaceIds: [] };
    }

    try {
      const current = await Workspace.findOne({ _id: workspaceId, tenantId })
        .select({ _id: 1, type: 1 })
        .lean<{ _id: unknown; type?: string | null } | null>();
      if (!current) {
        this.warn(input, 'workspace_not_found');
        return { ...base, visibleWorkspaceIds: [] };
      }
      if (current.type === 'global') {
        return { ...base, visibleWorkspaceIds: [workspaceId] };
      }
      const globalWorkspace = await Workspace.findOne({ tenantId, type: 'global' })
        .select({ _id: 1 })
        .lean<{ _id: unknown } | null>();
      if (!globalWorkspace) {
        this.warn(input, 'global_workspace_not_found');
        return { ...base, visibleWorkspaceIds: [workspaceId] };
      }
      const globalId = String(globalWorkspace._id);
      const visibleWorkspaceIds =
        globalId === workspaceId ? [workspaceId] : [workspaceId, globalId];
      return { ...base, visibleWorkspaceIds };
    } catch (err) {
      this.warn(input, 'workspace_lookup_failed', { err });
      return { ...base, visibleWorkspaceIds: [] };
    }
  }
}

export const gatewayModelScopeResolver = new GatewayModelScopeResolver();
