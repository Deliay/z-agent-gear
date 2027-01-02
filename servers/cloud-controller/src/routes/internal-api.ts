import { Router, type Request, type Response } from 'express';
import mongoose from 'mongoose';
import {
  STARTABLE_PURPOSES,
  isTerminalStatus,
  type WorkloadPlanEntry,
} from '../models/cloud-container.js';
import { logger as rootLogger } from '../observability/logger.js';
import type { CloudContainerEntity } from '../repositories/container-repository.js';
import {
  InMemoryWorkloadLogRepository,
  type CloudWorkloadLogEntity,
  type WorkloadLogRepository,
} from '../repositories/workload-log-repository.js';
import {
  InMemoryWorkloadRepository,
  type WorkloadRepository,
} from '../repositories/workload-repository.js';
import {
  ContainerNotFoundError,
  UnsupportedPurposeError,
  dedupeWorkloadIds,
  type ContainerService,
  type StartHarnessOptions,
  type StartSpecInput,
} from '../services/container-service.js';
import {
  ContainerActiveError,
  ContainerNotActiveError,
  NoStorageError,
  InvalidOperationIdError,
  OperationRunningError,
  StorageArchiveRunningError,
  StorageContainerNotFoundError,
  StorageInUseError,
  StorageNotFoundError,
  type StartStorageInput,
  type StorageService,
} from '../services/storage-service.js';
import { StoragePvcConflictError } from '../services/k8s-storage-manager.js';
import type { HarnessSecrets } from '../services/secret-store.js';
import {
  parseModelProvisionPayload,
  type ModelProvision,
} from '../services/model-provision.js';
import { resolveGlobalWorkspaceId } from '../services/workspace-resolver.js';
import type { HarnessModelsPushResult } from '../services/socketio-gateway.js';
import type { UpgradeRequestResult } from '../services/socketio-gateway.js';
import {
  HARNESS_KEY_PATTERN,
  validateHarnessSpecs,
  type HarnessSpec,
} from '../services/harness-specs.js';
import {
  BUILTIN_HARNESS_KEYS,
  harnessMinVersion,
  isSupportedWorkerVersion,
  maxWorkerVersion,
  sanitizeVersionForLog,
  supportsHarnessModelPush,
  MIN_HARNESS_WORKER_VERSION,
  MIN_UPGRADE_WORKER_VERSION,
} from '../services/worker-version.js';
import {
  WorkloadPlanError,
  collectWorkloadDefinitions,
  isContainerWorkloadKind,
  resolveFallbackWorkloadPlan,
  resolveRuntimeWorkloadPlan,
} from '../services/workload-plan.js';
import {
  ContainerBusyError,
  ContainerNotOnlineError,
  HarnessEnvironmentUnavailableError,
  InvalidRuntimeBatchError,
  RuntimeContainerNotFoundError,
  type WorkloadDispatcher,
} from '../services/workload-dispatcher.js';

const log = rootLogger.child({ component: 'internal-api' });

/** 单次启动可挂载的工作负载上限（契约 A.2.2 / 裁决 12）。 */
export const MAX_WORKLOAD_IDS = 10;

export interface CloudContainerJson {
  id: string;
  name: string;
  namespace: string;
  status: string;
  purpose: string;
  refId: string | null;
  userId: string | null;
  image: string;
  containerKey: string | null;
  createdAt: string;
  connectedAt: string | null;
  exitedAt: string | null;
  exitReason: string | null;
  workloadIds: string[];
  workloadPlan: WorkloadPlanEntry[];
  currentWorkloadName: string | null;
  installedWorkloads: Array<{
    workloadId: string;
    name: string;
    installedAt: string;
    source: string;
  }>;
  billingAccountId: string | null;
  billingStartedAt: string | null;
  // ---- 云容器规格快照（契约 A.3；历史行 null 容忍） ----
  specId: string | null;
  specName: string | null;
  specCpu: number | null;
  specMemoryGi: number | null;
  specEphemeralStorageGi: number | null;
  hostId: string | null;
  hostName: string | null;
  harnessTypes: string[];
  controllerKeyId: string | null;
  containerApiKeyId: string | null;
  agentGearVersion: string | null;
  expiresAt: string | null;
  // ---- 云存储（契约 A.3；历史行 null 容忍） ----
  storageId: string | null;
  storagePvcName: string | null;
  storageSizeGi: number | null;
  storageWorkspaceId: string | null;
  storageRestorePath: string | null;
  storageArchiveStatus: string | null;
  storageArchiveId: string | null;
  storageArchiveFileName: string | null;
  storageArchiveUsageBytes: number | null;
  storageArchiveStartedAt: string | null;
  storageArchiveFinishedAt: string | null;
  storageArchiveFailure: string | null;
  storageArchiveSkipped: boolean | null;
}

/** 严格对齐契约附录 A.3 的 JSON 结构。 */
export function toCloudContainerJson(entity: CloudContainerEntity): CloudContainerJson {
  return {
    id: entity.id,
    name: entity.name,
    namespace: entity.namespace,
    status: entity.status,
    purpose: entity.purpose,
    refId: entity.refId ?? null,
    userId: entity.userId ?? null,
    image: entity.image,
    containerKey: entity.containerKey ?? null,
    createdAt: entity.createdAt.toISOString(),
    connectedAt: entity.connectedAt ? entity.connectedAt.toISOString() : null,
    exitedAt: entity.exitedAt ? entity.exitedAt.toISOString() : null,
    exitReason: entity.exitReason ?? null,
    workloadIds: entity.workloadIds ?? [],
    workloadPlan: (entity.workloadPlan ?? []).map((entry) => ({
      workloadId: entry.workloadId,
      params: entry.params ?? {},
      implicit: entry.implicit === true,
      required: entry.required === true,
    })),
    currentWorkloadName: entity.currentWorkloadName ?? null,
    installedWorkloads: (entity.installedWorkloads ?? []).map((item) => ({
      workloadId: item.workloadId,
      name: item.name,
      installedAt: item.installedAt.toISOString(),
      source: item.source,
    })),
    billingAccountId: entity.billingAccountId ?? null,
    billingStartedAt: entity.billingStartedAt ? entity.billingStartedAt.toISOString() : null,
    specId: entity.specId ?? null,
    specName: entity.specName ?? null,
    specCpu: entity.specCpu ?? null,
    specMemoryGi: entity.specMemoryGi ?? null,
    specEphemeralStorageGi: entity.specEphemeralStorageGi ?? null,
    // 云容器字段（secrets 永不返回）
    hostId: entity.hostId ?? null,
    hostName: entity.hostName ?? null,
    harnessTypes: entity.harnessTypes ?? [],
    controllerKeyId: entity.controllerKeyId ?? null,
    containerApiKeyId: entity.containerApiKeyId ?? null,
    agentGearVersion: entity.agentGearVersion ?? null,
    expiresAt: entity.expiresAt ? entity.expiresAt.toISOString() : null,
    storageId: entity.storageId ?? null,
    storagePvcName: entity.storagePvcName ?? null,
    storageSizeGi: entity.storageSizeGi ?? null,
    storageWorkspaceId: entity.storageWorkspaceId ?? null,
    storageRestorePath: entity.storageRestorePath ?? null,
    storageArchiveStatus: entity.storageArchiveStatus ?? null,
    storageArchiveId: entity.storageArchiveId ?? null,
    storageArchiveFileName: entity.storageArchiveFileName ?? null,
    storageArchiveUsageBytes: entity.storageArchiveUsageBytes ?? null,
    storageArchiveStartedAt: entity.storageArchiveStartedAt
      ? entity.storageArchiveStartedAt.toISOString()
      : null,
    storageArchiveFinishedAt: entity.storageArchiveFinishedAt
      ? entity.storageArchiveFinishedAt.toISOString()
      : null,
    storageArchiveFailure: entity.storageArchiveFailure ?? null,
    storageArchiveSkipped:
      entity.storageArchiveSkipped === true
        ? true
        : entity.storageArchiveSkipped === false
          ? false
          : null,
  };
}

/** 严格对齐契约附录 A.6 的 JSON 结构（枚举小写）。 */
export function toCloudWorkloadLogJson(entity: CloudWorkloadLogEntity): Record<string, unknown> {
  return {
    id: entity.id,
    containerId: entity.containerId,
    workloadId: entity.workloadId,
    workloadName: entity.workloadName,
    phase: entity.phase,
    status: entity.status,
    script: entity.script,
    params: entity.params ?? {},
    required: entity.required === true,
    trigger: entity.trigger ?? 'start',
    source: entity.source ?? 'admin',
    exitCode: entity.exitCode ?? null,
    log: entity.log,
    startedAt: entity.startedAt ? entity.startedAt.toISOString() : null,
    finishedAt: entity.finishedAt ? entity.finishedAt.toISOString() : null,
    createdAt: entity.createdAt.toISOString(),
  };
}

