/**
 * 终端上行载荷白名单与体积钳制（controller / Agent 载荷均不可信）。
 *
 * 实时通道（acp:terminal:update/output）与历史回放通道
 * （acp:load-session:terminal-update/output）共用同一份校验，
 * 避免回放入口绕过 ingress 口径写入超长字段或超大快照。
 */

export const TERMINAL_COMMAND_MAX_LENGTH = 2000;
export const TERMINAL_CWD_MAX_LENGTH = 2048;
export const TERMINAL_SIGNAL_MAX_LENGTH = 64;
export const TERMINAL_ID_MAX_LENGTH = 200;
/** 单块输出解码后上限；超过直接丢弃并计数。 */
export const TERMINAL_MAX_CHUNK_BYTES = 256 * 1024;
/** 单个输出快照保留的尾部窗口（原始字节）。 */
export const TERMINAL_MAX_SNAPSHOT_BYTES = 256 * 1024;
/** 单批写入上限（原始字节）：超限拆批。 */
export const TERMINAL_MAX_BATCH_BYTES = 64 * 1024;
/**
 * 输入 base64 字符硬上限：合法快照上限按 Agent 侧 512KiB 原始字节计，
 * 编码后约 683KiB；留出余量到 1MiB。超限字符串只解码尾部窗口，不整段丢弃。
 */
export const TERMINAL_MAX_INPUT_BASE64_LENGTH = 1024 * 1024;
/** 取消 requestId 由 agent-api 生成，格式 `terminalcancel_<ts>_<rand>`。 */
export const TERMINAL_CANCEL_REQUEST_ID_MAX_LENGTH = 128;
const TERMINAL_CANCEL_REQUEST_ID_PATTERN = /^terminalcancel_[A-Za-z0-9_]+$/;
const TERMINAL_SESSION_ID_MAX_LENGTH = 200;
/** 256KiB 尾部窗口对应的 base64 字符数（4 的倍数，保证解码边界正确）。 */
const TERMINAL_TAIL_BASE64_LENGTH = Math.ceil(TERMINAL_MAX_SNAPSHOT_BYTES / 3) * 4;

export interface TerminalOutputSnapshot {
  data: string;
  /** 解码后原始总字节数（即使 data 已截断为尾部窗口）。 */
  bytes?: number;
  /** 原始快照是否超出尾部窗口。 */
  truncated?: boolean;
}

export interface ControllerTerminalPatch {
  terminalId: string;
  command?: string | null;
  cwd?: string | null;
  size?: { cols: number; rows: number } | null;
  exitStatus?: { exitCode?: number | null; signal?: string | null } | null;
  capabilities?: { cancel?: Record<string, unknown> | null } | null;
  output?: TerminalOutputSnapshot | null;
  toolCallId?: string | null;
}

export function isValidTerminalId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= TERMINAL_ID_MAX_LENGTH;
}

export function isValidTerminalCancelCommand(command: {
  requestId?: unknown;
  sessionId?: unknown;
  terminalId?: unknown;
}): boolean {
  return typeof command.requestId === 'string'
    && command.requestId.length <= TERMINAL_CANCEL_REQUEST_ID_MAX_LENGTH
    && TERMINAL_CANCEL_REQUEST_ID_PATTERN.test(command.requestId)
    && typeof command.sessionId === 'string'
    && command.sessionId.length > 0
    && command.sessionId.length <= TERMINAL_SESSION_ID_MAX_LENGTH
    && isValidTerminalId(command.terminalId);
}

function decodedBase64Length(data: string): number {
  if (data.length === 0) return 0;
  let padding = 0;
  if (data.endsWith('==')) padding = 2;
  else if (data.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((data.length * 3) / 4) - padding);
}

/**
 * 输出快照按「全量替换」语义处理：超 256KiB 保留尾部窗口，
 * 同时保留原始总字节与截断标记，供持久化正确写 outputBytes/outputTruncated。
 */
