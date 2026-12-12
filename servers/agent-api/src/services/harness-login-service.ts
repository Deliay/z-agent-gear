import { randomUUID } from 'node:crypto';
import { GraphQLError } from 'graphql';
import { Controller } from '../models/controller.js';
import { CloudHost } from '../models/cloud-host.js';
import { harnessKeysFromLegacyTypes } from '../models/harness-keys.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { actorFilter } from './workspace-context.js';
import { compareVersions } from './version.js';

/** 设置项主动发起 Harness 登录所需的最小 agent-gear 版本（D8）。 */
export const HARNESS_MIN_AGENT_GEAR_VERSION = '2.26.0';

/** 发起回执轮询，500ms × 10 = 5s（D3：mutation 不长轮询登录终态）。 */
export const HARNESS_LOGIN_ACK_POLL_ATTEMPTS = 10;
export const HARNESS_LOGIN_POLL_INTERVAL_MS = 500;
export const HARNESS_LOGOUT_POLL_ATTEMPTS = 120;
export const HARNESS_STATUS_POLL_ATTEMPTS = 12;

/** 错误文案单一来源（跨层逐字断言）。 */
export const HARNESS_CONTROLLER_NOT_FOUND_ERROR = 'controller not found';
export const HARNESS_CONTROLLER_OFFLINE_ERROR = 'controller offline';
export const HARNESS_LOGIN_IN_PROGRESS_ERROR = 'login already in progress';
export const HARNESS_VERSION_TOO_OLD_ERROR = 'controller agent-gear version too old';
export const HARNESS_LOGIN_TIMEOUT_ERROR = 'harness login timed out';
export const HARNESS_LOGIN_FAILED_ERROR = 'harness login failed';
export const HARNESS_LOGIN_CANCELLED_ERROR = 'harness login cancelled';
export const HARNESS_LOGIN_EXPIRED_ERROR = 'harness login expired';
export const HARNESS_LOGOUT_TIMEOUT_ERROR = 'harness logout timed out';

export type HarnessLoginStatusValue = 'LOGGED_IN' | 'LOGGED_OUT' | 'UNKNOWN';

/** 设置源登录的归属键（requestId → userId/controllerId），供无待办时的取消与上报归属校验。 */
export const HARNESS_LOGIN_OWNER_KEY_PREFIX = 'harness:login:owner:';
/** 归属键 TTL（登录最长 30 分钟 + 余量）。 */
export const HARNESS_LOGIN_OWNER_TTL_SECONDS = 1860;

export interface HarnessCommandInput {
  userId: string;
  controllerId: string;
  serverType: string;
}

export interface StartHarnessLoginResult {
  requestId: string;
  dispatched: boolean;
}

export const KIMI_SERVER_TYPE = 'kimi_code';

/** 单飞行记录：同一控制器在一次登录生命周期内只允许一个 requestId。 */
interface InFlightLogin {
  requestId: string;
  startedAt: number;
}

type PollOutcome<T> = { kind: 'result'; result: T } | { kind: 'timeout' } | { kind: 'invalid' };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const logger = rootLogger.child({ component: 'harness-login-service' });

export interface HarnessLoginServiceOptions {
  /** 轮询间隔（缺省 500ms；测试注入 1ms）。 */
  pollIntervalMs?: number;
  ackAttempts?: number;
  logoutAttempts?: number;
  statusAttempts?: number;
}

/**
 * Harness 登录域服务（设置项主动发起的唯一读写口，计划 Phase 3）：
 *
 * - `start`：校验控制器归属/在线/版本 → 发布 `harness:login:start` → 轮询 ack 结果键（500ms × 10）；
 * - `logout`：发布 `harness:logout` → 轮询结果键（500ms × 120）；
 * - `status`：发布 `harness:login:status` → 轮询结果键（500ms × 12）；
 * - 设置页聚合：`resolveSettingsStatus` 选取在线控制器探测，任一失败 degrade `UNKNOWN`（D9）。
 */
