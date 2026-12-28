import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { Controller } from '../models/controller.js';
import { Session } from '../models/session.js';
import { sessionService } from './session.js';
import type { Server as SocketIOServer } from 'socket.io';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { runWithLogContext } from '../observability/log-context.js';
import { extractTraceparent, withSpan } from '../observability/trace.js';
import { acpSessionManager } from './acp-session-manager.js';
import { resourceScopeRelayService } from './resource-scope-relay.js';
import { nextStatusSeq } from './session-status-seq.js';
import { acpCapabilityDetector } from './acp-capability-detector.js';
import { acpOptionsProber } from './acp-options-prober.js';
import { acpSessionSyncService } from './acp-session-sync.js';
import { folderBrowserService } from './folder-browser.js';
import { gitBrowserService } from './git-browser.js';
import { worktreeService } from './worktree-service.js';
import { githubTrackerRelayService } from './github-tracker-service.js';
import { fsMkdirService } from './fs-mkdir-service.js';
import { fsReadFileService } from './fs-read-file-service.js';
import { botMemoryService } from './bot-memory-service.js';
import { workflowTemplatesService } from './workflow-templates-service.js';
import { knowledgeBasesService } from './knowledge-bases-service.js';
import { acpAuthService } from './acp-auth-service.js';
import { isValidTerminalCancelCommand } from './terminal-payload.js';
import { withTraceMeta } from '../middleware/trace-meta.js';
import { ptyRelayService } from './pty-relay.js';
import { cliHookStatusService } from './cli-hook-status-service.js';
import { config } from '../config/index.js';
import crypto from 'node:crypto';

const SESSION_COMMAND_CHANNEL = 'session:command';
const SESSION_MESSAGE_CHANNEL = 'session:message';

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}


const NATIVE_TUI_COMMAND_FIELDS: Record<string, { allowed: ReadonlySet<string>; required: readonly string[] }> = {
  'cli:start': {
    allowed: new Set(['_meta', 'type', 'requestId', 'sessionId', 'controllerId', 'cwd', 'command', 'hookEnvName', 'resourceScopeId', 'cols', 'rows']),
    required: ['requestId', 'sessionId', 'controllerId'],
  },
  'cli:stop': {
    allowed: new Set(['_meta', 'type', 'requestId', 'sessionId', 'controllerId', 'ackRequired', 'reason', 'ptyId']),
    required: ['sessionId'],
  },
  'pty:close': {
    allowed: new Set(['_meta', 'type', 'sessionId', 'controllerId', 'ptyId', 'reason', 'launchMode', 'ackIfMissing']),
    required: ['sessionId', 'controllerId', 'ptyId'],
  },
  'harness:specs:sync': {
    allowed: new Set(['_meta', 'type', 'requestId', 'controllerId', 'specs']),
    required: ['requestId', 'controllerId'],
  },
};
const NATIVE_LAUNCH_MODES = new Set(['SHELL', 'TUI_ATTACH', 'PTY_CLI']);

export interface SessionCommandPayload {
  type: string;
  requestId?: string;
  sessionId?: string;
  controllerId?: string;
  serverType?: string;
  cwd?: string;
  path?: string;
  reason?: string;
  /** ACP 认证命令字段（acp:authenticate 必填 methodId；input 仅内存透传，不落库不进日志） */
  methodId?: string;
  input?: Record<string, unknown>;
  externalSessionId?: string;
  acpSessionId?: string;
  /** 资源进程域：acp:start/resume/fork/rebuild 可选透传（仅非空字符串） */
  resourceScopeId?: string;
  /** 原生 TUI 双轨：cli:start / pty:close / harness:specs:sync 字段 */
  ptyId?: string;
  launchMode?: string;
  command?: string[];
  hookEnvName?: string | null;
  ackIfMissing?: boolean;
  ackRequired?: boolean;
  cols?: number;
  rows?: number;
  specs?: Array<Record<string, unknown>>;
  controllerKeyId?: string;
  /** scope:init / scope:release 命令字段（白名单，由 relay 校验 scopeId ObjectId hex） */
  scopeId?: string;
  /** scope:init / scope:release 命令字段（代） */
  generation?: number;
  /** scope:reconcile 命令期望清单（由 relay 校验白名单） */
  desired?: unknown;
  /** 终端取消：会话内终端 ID（acp:terminal:cancel 白名单字段） */
  terminalId?: string;
  /** 历史导入：agent-api 预生成的平台会话 ID（acp:load-session 终端回放落库用） */
  platformSessionId?: string;
  /** acp:fork 源会话平台 id */
  sourceSessionId?: string;
  /** acp:start 系统提示词（canonical；能力门控在 agent-gear） */
  systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> };
  /** acp:set-title 新标题 */
  title?: string;
  modeId?: string;
  modelId?: string;
  configId?: string;
  value?: string | boolean;
  /** acp:list-sessions 分页游标（透传 ACP session/list cursor） */
  cursor?: string | null;
  /** acp:start / acp:resume 附加工作目录（Agent supportsAdditionalDirectories=true 时生效） */
  additionalDirectories?: string[];
  parentPath?: string;
  folderName?: string;
  /** fs:read-file 读取上限（缺省 512KiB，agent-gear 侧硬上限 2MiB 钳制） */
  maxBytes?: number;
  /** bot:memory:read/write 白名单字段（Issue #889） */
  workingDirectoryId?: string;
  workingDirectoryPath?: string;
  slug?: string;
  file?: string;
  content?: string;
  expectedSha256?: string | null;
  repoPath?: string;
  worktreePath?: string;
  branch?: string;
  message?: string;
  force?: boolean;
  /** Git 变更/交付命令族（Issue #722）：封闭白名单字段，不开放任意 git 命令。 */
  baseBranch?: string;
  stageAll?: boolean;
  scope?: string;
  filePath?: string;
  staged?: boolean;
  paths?: string[];
  fromRef?: string;
  toRef?: string | null;
  remote?: string;
  setUpstream?: boolean;
  action?: 'create' | 'view' | 'issue_list' | 'issue_detail' | 'pr_list' | 'pr_detail' | 'check_log';
  body?: string;
  draft?: boolean;
  /** github:tracker 只读命令族白名单字段（Issue #892 / #515） */
  repoFullName?: string;
  number?: number;
  state?: 'open' | 'closed' | 'all';
  labels?: string[];
  page?: number;
  perPage?: number;
  checkRunId?: string;
  jobId?: string;
  runId?: string;
  mcpEndpoint?: { token: string; serverNames: string[] };
  /** 平台模型网关 Provider 注入载荷（acp:start/acp:resume/acp:providers:sync） */
  providersSync?: { enabled: boolean; spec?: Record<string, unknown> };
  /** Worktree 级提交人（可选；缺省不下发，worker 沿用容器级 bot）。仅此白名单字段，不开放任意 git 命令。 */
  committer?: {
    name: string;
    email: string;
    /** 成对出现时由 worker 追加共同作者 trailer。 */
    coAuthorName?: string;
    coAuthorEmail?: string;
  };
  /** 已有 Worktree 的共同作者同步（缺省 = 关闭，worker 仅清理受管配置）。 */
  coAuthor?: {
    name: string;
    email: string;
  };
  /** 轮次快照/回滚载荷（git:checkpoint:*，契约 §3.27） */
  treeSha?: string;
  commitSha?: string;
  baseHeadSha?: string | null;
  skippedPaths?: string[];
  skipPreRevert?: boolean;
  keep?: number;
  preserveTurnSeqs?: number[];
  /** acp:rebuild 直连 MCP server 配置（与 acp:start 同构全量下发） */
  mcpServers?: Array<{ name: string; command: string; args?: string[]; env?: Array<{ name: string; value: string }> }>;
  /** acp:rebuild 回滚点前上下文（双路径注入） */
  context?: {
    systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> };
    prependBlocks?: Array<{ type: 'text'; text: string }>;
    /** 跨 Harness 会话接力交接包（acp:start；由 agent-gear bridge 裁决注入形态） */
    handoffPack?: string;
  };
  _meta?: { traceparent?: string };
}