export function sanitizeTerminalOutputSnapshot(data: string): TerminalOutputSnapshot {
  const totalBytes = decodedBase64Length(data);
  let bytes: Buffer;
  if (data.length <= TERMINAL_MAX_INPUT_BASE64_LENGTH) {
    bytes = Buffer.from(data, 'base64');
  } else {
    // 超长 base64：只解码尾部窗口，避免整段丢弃（合法 512KiB 快照）与多余内存占用。
    const tail = data.slice(data.length - TERMINAL_TAIL_BASE64_LENGTH);
    bytes = Buffer.from(tail, 'base64');
  }
  const truncated = totalBytes > TERMINAL_MAX_SNAPSHOT_BYTES || bytes.length > TERMINAL_MAX_SNAPSHOT_BYTES;
  const snapshot = bytes.length > TERMINAL_MAX_SNAPSHOT_BYTES
    ? bytes.subarray(bytes.length - TERMINAL_MAX_SNAPSHOT_BYTES)
    : bytes;
  return {
    data: snapshot.toString('base64'),
    bytes: Math.max(totalBytes, bytes.length),
    truncated,
  };
}

/** 单个输出块：解码后必须非空且 ≤256KiB；超限返回 null（由调用方计数丢弃）。 */
export function sanitizeTerminalChunk(chunk: unknown): Buffer | null {
  if (typeof chunk !== 'string' || chunk.length === 0) return null;
  if (chunk.length > TERMINAL_MAX_INPUT_BASE64_LENGTH) return null;
  const bytes = Buffer.from(chunk, 'base64');
  if (bytes.length === 0 || bytes.length > TERMINAL_MAX_CHUNK_BYTES) return null;
  return bytes;
}

/** 单批 ≤64KiB：超限按原始字节顺序拆批。 */
export function splitTerminalChunk(bytes: Buffer): string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += TERMINAL_MAX_BATCH_BYTES) {
    chunks.push(bytes.subarray(offset, offset + TERMINAL_MAX_BATCH_BYTES).toString('base64'));
  }
  return chunks;
}

export function sanitizeTerminalPatch(patch: unknown): ControllerTerminalPatch | null {
  if (!patch || typeof patch !== 'object') return null;
  const source = patch as Record<string, unknown>;
  if (!isValidTerminalId(source.terminalId)) return null;

  const out: ControllerTerminalPatch = { terminalId: source.terminalId };
  if (source.command !== undefined) {
    out.command = typeof source.command === 'string'
      ? source.command.slice(0, TERMINAL_COMMAND_MAX_LENGTH)
      : null;
  }
  if (source.cwd !== undefined) {
    out.cwd = typeof source.cwd === 'string' ? source.cwd.slice(0, TERMINAL_CWD_MAX_LENGTH) : null;
  }
  if (source.size !== undefined) {
    if (source.size === null) {
      out.size = null;
    } else if (typeof source.size === 'object') {
      const size = source.size as { cols?: unknown; rows?: unknown };
      if (Number.isFinite(size.cols) && Number.isFinite(size.rows)) {
        out.size = { cols: Number(size.cols), rows: Number(size.rows) };
      }
    }
  }
  if (source.exitStatus !== undefined) {
    if (source.exitStatus === null) {
      out.exitStatus = null;
    } else if (typeof source.exitStatus === 'object') {
      const exitStatus = source.exitStatus as {
        exitCode?: unknown;
        signal?: unknown;
      };
      out.exitStatus = {
        ...(Number.isFinite(exitStatus.exitCode) ? { exitCode: Number(exitStatus.exitCode) } : {}),
        ...(typeof exitStatus.signal === 'string'
          ? { signal: exitStatus.signal.slice(0, TERMINAL_SIGNAL_MAX_LENGTH) }
          : exitStatus.signal === null ? { signal: null } : {}),
      };
    }
  }
  if (source.capabilities !== undefined) {
    if (source.capabilities === null) {
      out.capabilities = null;
    } else if (typeof source.capabilities === 'object') {
      const capabilities = source.capabilities as { cancel?: unknown };
      out.capabilities = {
        ...(capabilities.cancel !== undefined ? { cancel: capabilities.cancel as Record<string, unknown> | null } : {}),
      };
    }
  }
  if (source.output !== undefined) {
    if (source.output === null) {
      out.output = null;
    } else if (typeof source.output === 'object') {
      const output = source.output as { data?: unknown };
      if (typeof output.data === 'string') {
        out.output = sanitizeTerminalOutputSnapshot(output.data);
      }
    }
  }
  if (source.toolCallId !== undefined) {
    out.toolCallId = typeof source.toolCallId === 'string'
      ? source.toolCallId.slice(0, TERMINAL_ID_MAX_LENGTH)
      : null;
  }
  return out;
}
