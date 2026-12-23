import { describe, it, expect, vi, afterEach } from 'vitest';
import { ContainerService } from './container-service.js';
import { HeartbeatTracker } from './heartbeat-tracker.js';
import { InMemoryK8sClient, type K8sClient, type K8sJobEvent } from './k8s-client.js';
import { K8sJobManager } from './k8s-job-manager.js';
import { StatusSyncService } from './status-sync.js';
import { TokenService } from './token-service.js';
import { InMemoryContainerRepository } from '../repositories/container-repository.js';
import { createTestLogger } from '../observability/testing.js';

const CONNECT_TIMEOUT_MS = 300000;

function setup() {
  const log = createTestLogger('status-sync');
  const repo = new InMemoryContainerRepository();
  const client = new InMemoryK8sClient();
  const tokenService = new TokenService(repo);
  const jobManager = new K8sJobManager(client, {
    namespace: 'zag-workers',
    image: 'zero-tools/zag-worker:latest',
    runtimeClassName: 'sysbox-runc',
    publicWsEndpoint: 'cloud.example.com:4003',
  });
  const service = new ContainerService(
    repo,
    tokenService,
    jobManager,
    {
      namespace: 'zag-workers',
      image: 'zero-tools/zag-worker:latest',
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      shutdownGraceMs: 0,
    },
    log.logger,
  );
  const heartbeatTracker = new HeartbeatTracker();
  const statusSync = new StatusSyncService({
    repo,
    k8sClient: client,
    containerService: service,
    heartbeatTracker,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    image: 'zero-tools/zag-worker:latest',
    reconnectDelayMs: 0,
    logger: log.logger,
  });
  return { repo, client, tokenService, jobManager, service, heartbeatTracker, statusSync, log };
}