export interface InternalRouterDeps {
  workloadRepository?: WorkloadRepository;
  workloadLogRepository?: WorkloadLogRepository;
  workloadDispatcher?: WorkloadDispatcher;
  /**
   * harness 请求缺失 `workspaceId` 时的全局工作区解析器（默认同库 `workspaces{tenantId,type:'global'}`）。
   * 可注入用于单测（无需真库）。
   */
  resolveGlobalWorkspaceId?: (tenantId: string) => Promise<string | null>;
  /**
   * 在线 worker 上报版本读取（socketio-gateway 注册信息）：runtime 安装 harness 负载的
   * 逐类型版本门禁使用；不可得（未注入/未注册）时放行并告警留痕（契约 A.2.5）。
   */
  getWorkerVersion?: (containerId: string) => string | undefined;
  /**
   * 运行期模型清单下发（socketio-gateway 注入）：emit `harness:models` 并等待 ack（≤10s）。
   * 未注入时端点返回 503 `UNAVAILABLE`（契约 A.2.15）。
   */
  requestHarnessModels?: (
    containerId: string,
    provision: ModelProvision,
    timeoutMs?: number,
    minimal?: boolean,
  ) => Promise<HarnessModelsPushResult>;

  /**
   * 升级事件触发（gateway 句柄）：A.2.14 端点 emit `agent-gear:upgrade` 并等待回执；
   * 缺省（单测/未注入）时端点按容器离线处理。
   */
  requestAgentGearUpgrade?: (
    containerId: string,
    payload?: { targetVersion?: string },
  ) => Promise<UpgradeRequestResult>;

  /** 云存储编排（PVC / 归档 / 恢复 / 用量 / 清理）；缺省时存储端点返回 503。 */
  storageService?: StorageService;

  /**
   * `harness:specs` 全量收敛（gateway 句柄注入）：内部刷新端点与运行期补装共用。
   * 缺省（单测/未注入）时刷新端点按成功 0 处理。
   */
  pushHarnessSpecs?: (containerId: string) => Promise<{ delivered: boolean }>;
}

/**
 * 解析并校验 `workloadIds`：必须为字符串数组、≤10、去重保序、且全部存在。
 * 返回 `null` 表示非法（调用方返回 400 `INVALID_WORKLOAD`）。
 */
async function resolveWorkloadIds(
  raw: unknown,
  workloadRepository: WorkloadRepository,
): Promise<string[] | null> {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  if (raw.some((value) => typeof value !== 'string' || value.length === 0)) return null;
  if (raw.length > MAX_WORKLOAD_IDS) return null;
  const deduped = dedupeWorkloadIds(raw as string[]);
  const found = await workloadRepository.findByIds(deduped);
  if (found.length !== deduped.length) return null;
  return deduped;
}

/**
 * 解析并校验 `workloadPlan`（契约 A.2.2）：数组、≤10、`workloadId` 去重且全部存在、
 * `params` 为对象、`implicit` 为布尔。返回 `null` 表示非法（调用方 400 `INVALID_WORKLOAD`）；
 * 未携带（`undefined`/`null`）返回空数组表示「无计划」。
 *
 * 缺省的 `params`/`implicit` 归一为 `{}` / `false`（与模型默认值及各读取层一致，
 * 避免「写入层宽松、读取层有默认、路由层却必填」的口径分裂）；类型错误仍 400。
 */
async function resolveWorkloadPlan(
  raw: unknown,
  workloadRepository: WorkloadRepository,
): Promise<WorkloadPlanEntry[] | null> {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  if (raw.length > MAX_WORKLOAD_IDS) return null;

  const entries: WorkloadPlanEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const { workloadId, params, implicit, required } = item as Record<string, unknown>;
    if (typeof workloadId !== 'string' || workloadId.length === 0) return null;
    if (seen.has(workloadId)) return null;
    if (params !== undefined && params !== null) {
      if (typeof params !== 'object' || Array.isArray(params)) return null;
    }
    if (implicit !== undefined && typeof implicit !== 'boolean') return null;
    // required：缺省/null 归一 false；非布尔 400（与 implicit 同口径，裁决 2）。
    if (required !== undefined && required !== null && typeof required !== 'boolean') return null;
    seen.add(workloadId);
    entries.push({
      workloadId,
      params: params ? { ...(params as Record<string, unknown>) } : {},
      implicit: implicit === true,
      required: required === true,
    });
  }

  if (entries.length > 0) {
    const found = await workloadRepository.findByIds(entries.map((entry) => entry.workloadId));
    if (found.length !== entries.length) return null;
    // container 只表达镜像归属，不得出现在显式执行计划中（D6 沿用既有 generic 文案）。
    if (found.some((workload) => isContainerWorkloadKind(workload.workloadKind))) return null;
  }
  return entries;
}

interface ParsedHarnessRequest {
  hostId: string;
  refId: string;
  userId: string;
  /** 租户归属（多租户一期）：与 `userId` 同值；旧版调用方缺省时回退 `userId`。 */
  tenantId: string;
  /**
   * 租户工作区归属（多租户二期）：请求显式下发优先；缺失时按 `tenantId` 解析同库
   * `workspaces{type:'global'}` 回退，解析不到为 `null`。
   */
  workspaceId: string | null;
  hostName: string;
  harnessTypes: string[];
  /** Harness 运行规格（引导快照）；旧载荷缺省为 null。 */
  harnessSpecs: HarnessSpec[] | null;
  controllerKeyId: string | null;
  containerApiKeyId: string | null;
  agentGearMinVersion: string;
  controllerId: string | null;
  expiresAt: Date;
  secrets: HarnessSecrets;
  /** 云存储挂载（可选；缺省 null 表示不挂载）。 */
  storage: StartStorageInput | null;
  /** 容器规格快照（可选；缺省 null 表示现状资源常量）。 */
  spec: StartSpecInput | null;
}

/** `parseHarnessRequest` 的可注入依赖（单测免真库）。 */
export interface ParseHarnessRequestDeps {
  resolveGlobalWorkspaceId?: (tenantId: string) => Promise<string | null>;
  /** 只读镜像：校验自定义 harness key 对应 `workloadKind='harness'` 行存在（缺失时降级格式校验）。 */
  workloadRepository?: WorkloadRepository;
}

/**
 * 解析 harness 请求的 `workspaceId`（多租户二期 / 契约附录 A.2.2）：
 * - 缺失 → 按 `tenantId` 解析全局工作区回退，解析不到置 `null` 并 warn（不阻断创建）；
 * - 解析异常（Mongo 不可用等）同样降级为 `null` + warn（容器仍可创建，迁移 002 可事后回填）。
 */
