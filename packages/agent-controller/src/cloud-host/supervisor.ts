import { mkdir } from 'node:fs/promises';
import { hostname } from 'node:os';
import type { Socket } from 'socket.io-client';
import type { Logger as PinoLogger } from 'pino';
import {
  connectToServer,
  parseEndpoint,
  type ConnectToServerOptions,
} from '../socketio-client.js';
import {
  GithubCredentialManager,
  type GithubCredentialRefreshResult,
} from '../github/credential-manager.js';
import {
  CommitIdentityManager,
  type CommitIdentityRefreshResult,
} from '../github/commit-identity-manager.js';
import type { WorkloadRunPayload } from '../workload-executor.js';
import {
  EXIT_SERVER_SHUTDOWN,
  isFailureShutdownReason,
  isServerTerminationReason,
  resolveShutdownExitCode,
} from '../exit-codes.js';
import { logger as rootLogger } from '../observability/logger.js';
import { ScopeManager } from '../scope/scope-manager.js';

// 既有导入路径（`cloud-host/supervisor.js`）继续可用；实现统一在 `exit-codes.ts`。
export {
  EXIT_SERVER_SHUTDOWN,
  isFailureShutdownReason,
  isServerTerminationReason,
  resolveShutdownExitCode,
} from '../exit-codes.js';

/** 未设置 `HARNESS_INIT_WAIT_MS` 时的初始化等待上限（10 分钟）。 */
export const DEFAULT_HARNESS_INIT_WAIT_MS = 600_000;

/** 未设置 `ZAG_DEFAULT_WORKSPACE` 时的默认工作区（容器以 worker 用户运行）。 */
export const DEFAULT_WORKSPACE = '/home/worker/workspace';

/** 云容器模式必需的环境变量（三者同时非空才进入 supervisor）。 */
export const CLOUD_HOST_MODE_KEYS = ['ZAG_HOST_ENDPOINT', 'ZAG_HOST_KEY', 'ZAG_CONTROLLER_KEY'] as const;

/** 云容器 supervisor 的运行参数（从容器 env 读取）。 */
export interface CloudHostEnv {
  /** controller-api 标准连接地址（env `ZAG_HOST_ENDPOINT`）。 */
  hostEndpoint: string;
  /** 标准连接凭据（env `ZAG_HOST_KEY`，仅经握手 auth.token 携带）。 */
  hostKey: string;
  /** cloud-controller `/worker` 一次性 token（env `ZAG_CONTROLLER_KEY`）。 */
  controllerKey: string;
  /** cloud-controller `/worker` 地址（env `ZAG_SERVER_ENDPOINT`）。 */
  serverEndpoint: string;
  /** 注册上报的主机名（env `ZAG_HOST_NAME`，缺省 `os.hostname()`）。 */
  hostName: string;
  /** 默认工作区（env `ZAG_DEFAULT_WORKSPACE`，缺省 `/home/worker/workspace`）。 */
  workspace: string;
  /** 初始化等待超时（env `HARNESS_INIT_WAIT_MS`，缺省 10 分钟）。 */
  initWaitMs: number;
  /** agent-api 内部地址（env `ZAG_AGENT_API_ENDPOINT`；缺失时凭据管理器禁用）。 */
  agentApiEndpoint?: string;
  /** 云容器 controllerId（env `ZAG_CONTROLLER_ID`；缺失时凭据管理器禁用）。 */
  controllerId?: string;
}

/** 云容器 env 校验失败（消息只含变量名，不含任何值）。 */
export class CloudHostEnvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CloudHostEnvError';
  }
}

