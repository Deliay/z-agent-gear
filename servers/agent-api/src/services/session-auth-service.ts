import { randomUUID } from 'node:crypto';
import { GraphQLError } from 'graphql';
import { Session } from '../models/session.js';
import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { logger as rootLogger } from '../observability/logger.js';
import { actorFilter } from './workspace-context.js';
import { isBotSessionOwnedBy } from './bot/session-ownership.js';

/** 认证结果轮询口径（D2：500ms × 120 = 60s 上限，覆盖终端登录/第三方授权等人工操作） */
export const AUTH_POLL_INTERVAL_MS = 500;
export const AUTH_POLL_ATTEMPTS = 120;
/** 错误文案单一来源（D13：跨层逐字断言，前端不拼接） */
export const AUTH_TIMEOUT_ERROR = 'authentication timed out';
export const LOGOUT_TIMEOUT_ERROR = 'logout timed out';
export const AUTH_RESULT_INVALID_ERROR = 'invalid authentication result';
export const LOGOUT_RESULT_INVALID_ERROR = 'invalid logout result';
export const SESSION_NOT_FOUND_ERROR = 'Session not found';

export interface AuthenticateSessionPayloadData {
  success: boolean;
  authRequired: boolean;
  error?: string;
}

export interface AuthenticateInput {
  userId: string;
  sessionId: string;
  methodId: string;
  input?: Record<string, unknown>;
}

export interface LogoutInput {
  userId: string;
  sessionId: string;
}

interface AuthResultKey {
  success?: boolean;
  error?: string;
}

/** 结果键轮询结果：区分「超时」与「脏数据（JSON 解析失败）」，后者不得伪装成超时（返工意见 4） */
type PollOutcome =
  | { kind: 'result'; result: AuthResultKey }
  | { kind: 'timeout' }
  | { kind: 'invalid' };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 会话认证域服务（发起侧唯一读写口，提案实现点 3 / 计划 Phase 3）：
 *
 * - 归属校验：`Session.findOne({_id, ...actorFilter(userId)})`，非本人/不存在统一 `Session not found`；
 * - 命令发布：`session:command` `acp:authenticate` / `acp:logout`（`requestId` 关联并发请求，`input` 仅内存透传）；
 * - 结果轮询：读 controller-api 写的 `acp:authenticate:{requestId}` / `acp:logout:{requestId}`（EX 120），
 *   500ms × 120（60s）超时返回文案常量，不悬挂。
 *
 * GraphQL 语义（D10）：`authenticateAcpSession` 失败走 `{success:false, authRequired:true, error}`；
 * `logoutAcpSession` 走 `Boolean!`，失败抛 `GraphQLError(error)`（error 逐字透传）。
 */
const logger = rootLogger.child({ component: 'session-auth-service' });

export class SessionAuthService {
  async authenticate(input: AuthenticateInput): Promise<AuthenticateSessionPayloadData> {
    const session = await this.assertSession(input.userId, input.sessionId);
    const requestId = randomUUID();

    await publish('session:command', {
      type: 'acp:authenticate',
      requestId,
      sessionId: input.sessionId,
      controllerId: String(session.controllerId),
      methodId: input.methodId,
      ...(input.input !== undefined ? { input: input.input } : {}),
    });

    const outcome = await this.pollResult(`acp:authenticate:${requestId}`);
    if (outcome.kind === 'timeout') {
      return { success: false, authRequired: true, error: AUTH_TIMEOUT_ERROR };
    }
    if (outcome.kind === 'invalid') {
      return { success: false, authRequired: true, error: AUTH_RESULT_INVALID_ERROR };
    }
    const success = outcome.result.success === true;
    return {
      success,
      authRequired: !success,
      ...(success ? {} : { error: this.errorOf(outcome.result, AUTH_TIMEOUT_ERROR) }),
    };
  }

  async logout(input: LogoutInput): Promise<boolean> {
    const session = await this.assertSession(input.userId, input.sessionId);
    const requestId = randomUUID();

    await publish('session:command', {
      type: 'acp:logout',
      requestId,
      sessionId: input.sessionId,
      controllerId: String(session.controllerId),
    });

    const outcome = await this.pollResult(`acp:logout:${requestId}`);
    if (outcome.kind === 'timeout') {
      throw new GraphQLError(LOGOUT_TIMEOUT_ERROR);
    }
    if (outcome.kind === 'invalid') {
      throw new GraphQLError(LOGOUT_RESULT_INVALID_ERROR);
    }
    if (outcome.result.success !== true) {
      throw new GraphQLError(this.errorOf(outcome.result, LOGOUT_TIMEOUT_ERROR));
    }
    return true;
  }

  private errorOf(result: AuthResultKey, fallback: string): string {
    return typeof result.error === 'string' && result.error.length > 0 ? result.error : fallback;
  }

  private async assertSession(userId: string, sessionId: string): Promise<{ controllerId: unknown }> {
    const session = await Session.findOne({ _id: sessionId, ...actorFilter(userId) }).lean();
    if (!session || !isBotSessionOwnedBy(session as unknown as Record<string, unknown>, userId)) {
      throw new GraphQLError(SESSION_NOT_FOUND_ERROR);
    }
    return session as { controllerId: unknown };
  }

  /** 轮询结果键：超时与脏数据分别返回明确结果（调用方映射文案常量，脏数据不伪装成超时） */
  private async pollResult(key: string): Promise<PollOutcome> {
    const redis = getRedisClient();
    for (let attempt = 0; attempt < AUTH_POLL_ATTEMPTS; attempt++) {
      await sleep(AUTH_POLL_INTERVAL_MS);
      const raw = await redis.get(key);
      if (!raw) continue;
      try {
        return { kind: 'result', result: JSON.parse(raw) as AuthResultKey };
      } catch (err) {
        logger.warn({ key, err }, 'acp auth result key has invalid JSON');
        return { kind: 'invalid' };
      }
    }
    return { kind: 'timeout' };
  }
}

export const sessionAuthService = new SessionAuthService();