export class SessionCommandService {
  private io: SocketIOServer | null = null;
  private readonly logger: ObservationLogger;
  // 同一 session 的生命周期命令（acp:start/acp:resume/acp:stop）按到达顺序串行处理。
  // Redis 订阅回调不等待 async handler，stop 与在途 start 并发处理时，
  // acpSessionManager 的 sessions Map 尚未写入，stop 会被误判为离线而吞掉（进程泄漏）。
  private sessionLifecycleChains = new Map<string, Promise<void>>();
  private pendingAcpSuspend = new Map<string, { sessionId: string; controllerId: string; at: number }>();
  private pendingCliStart = new Map<string, { sessionId: string; controllerId: string; at: number }>();
  private pendingHarnessSpecs = new Map<string, { controllerId: string; at: number }>();
  private pendingCliStop = new Map<string, { controllerId: string; ptyId: string | null; requestId: string; at: number }>();

  private prunePending(): void {
    const cutoff = Date.now() - 90_000;
    for (const [key, value] of this.pendingAcpSuspend) if (value.at < cutoff) this.pendingAcpSuspend.delete(key);
    for (const [key, value] of this.pendingCliStart) if (value.at < cutoff) this.pendingCliStart.delete(key);
    for (const [key, value] of this.pendingHarnessSpecs) if (value.at < cutoff) this.pendingHarnessSpecs.delete(key);
    for (const [key, value] of this.pendingCliStop) if (value.at < cutoff) this.pendingCliStop.delete(key);
  }

  clearPendingForController(controllerId: string): void {
    for (const [key, value] of this.pendingAcpSuspend) if (value.controllerId === controllerId) this.pendingAcpSuspend.delete(key);
    for (const [key, value] of this.pendingCliStart) if (value.controllerId === controllerId) this.pendingCliStart.delete(key);
    for (const [key, value] of this.pendingHarnessSpecs) if (value.controllerId === controllerId) this.pendingHarnessSpecs.delete(key);
    for (const [key, value] of this.pendingCliStop) if (value.controllerId === controllerId) this.pendingCliStop.delete(key);
  }

  constructor(logger: ObservationLogger = rootLogger.child({ component: 'session-command' })) {
    this.logger = logger;
  }

  start(io: SocketIOServer): void {
    this.io = io;
    this.subscribe();
  }

  /** 公共命令入口（Redis 订阅与内部测试共用；类型约束 + 可选字段运行时校验）。 */
  async handleCommand(command: SessionCommandPayload): Promise<void> {
    if (!command || typeof command !== 'object' || typeof command.type !== 'string' || command.type.trim() === '') {
      this.logger.warn({ op: 'handleCommand', reason: 'invalid_command' }, 'invalid session command ignored');
      return;
    }
    const record: Record<string, unknown> = { ...command };
    const stringKeys = ['requestId', 'sessionId', 'controllerId', 'ptyId', 'reason', 'launchMode', 'cwd', 'externalSessionId', 'resourceScopeId'] as const;
    for (const key of stringKeys) {
      const value = record[key];
      if (value !== undefined && typeof value !== 'string') {
        this.logger.warn({ op: 'handleCommand', type: command.type, key, reason: 'invalid_field_type' }, 'invalid session command field ignored');
        return;
      }
    }
    if (record.hookEnvName !== undefined && record.hookEnvName !== null && typeof record.hookEnvName !== 'string') {
      this.logger.warn({ op: 'handleCommand', type: command.type, key: 'hookEnvName', reason: 'invalid_field_type' }, 'invalid session command field ignored');
      return;
    }
    for (const key of ['ackRequired', 'ackIfMissing'] as const) {
      const value = record[key];
      if (value !== undefined && typeof value !== 'boolean') {
        this.logger.warn({ op: 'handleCommand', type: command.type, key, reason: 'invalid_field_type' }, 'invalid session command field ignored');
        return;
      }
    }
    for (const key of ['cols', 'rows'] as const) {
      const value = record[key];
      if (value !== undefined && (typeof value !== 'number' || !Number.isInteger(value) || value <= 0)) {
        this.logger.warn({ op: 'handleCommand', type: command.type, key, reason: 'invalid_dimension' }, 'invalid session command field ignored');
        return;
      }
    }
    if (record.specs !== undefined && !Array.isArray(record.specs)) {
      this.logger.warn({ op: 'handleCommand', type: command.type, key: 'specs', reason: 'invalid_field_type' }, 'invalid session command field ignored');
      return;
    }
    if (command.command !== undefined && (!Array.isArray(command.command) || !command.command.every((item) => typeof item === 'string' && item.trim() !== ''))) {
      this.logger.warn({ op: 'handleCommand', type: command.type, key: 'command', reason: 'invalid_field_type' }, 'invalid session command field ignored');
      return;
    }
    if (record.launchMode !== undefined && !NATIVE_LAUNCH_MODES.has(String(record.launchMode))) {
      this.logger.warn({ op: 'handleCommand', type: command.type, key: 'launchMode', reason: 'invalid_launch_mode' }, 'invalid session command field ignored');
      return;
    }
    if (record.specs !== undefined) {
      const specs = record.specs;
      if (!Array.isArray(specs) || !specs.every((item) => item !== null && typeof item === 'object' && !Array.isArray(item))) {
        this.logger.warn({ op: 'handleCommand', type: command.type, key: 'specs', reason: 'invalid_specs_item' }, 'invalid session command field ignored');
        return;
      }
    }
    const whitelist = NATIVE_TUI_COMMAND_FIELDS[command.type];
    if (whitelist) {
      for (const key of Object.keys(record)) {
        if (!whitelist.allowed.has(key)) {
          this.logger.warn({ op: 'handleCommand', type: command.type, key, reason: 'unexpected_field' }, 'invalid session command field ignored');
          return;
        }
      }
      for (const key of whitelist.required) {
        if (typeof record[key] !== 'string' || String(record[key]).trim() === '') {
          this.logger.warn({ op: 'handleCommand', type: command.type, key, reason: 'missing_required_field' }, 'invalid session command field ignored');
          return;
        }
      }
      if (command.type === 'cli:start' && (!Array.isArray(record.command) || record.command.length === 0)) {
        this.logger.warn({ op: 'handleCommand', type: command.type, key: 'command', reason: 'missing_required_field' }, 'invalid session command field ignored');
        return;
      }
      if (command.type === 'harness:specs:sync' && !Array.isArray(record.specs)) {
        this.logger.warn({ op: 'handleCommand', type: command.type, key: 'specs', reason: 'missing_required_field' }, 'invalid session command field ignored');
        return;
      }
    }
    await this.dispatchCommand(command);
  }

