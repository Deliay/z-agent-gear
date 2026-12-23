import { isTerminalStatus } from '../models/cloud-container.js';
import { type ObservationLogger } from '../observability/logger.js';
import { withSpan } from '../observability/trace.js';
import type { ContainerRepository } from '../repositories/container-repository.js';
import type { ContainerService } from './container-service.js';
import type { HeartbeatTracker } from './heartbeat-tracker.js';
import type { K8sClient, K8sJobEvent } from './k8s-client.js';
import { WORKER_LABEL_SELECTOR } from './k8s-job-manager.js';

/**
 * 巡检统计（`status.sync.tick` span 属性来源）：`checked` 为本轮**实际检查的容器数**
 * （各步骤只计状态真正落入本步骤检查范围的记录，跨步骤按记录 id 去重，不重复累加），
 * `changed` 为状态变更数。
 */
export interface ScanStats {
  checked: number;
  changed: number;
  /** 已计入 `checked` 的记录 id（跨步骤去重集合，`countChecked` 懒初始化）。 */
  checkedIds?: Set<string>;
}

export interface StatusSyncOptions {
  repo: ContainerRepository;
  k8sClient: K8sClient;
  containerService: ContainerService;
  heartbeatTracker: HeartbeatTracker;
  connectTimeoutMs: number;
  image: string;
  /** watch 重连退避基准（ms），默认 5000；<=0 关闭退避等待（测试用）。 */
  reconnectDelayMs?: number;
  /** watch 重连退避上限（ms），默认 60000。 */
  reconnectMaxDelayMs?: number;
  /**
   * `creating` 记录的宽限期（ms），默认 30000。对账时早于该窗口的 `creating` 记录
   * 视为「启动进行中」跳过，避免与 in-flight `start()` 竞态误判（问题 58）。
   */
  creatingGraceMs?: number;
  /** 工作负载看门狗（并入 15s 巡检，裁决 10）：推进超时/卡死的 init 记录。 */
  dispatcher?: { onWatchdog(now?: number): Promise<void> };
  /**
   * 云存储归档巡检（并入 15s 巡检）：`pending/running` 超时收口、重启补跑、
   * 已完成未回调重投（提案实现点 9）。
   */
  storageService?: {
    reconcileArchives(now?: number): Promise<unknown>;
    reconcileStorageOperations(now?: number): Promise<unknown>;
  };
  logger: ObservationLogger;
}

const SCAN_INTERVAL_MS = 15000;
const MAX_WATCH_RETRY_EXPONENT = 5;
const DEFAULT_RECONNECT_BASE_MS = 5000;
const DEFAULT_RECONNECT_MAX_MS = 60000;
const DEFAULT_CREATING_GRACE_MS = 30000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Job 状态同步：watch 实时事件 + 断线重连全量对账 + connecting 超时巡检 + 心跳离线巡检
 * + 终态残留 Job 回收兜底。
 */
export class StatusSyncService {
  private unwatch: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private watchRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private watchRetryAttempt = 0;
  private stopped = true;
  private tickInFlight = false;
  private readonly creatingGraceMs: number;

