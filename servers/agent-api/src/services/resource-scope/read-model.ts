import mongoose from 'mongoose';
import { ResourceScope, type ResourceScopeRootKind } from '../../models/resource-scope.js';
import { Session } from '../../models/session.js';
import { Gateway } from '../../models/gateway.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Workgroup } from '../../models/workgroup.js';
import { Controller } from '../../models/controller.js';
import { config } from '../../config/index.js';
import { buildGatewayEndpoint } from '../gateway-endpoint.js';
import {
  deriveCanRelease,
  deriveCanRetryRelease,
  deriveResourceUnreleased,
  deriveRuntimeProjection,
  type ScopeLike,
} from './state-machine.js';

type Doc = Record<string, unknown>;

export interface ResourceScopeViewModel {
  id: string;
  rootKind: ResourceScopeRootKind;
  rootId: string;
  rootName: string;
  controllerId: string;
  isolationMode: string;
  status: string;
  degradeReason: string | null;
  releaseError: string | null;
  activeSessionCount: number;
  children: Array<{ kind: ResourceScopeRootKind; id: string; name: string }>;
  gateways: Array<Record<string, unknown>>;
  staleBindings: Array<{
    controllerId: string;
    controllerName: string | null;
    status: string;
    error: string | null;
    recordedAt: string;
  }>;
  canRelease: boolean;
  canRetryRelease: boolean;
  resourceUnreleased: boolean;
  runtime: { cgroupV2: boolean; dockerProxy: boolean } | null;
  releasedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString();
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export interface ResourceUnreleasedRootLike {
  id?: string;
  _id?: unknown;
  resourceScopeId?: unknown;
  resourceScopeRelation?: string | null;
}

function rootKey(root: ResourceUnreleasedRootLike): string {
  return String(root.id ?? root._id ?? '');
}

/**
 * 仅对 OWNED 根批量派生 resourceUnreleased；INHERITED / 共享模式恒 false。
 * 单次 $in 查询，查询次数与根数量无关。
 */
export async function loadResourceUnreleasedForOwned(
  _rootKind: ResourceScopeRootKind,
  roots: ResourceUnreleasedRootLike[],
): Promise<Map<string, boolean>> {
  const result = new Map<string, boolean>();
  if (roots.length === 0) return result;
  const ownedRoots: Array<{ key: string; scopeId: string }> = [];
  for (const root of roots) {
    const key = rootKey(root);
    if (root.resourceScopeRelation === 'OWNED' && root.resourceScopeId) {
      ownedRoots.push({ key, scopeId: String(root.resourceScopeId) });
      result.set(key, false);
    } else {
      result.set(key, false);
    }
  }
  if (ownedRoots.length === 0) return result;
  const scopeIds = [...new Set(ownedRoots.map((item) => item.scopeId))];
  const scopes = await ResourceScope.find({ _id: { $in: scopeIds } })
    .select('_id status staleBindings')
    .lean();
  const byScopeId = new Map(scopes.map((scope) => [String(scope._id), scope as unknown as ScopeLike]));
  for (const item of ownedRoots) {
    const scope = byScopeId.get(item.scopeId);
    if (!scope) continue;
    result.set(item.key, deriveResourceUnreleased(scope.status, scope.staleBindings));
  }
  return result;
}

/** 数据加载器批量口径：按根实体 id 集合一次 $in 查询并派生 resourceUnreleased。 */
export async function loadResourceUnreleasedByRootIds(
  rootIds: string[],
): Promise<Map<string, boolean>> {
  const ids = [...new Set(rootIds.filter(Boolean))];
  const result = new Map<string, boolean>();
  for (const id of ids) result.set(id, false);
  const validIds = ids.filter((id) => mongoose.isValidObjectId(id));
  if (validIds.length === 0) return result;
  const scopes = await ResourceScope.find({ rootId: { $in: validIds } })
    .select('rootId status staleBindings')
    .lean();
  for (const scope of scopes as unknown as Array<ScopeLike & { rootId: unknown }>) {
    result.set(
      String(scope.rootId),
      deriveResourceUnreleased(scope.status, scope.staleBindings),
    );
  }
  return result;
}

/**
 * 详情读模型批量装配：固定查询次数（scopes / active session 聚合 / 子流程 / 子组 / gateway /
 * 根最新名称 / controllers），不随 children/gateway 数量线性增长。
 */
export async function loadScopeSummaries(
  scopeIds: string[],
): Promise<Map<string, ResourceScopeViewModel>> {
  const ids = [...new Set(scopeIds.filter(Boolean))];
  const result = new Map<string, ResourceScopeViewModel>();
  if (ids.length === 0) return result;

  const scopes = await ResourceScope.find({ _id: { $in: ids } }).lean();
  if (scopes.length === 0) return result;

  const loadedIds = scopes.map((scope) => scope._id);
  const tenantIds = Array.from(
    new Map(scopes.map((scope) => [String(scope.tenantId), scope.tenantId])).values(),
  );
  const workflowRootIds = scopes
    .filter((scope) => scope.rootKind === 'WORKFLOW')
    .map((scope) => scope.rootId);
  const workgroupRootIds = scopes
    .filter((scope) => scope.rootKind === 'WORKGROUP')
    .map((scope) => scope.rootId);
  const controllerIds = [
    ...new Set(
      scopes.flatMap((scope) =>
        (scope.staleBindings ?? []).map((binding) => String(binding.controllerId)),
      ),
    ),
  ];

  const [
    activeCounts,
    childWorkflows,
    childWorkgroups,
    gateways,
    rootWorkflows,
    rootWorkgroups,
    controllers,
  ] = await Promise.all([
    Session.aggregate<{ _id: unknown; count: number }>([
      {
        $match: {
          resourceScopeId: { $in: loadedIds },
          tenantId: { $in: tenantIds },
          status: { $nin: ['ended'] },
        },
      },
      { $group: { _id: '$resourceScopeId', count: { $sum: 1 } } },
    ]).catch(() => [] as Array<{ _id: unknown; count: number }>),
    WorkflowInstance.find({
      resourceScopeId: { $in: loadedIds },
      tenantId: { $in: tenantIds },
      deletedAt: null,
    })
      .select('_id name resourceScopeId')
      .lean(),
    Workgroup.find({
      resourceScopeId: { $in: loadedIds },
      tenantId: { $in: tenantIds },
      deletedAt: null,
    })
      .select('_id name resourceScopeId')
      .lean(),
    Gateway.find({
      resourceScopeId: { $in: loadedIds },
      tenantId: { $in: tenantIds },
    }).lean(),
    workflowRootIds.length
      ? WorkflowInstance.find({
          _id: { $in: workflowRootIds },
          tenantId: { $in: tenantIds },
        })
          .select('_id name')
          .lean()
      : Promise.resolve([]),
    workgroupRootIds.length
      ? Workgroup.find({
          _id: { $in: workgroupRootIds },
          tenantId: { $in: tenantIds },
        })
          .select('_id name')
          .lean()
      : Promise.resolve([]),
    controllerIds.length
      ? Controller.find({
          _id: { $in: controllerIds },
          tenantId: { $in: tenantIds },
        })
          .select('_id name')
          .lean()
      : Promise.resolve([]),
  ]);

  const activeByScope = new Map(
    activeCounts.map((row) => [String(row._id), Number(row.count) || 0]),
  );
  const rootNameByKindId = new Map<string, string>();
  for (const row of rootWorkflows) {
    rootNameByKindId.set(`WORKFLOW:${String(row._id)}`, String(row.name));
  }
  for (const row of rootWorkgroups) {
    rootNameByKindId.set(`WORKGROUP:${String(row._id)}`, String(row.name));
  }
  const controllerNames = new Map(controllers.map((row) => [String(row._id), String(row.name)]));

  const gatewaysByScope = new Map<string, Doc[]>();
  for (const gateway of gateways) {
    const key = String(gateway.resourceScopeId);
    const list = gatewaysByScope.get(key) ?? [];
    const controllerId = String(gateway.controllerId);
    const name = String(gateway.name);
    list.push({
      id: String(gateway._id),
      controllerId,
      name,
      port: gateway.port,
      status: gateway.status,
      createdAt: toIso(gateway.createdAt),
      endpoint: buildGatewayEndpoint(config.publicBaseUrl, controllerId, name),
      resourceScopeId: key,
    });
    gatewaysByScope.set(key, list);
  }

  const childrenByScope = new Map<string, Array<{ kind: ResourceScopeRootKind; id: string; name: string }>>();
  const addChild = (scopeId: string, child: { kind: ResourceScopeRootKind; id: string; name: string }) => {
    const list = childrenByScope.get(scopeId) ?? [];
    list.push(child);
    childrenByScope.set(scopeId, list);
  };

  for (const scope of scopes) {
    const key = String(scope._id);
    for (const child of childWorkflows) {
      if (String(child.resourceScopeId) !== key) continue;
      if (String(child._id) === String(scope.rootId)) continue;
      addChild(key, { kind: 'WORKFLOW', id: String(child._id), name: String(child.name) });
    }
    for (const child of childWorkgroups) {
      if (String(child.resourceScopeId) !== key) continue;
      if (String(child._id) === String(scope.rootId)) continue;
      addChild(key, { kind: 'WORKGROUP', id: String(child._id), name: String(child.name) });
    }
  }

  for (const scope of scopes as unknown as ScopeLike[]) {
    const id = String(scope._id);
    const rootKind = scope.rootKind;
    const rootId = String(scope.rootId);
    const staleBindings = [...(scope.staleBindings ?? [])]
      .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime())
      .map((binding) => ({
        controllerId: String(binding.controllerId),
        controllerName: controllerNames.get(String(binding.controllerId)) ?? null,
        status: binding.status,
        error: binding.error ?? null,
        recordedAt: toIso(binding.recordedAt) ?? new Date(0).toISOString(),
      }));
    result.set(id, {
      id,
      rootKind,
      rootId,
      rootName: rootNameByKindId.get(`${rootKind}:${rootId}`) ?? scope.rootName,
      controllerId: String(scope.controllerId),
      isolationMode: scope.isolationMode,
      status: scope.status,
      degradeReason: scope.degradeReason ?? null,
      releaseError: scope.releaseError ?? null,
      activeSessionCount: activeByScope.get(id) ?? 0,
      children: childrenByScope.get(id) ?? [],
      gateways: gatewaysByScope.get(id) ?? [],
      staleBindings,
      canRelease: deriveCanRelease(scope.status),
      canRetryRelease: deriveCanRetryRelease(scope.status, scope.staleBindings),
      resourceUnreleased: deriveResourceUnreleased(scope.status, scope.staleBindings),
      runtime: deriveRuntimeProjection(scope),
      releasedAt: toIso(scope.releasedAt),
      createdAt: toIso(scope.createdAt) ?? '',
      updatedAt: toIso(scope.updatedAt) ?? '',
    });
  }
  return result;
}
