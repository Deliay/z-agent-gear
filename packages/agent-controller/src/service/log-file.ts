import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';

/** 单份日志轮转阈值（10MB）与保留份数（3 份 `.1`~`.3`）。 */
export const LOG_MAX_BYTES = 10 * 1024 * 1024;
export const LOG_KEEP_FILES = 3;
/** `logs -f` 增量轮询间隔。 */
export const LOG_FOLLOW_INTERVAL_MS = 500;

/**
 * 启动前按大小轮转：`agent-gear.log` → `.1` → `.2` → `.3`（最旧丢弃）。
 * 返回是否发生轮转。
 */
export function rotateLogFile(
  filePath: string,
  maxBytes: number = LOG_MAX_BYTES,
  keep: number = LOG_KEEP_FILES,
  exists: (path: string) => boolean = existsSync,
  sizeOf: (path: string) => number = (path) => statSync(path).size,
  rename: (from: string, to: string) => void = (from, to) => renameSync(from, to),
  remove: (path: string) => void = (path) => unlinkSync(path),
): boolean {
  if (!exists(filePath)) {
    // 确保文件存在，后续跟踪器可正常打开
    try {
      writeFileSync(filePath, '', { mode: 0o600 });
    } catch {
      // 目录不可写时保持静默（启动器层不阻断运行）
    }
    return false;
  }
  if (sizeOf(filePath) < maxBytes) return false;

  // 删除最旧
  const oldest = `${filePath}.${keep}`;
  if (exists(oldest)) remove(oldest);
  for (let index = keep - 1; index >= 1; index -= 1) {
    const from = `${filePath}.${index}`;
    const to = `${filePath}.${index + 1}`;
    if (exists(from)) rename(from, to);
  }
  rename(filePath, `${filePath}.1`);
  writeFileSync(filePath, '', { mode: 0o600 });
  return true;
}

/** 读取文件末尾若干行（不依赖外部 `tail`）。 */
export function readLogTail(filePath: string, lines = 200): string {
  return readLogTailWithOffset(filePath, lines).text;
}

/**
 * 读取末尾 N 行并返回读取后的文件偏移（`logs -f` 从该偏移继续增量跟踪，
 * 避免「先打印 tail 再从头 full read」重复输出整份日志）。
 */
export function readLogTailWithOffset(
  filePath: string,
  lines = 200,
): { text: string; offset: number } {
  if (!existsSync(filePath)) return { text: '', offset: 0 };
  let content = '';
  try {
    content = readFileSync(filePath, 'utf-8');
  } catch {
    return { text: '', offset: 0 };
  }
  const offset = Buffer.byteLength(content, 'utf-8');
  if (!content) return { text: '', offset };
  const all = content.split('\n');
  if (all.length > 0 && all[all.length - 1] === '') all.pop();
  return { text: `${all.slice(-lines).join('\n')}\n`, offset };
}

export interface FollowLogOptions {
  /** 轮询间隔 */
  intervalMs?: number;
  /** 输出回调（stdout） */
  write?: (chunk: string) => void;
  /** 终止信号 */
  signal?: AbortSignal;
  /** 可注入睡眠（测试） */
  sleep?: (ms: number) => Promise<void>;
  /** 跟踪时长上限（测试/脚本用；缺省无限） */
  maxDurationMs?: number;
  /** 起始偏移（缺省 0；`logs -f` 传 tail 已读偏移以避免重复输出） */
  startOffset?: number;
  now?: () => number;
}

/**
 * 内置跨平台增量跟踪：
 * - 记住读取偏移，增量输出；
 * - 文件被截断/轮转（size < offset）时从 0 重读新文件；
 * - 不依赖外部 `tail`。
 */
export async function followLogFile(
  filePath: string,
  options: FollowLogOptions = {},
): Promise<void> {
  const intervalMs = options.intervalMs ?? LOG_FOLLOW_INTERVAL_MS;
  const write = options.write ?? ((chunk: string) => process.stdout.write(chunk));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? (() => Date.now());
  const startedAt = now();
  let offset = options.startOffset ?? 0;

  // 首轮输出已有内容
  for (;;) {
    if (options.signal?.aborted) return;
    if (options.maxDurationMs !== undefined && now() - startedAt >= options.maxDurationMs) return;
    if (existsSync(filePath)) {
      const size = statSync(filePath).size;
      if (size < offset) offset = 0;
      if (size > offset) {
        const fd = openSync(filePath, 'r');
        try {
          const length = size - offset;
          const buffer = Buffer.alloc(length);
          const read = readSync(fd, buffer, 0, length, offset);
          offset += read;
          write(buffer.subarray(0, read).toString('utf-8'));
        } finally {
          closeSync(fd);
        }
      }
    }
    if (options.maxDurationMs !== undefined && now() - startedAt >= options.maxDurationMs) return;
    await sleep(intervalMs);
  }
}