async function resolveHarnessWorkspaceId(
  tenantId: string,
  resolver: (tenantId: string) => Promise<string | null>,
): Promise<string | null> {
  try {
    const resolved = await resolver(tenantId);
    if (resolved) return resolved;
    log.warn(
      { tenantId },
      'harness 请求缺少 workspaceId 且未解析到全局工作区，已置 workspaceId=null',
    );
  } catch (err) {
    log.warn(
      { tenantId, err: err instanceof Error ? err : new Error(String(err)) },
      'harness 请求缺少 workspaceId，解析全局工作区失败，已置 workspaceId=null',
    );
  }
  return null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

/** 源 PVC 名称（服务端生成；契约 A.2.2）。 */
export const STORAGE_PVC_NAME_PATTERN = /^zag-storage-[a-z0-9-]+$/;
/** StorageClass 名称（DNS-1123 subdomain 子集）。 */
export const STORAGE_CLASS_PATTERN = /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/;
/** 归档路径（24 位 hex 工作区/存储 ID + ASCII 安全化文件名；裁决 6）。 */
export const ARCHIVE_PATH_PATTERN =
  /^\/archive\/[a-f0-9]{24}\/[a-f0-9]{24}\/[A-Za-z0-9._-]{1,120}\.tar\.gz2$/;
/** 归档文件名（ASCII 安全化 + 时间戳；agent-api 生成、cloud-controller 原样落库）。 */
export const ARCHIVE_FILE_NAME_PATTERN = /^[A-Za-z0-9._-]{1,120}\.tar\.gz2$/;

/**
 * 解析/校验启动请求的 `storage`（契约 A.2.2 / T-CC-J3）：
 * - 缺省/`null` → `null`（不挂载，行为与现状一致）；
 * - 非法 → `undefined`（调用方 400 INVALID_HARNESS，不创建 Job）。
 */
export function parseStorageRequest(raw: unknown): StartStorageInput | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;

  const id = nonEmptyString(record.id);
  const pvcName = nonEmptyString(record.pvcName);
  const workspaceId = nonEmptyString(record.workspaceId);
  if (!id || !pvcName || !workspaceId) return undefined;
  if (!/^[a-f0-9]{24}$/.test(id)) return undefined;
  // 源卷名必须与 storageId 对应（服务端派生），避免挂载到错误卷。
  if (pvcName !== `zag-storage-${id}` || !STORAGE_PVC_NAME_PATTERN.test(pvcName)) {
    return undefined;
  }

  const sizeGi = record.sizeGi;
  if (
    typeof sizeGi !== 'number' ||
    !Number.isInteger(sizeGi) ||
    sizeGi < 1 ||
    sizeGi > 30
  ) {
    return undefined;
  }

  let storageClass: string | null = null;
  const rawClass = record.storageClass;
  if (rawClass !== undefined && rawClass !== null && rawClass !== '') {
    if (
      typeof rawClass !== 'string' ||
      rawClass.length > 63 ||
      !STORAGE_CLASS_PATTERN.test(rawClass)
    ) {
      return undefined;
    }
    storageClass = rawClass;
  }

  let restore: { archivePath: string } | null = null;
  const rawRestore = record.restore;
  if (rawRestore !== undefined && rawRestore !== null) {
    if (typeof rawRestore !== 'object' || Array.isArray(rawRestore)) return undefined;
    const archivePath = nonEmptyString((rawRestore as Record<string, unknown>).archivePath);
    if (
      !archivePath ||
      archivePath.includes('..') ||
      !ARCHIVE_PATH_PATTERN.test(archivePath)
    ) {
      return undefined;
    }
    restore = { archivePath };
  }

  return {
    id,
    pvcName,
    sizeGi,
    workspaceId,
    storageClass,
    restore,
  };
}

/**
 * 解析/校验 harness 启动请求的 `spec`（契约 A.2.2）：
 * - 缺省/`null` → `null`（不指定规格，资源维持现状）；
 * - 合法 → 快照（三项整数 0..上限，全零或全正；部分为 0 拒绝）；
 * - 非法 → `undefined`（调用方 400 INVALID_HARNESS，不创建 Job）。
 */
export function parseSpecRequest(raw: unknown): StartSpecInput | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const id = nonEmptyString(record.id);
  const name = nonEmptyString(record.name);
  const cpu = record.cpu;
  const memoryGi = record.memoryGi;
  const ephemeralStorageGi = record.ephemeralStorageGi;
  if (!id || !name) return undefined;
  const values = [cpu, memoryGi, ephemeralStorageGi];
  if (
    values.some(
      (value) => typeof value !== 'number' || !Number.isInteger(value) || value < 0,
    )
  ) {
    return undefined;
  }
  const [cpuValue, memoryValue, ephemeralValue] = values as [number, number, number];
  if (cpuValue > 64 || memoryValue > 256 || ephemeralValue > 512) return undefined;
  const allZero = cpuValue === 0 && memoryValue === 0 && ephemeralValue === 0;
  const allPositive = cpuValue > 0 && memoryValue > 0 && ephemeralValue > 0;
  if (!allZero && !allPositive) return undefined;
  return {
    id,
    name,
    cpu: cpuValue,
    memoryGi: memoryValue,
    ephemeralStorageGi: ephemeralValue,
  };
}

function isStartablePurpose(value: unknown): value is (typeof STARTABLE_PURPOSES)[number] {
  return (
    typeof value === 'string' && (STARTABLE_PURPOSES as readonly string[]).includes(value)
  );
}

/**
 * 校验 `purpose=harness` 的必填字段（契约 A.2.2 / T-CC5）。非法返回 `null`
 * （调用方 400 `INVALID_HARNESS`，且不创建 Job）。`workloadPlan` 在解析计划后单独校验。
 *
 * 多租户二期：额外解析可选 `workspaceId`（显式下发但非法 → `null` → 400；缺失按 `tenantId`
 * 解析全局工作区回退，解析不到置 `null` 并 warn）。
 */
