import { platform as osPlatform } from 'node:os';
import type { ObservationLogger } from '../observability/logger.js';
import { logger as rootLogger } from '../observability/logger.js';
import { CgroupV2 } from './cgroup.js';
import {
  cleanupDockerScopeResources,
  InProcessDockerProxyController,
  isDockerSocketAvailable,
  DEFAULT_HOST_DOCKER_SOCKET,
  type DockerCleanupResult,
  type ScopeDockerProxyController,
} from './docker-proxy.js';
import { ScopeError, serializeScopeError } from './errors.js';
import {
  assertScopeId,
  isValidScopeId,
  ScopeMetadataStore,
  type ScopeMetadata,
  type ScopePaths,
} from './metadata.js';

export interface ResourceScopeCapabilities {
  supported: boolean;
  cgroupV2: boolean;
  dockerProxy: boolean;
  platform: NodeJS.Platform;
}

export interface ScopeRuntime {
  cgroupV2: boolean;
  dockerProxy: boolean;
  tmpPath: string;
  proxySocket: string;
}

export interface ScopeReleaseDetails {
  cgroupKilled: boolean;
  containersRemoved: number;
  networksRemoved: number;
  volumesRemoved: number;
  proxyStopped: boolean;
  tmpRemoved: boolean;
}

export interface ScopeReleaseResult {
  success: boolean;
  error?: string;
  details?: ScopeReleaseDetails;
  /** 内部语义：宿主本来就不存在该域（scope 协议视为幂等成功）。 */
  notFound?: boolean;
}

export interface AdoptedScope {
  scopeId: string;
  generation: number;
  active: boolean;
  dockerProxyEnabled: boolean;
}

export interface ScopeReconcileDesired {
  scopeId: string;
  generation: number;
  action: 'KEEP' | 'RELEASE';
}

export interface ScopeReconcileResult {
  scopeId: string;
  generation: number;
  active: boolean;
  released: boolean;
}

export interface ScopeManagerOptions {
  root?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  logger?: ObservationLogger;
  metadata?: ScopeMetadataStore;
  cgroup?: CgroupV2;
  proxy?: ScopeDockerProxyController;
  cleanupDocker?: (scopeId: string) => Promise<DockerCleanupResult>;
  hostSocketPath?: string;
  probeDockerSocket?: () => boolean | Promise<boolean>;
  now?: () => Date;
}

interface ScopeState {
  metadata: ScopeMetadata;
  runtime: ScopeRuntime;
  proxyActive: boolean;
}

function emptyReleaseDetails(): ScopeReleaseDetails {
  return {
    cgroupKilled: false,
    containersRemoved: 0,
    networksRemoved: 0,
    volumesRemoved: 0,
    proxyStopped: false,
    tmpRemoved: false,
  };
}

function errnoCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const code = (error as NodeJS.ErrnoException).code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * 资源进程域宿主生命周期唯一管理入口（提案 §5.4 / D15）：
 * - `init`: 同 scopeId+generation 幂等；新 generation 先清旧域再重建；
 * - `release`: 幂等，顺序 cgroup → Docker 标签清理 → 停代理 → 删 tmp/目录/元数据；
 * - `adopt`: 扫描本地元数据，校验 cgroup/代理存活，必要时原路径重启代理，不误杀存活域；
 * - 同 scopeId 的 init/release/reconcile 经 per-scope 串行队列执行；
 * - 释放后拒绝迟到的同/旧 generation init（SCOPE_RELEASING），更大新 generation 允许重建；
 * - `shutdown` 仅停止本地代理监听，不释放域（升级/重启不杀后台服务与容器）。
 */