  constructor(private readonly opts: StatusSyncOptions) {
    this.creatingGraceMs = opts.creatingGraceMs ?? DEFAULT_CREATING_GRACE_MS;
  }

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    await this.attemptStartWatch();
    // stop() 可能在 watch 建立期间被调用：此时不得再创建巡检定时器。
    if (this.stopped) return;
    this.timer = setInterval(() => {
      void this.runInspectionTick();
    }, SCAN_INTERVAL_MS);
    this.timer.unref?.();
  }

  /**
   * 每轮 15s 巡检：整轮一个 `status.sync.tick` span（属性记 `checked`/`changed` 条数），
   * 不对每个容器开 span。各步骤独立吞错（单步失败不阻断其余步骤，也不打挂进程）。
   * `checked` 按**实际检查状态数**计数（去重后的容器数，跨步骤按记录 id 去重），
   * 不做三步 `records.length` 全量累加（C5）。
   */
  private async runInspectionTick(): Promise<void> {
    if (this.tickInFlight) {
      this.opts.logger.debug(
        { component: 'status-sync', event: 'inspection-tick-skipped' },
        'inspection tick skipped: previous tick still running',
      );
      return;
    }
    this.tickInFlight = true;
    try {
      await withSpan('status.sync.tick', {}, async (span) => {
        const stats: ScanStats = { checked: 0, changed: 0 };
        await this.runScanStep(
          () => this.scanTimeouts(undefined, stats),
          'scan-timeouts-failed',
          'scanTimeouts failed',
        );
        await this.runScanStep(
          () => this.scanHeartbeats(undefined, stats),
          'scan-heartbeats-failed',
          'scanHeartbeats failed',
        );
        await this.runScanStep(
          () => this.sweepTerminalJobs(stats),
          'terminal-sweep-failed',
          'terminal sweep failed',
        );
        const dispatcher = this.opts.dispatcher;
        if (dispatcher) {
          await this.runScanStep(
            () => dispatcher.onWatchdog(),
            'workload-watchdog-failed',
            'workload watchdog failed',
          );
        }
        const storageService = this.opts.storageService;
        if (storageService) {
          await this.runScanStep(
            () => storageService.reconcileArchives(),
            'storage-archive-scan-failed',
            'storage archive scan failed',
          );
          await this.runScanStep(
            () => storageService.reconcileStorageOperations(),
            'storage-operation-scan-failed',
            'storage operation scan failed',
          );
        }
        span.setAttribute('checked', stats.checked);
        span.setAttribute('changed', stats.changed);
      });
    } catch (err) {
      this.opts.logger.error(
        { component: 'status-sync', event: 'inspection-tick-failed', err },
        'inspection tick failed',
      );
    } finally {
      this.tickInFlight = false;
    }
  }

  /** 单个巡检步骤：吞掉 rejection 并记 error（保持「巡检不打挂进程」语义）。 */
  private async runScanStep(
    step: () => Promise<unknown>,
    event: string,
    msg: string,
  ): Promise<void> {
    try {
      await step();
    } catch (err) {
      this.opts.logger.error({ component: 'status-sync', event, err }, msg);
    }
  }

  /**
   * 计入一次「实际检查」：只统计状态真正落入本步骤检查范围的记录，
   * 并按记录 id 跨步骤去重（同一容器一轮内被多步骤看到时 `checked` 不重复累加，C5）。
   */
  private countChecked(stats: ScanStats | undefined, recordId: string): void {
    if (!stats) return;
    const seen = stats.checkedIds ?? (stats.checkedIds = new Set());
    if (seen.has(recordId)) return;
    seen.add(recordId);
    stats.checked += 1;
  }

  /** 尝试建立 watch；失败时记录并安排指数退避重试（不向外抛错，避免打挂进程/watch 断链）。 */
  private async attemptStartWatch(): Promise<void> {
    if (this.stopped) return;
    try {
      await this.startWatch();
      this.watchRetryAttempt = 0;
      if (this.watchRetryTimer) {
        clearTimeout(this.watchRetryTimer);
        this.watchRetryTimer = null;
      }
    } catch (err) {
      this.opts.logger.error(
        { component: 'status-sync', event: 'watch-establish-failed', err },
        'failed to establish watch, will retry',
      );
      this.scheduleWatchRetry();
    }
  }

  /**
   * 计算下一次 watch 重连等待：指数退避（base × 2^attempt），带上限（建议 C）。
   * `reconnectDelayMs <= 0` 时返回 0（不等待，测试用）；每次调用递增 attempt，
   * watch 建立成功后由 `attemptStartWatch` 归零。
   */
  private nextReconnectDelay(): number {
    const base = this.opts.reconnectDelayMs ?? DEFAULT_RECONNECT_BASE_MS;
    const exponent = Math.min(this.watchRetryAttempt, MAX_WATCH_RETRY_EXPONENT);
    this.watchRetryAttempt += 1;
    if (base <= 0) return 0;
    const max = this.opts.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_MS;
    return Math.min(base * 2 ** exponent, max);
  }

  private scheduleWatchRetry(): void {
    if (this.stopped || this.watchRetryTimer) return;
    const delayMs = this.nextReconnectDelay();
    this.watchRetryTimer = setTimeout(() => {
      this.watchRetryTimer = null;
      void this.attemptStartWatch();
    }, delayMs);
    this.watchRetryTimer.unref?.();
  }

  async startWatch(): Promise<void> {
    const unwatch = await this.opts.k8sClient.watchJobs(
      WORKER_LABEL_SELECTOR,
      (event) => {
        void this.handleJobEvent(event).catch((err) => {
          this.opts.logger.error(
            { component: 'status-sync', event: 'handle-job-event-failed', err },
            'handleJobEvent failed',
          );
        });
      },
      (error) => {
        void this.handleWatchDisconnect(error).catch((err) => {
          this.opts.logger.error(
            { component: 'status-sync', event: 'handle-watch-disconnect-failed', err },
            'handleWatchDisconnect failed',
          );
        });
      },
    );
    // stop() 可能落在 `await watchJobs` 期间：此时立即 abort 刚建立的 watch，
    // 避免泄漏一个永不被 abort 的 watch（建议 G）。
    if (this.stopped) {
      try {
        unwatch();
      } catch {
        /* ignore */
      }
      return;
    }
    this.unwatch = unwatch;
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.watchRetryTimer) {
      clearTimeout(this.watchRetryTimer);
      this.watchRetryTimer = null;
    }
    this.watchRetryAttempt = 0;
    try {
      this.unwatch?.();
    } catch {
      /* ignore */
    }
    this.unwatch = null;
  }

  /** watch 断开：记录 → 全量对账 → 自动重连（失败则退避重试）。 */
  async handleWatchDisconnect(error?: unknown): Promise<void> {
    this.opts.logger.warn(
      { component: 'status-sync', event: 'watch-disconnected', err: error },
      'watch disconnected, reconciling',
    );
    try {
      this.unwatch?.();
    } catch {
      /* ignore */
    }
    this.unwatch = null;
    try {
      await this.reconcile();
    } catch (err) {
      this.opts.logger.error(
        { component: 'status-sync', event: 'reconcile-after-disconnect-failed', err },
        'reconcile after disconnect failed',
      );
    }
    if (this.stopped) return;
    // 断线重连同样采用指数退避（建议 C），而非固定延迟，避免 apiserver 抖动时反复冲击。
    const reconnectDelay = this.nextReconnectDelay();
    if (reconnectDelay > 0) await delay(reconnectDelay);
    if (!this.stopped) {
      await this.attemptStartWatch();
    }
  }

  async handleJobEvent(event: K8sJobEvent): Promise<void> {
    const containerId = event.job.containerId;
    let record = containerId ? await this.opts.repo.findById(containerId) : null;
    if (!record) {
      record = await this.opts.repo.findByName(event.job.name);
    }

    if (!record) {
      if (event.type === 'DELETED') return;
      // 无主 Job（落库失败产生）：创建 failed 记录供人工清理。
      await this.opts.repo.create({
        name: event.job.name,
        namespace: event.job.namespace,
        purpose: 'idle',
        image: this.opts.image,
        status: 'failed',
        exitReason: '孤儿 Job',
      });
      this.opts.logger.warn(
        { component: 'status-sync', event: 'orphan-job', jobName: event.job.name },
        'orphan job detected',
      );
      return;
    }

    if (record.status === 'destroying' || isTerminalStatus(record.status)) return;

    if (event.type === 'DELETED') {
      if (record.status === 'online') {
        await this.opts.containerService.markExited(record.id, 'Job 已删除');
      } else {
        await this.opts.containerService.markFailed(record.id, 'Job 已删除');
      }
      return;
    }

    if (event.job.phase === 'failed') {
      await this.opts.containerService.markFailed(
        record.id,
        event.job.message ?? '容器异常退出',
      );
    } else if (event.job.phase === 'succeeded') {
      await this.opts.containerService.markExited(record.id, '容器正常退出');
    }
  }

  /**
   * 全量对账：用 K8s 实际 Job 列表比对落库记录，回写状态并识别无主 Job；
   * 末尾回收终态记录残留的 Job（资源泄漏兜底）。
   *
   * `creating` 记录在 `creatingGraceMs` 宽限期内跳过（与 `list()` 口径对齐，问题 58）：
   * `start()` 已落库但 `createJob` 尚未完成时恰逢 watch 断连对账，不得误判「Job 已回收」。
   */
  async reconcile(now: number = Date.now()): Promise<string[]> {
    const jobs = await this.opts.k8sClient.listJobs(WORKER_LABEL_SELECTOR);
    const byContainerId = new Map<string, K8sJobEvent['job']>();
    for (const job of jobs) {
      if (job.containerId) byContainerId.set(job.containerId, job);
    }

    const records = await this.opts.repo.findByStatuses([
      'creating',
      'connecting',
      'initializing',
      'online',
    ]);

    for (const record of records) {
      if (record.status === 'creating' && !this.isCreatingExpired(record, now)) continue;
      const job = byContainerId.get(record.id) ?? (await this.opts.k8sClient.getJob(record.name));
      if (!job) {
        await this.opts.containerService.markFailed(record.id, 'Job 已回收');
        continue;
      }
      if (job.phase === 'failed') {
        await this.opts.containerService.markFailed(record.id, job.message ?? '容器异常退出');
      } else if (job.phase === 'succeeded') {
        await this.opts.containerService.markExited(record.id, '容器正常退出');
      }
    }

    const jobContainerIds = [
      ...new Set(
        jobs
          .map((job) => job.containerId)
          .filter((containerId): containerId is string => Boolean(containerId)),
      ),
    ];
    const referencedRecords = await this.opts.repo.findExistingJobReferences(
      jobContainerIds,
      [],
    );
    const knownIds = new Set<string>([
      ...records.map((record) => record.id),
      ...referencedRecords.map((record) => record.id),
    ]);
    const orphans: string[] = [];
    for (const job of jobs) {
      if (!job.containerId || knownIds.has(job.containerId)) continue;
      orphans.push(job.name);
      await this.opts.repo.create({
        name: job.name,
        namespace: job.namespace,
        purpose: 'idle',
        image: this.opts.image,
        status: 'failed',
        exitReason: '孤儿 Job',
      });
      this.opts.logger.warn(
        { component: 'status-sync', event: 'orphan-job', jobName: job.name },
        'orphan job detected during reconcile',
      );
    }

    await this.sweepTerminalJobs();
    return orphans;
  }

  /**
   * 终态残留 Job 巡检（问题 50）：
   * - `failed` / `exited` 记录若仍关联 Job（如销毁时 deleteJob 失败），删除 Job 回收节点资源；
   * - 卡死的 `destroying` 记录（销毁流程被 SIGTERM 打断）：回收残留 Job 并迁移 `exited`
   *   （契约 `destroying → exited`），即便 Job 已不存在也迁移。
   *
   * 使用一次 `listJobs()` 全量拉取后在内存索引匹配，避免逐记录 `getJob` 的 N+1。
   * 返回本次真实回收了 Job 的 containerId 列表。
   */
  async sweepTerminalJobs(stats?: ScanStats): Promise<string[]> {
    const jobs = await this.opts.k8sClient.listJobs(WORKER_LABEL_SELECTOR);
    const reclaimed: string[] = [];

    const destroyingRecords = await this.opts.repo.findByStatuses(['destroying']);
    for (const record of destroyingRecords) {
      // 卡死的 destroying：无论 Job 是否还在都需迁移终态，故不做 Job 存在性前置过滤。
      this.countChecked(stats, record.id);
      const deleted = await this.opts.containerService.reclaimResidualJob(record.id);
      if (deleted) reclaimed.push(record.id);
    }

    if (jobs.length > 0) {
      const containerIds = [
        ...new Set(
          jobs
            .map((job) => job.containerId)
            .filter((containerId): containerId is string => Boolean(containerId)),
        ),
      ];
      const names = [...new Set(jobs.map((job) => job.name).filter((name) => name.length > 0))];
      const referenced = await this.opts.repo.findExistingJobReferences(containerIds, names);
      for (const record of referenced) {
        if (record.status !== 'failed' && record.status !== 'exited') continue;
        this.countChecked(stats, record.id);
        const deleted = await this.opts.containerService.reclaimResidualJob(record.id);
        if (deleted) reclaimed.push(record.id);
      }
    }

    if (stats) {
      stats.changed += reclaimed.length;
    }
    return reclaimed;
  }

  /** `creating` 记录是否已超过宽限期（可用于对账回收兜底）。 */
  private isCreatingExpired(
    record: { updatedAt: Date },
    now: number,
  ): boolean {
    return now - record.updatedAt.getTime() >= this.creatingGraceMs;
  }

  /**
   * connecting 超时巡检：超过 CONNECT_TIMEOUT_MS 未回连 → failed + exitReason「回连超时」，
   * 不立即删除 Job（等待管理员强制销毁或终态巡检兜底回收）。
   * 另对超过同一阈值的 `creating` 孤儿记录兜底（问题 58/建议 G）：进程在落库 creating 后、
   * `createJob` 前崩溃时无 Job 也不会有 watch 事件，靠本巡检迁移 failed。
   *
   * `initializing`（执行初始化脚本）**不在此巡检范围**：长脚本可能超过回连超时，
   * 由 workload-dispatcher 看门狗按「单条超时 + 容差」收口（裁决 10 / 契约 §3.2）。
   */
  async scanTimeouts(now: number = Date.now(), stats?: ScanStats): Promise<string[]> {
    const records = await this.opts.repo.findByStatuses(['connecting', 'creating']);
    const timedOut: string[] = [];
    for (const record of records) {
      if (record.status !== 'connecting' && record.status !== 'creating') continue;
      this.countChecked(stats, record.id);
      if (now - record.updatedAt.getTime() >= this.opts.connectTimeoutMs) {
        await this.opts.containerService.markFailed(
          record.id,
          record.status === 'creating' ? 'Job 创建超时' : '回连超时',
        );
        timedOut.push(record.id);
      }
    }
    if (stats) {
      stats.changed += timedOut.length;
    }
    return timedOut;
  }

  /**
   * 心跳离线巡检：online 容器连续 3 次（约 90s）未收到心跳 → 退回 connecting 等待重连。
   */
  async scanHeartbeats(now: number = Date.now(), stats?: ScanStats): Promise<string[]> {
    const records = await this.opts.repo.findByStatuses(['online']);
    const offline: string[] = [];
    for (const record of records) {
      if (record.status !== 'online') continue;
      this.countChecked(stats, record.id);
      if (!this.opts.heartbeatTracker.has(record.id)) {
        this.opts.heartbeatTracker.record(
          record.id,
          record.connectedAt?.getTime() ?? now,
        );
      }
      if (this.opts.heartbeatTracker.isStale(record.id, now)) {
        await this.opts.containerService.markConnecting(record.id);
        this.opts.heartbeatTracker.remove(record.id);
        offline.push(record.id);
      }
    }
    if (stats) {
      stats.changed += offline.length;
    }
    return offline;
  }
}
