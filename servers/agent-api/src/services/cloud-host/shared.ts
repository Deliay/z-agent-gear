import mongoose from 'mongoose';
import { config } from '../../config/index.js';
import { logger as rootLogger, type ObservationLogger } from '../../observability/logger.js';
import { CloudHost } from '../../models/cloud-host.js';
import {
  HARNESS_TYPES,
  HARNESS_ACP_TYPES,
  HARNESS_TYPE_FOR_ACP_SERVER,
  type HarnessType,
} from '../../models/harness-keys.js';
import { WorkingDirectory } from '../../models/working-directory.js';
import {
  legacyFindOneWorkingDirectory,
} from '../working-directory-compat.js';
import { Session } from '../../models/session.js';
import {
  actorFilter,
  getWorkspaceContext,
} from '../workspace-context.js';
import type {
  CloudControllerClient,
} from '../cloud-controller-client.js';
import { cloudControllerClient } from '../cloud-controller-client.js';
import { cloudWorkloadReader } from '../cloud-workload-reader.js';
import { cloudWorkloadCatalog } from '../cloud-workload-catalog.js';
import { cloudStorageService, type CloudStorageService } from '../cloud-storage-service.js';
import { compareVersions } from '../version.js';
import type { DistributedKeyedMutexOptions } from '../distributed-keyed-mutex.js';
import { resolveHarnessKeysFromHost } from '../../models/harness-keys.js';

export const CLOUD_HOST_AGENT_GEAR_MIN_VERSION = '2.17.1';
export const MIN_HARNESS_SPECS_WORKER_VERSION = '2.30.0';

export interface CloudHostAgentGearVersionInfo {
  currentVersion: string | null;
  latestVersion: string | null;
  upgradeAvailable: boolean;
  autoUpdateIntervalMinutes: number;
}

export const ACTIVE_STATUSES = ['STARTING', 'RUNNING', 'STOPPING'] as const;

export const HARNESS_MIN_AGENT_GEAR_VERSION: Record<HarnessType, string> = {
  OPENCODE: '2.6.0',
  KIMI_CODE: '2.8.0',
  DEEPSEEK_HARNESS: '2.17.1',
};

export function resolveAgentGearMinVersion(keys: readonly string[]): string {
  const versions = [
    CLOUD_HOST_AGENT_GEAR_MIN_VERSION,
    ...keys.map((key) => {
      const type = HARNESS_TYPE_FOR_ACP_SERVER[key];
      return type
        ? (HARNESS_MIN_AGENT_GEAR_VERSION[type] ?? CLOUD_HOST_AGENT_GEAR_MIN_VERSION)
        : MIN_HARNESS_SPECS_WORKER_VERSION;
    }),
  ];
  return versions.reduce(
    (max, current) => (compareVersions(current, max) > 0 ? current : max),
    CLOUD_HOST_AGENT_GEAR_MIN_VERSION,
  );
}

export interface CreateCloudHostInput {
  name: string;
  harnessKeys?: string[];
  harnessTypes?: string[];
  workloadIds?: string[];
  createDefaultSession?: boolean;
  githubAccountId?: string | null;
  storageId?: string | null;
  specId: string;
  containerKey?: string | null;
}

export interface CloudHostStopImpact {
  activeSessionCount: number;
  sessionsWillBeLost: boolean;
  sessions: Array<{
    id: string;
    title: string;
    status: string;
    acpServerType: string;
  }>;
  storage: Doc | null;
}

export interface TerminalCallbackInput {
  status: 'stopped' | 'failed';
  reason?: string;
  storage?: {
    id?: string | null;
    archiveStatus?: string | null;
    archiveId?: string | null;
    archiveSkipped?: boolean | null;
  } | null;
}

export interface CloudHostHarnessOption {
  harnessKey: string;
  displayName: string;
  source: 'BUILTIN' | 'CUSTOM';
  available: boolean;
  containerKey: string | null;
}

export interface CloudHostContainerOption {
  workloadId: string;
  containerKey: string;
  displayName: string;
  isPreset: boolean;
  isDefault: boolean;
}

export interface CloudHostCapabilitiesView {
  enabled: boolean;
  supportedHarnesses: string[];
  harnessOptions: CloudHostHarnessOption[];
  containerOptions: CloudHostContainerOption[];
}

export type Doc = Record<string, unknown>;

export interface KeyedMutexLike {
  runExclusive<T>(
    key: string,
    task: () => Promise<T>,
    options?: { waitMs?: number; lockKey?: string },
  ): Promise<T>;
  runDetached?<T>(
    key: string,
    task: () => Promise<T>,
    opts?: { timeoutMs?: number },
  ): Promise<T>;
}

export interface CloudHostServiceDeps {
  controllerClient?: CloudControllerClient;
  workloadReader?: typeof cloudWorkloadReader;
  catalog?: typeof cloudWorkloadCatalog;
  ttlSeconds?: number;
  storageService?: CloudStorageService;
  hostMutex?: KeyedMutexLike;
  userMutex?: KeyedMutexLike;
  lockDeps?: DistributedKeyedMutexOptions;
  scheduleBackground?: (task: () => Promise<void>) => void;
}

export function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