export class ScopeManager {
  private readonly platform: NodeJS.Platform;
  private readonly log: ObservationLogger;
  private readonly metadata: ScopeMetadataStore;
  private readonly cgroup: CgroupV2;
  private readonly proxy: ScopeDockerProxyController;
  private readonly cleanupDocker: (scopeId: string) => Promise<DockerCleanupResult>;
  private readonly probeDockerSocket: () => boolean | Promise<boolean>;
  private readonly now: () => Date;
  private readonly states = new Map<string, ScopeState>();
  private readonly releasedGenerations = new Map<string, number>();
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(options: ScopeManagerOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.log = options.logger ?? rootLogger.child({ component: 'scope-manager' });
    this.metadata =
      options.metadata ??
      new ScopeMetadataStore({
        ...(options.root ? { root: options.root } : {}),
        ...(options.homeDir ? { homeDir: options.homeDir } : {}),
      });
    this.cgroup =
      options.cgroup ??
      new CgroupV2({
        platform: this.platform,
      });
    const hostSocketPath = options.hostSocketPath ?? DEFAULT_HOST_DOCKER_SOCKET;
    this.proxy =
      options.proxy ??
      new InProcessDockerProxyController({
        hostSocketPath,
      });
    this.cleanupDocker =
      options.cleanupDocker ??
      ((scopeId) =>
        cleanupDockerScopeResources(scopeId, {
          hostSocketPath,
          logger: this.log,
        }));
    this.probeDockerSocket =
      options.probeDockerSocket ??
      (() => isDockerSocketAvailable(hostSocketPath));
    this.now = options.now ?? (() => new Date());
  }

