import mongoose from 'mongoose';
import { GraphQLError } from 'graphql';
import { config } from '../config/index.js';
import { CloudContainer } from '../models/cloud-container.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudHostSetupOperation } from '../models/cloud-host-setup-operation.js';
import { Controller } from '../models/controller.js';
import {
  CloudControllerClient,
  cloudControllerClient,
  CloudControllerRequestError,
  CloudControllerUnavailableError,
} from './cloud-controller-client.js';
import {
  cloudWorkloadCatalog,
  resolveWorkloadContainerKeyMap,
  type CloudWorkloadCatalogItem,
} from './cloud-workload-catalog.js';
import {
  assertWorkloadCompatibleWithContainer,
  resolveHostContainerKey,
} from './cloud-workload-compatibility.js';
import { actorFilter } from './workspace-context.js';
import { cloudHostService } from './cloud-host-service.js';
import { invalidateAcpHarnessInstall } from './acp-options-cache.js';
import { logVisibilityDenied } from './workload-visibility.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';

type Doc = Record<string, unknown>;

export interface CloudHostWorkloadDependency {
  workloadId: string;
  name: string;
  displayName: string;
  workloadKind: string;
}

export interface CloudHostWorkloadItem {
  workloadId: string;
  name: string;
  displayName: string;
  workloadKind: string;
  paramSchema: unknown[];
  dependsOnWorkloadIds: string[];
  dependsOnWorkloads: CloudHostWorkloadDependency[];
  isPreset: boolean;
  installed: boolean;
  installedAt: string | null;
  source: string | null;
  harnessKey: string | null;
  containerKey: string | null;
  presetKey: string | null;
}

interface CloudHostWorkloadServiceDeps {
  controllerClient?: CloudControllerClient;
  catalog?: typeof cloudWorkloadCatalog;
  stepTimeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  logger?: ObservationLogger;
}

const TERMINAL_LOG_STATUSES = new Set(['success', 'failed', 'timeout']);

export const POLL_TRANSIENT_MAX_RETRIES = 4;
export const POLL_TRANSIENT_BACKOFF_MS = [1000, 2000, 4000, 8000] as const;

/** 构建重试后的步骤矩阵：保留 SUCCEEDED/SKIPPED 及 detail，其余重置 PENDING/detail=null。 */
export function buildResetSteps(steps: unknown): Array<Record<string, unknown>> {
  const list = Array.isArray(steps) ? steps : [];
  return list.map((raw) => {
    const step = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const preserved = step.status === 'SUCCEEDED' || step.status === 'SKIPPED';
    return {
      ...step,
      status: preserved ? step.status : 'PENDING',
      detail: preserved ? (step.detail ?? null) : null,
    };
  });
}

/** 轮询瞬态错误判定：网络/超时/5xx/408/429 为瞬态；配置缺失与非瞬态 4xx 立即失败。 */
export function isTransientPollError(err: unknown): boolean {
  if (err instanceof CloudControllerRequestError) {
    return err.status >= 500 || err.status === 408 || err.status === 429;
  }
  if (err instanceof CloudControllerUnavailableError) {
    if (err.failureKind === 'config') return false;
    if (err.failureKind === 'http' && typeof err.status === 'number') {
      return err.status >= 500 || err.status === 408 || err.status === 429;
    }
    return true;
  }
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    if (err.name === 'AbortError' || err.name === 'TimeoutError' || err instanceof TypeError) {
      return true;
    }
    if (
      typeof code === 'string' &&
      ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH'].includes(
        code,
      )
    ) {
      return true;
    }
  }
  return false;
}

/** 落库小写 kind → GraphQL 大写枚举（未知/历史缺省按 STANDARD）。 */
function toWorkloadKind(kind: unknown): 'STANDARD' | 'HARNESS' {
  return String(kind ?? 'standard').toLowerCase() === 'harness' ? 'HARNESS' : 'STANDARD';
}