export function parseLegacyHarnessTypes(raw: unknown): HarnessType[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const result: HarnessType[] = [];
  for (const value of raw) {
    if (typeof value !== 'string') {
      throw new Error(`unsupported harness type: ${String(value)}`);
    }
    const normalized = value.trim().toUpperCase();
    if (!HARNESS_TYPES.includes(normalized as HarnessType)) {
      throw new Error(`unsupported harness type: ${value.trim()}`);
    }
    if (!result.includes(normalized as HarnessType)) {
      result.push(normalized as HarnessType);
    }
  }
  return result;
}

export function parseHarnessKeys(raw: unknown): string[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const result: string[] = [];
  for (const value of raw) {
    if (typeof value !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(value)) {
      throw new Error(`invalid harness key: ${String(value ?? '')}`);
    }
    if (!result.includes(value)) result.push(value);
  }
  return result;
}

export function resolveHarnessSelection(input: CreateCloudHostInput): {
  harnessKeys: string[];
  legacyTypes: HarnessType[];
} {
  const keys = parseHarnessKeys(input.harnessKeys);
  const legacyTypes = parseLegacyHarnessTypes(input.harnessTypes);
  if (keys.length > 0 && legacyTypes.length > 0) {
    throw new Error('harnessTypes and harnessKeys are mutually exclusive');
  }
  const canonical = keys.length > 0 ? keys : legacyTypes.map((type) => HARNESS_ACP_TYPES[type]);
  return { harnessKeys: canonical, legacyTypes: keys.length > 0 ? [] : legacyTypes };
}

export function parseWorkloadIds(raw: unknown, maxWorkloads: number): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('invalid workload');
  const result: string[] = [];
  for (const value of raw) {
    if (value === undefined || value === null) continue;
    const id = String(value).trim();
    if (!id) continue;
    if (!result.includes(id)) result.push(id);
  }
  if (result.length > maxWorkloads) {
    throw new Error(`too many workloads (max ${maxWorkloads})`);
  }
  return result;
}

export function resolveHostHarnessKeys(host: Doc): string[] {
  return resolveHarnessKeysFromHost(host);
}

/**
 * 拆分后共享运行时：依赖、logger 与只读查询工具（不持有业务状态机分支）。
 */
export class CloudHostRuntime {
  readonly controllerClient: CloudControllerClient;
  readonly workloadReader: typeof cloudWorkloadReader;
  readonly catalog: typeof cloudWorkloadCatalog;
  readonly ttlSeconds: number;
  readonly storageService: CloudStorageService;
  readonly logger: ObservationLogger;
  readonly scheduleBackground: (task: () => Promise<void>) => void;

  constructor(deps: CloudHostServiceDeps) {
    this.controllerClient = deps.controllerClient ?? cloudControllerClient;
    this.workloadReader = deps.workloadReader ?? cloudWorkloadReader;
    this.catalog = deps.catalog ?? cloudWorkloadCatalog;
    this.ttlSeconds = deps.ttlSeconds ?? config.harnessContainerTtlSeconds;
    this.storageService = deps.storageService ?? cloudStorageService;
    this.logger =
      (rootLogger.child({ component: 'cloud-host' }) as unknown as ObservationLogger) ??
      (rootLogger as unknown as ObservationLogger);
    this.scheduleBackground =
      deps.scheduleBackground ??
      ((task) => {
        void task().catch(() => undefined);
      });
  }

  async findRawHost(id: string): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    return (await CloudHost.findOne({ _id: id, deletedAt: null }).lean()) as Doc | null;
  }

  async findRawHostByController(controllerId: string): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(controllerId)) return null;
    return (await CloudHost.findOne({
      controllerId,
      deletedAt: null,
    }).lean()) as Doc | null;
  }

  async findOwnedRawHostByController(
    controllerId: string,
    userId: string,
  ): Promise<Doc | null> {
    if (!mongoose.isValidObjectId(controllerId)) return null;
    return (await CloudHost.findOne({
      controllerId,
      ...actorFilter(userId),
      deletedAt: null,
    }).lean()) as Doc | null;
  }

  async defaultWorkingDirectory(host: Doc): Promise<string> {
    const workingDirectoryId = host.workingDirectoryId ?? host.workspaceId;
    const directoryId = workingDirectoryId ? String(workingDirectoryId) : '';
    if (!directoryId) return config.cloudHostDefaultWorkspace;
    const filter = getWorkspaceContext()
      ? { _id: directoryId, controllerId: host.controllerId }
      : { _id: directoryId, userId: host.userId };
    const workspace = ((await WorkingDirectory.findOne(filter as never).lean()) ??
      (await legacyFindOneWorkingDirectory(filter as Record<string, unknown>))) as Doc | null;
    return workspace?.path ? String(workspace.path) : config.cloudHostDefaultWorkspace;
  }

  async findOwnedHost(id: string, userId: string): Promise<Doc> {
    if (!mongoose.isValidObjectId(id)) {
      throw new Error('Cloud host not found');
    }
    const host = await CloudHost.findOne({
      _id: id,
      ...actorFilter(userId),
      deletedAt: null,
    }).lean();
    if (!host) throw new Error('Cloud host not found');
    return host as Doc;
  }

  async countActive(host: Doc): Promise<number> {
    return Session.countDocuments({
      controllerId: String(host.controllerId),
      ...actorFilter(String(host.userId)),
      status: { $ne: 'ended' },
    });
  }
}