describe('StatusSyncService', () => {
  it('T-Y1: Job Failed event → failed with preserved exitReason', async () => {
    const { repo, service, statusSync } = setup();
    const created = await service.start('idle');

    const event: K8sJobEvent = {
      type: 'MODIFIED',
      job: {
        name: created.name,
        namespace: 'zag-workers',
        labels: {},
        phase: 'failed',
        containerId: created.id,
        message: 'OOMKilled',
      },
    };
    await statusSync.handleJobEvent(event);

    const stored = await repo.findById(created.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.exitReason).toBe('OOMKilled');
  });

  it('T-Y2: Job Succeeded event → exited', async () => {
    const { repo, service, statusSync } = setup();
    const created = await service.start('idle');

    await statusSync.handleJobEvent({
      type: 'MODIFIED',
      job: {
        name: created.name,
        namespace: 'zag-workers',
        labels: {},
        phase: 'succeeded',
        containerId: created.id,
      },
    });

    const stored = await repo.findById(created.id);
    expect(stored?.status).toBe('exited');
  });

  it('T-Y3: connecting timeout → failed 回连超时 and does not delete the Job', async () => {
    const { repo, client, statusSync } = setup();
    const now = Date.now();
    const created = await repo.create({
      name: 'zag-worker-timeout',
      namespace: 'zag-workers',
      purpose: 'idle',
      image: 'zero-tools/zag-worker:latest',
      status: 'connecting',
      updatedAt: new Date(now - CONNECT_TIMEOUT_MS - 1000),
    });

    const timedOut = await statusSync.scanTimeouts(now);

    expect(timedOut).toContain(created.id);
    const stored = await repo.findById(created.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.exitReason).toBe('回连超时');
    expect(client.deleteCalls).toHaveLength(0);
  });

  it('T-Y4: 3 consecutive missed heartbeats → connecting, then reconnect → online', async () => {
    const { repo, service, heartbeatTracker, statusSync } = setup();
    const t0 = 1_700_000_000_000;
    const created = await repo.create({
      name: 'zag-worker-hb',
      namespace: 'zag-workers',
      purpose: 'idle',
      image: 'zero-tools/zag-worker:latest',
      status: 'online',
      connectedAt: new Date(t0),
    });
    heartbeatTracker.record(created.id, t0);

    // 2 misses (< 3) → still online
    expect(await statusSync.scanHeartbeats(t0 + 2 * 30000)).toEqual([]);
    expect((await repo.findById(created.id))?.status).toBe('online');

    // 3 misses → connecting
    expect(await statusSync.scanHeartbeats(t0 + 3 * 30000)).toEqual([created.id]);
    expect((await repo.findById(created.id))?.status).toBe('connecting');

    // 重连（register 回调 markOnline）→ online
    await service.markOnline(created.id);
    expect((await repo.findById(created.id))?.status).toBe('online');
  });

  it('T-Y5: watch disconnect reconnects, reconciles to K8s truth, and flags orphan jobs', async () => {
    const { repo, client, service, jobManager, statusSync } = setup();
    const created = await service.start('idle');

    // 独立于 watch：K8s 侧 Job 已成功，落库仍 connecting
    client.setPhase(created.name, 'succeeded');

    // 无主 Job（无对应落库记录）
    const orphanManifest = jobManager.buildManifest({
      jobName: 'zag-worker-orphan',
      containerId: 'missing-container-id',
      token: 'missing-container-id.secret',
    });
    await client.createJob(orphanManifest);

    // 建立 watch 后模拟断开 → 自动对账 + 重连
    await statusSync.start();
    expect(client.watcherCount()).toBe(1);
    await statusSync.handleWatchDisconnect(new Error('stream closed'));
    expect(client.watcherCount()).toBe(1);
    statusSync.stop();

    expect((await repo.findById(created.id))?.status).toBe('exited');

    const orphan = await repo.findByName('zag-worker-orphan');
    expect(orphan?.status).toBe('failed');
    expect(orphan?.exitReason).toBe('孤儿 Job');
  });

  it('T-Y6: reconcile reclaims a failed record that still has a Job', async () => {
    const { repo, client, service, statusSync } = setup();
    const created = await service.start('idle');
    await service.markFailed(created.id, '回连超时');
    expect(await client.getJob(created.name)).not.toBeNull();

    await statusSync.reconcile();

    expect(await client.getJob(created.name)).toBeNull();
    const stored = await repo.findById(created.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.tokenHash).toBeNull();
  });

  it('T-Y7: a stuck destroying record is reclaimed by the terminal sweep and migrated to exited', async () => {
    const { repo, client, service, statusSync } = setup();
    const created = await service.start('idle');
    // 模拟销毁流程被 SIGTERM 打断：状态卡在 destroying，Job 仍在
    await repo.update(created.id, { status: 'destroying' });
    expect(await client.getJob(created.name)).not.toBeNull();

    const reclaimed = await statusSync.sweepTerminalJobs();

    expect(reclaimed).toContain(created.id);
    expect(await client.getJob(created.name)).toBeNull();
    // 问题 50：契约要求 destroying → exited，巡检后必须迁移终态而非停留在 destroying
    const stored = await repo.findById(created.id);
    expect(stored?.status).toBe('exited');
    expect(stored?.exitedAt).toBeInstanceOf(Date);
    expect(stored?.exitReason).toBeTruthy();
    expect(stored?.tokenHash).toBeNull();
  });

  it('T-Y9: sweep reclaims a residual Job on an exited record (问题 50)', async () => {
    const { repo, client, service, statusSync } = setup();
    const created = await service.start('idle');
    // Job succeeded → exited，但 Job 对象仍存在（ttl 尚未回收 / deleteJob 曾失败）
    await service.markExited(created.id, '容器正常退出');
    expect((await repo.findById(created.id))?.status).toBe('exited');
    expect(await client.getJob(created.name)).not.toBeNull();

    const reclaimed = await statusSync.sweepTerminalJobs();

    expect(reclaimed).toContain(created.id);
    expect(await client.getJob(created.name)).toBeNull();
    const stored = await repo.findById(created.id);
    expect(stored?.status).toBe('exited');
    expect(stored?.tokenHash).toBeNull();
  });

  it('T-Y10: sweep migrates a stuck destroying record to exited even when its Job is already gone (问题 50)', async () => {
    const { repo, client, service, statusSync } = setup();
    const created = await service.start('idle');
    await repo.update(created.id, { status: 'destroying' });
    // Job 已被删除（例如 deleteJob 成功但进程在写回 exited 前崩溃）
    await client.deleteJob(created.name);
    expect(await client.getJob(created.name)).toBeNull();

    const reclaimed = await statusSync.sweepTerminalJobs();

    // 没有真实删除动作，故不计入 reclaimed；但状态必须迁移
    expect(reclaimed).toEqual([]);
    expect((await repo.findById(created.id))?.status).toBe('exited');
  });

  it('T-Y11: reconcile does not fail an in-flight creating record whose Job is not created yet (问题 58)', async () => {
    const { repo, statusSync } = setup();
    const created = await repo.create({
      name: 'zag-worker-inflight',
      namespace: 'zag-workers',
      purpose: 'idle',
      image: 'zero-tools/zag-worker:latest',
      status: 'creating',
    });

    await statusSync.reconcile();

    // start() 已落库 creating、createJob 尚未完成：不得误判「Job 已回收」。
    expect((await repo.findById(created.id))?.status).toBe('creating');
  });

  it('T-Y12: scanTimeouts fails a stale creating record (orphan backstop, 建议 G)', async () => {
    const { repo, statusSync } = setup();
    const now = Date.now();
    const created = await repo.create({
      name: 'zag-worker-stale-creating',
      namespace: 'zag-workers',
      purpose: 'idle',
      image: 'zero-tools/zag-worker:latest',
      status: 'creating',
      updatedAt: new Date(now - CONNECT_TIMEOUT_MS - 1000),
    });

    const timedOut = await statusSync.scanTimeouts(now);

    expect(timedOut).toContain(created.id);
    const stored = await repo.findById(created.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.exitReason).toBe('Job 创建超时');
  });

  it('T-Y13: stop() during startWatch aborts the newly created watch (建议 G)', async () => {
    const log = createTestLogger('status-sync');
    const repo = new InMemoryContainerRepository();
    const tokenService = new TokenService(repo);
    const jobManager = new K8sJobManager(new InMemoryK8sClient(), {
      namespace: 'zag-workers',
      image: 'zero-tools/zag-worker:latest',
      publicWsEndpoint: 'cloud.example.com:4003',
    });
    const service = new ContainerService(
      repo,
      tokenService,
      jobManager,
      {
        namespace: 'zag-workers',
        image: 'zero-tools/zag-worker:latest',
        connectTimeoutMs: CONNECT_TIMEOUT_MS,
        shutdownGraceMs: 0,
      },
      log.logger,
    );

    let releaseWatch: ((unwatch: () => void) => void) | null = null;
    let aborted = 0;
    const pendingClient: K8sClient = {
      createJob: async () => {},
      getJob: async () => null,
      listJobs: async () => [],
      deleteJob: async () => {},
      watchJobs: () =>
        new Promise<() => void>((resolve) => {
          releaseWatch = (unwatch) => resolve(unwatch);
        }),
    };
    const statusSync = new StatusSyncService({
      repo,
      k8sClient: pendingClient,
      containerService: service,
      heartbeatTracker: new HeartbeatTracker(),
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      image: 'zero-tools/zag-worker:latest',
      reconnectDelayMs: 0,
      logger: log.logger,
    });

    const startPromise = statusSync.start();
    expect(releaseWatch).not.toBeNull();
    // stop() 落在 `await watchJobs` 期间：新 watch 建立后必须立即 abort。
    statusSync.stop();
    releaseWatch!(() => {
      aborted += 1;
    });
    await startPromise;

    expect(aborted).toBe(1);
  });

  it('T-Y8: rejecting watch-start / rejecting scan never throws out of start()', async () => {
    vi.useFakeTimers();
    try {
      const log = createTestLogger('status-sync');
      const repo = new InMemoryContainerRepository();
      const tokenService = new TokenService(repo);
      const jobManager = new K8sJobManager(new InMemoryK8sClient(), {
        namespace: 'zag-workers',
        image: 'zero-tools/zag-worker:latest',
        publicWsEndpoint: 'cloud.example.com:4003',
      });
      const service = new ContainerService(
        repo,
        tokenService,
        jobManager,
        {
          namespace: 'zag-workers',
          image: 'zero-tools/zag-worker:latest',
          connectTimeoutMs: CONNECT_TIMEOUT_MS,
          shutdownGraceMs: 0,
        },
        log.logger,
      );
      const failingClient: K8sClient = {
        createJob: async () => {},
        getJob: async () => null,
        listJobs: async () => [],
        deleteJob: async () => {},
        watchJobs: async () => {
          throw new Error('apiserver unreachable');
        },
      };
      const statusSync = new StatusSyncService({
        repo,
        k8sClient: failingClient,
        containerService: service,
        heartbeatTracker: new HeartbeatTracker(),
        connectTimeoutMs: CONNECT_TIMEOUT_MS,
        image: 'zero-tools/zag-worker:latest',
        reconnectDelayMs: 0,
        logger: log.logger,
      });

      // watch 建立失败不应把 rejection 抛出 start()
      await expect(statusSync.start()).resolves.toBeUndefined();
      expect(
        log.records.some(
          (r) => r.level === 'error' && r.msg === 'failed to establish watch, will retry',
        ),
      ).toBe(true);

      // 周期巡检中的异步 rejection 也不应打挂进程
      const recordsBefore = log.records.length;
      repo.findByStatuses = async () => {
        throw new Error('mongo down');
      };
      await vi.advanceTimersByTimeAsync(15000);
      expect(log.records.length).toBeGreaterThan(recordsBefore);
      expect(
        log.records.some((r) => r.level === 'error' && r.msg === 'scanTimeouts failed'),
      ).toBe(true);

      statusSync.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-CS4: initializing 不受回连超时巡检影响（裁决 10）', async () => {
    const { repo, statusSync } = setup();
    const now = Date.now();
    const created = await repo.create({
      name: 'zag-worker-initializing',
      namespace: 'zag-workers',
      purpose: 'idle',
      image: 'zero-tools/zag-worker:latest',
      status: 'initializing',
      updatedAt: new Date(now - CONNECT_TIMEOUT_MS - 60000),
    });

    const timedOut = await statusSync.scanTimeouts(now);

    expect(timedOut).toEqual([]);
    const stored = await repo.findById(created.id);
    expect(stored?.status).toBe('initializing');
  });

  it('T-Y15: initializing 容器的 Job 成功/失败事件仍可迁移终态', async () => {
    const { repo, service, statusSync } = setup();
    const succeeded = await service.start('idle');
    await service.markInitializing(succeeded.id, 'wl-1');

    await statusSync.handleJobEvent({
      type: 'MODIFIED',
      job: {
        name: succeeded.name,
        namespace: 'zag-workers',
        labels: {},
        phase: 'succeeded',
        containerId: succeeded.id,
      },
    });
    expect((await repo.findById(succeeded.id))?.status).toBe('exited');

    const failed = await service.start('idle');
    await service.markInitializing(failed.id, 'wl-2');
    await statusSync.handleJobEvent({
      type: 'MODIFIED',
      job: {
        name: failed.name,
        namespace: 'zag-workers',
        labels: {},
        phase: 'failed',
        containerId: failed.id,
        message: 'OOMKilled',
      },
    });
    const stored = await repo.findById(failed.id);
    expect(stored?.status).toBe('failed');
    expect(stored?.exitReason).toBe('OOMKilled');
  });

  it('T-Y16: 15s 巡检会驱动工作负载看门狗（裁决 10）', async () => {
    vi.useFakeTimers();
    try {
      const log = createTestLogger('status-sync');
      const repo = new InMemoryContainerRepository();
      const tokenService = new TokenService(repo);
      const jobManager = new K8sJobManager(new InMemoryK8sClient(), {
        namespace: 'zag-workers',
        image: 'zero-tools/zag-worker:latest',
        publicWsEndpoint: 'cloud.example.com:4003',
      });
      const service = new ContainerService(
        repo,
        tokenService,
        jobManager,
        {
          namespace: 'zag-workers',
          image: 'zero-tools/zag-worker:latest',
          connectTimeoutMs: CONNECT_TIMEOUT_MS,
          shutdownGraceMs: 0,
        },
        log.logger,
      );
      let watchdogCalls = 0;
      const statusSync = new StatusSyncService({
        repo,
        k8sClient: new InMemoryK8sClient(),
        containerService: service,
        heartbeatTracker: new HeartbeatTracker(),
        connectTimeoutMs: CONNECT_TIMEOUT_MS,
        image: 'zero-tools/zag-worker:latest',
        reconnectDelayMs: 0,
        logger: log.logger,
        dispatcher: {
          onWatchdog: async () => {
            watchdogCalls += 1;
          },
        },
      });

      await statusSync.start();
      await vi.advanceTimersByTimeAsync(15000);
      statusSync.stop();

      expect(watchdogCalls).toBeGreaterThanOrEqual(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('StatusSyncService 巡检索引化与防重入（T-CSS-SS1~10）', () => {
  it('T-CSS-SS1: skips overlapping inspection ticks and releases after completion', async () => {
    vi.useFakeTimers();
    try {
      const { repo, service, log } = setup();
      let watchdogCalls = 0;
      let releaseFirst: (() => void) | null = null;
      const statusSyncWithSlowWatchdog = new StatusSyncService({
        repo,
        k8sClient: new InMemoryK8sClient(),
        containerService: service,
        heartbeatTracker: new HeartbeatTracker(),
        connectTimeoutMs: CONNECT_TIMEOUT_MS,
        image: 'zero-tools/zag-worker:latest',
        reconnectDelayMs: 0,
        logger: log.logger,
        dispatcher: {
          onWatchdog: async () => {
            watchdogCalls += 1;
            if (watchdogCalls === 1) {
              await new Promise<void>((resolve) => {
                releaseFirst = resolve;
              });
            }
          },
        },
      });

      await statusSyncWithSlowWatchdog.start();
      await vi.advanceTimersByTimeAsync(15000);
      expect(watchdogCalls).toBe(1);

      // 第一轮仍被 slow watchdog 占用：第二个周期必须跳过，不重复执行步骤。
      await vi.advanceTimersByTimeAsync(15000);
      expect(watchdogCalls).toBe(1);
      expect(
        log.records.some(
          (r) => r.level === 'debug' && r.event === 'inspection-tick-skipped',
        ),
      ).toBe(true);

      releaseFirst!();
      await vi.advanceTimersByTimeAsync(0);
      // 释放后下一周期正常执行。
      await vi.advanceTimersByTimeAsync(15000);
      expect(watchdogCalls).toBe(2);
      statusSyncWithSlowWatchdog.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-CSS-SS2: releases the in-flight guard after a step failure', async () => {
    vi.useFakeTimers();
    try {
      const { repo, statusSync, log } = setup();
      let calls = 0;
      const original = repo.findByStatuses.bind(repo);
      repo.findByStatuses = async (statuses) => {
        if (statuses.includes('connecting')) {
          calls += 1;
          throw new Error('mongo down');
        }
        return original(statuses);
      };
      await statusSync.start();
      await vi.advanceTimersByTimeAsync(15000);
      expect(calls).toBe(1);
      await vi.advanceTimersByTimeAsync(15000);
      expect(calls).toBe(2);
      expect(
        log.records.some((r) => r.level === 'error' && r.msg === 'scanTimeouts failed'),
      ).toBe(true);
      statusSync.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('T-CSS-SS3: scanTimeouts and scanHeartbeats query only their status sets', async () => {
    const { repo, statusSync } = setup();
    const calls: string[][] = [];
    const original = repo.findByStatuses.bind(repo);
    repo.findByStatuses = async (statuses) => {
      calls.push([...statuses]);
      return original(statuses);
    };

    await statusSync.scanTimeouts();
    await statusSync.scanHeartbeats();

    expect(calls).toEqual([['connecting', 'creating'], ['online']]);
  });

  it('T-CSS-SS4: reconcile never calls findAll and does not flag terminal records as orphans', async () => {
    const { repo, client, service, statusSync } = setup();
    const terminal = await service.start('idle');
    await service.markExited(terminal.id, 'done');
    // Job 仍在 K8s 中（TTL 未到），终态记录也已在库。
    expect(await client.getJob(terminal.name)).not.toBeNull();

    const findAllSpy = vi.spyOn(repo, 'findAll').mockRejectedValue(new Error('findAll forbidden'));
    await statusSync.reconcile();
    expect(findAllSpy).not.toHaveBeenCalled();

    // 终态记录被 findExistingJobReferences 识别，不产生重复孤儿记录。
    findAllSpy.mockRestore();
    const stored = await repo.findAll();
    expect(stored.filter((row) => row.name === terminal.name)).toHaveLength(1);
    expect((await repo.findById(terminal.id))?.exitReason).toBe('done');
  });

  it('T-CSS-SS5: reconcile orphan detection carries both active ids and referenced terminal records', async () => {
    const { repo, client, service, jobManager, statusSync } = setup();
    const terminal = await service.start('idle');
    await service.markExited(terminal.id, 'done');

    const orphanManifest = jobManager.buildManifest({
      jobName: 'zag-worker-orphan-ss5',
      containerId: '507f1f77bcf86cd799439011',
      token: 'orphan.secret',
    });
    await client.createJob(orphanManifest);

    const orphans = await statusSync.reconcile();

    expect(orphans).toContain('zag-worker-orphan-ss5');
    expect(orphans).not.toContain(terminal.name);
  });

  it('T-CSS-SS6: sweepTerminalJobs reclaims destroying plus actively referenced terminal records only', async () => {
    const { repo, client, service, statusSync } = setup();
    const historical = await repo.create({
      name: 'zag-worker-hist-exited',
      namespace: 'zag-workers',
      purpose: 'idle',
      image: 'zero-tools/zag-worker:latest',
      status: 'exited',
      exitReason: 'hist-exit',
    });
    const withResidualJob = await service.start('idle');
    await service.markExited(withResidualJob.id, 'done');
    const destroyingWithoutJob = await repo.create({
      name: 'zag-worker-stuck-destroying',
      namespace: 'zag-workers',
      purpose: 'idle',
      image: 'zero-tools/zag-worker:latest',
      status: 'destroying',
    });
    expect(await client.getJob(historical.name)).toBeNull();
    expect(await client.getJob(withResidualJob.name)).not.toBeNull();

    const stats = { checked: 0, changed: 0 } as { checked: number; changed: number; checkedIds?: Set<string> };
    const reclaimed = await statusSync.sweepTerminalJobs(stats);

    expect(reclaimed).toEqual([withResidualJob.id]);
    expect(await client.getJob(withResidualJob.name)).toBeNull();
    expect((await repo.findById(withResidualJob.id))?.tokenHash).toBeNull();
    expect((await repo.findById(destroyingWithoutJob.id))?.status).toBe('exited');
    const historicalAfter = await repo.findById(historical.id);
    expect(historicalAfter?.status).toBe('exited');
    expect(historicalAfter?.exitReason).toBe('hist-exit');
    expect(historicalAfter?.updatedAt).toEqual(historical.updatedAt);
    expect(stats.checked).toBe(2);
    expect(stats.checkedIds!.has(historical.id)).toBe(false);
    expect(stats.changed).toBe(1);
  });

  it('T-CSS-SS7: sweepTerminalJobs short-circuits reference query when listJobs is empty', async () => {
    const { repo, statusSync } = setup();
    const destroying = await repo.create({
      name: 'zag-worker-stuck-empty',
      namespace: 'zag-workers',
      purpose: 'idle',
      image: 'zero-tools/zag-worker:latest',
      status: 'destroying',
    });
    const refSpy = vi.spyOn(repo, 'findExistingJobReferences');

    const reclaimed = await statusSync.sweepTerminalJobs();

    expect(refSpy).not.toHaveBeenCalled();
    expect(reclaimed).toEqual([]);
    expect((await repo.findById(destroying.id))?.status).toBe('exited');
    expect((await repo.findById(destroying.id))?.exitReason).toBe('强制销毁（Job 已不存在）');
  });

  it('T-CSS-SS8: checked deduplicates across steps', async () => {
    const { repo, statusSync } = setup();
    const now = Date.now();
    const creating = await repo.create({
      name: 'zag-worker-dup-check',
      namespace: 'zag-workers',
      purpose: 'idle',
      image: 'zero-tools/zag-worker:latest',
      status: 'creating',
      updatedAt: new Date(now - 1000),
    });
    const stats = { checked: 0, changed: 0 } as { checked: number; changed: number; checkedIds?: Set<string> };
    await statusSync.scanTimeouts(now, stats);
    await statusSync.scanHeartbeats(now, stats);
    expect(stats.checked).toBe(1);
    expect(stats.checkedIds!.has(creating.id)).toBe(true);
  });
});
