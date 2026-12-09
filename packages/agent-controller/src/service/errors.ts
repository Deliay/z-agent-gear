/**
 * `service` / `ssh-bootstrap` 的服务错误码与退出码。
 *
 * 与 `src/exit-codes.ts`（运行时 `0/1/42`）**物理分离**：守护安装结果不能污染
 * 既有前台运行/云电脑的退出码语义。契约见 `contracts/agent-gear-cli.md` §1.2/§1.3。
 */
export const SERVICE_ERROR_CODES = {
  UNSUPPORTED_PLATFORM: 2,
  NODE_MISSING: 2,
  NODE_VERSION_TOO_LOW: 2,
  CONFIG_WRITE_FAILED: 3,
  SERVICE_INSTALL_FAILED: 3,
  SERVICE_START_FAILED: 3,
  SERVICE_NOT_INSTALLED: 4,
  SSH_CONNECT_FAILED: 5,
  SSH_TARGET_INVALID: 5,
  REMOTE_OS_UNSUPPORTED: 5,
  REMOTE_INSTALL_FAILED: 5,
  HEALTH_CHECK_TIMEOUT: 6,
  INVALID_KEY: 7,
} as const;

export type ServiceErrorCode = keyof typeof SERVICE_ERROR_CODES;

/** 用法错误（参数互斥/语法非法）统一退出码 1，零副作用。 */
export const USAGE_ERROR_EXIT_CODE = 1;

/** 本机与远端 Node 运行时门槛。 */
export const MIN_NODE_MAJOR = 20;

export function exitCodeFor(code: ServiceErrorCode): number {
  return SERVICE_ERROR_CODES[code];
}

export class ServiceError extends Error {
  readonly code: ServiceErrorCode;
  readonly exitCode: number;
  /** 可行动的修复提示（人读输出用）。 */
  readonly hint?: string;

  constructor(code: ServiceErrorCode, message: string, hint?: string) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
    this.exitCode = exitCodeFor(code);
    if (hint !== undefined) this.hint = hint;
  }
}

export function isServiceError(error: unknown): error is ServiceError {
  return error instanceof ServiceError;
}

/** 远端 `service install` 退出码 → 本机错误码（ssh-bootstrap 阶段化映射）。 */
export function serviceErrorCodeFromExitCode(exitCode: number): ServiceErrorCode | null {
  switch (exitCode) {
    case 2:
      return 'NODE_VERSION_TOO_LOW';
    case 3:
      return 'SERVICE_INSTALL_FAILED';
    case 4:
      return 'SERVICE_NOT_INSTALLED';
    case 5:
      return 'REMOTE_INSTALL_FAILED';
    case 6:
      return 'HEALTH_CHECK_TIMEOUT';
    case 7:
      return 'INVALID_KEY';
    default:
      return null;
  }
}