export class HarnessLoginService {
  private readonly inFlight = new Map<string, InFlightLogin>();
  private readonly requestControllers = new Map<string, string>();
  private readonly pollIntervalMs: number;
  private readonly ackAttempts: number;
  private readonly logoutAttempts: number;
  private readonly statusAttempts: number;

  constructor(options: HarnessLoginServiceOptions = {}) {
    this.pollIntervalMs = options.pollIntervalMs ?? HARNESS_LOGIN_POLL_INTERVAL_MS;
    this.ackAttempts = options.ackAttempts ?? HARNESS_LOGIN_ACK_POLL_ATTEMPTS;
    this.logoutAttempts = options.logoutAttempts ?? HARNESS_LOGOUT_POLL_ATTEMPTS;
    this.statusAttempts = options.statusAttempts ?? HARNESS_STATUS_POLL_ATTEMPTS;
  }

  async start(input: HarnessCommandInput): Promise<StartHarnessLoginResult> {
    this.assertServerType(input.serverType);
    const controller = await this.assertController(input.userId, input.controllerId);
    this.assertOnlineAndVersion(controller);
    this.assertNoInFlight(input.controllerId);

    const requestId = randomUUID();
    this.inFlight.set(input.controllerId, { requestId, startedAt: Date.now() });
    this.requestControllers.set(requestId, input.controllerId);

    try {
      // 先写归属键再下发命令，消除「required SSE 已弹窗但 owner 键未写」时取消落空的窗口（返工七轮非阻断项）
      await this.rememberOwner(requestId, input);
      await publish('harness:login:start', {
        requestId,
        controllerId: input.controllerId,
        serverType: input.serverType,
      });
    } catch (error) {
      this.clearInFlight(requestId);
      throw error;
    }

    const outcome = await this.poll<{
      dispatched?: boolean;
      success?: boolean;
      status?: string;
      error?: string;
    }>(
      `harness:login:${requestId}`,
      this.ackAttempts,
    );
    if (outcome.kind === 'timeout') {
      this.clearInFlight(requestId);
      throw new GraphQLError(HARNESS_LOGIN_TIMEOUT_ERROR);
    }
    if (outcome.kind === 'invalid') {
      this.clearInFlight(requestId);
      throw new GraphQLError(HARNESS_LOGIN_TIMEOUT_ERROR);
    }
    if (outcome.result.success === false && outcome.result.dispatched !== true) {
      this.clearInFlight(requestId);
      throw new GraphQLError(outcome.result.error || mapLoginFailure(outcome.result.status));
    }
    return { requestId, dispatched: true };
  }

  async logout(input: HarnessCommandInput): Promise<{ requestId: string; success: boolean }> {
    this.assertServerType(input.serverType);
    const controller = await this.assertController(input.userId, input.controllerId);
    this.assertOnlineAndVersion(controller);

    const requestId = randomUUID();
    await publish('harness:logout', {
      requestId,
      controllerId: input.controllerId,
      serverType: input.serverType,
    });

    const outcome = await this.poll<{ success?: boolean; error?: string }>(
      `harness:logout:${requestId}`,
      this.logoutAttempts,
    );
    if (outcome.kind === 'timeout' || outcome.kind === 'invalid') {
      throw new GraphQLError(HARNESS_LOGOUT_TIMEOUT_ERROR);
    }
    if (outcome.result.success !== true) {
      throw new GraphQLError(outcome.result.error || HARNESS_LOGOUT_TIMEOUT_ERROR);
    }
    return { requestId, success: true };
  }

  /** 登录态探测：控制器离线/版本过旧抛错（调用方按场景决定是否 degrade）。 */
  async status(input: HarnessCommandInput): Promise<HarnessLoginStatusValue> {
    this.assertServerType(input.serverType);
    const controller = await this.assertController(input.userId, input.controllerId);
    this.assertOnlineAndVersion(controller);

    const requestId = randomUUID();
    await publish('harness:login:status', {
      requestId,
      controllerId: input.controllerId,
      serverType: input.serverType,
    });

    const outcome = await this.poll<{ success?: boolean; status?: string; error?: string }>(
      `harness:login:status:${requestId}`,
      this.statusAttempts,
    );
    if (outcome.kind !== 'result') return 'UNKNOWN';
    return mapStatus(outcome.result.status);
  }