  private enqueueSessionLifecycle(sessionId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.sessionLifecycleChains.get(sessionId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this.sessionLifecycleChains.set(sessionId, next);
    // 链尾清理：map 中仍是本次任务时才删除，避免误删后续排队任务
    void next.finally(() => {
      if (this.sessionLifecycleChains.get(sessionId) === next) {
        this.sessionLifecycleChains.delete(sessionId);
      }
    });
    return next;
  }

  private subscribe(): void {
    const redis = getRedisClient();
    const subscriber = redis.duplicate();

    subscriber.subscribe(SESSION_COMMAND_CHANNEL, (err) => {
      if (err) {
        this.logger.error({ err, channel: SESSION_COMMAND_CHANNEL }, 'failed to subscribe to channel');
        return;
      }
    });

    subscriber.subscribe(SESSION_MESSAGE_CHANNEL, (err) => {
      if (err) {
        this.logger.error({ err, channel: SESSION_MESSAGE_CHANNEL }, 'failed to subscribe to channel');
        return;
      }
    });

    subscriber.on('message', async (channel: string, message: string) => {
      try {
        if (channel === SESSION_COMMAND_CHANNEL) {
          const command = JSON.parse(message) as SessionCommandPayload;
          // 消费入口一个 messaging span（每批/每命令一条，不逐条开 span）；
          // 无 `_meta` / 非法 traceparent 时 parent 为 undefined（容错）。
          const parent = extractTraceparent(command._meta);
          await withSpan(
            'messaging.process',
            {
              'messaging.system': 'redis',
              'messaging.destination.name': channel,
              'messaging.batch.message_count': 1,
              sessionId: command.sessionId,
              controllerId: command.controllerId,
            },
            async () => {
              await runWithLogContext(
                { sessionId: command.sessionId, controllerId: command.controllerId },
                () => this.handleCommand(command),
              );
            },
            { parent },
          );
        } else if (channel === SESSION_MESSAGE_CHANNEL) {
          const data = JSON.parse(message) as {
            sessionId: string;
            message: { id: string; direction: string; type: string; content: string };
          };

          if (data.message.direction === 'input') {
            await this.handleInputMessage(data.sessionId, data.message);
          }
        }
      } catch (err) {
        this.logger.error({ err, channel }, 'failed to process session event');
      }
    });
  }

  private async dispatchCommand(command: SessionCommandPayload): Promise<void> {
    if (command.type === 'scope:init' || command.type === 'scope:release' || command.type === 'scope:reconcile') {
      await resourceScopeRelayService.handleCommand(command as unknown as Record<string, unknown>);
      return;
    }
    if (command.type === 'acp:start' && command.sessionId && command.controllerId && command.serverType) {
      await this.enqueueSessionLifecycle(command.sessionId, () => this.handleAcpStart(command as { sessionId: string; controllerId: string; serverType: string; cwd?: string; mcpEndpoint?: { token: string; serverNames: string[] }; modeId?: string; modelId?: string; additionalDirectories?: string[]; providersSync?: { enabled: boolean; spec?: Record<string, unknown> }; systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> }; requestId?: string; context?: { handoffPack?: string; botContext?: string }; resourceScopeId?: string }));
    } else if (command.type === 'acp:fork' && command.sessionId && command.controllerId && command.serverType && command.sourceSessionId) {
      await this.enqueueSessionLifecycle(command.sessionId, () => this.handleAcpFork(command as { sessionId: string; sourceSessionId: string; controllerId: string; serverType: string; cwd?: string; mcpEndpoint?: { token: string; serverNames: string[] }; modeId?: string; modelId?: string; additionalDirectories?: string[]; providersSync?: { enabled: boolean; spec?: Record<string, unknown> }; resourceScopeId?: string }));
    } else if (command.type === 'acp:set-title' && command.sessionId && command.title) {
      await this.handleAcpSetTitle(command.sessionId as string, command.title as string);
    } else if (command.type === 'acp:resume' && command.sessionId && command.controllerId && command.externalSessionId) {
      await this.enqueueSessionLifecycle(command.sessionId, () => this.handleAcpResume(command as { sessionId: string; controllerId: string; externalSessionId: string; cwd?: string; mcpEndpoint?: { token: string; serverNames: string[] }; modeId?: string; modelId?: string; additionalDirectories?: string[]; providersSync?: { enabled: boolean; spec?: Record<string, unknown> }; context?: { botContext?: string }; resourceScopeId?: string }));
    } else if (command.type === 'acp:rebuild' && command.sessionId && command.controllerId) {
      await this.enqueueSessionLifecycle(command.sessionId, async () => {
        const resourceScopeId = nonEmptyString(command.resourceScopeId);
        await acpSessionManager.rebuildSession(command.sessionId as string, {
          serverType: command.serverType,
          cwd: command.cwd,
          mcpEndpoint: command.mcpEndpoint,
          mcpServers: command.mcpServers,
          additionalDirectories: command.additionalDirectories,
          modeId: command.modeId,
          modelId: command.modelId,
          providersSync: command.providersSync as never,
          systemPrompt: command.systemPrompt,
          context: command.context,
          ...(resourceScopeId ? { resourceScopeId } : {}),
        }, command.requestId);
      });
    } else if (command.type === 'acp:providers:sync' && command.requestId && command.sessionId && command.controllerId) {
      await this.handleAcpProvidersSync({
        requestId: command.requestId,
        sessionId: command.sessionId,
        controllerId: command.controllerId,
        mode: 'replace',
        spec: command.providersSync?.spec,
      });
    } else if (command.type === 'acp:cancel' && command.sessionId) {
      await this.handleAcpCancel(command.sessionId);
    } else if (command.type === 'acp:terminal:cancel' && isValidTerminalCancelCommand(command)) {
      await acpSessionManager.cancelSessionTerminal({
        requestId: command.requestId as string,
        sessionId: command.sessionId as string,
        terminalId: command.terminalId as string,
      });
    } else if (command.type === 'acp:check' && command.requestId && command.controllerId) {
      await this.handleAcpCheck(command.requestId, command.controllerId);
    } else if (command.type === 'acp:probe-options' && command.requestId && command.controllerId && command.serverType) {
      await this.handleAcpProbeOptions(command.requestId, command.controllerId, command.serverType);
    } else if (command.type === 'acp:stop' && command.sessionId) {
      await this.enqueueSessionLifecycle(command.sessionId, () => this.handleAcpStop(command.sessionId as string, command.reason || 'user_request'));
    } else if (command.type === 'fs:browse' && command.requestId && command.controllerId) {
      await this.handleFsBrowse(command.requestId, command.controllerId, command.path);
    } else if (command.type === 'fs:home' && command.requestId && command.controllerId) {
      await this.handleFsHome(command.requestId, command.controllerId);
    } else if (command.type === 'acp:set-mode' && command.sessionId && command.modeId) {
      // 顺序红线（Issue #762）：`session:command` 与 `session:message` 必须共用同一个订阅连接，
      // 单连接按发布顺序投递是 agent-api「先 set-mode/set-model 再 addMessage（续跑提示）」的前提；
      // 拆成不同订阅连接即破坏该保证（模型配置与首条 prompt 可能乱序）。
      await this.handleAcpSetMode(command.sessionId, command.modeId as string);
    } else if (command.type === 'acp:set-model' && command.sessionId && command.modelId) {
      // 顺序红线同 `acp:set-mode`：不得拆分订阅连接。
      await this.handleAcpSetModel(command.sessionId, command.modelId as string);
    } else if (command.type === 'acp:set-config-option' && command.sessionId && command.configId && command.value !== undefined) {
      await this.handleAcpSetConfigOption(command.sessionId, command.configId as string, command.value);
    } else if (command.type === 'git:check' && command.requestId && command.controllerId && command.path) {
      await this.handleGitCheck(command.requestId, command.controllerId, command.path);
    } else if (command.type === 'git:init' && command.requestId && command.controllerId && command.path) {
      await this.handleGitInit(command.requestId, command.controllerId, command.path);
    } else if (command.type === 'acp:cache:invalidate' && command.controllerId) {
      await acpCapabilityDetector.invalidateCache(command.controllerId);
    } else if (command.type === 'acp:suspend' && command.requestId && command.sessionId) {
      await this.handleAcpSuspend(command.requestId, command.sessionId);
    } else if (command.type === 'cli:start' && command.requestId && command.sessionId && command.controllerId) {
      await this.handleCliStart(command as never);
    } else if (command.type === 'cli:stop' && command.sessionId) {
      await this.handleCliStop(command as never);
    } else if (command.type === 'harness:specs:sync' && command.requestId && command.controllerId) {
      await this.handleHarnessSpecsSync(command.requestId, command.controllerId, command.specs ?? []);
    } else if (command.type === 'pty:close' && command.sessionId && command.controllerId && command.ptyId) {
      ptyRelayService.handleServerClose({
        sessionId: command.sessionId,
        controllerId: command.controllerId,
        ptyId: command.ptyId,
        reason: command.reason,
        launchMode: command.launchMode,
        ackIfMissing: command.ackIfMissing === true,
      });
    } else if (command.type === 'acp:capability:query' && command.requestId && command.controllerId) {
      await this.handleAcpCapabilityQuery(command.requestId, command.controllerId);
    } else if (command.type === 'acp:list-sessions' && command.requestId && command.controllerId && command.cwd) {
      await this.handleAcpListSessions(command.requestId, command.controllerId, command.cwd, command.serverType ?? 'opencode', command.cursor ?? undefined);
    } else if (command.type === 'acp:load-session' && command.requestId && command.controllerId && command.sessionId && command.cwd) {
      await this.handleAcpLoadSession(command.requestId, command.controllerId, command.sessionId, command.cwd, command.serverType ?? 'opencode', command.platformSessionId);
    } else if (command.type === 'acp:delete-history-session' && command.requestId && command.controllerId && command.sessionId && command.externalSessionId && command.cwd) {
      await this.handleAcpDeleteHistorySession(command.requestId, command.controllerId, command.sessionId as string, command.externalSessionId as string, command.cwd as string, command.serverType ?? 'opencode');
    } else if (command.type === 'fs:mkdir' && command.requestId && command.controllerId && command.parentPath && command.folderName) {
      await fsMkdirService.handleMkdir(command.requestId, command.controllerId, command.parentPath as string, command.folderName as string);
    } else if (command.type === 'fs:read-file' && command.requestId && command.controllerId && command.path) {
      await fsReadFileService.handleReadFile(command.requestId, command.controllerId, command.path as string, command.maxBytes);
    } else if (command.type === 'bot:memory:read' && command.requestId && command.controllerId && command.workingDirectoryPath && command.slug && command.file) {
      await botMemoryService.handleRead({
        requestId: command.requestId,
        controllerId: command.controllerId,
        workingDirectoryId: command.workingDirectoryId ?? '',
        workingDirectoryPath: command.workingDirectoryPath,
        slug: command.slug,
        file: command.file,
      });
    } else if (command.type === 'bot:memory:write' && command.requestId && command.controllerId && command.workingDirectoryPath && command.slug && command.file && typeof command.content === 'string') {
      await botMemoryService.handleWrite({
        requestId: command.requestId,
        controllerId: command.controllerId,
        workingDirectoryId: command.workingDirectoryId ?? '',
        workingDirectoryPath: command.workingDirectoryPath,
        slug: command.slug,
        file: command.file,
        content: command.content,
        expectedSha256: command.expectedSha256,
      });
    } else if (command.type === 'acp:authenticate' && command.requestId && command.controllerId && command.sessionId && command.methodId) {
      await acpAuthService.handleAuthenticate({
        requestId: command.requestId,
        sessionId: command.sessionId,
        controllerId: command.controllerId,
        methodId: command.methodId,
        input: command.input,
      });
    } else if (command.type === 'acp:logout' && command.requestId && command.controllerId && command.sessionId) {
      await acpAuthService.handleLogout({
        requestId: command.requestId,
        sessionId: command.sessionId,
        controllerId: command.controllerId,
      });
    } else if (command.type === 'workflow-templates:scan' && command.requestId && command.controllerId && command.path) {
      await workflowTemplatesService.handleScan(command.requestId, command.controllerId, command.path as string);
    } else if (command.type === 'knowledge-bases:scan' && command.requestId && command.controllerId && command.path) {
      await knowledgeBasesService.handleScan(command.requestId, command.controllerId, command.path as string);
    } else if (command.type === 'git:worktree:add' && command.requestId && command.controllerId && command.repoPath && command.worktreePath && command.branch) {
      await worktreeService.handleAdd(command.requestId, command.controllerId, command.repoPath as string, command.worktreePath as string, command.branch as string, command.committer);
    } else if (command.type === 'git:worktree:coauthor' && command.requestId && command.controllerId && command.worktreePath) {
      await worktreeService.handleCoAuthor(command.requestId, command.controllerId, command.worktreePath as string, command.coAuthor);
    } else if (command.type === 'git:worktree:remove' && command.requestId && command.controllerId && command.repoPath && command.worktreePath) {
      const force = command.force === true;
      await worktreeService.handleRemove(command.requestId, command.controllerId, command.repoPath as string, command.worktreePath as string, force);
    } else if (command.type === 'git:worktree:list' && command.requestId && command.controllerId && command.cwd) {
      await worktreeService.handleList(command.requestId, command.controllerId, command.cwd as string);
    } else if (command.type === 'fs:remove-dir' && command.requestId && command.controllerId && command.path) {
      await worktreeService.handleRemoveDir(command.requestId, command.controllerId, command.path as string);
    } else if (command.type === 'git:status' && command.requestId && command.controllerId && command.path) {
      await worktreeService.handleStatus(command.requestId, command.controllerId, command.path as string, command.baseBranch);
    } else if (command.type === 'git:commit' && command.requestId && command.controllerId && command.path && command.message) {
      await worktreeService.handleCommit(command.requestId, command.controllerId, command.path as string, command.message as string, {
        stageAll: command.stageAll,
        committer: command.committer,
      });
    } else if (command.type === 'git:diff' && command.requestId && command.controllerId && command.path && command.scope) {
      await worktreeService.handleDiff(command.requestId, command.controllerId, {
        path: command.path as string,
        scope: command.scope as string,
        ...(command.filePath !== undefined ? { filePath: command.filePath } : {}),
        ...(command.staged !== undefined ? { staged: command.staged } : {}),
        ...(command.baseBranch !== undefined ? { baseBranch: command.baseBranch } : {}),
        ...(command.fromRef !== undefined ? { fromRef: command.fromRef } : {}),
        ...(command.toRef !== undefined ? { toRef: command.toRef } : {}),
      });
    } else if (command.type === 'git:stage' && command.requestId && command.controllerId && command.path && Array.isArray(command.paths) && typeof command.staged === 'boolean') {
      await worktreeService.handleStage(command.requestId, command.controllerId, {
        path: command.path as string,
        paths: command.paths,
        staged: command.staged,
      });
    } else if (command.type === 'git:push' && command.requestId && command.controllerId && command.path) {
      await worktreeService.handlePush(command.requestId, command.controllerId, {
        path: command.path as string,
        ...(command.remote !== undefined ? { remote: command.remote } : {}),
        ...(command.branch !== undefined ? { branch: command.branch } : {}),
        ...(command.setUpstream !== undefined ? { setUpstream: command.setUpstream } : {}),
      });
    } else if (command.type === 'git:pr' && command.requestId && command.controllerId && command.path && (command.action === 'create' || command.action === 'view')) {
      await worktreeService.handlePr(command.requestId, command.controllerId, {
        path: command.path as string,
        action: command.action,
        ...(command.title !== undefined ? { title: command.title } : {}),
        ...(command.body !== undefined ? { body: command.body } : {}),
        ...(command.baseBranch !== undefined ? { baseBranch: command.baseBranch } : {}),
        ...(command.draft !== undefined ? { draft: command.draft } : {}),
      });
    } else if (command.type === 'github:tracker' && command.requestId && command.controllerId && command.path) {
      await githubTrackerRelayService.handleTracker(
        command.requestId,
        command.controllerId,
        {
          action: command.action,
          path: command.path,
          repoFullName: command.repoFullName,
          ...(command.number !== undefined ? { number: command.number } : {}),
          ...(command.state !== undefined ? { state: command.state } : {}),
          ...(command.labels !== undefined ? { labels: command.labels } : {}),
          ...(command.page !== undefined ? { page: command.page } : {}),
          ...(command.perPage !== undefined ? { perPage: command.perPage } : {}),
          ...(command.checkRunId !== undefined ? { checkRunId: command.checkRunId } : {}),
          ...(command.jobId !== undefined ? { jobId: command.jobId } : {}),
          ...(command.runId !== undefined ? { runId: command.runId } : {}),
        },
      );
    } else if (command.type === 'git:checkpoint:preview' && command.requestId && command.controllerId && command.sessionId && command.path && command.treeSha && command.commitSha) {
      await worktreeService.handleCheckpointPreview(command.requestId, command.controllerId, {
        sessionId: command.sessionId,
        path: command.path,
        treeSha: command.treeSha,
        commitSha: command.commitSha,
        baseHeadSha: command.baseHeadSha ?? null,
      });
    } else if (command.type === 'git:checkpoint:revert' && command.requestId && command.controllerId && command.sessionId && command.path && command.treeSha && command.commitSha) {
      await worktreeService.handleCheckpointRevert(command.requestId, command.controllerId, {
        sessionId: command.sessionId,
        path: command.path,
        treeSha: command.treeSha,
        commitSha: command.commitSha,
        baseHeadSha: command.baseHeadSha ?? null,
        ...(command.skippedPaths ? { skippedPaths: command.skippedPaths } : {}),
        ...(command.skipPreRevert ? { skipPreRevert: true } : {}),
      });
    } else if (command.type === 'git:checkpoint:prune' && command.requestId && command.controllerId && command.sessionId && command.path && typeof command.keep === 'number') {
      await worktreeService.handleCheckpointPrune(command.requestId, command.controllerId, {
        sessionId: command.sessionId,
        path: command.path,
        keep: command.keep,
        ...(command.preserveTurnSeqs ? { preserveTurnSeqs: command.preserveTurnSeqs } : {}),
      });
    }
  }

