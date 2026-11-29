import { Server as SocketIOServer, Socket } from 'socket.io';
import { Controller } from '../models/controller.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { withTraceMeta } from '../middleware/trace-meta.js';
import { logger as rootLogger, type ObservationLogger } from '../observability/logger.js';
import { extractTraceparent, withSpan } from '../observability/trace.js';
import { sessionService } from './session.js';
import { harnessLoginRegistry, type HarnessLoginRegistry } from './harness-login-registry.js';

/** 上行 `harness:login:required`（controller payload 不可信，逐字段校验）。 */
export interface HarnessLoginRequiredData {
  requestId: string;
  serverType: string;
  trigger: string;
  url: string;
  userCode: string;
  expiresInSeconds?: number;
  account?: string;
}

export interface HarnessLoginSucceededData {
  requestId: string;
  account?: string;
}

export type HarnessLoginFailedReason = 'cancelled' | 'timeout' | 'error';

export interface HarnessLoginFailedData {
  requestId: string;
  reason: HarnessLoginFailedReason;
  error?: string;
}

export interface HarnessLoginCancelData {
  requestId: string;
}

/** 设置项主动发起的 Harness 命令（Server → Controller，agent-api 发布到专用 Redis 频道）。 */
export interface HarnessCommandData {
  requestId: string;
  controllerId: string;
  serverType: string;
}

interface PendingLogin {
  requestId: string;
  socketId: string;
  controllerId: string;
  userId: string;
  serverType: string;
  deadlineMs: number;
}

/** 设置源登录请求（无 required 直接成功/失败时仍需 publish resolved 释放单飞行与 SSE）。 */
interface SettingsLoginRequest {
  requestId: string;
  socketId: string;
  controllerId: string;
  userId: string;
}

const REQUIRED_CHANNEL = 'harness:login:required';
const RESOLVED_CHANNEL = 'harness:login:resolved';
const CANCEL_CHANNEL = 'harness:login:cancel';
/** 设置项主动发起的三个下行命令频道（与 cancel 并列不复用，D2）。 */
const LOGIN_START_CHANNEL = 'harness:login:start';
const LOGOUT_COMMAND_CHANNEL = 'harness:logout';
const LOGIN_STATUS_CHANNEL = 'harness:login:status';
/** 结果键 TTL（对齐 `acp:authenticate:{requestId}` 先例，覆盖发起方 60s 轮询窗口）。 */
export const HARNESS_RESULT_TTL_SECONDS = 120;
/** 中继失败错误文案单一来源（agent-api GraphQL 逐字透传）。 */
export const HARNESS_CONTROLLER_OFFLINE_ERROR = 'controller offline';

const KIMI_SERVER_TYPE = 'kimi_code';
const TRIGGERS = new Set(['probe-options', 'acp:start', 'acp:resume', 'settings']);
const FAILED_REASONS = new Set<HarnessLoginFailedReason>(['cancelled', 'timeout', 'error']);

const REQUEST_ID_MAX_LENGTH = 200;
const URL_MAX_LENGTH = 2048;
const USER_CODE_MAX_LENGTH = 64;
const ACCOUNT_MAX_LENGTH = 200;
const ERROR_MAX_LENGTH = 200;

const EXPIRES_MIN_SECONDS = 60;
const EXPIRES_MAX_SECONDS = 3600;
const EXPIRES_DEFAULT_SECONDS = 1800;

/** 登录等待上限（与设备码有效期一致 30 分钟），env `KIMI_LOGIN_WAIT_MS` 可覆盖。 */
export function resolveLoginWaitMs(): number {
  const raw = Number(process.env.KIMI_LOGIN_WAIT_MS);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return 1_800_000;
}

/** 绝对上限兜底：登录等待上限 + 60s，防注册表泄漏导致探测/启动永久挂起。 */
const LOGIN_DEADLINE_GRACE_MS = 60_000;