function nonEmpty(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 模式检测：同时设置 `ZAG_HOST_ENDPOINT` + `ZAG_HOST_KEY` + `ZAG_CONTROLLER_KEY` 且非空
 * → 云容器模式；否则沿用本地控制器单连接旧路径。
 */
export function isCloudHostMode(env: NodeJS.ProcessEnv = process.env): boolean {
  return CLOUD_HOST_MODE_KEYS.every((key) => nonEmpty(env[key]).length > 0);
}

/** 解析初始化等待超时：显式非正整数时回退默认值（不因错误配置阻塞上线）。 */
export function parseInitWaitMs(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_HARNESS_INIT_WAIT_MS;
}

/**
 * 读取并校验云容器模式 env。
 *
 * 缺失项一次性列出变量名（便于 init 日志定位），**绝不输出变量值**（含 secret）。
 */
export function readCloudHostEnv(env: NodeJS.ProcessEnv = process.env): CloudHostEnv {
  const required = [
    'ZAG_HOST_ENDPOINT',
    'ZAG_HOST_KEY',
    'ZAG_CONTROLLER_KEY',
    'ZAG_SERVER_ENDPOINT',
  ] as const;
  const missing = required.filter((key) => nonEmpty(env[key]).length === 0);
  if (missing.length > 0) {
    throw new CloudHostEnvError(
      `missing required environment variable(s) for cloud-host mode: ${missing.join(', ')}`,
    );
  }

  return {
    hostEndpoint: nonEmpty(env.ZAG_HOST_ENDPOINT),
    hostKey: nonEmpty(env.ZAG_HOST_KEY),
    controllerKey: nonEmpty(env.ZAG_CONTROLLER_KEY),
    serverEndpoint: nonEmpty(env.ZAG_SERVER_ENDPOINT),
    hostName: nonEmpty(env.ZAG_HOST_NAME) || hostname(),
    workspace: nonEmpty(env.ZAG_DEFAULT_WORKSPACE) || DEFAULT_WORKSPACE,
    initWaitMs: parseInitWaitMs(env.HARNESS_INIT_WAIT_MS),
    agentApiEndpoint: nonEmpty(env.ZAG_AGENT_API_ENDPOINT) || undefined,
    controllerId: nonEmpty(env.ZAG_CONTROLLER_ID) || undefined,
  };
}

/** 凭据管理器最小接口（supervisor 只依赖生命周期与 refreshNow，便于测试注入）。 */
export interface CredentialManagerLike {
  start(): void;
  stop(): void;
  refreshNow(): Promise<GithubCredentialRefreshResult>;
}

/** 提交身份管理器最小接口（与凭据管理器相互独立，便于测试注入）。 */
export interface CommitIdentityManagerLike {
  start(): void;
  stop(): void;
  refreshNow(): Promise<CommitIdentityRefreshResult>;
}

/** 依赖注入（测试锚定时序与副作用；生产使用默认实现）。 */
export interface CloudHostSupervisorDeps {
  env?: NodeJS.ProcessEnv;
  connect?: (endpoint: string, key: string, options?: ConnectToServerOptions) => Socket;
  makeDir?: (path: string) => Promise<void>;
  exit?: (code: number) => void;
  /** 注入 logger（测试用）；缺省进程级单例，`component: 'cloud-host-supervisor'`。 */
  log?: PinoLogger;
  /** 是否接管 SIGINT/SIGTERM（默认 true；测试关闭以免污染进程）。 */
  installSignalHandlers?: boolean;
  /** 注入 Github 凭据管理器（测试用）；缺省按容器 env 创建。 */
  credentialManager?: CredentialManagerLike;
  /** 注入提交身份管理器（测试用）；缺省按容器 env 创建，与凭据管理器完全独立。 */
  commitIdentityManager?: CommitIdentityManagerLike;
  /** 注入资源进程域管理器（测试用）；仅注入 controller-api 标准连接，/worker 永不启用。 */
  scopeManager?: ScopeManager;
}

export interface CloudHostSupervisorHandle {
  /** `/worker` 连接（cloud-controller）。 */
  workerSocket: Socket;
  /** controller-api 标准连接（初始化完成后才建立）。 */
  readonly controllerSocket: Socket | null;
  /** 已创建（幂等）的默认工作区。 */
  workspace: string;
  /**
   * 关闭两端并退出（不发送 `unregister`）。
   *
   * `code` 缺省按 `reason` 分类（见 `exit-codes.ts`）：信号退出 → 0（入口保活重启）；
   * 服务端终止（非失败类 shutdown / `unregistered` / `INVALID_TOKEN`）→ 42（入口不重启）；
   * `version_mismatch:*` / 其它 `error:*` / 初始化失败类 → 1（入口退避自更新后重启，C-2）。
   */
  shutdown: (reason: string, code?: number) => void;
}

/** 日志中的连接目标：仅 origin + namespace，绝不包含 query/token。 */
function describeEndpoint(endpoint: string): string {
  const { origin, namespace } = parseEndpoint(endpoint);
  return namespace === '/' ? origin : `${origin}${namespace}`;
}

/**
 * 云容器双连接 supervisor（契约 `agent-controller-websocket.md` §4.3）：
 *
 * 1. `mkdir -p ZAG_DEFAULT_WORKSPACE`（幂等）；
 * 2. 先连 cloud-controller `/worker`（`ZAG_SERVER_ENDPOINT` + `ZAG_CONTROLLER_KEY`）；
 * 3. `registered.initializing=true` → 等待首个 `workload:run` 批次结束（成功/失败/超时）后
 *    再连 controller-api（`ZAG_HOST_ENDPOINT` + `ZAG_HOST_KEY`）；`false`/缺省立即连接；
 * 4. 任一端 `shutdown` → 关闭两端并退出（服务端终止 42 / 信号 0 / 失败 1）；**始终不发送 `unregister`**；
 * 5. 仅 controller-api 标准连接启动本地 MCP 回环服务（worker 连接跳过，避免端口冲突）。
 */
export async function startCloudHostSupervisor(
  deps: CloudHostSupervisorDeps = {},
): Promise<CloudHostSupervisorHandle> {
  const env = readCloudHostEnv(deps.env ?? process.env);
  const connect = deps.connect ?? connectToServer;
  const makeDir = deps.makeDir ?? ((path: string) => mkdir(path, { recursive: true }).then(() => undefined));
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  // 管理器等子组件从 base 派生自己的 component child（避免同键嵌套绑定产生重复键）
  const baseLog = deps.log ?? rootLogger;
  const log = baseLog.child({ component: 'cloud-host-supervisor' });
  // 云容器双连接：仅标准 controller-api 连接注入 ScopeManager，/worker 连接不处理 scope。
  const scopeManager =
    deps.scopeManager ?? new ScopeManager({ logger: baseLog.child({ component: 'scope-manager' }) });

  // 初始化脚本/工作负载需要在工作区落地前执行，先幂等创建工作区。
  await makeDir(env.workspace);
  log.info({ event: 'workspace_ready', workspace: env.workspace }, 'workspace ready');

  // Github 凭据管理器：env 缺失时自身只 warn 并禁用，绝不阻塞云容器上线。
  const credentialManager =
    deps.credentialManager ??
    new GithubCredentialManager({ env: deps.env ?? process.env, log: baseLog });
  credentialManager.start();

  // 提交身份管理器：与凭据管理器完全独立（不依赖 gh 凭据 / Git 项目绑定存在）。
  const commitIdentityManager =
    deps.commitIdentityManager ??
    new CommitIdentityManager({ env: deps.env ?? process.env, log: baseLog });
  commitIdentityManager.start();

  const beforeWorkloadBatch = async (payload: WorkloadRunPayload): Promise<void> => {
    if (payload.githubAuth !== true) return;
    const repoFullName =
      typeof payload.githubRepoFullName === 'string' ? payload.githubRepoFullName : undefined;
    const result = await credentialManager.refreshNow(repoFullName);
    if (result.ok) return;
    if (result.error === 'no-binding') throw new Error('未设置 Github 项目');
    if (result.error === 'project-not-bound') throw new Error('该项目尚未在平台初始化');
    if (result.error === 'repo-not-authorized') throw new Error('当前账号无该项目权限');
    if (result.error === 'disabled') throw new Error('云容器未配置 Github 凭据申请环境');
    throw new Error(result.error || 'Github 凭据申请失败');
  };

  let controllerSocket: Socket | null = null;
  let initWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let waitingForInit = false;
  let initBatchCompleted = false;
  let shutdownStarted = false;

  const clearInitTimer = (): void => {
    if (initWaitTimer) {
      clearTimeout(initWaitTimer);
      initWaitTimer = null;
    }
  };

  const shutdown = (reason: string, code?: number): void => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    clearInitTimer();
    const exitCode = code ?? resolveShutdownExitCode(reason);
    log.info({ event: 'shutdown', reason, exitCode }, 'cloud host shutting down');
    credentialManager.stop();
    commitIdentityManager.stop();
    // 仅停止本地代理监听，不调用 scope:release（进程退出不杀域）。
    void Promise.resolve()
      .then(() => scopeManager.shutdown())
      .catch((error: unknown) => {
        log.warn(
          { event: 'scope_shutdown_failed', err: error instanceof Error ? error : new Error(String(error)) },
          'failed to stop scope listeners during cloud host shutdown',
        );
      });
    try {
      workerSocket.disconnect();
    } catch {
      /* socket may already be closed */
    }
    try {
      controllerSocket?.disconnect();
    } catch {
      /* socket may already be closed */
    }
    // 不发送 unregister：容器销毁由 agent-api 编排（stopCloudHost / TTL / 失败回调）。
    // 退出码三分见 exit-codes.ts：42 服务端终止 / 0 信号 / 1 失败（入口据此保活或收敛）。
    exit(exitCode);
  };

  const connectController = (): void => {
    if (controllerSocket) return;
    clearInitTimer();
    waitingForInit = false;
    log.info(
      { event: 'connecting_controller', endpoint: describeEndpoint(env.hostEndpoint) },
      'connecting controller-api',
    );
    controllerSocket = connect(env.hostEndpoint, env.hostKey, {
      serverName: env.hostName,
      handshakeToken: env.hostKey,
      handleWorkload: false,
      skipLocalMcpStart: false,
      persistConfig: false,
      scopeManager,
      onShutdown: (payload) => shutdown(`controller-api shutdown: ${payload.reason}`),
    });
  };

  const waitForInitBatch = (): void => {
    if (initBatchCompleted) {
      connectController();
      return;
    }
    if (waitingForInit) return;
    waitingForInit = true;
    log.info({ event: 'init_wait', timeoutMs: env.initWaitMs }, 'waiting for harness initialization');
    initWaitTimer = setTimeout(() => {
      initWaitTimer = null;
      // 超时后视为已完成：迟到的 registered(initializing=true) 不得再次进入等待（幽灵定时器）。
      initBatchCompleted = true;
      log.warn({ event: 'init_wait_timeout', timeoutMs: env.initWaitMs }, 'harness initialization wait timed out; connecting controller-api anyway');
      connectController();
    }, env.initWaitMs);
  };

  const workerSocket = connect(env.serverEndpoint, env.controllerKey, {
    serverName: env.hostName,
    handshakeToken: env.controllerKey,
    handleWorkload: true,
    skipLocalMcpStart: true,
    persistConfig: false,
    onBeforeWorkloadBatch: beforeWorkloadBatch,
    onRegistered: (payload) => {
      log.info(
        { event: 'worker_registered', controllerId: payload.controllerId, initializing: payload.initializing ?? false },
        'worker registered',
      );
      if (payload.initializing) {
        waitForInitBatch();
      } else {
        connectController();
      }
    },
    onWorkloadBatchComplete: (summary) => {
      if (summary.phase !== 'init') return;
      if (summary.cancelled || summary.status === 'cancelled') {
        // 被新批次/销毁打断：不得视为初始化完成（重连重放 init 时 OpenCode 可能仍在安装）。
        log.info({ event: 'init_interrupted' }, 'harness initialization interrupted; waiting for replay');
        return;
      }
      initBatchCompleted = true;
      if (waitingForInit) {
        log.info(
          {
            event: 'init_finished',
            status: summary.status,
            ...(summary.failedCount ? { failedCount: summary.failedCount } : {}),
          },
          'harness initialization finished; connecting controller-api',
        );
        connectController();
      }
    },
    onShutdown: (payload) => shutdown(`worker shutdown: ${payload.reason}`, payload.exitCode),
  });

  if (deps.installSignalHandlers !== false) {
    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));
  }

  return {
    workerSocket,
    get controllerSocket() {
      return controllerSocket;
    },
    workspace: env.workspace,
    shutdown,
  };
}
