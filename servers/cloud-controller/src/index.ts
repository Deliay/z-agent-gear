import './observability/register.js';
import { createServer, type Server as HttpServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import { Server as SocketIOServer } from 'socket.io';
import type { Logger as PinoLogger } from 'pino';
import { assertRuntimeConfig, config } from './config/index.js';
import { logger as rootLogger, type ObservationLogger } from './observability/logger.js';
import { httpContext } from './observability/http-context.js';
import { MongoContainerRepository } from './repositories/container-repository.js';
import { MongoHarnessSecretRepository } from './repositories/harness-secret-repository.js';
import { MongoWorkloadRepository } from './repositories/workload-repository.js';
import { MongoWorkloadLogRepository } from './repositories/workload-log-repository.js';
import { TokenService } from './services/token-service.js';
import { createK8sClient } from './services/k8s-client.js';
import { K8sJobManager } from './services/k8s-job-manager.js';
import { K8sStorageManager } from './services/k8s-storage-manager.js';
import { StorageService } from './services/storage-service.js';
import { MongoStorageOperationRepository } from './repositories/storage-operation-repository.js';
import { ContainerService } from './services/container-service.js';
import { StatusSyncService } from './services/status-sync.js';
import { HeartbeatTracker } from './services/heartbeat-tracker.js';
import { ENGINE_PATH, registerWorkerGateway, type HarnessModelsPushResult } from './services/socketio-gateway.js';
import { WorkloadDispatcher } from './services/workload-dispatcher.js';
import { SecretStore } from './services/secret-store.js';
import type { ModelProvision } from './services/model-provision.js';
import {
  AgentApiClient,
  buildTerminalStorageState,
  type TerminalStorageState,
} from './services/agent-api-client.js';
import { AdminBillingClient } from './services/admin-billing-client.js';
import { wireSocketDiagnostics } from './services/socket-diagnostics.js';
import {
  BillingEventPublisher,
  RabbitMqTransport,
} from './services/billing-event-publisher.js';
import { BillingOutbox } from './models/billing-outbox.js';
import { CallbackOutbox } from './models/callback-outbox.js';
import { MongoCallbackOutboxRepository } from './services/callback-outbox-repository.js';
import { CallbackOutboxDispatcher } from './services/callback-outbox-dispatcher.js';
import { buildEventId } from './services/callback-delivery.js';
import { internalAuth } from './middleware/internal-auth.js';
import { createInternalRouter } from './routes/internal-api.js';
import { assembleHarnessSpecs } from './services/harness-specs.js';
import { MongoHarnessConfigRepository } from './repositories/harness-config-repository.js';
import { runMigrations } from './migrations/runner.js';
import * as migration001CloudcontainersTenantId from './migrations/001-cloudcontainers-tenant-id-backfill.js';
import * as migration002CloudcontainersWorkspaceId from './migrations/002-cloudcontainers-workspace-id.js';
import * as migration003CloudStorageOperations from './migrations/003-cloud-storage-operations.js';
import * as migration004HarnessSecrets from './migrations/004-harness-secrets.js';
import * as migration005CloudcontainersInspectionIndexes from './migrations/005-cloudcontainers-inspection-indexes.js';

export interface CloudControllerApp {
  app: express.Express;
  httpServer: HttpServer;
  io: SocketIOServer;
  statusSync: StatusSyncService;
  start: () => Promise<void>;
  stop: () => Promise<void>;
}

/**
 * 云容器终态映射（契约 A19）：exited→stopped、failed→failed、其它→stopped。
 *
 * 必须工作负载失败走 `forceDestroy` 链路（终态固定 `exited`），仅靠 `status==='failed'`
 * 会被误映射为「已销毁」并丢弃 `exitReason`（C-1）。因此 `mustFailure===true` 时同样
 * 映射为 `failed`，让 agent-api 落 FAILED + failureReason。
 */
export function harnessTerminalStatus(status: string, mustFailure = false): 'stopped' | 'failed' {
  return status === 'failed' || mustFailure ? 'failed' : 'stopped';
}

export function createCloudControllerApp(options: { logger?: PinoLogger } = {}): CloudControllerApp {
  assertRuntimeConfig(config);
  const logger = (options.logger ?? rootLogger).child({ component: 'cloud-controller' });

  const app = express();
  app.use(cors());
  app.use(httpContext());
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  const httpServer = createServer(app);
  const io = new SocketIOServer(httpServer, {
    // 显式声明 engine path：`/worker` 是 namespace 而非 URL 路径，握手实际落在 `/socket.io/`。
    // Ingress/反向代理必须放行 `ENGINE_PATH`（问题 46）。
    path: ENGINE_PATH,
    cors: { origin: '*' },
    transports: ['websocket'],
  });

  // 传输层诊断：记录每个 WS upgrade / engine 错误 / 误配路径（worker 经 Ingress 回连排查用）。
  wireSocketDiagnostics({
    httpServer,
    io,
    logger: logger.child({ component: 'socket-diagnostics' }),
    enginePath: ENGINE_PATH,
  });

  const repo = new MongoContainerRepository();
  const workloadRepository = new MongoWorkloadRepository();
  const harnessConfigRepository = new MongoHarnessConfigRepository();
  const harnessCacheInvalidateClient = new AgentApiClient({
    baseUrl: config.agentApiUrl,
    token: config.internalApiToken,
  });
  const workloadLogRepository = new MongoWorkloadLogRepository();
  const tokenService = new TokenService(repo);
  const k8sClient = createK8sClient(config);
  const jobManager = new K8sJobManager(k8sClient, {
    namespace: config.k8sNamespace,
    image: config.workerImage,
    runtimeClassName: config.runtimeClassName,
    publicWsEndpoint: config.publicWsEndpoint,
    ephemeralStorage: config.jobEphemeralStorage,
    archiverImage: config.archiverImage,
  });
  // 云容器运行期 secret：内存 `SecretStore` + Mongo 持久化（重启恢复，Issue #446）；
  // 地址为空时对应回调为 no-op。
  const secretStore = new SecretStore();
  const harnessSecretRepository = new MongoHarnessSecretRepository();
  const agentApiClient = new AgentApiClient({
    baseUrl: config.agentApiUrl,
    token: config.internalApiToken,
    timeoutMs: config.agentApiTimeoutMs,
  });
  const adminBillingClient = new AdminBillingClient({
    baseUrl: config.adminApiUrl,
    token: config.internalApiToken,
    timeoutMs: config.agentApiTimeoutMs,
  });
  if (!agentApiClient.configured) {
    logger.warn(
      { component: 'harness' },
      'AGENT_API_URL 未配置：云容器 ready/terminal 回调将不会发送（云容器可能停在 STARTING/RUNNING）',
    );
  }
  if (!adminBillingClient.configured) {
    logger.warn(
      { component: 'harness' },
      'ADMIN_API_URL 未配置：容器终态撤销运行专用模型 Key 将不会发送（依赖 Key 过期/对账兜底）',
    );
  }
  if (!config.archiverImage) {
    logger.warn(
      { component: 'cloud-storage' },
      'ARCHIVER_IMAGE 未配置：云存储归档/恢复/用量/清理 Job 将无法拉取镜像',
    );
  }

  const callbackOutboxRepository = new MongoCallbackOutboxRepository();
  const callbackOutboxDispatcher = new CallbackOutboxDispatcher({
    repository: callbackOutboxRepository,
    agentApiClient,
    adminBillingClient,
    logger: logger.child({ component: 'callback-outbox-dispatcher' }) as unknown as ObservationLogger,
  });

  // 云存储编排（PVC + 归档/恢复/用量/清理）：K8s 单一事实源，agent-api 不直连集群。
  const storageManager = new K8sStorageManager(k8sClient, {
    namespace: config.k8sNamespace,
    storagePvcPrefix: config.storagePvcPrefix,
    archivePvcPrefix: config.archivePvcPrefix,
    storageClass: config.cloudStorageClass,
    archiveStorageClass: config.cloudArchiveStorageClass,
    archivePvcSize: config.cloudArchivePvcSize,
    archiveAccessMode: config.cloudArchiveAccessMode,
  });
  const storageService = new StorageService({
    repo,
    k8sClient,
    storageManager,
    operationRepo: new MongoStorageOperationRepository(),
    agentApiClient,
    logger: logger.child({ component: 'cloud-storage' }),
    config: {
      namespace: config.k8sNamespace,
      archiverImage: config.archiverImage,
      archiveTimeoutMs: config.archiveTimeoutMs,
    },
  });

  /**
   * harness 生命周期回调重试：agent-api 短暂不可达时自动退避重试。
   * 最终仍失败由外层 ContainerService 钩子（3 次）再重试并记录 error 日志（降级：
   * agent-api 侧仍可用过期/对账与容器状态兜底，不阻断容器回收）。
   */
  const containerService = new ContainerService(
    repo,
    tokenService,
    jobManager,
    {
      namespace: config.k8sNamespace,
      image: config.workerImage,
      connectTimeoutMs: config.connectTimeoutMs,
      shutdownGraceMs: 10000,
      agentApiUrl: config.agentApiUrl,
    },
    logger.child({ component: 'container-service' }),
    {
      // 生命周期钩子：先计费（只写本地 outbox，relay 异步发布），再云容器回调；
      // 二者互不影响，各自失败独立告警（计费失败保留既有 3 次重试语义）。
      onReady: async (container) => {
        let billingError: unknown;
        try {
          if (container.billingAccountId && container.billingStartedAt) {
            const startedAt = container.billingStartedAt.toISOString();
            await billingPublisher.enqueue({
              eventId: `container.ready:${container.id}`,
              eventType: 'container.ready',
              occurredAt: startedAt,
              accountId: container.billingAccountId,
              resourceId: container.id,
              payload: {
                billingStartedAt: startedAt,
                ...(container.specCpu === null || container.specCpu === undefined
                  ? {}
                  : {
                      spec: {
                        specId: container.specId ?? null,
                        name: container.specName ?? '',
                        cpu: container.specCpu,
                        memoryGi: container.specMemoryGi ?? 0,
                        ephemeralStorageGi: container.specEphemeralStorageGi ?? 0,
                      },
                    }),
              },
            });
          }
        } catch (err) {
          billingError = err;
        }
        let callbackError: unknown;
        if (container.purpose === 'harness' && container.hostId && agentApiClient.configured) {
          try {
            await callbackOutboxRepository.enqueue({
              eventId: buildEventId('cloud-host.ready', container.hostId, container.id),
              target: 'agent-api',
              eventType: 'cloud-host.ready',
              hostId: container.hostId,
              containerId: container.id,
              payload: {},
            });
          } catch (err) {
            callbackError = err;
          }
        }
        if (billingError) throw billingError;
        if (callbackError) throw callbackError;
      },
      onDestroyed: async (container) => {
        let billingError: unknown;
        try {
          if (container.billingAccountId && container.billingStartedAt) {
            const startedAt = container.billingStartedAt.toISOString();
            const exitedAt = (container.exitedAt ?? new Date()).toISOString();
            await billingPublisher.enqueue({
              eventId: `container.destroyed:${container.id}`,
              eventType: 'container.destroyed',
              occurredAt: exitedAt,
              accountId: container.billingAccountId,
              resourceId: container.id,
              payload: { billingStartedAt: startedAt, exitedAt },
            });
          }
        } catch (err) {
          billingError = err;
        }
        let callbackError: unknown;
        if (container.purpose === 'harness' && container.hostId) {
          // 终态映射（契约 A19）：exited→stopped、failed→failed、其它（destroyed）→stopped；
          // 必须工作负载失败（destroy 链路终态 exited + mustFailure）按 failed 上报并保留原因（C-1）。
          const status = harnessTerminalStatus(container.status, container.mustFailure);
          // 存储归档状态随 terminal 报文下发（契约 A.2.10）：读取终态落库后的最新值
          // （归档触发 CAS 先于本钩子执行，故通常为 pending）。
          let terminalStorage: TerminalStorageState | null = null;
          if (container.storageId) {
            const fresh = (await containerService.getById(container.id)) ?? container;
            terminalStorage = buildTerminalStorageState(container.storageId, {
              // 透传真实归档状态：null = 未触发归档（agent-api 据此 releaseStorage 回滚），
              // 不得强改写为 pending（契约 A.2.10）。
              archiveStatus: fresh.storageArchiveStatus ?? null,
              archiveId: fresh.storageArchiveId ?? null,
              // 仅在本次销毁显式跳过归档时携带（契约 A.2.10 扩展）；未挂载/未跳过保持旧报文。
              archiveSkipped: fresh.storageArchiveSkipped ?? null,
            });
          }
          if (agentApiClient.configured) {
            const payload: Record<string, unknown> = {
              status,
              ...(container.exitReason !== null && container.exitReason !== undefined
                ? { reason: container.exitReason }
                : {}),
              ...(terminalStorage ? { storage: terminalStorage } : {}),
            };
            try {
              await callbackOutboxRepository.enqueue({
                eventId: buildEventId('cloud-host.terminal', container.hostId, container.id),
                target: 'agent-api',
                eventType: 'cloud-host.terminal',
                hostId: container.hostId,
                containerId: container.id,
                payload,
              });
            } catch (err) {
              callbackError = err;
            }
          }
          if (adminBillingClient.configured) {
            try {
              await callbackOutboxRepository.enqueue({
                eventId: buildEventId('billing.revoke-by-host', container.hostId, container.id),
                target: 'admin-api',
                eventType: 'billing.revoke-by-host',
                hostId: container.hostId,
                containerId: container.id,
                payload: { cloudHostId: container.hostId },
              });
            } catch (err) {
              callbackError = callbackError ?? err;
            }
          }
        }
        if (billingError) throw billingError;
        if (callbackError) throw callbackError;
      },
    },
    secretStore,
    storageService,
    harnessSecretRepository,
  );
  const billingPublisher = new BillingEventPublisher({
    intervalMs: config.outboxRelayIntervalMs,
    transport: new RabbitMqTransport(config.rabbitmqUrl, logger.child({ component: 'billing-mq' })),
    logger: logger.child({ component: 'billing-events' }),
  });
  const heartbeatTracker = new HeartbeatTracker();

  // gateway ↔ dispatcher 的桥接：dispatcher 先构造并注入回调，gateway 注册后再回填句柄
  // （避免二者构造期循环依赖）。
  const gatewayBridge: {
    emitToContainer: (containerId: string, event: string, payload: unknown) => void;
    isConnected: (containerId: string) => boolean;
    getWorkerVersion: (containerId: string) => string | undefined;
    requestHarnessModels: (
      containerId: string,
      provision: ModelProvision,
      timeoutMs?: number,
      minimal?: boolean,
    ) => Promise<HarnessModelsPushResult>;
    requestAgentGearUpgrade: (
      containerId: string,
      payload?: { targetVersion?: string },
    ) => Promise<import('./services/socketio-gateway.js').UpgradeRequestResult>;
    pushHarnessSpecs: (
      containerId: string,
    ) => Promise<import('./services/socketio-gateway.js').HarnessSpecsPushResult>;
  } = {
    emitToContainer: () => {},
    isConnected: () => false,
    getWorkerVersion: () => undefined,
    requestHarnessModels: async () => ({ delivered: false, reason: 'offline' }),
    requestAgentGearUpgrade: async () => ({ code: 'NOT_ONLINE' }),
    pushHarnessSpecs: async () => ({ delivered: false, reason: 'offline' }),
  };
  const dispatcher = new WorkloadDispatcher({
    containerRepository: repo,
    containerService,
    workloadRepository,
    workloadLogRepository,
    emitToContainer: (containerId, event, payload) =>
      gatewayBridge.emitToContainer(containerId, event, payload),
    isConnected: (containerId) => gatewayBridge.isConnected(containerId),
    initTimeoutMs: config.workloadInitTimeoutMs,
    postBudgetMs: config.workloadPostBudgetMs,
    logMaxBytes: config.workloadLogMaxBytes,
    // 必须失败通知：锁外强制注销（复用既有 destroy，reason 写入 exitReason；裁决 7）。
    forceDestroy: (containerId, reason) => containerService.destroy(containerId, { reason }),
    secretStore,
    // 运行期补装 Harness 后由 dispatcher 触发规格全量收敛（D21；不在 HTTP 路由层）
    requestHarnessSpecs: (containerId) =>
      gatewayBridge.pushHarnessSpecs(containerId).then(() => undefined),
    logger: logger.child({ component: 'workload-dispatcher' }),
  });

  const statusSync = new StatusSyncService({
    repo,
    k8sClient,
    containerService,
    heartbeatTracker,
    connectTimeoutMs: config.connectTimeoutMs,
    image: config.workerImage,
    dispatcher,
    storageService,
    logger: logger.child({ component: 'status-sync' }),
  });

  const gateway = registerWorkerGateway(io, {
    tokenService,
    containerService,
    heartbeatTracker,
    workloadDispatcher: dispatcher,
    assembleHarnessSpecs: (harnessTypes) =>
      assembleHarnessSpecs(
        harnessTypes,
        workloadRepository,
        logger.child({ component: 'harness-specs' }),
        harnessConfigRepository,
      ),
    onHarnessSpecsApplied: async (containerId) => {
      const container = await containerService.getById(containerId).catch(() => null);
      const controllerKeyId = container?.controllerKeyId;
      if (controllerKeyId) {
        await harnessCacheInvalidateClient.notifyHarnessRegistryCacheInvalidate({ controllerKeyId });
      }
    },
    logger: logger.child({ component: 'worker-gateway' }),
  });
  gatewayBridge.emitToContainer = gateway.emitToContainer;
  gatewayBridge.isConnected = gateway.isConnected;
  gatewayBridge.getWorkerVersion = gateway.getWorkerVersion;
  gatewayBridge.requestHarnessModels = gateway.requestHarnessModels;
  gatewayBridge.requestAgentGearUpgrade = gateway.requestAgentGearUpgrade;
  gatewayBridge.pushHarnessSpecs = gateway.pushHarnessSpecs;

  app.use(
    '/internal',
    internalAuth(config.internalApiToken),
    createInternalRouter(containerService, {
      workloadRepository,
      workloadLogRepository,
      workloadDispatcher: dispatcher,
      getWorkerVersion: (containerId) => gatewayBridge.getWorkerVersion(containerId),
      requestHarnessModels: (containerId, provision, timeoutMs, minimal) =>
        gatewayBridge.requestHarnessModels(containerId, provision, timeoutMs, minimal),
      requestAgentGearUpgrade: (containerId, payload) =>
        gatewayBridge.requestAgentGearUpgrade(containerId, payload),
      pushHarnessSpecs: (containerId) => gatewayBridge.pushHarnessSpecs(containerId),
      storageService,
    }),
  );

  let started = false;

  async function start(): Promise<void> {
    if (started) return;
    started = true;
    await mongoose.connect(config.mongodbUri);
    // 数据库迁移（独立账本 cloud_controller_migrations）：在 listen 之前完成。
    // 失败只记录日志、不阻断启动（runner 逐迁移吞错，下次启动按未完成重试）——
    // 与 agent-api / admin-api 既有启动口径一致。
    try {
      await runMigrations([
        migration001CloudcontainersTenantId,
        migration002CloudcontainersWorkspaceId,
        migration003CloudStorageOperations,
        migration004HarnessSecrets,
        migration005CloudcontainersInspectionIndexes,
      ]);
    } catch (err) {
      logger.warn({ err }, 'runMigrations failed (non-fatal)');
    }
    // 计费集合索引（eventId 唯一 / {producer,published,createdAt}）随启动建立。
    // D3：enqueue 去重完全依赖 eventId 唯一索引，索引缺失会导致重复事件——必须 fail-fast。
    try {
      await BillingOutbox.syncIndexes();
    } catch (err) {
      logger.warn({ component: 'billing', err }, 'billing outbox syncIndexes failed (fatal)');
      throw err;
    }
    // 生命周期回调 Outbox 索引（eventId 唯一）必须可用后才启动投递器，失败 fail-fast。
    try {
      await CallbackOutbox.syncIndexes();
    } catch (err) {
      logger.warn({ component: 'callback-outbox', err }, 'callback outbox syncIndexes failed (fatal)');
      throw err;
    }
    // Issue #446：把落库的 harness secret 恢复到进程内 SecretStore（随容器创建落库、
    // 终态删除；启动时顺带清理已终态/不存在容器的孤儿记录）。失败不阻断启动：
    // 标准负载安装不依赖该 env，harness 负载会得到可读的「secret 缺失」错误。
    try {
      const restored = await containerService.restoreHarnessSecrets();
      if (restored.loaded > 0 || restored.purged > 0) {
        logger.info(
          { component: 'harness', loaded: restored.loaded, purged: restored.purged },
          'harness secrets restored from mongo',
        );
      }
    } catch (err) {
      logger.error({ component: 'harness', err }, 'failed to restore harness secrets');
    }
    billingPublisher.start();
    callbackOutboxDispatcher.start();
    await statusSync.start();
    await new Promise<void>((resolve) => {
      httpServer.listen(config.port, resolve);
    });
    logger.info(
      {
        port: config.port,
        enginePath: ENGINE_PATH,
        logLevel: config.logLevel,
        publicWsEndpoint: config.publicWsEndpoint || '-',
      },
      'cloud-controller listening；worker 回连地址为 wss://<PUBLIC_WS_ENDPOINT>/worker，握手实际打到 engine path，Ingress 必须放行该路径',
    );
  }

  async function stop(): Promise<void> {
    statusSync.stop();
    // O-1：先排空在途计费钩子（outbox enqueue），再停 publisher，避免 SIGTERM 截断事件写入。
    await containerService.drainBillingHooks();
    await storageService.drainArchiveTasks();
    await billingPublisher.stop();
    await callbackOutboxDispatcher.stop();
    io.close();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
    await mongoose.disconnect();
  }

  return { app, httpServer, io, statusSync, start, stop };
}

const isMain =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const application = createCloudControllerApp();

  const shutdown = async (): Promise<void> => {
    rootLogger.info({ component: 'cloud-controller' }, 'shutting down cloud-controller');
    try {
      await application.stop();
    } finally {
      process.exit(0);
    }
  };

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());

  application.start().catch((err) => {
    rootLogger.error({ component: 'cloud-controller', err }, 'cloud-controller failed to start');
    process.exit(1);
  });
}