export interface HarnessLoginManagerOptions {
  registry?: HarnessLoginRegistry;
  loginWaitMs?: number;
  now?: () => number;
  logger?: ObservationLogger;
}

/**
 * harness 登录事件透传：
 * 入站校验（controller payload 不可信）→ Redis publish（归属由 socket.data 注入）
 * → 进程内注册表（供 30s 超时守卫查询）→ 订阅 `harness:login:cancel` 定向下发
 * → socket 断开收敛（发布 failed + 清注册表）。
 */
export class HarnessLoginManager {
  private pendingRequests = new Map<string, PendingLogin>();
  private readonly settingsRequests = new Map<string, SettingsLoginRequest>();
  private io: SocketIOServer | null = null;
  private subscriber: ReturnType<typeof getRedisClient> | null = null;
  private readonly registry: HarnessLoginRegistry;
  private readonly loginWaitMs: number;
  private readonly now: () => number;
  private readonly logger: ObservationLogger;

  constructor(options: HarnessLoginManagerOptions = {}) {
    this.registry = options.registry ?? harnessLoginRegistry;
    this.loginWaitMs = options.loginWaitMs ?? resolveLoginWaitMs();
    this.now = options.now ?? Date.now;
    this.logger = options.logger ?? rootLogger.child({ component: 'harness-login-manager' });
  }

  start(io: SocketIOServer): void {
    this.io = io;
    this.subscribeToCancels();
  }

  private subscribeToCancels(): void {
    const redis = getRedisClient();
    this.subscriber = redis.duplicate();

    this.subscriber.subscribe(
      CANCEL_CHANNEL,
      LOGIN_START_CHANNEL,
      LOGOUT_COMMAND_CHANNEL,
      LOGIN_STATUS_CHANNEL,
      (err) => {
        if (err) {
          this.logger.error({ err, channel: CANCEL_CHANNEL }, 'failed to subscribe to channel');
        }
      },
    );

    this.subscriber.on('message', (channel: string, message: string) => {
      if (
        channel !== CANCEL_CHANNEL
        && channel !== LOGIN_START_CHANNEL
        && channel !== LOGOUT_COMMAND_CHANNEL
        && channel !== LOGIN_STATUS_CHANNEL
      ) {
        return;
      }
      try {
        const data = JSON.parse(message) as (HarnessLoginCancelData & HarnessCommandData) & {
          _meta?: { traceparent?: string };
        };
        const parent = extractTraceparent(data._meta);
        void withSpan(
          `${channel} handle`,
          { 'messaging.system': 'redis', 'messaging.destination.name': channel, requestId: data.requestId },
          () => this.handleCommand(channel, data),
          { parent },
        );
      } catch (err) {
        this.logger.error({ err, channel }, 'error handling harness login command');
      }
    });
  }

  private async handleCommand(
    channel: string,
    data: HarnessLoginCancelData & HarnessCommandData,
  ): Promise<void> {
    if (channel === CANCEL_CHANNEL) {
      this.handleCancel(data);
      return;
    }
    const requestId = typeof data.requestId === 'string' ? data.requestId : '';
    const controllerId = typeof data.controllerId === 'string' ? data.controllerId : '';
    const serverType = typeof data.serverType === 'string' ? data.serverType : '';
    if (requestId.length === 0 || requestId.length > REQUEST_ID_MAX_LENGTH
      || controllerId.length === 0 || serverType !== KIMI_SERVER_TYPE) {
      this.logger.warn({ channel, requestId, controllerId, serverType }, 'dropped invalid harness command');
      return;
    }

    if (channel === LOGIN_START_CHANNEL) {
      await this.handleLoginStart({ requestId, controllerId, serverType });
      return;
    }
    if (channel === LOGOUT_COMMAND_CHANNEL) {
      await this.handleLogoutCommand({ requestId, controllerId, serverType });
      return;
    }
    await this.handleLoginStatus({ requestId, controllerId, serverType });
  }

