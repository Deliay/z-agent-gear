import mongoose from 'mongoose';
import {
  ResourceScope,
  type ResourceScopeIsolationMode,
  type ResourceScopeRelation,
  type ResourceScopeRootKind,
  type ResourceScopeStatus,
} from '../../models/resource-scope.js';
import { Controller } from '../../models/controller.js';
import { Session } from '../../models/session.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Workgroup } from '../../models/workgroup.js';
import { KeyedMutex } from '../keyed-mutex.js';
import { getWorkspaceContext } from '../workspace-context.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { withSpan } from '../../observability/trace.js';
import { ResourceScopeError } from './errors.js';
import {
  PROVISIONING_SOURCES,
  RELEASE_TRANSITION_SOURCES,
  deriveCanRelease,
  deriveCanRetryRelease,
  deriveResourceUnreleased,
  deriveRuntimeProjection,
  hasFailedStaleBinding,
  mergeStaleBinding,
  nextStaleBindingMerge,
  resolveDefaultIsolationMode,
  resolveRetryMode,
  type ScopeLike,
  type StaleBindingLike,
} from './state-machine.js';
import {
  SCOPE_INIT_TIMEOUT_MS,
  SCOPE_RELEASE_TIMEOUT_MS,
  sendScopeCommandAndWait,
} from './command-client.js';
import { cleanupPlatformResources } from './platform-cleanup.js';
import {
  loadResourceUnreleasedForOwned,
  loadScopeSummaries,
  type ResourceScopeViewModel,
} from './read-model.js';

const log = rootLogger.child({ component: 'resource-scope' });
const scopeMutex = new KeyedMutex();

export type CreationOrigin = 'USER' | 'SESSION' | 'AUTOMATION' | 'ISSUE_TRIGGER';

export interface ResolveRootInput {
  origin?: CreationOrigin | null;
  userId: string;
  tenantId?: string | null;
  resourceWorkspaceId?: string | null;
  rootKind: ResourceScopeRootKind;
  rootId: string;
  rootName: string;
  controllerId: string;
  controllerType?: string | null;
  isolationMode?: ResourceScopeIsolationMode | null;
  callerSessionId?: string | null;
}

export interface ResolveRootResult {
  resourceScopeId: string | null;
  resourceScopeRelation: ResourceScopeRelation | null;
  isolationMode: ResourceScopeIsolationMode;
}

export interface EnsureProvisionedOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
}

function asObjectId(value: string): mongoose.Types.ObjectId {
  return new mongoose.Types.ObjectId(value);
}

function toScopeLike(doc: Record<string, unknown>): ScopeLike {
  return doc as unknown as ScopeLike;
}

class ResourceScopeService {
  /** 归属判定与递归继承：USER / ISSUE_TRIGGER 根可建域；SESSION 继承；AUTOMATION 不建域。 */
  async resolveRootForCreation(input: ResolveRootInput): Promise<ResolveRootResult> {
    const origin: CreationOrigin = input.origin ?? 'AUTOMATION';
    if (origin === 'AUTOMATION') {
      return { resourceScopeId: null, resourceScopeRelation: null, isolationMode: 'SHARED' };
    }

    if (origin === 'SESSION') {
      if (!input.callerSessionId) {
        return { resourceScopeId: null, resourceScopeRelation: null, isolationMode: 'SHARED' };
      }
      const caller = await Session.findById(input.callerSessionId)
        .select('resourceScopeId controllerId')
        .lean();
      if (!caller?.resourceScopeId) {
        return { resourceScopeId: null, resourceScopeRelation: null, isolationMode: 'SHARED' };
      }
      const scope = await ResourceScope.findById(caller.resourceScopeId).lean();
      if (!scope) {
        return { resourceScopeId: null, resourceScopeRelation: null, isolationMode: 'SHARED' };
      }
      if (String(scope.controllerId) !== String(input.controllerId)) {
        throw new ResourceScopeError(
          'RESOURCE_SCOPE_CONTROLLER_MISMATCH',
          '派生目标控制器与父资源进程域控制器不一致',
          {
            scopeControllerId: String(scope.controllerId),
            targetControllerId: String(input.controllerId),
          },
        );
      }
      return {
        resourceScopeId: String(scope._id),
        resourceScopeRelation: 'INHERITED',
        isolationMode: scope.isolationMode,
      };
    }

    // USER / ISSUE_TRIGGER：顶层根可创建新进程域
    const requested = input.isolationMode;
    if (requested === 'SHARED') {
      return { resourceScopeId: null, resourceScopeRelation: null, isolationMode: 'SHARED' };
    }
    const controller = await Controller.findById(input.controllerId)
      .select('_id type')
      .lean();
    const controllerType = input.controllerType ?? controller?.type ?? null;
    const mode = requested ?? resolveDefaultIsolationMode({ type: controllerType });
    if (mode === 'SHARED') {
      return { resourceScopeId: null, resourceScopeRelation: null, isolationMode: 'SHARED' };
    }

    const workspaceContext = getWorkspaceContext();
    const scopeId = new mongoose.Types.ObjectId();
    const tenantId = input.tenantId ?? workspaceContext?.tenantId ?? input.userId;
    const resourceWorkspaceId =
      input.resourceWorkspaceId !== undefined
        ? input.resourceWorkspaceId
        : workspaceContext?.id ?? null;
    await ResourceScope.create({
      _id: scopeId,
      userId: input.userId,
      tenantId,
      resourceWorkspaceId,
      rootKind: input.rootKind,
      rootId: input.rootId,
      rootName: input.rootName,
      controllerId: input.controllerId,
      isolationMode: 'SUB_WORKER',
      status: 'NONE',
      generation: 0,
      releaseAttempts: 0,
      staleBindings: [],
    });
    log.info(
      {
        resourceScopeId: scopeId.toString(),
        rootKind: input.rootKind,
        rootId: input.rootId,
        controllerId: input.controllerId,
      },
      'resource scope created',
    );
    return {
      resourceScopeId: scopeId.toString(),
      resourceScopeRelation: 'OWNED',
      isolationMode: 'SUB_WORKER',
    };
  }