export async function parseHarnessRequest(
  body: Record<string, unknown>,
  deps: ParseHarnessRequestDeps = {},
): Promise<ParsedHarnessRequest | null> {
  const hostId = nonEmptyString(body.hostId);
  const refId = nonEmptyString(body.refId);
  const userId = nonEmptyString(body.userId);
  const hostName = nonEmptyString(body.hostName);
  // 契约 A.2.2：refId 即标准连接 ControllerKey ID（不再单独下发 controllerKeyId）。
  const controllerKeyId = refId;
  const containerApiKeyId = body.containerApiKeyId === undefined || body.containerApiKeyId === null
    ? null
    : nonEmptyString(body.containerApiKeyId);
  const agentGearMinVersion = nonEmptyString(body.agentGearMinVersion);
  if (!hostId || !refId || !userId || !hostName) return null;

  // 多租户一期（契约 A.2.2 / F8）：`tenantId` 与 `userId` 同值（个人专属租户 _id 复用 userId）。
  // 滚动升级兼容：旧版 agent-api 未下发 tenantId 时回退 `tenantId = userId` 并 warn
  //（发布顺序已保证新版 agent-api 先上线，回退仅兜底）；显式下发但非法（空串/非字符串）
  // 仍按 `400 INVALID_HARNESS` 处理，避免静默写入错误归属。
  const rawTenantId = body.tenantId;
  let tenantId: string;
  if (rawTenantId === undefined || rawTenantId === null) {
    tenantId = userId;
    log.warn({ userId }, 'harness 请求缺少 tenantId，已回退 tenantId=userId（一期恒等）');
  } else {
    const parsedTenantId = nonEmptyString(rawTenantId);
    if (!parsedTenantId) return null;
    tenantId = parsedTenantId;
  }

  // 多租户二期（契约 A.2.2 / F2）：`workspaceId` 可选（String 口径）。显式下发时按非空字符串校验
  //（空串/非字符串 → 400 `INVALID_HARNESS`）；缺失时按 `tenantId` 解析同库全局工作区回退，
  // 解析不到置 `null` 并 warn（不阻断容器创建）。
  const rawWorkspaceId = body.workspaceId;
  let workspaceId: string | null;
  if (rawWorkspaceId === undefined || rawWorkspaceId === null) {
    workspaceId = await resolveHarnessWorkspaceId(
      tenantId,
      deps.resolveGlobalWorkspaceId ?? resolveGlobalWorkspaceId,
    );
  } else {
    const parsedWorkspaceId = nonEmptyString(rawWorkspaceId);
    if (!parsedWorkspaceId) return null;
    workspaceId = parsedWorkspaceId;
  }

  if (!agentGearMinVersion || !/^\d+\.\d+\.\d+$/.test(agentGearMinVersion)) {
    return null;
  }
  if (
    body.containerApiKeyId !== undefined &&
    body.containerApiKeyId !== null &&
    !containerApiKeyId
  ) {
    return null;
  }

  const harnessTypes = body.harnessTypes;
  // harness 为可选工作负载：允许空数组（0-harness 云容器）；非空时每一项须为合法 harnessKey。
  if (
    !Array.isArray(harnessTypes) ||
    harnessTypes.some(
      (value) => typeof value !== 'string' || !HARNESS_KEY_PATTERN.test(value),
    )
  ) {
    return null;
  }
  const uniqueHarnessTypes = [...new Set(harnessTypes as string[])];

  // harnessSpecs（可选，引导快照）：与 harnessTypes 集合一致；旧载荷缺省时保持旧行为。
  let harnessSpecs: HarnessSpec[] | null = null;
  if (body.harnessSpecs !== undefined && body.harnessSpecs !== null) {
    const validated = validateHarnessSpecs(uniqueHarnessTypes, body.harnessSpecs);
    if (!validated.ok) return null;
    harnessSpecs = validated.specs;
  }

  // 只读镜像确认对应 harness 行存在（镜像不可用/查询失败时降级为仅格式校验）。
  if (deps.workloadRepository && uniqueHarnessTypes.length > 0) {
    try {
      const definitions = await deps.workloadRepository.findByHarnessKeys(uniqueHarnessTypes);
      // 镜像不可用/集合为空时降级为仅格式校验（避免控制面耦合与空测试库误拒）。
      if (definitions.length > 0) {
        const definedKeys = new Set(
          definitions
            .filter((definition) => String(definition.workloadKind ?? '').toLowerCase() === 'harness')
            .map((definition) => definition.harnessKey ?? definition.harnessType ?? ''),
        );
        if (uniqueHarnessTypes.some((key) => !definedKeys.has(key))) {
          return null;
        }
      } else {
        log.warn(
          {
            component: 'harness-specs',
            reason: 'mirror_unavailable',
            harnessKeys: uniqueHarnessTypes,
          },
          'harness types mirror empty; falling back to format validation',
        );
      }
    } catch (err) {
      log.warn(
        {
          component: 'harness-specs',
          reason: 'mirror_lookup_failed',
          harnessKeys: uniqueHarnessTypes,
          err: err instanceof Error ? err : new Error(String(err)),
        },
        'harness types mirror lookup failed; falling back to format validation',
      );
    }
  }

  // 自定义 Harness 依赖运行期规格下发：缺失 harnessSpecs 时拒绝（内置 key 保持旧载荷兼容）。
  const hasCustomHarness = uniqueHarnessTypes.some(
    (key) => !(BUILTIN_HARNESS_KEYS as readonly string[]).includes(key),
  );
  if (hasCustomHarness && harnessSpecs === null) return null;

  const rawExpiresAt = body.expiresAt;
  const expiresAt =
    typeof rawExpiresAt === 'string' && rawExpiresAt.trim().length > 0
      ? new Date(rawExpiresAt)
      : null;
  if (!expiresAt || Number.isNaN(expiresAt.getTime())) return null;

  const rawSecrets = body.secrets;
  if (!rawSecrets || typeof rawSecrets !== 'object' || Array.isArray(rawSecrets)) return null;
  const record = rawSecrets as Record<string, unknown>;
  const secrets: HarnessSecrets = {
    hostEndpoint: nonEmptyString(record.hostEndpoint) ?? '',
    hostKey: nonEmptyString(record.hostKey) ?? '',
    modelApiKey: nonEmptyString(record.modelApiKey) ?? '',
    modelBaseUrl: nonEmptyString(record.modelBaseUrl) ?? '',
    modelIds: nonEmptyString(record.modelIds) ?? '',
    defaultWorkspace: nonEmptyString(record.defaultWorkspace) ?? '',
  };
  // 可选字段（滚动升级期间旧调用方不下发）：非空字符串才透传，不参与必填校验。
  const modelContextLengths = nonEmptyString(record.modelContextLengths);
  if (modelContextLengths) secrets.modelContextLengths = modelContextLengths;
  if (Object.values(secrets).some((value) => value.length === 0)) return null;

  // 运行期模型清单（agent-gear 2.20.0 起，可选；契约 A.2.2）。必须在必填 6 字段校验**之后**
  // 解析，否则不传该字段的旧调用方会直接 400（F15）。显式下发但空串/非字符串 → 400。
  const rawModelProviders = record.modelProviders;
  if (rawModelProviders !== undefined && rawModelProviders !== null) {
    const modelProviders = nonEmptyString(rawModelProviders);
    if (!modelProviders) return null;
    secrets.modelProviders = modelProviders;
  }

  const controllerId = nonEmptyString(body.controllerId);

  // 云存储（可选）：非法 storage 直接 400 INVALID_HARNESS（不创建 Job）。
  const storage = parseStorageRequest(body.storage);
  if (storage === undefined) return null;

  // 容器规格（可选）：非法 spec 直接 400 INVALID_HARNESS（不创建 Job）。
  const spec = parseSpecRequest(body.spec);
  if (spec === undefined) return null;

  return {
    hostId,
    refId,
    userId,
    tenantId,
    workspaceId,
    hostName,
    harnessTypes: uniqueHarnessTypes,
    harnessSpecs,
    controllerKeyId,
    containerApiKeyId,
    // C-4 / A7：落库下限恒为 MIN_HARNESS_WORKER_VERSION（2.17.1，fs:read-file / 有序 parts / MCP 按名超时）；
    // 含自定义 key 时按 harnessMinVersion 上调到 2.30.0，注册门禁按落库值生效。
    agentGearMinVersion: maxWorkerVersion(
      maxWorkerVersion(agentGearMinVersion, harnessMinVersion(uniqueHarnessTypes)),
      MIN_HARNESS_WORKER_VERSION,
    ),
    controllerId,
    expiresAt,
    secrets,
    storage,
    spec,
  };
}

/** 工作负载是否为 harness 类别（`workloadKind=harness` 或带 `harnessType`）。 */
function isHarnessWorkload(workload: {
  workloadKind?: string | null;
  harnessType?: string | null;
}): boolean {
  return (
    String(workload.workloadKind ?? '').toLowerCase() === 'harness' ||
    Boolean(workload.harnessType)
  );
}

/**
 * runtime 安装 harness 负载的逐类型版本门禁（契约 A.2.5 第 3 条）。
 *
 * - 所需版本 = `harnessMinVersion([harnessKey])`：内置 key 按类型常量，
 *   自定义 key 取动态规格能力版本（2.30.0）；
 * - 在线 worker 版本不可得（未注入/未注册）→ 放行并 `warn` 留痕；
 * - 不满足 → 返回可读错误文案（调用方 400 `INVALID_WORKLOAD`）；满足 → `null`。
 */
function checkRuntimeHarnessVersionGate(
  containerId: string,
  workload: { name: string; workloadKind?: string | null; harnessType?: string | null; harnessKey?: string | null } | undefined,
  getWorkerVersion?: (containerId: string) => string | undefined,
): string | null {
  if (!workload) return null;
  if (!isHarnessWorkload(workload)) return null;

  const harnessKey = workload.harnessKey ?? workload.harnessType ?? '';
  const required = harnessKey
    ? harnessMinVersion([harnessKey])
    : MIN_HARNESS_WORKER_VERSION;
  const current = getWorkerVersion?.(containerId);
  if (!current) {
    log.warn(
      {
        component: 'internal-api',
        event: 'runtime-harness-version-unknown',
        containerId,
        harnessKey,
        required,
      },
      'worker version unavailable; allowing harness install',
    );
    return null;
  }
  const support = isSupportedWorkerVersion(current, required);
  if (support.supported) return null;
  const currentVersion = sanitizeVersionForLog(current);
  log.warn(
    {
      component: 'internal-api',
      event: 'runtime-harness-version-rejected',
      containerId,
      harnessKey,
      required,
      currentVersion,
      reason: support.reason,
    },
    'worker version too low for harness install',
  );
  return `agent-gear 版本不兼容：安装「${workload.name}」需要 >= ${required}，当前 ${currentVersion}`;
}