  /** 设置项「立即登录」：下发 `harness:login:start` 并写 ack 结果键（终态复写同键）。 */
  async handleLoginStart(data: HarnessCommandData): Promise<void> {
    const emitted = await this.forwardToController(LOGIN_START_CHANNEL, data, {
      requestId: data.requestId,
      serverType: data.serverType,
    });
    if (emitted) {
      await this.writeResultKey(`harness:login:${data.requestId}`, { dispatched: true });
    } else {
      await this.writeResultKey(`harness:login:${data.requestId}`, {
        success: false,
        error: HARNESS_CONTROLLER_OFFLINE_ERROR,
      });
    }
  }

  /** 设置项「登出」：下发 `harness:logout`，结果由上行 `harness:logout:result` 写回。 */
  async handleLogoutCommand(data: HarnessCommandData): Promise<void> {
    const emitted = await this.forwardToController('harness:logout', data, {
      requestId: data.requestId,
      serverType: data.serverType,
    });
    if (!emitted) {
      await this.writeResultKey(`harness:logout:${data.requestId}`, {
        success: false,
        error: HARNESS_CONTROLLER_OFFLINE_ERROR,
      });
    }
  }

  /** 设置项登录态探测：下发 `harness:login:status`，结果由上行 `harness:login:status:result` 写回。 */
  async handleLoginStatus(data: HarnessCommandData): Promise<void> {
    const emitted = await this.forwardToController('harness:login:status', data, {
      requestId: data.requestId,
      serverType: data.serverType,
    });
    if (!emitted) {
      await this.writeResultKey(`harness:login:status:${data.requestId}`, {
        success: false,
        status: 'unknown',
        error: HARNESS_CONTROLLER_OFFLINE_ERROR,
      });
    }
  }

  /** Controller → socket 定向 emit；控制器/socket 缺失返回 false（调用方写失败结果键，不悬挂）。 */
  private async forwardToController(
    event: string,
    data: HarnessCommandData,
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    if (!this.io) return false;
    const controller = await Controller.findById(data.controllerId).lean();
    if (!controller) {
      this.logger.warn({ controllerId: data.controllerId, event }, 'controller not found (harness command dropped)');
      return false;
    }
    const socketId = await sessionService.getSocketId(controller.keyId.toString());
    if (!socketId) {
      this.logger.warn({ controllerId: data.controllerId, event }, 'controller offline (harness command dropped)');
      return false;
    }
    const socket = this.io.sockets.sockets.get(socketId);
    if (!socket) {
      this.logger.warn({ controllerId: data.controllerId, socketId, event }, 'controller socket not found');
      return false;
    }
    socket.emit(event, withTraceMeta(payload));
    // 设置源登录：记录归属，保证「无 required 直接成功/失败」也能 publish resolved（D3/返工 4）
    if (event === LOGIN_START_CHANNEL) {
      const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
      const userId = typeof socket.data.userId === 'string' ? socket.data.userId : '';
      if (requestId && userId) {
        this.settingsRequests.set(requestId, {
          requestId,
          socketId: socket.id,
          controllerId: data.controllerId,
          userId,
        });
      }
    }
    return true;
  }

  private async writeResultKey(key: string, payload: Record<string, unknown>): Promise<void> {
    const redis = getRedisClient();
    await redis.set(key, JSON.stringify(payload), 'EX', HARNESS_RESULT_TTL_SECONDS);
  }

  /** 上行 `harness:logout:result` → 结果键。 */
  async handleLogoutResult(payload: { requestId?: string; success?: boolean; error?: string }): Promise<void> {
    const requestId = typeof payload?.requestId === 'string' ? payload.requestId : '';
    if (requestId.length === 0) {
      this.logger.warn('dropped logout result without requestId');
      return;
    }
    const error = typeof payload.error === 'string' ? payload.error.slice(0, ERROR_MAX_LENGTH) : undefined;
    await this.writeResultKey(`harness:logout:${requestId}`, {
      success: payload.success === true,
      ...(error ? { error } : {}),
    });
  }