  private enqueue<T>(scopeId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(scopeId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const stored = run.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(scopeId, stored);
    void stored.finally(() => {
      if (this.queues.get(scopeId) === stored) this.queues.delete(scopeId);
    });
    return run;
  }

  private isoNow(): string {
    return this.now().toISOString();
  }

  private buildRuntime(meta: ScopeMetadata): ScopeRuntime {
    const paths = this.metadata.paths(meta.scopeId);
    return {
      cgroupV2: true,
      dockerProxy: meta.dockerProxy.enabled === true,
      tmpPath: meta.tmpPath,
      proxySocket: meta.dockerProxy.socketPath || paths.socketPath,
    };
  }

  private async proxyIsAlive(meta: ScopeMetadata): Promise<boolean> {
    if (!meta.dockerProxy.enabled) return false;
    try {
      return await this.proxy.isAlive(meta.scopeId, meta.dockerProxy.socketPath, meta.dockerProxy.pid);
    } catch {
      return false;
    }
  }

  private async startProxy(scopeId: string, socketPath: string): Promise<{ enabled: boolean; pid?: number }> {
    try {
      const started = await this.proxy.start(scopeId, socketPath);
      return started.enabled
        ? { enabled: true, ...(started.pid !== undefined ? { pid: started.pid } : {}) }
        : { enabled: false };
    } catch (error) {
      this.log.warn(
        {
          event: 'scope_proxy_start_failed',
          scopeId,
          err: error instanceof Error ? error : new Error(String(error)),
        },
        'docker scope proxy start failed; continuing disabled',
      );
      return { enabled: false };
    }
  }

  /** 初始化进程域；返回 runtime。失败抛出 ScopeError（CGROUP_UNAVAILABLE/SCOPE_RELEASING/...）。 */
  async init(scopeId: string, generation: number): Promise<ScopeRuntime> {
    assertScopeId(scopeId);
    if (!Number.isInteger(generation) || generation < 0) {
      throw new ScopeError('INVALID_PAYLOAD', 'invalid scope generation');
    }
    return this.enqueue(scopeId, async () => {
      const released = this.releasedGenerations.get(scopeId);
      if (released !== undefined && generation <= released) {
        throw new ScopeError('SCOPE_RELEASING', 'scope was released; late init rejected');
      }
      const existingState = this.states.get(scopeId);
      if (existingState && existingState.metadata.generation === generation) {
        const alive = await this.cgroup.exists(scopeId);
        if (alive) {
          this.log.debug({ event: 'scope_init_idempotent', scopeId, generation }, 'scope already active');
          return existingState.runtime;
        }
        // 内存态已失效：清理重建。
        this.states.delete(scopeId);
      }
      // 重启/接管场景：磁盘元数据同 generation 且 cgroup 存活 → 幂等返回既有 runtime。
      if (!existingState || existingState.metadata.generation !== generation) {
        const diskMeta = await this.metadata.load(scopeId);
        if (
          diskMeta &&
          diskMeta.generation === generation &&
          (await this.cgroup.exists(scopeId))
        ) {
          let effectiveMeta = diskMeta;
          if (diskMeta.dockerProxy.enabled && !(await this.proxyIsAlive(diskMeta))) {
            const restarted = await this.startProxy(scopeId, diskMeta.dockerProxy.socketPath);
            effectiveMeta = {
              ...diskMeta,
              dockerProxy: {
                enabled: restarted.enabled,
                socketPath: diskMeta.dockerProxy.socketPath,
                ...(restarted.pid !== undefined ? { pid: restarted.pid } : {}),
              },
              updatedAt: this.isoNow(),
            };
            await this.metadata.save(effectiveMeta);
          }
          const runtime = this.buildRuntime(effectiveMeta);
          this.states.set(scopeId, {
            metadata: effectiveMeta,
            runtime,
            proxyActive: effectiveMeta.dockerProxy.enabled,
          });
          return runtime;
        }
      }

      // 不同 generation（或旧域已存在）：先清理旧域再重建。
      const oldMeta = existingState?.metadata ?? (await this.metadata.load(scopeId));
      const hasOldDomain =
        Boolean(oldMeta) ||
        (await this.cgroup.exists(scopeId)) ||
        (await this.metadata.scopeDirExists(scopeId));
      if (hasOldDomain) {
        const oldGeneration = oldMeta?.generation ?? existingState?.metadata.generation ?? 0;
        const cleanup = await this.performRelease(scopeId, oldMeta ?? null, existingState ?? null, {
          oldGeneration,
        });
        if (!cleanup.success) {
          throw new ScopeError('SCOPE_RELEASE_FAILED', 'failed to clean previous scope generation');
        }
      }

      const available = await this.cgroup.probe();
      if (!available) {
        this.log.warn({ event: 'scope_cgroup_unavailable', scopeId }, 'cgroup v2 unavailable');
        throw new ScopeError('CGROUP_UNAVAILABLE', 'cgroup v2 unavailable or not writable');
      }

      const paths = await this.metadata.ensureScopeDirs(scopeId);
      await this.cgroup.create(scopeId);

      const proxyStarted = await this.startProxy(scopeId, paths.socketPath);
      const now = this.isoNow();
      const createdAt = oldMeta?.createdAt && oldMeta.generation !== generation ? now : oldMeta?.createdAt ?? now;
      const meta: ScopeMetadata = {
        version: 1,
        scopeId,
        generation,
        cgroupPath: this.cgroup.getCgroupPath(scopeId),
        tmpPath: paths.tmpPath,
        composeProjectName: `zag-scope-${scopeId}`,
        dockerProxy: {
          enabled: proxyStarted.enabled,
          socketPath: paths.socketPath,
          ...(proxyStarted.pid !== undefined ? { pid: proxyStarted.pid } : {}),
        },
        createdAt,
        updatedAt: now,
      };
      try {
        await this.metadata.save(meta);
      } catch (error) {
        // 元数据落盘失败：回滚刚创建的 cgroup/proxy，避免孤儿域。
        await this.proxy.stop(scopeId, paths.socketPath).catch(() => undefined);
        await this.cgroup.kill(scopeId).catch(() => undefined);
        await this.cgroup.remove(scopeId).catch(() => undefined);
        await this.metadata.deleteScopeDir(scopeId).catch(() => undefined);
        throw new ScopeError('SCOPE_RELEASE_FAILED', 'failed to persist scope metadata', {
          cause: error instanceof Error ? error.message : String(error),
        });
      }
      const runtime = this.buildRuntime(meta);
      this.states.set(scopeId, {
        metadata: meta,
        runtime,
        proxyActive: meta.dockerProxy.enabled,
      });
      this.log.info(
        {
          event: 'scope_init',
          scopeId,
          generation,
          cgroupV2: runtime.cgroupV2,
          dockerProxy: runtime.dockerProxy,
        },
        'scope initialized',
      );
      return runtime;
    });
  }

  private async performRelease(
    scopeId: string,
    meta: ScopeMetadata | null,
    state: ScopeState | null,
    options: { oldGeneration?: number } = {},
  ): Promise<ScopeReleaseResult> {
    const details = emptyReleaseDetails();
    const errors: Array<{ code?: string; message: string }> = [];
    const recordError = (error: unknown): void => {
      const serialized = serializeScopeError(error, 'SCOPE_RELEASE_FAILED');
      errors.push({ code: serialized.code, message: serialized.message });
      this.log.warn(
        {
          event: 'scope_release_step_failed',
          scopeId,
          code: serialized.code,
        },
        'scope release step failed',
      );
    };

    const paths = this.metadata.paths(scopeId);
    const socketPath = meta?.dockerProxy.socketPath ?? state?.metadata.dockerProxy.socketPath ?? paths.socketPath;
    const proxyPid = meta?.dockerProxy.pid ?? state?.metadata.dockerProxy.pid;

    // 1) cgroup 清理（kill + remove；缺失视为已清理）
    try {
      await this.cgroup.kill(scopeId);
      details.cgroupKilled = true;
    } catch (error) {
      recordError(error);
    }
    try {
      await this.cgroup.remove(scopeId);
    } catch (error) {
      if (details.cgroupKilled) recordError(error);
    }

    // 2) Docker 标签清理（精确按标签，不全局 prune）
    try {
      const cleaned = await this.cleanupDocker(scopeId);
      details.containersRemoved = cleaned.containersRemoved;
      details.networksRemoved = cleaned.networksRemoved;
      details.volumesRemoved = cleaned.volumesRemoved;
      if (cleaned.errors.length > 0) {
        errors.push({ code: 'DOCKER_PROXY_FAILED', message: cleaned.errors.join('; ') });
        this.log.warn(
          { event: 'scope_release_docker_partial', scopeId, errorCount: cleaned.errors.length },
          'docker label cleanup partially failed',
        );
      }
    } catch (error) {
      recordError(error);
    }

    // 3) 停止代理（socket 清理）
    try {
      await this.proxy.stop(scopeId, socketPath, proxyPid);
      details.proxyStopped = true;
    } catch (error) {
      recordError(error);
    }

    // 4) 删除专属 tmp / 域目录；全成功时再删除元数据文件，部分失败保留元数据供重试/adopt
    try {
      await this.metadata.deleteScopeDir(scopeId);
      details.tmpRemoved = true;
    } catch (error) {
      recordError(error);
    }
    if (errors.length === 0) {
      try {
        await this.metadata.deleteMetadata(scopeId);
      } catch (error) {
        recordError(error);
      }
    }

    const oldGeneration =
      options.oldGeneration ?? meta?.generation ?? state?.metadata.generation ?? 0;
    const previousMarker = this.releasedGenerations.get(scopeId);
    if (previousMarker === undefined || oldGeneration > previousMarker) {
      this.releasedGenerations.set(scopeId, oldGeneration);
    }
    this.states.delete(scopeId);

    const success = errors.length === 0;
    if (!success) {
      this.log.error(
        { event: 'scope_release_failed', scopeId, stepErrors: errors.length },
        'scope release partially failed',
      );
    } else {
      this.log.info({ event: 'scope_release', scopeId }, 'scope released');
    }
    return {
      success,
      ...(success ? {} : { error: 'SCOPE_RELEASE_FAILED' }),
      details,
    };
  }

  /** 释放指定进程域（幂等；缺失域返回 success + notFound 内部语义）。 */
  async release(scopeId: string, generation?: number): Promise<ScopeReleaseResult> {
    assertScopeId(scopeId);
    if (generation !== undefined && (!Number.isInteger(generation) || generation < 0)) {
      throw new ScopeError('INVALID_PAYLOAD', 'invalid scope generation');
    }
    return this.enqueue(scopeId, async () => {
      const state = this.states.get(scopeId) ?? null;
      const meta = state?.metadata ?? (await this.metadata.load(scopeId));
      const cgroupExists = await this.cgroup.exists(scopeId).catch(() => false);
      const dirExists = await this.metadata.scopeDirExists(scopeId).catch(() => false);
      const markerGeneration = generation ?? meta?.generation ?? state?.metadata.generation ?? 0;
      const previousMarker = this.releasedGenerations.get(scopeId);
      if (previousMarker === undefined || markerGeneration > previousMarker) {
        this.releasedGenerations.set(scopeId, markerGeneration);
      }
      if (!state && !meta && !cgroupExists && !dirExists) {
        return { success: true, notFound: true, details: emptyReleaseDetails() };
      }
      const result = await this.performRelease(scopeId, meta, state);
      // 显式 generation 释放需要把 released marker 至少推进到该 generation。
      if (generation !== undefined) {
        const currentMarker = this.releasedGenerations.get(scopeId);
        if (currentMarker === undefined || generation > currentMarker) {
          this.releasedGenerations.set(scopeId, generation);
        }
      }
      return result;
    });
  }

  /** 对账存量域（reconcile 命令）：KEEP 校验存活；RELEASE 走幂等 release。 */
  async reconcile(desired: ScopeReconcileDesired[]): Promise<ScopeReconcileResult[]> {
    const results: ScopeReconcileResult[] = [];
    for (const item of desired) {
      assertScopeId(item.scopeId);
      if (!Number.isInteger(item.generation) || item.generation < 0) {
        throw new ScopeError('INVALID_PAYLOAD', 'invalid scope generation');
      }
      if (item.action === 'RELEASE') {
        const released = await this.release(item.scopeId, item.generation);
        results.push({
          scopeId: item.scopeId,
          generation: item.generation,
          active: false,
          released: released.success,
        });
      } else {
        const result = await this.enqueue(item.scopeId, async () => {
          const marker = this.releasedGenerations.get(item.scopeId);
          const alreadyReleased = marker !== undefined && item.generation <= marker;
          const state = this.states.get(item.scopeId) ?? null;
          const meta = state?.metadata ?? (await this.metadata.load(item.scopeId));
          const active = Boolean(
            meta &&
              meta.generation === item.generation &&
              !alreadyReleased &&
              (await this.cgroup.exists(item.scopeId).catch(() => false)),
          );
          if (active && meta && !state) {
            const runtime = this.buildRuntime(meta);
            this.states.set(item.scopeId, {
              metadata: meta,
              runtime,
              proxyActive: meta.dockerProxy.enabled,
            });
          }
          return {
            scopeId: item.scopeId,
            generation: item.generation,
            active,
            released: alreadyReleased && !active,
          } satisfies ScopeReconcileResult;
        });
        results.push(result);
      }
    }
    return results;
  }

  /**
   * 启动接管：扫描本地元数据，校验 cgroup 存活；代理死亡时在原 socket 路径重启。
   * 绝不调用 release / 杀存活 cgroup 或容器。
   */
  async adopt(): Promise<AdoptedScope[]> {
    let metas: ScopeMetadata[];
    try {
      metas = await this.metadata.scan();
    } catch (error) {
      this.log.warn(
        {
          event: 'scope_adopt_scan_failed',
          err: error instanceof Error ? error : new Error(String(error)),
        },
        'failed to scan scope metadata during adopt',
      );
      return [];
    }
    const adopted: AdoptedScope[] = [];
    for (const meta of metas) {
      const cgroupAlive = await this.cgroup.exists(meta.scopeId).catch(() => false);
      let dockerProxyEnabled = false;
      if (cgroupAlive) {
        let effectiveMeta = meta;
        if (meta.dockerProxy.enabled) {
          let alive = await this.proxyIsAlive(meta);
          if (!alive) {
            const restarted = await this.startProxy(meta.scopeId, meta.dockerProxy.socketPath);
            if (restarted.enabled) {
              effectiveMeta = {
                ...meta,
                dockerProxy: {
                  enabled: true,
                  socketPath: meta.dockerProxy.socketPath,
                  ...(restarted.pid !== undefined ? { pid: restarted.pid } : {}),
                },
                updatedAt: this.isoNow(),
              };
              alive = true;
            } else {
              effectiveMeta = {
                ...meta,
                dockerProxy: {
                  enabled: false,
                  socketPath: meta.dockerProxy.socketPath,
                },
                updatedAt: this.isoNow(),
              };
              alive = false;
            }
            await this.metadata.save(effectiveMeta).catch((error: unknown) => {
              this.log.warn(
                {
                  event: 'scope_adopt_metadata_update_failed',
                  scopeId: meta.scopeId,
                  err: error instanceof Error ? error : new Error(String(error)),
                },
                'failed to update scope metadata during adopt',
              );
            });
          }
          dockerProxyEnabled = alive;
        }
        const runtime = this.buildRuntime(effectiveMeta);
        this.states.set(meta.scopeId, {
          metadata: effectiveMeta,
          runtime,
          proxyActive: dockerProxyEnabled,
        });
        adopted.push({
          scopeId: meta.scopeId,
          generation: meta.generation,
          active: true,
          dockerProxyEnabled,
        });
      } else {
        // 本地缺失域不伪造 active；不清理（等待平台 reconcile/释放指令）。
        adopted.push({
          scopeId: meta.scopeId,
          generation: meta.generation,
          active: false,
          dockerProxyEnabled: false,
        });
      }
    }
    if (adopted.length > 0) {
      this.log.info(
        {
          event: 'scope_adopted',
          total: adopted.length,
          active: adopted.filter((item) => item.active).length,
        },
        'scope metadata adopted',
      );
    }
    return adopted;
  }

  /** 构造域内环境（保留既有 env/secret 脱敏口径；不新增任何凭据）。 */
  buildScopeEnv(scopeId: string, baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    assertScopeId(scopeId);
    const state = this.states.get(scopeId);
    if (!state) {
      throw new ScopeError('SCOPE_NOT_FOUND', 'resource scope is not active on this controller');
    }
    const env: NodeJS.ProcessEnv = { ...baseEnv };
    env.TMPDIR = state.metadata.tmpPath;
    env.COMPOSE_PROJECT_NAME = `zag-scope-${scopeId}`;
    if (state.metadata.dockerProxy.enabled) {
      env.DOCKER_HOST = `unix://${state.metadata.dockerProxy.socketPath}`;
    }
    return env;
  }

  /** spawner 同步读取：无存活 runtime 返回 null（由调用方转 SPAWN_FAILED）。 */
  getRuntime(scopeId: string): ScopeRuntime | null {
    if (!isValidScopeId(scopeId)) return null;
    return this.states.get(scopeId)?.runtime ?? null;
  }

  getCgroupPath(scopeId: string): string {
    assertScopeId(scopeId);
    const state = this.states.get(scopeId);
    if (!state) {
      throw new ScopeError('SCOPE_NOT_FOUND', 'resource scope is not active on this controller');
    }
    return state.metadata.cgroupPath;
  }

  async getCapabilities(): Promise<ResourceScopeCapabilities> {
    let cgroupV2 = false;
    if (this.platform === 'linux') {
      try {
        cgroupV2 = await this.cgroup.probe();
      } catch {
        cgroupV2 = false;
      }
    }
    let dockerProxy = false;
    try {
      dockerProxy = Boolean(await this.probeDockerSocket());
    } catch {
      dockerProxy = false;
    }
    return {
      supported: this.platform === 'linux' && cgroupV2,
      cgroupV2,
      dockerProxy,
      platform: this.platform,
    };
  }

  /** 仅停止本地代理监听，不释放域（不杀 cgroup/容器、不删 tmp/元数据）。 */
  async shutdown(): Promise<void> {
    for (const state of this.states.values()) {
      const socketPath = state.metadata.dockerProxy.socketPath;
      try {
        if (state.proxyActive && typeof this.proxy.stop === 'function') {
          await this.proxy.stop(state.metadata.scopeId, socketPath, state.metadata.dockerProxy.pid);
        }
      } catch (error) {
        if (errnoCode(error) !== 'ENOENT') {
          this.log.warn(
            {
              event: 'scope_shutdown_proxy_stop_failed',
              scopeId: state.metadata.scopeId,
              err: error instanceof Error ? error : new Error(String(error)),
            },
            'failed to stop scope proxy listener during shutdown',
          );
        }
      }
    }
    try {
      await this.proxy.stopAll?.();
    } catch {
      /* best effort */
    }
    this.log.info({ event: 'scope_shutdown' }, 'scope local listeners stopped (domains preserved)');
  }
}

/** 兼容导出：默认平台探测（capability 上报口径）。 */
export function currentPlatform(): NodeJS.Platform {
  return osPlatform();
}

export { DEFAULT_HOST_DOCKER_SOCKET };