/** 运行期可安装的负载类别：standard + harness（harness 可选、幂等、不提供卸载）。 */
const INSTALLABLE_WORKLOAD_KINDS = new Set(['standard', 'harness']);

/** 构建依赖名称映射：仅纳入可见目录请求结果，显式剔除容器基础镜像节点。 */
function buildDependencyLookup(
  items: readonly CloudWorkloadCatalogItem[],
): Map<string, CloudWorkloadCatalogItem> {
  const lookup = new Map<string, CloudWorkloadCatalogItem>();
  for (const item of items) {
    if (String(item.workloadKind ?? 'standard').toLowerCase() === 'container') continue;
    lookup.set(item.id, item);
  }
  return lookup;
}

/** 按 dependsOnWorkloadIds 原顺序派生可读依赖；未命中（隐藏/已删除/缺失）与容器节点直接省略。 */
function deriveDependencies(
  dependsOnWorkloadIds: readonly string[] | undefined,
  lookup: ReadonlyMap<string, CloudWorkloadCatalogItem>,
): CloudHostWorkloadDependency[] {
  const dependencies: CloudHostWorkloadDependency[] = [];
  for (const depId of Array.isArray(dependsOnWorkloadIds) ? dependsOnWorkloadIds : []) {
    const dep = lookup.get(String(depId));
    if (!dep) continue;
    if (String(dep.workloadKind ?? 'standard').toLowerCase() === 'container') continue;
    const displayName =
      typeof dep.displayName === 'string' && dep.displayName.trim() ? dep.displayName : dep.name;
    dependencies.push({
      workloadId: dep.id,
      name: dep.name,
      displayName,
      workloadKind: toWorkloadKind(dep.workloadKind),
    });
  }
  return dependencies;
}

/** 错误文案脱敏：过滤 token/Authorization/常见 token 前缀，截断 512。 */
export function sanitizeOperationError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(/token=[^\s&]+/gi, 'token=***')
    .replace(/gh[pousr]_[A-Za-z0-9]+/g, '***')
    .replace(/github_pat_[A-Za-z0-9_]+/g, '***')
    .replace(/Authorization:[^\n]*/gi, 'Authorization: ***')
    .slice(0, 512);
}

export function mapOperation(doc: Doc): Doc {
  return {
    id: String(doc._id ?? doc.id),
    kind: doc.kind === 'githubSetup' ? 'GITHUB_SETUP' : 'INSTALL_WORKLOAD',
    status: doc.status ?? 'RUNNING',
    steps: (Array.isArray(doc.steps) ? doc.steps : []).map(
      (step: Record<string, unknown>) => ({
        key: step.key,
        status: step.status ?? 'PENDING',
        detail: step.detail ?? null,
      }),
    ),
    sessionId: doc.sessionId ? String(doc.sessionId) : null,
    error: doc.error ?? null,
    createdAt: toIso(doc.createdAt),
    updatedAt: toIso(doc.updatedAt),
  };
}

function toIso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(0).toISOString();
}