  /** 上行 `harness:login:status:result` → 结果键（契约外取值按 unknown）。 */
  async handleLoginStatusResult(payload: { requestId?: string; status?: string }): Promise<void> {
    const requestId = typeof payload?.requestId === 'string' ? payload.requestId : '';
    if (requestId.length === 0) {
      this.logger.warn('dropped login status result without requestId');
      return;
    }
    const status = payload.status === 'logged_in' || payload.status === 'logged_out'
      ? payload.status
      : 'unknown';
    await this.writeResultKey(`harness:login:status:${requestId}`, { success: true, status });
  }

  async handleLoginRequired(socket: Socket, data: HarnessLoginRequiredData): Promise<void> {
    if (!data || typeof data !== 'object') {
      this.logger.warn('dropped required event with invalid payload');
      return;
    }

    const { requestId, serverType, trigger, url, userCode } = data;
    const expiresInSeconds = data.expiresInSeconds == null ? EXPIRES_DEFAULT_SECONDS : data.expiresInSeconds;
    const validExpires = Number.isInteger(expiresInSeconds)
      && (expiresInSeconds as number) >= EXPIRES_MIN_SECONDS
      && (expiresInSeconds as number) <= EXPIRES_MAX_SECONDS;
    const validAccount = data.account == null
      || (typeof data.account === 'string' && data.account.length <= ACCOUNT_MAX_LENGTH);

    if (
      typeof requestId !== 'string' || requestId.length === 0 || requestId.length > REQUEST_ID_MAX_LENGTH
      || serverType !== KIMI_SERVER_TYPE
      || typeof trigger !== 'string' || !TRIGGERS.has(trigger)
      || typeof url !== 'string' || url.length === 0 || url.length > URL_MAX_LENGTH || !/^https?:\/\//i.test(url)
      || typeof userCode !== 'string' || userCode.length === 0 || userCode.length > USER_CODE_MAX_LENGTH
      || !validExpires || !validAccount
    ) {
      this.logger.warn(
        {
          requestId,
          serverType,
          trigger,
          urlLength: typeof url === 'string' ? url.length : -1,
        },
        'dropped invalid required event',
      );
      return;
    }

    const controllerId = socket.data.controllerId;
    const userId = socket.data.userId;
    if (typeof controllerId !== 'string' || controllerId.length === 0
      || typeof userId !== 'string' || userId.length === 0) {
      this.logger.warn('dropped required event without socket identity');
      return;
    }

    // 同一 controller 已有一条进行中登录：agent-gear single-flight 下不应出现，
    // 防御旧版/异常（不重复建待办、不重复推送）。
    const existing = this.registry.pendingFor(controllerId);
    if (existing) {
      if (existing.requestId !== requestId) {
        this.logger.warn(
          {
            controllerId,
            pendingRequestId: existing.requestId,
            incomingRequestId: requestId,
          },
          'ignored duplicated required for controller',
        );
      }
      return;
    }

    const deadlineMs = this.now() + this.loginWaitMs + LOGIN_DEADLINE_GRACE_MS;
    this.pendingRequests.set(requestId, {
      requestId,
      socketId: socket.id,
      controllerId,
      userId,
      serverType,
      deadlineMs,
    });
    this.registry.mark(controllerId, requestId, deadlineMs);

    await publish(REQUIRED_CHANNEL, {
      requestId,
      controllerId,
      userId,
      serverType,
      trigger,
      url,
      userCode,
      expiresInSeconds,
      receivedAt: new Date(this.now()).toISOString(),
    });
  }