  /** 根实体创建失败时反向清理已创建的 ResourceScope（防止孤儿 scope）。 */
  async deleteScope(scopeId: string): Promise<void> {
    await ResourceScope.deleteOne({ _id: scopeId });
  }

  async getScope(scopeId: string): Promise<Record<string, unknown> | null> {
    if (!mongoose.isValidObjectId(scopeId)) return null;
    return (await ResourceScope.findById(scopeId).lean()) as Record<string, unknown> | null;
  }

  async getByOwner(
    rootKind: ResourceScopeRootKind,
    rootId: string,
  ): Promise<Record<string, unknown> | null> {
    if (!mongoose.isValidObjectId(rootId)) return null;
    return (await ResourceScope.findOne({ rootKind, rootId }).lean()) as Record<string, unknown> | null;
  }

  /** 确保进程域已初始化：能力检查 → CAS → scope:init → 成功 ACTIVE / 失败 DEGRADED。 */
  async ensureProvisioned(
    scopeId: string,
    options: EnsureProvisionedOptions = {},
  ): Promise<Record<string, unknown> | null> {
    if (!mongoose.isValidObjectId(scopeId)) return null;
    return scopeMutex.runExclusive(scopeId, async () => {
      const scope = (await ResourceScope.findById(scopeId).lean()) as unknown as ScopeLike | null;
      if (!scope) return null;
      if (scope.status === 'ACTIVE' || scope.status === 'DEGRADED') {
        return scope as unknown as Record<string, unknown>;
      }
      if (!PROVISIONING_SOURCES.includes(scope.status)) {
        return scope as unknown as Record<string, unknown>;
      }
      return withSpan(
        'resource-scope.init',
        {
          resourceScopeId: scopeId,
          rootKind: scope.rootKind,
          status: scope.status,
          controllerId: String(scope.controllerId),
        },
        () => this.ensureProvisionedInternal(scope, options),
      );
    });
  }