function sleepDefault(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 云容器工作负载列表/安装与 operation runner。
 *
 * 操作创建后立即返回，后台异步推进；同一 controllerId 同时只允许一个 RUNNING 的
 * `githubSetup`（github service 负责拒绝并发）。
 */
export class CloudHostWorkloadService {
  private readonly controllerClient: CloudControllerClient;
  private readonly catalog: typeof cloudWorkloadCatalog;
  private readonly stepTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger: ObservationLogger;

  constructor(deps: CloudHostWorkloadServiceDeps = {}) {
    this.controllerClient = deps.controllerClient ?? cloudControllerClient;
    this.catalog = deps.catalog ?? cloudWorkloadCatalog;
    this.stepTimeoutMs = deps.stepTimeoutMs ?? config.cloudHostSetupStepTimeoutMs;
    this.pollIntervalMs = deps.pollIntervalMs ?? 1000;
    this.now = deps.now ?? (() => Date.now());
    this.sleep = deps.sleep ?? sleepDefault;
    this.logger = deps.logger ?? rootLogger.child({ component: 'cloud-host-workload' });
  }

  /** 校验 Controller 归属/类型并返回云容器（不存在/非本人统一「Cloud host not found」）。 */
  async requireCloudHost(userId: string, controllerId: string): Promise<Doc> {
    if (!mongoose.isValidObjectId(controllerId)) throw new Error('Cloud host not found');
    const controller = await Controller.findOne({ _id: controllerId, ...actorFilter(userId) }).lean();
    if (!controller || controller.type !== 'cloud') throw new Error('Cloud host not found');
    const host = await cloudHostService.findOwnedRawHostByController(controllerId, userId);
    if (!host) throw new Error('Cloud host not found');
    return host;
  }

  async list(userId: string, controllerId: string): Promise<CloudHostWorkloadItem[]> {
    const host = await this.requireCloudHost(userId, controllerId);
    const tenantId = host.tenantId ? String(host.tenantId) : null;
    const hostContainerKey = resolveHostContainerKey(host);
    const installed = await this.installedMap(String(host._id));
    const [visible, allUnfiltered] = await Promise.all([
      this.catalog.listAll(tenantId),
      this.catalog.listAllUnfiltered(),
    ]);
    const containerKeyMap = resolveWorkloadContainerKeyMap(allUnfiltered);
    // 仅展示与当前云容器基础镜像兼容的可见负载（无镜像依赖或匹配 hostContainerKey）∪ 本机已安装
    const compatibleVisible = visible.filter((item) => {
      const depContainer = containerKeyMap.get(item.id) ?? null;
      return depContainer === null || depContainer === hostContainerKey || installed.has(item.id);
    });
    const visibleIds = new Set(compatibleVisible.map((item) => item.id));
    const missingInstalledIds = [...installed.keys()].filter((id) => !visibleIds.has(id));
    const installedOnly = missingInstalledIds.length > 0
      ? await this.catalog.findByIds(missingInstalledIds)
      : [];
    // 依赖名称映射仅使用请求内已取结果（visible ∪ installedOnly），显式剔除 container，不新增查询。
    const dependencyLookup = buildDependencyLookup([...visible, ...installedOnly]);
    const items = compatibleVisible.map((item) =>
      this.toItem(item, installed, containerKeyMap.get(item.id) ?? null, dependencyLookup),
    );
    for (const item of installedOnly) {
      items.push(
        this.toItem(item, installed, containerKeyMap.get(item.id) ?? null, dependencyLookup),
      );
    }

    // 定义已被删除但 installedWorkloads 仍留有记录的项：合成最小展示项（installed=true）。
    const presentIds = new Set([...visibleIds, ...installedOnly.map((item) => item.id)]);
    for (const [id, record] of installed) {
      if (presentIds.has(id)) continue;
      items.push({
        workloadId: id,
        name: record.name,
        displayName: record.name,
        workloadKind: 'HARNESS',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        dependsOnWorkloads: [],
        isPreset: false,
        installed: true,
        installedAt: record.installedAt,
        source: record.source,
        harnessKey: null,
        containerKey: null,
        presetKey: null,
      });
    }
    return items;
  }

  private toItem(
    item: CloudWorkloadCatalogItem,
    installed: Map<string, { installedAt: string | null; source: string | null }>,
    containerKey: string | null,
    dependencyLookup: ReadonlyMap<string, CloudWorkloadCatalogItem>,
  ): CloudHostWorkloadItem {
    const record = installed.get(item.id);
    return {
      workloadId: item.id,
      name: item.name,
      displayName: item.displayName,
      workloadKind: toWorkloadKind(item.workloadKind),
      paramSchema: item.paramSchema,
      dependsOnWorkloadIds: item.dependsOnWorkloadIds,
      dependsOnWorkloads: deriveDependencies(item.dependsOnWorkloadIds, dependencyLookup),
      isPreset: item.isPreset,
      installed: record !== undefined,
      installedAt: record?.installedAt ?? null,
      source: record?.source ?? null,
      harnessKey: item.harnessKey ?? null,
      containerKey,
      presetKey: item.presetKey ?? null,
    };
  }

  /**
   * 无主机上下文的 standard 负载目录（创建云容器时可勾选预装）。
   * 无租户上下文返回空集合（不降级为全量）；无容器记录，`installed` 固定 false。
   * 可选传入 containerKey 过滤与该镜像兼容的负载（依赖该镜像或无镜像依赖通用项）。
   */
  async listCatalog(
    tenantId?: string | null,
    containerKey?: string | null,
  ): Promise<CloudHostWorkloadItem[]> {
    if (tenantId === undefined || tenantId === null || String(tenantId).trim() === '') {
      logVisibilityDenied('cloud_host_workload_catalog', tenantId, 'no_tenant');
      return [];
    }
    // 一次性读取可见全集（standard + harness，均非 container），既供输出 standard 过滤，
    // 也作为依赖名称映射来源（须先于 containerKey 过滤，确保跨镜像/通用项的可见依赖可解析）。
    const [visibleItems, allUnfiltered] = await Promise.all([
      this.catalog.listAll(tenantId),
      this.catalog.listAllUnfiltered(),
    ]);
    const containerKeyMap = resolveWorkloadContainerKeyMap(allUnfiltered);
    const dependencyLookup = buildDependencyLookup(visibleItems);
    const standardItems = visibleItems.filter(
      (item) => String(item.workloadKind ?? 'standard').toLowerCase() === 'standard',
    );
    const filterKey = containerKey && containerKey.trim() ? containerKey.trim() : null;
    const filtered = filterKey
      ? standardItems.filter((item) => {
          const depContainer = containerKeyMap.get(item.id) ?? null;
          return depContainer === null || depContainer === filterKey;
        })
      : standardItems;
    return filtered.map((item) => ({
      workloadId: item.id,
      name: item.name,
      displayName: item.displayName,
      workloadKind: 'STANDARD',
      paramSchema: item.paramSchema,
      dependsOnWorkloadIds: item.dependsOnWorkloadIds,
      dependsOnWorkloads: deriveDependencies(item.dependsOnWorkloadIds, dependencyLookup),
      isPreset: item.isPreset,
      installed: false,
      installedAt: null,
      source: null,
      harnessKey: item.harnessKey ?? null,
      containerKey: containerKeyMap.get(item.id) ?? null,
      presetKey: item.presetKey ?? null,
    }));
  }

  private async installedMap(
    hostId: string,
  ): Promise<Map<string, { installedAt: string | null; source: string | null; name: string }>> {
    const container = await CloudContainer.findOne({ hostId }).sort({ createdAt: -1 }).lean();
    const map = new Map<string, { installedAt: string | null; source: string | null; name: string }>();
    const entries = Array.isArray(container?.installedWorkloads)
      ? (container!.installedWorkloads as Array<Record<string, unknown>>)
      : [];
    for (const entry of entries) {
      const id = String(entry.workloadId);
      map.set(id, {
        installedAt:
          entry.installedAt instanceof Date
            ? entry.installedAt.toISOString()
            : typeof entry.installedAt === 'string'
              ? entry.installedAt
              : null,
        source: typeof entry.source === 'string' ? entry.source : null,
        name: typeof entry.name === 'string' ? entry.name : id,
      });
    }
    return map;
  }

  async createInstallOperation(input: {
    userId: string;
    controllerId: string;
    workloadId: string;
    params?: Record<string, unknown>;
    /** 拒绝日志入口标识（GraphQL 安装 / MCP 安装）。 */
    entryPoint?: string;
  }): Promise<Doc> {
    const host = await this.requireCloudHost(input.userId, input.controllerId);
    if (!host.containerId) throw new Error('cloud host is not running');
    if (host.status !== 'RUNNING') throw new Error('cloud host is not running');
    if (!mongoose.isValidObjectId(input.workloadId)) throw new Error('Workload not found');
    const tenantId = host.tenantId ? String(host.tenantId) : null;
    const workload = await this.catalog.findById(input.workloadId, tenantId);
    if (!workload) {
      logVisibilityDenied(
        input.entryPoint ?? 'install_workload',
        tenantId,
        'not_visible',
        { workloadId: input.workloadId },
      );
      throw new Error('Workload not found');
    }
    // container 类负载不可在运行期安装
    const kindLower = String(workload.workloadKind).toLowerCase();
    if (kindLower === 'container') {
      throw new Error('container workload cannot be installed at runtime');
    }
    // 白名单：standard | harness（DB 落库为小写）；其余类别仍按「不存在」处理
    if (!INSTALLABLE_WORKLOAD_KINDS.has(kindLower)) {
      throw new Error('Workload not found');
    }
    // 校验待安装负载与当前云容器基础镜像兼容（与 CloudHostGithubService 共用判定）
    const hostContainerKey = resolveHostContainerKey(host);
    const allUnfiltered = await this.catalog.listAllUnfiltered();
    const containerKeyMap = resolveWorkloadContainerKeyMap(allUnfiltered);
    assertWorkloadCompatibleWithContainer({ workload, containerKeyMap, hostContainerKey });

    const operation = await CloudHostSetupOperation.create(({
      userId: input.userId,
      controllerId: input.controllerId,
      hostId: host._id,
      kind: 'installWorkload',
      status: 'RUNNING',
      workloadId: input.workloadId,
      installParams: input.params ?? {},
      steps: [{ key: 'workload', status: 'PENDING', detail: null }],
      containerId: String(host.containerId),
    }) as any);
    const doc = operation.toObject();
    this.enqueue(String(operation._id));
    return mapOperation(doc);
  }

  /** 异步入队（不阻塞调用方）。 */
  enqueue(opId: string): void {
    void this.runInstall(opId).catch((err) => this.fail(opId, err));
  }

  /** 重试失败的单步安装操作：仅 FAILED；重置未成功步骤为 PENDING。 */
  async retryInstall(opId: string, userId: string): Promise<Doc> {
    const operation = await CloudHostSetupOperation.findOne({ _id: opId, ...actorFilter(userId) }).lean();
    if (!operation) throw new Error('Operation not found');
    // 操作单无 workspaceId：经 host 的工作区归属校验
    const hostVisible = await CloudHost.findOne({
      _id: (operation as unknown as { hostId: unknown }).hostId,
      ...actorFilter(userId),
    })
      .select('_id')
      .lean();
    if (!hostVisible) throw new Error('Operation not found');
    if (operation.status !== 'FAILED') throw new Error('仅失败的操作可以重试');
    const steps = buildResetSteps(operation.steps);
    const updated = await CloudHostSetupOperation.findOneAndUpdate(
      { _id: opId, status: 'FAILED', ...actorFilter(userId) },
      { $set: { status: 'RUNNING', error: null, steps } },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) {
      this.logger.info(
        {
          event: 'setup-operation-retry-conflict',
          opId,
          kind: 'installWorkload',
          reason: 'concurrent_cas',
        },
        'setup operation retry conflicted',
      );
      throw new Error('仅失败的操作可以重试');
    }
    this.enqueue(opId);
    return mapOperation(updated as Doc);
  }

  /** 轮询 DB 等待终态（MCP 工具用）。 */
  async waitForCompletion(opId: string, timeoutMs: number): Promise<Doc | null> {
    const deadline = this.now() + timeoutMs;
    for (;;) {
      const doc = await CloudHostSetupOperation.findById(opId).lean();
      if (!doc) return null;
      if (doc.status !== 'RUNNING') return mapOperation(doc as Doc);
      if (this.now() >= deadline) return mapOperation(doc as Doc);
      await this.sleep(this.pollIntervalMs);
    }
  }

  private async runInstall(opId: string): Promise<void> {
    const operation = await CloudHostSetupOperation.findById(opId).lean();
    if (!operation || operation.status !== 'RUNNING') return;
    const params = (operation as Record<string, unknown>).installParams;
    const workloadId = String((operation as Record<string, unknown>).workloadId ?? '');
    try {
      const workload = await this.resolveInstallWorkload(operation as Doc);
      await this.updateStep(opId, 'workload', {
        status: 'RUNNING',
        detail: workload.name,
      });

      const installed = await this.isInstalled(
        String(operation.hostId),
        workload.id,
      );
      if (installed) {
        await this.updateStep(opId, 'workload', {
          status: 'SKIPPED',
          detail: `${workload.name}（已安装）`,
        });
      } else {
        const result = await this.controllerClient.startRuntimeWorkload({
          containerId: String(operation.containerId),
          workloadId: workload.id,
          params:
            params && typeof params === 'object' && !Array.isArray(params)
              ? (params as Record<string, unknown>)
              : {},
          source: 'user',
        });
        await this.pollBatch(
          opId,
          String(operation.containerId),
          result.items.map((item) => item.logId),
          'workload',
        );
        await this.updateStep(opId, 'workload', {
          status: 'SUCCEEDED',
          detail: workload.name,
        });
        // 运行期新装 harness：失效 ACP 可用性/选项缓存，使新工具与选项立即可见（裁决 16）。
        if (workload.workloadKind.toLowerCase() === 'harness') {
          const harnessKey = workload.harnessKey ?? workload.harnessType;
          if (harnessKey) {
            await invalidateAcpHarnessInstall(
              String((operation as Doc).controllerId ?? ''),
              harnessKey,
            );
          }
        }
      }

      await CloudHostSetupOperation.updateOne(
        { _id: opId },
        { $set: { status: 'SUCCEEDED', error: null } },
      );
    } catch (err) {
      await this.fail(opId, err);
    }
  }

  private async resolveInstallWorkload(operation: Doc): Promise<CloudWorkloadCatalogItem> {
    const explicit = String((operation as Record<string, unknown>).workloadId ?? '');
    if (explicit) {
      const found = await this.catalog.findById(explicit, null, { skipVisibility: true });
      if (found) return found;
    }
    // 兼容 runner 未持久化 workloadId 的场景：从 step detail 无法反推，直接报错。
    throw new Error('Workload not found');
  }

  private async isInstalled(hostId: string, workloadId: string): Promise<boolean> {
    const map = await this.installedMap(hostId);
    return map.has(workloadId);
  }

  /** 轮询执行记录直到全部终态；瞬态错误有限退避重试，任一 failed/timeout → 抛可读错误。 */
  async pollBatch(
    opId: string,
    containerId: string,
    logIds: string[],
    stepKey: string,
  ): Promise<void> {
    const wanted = new Set(logIds.filter(Boolean));
    const deadline = this.now() + this.stepTimeoutMs;
    let consecutiveTransient = 0;
    let lastReportedWorkloadName: string | null = null;
    for (;;) {
      if (this.now() >= deadline) {
        throw new Error('等待工作负载执行超时');
      }
      let logs;
      try {
        logs = await this.controllerClient.getWorkloadLogs(containerId);
      } catch (err) {
        if (isTransientPollError(err)) {
          consecutiveTransient += 1;
          if (consecutiveTransient <= POLL_TRANSIENT_MAX_RETRIES) {
            const remaining = deadline - this.now();
            if (remaining <= 0) {
              throw new Error('等待工作负载执行超时');
            }
            const baseDelay =
              POLL_TRANSIENT_BACKOFF_MS[consecutiveTransient - 1] ??
              POLL_TRANSIENT_BACKOFF_MS[POLL_TRANSIENT_BACKOFF_MS.length - 1];
            const delayMs = Math.min(baseDelay, remaining);
            if (consecutiveTransient === 1) {
              this.logger.debug(
                {
                  event: 'poll-batch-transient-retry',
                  opId,
                  containerId,
                  stepKey,
                  attempt: consecutiveTransient,
                  maxAttempts: POLL_TRANSIENT_MAX_RETRIES,
                  delayMs,
                  err,
                },
                'poll batch transient error, retrying',
              );
            }
            await this.sleep(delayMs);
            continue;
          }
          this.logger.warn(
            {
              event: 'poll-batch-transient-retry',
              opId,
              containerId,
              stepKey,
              attempt: consecutiveTransient,
              maxAttempts: POLL_TRANSIENT_MAX_RETRIES,
              delayMs: 0,
              err,
            },
            'poll batch transient retries exhausted',
          );
          throw new CloudControllerUnavailableError();
        }
        throw err;
      }
      consecutiveTransient = 0;
      const relevant = logs.filter((log) => wanted.has(log.id));
      const running = relevant.find((log) => log.status === 'running');
      if (running && running.workloadName !== lastReportedWorkloadName) {
        await this.updateStep(opId, stepKey, { detail: running.workloadName });
        lastReportedWorkloadName = running.workloadName;
      }
      const pending = relevant.filter((log) => !TERMINAL_LOG_STATUSES.has(log.status));
      if (pending.length === 0) {
        const failed = relevant.find((log) => log.status !== 'success');
        if (failed) {
          const suffix = failed.log ? `：${failed.log.slice(-200)}` : '';
          throw new Error(
            `工作负载执行失败（${failed.workloadName}，状态 ${failed.status}）${suffix}`,
          );
        }
        return;
      }
      await this.sleep(this.pollIntervalMs);
    }
  }

  async updateStep(
    opId: string,
    key: string,
    patch: { status?: string; detail?: string | null },
  ): Promise<void> {
    const update: Record<string, unknown> = {};
    if (patch.status !== undefined) update['steps.$.status'] = patch.status;
    if (patch.detail !== undefined) update['steps.$.detail'] = patch.detail;
    if (Object.keys(update).length === 0) return;
    const filter = { _id: opId, 'steps.key': key } as never;
    await CloudHostSetupOperation.updateOne(
      filter,
      { $set: update },
    );
  }

  async fail(opId: string, err: unknown, stepKey = 'workload'): Promise<void> {
    const message = sanitizeOperationError(err);
    this.logger.warn({ event: 'operation-failed', opId, detail: message }, 'cloud-host-setup operation failed');
    await CloudHostSetupOperation.updateOne(
      { _id: opId },
      {
        $set: {
          status: 'FAILED',
          error: message,
          'steps.$[step].status': 'FAILED',
          'steps.$[step].detail': message,
        },
      },
      {
        arrayFilters: [
          {
            'step.key': stepKey,
            'step.status': { $nin: ['SUCCEEDED', 'SKIPPED'] },
          },
        ],
      },
    );
  }

  /** 将 controller 错误转成可读文案（供上层 operation error 使用）。 */
  describeControllerError(err: unknown): string {
    if (err instanceof CloudControllerRequestError) {
      if (err.code === 'CONTAINER_NOT_ONLINE') return '云容器不在线';
      if (err.code === 'CONTAINER_BUSY') return '云容器正在执行其他工作负载任务';
      if (err.code === 'INVALID_WORKLOAD') return err.message;
      if (err.code === 'NOT_FOUND') return '云容器不存在';
    }
    if (err instanceof CloudControllerUnavailableError) return '控制面不可用';
    return sanitizeOperationError(err);
  }
}

export const cloudHostWorkloadService = new CloudHostWorkloadService();

/** 供 resolver 统一把 service 错误转为 GraphQLError（保留逐字文案）。 */
export function toCloudHostSetupGraphQLError(err: unknown): never {
  if (err instanceof GraphQLError) throw err;
  const message = err instanceof Error ? err.message : String(err);
  throw new GraphQLError(message);
}