  /**
   * 设置页聚合分支：选取当前用户首个在线控制器（云电脑需 harnessTypes 含 kimi_code）探测；
   * 无候选 / 任一失败统一 degrade `UNKNOWN`（D9，不误报）。
   */
  async resolveSettingsStatus(userId: string): Promise<HarnessLoginStatusValue> {
    try {
      const controllerId = await this.findStatusCandidate(userId);
      if (!controllerId) return 'UNKNOWN';
      return await this.status({ userId, controllerId, serverType: KIMI_SERVER_TYPE });
    } catch (error) {
      logger.warn({ err: error }, 'settings harness login status degraded to UNKNOWN');
      return 'UNKNOWN';
    }
  }

  /** 终止登录（成功/失败/取消）后释放单飞行；由 harness-login-subscriber 调用。 */
  markResolved(requestId: string): void {
    this.clearInFlight(requestId);
    void this.forgetOwner(requestId);
  }

  /**
   * 设置源登录取消（无待办场景，D10）：归属校验通过后发布 `harness:login:cancel`。
   * 返回 false 表示 requestId 不存在或不属于该用户（调用方按未命中处理，不泄露存在性）。
   */
  async cancelOwnedByUser(userId: string, requestId: string): Promise<boolean> {
    const owner = await this.readOwner(requestId);
    if (!owner || owner.userId !== userId) return false;
    await publish('harness:login:cancel', { requestId });
    await this.forgetOwner(requestId);
    return true;
  }

  private async rememberOwner(requestId: string, input: HarnessCommandInput): Promise<void> {
    try {
      const redis = getRedisClient();
      await redis.set(
        `${HARNESS_LOGIN_OWNER_KEY_PREFIX}${requestId}`,
        JSON.stringify({ userId: input.userId, controllerId: input.controllerId, serverType: input.serverType }),
        'EX',
        HARNESS_LOGIN_OWNER_TTL_SECONDS,
      );
    } catch (error) {
      // 归属键仅服务取消路径；写入失败不阻断登录发起
      logger.warn({ err: error, requestId }, 'failed to record harness login owner');
    }
  }

  private async readOwner(requestId: string): Promise<{ userId: string } | null> {
    try {
      const redis = getRedisClient();
      const raw = await redis.get(`${HARNESS_LOGIN_OWNER_KEY_PREFIX}${requestId}`);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as { userId?: string };
      return typeof parsed.userId === 'string' ? { userId: parsed.userId } : null;
    } catch {
      return null;
    }
  }

  private async forgetOwner(requestId: string): Promise<void> {
    try {
      const redis = getRedisClient();
      await redis.del(`${HARNESS_LOGIN_OWNER_KEY_PREFIX}${requestId}`);
    } catch {
      /* 归属键过期即失效，删除失败不阻断 */
    }
  }

  /** 进程内单飞行快照（测试/诊断）。 */
  isInFlight(controllerId: string): boolean {
    return this.inFlight.has(controllerId);
  }

  private clearInFlight(requestId: string): void {
    const controllerId = this.requestControllers.get(requestId);
    if (!controllerId) return;
    this.requestControllers.delete(requestId);
    if (this.inFlight.get(controllerId)?.requestId === requestId) {
      this.inFlight.delete(controllerId);
    }
    // 失败/超时/取消同样回收归属键，避免 respondHarnessLogin(cancel) 对未运行登录返回 true
    void this.forgetOwner(requestId);
  }

  private assertServerType(serverType: string): void {
    if (serverType !== KIMI_SERVER_TYPE) {
      throw new GraphQLError('unsupported harness server type');
    }
  }