  private async ensureProvisionedInternal(
    scope: ScopeLike,
    options: EnsureProvisionedOptions = {},
  ): Promise<Record<string, unknown> | null> {
      const controller = await Controller.findById(scope.controllerId)
        .select('type resourceScopeCapabilities')
        .lean();
      const capabilities = (controller as { resourceScopeCapabilities?: { supported?: boolean } } | null)
        ?.resourceScopeCapabilities;
      if (!capabilities || capabilities.supported !== true) {
        const degraded = await ResourceScope.findOneAndUpdate(
          { _id: scope._id, status: { $in: [...PROVISIONING_SOURCES] } },
          {
            $set: {
              status: 'DEGRADED',
              degradeReason:
                'RESOURCE_SCOPE_UNSUPPORTED: 控制器不支持进程域隔离，仅回收平台侧资源（会话 / 端口映射）',
              runtime: null,
              releaseError: null,
            },
          },
          { returnDocument: 'after' },
        ).lean();
        log.warn(
          {
            resourceScopeId: String(scope._id),
            controllerId: String(scope.controllerId),
            status: 'DEGRADED',
          },
          'resource-scope-init-degraded',
        );
        return (degraded ?? (await ResourceScope.findById(scope._id).lean())) as unknown as Record<string, unknown>;
      }

      const claimed = (await ResourceScope.findOneAndUpdate(
        { _id: scope._id, status: { $in: [...PROVISIONING_SOURCES] } },
        {
          $set: {
            status: 'PROVISIONING',
            degradeReason: null,
            runtime: null,
            releaseError: null,
          },
          $inc: { generation: 1 },
        },
        { returnDocument: 'after' },
      ).lean()) as unknown as ScopeLike | null;
      if (!claimed) {
        return (await ResourceScope.findById(scope._id).lean()) as unknown as Record<string, unknown>;
      }
      const generation = claimed.generation ?? 0;
      const result = await sendScopeCommandAndWait(
        {
          type: 'scope:init',
          controllerId: String(claimed.controllerId),
          scopeId: String(claimed._id),
          generation,
        },
        options.timeoutMs ?? SCOPE_INIT_TIMEOUT_MS,
        options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : undefined,
      );
      if (result.success) {
        const runtime = {
          generation,
          cgroupV2: result.runtime?.cgroupV2 === true,
          dockerProxy: result.runtime?.dockerProxy === true,
          proxySocket: result.runtime?.proxySocket ?? null,
          tmpPath: result.runtime?.tmpPath ?? null,
          boundAt: new Date(),
        };
        const activated = await ResourceScope.findOneAndUpdate(
          { _id: claimed._id, status: 'PROVISIONING' },
          { $set: { status: 'ACTIVE', degradeReason: null, runtime } },
          { returnDocument: 'after' },
        ).lean();
        if (activated) {
          log.info(
            {
              resourceScopeId: String(claimed._id),
              controllerId: String(claimed.controllerId),
              status: 'ACTIVE',
              generation,
            },
            'resource-scope-init-success',
          );
          return activated as unknown as Record<string, unknown>;
        }
        // CAS 失败（可能已被并发释放）：强制补偿重发幂等 scope:release（不因 RELEASED 短路）
        await this.forceCompensateRelease({
          scopeId: String(claimed._id),
          controllerId: String(claimed.controllerId),
          generation,
        });
        return (await ResourceScope.findById(claimed._id).lean()) as unknown as Record<string, unknown>;
      }
      const reason = result.error ?? 'RESOURCE_SCOPE_INIT_FAILED';
      const degraded = await ResourceScope.findOneAndUpdate(
        { _id: claimed._id, status: 'PROVISIONING' },
        { $set: { status: 'DEGRADED', degradeReason: reason, runtime: null } },
        { returnDocument: 'after' },
      ).lean();
      log.warn(
        {
          resourceScopeId: String(claimed._id),
          controllerId: String(claimed.controllerId),
          status: 'DEGRADED',
          errorCode: reason,
        },
        'resource-scope-init-degraded',
      );
      return (degraded ?? (await ResourceScope.findById(claimed._id).lean())) as unknown as Record<string, unknown>;
  }

  private async forceCompensateRelease(input: {
    scopeId: string;
    controllerId: string;
    generation: number;
  }): Promise<void> {
    try {
      const result = await sendScopeCommandAndWait(
        {
          type: 'scope:release',
          controllerId: input.controllerId,
          scopeId: input.scopeId,
          generation: input.generation,
        },
        SCOPE_RELEASE_TIMEOUT_MS,
      );
      log.warn(
        {
          resourceScopeId: input.scopeId,
          controllerId: input.controllerId,
          success: result.success,
          errorCode: result.error,
        },
        'resource-scope-init-cas-compensation',
      );
    } catch (err) {
      log.warn({ err, resourceScopeId: input.scopeId }, 'resource-scope compensation release failed');
    }
  }

