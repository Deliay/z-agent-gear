/**
 * 云容器领域服务门面：保留原类名/单例/公开方法与导出符号；内部组合
 * `cloud-host/shared.ts`（运行时/只读查询）、`presenter.ts`（映射/错误转换）、
 * `lifecycle.ts`（生命周期编排）与 `callbacks.ts`（内部回调副作用）。
 */
import { withSpan } from '../observability/trace.js';
import { config } from '../config/index.js';
import {
  DistributedKeyedMutex,
} from './distributed-keyed-mutex.js';
import { LockAcquireTimeoutError } from './distributed-lock.js';
import { getWorkspaceContext } from './workspace-context.js';
import {
  CLOUD_HOST_AGENT_GEAR_MIN_VERSION,
  MIN_HARNESS_SPECS_WORKER_VERSION,
  HARNESS_MIN_AGENT_GEAR_VERSION,
  resolveAgentGearMinVersion,
  type CloudHostAgentGearVersionInfo,
  type CloudHostCapabilitiesView,
  type CloudHostHarnessOption,
  type CloudHostServiceDeps,
  type CloudHostStopImpact,
  type CreateCloudHostInput,
  type Doc,
  type KeyedMutexLike,
  type TerminalCallbackInput,
} from './cloud-host/shared.js';
import { CloudHostRuntime } from './cloud-host/shared.js';
import {
  mapAgentGearUpgradeError,
  mapCloudHost,
  resolveDefaultWorkingDirectoryPath,
  toCloudHostGraphQLError,
} from './cloud-host/presenter.js';
import { LifecycleManager } from './cloud-host/lifecycle.js';
import { CallbacksManager } from './cloud-host/callbacks.js';

export {
  CLOUD_HOST_AGENT_GEAR_MIN_VERSION,
  MIN_HARNESS_SPECS_WORKER_VERSION,
  HARNESS_MIN_AGENT_GEAR_VERSION,
  resolveAgentGearMinVersion,
  resolveDefaultWorkingDirectoryPath,
  mapAgentGearUpgradeError,
  toCloudHostGraphQLError,
};
export type {
  CloudHostAgentGearVersionInfo,
  CloudHostCapabilitiesView,
  CloudHostHarnessOption,
  CloudHostServiceDeps,
  CloudHostStopImpact,
  CreateCloudHostInput,
  TerminalCallbackInput,
};

export class CloudHostService {
  private readonly rt: CloudHostRuntime;
  private readonly lifecycle: LifecycleManager;
  private readonly callbacks: CallbacksManager;
  private readonly hostMutex: KeyedMutexLike;
  private readonly userMutex: KeyedMutexLike;

  constructor(deps: CloudHostServiceDeps = {}) {
    this.rt = new CloudHostRuntime(deps);
    this.lifecycle = new LifecycleManager(this.rt);
    this.callbacks = new CallbacksManager(this.rt);
    this.hostMutex =
      deps.hostMutex ??
      new DistributedKeyedMutex({
        ...deps.lockDeps,
      });
    this.userMutex =
      deps.userMutex ??
      new DistributedKeyedMutex({
        ...deps.lockDeps,
      });
  }

  getCapabilities(tenantId?: string | null): Promise<CloudHostCapabilitiesView> {
    return this.lifecycle.getCapabilities(tenantId);
  }

  async create(userId: string, input: CreateCloudHostInput): Promise<Doc> {
    const prepared = await this.lifecycle.prepareCreate(userId, input);
    const createWc = getWorkspaceContext();
    return withSpan(
      'cloudhost.create',
      {
        userId,
        tenantId: createWc?.tenantId ?? userId,
        workspaceId: createWc?.id ? String(createWc.id) : undefined,
      },
      async () => {
        try {
          return await this.userMutex.runExclusive(
            `cloud-host:user:${userId}`,
            () => this.lifecycle.createLocked(userId, prepared),
            { waitMs: config.distributedLockWaitMs ?? 30_000 },
          );
        } catch (err) {
          if (err instanceof LockAcquireTimeoutError) {
            throw new Error('control plane unavailable');
          }
          throw err;
        }
      },
    );
  }