export function createInternalRouter(
  containerService: ContainerService,
  deps: InternalRouterDeps = {},
): Router {
  const router = Router();
  const workloadRepository = deps.workloadRepository ?? new InMemoryWorkloadRepository();
  const workloadLogRepository = deps.workloadLogRepository ?? new InMemoryWorkloadLogRepository();
  const workloadDispatcher = deps.workloadDispatcher;
  const globalWorkspaceResolver = deps.resolveGlobalWorkspaceId;

  /**
   * Harness 运行规格刷新（契约 A.2.16）：按 key（缺省全部）向 online 且命中的容器
   * 逐个下发 `harness:specs`（全量替换）；返回 `{delivered, skipped}`，无匹配返回 0。
   */
  router.post('/harness-specs/refresh', async (req: Request, res: Response) => {
    const rawKey = (req.body as { harnessKey?: unknown } | undefined)?.harnessKey;
    let harnessKey: string | null = null;
    if (rawKey !== undefined && rawKey !== null) {
      if (typeof rawKey !== 'string' || !HARNESS_KEY_PATTERN.test(rawKey)) {
        res.status(400).json({ error: 'INVALID_HARNESS_KEY' });
        return;
      }
      harnessKey = rawKey;
    }

    let delivered = 0;
    let skipped = 0;
    try {
      const containers = await containerService.list();
      const targets = containers.filter(
        (container) =>
          container.status === 'online' &&
          (harnessKey === null ||
            (Array.isArray(container.harnessTypes) &&
              container.harnessTypes.includes(harnessKey))),
      );
      for (const container of targets) {
        if (!deps.pushHarnessSpecs) {
          skipped += 1;
          continue;
        }
        try {
          const result = await deps.pushHarnessSpecs(container.id);
          if (result.delivered) delivered += 1;
          else skipped += 1;
        } catch (err) {
          skipped += 1;
          log.warn(
            { err: err instanceof Error ? err : new Error(String(err)), containerId: container.id, harnessKey },
            'harness specs refresh failed for container',
          );
        }
      }
      res.json({ delivered, skipped });
    } catch (err) {
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.get('/containers', async (req: Request, res: Response) => {
    try {
      const hostId = typeof req.query.hostId === 'string' ? req.query.hostId : undefined;
      const userId = typeof req.query.userId === 'string' ? req.query.userId : undefined;
      const containers = await containerService.list();
      // 可选过滤（契约 A.2.1）：无参数保持全量，admin 兼容。
      const filtered = containers.filter(
        (container) =>
          (hostId === undefined || container.hostId === hostId) &&
          (userId === undefined || container.userId === userId),
      );
      res.json(filtered.map(toCloudContainerJson));
    } catch (err) {
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.post('/containers', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const purpose = body.purpose;
    if (!isStartablePurpose(purpose)) {
      res.status(400).json({
        error: 'UNSUPPORTED_PURPOSE',
        message: '该任务类型暂未开放',
      });
      return;
    }
    const isHarness = purpose === 'harness';
    const harness = isHarness
      ? await parseHarnessRequest(body, {
          ...(globalWorkspaceResolver ? { resolveGlobalWorkspaceId: globalWorkspaceResolver } : {}),
          workloadRepository,
        })
      : null;
    if (isHarness && !harness) {
      res.status(400).json({
        error: 'INVALID_HARNESS',
        message: '云容器参数非法（缺少必填字段、harness key 非法或 secrets 不完整）',
      });
      return;
    }
    // harness 的 refId 语义为 controllerKeyId（裁决 A7）；idle 保持自由字符串。
    const refId = harness
      ? harness.refId
      : typeof body.refId === 'string'
        ? body.refId
        : null;
    const rawBillingAccountId = body.billingAccountId;
    if (
      rawBillingAccountId !== undefined &&
      rawBillingAccountId !== null &&
      (typeof rawBillingAccountId !== 'string' || rawBillingAccountId.length === 0)
    ) {
      res.status(400).json({
        error: 'INVALID_BILLING_ACCOUNT',
        message: 'billingAccountId 非法（须为非空字符串）',
      });
      return;
    }
    const billingAccountId =
      typeof rawBillingAccountId === 'string' ? rawBillingAccountId : null;

    let imageOverride: string | null = null;
    if (body.image !== undefined && body.image !== null) {
      if (typeof body.image !== 'string') {
        res.status(400).json({ error: 'INVALID_BODY', message: 'image 非法（须为有效 OCI 镜像字符串）' });
        return;
      }
      const trimmedImage = body.image.trim();
      if (!trimmedImage || trimmedImage.length > 512 || /[\s\0-\x1f]/.test(trimmedImage)) {
        res.status(400).json({ error: 'INVALID_BODY', message: 'image 非法（须为有效 OCI 镜像字符串）' });
        return;
      }
      imageOverride = trimmedImage;
    }

    let containerKey: string | null = null;
    if (body.containerKey !== undefined && body.containerKey !== null) {
      if (typeof body.containerKey !== 'string') {
        res.status(400).json({ error: 'INVALID_BODY', message: 'containerKey 非法' });
        return;
      }
      const trimmedKey = body.containerKey.trim();
      if (!trimmedKey || trimmedKey.length > 64) {
        res.status(400).json({ error: 'INVALID_BODY', message: 'containerKey 非法' });
        return;
      }
      containerKey = trimmedKey;
    }

    let workloadIds: string[];
    let plan: WorkloadPlanEntry[];
    try {
      const resolved = await resolveWorkloadIds(body.workloadIds, workloadRepository);
      if (resolved === null) {
        res.status(400).json({
          error: 'INVALID_WORKLOAD',
          message: `workloadIds 非法（须为已存在、去重且不超过 ${MAX_WORKLOAD_IDS} 个的工作负载 ID）`,
        });
        return;
      }
      workloadIds = resolved;

      const resolvedPlan = await resolveWorkloadPlan(body.workloadPlan, workloadRepository);
      if (resolvedPlan === null) {
        res.status(400).json({
          error: 'INVALID_WORKLOAD',
          message: `workloadPlan 非法（须为已展开、去重且不超过 ${MAX_WORKLOAD_IDS} 个条目的数组）`,
        });
        return;
      }
      plan = resolvedPlan;
    } catch (err) {
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    // 优先使用请求下发的 plan；无 plan 且仅有 workloadIds（旧版 admin-api）时按只读定义兜底展开。
    const hadExplicitPlan = plan.length > 0;
    let effectivePlan: WorkloadPlanEntry[] = plan;
    if (effectivePlan.length === 0 && workloadIds.length > 0) {
      try {
        const definitions = await collectWorkloadDefinitions(workloadIds, (ids) =>
          workloadRepository.findByIds(ids),
        );
        effectivePlan = resolveFallbackWorkloadPlan(workloadIds, definitions);
      } catch (err) {
        if (err instanceof WorkloadPlanError) {
          res.status(400).json({ error: 'INVALID_WORKLOAD', message: err.message });
          return;
        }
        res.status(500).json({
          error: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : String(err),
        });
        return;
      }
    }

    // 契约 A.2.2（本期放宽）：harness 的 workloadPlan **允许为空**（0 harness + 0 standard
    // 场景）；无初始化脚本时容器直接 online，后续可在设置-工作负载补装。

    const harnessOptions: StartHarnessOptions = harness
      ? {
          hostId: harness.hostId,
          hostName: harness.hostName,
          harnessTypes: harness.harnessTypes,
          harnessSpecs: harness.harnessSpecs,
          controllerKeyId: harness.controllerKeyId,
          containerApiKeyId: harness.containerApiKeyId,
          agentGearMinVersion: harness.agentGearMinVersion,
          userId: harness.userId,
          tenantId: harness.tenantId,
          workspaceId: harness.workspaceId,
          expiresAt: harness.expiresAt,
          controllerId: harness.controllerId,
          secrets: harness.secrets,
          storage: harness.storage,
          spec: harness.spec,
        }
      : {};

    try {
      // 契约 A.2.2：显式下发 plan 时由 plan 派生 workloadIds；仅 workloadIds 的旧版请求
      // 按选择顺序落库 workloadIds（兜底展开的 plan 仅用于执行），二者不产生静默偏差。
      const created = await containerService.start(purpose, refId, workloadIds, effectivePlan, {
        deriveWorkloadIdsFromPlan: hadExplicitPlan,
        billingAccountId,
        image: imageOverride,
        containerKey,
        ...harnessOptions,
      });
      res.status(201).json(toCloudContainerJson(created));
    } catch (err) {
      if (err instanceof UnsupportedPurposeError) {
        res.status(400).json({ error: 'UNSUPPORTED_PURPOSE', message: err.message });
        return;
      }
      res.status(500).json({
        error: 'CREATE_FAILED',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.get('/containers/:id/workload-logs', async (req: Request, res: Response) => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    try {
      const container = await containerService.getById(id);
      if (!container) {
        res.status(404).json({ error: 'NOT_FOUND', message: `Container not found: ${id}` });
        return;
      }
      const logs = await workloadLogRepository.findByContainer(id);
      res.json(logs.map(toCloudWorkloadLogJson));
    } catch (err) {
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  function respondRuntimeError(res: Response, err: unknown): void {
    if (err instanceof RuntimeContainerNotFoundError) {
      res.status(404).json({ error: 'NOT_FOUND', message: err.message });
      return;
    }
    if (err instanceof ContainerNotOnlineError) {
      res.status(409).json({ error: 'CONTAINER_NOT_ONLINE', message: err.message });
      return;
    }
    if (err instanceof ContainerBusyError) {
      res.status(409).json({ error: 'CONTAINER_BUSY', message: err.message });
      return;
    }
    if (err instanceof InvalidRuntimeBatchError) {
      res.status(400).json({ error: 'INVALID_WORKLOAD', message: err.message });
      return;
    }
    if (err instanceof HarnessEnvironmentUnavailableError) {
      // 云端环境缺失属可读、可重试（用户可稍后重试或联系管理员），不下发半套配置。
      res.status(400).json({ error: 'INVALID_WORKLOAD', message: err.message });
      return;
    }
    if (err instanceof WorkloadPlanError) {
      res.status(400).json({ error: 'INVALID_WORKLOAD', message: err.message });
      return;
    }
    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: err instanceof Error ? err.message : String(err),
    });
  }

  function parseSource(raw: unknown): 'user' | 'mcp' | 'system' | null {
    if (raw === undefined || raw === null) return 'user';
    return raw === 'user' || raw === 'mcp' || raw === 'system' ? raw : null;
  }

  router.post('/containers/:containerId/workloads', async (req: Request, res: Response) => {
    if (!workloadDispatcher) {
      res.status(503).json({ error: 'UNAVAILABLE', message: 'workload dispatcher not configured' });
      return;
    }
    const containerId = String(req.params.containerId);
    if (!mongoose.isValidObjectId(containerId)) {
      res.status(404).json({ error: 'NOT_FOUND', message: `Container not found: ${containerId}` });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const workloadId = typeof body.workloadId === 'string' ? body.workloadId : '';
    if (!mongoose.isValidObjectId(workloadId)) {
      res.status(400).json({ error: 'INVALID_WORKLOAD', message: 'workloadId 非法' });
      return;
    }
    if (
      body.params !== undefined &&
      body.params !== null &&
      (typeof body.params !== 'object' || Array.isArray(body.params))
    ) {
      res.status(400).json({ error: 'INVALID_WORKLOAD', message: 'params 非法' });
      return;
    }
    const source = parseSource(body.source);
    if (!source || source === 'system') {
      res.status(400).json({ error: 'INVALID_WORKLOAD', message: 'source 非法' });
      return;
    }

    try {
      const definitions = await collectWorkloadDefinitions([workloadId], (ids) =>
        workloadRepository.findByIds(ids),
      );
      const targetDefinition = definitions.find((definition) => definition.id === workloadId);
      if (targetDefinition && isContainerWorkloadKind(targetDefinition.workloadKind)) {
        res.status(400).json({
          error: 'INVALID_WORKLOAD',
          message: 'container workload cannot be installed at runtime',
        });
        return;
      }
      const plan = resolveRuntimeWorkloadPlan({
        workloadId,
        params:
          body.params && typeof body.params === 'object' && !Array.isArray(body.params)
            ? (body.params as Record<string, unknown>)
            : {},
        definitions,
      });
      const workloads = await workloadRepository.findByIds(plan.map((entry) => entry.workloadId));
      const byId = new Map(workloads.map((workload) => [workload.id, workload]));
      const entries = plan
        .map((entry) => {
          const workload = byId.get(entry.workloadId);
          if (!workload) return null;
          // 纵深防御：历史/异常定义中的 container 不生成运行期执行项。
          if (isContainerWorkloadKind(workload.workloadKind)) return null;
          const script = workload.initScript ?? '';
          if (script.trim().length === 0) return null;
          return {
            workloadId: entry.workloadId,
            workloadName: workload.name,
            script,
            params: entry.params ?? {},
            requiresHarnessEnv: isHarnessWorkload(workload),
          };
        })
        .filter(
          (entry): entry is NonNullable<typeof entry> => entry !== null,
        );
      if (entries.length === 0) {
        res.status(400).json({ error: 'INVALID_WORKLOAD', message: '工作负载无初始化脚本' });
        return;
      }
      // 契约 A.2.5：harness 负载安装前逐类型版本门禁（版本不可得 → 放行 + 告警留痕）。
      const gateError = checkRuntimeHarnessVersionGate(
        containerId,
        byId.get(workloadId),
        deps.getWorkerVersion,
      );
      if (gateError) {
        res.status(400).json({ error: 'INVALID_WORKLOAD', message: gateError });
        return;
      }
      const result = await workloadDispatcher.startRuntimeBatch(containerId, {
        entries,
        source,
      });
      res.status(200).json(result);
    } catch (err) {
      respondRuntimeError(res, err);
    }
  });

  router.post('/containers/:containerId/runtime-scripts', async (req: Request, res: Response) => {
    if (!workloadDispatcher) {
      res.status(503).json({ error: 'UNAVAILABLE', message: 'workload dispatcher not configured' });
      return;
    }
    const containerId = String(req.params.containerId);
    if (!mongoose.isValidObjectId(containerId)) {
      res.status(404).json({ error: 'NOT_FOUND', message: `Container not found: ${containerId}` });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const workloadId = typeof body.workloadId === 'string' ? body.workloadId : '';
    const workloadName =
      typeof body.workloadName === 'string' ? body.workloadName.trim() : '';
    const script = typeof body.script === 'string' ? body.script : '';
    if (
      !mongoose.isValidObjectId(workloadId) ||
      !workloadName ||
      script.trim().length === 0 ||
      Buffer.byteLength(script, 'utf8') > 16 * 1024
    ) {
      res.status(400).json({ error: 'INVALID_SCRIPT', message: '脚本参数非法' });
      return;
    }
    if (
      body.params !== undefined &&
      body.params !== null &&
      (typeof body.params !== 'object' || Array.isArray(body.params))
    ) {
      res.status(400).json({ error: 'INVALID_SCRIPT', message: 'params 非法' });
      return;
    }
    if (
      body.githubAuth !== undefined &&
      body.githubAuth !== null &&
      typeof body.githubAuth !== 'boolean'
    ) {
      res.status(400).json({ error: 'INVALID_SCRIPT', message: 'githubAuth 非法' });
      return;
    }
    let githubRepoFullName: string | undefined;
    if (body.githubRepoFullName !== undefined && body.githubRepoFullName !== null) {
      const value = typeof body.githubRepoFullName === 'string' ? body.githubRepoFullName.trim() : '';
      if (!value || value.length > 200 || !/^[\w.-]+\/[\w.-]+$/.test(value)) {
        res.status(400).json({ error: 'INVALID_SCRIPT', message: 'githubRepoFullName 非法' });
        return;
      }
      githubRepoFullName = value;
    }
    const source = parseSource(body.source);
    if (!source) {
      res.status(400).json({ error: 'INVALID_SCRIPT', message: 'source 非法' });
      return;
    }

    try {
      const result = await workloadDispatcher.startRuntimeBatch(containerId, {
        entries: [
          {
            workloadId,
            workloadName,
            script,
            params:
              body.params && typeof body.params === 'object' && !Array.isArray(body.params)
                ? (body.params as Record<string, unknown>)
                : {},
          },
        ],
        source,
        githubAuth: body.githubAuth === true,
        ...(githubRepoFullName ? { githubRepoFullName } : {}),
      });
      res.status(200).json({ batchId: result.batchId, logId: result.items[0]?.logId ?? null });
    } catch (err) {
      respondRuntimeError(res, err);
    }
  });

  /**
   * 运行期模型清单下发（契约 A.2.15）：先更新 `SecretStore` + `cloudcontainersecrets`
   * （`modelProviders` 原样 + 旧字段投影），再 emit `harness:models` 并等待 ack（≤10s）。
   *
   * 状态矩阵（计划 D10）：不存在/非法 id → 404；payload 非法 → 400（先于离线/版本短路）；
   * 终态 → 409 `CONTAINER_NOT_ONLINE`；secret 缺失（已销毁）→ 409；网关未注入 → 503。
   * 通过上述校验后**先持久化** secret（`modelProviders` + 旧字段投影，D11/F17）：
   * creating/connecting/initializing → 200 `{delivered:false, reason:'offline'}`（不 emit）；
   * worker 版本可得且 <2.20.0 → 200 `worker_unsupported`（不 emit）；其余 emit 并等 ack。
   * `delivered=false` 不视为失败（D11）。
   */
  router.post(
    '/containers/:containerId/harness-models',
    async (req: Request, res: Response) => {
      const requestHarnessModels = deps.requestHarnessModels;
      if (!requestHarnessModels) {
        res.status(503).json({ error: 'UNAVAILABLE', message: 'worker gateway not configured' });
        return;
      }
      const containerId = String(req.params.containerId);
      if (!mongoose.isValidObjectId(containerId)) {
        res.status(404).json({ error: 'NOT_FOUND', message: `Container not found: ${containerId}` });
        return;
      }

      try {
        const container = await containerService.get(containerId);
        if (!container) {
          res.status(404).json({ error: 'NOT_FOUND', message: `Container not found: ${containerId}` });
          return;
        }
        if (isTerminalStatus(container.status)) {
          res.status(409).json({
            error: 'CONTAINER_NOT_ONLINE',
            message: `容器不在线（${container.status}）`,
          });
          return;
        }

        // payload 校验先于离线/版本短路：非法载荷不得被 `200 delivered:false` 掩盖（返回 400）。
        const body = (req.body ?? {}) as Record<string, unknown>;
        const provision = parseModelProvisionPayload(body.provision);
        if (!provision || (body.minimal !== undefined && typeof body.minimal !== 'boolean')) {
          res.status(400).json({
            error: 'INVALID_MODEL_PROVISION',
            message: 'provision 结构非法',
          });
          return;
        }
        const minimal = body.minimal === true;

        // 先持久化（内存 + 落库）再判断可下发性/emit（D11）：
        // secret 是「下次任意变更自然收敛」的兜底事实源，离线/版本不支持的当次载荷也不能丢
        // （否则运行期补装 harness 的 init 脚本会拿到创建期旧快照）。
        const updated = await containerService.updateModelProvision(containerId, provision);
        if (!updated) {
          res.status(409).json({
            error: 'CONTAINER_NOT_ONLINE',
            message: '容器 secret 不存在（可能已销毁）',
          });
          return;
        }

        if (container.status !== 'online') {
          // 创建中间态：非错误，下一次任意模型变更或创建期快照会自然收敛。
          res.status(200).json({ delivered: false, reason: 'offline' });
          return;
        }

        // 版本短路：仅在版本可得且低于 2.20.0 时跳过 emit（避免旧容器批量 10s 空等）。
        // 注意只豁免 emit，持久化已在上方完成。
        const workerVersion = deps.getWorkerVersion?.(containerId);
        if (!supportsHarnessModelPush(workerVersion)) {
          log.info(
            {
              event: 'harness-models-worker-unsupported',
              containerId,
              workerVersion: sanitizeVersionForLog(workerVersion),
            },
            'worker does not support harness:models; skipping push',
          );
          res.status(200).json({ delivered: false, reason: 'worker_unsupported' });
          return;
        }

        const result = await requestHarnessModels(containerId, provision, undefined, minimal);
        res.status(200).json(result);
      } catch (err) {
        res.status(500).json({
          error: 'INTERNAL_ERROR',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  // 立即升级云容器工作组件（契约 A.2.14）：online/版本/在飞门禁 → gateway emit + 回执等待。
  router.post('/containers/:id/upgrade-agent-gear', async (req: Request, res: Response) => {
    const containerId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    try {
      const container = await containerService.getById(containerId);
      if (!container) {
        res.status(404).json({ error: 'NOT_FOUND', message: '容器不存在' });
        return;
      }
      if (container.status !== 'online' || !deps.requestAgentGearUpgrade) {
        res.status(409).json({ error: 'CONTAINER_NOT_ONLINE', message: '容器不在线' });
        return;
      }
      const reportedVersion = deps.getWorkerVersion?.(containerId);
      const support = isSupportedWorkerVersion(reportedVersion, MIN_UPGRADE_WORKER_VERSION);
      if (!support.supported) {
        res.status(400).json({
          error: 'UPGRADE_UNSUPPORTED',
          message: `agent-gear 版本不支持立即升级：需要 >= ${MIN_UPGRADE_WORKER_VERSION}，当前 ${sanitizeVersionForLog(reportedVersion)}`,
        });
        return;
      }
      const rawTarget = (req.body ?? {}).targetVersion;
      if (rawTarget !== undefined && rawTarget !== null && typeof rawTarget !== 'string') {
        res.status(400).json({ error: 'INVALID_BODY', message: 'targetVersion 必须为字符串' });
        return;
      }
      const requestPayload =
        typeof rawTarget === 'string' && rawTarget.trim().length > 0
          ? { targetVersion: rawTarget.trim() }
          : undefined;
      const result = await deps.requestAgentGearUpgrade(containerId, requestPayload);
      if (result.code === 'NOT_ONLINE') {
        res.status(409).json({ error: 'CONTAINER_NOT_ONLINE', message: '容器不在线' });
        return;
      }
      if (result.code === 'IN_PROGRESS') {
        res.status(409).json({ error: 'UPGRADE_IN_PROGRESS', message: '升级已在进行中' });
        return;
      }
      if (result.code === 'NOT_ACCEPTED') {
        res.status(409).json({ error: 'UPGRADE_NOT_ACCEPTED', message: '云容器未接受升级指令' });
        return;
      }
      res.status(200).json({
        accepted: true,
        containerId,
        currentVersion: result.currentVersion ?? reportedVersion ?? null,
      });
    } catch (err) {
      res.status(500).json({
        error: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  router.delete('/containers/:id', async (req: Request, res: Response) => {
    try {
      const bodyReason = req.body?.reason;
      const queryReason = Array.isArray(req.query.reason) ? req.query.reason[0] : req.query.reason;
      const rawReason = typeof bodyReason === 'string' ? bodyReason : queryReason;
      const reason =
        typeof rawReason === 'string' && rawReason.trim().length > 0
          ? rawReason.trim()
          : undefined;
      // 契约 A.2.3：`storageArchive` 仅接受布尔；缺省/true = 归档，false = 落跳过标记。
      const rawStorageArchive = req.body?.storageArchive;
      if (
        rawStorageArchive !== undefined &&
        rawStorageArchive !== null &&
        typeof rawStorageArchive !== 'boolean'
      ) {
        res.status(400).json({ error: 'INVALID_BODY', message: 'storageArchive 必须为布尔值' });
        return;
      }
      const destroyOptions: { reason?: string; storageArchive?: boolean } = {};
      if (reason) destroyOptions.reason = reason;
      if (typeof rawStorageArchive === 'boolean') {
        destroyOptions.storageArchive = rawStorageArchive;
      }
      const result = await containerService.destroy(
        Array.isArray(req.params.id) ? req.params.id[0] : req.params.id,
        Object.keys(destroyOptions).length > 0 ? destroyOptions : undefined,
      );
      // 契约 A.2.3：透出 deletedJob，调用方可观察本次是否真实回收了残留 Job（问题 50）。
      res.json({ success: result.success, deletedJob: result.deletedJob });
    } catch (err) {
      if (err instanceof ContainerNotFoundError) {
        res.status(404).json({ error: 'NOT_FOUND', message: err.message });
        return;
      }
      res.status(500).json({
        error: 'DESTROY_FAILED',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const storageService = deps.storageService;

  function respondStorageError(res: Response, err: unknown): void {
    if (err instanceof StorageContainerNotFoundError) {
      res.status(404).json({ error: 'NOT_FOUND', message: err.message });
      return;
    }
    if (err instanceof StorageNotFoundError) {
      res.status(404).json({ error: 'STORAGE_NOT_FOUND', message: err.message });
      return;
    }
    if (err instanceof StoragePvcConflictError) {
      res.status(409).json({ error: 'STORAGE_PVC_CONFLICT', message: err.message });
      return;
    }
    if (err instanceof StorageInUseError) {
      res.status(409).json({ error: 'STORAGE_IN_USE', message: err.message });
      return;
    }
    if (err instanceof StorageArchiveRunningError) {
      res.status(409).json({
        error: 'ARCHIVE_RUNNING',
        message: err.message,
        ...(err.archiveId ? { archiveId: err.archiveId } : {}),
      });
      return;
    }
    if (err instanceof OperationRunningError) {
      res.status(409).json({ error: 'OPERATION_RUNNING', message: err.message });
      return;
    }
    if (err instanceof InvalidOperationIdError) {
      res.status(400).json({ error: 'INVALID_BODY', message: err.message });
      return;
    }
    if (err instanceof ContainerActiveError) {
      res.status(409).json({ error: 'CONTAINER_ACTIVE', message: err.message });
      return;
    }
    if (err instanceof ContainerNotActiveError) {
      res.status(409).json({ error: 'CONTAINER_NOT_ACTIVE', message: err.message });
      return;
    }
    if (err instanceof NoStorageError) {
      res.status(409).json({ error: 'NO_STORAGE', message: err.message });
      return;
    }
    res.status(500).json({
      error: 'INTERNAL_ERROR',
      message: err instanceof Error ? err.message : String(err),
    });
  }

  function requireStorageService(res: Response): StorageService | null {
    if (storageService) return storageService;
    res.status(503).json({ error: 'UNAVAILABLE', message: 'storage service not configured' });
    return null;
  }

  function paramString(value: string | string[] | undefined): string {
    return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
  }

  router.post('/storages', async (req: Request, res: Response) => {
    const service = requireStorageService(res);
    if (!service) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const storageId = nonEmptyString(body.storageId);
    const tenantId = nonEmptyString(body.tenantId);
    const workspaceId = nonEmptyString(body.workspaceId);
    const sizeGi = body.sizeGi;
    if (
      !storageId ||
      !tenantId ||
      !workspaceId ||
      typeof sizeGi !== 'number' ||
      !Number.isInteger(sizeGi) ||
      sizeGi < 1 ||
      sizeGi > 30
    ) {
      res.status(400).json({
        error: 'INVALID_BODY',
        message: 'storageId/tenantId/workspaceId 与 sizeGi(1..30 整数) 为必填',
      });
      return;
    }
    let storageClass: string | null = null;
    const rawClass = body.storageClass;
    if (rawClass !== undefined && rawClass !== null && rawClass !== '') {
      if (
        typeof rawClass !== 'string' ||
        rawClass.length > 63 ||
        !STORAGE_CLASS_PATTERN.test(rawClass)
      ) {
        res.status(400).json({ error: 'INVALID_BODY', message: 'storageClass 非法' });
        return;
      }
      storageClass = rawClass;
    }
    try {
      const result = await service.createStorage({
        storageId,
        tenantId,
        workspaceId,
        sizeGi,
        storageClass,
      });
      res.json(result);
    } catch (err) {
      respondStorageError(res, err);
    }
  });

  router.get('/storages/:storageId', async (req: Request, res: Response) => {
    const service = requireStorageService(res);
    if (!service) return;
    try {
      res.json(await service.getStorage(paramString(req.params.storageId)));
    } catch (err) {
      respondStorageError(res, err);
    }
  });

  router.delete('/storages/:storageId', async (req: Request, res: Response) => {
    const service = requireStorageService(res);
    if (!service) return;
    try {
      res.json(await service.deleteStorage(paramString(req.params.storageId)));
    } catch (err) {
      respondStorageError(res, err);
    }
  });

  router.post('/storages/:storageId/usage-refresh', async (req: Request, res: Response) => {
    const service = requireStorageService(res);
    if (!service) return;
    const storageId = paramString(req.params.storageId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const containerId = nonEmptyString(body.containerId);
    if (!containerId) {
      res.status(400).json({ error: 'INVALID_BODY', message: 'containerId 为必填' });
      return;
    }
    try {
      res.json(await service.refreshUsage(storageId, containerId));
    } catch (err) {
      respondStorageError(res, err);
    }
  });

  router.post('/storages/:storageId/cleanup', async (req: Request, res: Response) => {
    const service = requireStorageService(res);
    if (!service) return;
    const storageId = paramString(req.params.storageId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const workspaceId = nonEmptyString(body.workspaceId);
    if (!workspaceId) {
      res.status(400).json({ error: 'INVALID_BODY', message: 'workspaceId 为必填' });
      return;
    }
    if (
      body.deleteArchive !== undefined &&
      body.deleteArchive !== null &&
      typeof body.deleteArchive !== 'boolean'
    ) {
      res.status(400).json({ error: 'INVALID_BODY', message: 'deleteArchive 非法' });
      return;
    }
    try {
      const result = await service.cleanup({
        storageId,
        workspaceId,
        deleteArchive: body.deleteArchive === true,
      });
      res.json(result);
    } catch (err) {
      respondStorageError(res, err);
    }
  });

  router.post('/containers/:id/archive', async (req: Request, res: Response) => {
    const service = requireStorageService(res);
    if (!service) return;
    const containerId = paramString(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const archiveId = nonEmptyString(body.archiveId);
    const fileName = nonEmptyString(body.fileName);
    if (!archiveId || !fileName || fileName.includes('..') || !ARCHIVE_FILE_NAME_PATTERN.test(fileName)) {
      res.status(400).json({ error: 'INVALID_BODY', message: 'archiveId/fileName 非法' });
      return;
    }
    try {
      res.json(await service.startArchive(containerId, { archiveId, fileName }));
    } catch (err) {
      respondStorageError(res, err);
    }
  });

  router.get('/containers/:id/archive', async (req: Request, res: Response) => {
    const container = await containerService.getById(paramString(req.params.id));
    if (!container) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'container not found' });
      return;
    }
    const status = container.storageArchiveStatus;
    res.json({
      status: status ? status.toUpperCase() : 'NONE',
      archiveId: container.storageArchiveId ?? null,
      fileName: container.storageArchiveFileName ?? null,
      usageBytes: container.storageArchiveUsageBytes ?? null,
      startedAt: container.storageArchiveStartedAt
        ? container.storageArchiveStartedAt.toISOString()
        : null,
      finishedAt: container.storageArchiveFinishedAt
        ? container.storageArchiveFinishedAt.toISOString()
        : null,
      failureReason: container.storageArchiveFailure ?? null,
    });
  });

  // ---- 存储级归档/复原/操作查询（契约 A.2.11 ~ A.2.13） ----

  /** operationId 形态统一 24 位 hex（D10）。 */
  const OPERATION_ID_PATTERN = /^[a-f0-9]{24}$/;

  router.post('/storages/:storageId/archive', async (req: Request, res: Response) => {
    const service = requireStorageService(res);
    if (!service) return;
    const storageId = paramString(req.params.storageId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const operationId = nonEmptyString(body.operationId);
    const archiveId = nonEmptyString(body.archiveId);
    const fileName = nonEmptyString(body.fileName);
    const workspaceId = nonEmptyString(body.workspaceId);
    if (
      !operationId ||
      !OPERATION_ID_PATTERN.test(operationId) ||
      !archiveId ||
      archiveId.length > 128 ||
      !fileName ||
      fileName.includes('..') ||
      !ARCHIVE_FILE_NAME_PATTERN.test(fileName) ||
      !workspaceId
    ) {
      res.status(400).json({
        error: 'INVALID_BODY',
        message: 'operationId(24 位 hex)/archiveId/fileName/workspaceId 非法',
      });
      return;
    }
    try {
      const result = await service.startStorageArchive(storageId, {
        operationId,
        archiveId,
        fileName,
        workspaceId,
        tenantId: nonEmptyString(body.tenantId),
      });
      res.json(result);
    } catch (err) {
      respondStorageError(res, err);
    }
  });

  router.post('/storages/:storageId/restore', async (req: Request, res: Response) => {
    const service = requireStorageService(res);
    if (!service) return;
    const storageId = paramString(req.params.storageId);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const operationId = nonEmptyString(body.operationId);
    const workspaceId = nonEmptyString(body.workspaceId);
    const archivePath = nonEmptyString(body.archivePath);
    const sizeGi = body.sizeGi;
    if (
      !operationId ||
      !OPERATION_ID_PATTERN.test(operationId) ||
      !workspaceId ||
      !archivePath ||
      archivePath.includes('..') ||
      !ARCHIVE_PATH_PATTERN.test(archivePath) ||
      typeof sizeGi !== 'number' ||
      !Number.isInteger(sizeGi) ||
      sizeGi < 1 ||
      sizeGi > 30
    ) {
      res.status(400).json({
        error: 'INVALID_BODY',
        message: 'operationId(24 位 hex)/workspaceId/archivePath/sizeGi(1..30) 非法',
      });
      return;
    }
    let storageClass: string | null = null;
    const rawClass = body.storageClass;
    if (rawClass !== undefined && rawClass !== null && rawClass !== '') {
      if (
        typeof rawClass !== 'string' ||
        rawClass.length > 63 ||
        !STORAGE_CLASS_PATTERN.test(rawClass)
      ) {
        res.status(400).json({ error: 'INVALID_BODY', message: 'storageClass 非法' });
        return;
      }
      storageClass = rawClass;
    }
    try {
      const result = await service.startStorageRestore(storageId, {
        operationId,
        workspaceId,
        tenantId: nonEmptyString(body.tenantId),
        archivePath,
        sizeGi,
        storageClass,
      });
      res.json(result);
    } catch (err) {
      respondStorageError(res, err);
    }
  });

  router.get(
    '/storages/:storageId/operations/:operationId',
    async (req: Request, res: Response) => {
      const service = requireStorageService(res);
      if (!service) return;
      const storageId = paramString(req.params.storageId);
      const operationId = paramString(req.params.operationId);
      if (!OPERATION_ID_PATTERN.test(operationId)) {
        res.status(400).json({ error: 'INVALID_BODY', message: 'operationId 非法' });
        return;
      }
      try {
        const operation = await service.getOperation(storageId, operationId);
        if (!operation) {
          res.status(404).json({ error: 'NOT_FOUND', message: 'operation not found' });
          return;
        }
        res.json(operation);
      } catch (err) {
        respondStorageError(res, err);
      }
    },
  );

  return router;
}