  private async sendRelease(
    scopeId: string,
    controllerId: string,
    generation: number,
    timeoutMs = SCOPE_RELEASE_TIMEOUT_MS,
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const result = await sendScopeCommandAndWait(
        {
          type: 'scope:release',
          controllerId,
          scopeId,
          generation,
        },
        timeoutMs,
      );
      if (!result.success) return { success: false, error: result.error ?? 'SCOPE_RELEASE_FAILED' };
      return { success: true };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** 手动/内部释放入口（幂等）：返回最新 ResourceScope 文档（lean）。 */
  async releaseScope(
    scopeId: string,
    reason: string,
  ): Promise<Record<string, unknown> | null> {
    if (!mongoose.isValidObjectId(scopeId)) {
      throw new ResourceScopeError('NOT_FOUND', '资源进程域不存在');
    }
    return scopeMutex.runExclusive(scopeId, () => this.releaseWithinLock(scopeId, reason));
  }

  async releaseForOwner(
    rootKind: ResourceScopeRootKind,
    rootId: string,
    reason: string,
  ): Promise<Record<string, unknown> | null> {
    const scope = await this.getByOwner(rootKind, rootId);
    if (!scope) return null;
    return this.releaseScope(String(scope._id), reason);
  }

  private async releaseWithinLock(
    scopeId: string,
    reason: string,
  ): Promise<Record<string, unknown>> {
    const existing = (await ResourceScope.findById(scopeId).lean()) as unknown as ScopeLike | null;
    if (!existing) {
      throw new ResourceScopeError('NOT_FOUND', '资源进程域不存在');
    }
    if (existing.status === 'RELEASED' || existing.status === 'RELEASING') {
      return existing as unknown as Record<string, unknown>;
    }
    return withSpan(
      'resource-scope.release',
      {
        resourceScopeId: scopeId,
        rootKind: existing.rootKind,
        rootId: String(existing.rootId),
        controllerId: String(existing.controllerId),
        releaseReason: reason,
        status: existing.status,
      },
      () => this.releaseWithinLockSpan(scopeId, reason, existing),
    );
  }

  private async releaseWithinLockSpan(
    scopeId: string,
    reason: string,
    existing: ScopeLike,
  ): Promise<Record<string, unknown>> {
    const preStatus = existing.status;
    const claimed = (await ResourceScope.findOneAndUpdate(
      { _id: existing._id, status: { $in: [...RELEASE_TRANSITION_SOURCES] } },
      {
        $set: { status: 'RELEASING', releaseReason: reason, releaseError: null },
        $inc: { releaseAttempts: 1 },
      },
      { returnDocument: 'after' },
    ).lean()) as unknown as ScopeLike | null;
    if (!claimed) {
      const current = (await ResourceScope.findById(scopeId).lean()) as unknown as ScopeLike | null;
      if (current && (current.status === 'RELEASING' || current.status === 'RELEASED')) {
        return current as unknown as Record<string, unknown>;
      }
      throw new ResourceScopeError('INVALID_STATE', '当前状态不允许释放');
    }
    log.info(
      {
        resourceScopeId: scopeId,
        rootKind: claimed.rootKind,
        rootId: String(claimed.rootId),
        controllerId: String(claimed.controllerId),
        releaseReason: reason,
        status: 'RELEASING',
        releaseAttempts: claimed.releaseAttempts ?? 1,
      },
      'resource-scope-release-start',
    );

    const errors: string[] = [];
    try {
      const cleanup = await cleanupPlatformResources(claimed);
      errors.push(...cleanup.errors);
    } catch (err) {
      errors.push(`platform cleanup: ${err instanceof Error ? err.message : String(err)}`);
      log.warn({ err, resourceScopeId: scopeId }, 'resource-scope-platform-cleanup-failed');
    }

    const retryCurrentCapable =
      preStatus === 'RELEASE_FAILED' &&
      !claimed.degradeReason &&
      (claimed.generation ?? 0) > 0 &&
      (await this.hasScopeCapability(String(claimed.controllerId)));
    const needsCurrentRelease =
      preStatus === 'PROVISIONING' ||
      preStatus === 'ACTIVE' ||
      Boolean(claimed.runtime) ||
      retryCurrentCapable;
    if (needsCurrentRelease) {
      const result = await this.sendRelease(
        scopeId,
        String(claimed.controllerId),
        claimed.generation ?? 0,
      );
      if (!result.success) {
        errors.push(`controller release failed: ${result.error ?? 'SCOPE_RELEASE_FAILED'}`);
      }
    }

    const staleErrors = await this.retryFailedStaleBindings(scopeId);
    errors.push(...staleErrors.errors);

    if (errors.length > 0) {
      const releaseError = errors.join('; ').slice(0, 1000);
      const failed = (await ResourceScope.findOneAndUpdate(
        { _id: claimed._id, status: 'RELEASING' },
        { $set: { status: 'RELEASE_FAILED', releaseError, releasedAt: null } },
        { returnDocument: 'after' },
      ).lean()) as unknown as ScopeLike | null;
      log.warn(
        {
          resourceScopeId: scopeId,
          status: 'RELEASE_FAILED',
          releaseReason: reason,
          releaseAttempts: (failed ?? claimed).releaseAttempts ?? 1,
          errorCode: releaseError,
        },
        'resource-scope-release-result',
      );
      return (
        (failed as unknown as Record<string, unknown>) ??
        ((await ResourceScope.findById(scopeId).lean()) as Record<string, unknown>)
      );
    }

    const fresh = (await ResourceScope.findById(claimed._id).lean()) as unknown as ScopeLike | null;
    if (hasFailedStaleBinding(fresh?.staleBindings)) {
      const releaseError = 'stale bindings still failed';
      const failed = (await ResourceScope.findOneAndUpdate(
        { _id: claimed._id, status: 'RELEASING' },
        { $set: { status: 'RELEASE_FAILED', releaseError, releasedAt: null } },
        { returnDocument: 'after' },
      ).lean()) as unknown as ScopeLike | null;
      return (
        (failed as unknown as Record<string, unknown>) ??
        ((await ResourceScope.findById(scopeId).lean()) as Record<string, unknown>)
      );
    }
    const released = (await ResourceScope.findOneAndUpdate(
      { _id: claimed._id, status: 'RELEASING' },
      {
        $set: {
          status: 'RELEASED',
          releaseError: null,
          releasedAt: new Date(),
          runtime: null,
        },
      },
      { returnDocument: 'after' },
    ).lean()) as unknown as ScopeLike | null;
    log.info(
      {
        resourceScopeId: scopeId,
        status: 'RELEASED',
        releaseReason: reason,
        releaseAttempts: (released ?? claimed).releaseAttempts ?? 1,
      },
      'resource-scope-release-result',
    );
    return (
      (released as unknown as Record<string, unknown>) ??
      ((await ResourceScope.findById(scopeId).lean()) as Record<string, unknown>)
    );
  }

  /**
   * 手动释放入口（状态校验与 CAS 统一在 scopeMutex 内执行，避免锁外预检 TOCTOU）：
   * - RELEASED/RELEASING 幂等返回当前状态（不重复清理/下发）；
   * - 仅 ACTIVE/DEGRADED 允许，其余状态抛 INVALID_STATE。
   */
  async manualReleaseScope(
    scopeId: string,
    reason = 'MANUAL',
  ): Promise<Record<string, unknown> | null> {
    if (!mongoose.isValidObjectId(scopeId)) {
      throw new ResourceScopeError('NOT_FOUND', '资源进程域不存在');
    }
    return scopeMutex.runExclusive(scopeId, async () => {
      const scope = (await ResourceScope.findById(scopeId).lean()) as unknown as ScopeLike | null;
      if (!scope) throw new ResourceScopeError('NOT_FOUND', '资源进程域不存在');
      if (scope.status === 'RELEASED' || scope.status === 'RELEASING') {
        return scope as unknown as Record<string, unknown>;
      }
      if (scope.status !== 'ACTIVE' && scope.status !== 'DEGRADED') {
        throw new ResourceScopeError('INVALID_STATE', '当前状态不允许释放');
      }
      return this.releaseWithinLock(scopeId, reason);
    });
  }

  /** 重试释放：RELEASE_FAILED 全量重跑；ACTIVE/DEGRADED + 失败旧绑定仅重试旧绑定。 */
  async retryRelease(scopeId: string): Promise<Record<string, unknown>> {
    if (!mongoose.isValidObjectId(scopeId)) {
      throw new ResourceScopeError('NOT_FOUND', '资源进程域不存在');
    }
    return scopeMutex.runExclusive(scopeId, async () => {
      const scope = (await ResourceScope.findById(scopeId).lean()) as unknown as ScopeLike | null;
      if (!scope) throw new ResourceScopeError('NOT_FOUND', '资源进程域不存在');
      const mode = resolveRetryMode(scope.status, scope.staleBindings);
      if (mode === 'INVALID') {
        // ACTIVE/DEGRADED 且存在 staleBindings 但已全部清理：并发重试请求幂等返回当前状态
        if (
          (scope.status === 'ACTIVE' || scope.status === 'DEGRADED') &&
          (scope.staleBindings ?? []).length > 0 &&
          !hasFailedStaleBinding(scope.staleBindings)
        ) {
          return scope as unknown as Record<string, unknown>;
        }
        throw new ResourceScopeError('INVALID_STATE', '当前状态不允许重试释放');
      }
      if (mode === 'FULL') {
        return this.releaseWithinLock(scopeId, 'RETRY');
      }
      const result = await this.retryFailedStaleBindings(scopeId);
      const fresh = (await ResourceScope.findById(scopeId).lean()) as unknown as Record<string, unknown>;
      log.info(
        {
          resourceScopeId: scopeId,
          status: scope.status,
          success: result.errors.length === 0,
          errorCode: result.errors.length ? result.errors.join('; ').slice(0, 500) : undefined,
        },
        'resource-scope-retry-result',
      );
      return fresh;
    });
  }

  /**
   * 精确重试失败 staleBindings（按 controllerId + generation 更新数组条目）。
   * 不改变当前域状态；返回失败原因列表。
   */
  private async retryFailedStaleBindings(
    scopeId: string,
  ): Promise<{ errors: string[] }> {
    const scope = (await ResourceScope.findById(scopeId).lean()) as unknown as ScopeLike | null;
    if (!scope) return { errors: [] };
    const failed = (scope.staleBindings ?? []).filter(
      (binding) => binding.status === 'RELEASE_FAILED',
    );
    const errors: string[] = [];
    const seen = new Set<string>();
    for (const binding of failed) {
      const controllerId = String(binding.controllerId);
      const key = `${controllerId}:${binding.generation}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const result = await this.sendRelease(scopeId, controllerId, binding.generation);
      const status = result.success ? 'RELEASED' : 'RELEASE_FAILED';
      const error = result.success ? null : result.error ?? 'SCOPE_RELEASE_FAILED';
      try {
        await ResourceScope.updateOne(
          {
            _id: scope._id,
            staleBindings: {
              $elemMatch: {
                controllerId: binding.controllerId,
                generation: binding.generation,
              },
            },
          },
          {
            $set: {
              'staleBindings.$[sb].status': status,
              'staleBindings.$[sb].error': error,
            },
          },
          {
            arrayFilters: [
              {
                'sb.controllerId': binding.controllerId,
                'sb.generation': binding.generation,
              },
            ],
          },
        );
      } catch (err) {
        log.warn({ err, resourceScopeId: scopeId, controllerId }, 'update stale binding failed');
      }
      if (!result.success) {
        errors.push(`stale controller ${controllerId} release failed: ${error}`);
      } else {
        log.info(
          {
            resourceScopeId: scopeId,
            controllerId,
            generation: binding.generation,
          },
          'resource-scope-stale-binding-cleaned',
        );
      }
    }
    return { errors };
  }

  async hasScopeCapability(controllerId: string): Promise<boolean> {
    const controller = await Controller.findById(controllerId)
      .select('resourceScopeCapabilities')
      .lean();
    return (
      (controller as { resourceScopeCapabilities?: { supported?: boolean } } | null)
        ?.resourceScopeCapabilities?.supported === true
    );
  }

  /**
   * 接续换绑：尽力释放旧控制器域并记录 staleBindings，清 runtime、更新 controllerId、
   * status 重置 NONE、generation+1（保留 isolationMode 与实例 resourceScopeId）。
   */
  async handleContinuation(
    instance: { resourceScopeId?: unknown; resourceScopeRelation?: string | null; isolationMode?: string | null },
    oldControllerId: string,
    newControllerId: string,
  ): Promise<void> {
    if (
      !instance.resourceScopeId ||
      instance.resourceScopeRelation !== 'OWNED' ||
      instance.isolationMode !== 'SUB_WORKER'
    ) {
      return;
    }
    const scopeId = String(instance.resourceScopeId);
    await scopeMutex.runExclusive(scopeId, () =>
      withSpan(
        'resource-scope.continuation',
        {
          resourceScopeId: scopeId,
          oldControllerId,
          controllerId: newControllerId,
          releaseReason: 'CONTROLLER_CONTINUATION',
        },
        () => this.handleContinuationWithinLock(scopeId, oldControllerId, newControllerId),
      ),
    );
  }

  private async handleContinuationWithinLock(
    scopeId: string,
    oldControllerId: string,
    newControllerId: string,
  ): Promise<void> {
      const scope = await ResourceScope.findById(scopeId).lean();
      if (!scope) return;
      const oldGeneration = scope.generation ?? 0;
      const release = await this.sendRelease(scopeId, oldControllerId, oldGeneration);
      const binding: StaleBindingLike = {
        controllerId: asObjectId(oldControllerId),
        generation: oldGeneration,
        status: release.success ? 'RELEASED' : 'RELEASE_FAILED',
        error: release.success ? null : release.error ?? 'SCOPE_RELEASE_FAILED',
        recordedAt: new Date(),
      };
      const staleBindings = nextStaleBindingMerge(scope.staleBindings, binding);
      await ResourceScope.updateOne(
        { _id: scope._id },
        {
          $set: {
            controllerId: asObjectId(newControllerId),
            runtime: null,
            status: 'NONE',
            generation: oldGeneration + 1,
            degradeReason: null,
            releaseError: null,
            releasedAt: null,
            releaseReason: 'CONTROLLER_CONTINUATION',
            staleBindings,
          },
        },
      );
      log.info(
        {
          resourceScopeId: scopeId,
          controllerId: newControllerId,
          oldControllerId,
          status: 'NONE',
          staleStatus: binding.status,
          errorCode: binding.error ?? undefined,
        },
        'resource-scope-continuation',
      );
  }

  /**
   * 控制器重连/启动接管对账：
   * - 活跃根保留/更新 runtime；
   * - 终态/软删/已释放根下发 release 并收敛；
   * - ACTIVE 但本地未接管收敛 DEGRADED；
   * - 当前控制器 RELEASE_FAILED 域自动补清；
   * - 匹配本控制器的失败旧绑定自动补清。
   */
  async onControllerAdopted(
    controllerId: string,
    scopes: Array<{
      scopeId: string;
      generation?: number;
      active?: boolean;
      dockerProxyEnabled?: boolean;
    }>,
  ): Promise<void> {
    if (!mongoose.isValidObjectId(controllerId)) return;
    return withSpan(
      'resource-scope.reconcile',
      {
        controllerId,
        scopeCount: Array.isArray(scopes) ? scopes.length : 0,
      },
      () => this.onControllerAdoptedInternal(controllerId, scopes),
    );
  }

  private async onControllerAdoptedInternal(
    controllerId: string,
    scopes: Array<{
      scopeId: string;
      generation?: number;
      active?: boolean;
      dockerProxyEnabled?: boolean;
    }>,
  ): Promise<void> {
    const adopted = new Map<string, { generation?: number; active?: boolean; dockerProxyEnabled?: boolean }>();
    for (const entry of scopes ?? []) {
      if (typeof entry.scopeId === 'string' && mongoose.isValidObjectId(entry.scopeId)) {
        adopted.set(entry.scopeId, entry);
      }
    }

    for (const [scopeId, entry] of adopted.entries()) {
      const scope = (await ResourceScope.findById(scopeId).lean()) as unknown as ScopeLike | null;
      if (!scope) continue;
      const terminal = await this.isRootTerminal(scope);
      const shouldCleanLocal =
        terminal || scope.status === 'RELEASED' || scope.status === 'RELEASING';
      if (shouldCleanLocal) {
        await scopeMutex.runExclusive(scopeId, async () => {
          const fresh = (await ResourceScope.findById(scopeId).lean()) as unknown as ScopeLike | null;
          if (!fresh) return;
          if (fresh.status === 'RELEASED' || fresh.status === 'RELEASING') {
            const result = await this.sendRelease(
              scopeId,
              String(controllerId),
              entry.generation ?? fresh.generation ?? 0,
            );
            if (fresh.status === 'RELEASING') {
              if (result.success) {
                const remaining = (fresh.staleBindings ?? []).some(
                  (binding) => binding.status === 'RELEASE_FAILED',
                );
                await ResourceScope.findOneAndUpdate(
                  { _id: fresh._id, status: 'RELEASING' },
                  remaining
                    ? {
                        $set: {
                          status: 'RELEASE_FAILED',
                          releaseError: 'stale bindings still failed',
                        },
                      }
                    : {
                        $set: {
                          status: 'RELEASED',
                          releaseError: null,
                          releasedAt: new Date(),
                          runtime: null,
                        },
                      },
                );
              } else {
                await ResourceScope.findOneAndUpdate(
                  { _id: fresh._id, status: 'RELEASING' },
                  {
                    $set: {
                      status: 'RELEASE_FAILED',
                      releaseError: result.error ?? 'SCOPE_RELEASE_FAILED',
                    },
                  },
                );
              }
            }
            return;
          }
          // 终态根但平台状态仍非终态：走完整幂等释放收敛
          await this.releaseWithinLock(scopeId, 'RECONCILE');
        });
      } else if (
        String(scope.controllerId) === controllerId &&
        entry.active !== false &&
        scope.status === 'ACTIVE'
      ) {
        const prev = scope.runtime ?? null;
        const runtime = {
          generation: entry.generation ?? prev?.generation ?? scope.generation ?? 0,
          cgroupV2: prev?.cgroupV2 ?? true,
          dockerProxy: entry.dockerProxyEnabled === true || prev?.dockerProxy === true,
          proxySocket: prev?.proxySocket ?? null,
          tmpPath: prev?.tmpPath ?? null,
          boundAt: prev?.boundAt ?? new Date(),
        };
        // 整体赋值 runtime：文档 runtime 为 null 时点路径 $set 会触发 Mongo "Cannot create field"
        await ResourceScope.updateOne(
          { _id: scope._id, status: 'ACTIVE' },
          { $set: { runtime } },
        );
      }
    }

    // 当前控制器 ACTIVE 但本地未接管（含空清单）→ DEGRADED
    const activeOnController = await ResourceScope.find({
      controllerId: asObjectId(controllerId),
      status: 'ACTIVE',
    })
      .select('_id')
      .lean();
    for (const scope of activeOnController) {
      const id = String(scope._id);
      const entry = adopted.get(id);
      if (entry && entry.active !== false) continue;
      await scopeMutex.runExclusive(id, async () => {
        const updated = await ResourceScope.findOneAndUpdate(
          { _id: scope._id, status: 'ACTIVE', controllerId: asObjectId(controllerId) },
          {
            $set: {
              status: 'DEGRADED',
              degradeReason: 'RESOURCE_SCOPE_LOCAL_MISSING: 控制器未接管本地进程域',
              runtime: null,
            },
          },
          { returnDocument: 'after' },
        ).lean();
        if (updated) {
          log.warn(
            { resourceScopeId: id, controllerId, status: 'DEGRADED' },
            'resource-scope-adopted-reconcile',
          );
        }
      });
    }

    // 当前控制器 RELEASE_FAILED 域自动补清
    const failedOnController = await ResourceScope.find({
      controllerId: asObjectId(controllerId),
      status: 'RELEASE_FAILED',
    })
      .select('_id')
      .lean();
    for (const scope of failedOnController) {
      const id = String(scope._id);
      await scopeMutex.runExclusive(id, async () => {
        const fresh = (await ResourceScope.findById(id).lean()) as unknown as ScopeLike | null;
        if (!fresh || fresh.status !== 'RELEASE_FAILED') return;
        await this.releaseWithinLock(id, 'RECONCILE');
      });
      log.info(
        { resourceScopeId: id, controllerId, status: 'RELEASE_FAILED' },
        'resource-scope-adopted-reconcile',
      );
    }

    // 匹配本控制器的失败旧绑定自动补清（含其他状态/软删根）
    const staleScopes = (await ResourceScope.find({
      staleBindings: {
        $elemMatch: {
          controllerId: asObjectId(controllerId),
          status: 'RELEASE_FAILED',
        },
      },
    })
      .select('_id status controllerId staleBindings')
      .lean()) as unknown as ScopeLike[];
    for (const scope of staleScopes) {
      const id = String(scope._id);
      await scopeMutex.runExclusive(id, async () => {
        const fresh = (await ResourceScope.findById(id).lean()) as unknown as ScopeLike | null;
        if (!fresh) return;
        const hasMatching = (fresh.staleBindings ?? []).some(
          (binding) =>
            String(binding.controllerId) === controllerId && binding.status === 'RELEASE_FAILED',
        );
        if (!hasMatching) return;
        const errors: string[] = [];
        const seen = new Set<string>();
        for (const binding of fresh.staleBindings ?? []) {
          if (String(binding.controllerId) !== controllerId) continue;
          if (binding.status !== 'RELEASE_FAILED') continue;
          const key = `${controllerId}:${binding.generation}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const result = await this.sendRelease(id, controllerId, binding.generation);
          const status = result.success ? 'RELEASED' : 'RELEASE_FAILED';
          const error = result.success ? null : result.error ?? 'SCOPE_RELEASE_FAILED';
          await ResourceScope.updateOne(
            { _id: fresh._id },
            {
              $set: {
                'staleBindings.$[sb].status': status,
                'staleBindings.$[sb].error': error,
              },
            },
            {
              arrayFilters: [
                { 'sb.controllerId': binding.controllerId, 'sb.generation': binding.generation },
              ],
            },
          );
          if (!result.success) errors.push(error ?? 'SCOPE_RELEASE_FAILED');
        }
        if (errors.length === 0 && fresh.status === 'RELEASE_FAILED') {
          // 本控制器旧绑定已全部补清（含跨控制器接续换绑后当前 controllerId 不同）：
          // 触发幂等完整收敛（内部会再校验当前域与其余旧绑定），不限定 controllerId === 本控制器。
          await this.releaseWithinLock(id, 'RECONCILE');
        }
        log.info(
          {
            resourceScopeId: id,
            controllerId,
            success: errors.length === 0,
            errorCode: errors.length ? errors.join('; ') : undefined,
          },
          'resource-scope-stale-binding-reconcile',
        );
      });
    }
  }

  private async isRootTerminal(scope: ScopeLike): Promise<boolean> {
    if (scope.rootKind === 'WORKFLOW') {
      const root = await WorkflowInstance.findById(scope.rootId)
        .select('deletedAt finishedAt nodes.status')
        .lean();
      if (!root) return true;
      if (root.deletedAt != null) return true;
      if (root.finishedAt != null) return true;
      const nodes = (root.nodes ?? []) as Array<{ status?: string }>;
      return nodes.length > 0 && nodes.every((node) => node.status === 'DONE');
    }
    const root = await Workgroup.findById(scope.rootId).select('deletedAt').lean();
    if (!root) return true;
    return root.deletedAt != null;
  }

  async getReadModel(scopeId: string): Promise<ResourceScopeViewModel | null> {
    const map = await loadScopeSummaries([scopeId]);
    return map.get(scopeId) ?? null;
  }

  async getReadModelByRoot(
    rootKind: ResourceScopeRootKind,
    rootId: string,
  ): Promise<ResourceScopeViewModel | null> {
    const scope = await this.getByOwner(rootKind, rootId);
    if (!scope) return null;
    return this.getReadModel(String(scope._id));
  }

  getDerivedFlags(scope: ScopeLike): {
    resourceUnreleased: boolean;
    canRelease: boolean;
    canRetryRelease: boolean;
    runtime: { cgroupV2: boolean; dockerProxy: boolean } | null;
  } {
    return {
      resourceUnreleased: deriveResourceUnreleased(scope.status, scope.staleBindings),
      canRelease: deriveCanRelease(scope.status),
      canRetryRelease: deriveCanRetryRelease(scope.status, scope.staleBindings),
      runtime: deriveRuntimeProjection(scope),
    };
  }

  async loadResourceUnreleasedForOwned(
    rootKind: ResourceScopeRootKind,
    roots: Array<{ id?: string; _id?: unknown; resourceScopeId?: unknown; resourceScopeRelation?: string | null }>,
  ): Promise<Map<string, boolean>> {
    return loadResourceUnreleasedForOwned(rootKind, roots);
  }

  mergeStale(scope: { staleBindings?: StaleBindingLike[] }, binding: StaleBindingLike): StaleBindingLike[] {
    return mergeStaleBinding(scope.staleBindings, binding);
  }
}

export const resourceScopeService = new ResourceScopeService();