  private async assertController(userId: string, controllerId: string): Promise<{
    version?: string;
    status?: string;
  }> {
    const controller = await Controller.findOne({
      _id: controllerId,
      ...actorFilter(userId),
    }).lean();
    if (!controller) {
      throw new GraphQLError(HARNESS_CONTROLLER_NOT_FOUND_ERROR);
    }
    return controller as { version?: string; status?: string };
  }

  private assertOnlineAndVersion(controller: { version?: string; status?: string }): void {
    if (controller.status !== 'online') {
      throw new GraphQLError(HARNESS_CONTROLLER_OFFLINE_ERROR);
    }
    const version = typeof controller.version === 'string' ? controller.version : '';
    if (version.length === 0 || compareVersions(version, HARNESS_MIN_AGENT_GEAR_VERSION) < 0) {
      throw new GraphQLError(HARNESS_VERSION_TOO_OLD_ERROR);
    }
  }

  private assertNoInFlight(controllerId: string): void {
    const existing = this.inFlight.get(controllerId);
    if (!existing) return;
    // 登录最长 30 分钟；超期视为陈旧记录自动释放（防进程内泄漏）。
    if (Date.now() - existing.startedAt > 31 * 60_000) {
      this.clearInFlight(existing.requestId);
      return;
    }
    throw new GraphQLError(HARNESS_LOGIN_IN_PROGRESS_ERROR);
  }

  private async findStatusCandidate(userId: string): Promise<string | null> {
    const controllers = (await Controller.find({
      ...actorFilter(userId),
      status: 'online',
    })
      .sort({ updatedAt: -1 })
      .lean()) as Array<{ _id: unknown; type?: string; version?: string }>;
    for (const controller of controllers) {
      // 旧版无 `harness:login:status` 命令：直接跳过，避免探测空等 6s
      const version = typeof controller.version === 'string' ? controller.version : '';
      if (version.length === 0 || compareVersions(version, HARNESS_MIN_AGENT_GEAR_VERSION) < 0) continue;
      if (controller.type === 'cloud') {
        const host = await CloudHost.findOne({
          controllerId: String(controller._id),
          deletedAt: null,
          ...actorFilter(userId),
        })
          .select('harnessTypes harnessKeys')
          .lean();
        // canonical harnessKeys 优先；历史行回退 uppercase harnessTypes → 小写 key
        const hostRecord = host as { harnessKeys?: unknown; harnessTypes?: unknown } | null;
        const harnessKeys = Array.isArray(hostRecord?.harnessKeys)
          ? hostRecord!.harnessKeys.map(String)
          : harnessKeysFromLegacyTypes(
              Array.isArray(hostRecord?.harnessTypes) ? hostRecord!.harnessTypes : [],
            );
        if (!harnessKeys.includes(KIMI_SERVER_TYPE)) continue;
      }
      return String(controller._id);
    }
    return null;
  }

  private async poll<T>(key: string, attempts: number): Promise<PollOutcome<T>> {
    const redis = getRedisClient();
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      await sleep(this.pollIntervalMs);
      const raw = await redis.get(key);
      if (!raw) continue;
      try {
        return { kind: 'result', result: JSON.parse(raw) as T };
      } catch (error) {
        logger.warn({ key, err: error }, 'harness result key has invalid JSON');
        return { kind: 'invalid' };
      }
    }
    return { kind: 'timeout' };
  }
}

function mapStatus(status: string | undefined): HarnessLoginStatusValue {
  if (status === 'logged_in') return 'LOGGED_IN';
  if (status === 'logged_out') return 'LOGGED_OUT';
  return 'UNKNOWN';
}

/** 终态失败文案按 status 映射（无 error 时不再误报超时）。 */
function mapLoginFailure(status: string | undefined): string {
  if (status === 'cancelled') return HARNESS_LOGIN_CANCELLED_ERROR;
  if (status === 'expired') return HARNESS_LOGIN_EXPIRED_ERROR;
  return HARNESS_LOGIN_FAILED_ERROR;
}

export const harnessLoginService = new HarnessLoginService();
