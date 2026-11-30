import { randomUUID } from 'node:crypto';
import {
  KimiLoginFlow,
  KimiLogoutFlow,
  detectKimiLoggedIn,
  resolveKimiCredentialsDir,
  type KimiLoginHandlers,
  type KimiLoginTerminal,
  type KimiLogoutResult,
} from '../harness/kimi-login.js';

/** 本期唯一需要登录闸门的 harness 类型。 */
export const KIMI_SERVER_TYPE = 'kimi_code';
/** 统一失败文案（前端原样展示，不新增错误码）。 */
export const AUTH_REQUIRED_MESSAGE = 'Kimi Code 未登录';

export type AuthTrigger = 'probe-options' | 'acp:start' | 'acp:resume' | 'settings';

/** 使用动作因未登录失败（保留导出与文案；自 2.26.0 起使用动作不再抛出，仅按需提示）。 */
export class AuthRequiredError extends Error {
  readonly reason = 'auth' as const;
  constructor(message: string = AUTH_REQUIRED_MESSAGE) {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

/** 出站 `harness:login:*` 事件（形状以契约 §2.35–2.37 为准）。 */
export interface HarnessLoginRequiredPayload {
  requestId: string;
  serverType: typeof KIMI_SERVER_TYPE;
  trigger: AuthTrigger;
  url: string;
  userCode: string;
  expiresInSeconds?: number;
}

export type HarnessLoginEmitter = (event: string, payload: Record<string, unknown>) => void;

/** 可注入的登录流程（生产为 KimiLoginFlow，测试用 fake）。 */
export interface KimiLoginFlowLike {
  run(handlers?: KimiLoginHandlers): Promise<KimiLoginTerminal>;
  cancel(): void;
}

export interface AcpAuthGateOptions {
  emit?: HarnessLoginEmitter;
  createFlow?: () => KimiLoginFlowLike;
  /** 登出流程（缺省 KimiLogoutFlow）。 */
  createLogoutFlow?: () => { run(): Promise<KimiLogoutResult> };
  /** 登录态探测（缺省读凭据目录 stat；测试注入）。 */
  isLoggedIn?: () => Promise<boolean>;
  createRequestId?: () => string;
  /** 凭据目录（缺省 `~/.kimi-code/credentials`）。 */
  credentialsDir?: string;
}

/**
 * harness 登录闸门（仅 `kimi_code`，其余 serverType 立即 resolve 零开销）。
 *
 * 自 agent-gear 2.26.0 起「登录作为设置项主动操作」：
 * - `ensure()` 只做**登录态探测 + 温和提示**，不再自动拉起 `kimi login`、不抛错不阻断使用动作；
 * - `startLogin()` 供服务端 `harness:login:start` 主动发起（复用 `KimiLoginFlow` 设备码流程）；
 * - `logout()` 供 `harness:logout` 主动登出（`kimi logout` + 凭据目录回退删除）；
 * - 登录态判定 = 凭据目录 `*.json` 存在性（只 stat，不读取不解析），**无 TTL 过期语义**。
 */
export class AcpAuthGate {
  private readonly emit: HarnessLoginEmitter;
  private readonly createFlow: () => KimiLoginFlowLike;
  private readonly createLogoutFlow: () => { run(): Promise<KimiLogoutResult> };
  private readonly probe: () => Promise<boolean>;
  private readonly createRequestId: () => string;

  private current: { requestId: string; flow: KimiLoginFlowLike } | null = null;

  constructor(options: AcpAuthGateOptions = {}) {
    this.emit = options.emit ?? (() => {});
    this.createRequestId = options.createRequestId ?? randomUUID;
    this.createFlow = options.createFlow ?? (() => new KimiLoginFlow());
    this.createLogoutFlow = options.createLogoutFlow ?? (() => new KimiLogoutFlow());
    const credentialsDir = options.credentialsDir ?? resolveKimiCredentialsDir();
    this.probe = options.isLoggedIn ?? (() => detectKimiLoggedIn(credentialsDir));
  }

  /** 当前进行中的登录 requestId（无登录流程时为 null；供日志/测试）。 */
  get pendingRequestId(): string | null {
    return this.current?.requestId ?? null;
  }

  /** 登录态探测（不发起登录、不抛错）。 */
  async isLoggedIn(serverType: string): Promise<boolean> {
    if (serverType !== KIMI_SERVER_TYPE) return true;
    try {
      return await this.probe();
    } catch {
      return false;
    }
  }

  /**
   * 使用动作前的温和探测（不再拦截）：未登录只由调用方记录提示，不发起登录、不抛错。
   * 返回值仅表示「是否已登录」，调用方不得据此阻断动作。
   */
  async ensure(serverType: string, _trigger: AuthTrigger): Promise<void> {
    if (serverType !== KIMI_SERVER_TYPE) return;
    await this.isLoggedIn(serverType);
  }

  /**
   * 服务端 `harness:login:start`：主动发起设备码登录流程。
   * 终态经 `harness:login:succeeded` / `harness:login:failed` 上行（requestId 原样回带）。
   */
  async startLogin(serverType: string, requestId?: string): Promise<KimiLoginTerminal> {
    if (serverType !== KIMI_SERVER_TYPE) {
      return { state: 'failed', reason: 'error', error: 'unsupported serverType' };
    }
    const id = requestId && requestId.length > 0 ? requestId : this.createRequestId();
    const flow = this.createFlow();
    this.current = { requestId: id, flow };

    let outcome: KimiLoginTerminal;
    try {
      outcome = await flow.run({
        onDeviceFlow: ({ url, userCode, expiresInSeconds }) => {
          this.emit('harness:login:required', {
            requestId: id,
            serverType: KIMI_SERVER_TYPE,
            trigger: 'settings' satisfies AuthTrigger,
            url,
            userCode,
            expiresInSeconds,
          });
        },
      });
    } finally {
      if (this.current?.requestId === id) this.current = null;
    }

    if (outcome.state === 'logged-in') {
      this.emit('harness:login:succeeded', {
        requestId: id,
        ...(outcome.account ? { account: outcome.account } : {}),
      });
      return outcome;
    }
    this.emit('harness:login:failed', {
      requestId: id,
      reason: outcome.reason,
      ...(outcome.error ? { error: outcome.error } : {}),
    });
    return outcome;
  }

  /** 服务端 `harness:logout`：主动登出并重置进程内状态。 */
  async logout(serverType: string): Promise<KimiLogoutResult> {
    if (serverType !== KIMI_SERVER_TYPE) {
      return { success: true, usedFallback: false };
    }
    const result = await this.createLogoutFlow().run();
    if (result.success) this.reset();
    return result;
  }

  /** 执行中的登录 requestId 匹配时终止 `kimi login`。 */
  cancel(requestId: string): void {
    if (!requestId || this.current?.requestId !== requestId) return;
    this.current.flow.cancel();
  }

  /** 清空进程内登录流程状态（登出后/测试用；不影响已登录凭证）。 */
  reset(): void {
    this.current = null;
  }
}