  list(userId: string): Promise<Doc[]> {
    return this.lifecycle.list(userId);
  }

  countActiveSessionsByControllerIds(
    controllerIds: string[],
    userId: string,
  ): Promise<Map<string, number>> {
    return this.lifecycle.countActiveSessionsByControllerIds(controllerIds, userId);
  }

  stopImpact(id: string, userId: string): Promise<CloudHostStopImpact> {
    return this.lifecycle.stopImpact(id, userId);
  }

  stop(
    id: string,
    userId: string,
    force?: boolean,
    archiveStorage?: boolean | null,
  ): Promise<Doc> {
    return withSpan('cloudhost.destroy', { cloudHostId: id, userId }, async () => {
      try {
        return await this.hostMutex.runExclusive(
          `cloud-host:host:${id}`,
          () => this.lifecycle.stopLocked(id, userId, force, archiveStorage),
          { waitMs: config.distributedLockWaitMs ?? 30_000 },
        );
      } catch (err) {
        if (err instanceof LockAcquireTimeoutError) {
          throw new Error('control plane unavailable');
        }
        throw err;
      }
    });
  }

  delete(id: string, userId: string): Promise<boolean> {
    return withSpan('cloudhost.destroy', { cloudHostId: id, userId }, async () => {
      try {
        return await this.hostMutex.runExclusive(
          `cloud-host:host:${id}`,
          () => this.lifecycle.deleteLocked(id, userId),
          { waitMs: config.distributedLockWaitMs ?? 30_000 },
        );
      } catch (err) {
        if (err instanceof LockAcquireTimeoutError) {
          throw new Error('control plane unavailable');
        }
        throw err;
      }
    });
  }

  handleReady(id: string): Promise<Doc | null> {
    return withSpan('cloudhost.start', { cloudHostId: id }, () =>
      this.hostMutex.runExclusive(
        `cloud-host:host:${id}`,
        () => this.callbacks.handleReadyLocked(id),
        { waitMs: config.distributedLockCallbackWaitMs ?? 4_000 },
      ),
    );
  }

  handleTerminal(id: string, input: TerminalCallbackInput): Promise<Doc | null> {
    return withSpan('cloudhost.destroy', { cloudHostId: id }, () =>
      this.hostMutex.runExclusive(
        `cloud-host:host:${id}`,
        () => this.callbacks.handleTerminalLocked(id, input),
        { waitMs: config.distributedLockCallbackWaitMs ?? 4_000 },
      ),
    );
  }

  findRawHost(id: string): Promise<Doc | null> {
    return this.lifecycle.findRawHost(id);
  }

  findRawHostByController(controllerId: string): Promise<Doc | null> {
    return this.lifecycle.findRawHostByController(controllerId);
  }

  findOwnedRawHostByController(
    controllerId: string,
    userId: string,
  ): Promise<Doc | null> {
    return this.lifecycle.findOwnedRawHostByController(controllerId, userId);
  }

  defaultWorkingDirectory(host: Doc): Promise<string> {
    return this.lifecycle.defaultWorkingDirectory(host);
  }

  defaultWorkspace(host: Doc): Promise<string> {
    return this.lifecycle.defaultWorkspace(host);
  }

  getAgentGearVersionInfo(
    host: Doc,
    currentVersionOverride?: string | null,
  ): Promise<CloudHostAgentGearVersionInfo> {
    return this.lifecycle.getAgentGearVersionInfo(host, currentVersionOverride);
  }

  upgradeCloudHostAgentGear(
    controllerId: string,
    userId: string,
  ): Promise<{ accepted: boolean }> {
    return this.lifecycle.upgradeCloudHostAgentGear(controllerId, userId);
  }

  rollback(input: {
    userId: string;
    cloudHostId: string;
    controllerId: string;
    keyId: string | null;
    workspaceId: string | null;
  }): Promise<void> {
    return this.lifecycle.rollback(input);
  }

  mapCloudHost(host: Doc, activeSessionCount = 0): Doc {
    return mapCloudHost(host, activeSessionCount);
  }
}

export const cloudHostService = new CloudHostService();