  private async handleInputMessage(sessionId: string, message: { id: string; type: string; content: string; parts?: Array<{ type: string; text?: string; data?: string; mimeType?: string }>; checkpointTurnId?: string }): Promise<void> {
    // 托管会话无控制器，忽略其 input 事件转发（Issue #889）
    const sess = await Session.findById(sessionId).select('controllerId runtimeKind').lean().catch(() => null);
    if (sess && (sess.runtimeKind === 'HOSTED_TOOL_LOOP' || !sess.controllerId)) {
      this.logger.debug({ sessionId, runtimeKind: sess.runtimeKind ?? null }, 'hosted_session_input_ignored');
      return;
    }
    // Forward input message to the controller via WebSocket only (DB already saved by agent-api)
    acpSessionManager.forwardToController(sessionId, {
      type: message.type,
      content: message.content,
      ...(message.parts && message.parts.length > 0 ? { parts: message.parts } : {}),
      ...(message.checkpointTurnId ? { checkpointTurnId: message.checkpointTurnId } : {}),
    });
  }

  private async handleAcpStart(command: {
    sessionId: string;
    controllerId: string;
    serverType: string;
    cwd?: string;
    mcpEndpoint?: { token: string; serverNames: string[] };
    modeId?: string;
    modelId?: string;
    additionalDirectories?: string[];
    providersSync?: { enabled: boolean; spec?: Record<string, unknown> };
    systemPrompt?: { mode: 'append'; content: Array<{ type: 'text'; text: string }> };
    requestId?: string;
    context?: { handoffPack?: string; botContext?: string };
    resourceScopeId?: string;
  }): Promise<void> {
    if (!this.io) return;

    // Find the controller's socket
    const controller = await Controller.findById(command.controllerId).lean();
    if (!controller) {
      this.logger.error({ controllerId: command.controllerId, op: 'acp:start' }, 'controller not found');
      return;
    }

    // Get the socket ID from session service
    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) {
      this.logger.error({ controllerId: command.controllerId, op: 'acp:start' }, 'controller not online');
      return;
    }

    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      this.logger.error({ socketId, op: 'acp:start' }, 'socket not found');
      return;
    }

    // Get user ID from controller
    const userId = controller.userId.toString();

    // 仅交接链路携带第 11 参（requestId/context）或作用域链路携带 resourceScopeId；
    // 普通 create 链路调用形态零变化（既有测试基线）
    const resourceScopeId = nonEmptyString(command.resourceScopeId);
    const startOpts = {
      ...(command.requestId ? { requestId: command.requestId } : {}),
      ...(command.context ? { context: command.context } : {}),
      ...(resourceScopeId ? { resourceScopeId } : {}),
    };
    const handoffOpts = Object.keys(startOpts).length > 0 ? [startOpts] : [];

    // Start ACP session
    const result = await acpSessionManager.startSession(
      socket,
      command.sessionId,
      command.controllerId,
      userId,
      command.serverType,
      command.cwd || process.cwd(),
      command.mcpEndpoint,
      command.modeId || command.modelId ? { modeId: command.modeId, modelId: command.modelId } : undefined,
      command.additionalDirectories,
      command.providersSync,
      command.systemPrompt,
      ...handoffOpts,
    );

    if (!result.success) {
      this.logger.error({ sessionId: command.sessionId, error: result.error, op: 'acp:start' }, 'ACP start failed');
    }
  }

  private async handleAcpFork(command: {
    sessionId: string;
    sourceSessionId: string;
    controllerId: string;
    serverType: string;
    cwd?: string;
    mcpEndpoint?: { token: string; serverNames: string[] };
    modeId?: string;
    modelId?: string;
    additionalDirectories?: string[];
    providersSync?: { enabled: boolean; spec?: Record<string, unknown> };
    context?: { botContext?: string };
    resourceScopeId?: string;
  }): Promise<void> {
    if (!this.io) return;

    const controller = await Controller.findById(command.controllerId).lean();
    if (!controller) {
      this.logger.error({ controllerId: command.controllerId, op: 'acp:fork' }, 'controller not found');
      return;
    }
    const socketId = await sessionService.getSocketId(controller.keyId.toString());
    if (!socketId) {
      this.logger.error({ controllerId: command.controllerId, op: 'acp:fork' }, 'controller not online');
      return;
    }
    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      this.logger.error({ socketId, op: 'acp:fork' }, 'socket not found');
      return;
    }

    const resourceScopeId = nonEmptyString(command.resourceScopeId);
    const result = await acpSessionManager.forkSession(
      socket,
      command.sessionId,
      command.sourceSessionId,
      command.controllerId,
      controller.userId.toString(),
      command.serverType,
      command.cwd || process.cwd(),
      command.mcpEndpoint,
      command.modeId || command.modelId ? { modeId: command.modeId, modelId: command.modelId } : undefined,
      command.additionalDirectories,
      command.providersSync,
      ...(resourceScopeId || command.context?.botContext ? [resourceScopeId] : []),
      ...(command.context?.botContext ? [command.context] : []),
    );
    if (!result.success) {
      this.logger.error(
        { sessionId: command.sessionId, sourceSessionId: command.sourceSessionId, error: result.error, op: 'acp:fork' },
        'ACP fork failed',
      );
    }
  }

  private async handleAcpSetTitle(sessionId: string, title: string): Promise<void> {
    // 标题内容不入日志（仅长度）：标题为用户输入，避免污染日志
    this.logger.info({ sessionId, titleLength: title.length }, 'setting session title');
    const result = await acpSessionManager.setSessionTitle(sessionId, title);
    if (!result) {
      this.logger.warn({ sessionId, op: 'acp:set-title' }, 'ACP set-title skipped (session not active)');
    }
  }

  private async handleAcpCheck(requestId: string, controllerId: string): Promise<void> {
    if (!this.io) return;

    // Find the controller's socket
    const controller = await Controller.findById(controllerId).lean();
    if (!controller) {
      this.logger.error({ controllerId, requestId, op: 'acp:check' }, 'controller not found');
      return;
    }

    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) {
      this.logger.error({ controllerId, requestId, op: 'acp:check' }, 'controller not online');
      return;
    }

    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      this.logger.error({ controllerId, requestId, op: 'acp:check' }, 'socket not found');
      return;
    }

    // Use the capability detector to send acp:check and wait for result
    const servers = await acpCapabilityDetector.detectCapabilities(socket, controllerId);
    this.logger.info({ controllerId, requestId, count: servers.length }, 'ACP capabilities detected');
  }

  private async handleAcpProbeOptions(requestId: string, controllerId: string, serverType: string): Promise<void> {
    if (!this.io) return;

    const controller = await Controller.findById(controllerId).lean();
    if (!controller) {
      this.logger.error({ controllerId, requestId, op: 'acp:probe-options' }, 'controller not found');
      return;
    }

    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) {
      this.logger.error({ controllerId, requestId, op: 'acp:probe-options' }, 'controller offline');
      return;
    }

    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      this.logger.error({ socketId, requestId, op: 'acp:probe-options' }, 'socket not found');
      return;
    }

    const options = await acpOptionsProber.probeOptions(socket, controllerId, serverType);
    this.logger.info({ controllerId, serverType, requestId, modes: options.modes.length, models: options.models.length }, 'ACP options probed');
  }

  private async publishStatus(sessionId: string, status: string, error?: string): Promise<void> {
    const payload: Record<string, unknown> = { sessionId, status };
    if (error) payload.error = error;
    // 会话内单调序号（源头 controller-api）：agent-api 多副本据此拼装稳定 eventId。
    // 文档已删除返回 null → 不携带，消费侧跳过入站（宁漏勿重）。
    const statusSeq = await nextStatusSeq(sessionId);
    if (statusSeq !== null) payload.statusSeq = statusSeq;
    await publish('session:status', payload);
  }

  private async handleAcpResume(command: {
    sessionId: string;
    controllerId: string;
    externalSessionId: string;
    cwd?: string;
    mcpEndpoint?: { token: string; serverNames: string[] };
    modeId?: string;
    modelId?: string;
    additionalDirectories?: string[];
    providersSync?: { enabled: boolean; spec?: Record<string, unknown> };
    context?: { botContext?: string };
    resourceScopeId?: string;
  }): Promise<void> {
    if (!this.io) return;

    const controller = await Controller.findById(command.controllerId).lean();
    if (!controller) {
      this.logger.error({ controllerId: command.controllerId, sessionId: command.sessionId, op: 'acp:resume' }, 'controller not found');
      await this.publishStatus(command.sessionId, 'ended', 'CONTROLLER_OFFLINE');
      return;
    }

    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) {
      this.logger.error({ controllerId: command.controllerId, sessionId: command.sessionId, op: 'acp:resume' }, 'controller not online');
      await this.publishStatus(command.sessionId, 'ended', 'CONTROLLER_OFFLINE');
      return;
    }

    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      this.logger.error({ socketId, sessionId: command.sessionId, op: 'acp:resume' }, 'socket not found');
      await this.publishStatus(command.sessionId, 'ended', 'CONTROLLER_OFFLINE');
      return;
    }

    const userId = controller.userId.toString();
    const resourceScopeId = nonEmptyString(command.resourceScopeId);
    const result = await acpSessionManager.resumeSession(
      socket,
      command.sessionId,
      command.externalSessionId,
      command.controllerId,
      userId,
      command.cwd || process.cwd(),
      command.mcpEndpoint,
      command.modeId || command.modelId ? { modeId: command.modeId, modelId: command.modelId } : undefined,
      command.additionalDirectories,
      command.providersSync,
      ...(resourceScopeId || command.context?.botContext ? [resourceScopeId] : []),
      ...(command.context?.botContext ? [command.context] : []),
    );

    if (!result.success) {
      this.logger.error({ sessionId: command.sessionId, error: result.error, op: 'acp:resume' }, 'ACP resume failed');
    }
  }

  /** acp:providers:sync 定向下发（契约 §2.42）：失败发布 session:status error，不阻断会话。 */
  private async handleAcpProvidersSync(command: {
    requestId: string;
    sessionId: string;
    controllerId: string;
    mode: 'replace';
    spec?: Record<string, unknown>;
  }): Promise<void> {
    if (!this.io) return;
    const controller = await Controller.findById(command.controllerId).lean();
    if (!controller) {
      this.logger.error({ controllerId: command.controllerId, sessionId: command.sessionId, op: 'acp:providers:sync' }, 'controller not found');
      await acpSessionManager.markProvidersFallback(command.sessionId, 'AGENT_UNAVAILABLE');
      return;
    }
    const socketId = await sessionService.getSocketId(controller.keyId.toString());
    const socket = socketId ? this.io.sockets.sockets.get(socketId) : undefined;
    if (!socket) {
      this.logger.error({ controllerId: command.controllerId, sessionId: command.sessionId, op: 'acp:providers:sync' }, 'controller not online');
      await acpSessionManager.markProvidersFallback(command.sessionId, 'AGENT_UNAVAILABLE');
      return;
    }
    if (!command.spec || typeof command.spec !== 'object') {
      this.logger.warn({ sessionId: command.sessionId, op: 'acp:providers:sync' }, 'providers sync payload missing spec');
      await acpSessionManager.markProvidersFallback(command.sessionId, 'INJECT_REJECTED');
      return;
    }
    const result = await acpSessionManager.syncProviders(socket, {
      sessionId: command.sessionId,
      requestId: command.requestId,
      mode: command.mode,
      spec: command.spec,
    });
    if (!result.success) {
      this.logger.warn(
        { sessionId: command.sessionId, error: result.error?.code, op: 'acp:providers:sync' },
        'ACP providers sync failed',
      );
    }
  }

  private async handleAcpCancel(sessionId: string): Promise<void> {
    this.logger.info({ sessionId }, 'cancelling generation');
    const result = await acpSessionManager.cancelGeneration(sessionId);
    if (!result) {
      this.logger.error({ sessionId, op: 'acp:cancel' }, 'ACP cancel failed: session not found in active sessions');
    }
  }


  private async controllerSocket(controllerId: string): Promise<{ socket: import('socket.io').Socket; controller: Record<string, unknown> } | null> {
    if (!this.io) return null;
    const controller = (await Controller.findById(controllerId).lean()) as Record<string, unknown> | null;
    if (!controller) return null;
    const keyId = controller.keyId instanceof Object ? String(controller.keyId) : String(controller.keyId ?? '');
    if (!keyId) return null;
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) return null;
    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) return null;
    return { socket, controller };
  }

  private async handleAcpSuspend(requestId: string, sessionId: string): Promise<void> {
    const session = (await Session.findById(sessionId).select('controllerId').lean()) as
      | { controllerId?: unknown }
      | null;
    const redis = getRedisClient();
    const writeFailure = async (error: string): Promise<void> => {
      await redis.set(
        `acp:suspend:${requestId}`,
        JSON.stringify({ requestId, sessionId, success: false, error }),
        'EX',
        60,
      );
    };
    if (!session?.controllerId) {
      await writeFailure('Session not found');
      return;
    }
    const resolved = await this.controllerSocket(String(session.controllerId));
    if (!resolved) {
      await writeFailure('Controller offline');
      return;
    }
    this.prunePending();
    this.pendingAcpSuspend.set(requestId, { sessionId, controllerId: String(session.controllerId), at: Date.now() });
    resolved.socket.emit('acp:suspend', withTraceMeta({ requestId, sessionId }));
  }

  private async handleCliStart(command: {
    requestId: string;
    sessionId: string;
    controllerId: string;
    cwd?: string;
    command?: string[];
    hookEnvName?: string | null;
    resourceScopeId?: string;
    cols?: number;
    rows?: number;
  }): Promise<void> {
    const redis = getRedisClient();
    const writeFailure = async (error: string): Promise<void> => {
      await redis.set(
        `cli:start:${command.requestId}`,
        JSON.stringify({ requestId: command.requestId, sessionId: command.sessionId, success: false, error }),
        'EX',
        60,
      );
      await cliHookStatusService.onCliStartFailed({ sessionId: command.sessionId, error }).catch(() => undefined);
    };
    const resolved = await this.controllerSocket(command.controllerId);
    if (!resolved) {
      await writeFailure('Controller offline');
      return;
    }
    this.prunePending();
    this.pendingCliStart.set(command.requestId, { sessionId: command.sessionId, controllerId: command.controllerId, at: Date.now() });
    resolved.socket.emit(
      'cli:start',
      withTraceMeta({
        requestId: command.requestId,
        sessionId: command.sessionId,
        cwd: command.cwd ?? '',
        command: Array.isArray(command.command) ? command.command : [],
        ...(command.hookEnvName !== undefined ? { hookEnvName: command.hookEnvName } : {}),
        ...(command.resourceScopeId ? { resourceScopeId: command.resourceScopeId } : {}),
        ...(typeof command.cols === 'number' ? { cols: command.cols } : {}),
        ...(typeof command.rows === 'number' ? { rows: command.rows } : {}),
      }),
    );
  }

  private async handleCliStop(command: { sessionId: string; ackRequired?: boolean; reason?: string; controllerId?: string }): Promise<void> {
    const session = (await Session.findById(command.sessionId).select('controllerId').lean()) as
      | { controllerId?: unknown }
      | null;
    const controllerId = command.controllerId ?? (session?.controllerId ? String(session.controllerId) : '');
    if (!controllerId) return;
    const resolved = await this.controllerSocket(controllerId);
    if (!resolved) return;
    const active = (await Session.findById(command.sessionId).select('activePtyId').lean()) as
      | { activePtyId?: unknown }
      | null;
    const requestId =
      nonEmptyString((command as { requestId?: unknown }).requestId) ??
      `cli_stop_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    this.prunePending();
    this.pendingCliStop.set(command.sessionId, {
      controllerId,
      ptyId: active?.activePtyId ? String(active.activePtyId) : null,
      requestId,
      at: Date.now(),
    });
    resolved.socket.emit(
      'cli:stop',
      withTraceMeta({
        requestId,
        sessionId: command.sessionId,
        ptyId: active?.activePtyId ? String(active.activePtyId) : null,
        ...(command.ackRequired === true ? { ackRequired: true } : {}),
        ...(command.reason ? { reason: command.reason } : {}),
      }),
    );
  }

  private async handleHarnessSpecsSync(
    requestId: string,
    controllerId: string,
    specs: Array<Record<string, unknown>>,
  ): Promise<void> {
    const redis = getRedisClient();
    const writeResult = async (payload: Record<string, unknown>): Promise<void> => {
      await redis.set(
        `harness:specs:${requestId}`,
        JSON.stringify(payload),
        'EX',
        config.harnessSpecsResultTtlSeconds,
      );
    };
    const resolved = await this.controllerSocket(controllerId);
    if (!resolved) {
      await writeResult({ requestId, success: false, count: 0, error: 'Controller unavailable' });
      return;
    }
    if (resolved.controller.type === 'cloud') {
      await writeResult({ requestId, success: false, count: 0, error: 'Cloud controller not synced via standard channel' });
      return;
    }
    this.prunePending();
    this.pendingHarnessSpecs.set(requestId, { controllerId, at: Date.now() });
    const normalizedSpecs = Array.isArray(specs) ? specs : [];
    resolved.socket.emit(
      'harness:specs',
      withTraceMeta({
        requestId,
        harnessTypes: normalizedSpecs.map((spec) => String((spec as { key?: unknown }).key ?? '')),
        specs: normalizedSpecs,
      }),
    );
  }

  async handleAcpSuspendResult(controllerId: string, payload: Record<string, unknown>): Promise<void> {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : '';
    if (!requestId || !sessionId) return;
    const pending = this.pendingAcpSuspend.get(requestId);
    if (
      !pending ||
      pending.at < Date.now() - 90_000 ||
      pending.controllerId !== controllerId ||
      pending.sessionId !== sessionId
    ) {
      this.logger.warn({ controllerId, requestId, sessionId }, 'acp:suspend:result rejected: pending mismatch');
      return;
    }
    this.pendingAcpSuspend.delete(requestId);
    const success = payload.success === true;
    const error = typeof payload.error === 'string' ? payload.error.slice(0, 200) : undefined;
    await getRedisClient().set(
      `acp:suspend:${requestId}`,
      JSON.stringify({ requestId, sessionId, success, ...(error ? { error } : {}) }),
      'EX',
      60,
    );
  }

  async handleCliStartResult(controllerId: string, payload: Record<string, unknown>): Promise<void> {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : '';
    if (!requestId || !sessionId) return;
    const pending = this.pendingCliStart.get(requestId);
    if (
      !pending ||
      pending.at < Date.now() - 90_000 ||
      pending.controllerId !== controllerId ||
      pending.sessionId !== sessionId
    ) {
      this.logger.warn({ controllerId, requestId, sessionId }, 'cli:start:result rejected: pending mismatch');
      return;
    }
    this.pendingCliStart.delete(requestId);
    const rawSuccess = payload.success === true;
    let ptyId = typeof payload.ptyId === 'string' ? payload.ptyId : '';
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const ptyIdValid = Boolean(
      ptyId.startsWith(`${sessionId}:`) &&
      uuidPattern.test(ptyId.slice(sessionId.length + 1)),
    );
    const success = rawSuccess && ptyIdValid;
    const error =
      !rawSuccess
        ? typeof payload.error === 'string' && payload.error
          ? payload.error.slice(0, 200)
          : undefined
        : !ptyIdValid
          ? 'invalid ptyId'
          : undefined;
    if (!ptyIdValid) ptyId = '';
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : undefined;
    await getRedisClient().set(
      `cli:start:${requestId}`,
      JSON.stringify({
        requestId,
        sessionId,
        success,
        ...(ptyId ? { ptyId } : {}),
        ...(cwd ? { cwd } : {}),
        ...(error ? { error } : {}),
      }),
      'EX',
      60,
    );
    if (success) {
      await cliHookStatusService
        .onCliStartSuccess({ sessionId, ptyId, cwd })
        .catch((err) => this.logger.warn({ err, sessionId }, 'cli start success convergence failed'));
    } else {
      await cliHookStatusService
        .onCliStartFailed({ sessionId, error: error ?? 'PTY_CLI_START_FAILED' })
        .catch((err) => this.logger.warn({ err, sessionId }, 'cli start failure convergence failed'));
    }
  }

  async handleCliStopped(controllerId: string, payload: Record<string, unknown>): Promise<void> {
    const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : '';
    if (!sessionId) return;
    const session = (await Session.findById(sessionId).select('controllerId protocolMode').lean()) as
      | { controllerId?: unknown; protocolMode?: unknown }
      | null;
    const pendingStop = this.pendingCliStop.get(sessionId);
    if (
      !pendingStop ||
      pendingStop.at < Date.now() - 90_000 ||
      pendingStop.controllerId !== controllerId ||
      !session ||
      String(session.controllerId ?? '') !== controllerId ||
      session.protocolMode !== 'PTY_CLI'
    ) {
      this.logger.warn({ controllerId, sessionId }, 'cli:stopped rejected: pending/controller mismatch');
      return;
    }
    const payloadRequestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    if (!payloadRequestId || payloadRequestId !== pendingStop.requestId) {
      this.logger.warn({ controllerId, sessionId }, 'cli:stopped rejected: requestId mismatch');
      return;
    }
    const payloadPtyId = typeof payload.ptyId === 'string' && payload.ptyId ? payload.ptyId : null;
    if (pendingStop.ptyId ? payloadPtyId !== pendingStop.ptyId : payloadPtyId !== null) {
      this.logger.warn({ controllerId, sessionId }, 'cli:stopped rejected: pty mismatch/missing');
      return;
    }
    this.pendingCliStop.delete(sessionId);
    const error = typeof payload.error === 'string' && payload.error ? payload.error.slice(0, 200) : undefined;
    await cliHookStatusService
      .onCliStopped({
        sessionId,
        expectedPtyId: pendingStop.ptyId,
        error,
        exitCode: typeof payload.exitCode === 'number' ? payload.exitCode : null,
        signal: typeof payload.signal === 'string' ? payload.signal : null,
      })
      .catch((err) => this.logger.warn({ err, sessionId }, 'cli stopped convergence failed'));
  }

  async handleHarnessSpecsResult(controllerId: string, payload: Record<string, unknown>): Promise<void> {
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
    if (!requestId) return;
    const pending = this.pendingHarnessSpecs.get(requestId);
    if (
      !pending ||
      pending.at < Date.now() - 90_000 ||
      pending.controllerId !== controllerId
    ) {
      this.logger.warn({ controllerId, requestId }, 'harness:specs:result rejected: pending mismatch');
      return;
    }
    this.pendingHarnessSpecs.delete(requestId);
    if (typeof payload.applied !== 'boolean') {
      this.logger.warn({ controllerId, requestId }, 'harness:specs:result missing boolean applied; ignored');
      return;
    }
    const applied = payload.applied;
    const count = typeof payload.count === 'number' && Number.isFinite(payload.count) ? payload.count : 0;
    const result: Record<string, unknown> = {
      requestId,
      success: applied,
      count,
    };
    if (Array.isArray(payload.skipped)) {
      result.skipped = payload.skipped
        .filter((entry) => entry && typeof entry === 'object')
        .map((entry) => ({
          key: String((entry as { key?: unknown }).key ?? ''),
          reason: String((entry as { reason?: unknown }).reason ?? ''),
        }))
        .slice(0, 100);
    }
    if (typeof payload.error === 'string' && payload.error) result.error = payload.error.slice(0, 200);
    await getRedisClient().set(
      `harness:specs:${requestId}`,
      JSON.stringify(result),
      'EX',
      config.harnessSpecsResultTtlSeconds,
    );
    if (applied === true) {
      await acpCapabilityDetector.invalidateCache(controllerId).catch(() => undefined);
    }
  }

  private async handleAcpStop(sessionId: string, reason: string): Promise<void> {
    this.logger.info({ sessionId, reason }, 'stopping ACP session');
    await acpSessionManager.stopSession(sessionId, reason);
  }

  private async handleFsBrowse(requestId: string, controllerId: string, path?: string): Promise<void> {
    await folderBrowserService.browse(requestId, controllerId, path);
  }

  private async handleFsHome(requestId: string, controllerId: string): Promise<void> {
    await folderBrowserService.getHomeDirectory(requestId, controllerId);
  }

  private async handleAcpSetMode(sessionId: string, modeId: string): Promise<void> {
    this.logger.info({ sessionId, modeId }, 'setting mode');
    const result = await acpSessionManager.setMode(sessionId, modeId);
    if (!result) {
      this.logger.error({ sessionId, modeId, op: 'acp:set-mode' }, 'ACP set-mode failed');
    }
  }

  private async handleAcpSetModel(sessionId: string, modelId: string): Promise<void> {
    this.logger.info({ sessionId, modelId }, 'setting model');
    const result = await acpSessionManager.setModel(sessionId, modelId);
    if (!result) {
      this.logger.error({ sessionId, modelId, op: 'acp:set-model' }, 'ACP set-model failed');
    }
  }

  private async handleAcpSetConfigOption(sessionId: string, configId: string, value: string | boolean): Promise<void> {
    // 敏感配置值不入日志（B4）：只记类型与长度（参照 harness-login-manager 的 urlLength 口径），
    // 不论 configId 是否在敏感名单内都不得打印配置值明文。
    this.logger.info(
      {
        sessionId,
        configId,
        valueType: typeof value,
        valueLength: typeof value === 'string' ? value.length : String(value).length,
      },
      'setting config option',
    );
    const result = await acpSessionManager.setConfigOption(sessionId, configId, value);
    if (!result) {
      this.logger.error({ sessionId, configId, op: 'acp:set-config-option' }, 'ACP set-config-option failed');
    }
  }

  private async handleGitCheck(requestId: string, controllerId: string, path: string): Promise<void> {
    await gitBrowserService.check(requestId, controllerId, path);
  }

  private async handleGitInit(requestId: string, controllerId: string, path: string): Promise<void> {
    await gitBrowserService.init(requestId, controllerId, path);
  }

  private async handleAcpCapabilityQuery(requestId: string, controllerId: string): Promise<void> {
    if (!this.io) return;

    const controller = await Controller.findById(controllerId).lean();
    if (!controller) {
      this.logger.error({ controllerId, requestId, op: 'acp:capability:query' }, 'controller not found');
      const redis = getRedisClient();
      await redis.set(`acp:capability:query:${requestId}`, JSON.stringify({ success: false, error: 'Controller not found' }), 'EX', 60);
      return;
    }

    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) {
      this.logger.error({ controllerId, requestId, op: 'acp:capability:query' }, 'controller offline');
      const redis = getRedisClient();
      await redis.set(`acp:capability:query:${requestId}`, JSON.stringify({ success: false, error: 'Controller offline' }), 'EX', 60);
      return;
    }

    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      this.logger.error({ controllerId, requestId, op: 'acp:capability:query' }, 'socket not found');
      const redis = getRedisClient();
      await redis.set(`acp:capability:query:${requestId}`, JSON.stringify({ success: false, error: 'Socket not found' }), 'EX', 60);
      return;
    }

    // 主动探测能力并回写缓存
    const servers = await acpCapabilityDetector.detectCapabilities(socket, controllerId);
    const redis = getRedisClient();
    await redis.set(`acp:capability:query:${requestId}`, JSON.stringify({ success: true, servers }), 'EX', 60);
    this.logger.info({ controllerId, requestId, count: servers.length }, 'capability query completed');
  }

  private async handleAcpListSessions(requestId: string, controllerId: string, cwd: string, serverType: string = 'opencode', cursor?: string): Promise<void> {
    if (!this.io) return;

    const controller = await Controller.findById(controllerId).lean();
    if (!controller) {
      this.logger.error({ controllerId, requestId, op: 'acp:list-sessions' }, 'controller not found');
      return;
    }

    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) {
      this.logger.error({ controllerId, requestId, op: 'acp:list-sessions' }, 'controller offline');
      return;
    }

    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      this.logger.error({ controllerId, requestId, op: 'acp:list-sessions' }, 'socket not found');
      return;
    }

    const result = await acpSessionSyncService.listSessions(socket, serverType, cwd, cursor);
    await acpSessionSyncService.cacheListResult(requestId, result);
  }

  private async handleAcpLoadSession(requestId: string, controllerId: string, sessionId: string, cwd: string, serverType: string = 'opencode', platformSessionId?: string): Promise<void> {
    if (!this.io) return;

    const controller = await Controller.findById(controllerId).lean();
    if (!controller) {
      this.logger.error({ controllerId, requestId, sessionId, op: 'acp:load-session' }, 'controller not found');
      return;
    }

    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) {
      this.logger.error({ controllerId, requestId, sessionId, op: 'acp:load-session' }, 'controller offline');
      return;
    }

    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      this.logger.error({ controllerId, requestId, sessionId, op: 'acp:load-session' }, 'socket not found');
      return;
    }

    const result = await acpSessionSyncService.loadSession(
      socket,
      serverType,
      sessionId,
      cwd,
      platformSessionId,
      controllerId,
    );
    await acpSessionSyncService.cacheLoadResult(requestId, result);
  }

  private async handleAcpDeleteHistorySession(requestId: string, controllerId: string, sessionId: string, externalSessionId: string, cwd: string, serverType: string = 'opencode'): Promise<void> {
    if (!this.io) return;

    const controller = await Controller.findById(controllerId).lean();
    if (!controller) {
      this.logger.error({ controllerId, requestId, sessionId, op: 'acp:delete-history-session' }, 'controller not found');
      await acpSessionSyncService.cacheDeleteResult(requestId, { success: false, supported: false, error: 'Controller not found' });
      return;
    }

    const keyId = controller.keyId.toString();
    const socketId = await sessionService.getSocketId(keyId);
    if (!socketId) {
      this.logger.error({ controllerId, requestId, sessionId, op: 'acp:delete-history-session' }, 'controller offline');
      await acpSessionSyncService.cacheDeleteResult(requestId, { success: false, supported: false, error: 'Controller offline' });
      return;
    }

    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      this.logger.error({ controllerId, requestId, sessionId, op: 'acp:delete-history-session' }, 'socket not found');
      await acpSessionSyncService.cacheDeleteResult(requestId, { success: false, supported: false, error: 'Controller socket not found' });
      return;
    }

    const result = await acpSessionSyncService.deleteHistorySession(socket, serverType, sessionId, externalSessionId, cwd);
    await acpSessionSyncService.cacheDeleteResult(requestId, result);
  }
}

export const sessionCommandService = new SessionCommandService();