  async handleLoginSucceeded(socket: Socket, data: HarnessLoginSucceededData): Promise<void> {
    const requestId = typeof data?.requestId === 'string' ? data.requestId : '';
    const account = typeof data?.account === 'string' ? data.account.slice(0, ACCOUNT_MAX_LENGTH) : undefined;
    // 设置项主动发起（origin='settings'）的终态结果键：与 ack `{dispatched:true}` 同键复写（D3）。
    if (requestId) {
      await this.writeResultKey(`harness:login:${requestId}`, {
        success: true,
        status: 'succeeded',
        ...(account ? { account } : {}),
      });
    }
    const pending = this.takePending(socket, requestId, 'succeeded');
    const settings = this.takeSettingsRequest(requestId);

    if (pending) {
      // 探测失败会写 60s 空结果缓存，不失效会导致「登录后仍拿不到模型」。
      const redis = getRedisClient();
      const key = `acp:options:${pending.controllerId}:${KIMI_SERVER_TYPE}`;
      await redis.del(key);

      await publish(RESOLVED_CHANNEL, {
        requestId: pending.requestId,
        controllerId: pending.controllerId,
        userId: pending.userId,
        result: 'succeeded',
        ...(account ? { account } : {}),
      });
      return;
    }

    // 设置源无 required（已登录快速路径）：按命令归属发布 resolved，释放发起方单飞行与 SSE
    if (settings) {
      await this.invalidateOptions(settings.controllerId);
      await publish(RESOLVED_CHANNEL, {
        requestId: settings.requestId,
        controllerId: settings.controllerId,
        userId: settings.userId,
        result: 'succeeded',
        ...(account ? { account } : {}),
      });
    }
  }

  async handleLoginFailed(socket: Socket, data: HarnessLoginFailedData): Promise<void> {
    const requestId = typeof data?.requestId === 'string' ? data.requestId : '';
    const reason = data?.reason;
    if (!FAILED_REASONS.has(reason)) {
      this.logger.warn({ reason }, 'dropped failed event with unknown reason');
      return;
    }

    const pending = this.takePending(socket, requestId, 'failed');
    const settings = this.takeSettingsRequest(requestId);
    const error = typeof data.error === 'string' ? data.error.slice(0, ERROR_MAX_LENGTH) : undefined;
    const result = reason === 'cancelled' ? 'cancelled' : reason === 'timeout' ? 'expired' : 'failed';
    // 设置项主动发起的终态结果键（reason 映射与 resolved 事件一致）。
    if (requestId) {
      await this.writeResultKey(`harness:login:${requestId}`, {
        success: false,
        status: reason === 'cancelled' ? 'cancelled' : reason === 'timeout' ? 'expired' : 'failed',
        ...(error ? { error } : {}),
      });
    }
    if (pending) {
      await publish(RESOLVED_CHANNEL, {
        requestId: pending.requestId,
        controllerId: pending.controllerId,
        userId: pending.userId,
        result,
        ...(error ? { error } : {}),
      });
      return;
    }

    // 设置源无 required（如启动失败/取消）：按命令归属发布 resolved，释放发起方单飞行与 SSE
    if (settings) {
      await publish(RESOLVED_CHANNEL, {
        requestId: settings.requestId,
        controllerId: settings.controllerId,
        userId: settings.userId,
        result,
        ...(error ? { error } : {}),
      });
    }
  }

  private takeSettingsRequest(requestId: string): SettingsLoginRequest | null {
    if (!requestId) return null;
    const entry = this.settingsRequests.get(requestId);
    if (!entry) return null;
    this.settingsRequests.delete(requestId);
    return entry;
  }

  private async invalidateOptions(controllerId: string): Promise<void> {
    // 探测失败会写 60s 空结果缓存，不失效会导致「登录后仍拿不到模型」。
    const redis = getRedisClient();
    await redis.del(`acp:options:${controllerId}:${KIMI_SERVER_TYPE}`);
  }

  /** 从 pending/注册表移除并返回；归属不符或未命中时告警并返回 null。 */
  private takePending(socket: Socket, requestId: string, phase: string): PendingLogin | null {
    const pending = requestId ? this.pendingRequests.get(requestId) : undefined;
    if (!pending) {
      this.logger.warn({ phase, requestId }, 'dropped event for unknown requestId');
      return null;
    }
    // 先校验归属再清理：非属主 socket 携带他人 requestId 不得清掉进行中的登录与超时守卫。
    if (pending.socketId !== socket.id) {
      this.logger.warn(
        { phase, expectedSocketId: pending.socketId, actualSocketId: socket.id },
        'event from non-owner socket',
      );
      return null;
    }
    this.pendingRequests.delete(pending.requestId);
    this.registry.clear(pending.controllerId);
    return pending;
  }

  /** `harness:login:cancel`（agent-api → controller-api）：按 requestId 定向 emit 到发起 socket。 */
  handleCancel(data: HarnessLoginCancelData): void {
    const requestId = typeof data?.requestId === 'string' ? data.requestId : '';
    const pending = requestId ? this.pendingRequests.get(requestId) : undefined;
    if (!pending) {
      // 设置源无待办：按命令归属定向 emit（请求表在终态事件到达时清理）
      const settings = requestId ? this.settingsRequests.get(requestId) : undefined;
      if (!settings) {
        this.logger.warn({ requestId }, 'cancel for unknown requestId (dropped)');
        return;
      }
      const target = this.io?.sockets.sockets.get(settings.socketId);
      if (!target) {
        this.logger.warn({ socketId: settings.socketId, requestId }, 'cancel target socket not connected (dropped)');
        return;
      }
      target.emit(CANCEL_CHANNEL, withTraceMeta({ requestId: settings.requestId }));
      return;
    }

    const socket = this.io?.sockets.sockets.get(pending.socketId);
    if (!socket) {
      this.logger.warn({ socketId: pending.socketId, requestId }, 'cancel target socket not connected (dropped)');
      return;
    }
    socket.emit(CANCEL_CHANNEL, withTraceMeta({ requestId: pending.requestId }));
  }

  /** controller 断线收敛：发布 resolved(failed) 并清注册表，挂起动作由超时守卫的绝对上限结算。 */
  clearForSocket(socketId: string): void {
    // 设备码产生后同一 requestId 同时存在于两张表：pending 优先，settings 侧去重避免重复 publish
    const resolved = new Set<string>();
    for (const [requestId, pending] of this.pendingRequests) {
      if (pending.socketId !== socketId) continue;
      resolved.add(requestId);
    }
    for (const [requestId, settings] of this.settingsRequests) {
      if (settings.socketId !== socketId) continue;
      this.settingsRequests.delete(requestId);
      if (resolved.has(requestId)) continue;
      resolved.add(requestId);
      void Promise.resolve()
        .then(() => publish(RESOLVED_CHANNEL, {
          requestId: settings.requestId,
          controllerId: settings.controllerId,
          userId: settings.userId,
          result: 'failed',
          error: 'controller disconnected',
        }))
        .catch((err: unknown) => {
          this.logger.error({ err, requestId }, 'failed to publish harness login resolved (settings disconnect)');
        });
    }
    for (const [requestId, pending] of this.pendingRequests) {
      if (pending.socketId !== socketId) continue;
      this.pendingRequests.delete(requestId);
      this.registry.clear(pending.controllerId);
      void Promise.resolve()
        .then(() => publish(RESOLVED_CHANNEL, {
          requestId: pending.requestId,
          controllerId: pending.controllerId,
          userId: pending.userId,
          result: 'failed',
          error: 'controller disconnected',
        }))
        .catch((err: unknown) => {
          this.logger.error({ err, requestId }, 'failed to publish harness login resolved (disconnect)');
        });
    }
  }

  getPendingCount(): number {
    return this.pendingRequests.size;
  }

  stop(): void {
    if (this.subscriber) {
      this.subscriber.disconnect();
      this.subscriber = null;
    }
    this.pendingRequests.clear();
  }
}

export const harnessLoginManager = new HarnessLoginManager();
