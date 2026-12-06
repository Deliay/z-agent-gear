import type { IBuffer, IBufferCell, Terminal } from '@xterm/headless';
import { logger } from './logger';
import { resolveCellColors, type ResolvedCellColors } from './terminal-theme';
import {
  stripTerminalSequences,
  type TerminalCellStyle,
  type TerminalLine,
  type TerminalSpan,
} from './terminal-buffer';

/**
 * 只读终端流增量缓冲（ACP terminal_output_chunk）。
 *
 * 与 `terminal-buffer.ts` 的全量重放模型不同：这里持有常驻 `@xterm/headless`
 * 实例，逐块写入 base64 解码后的字节，保留 parser 状态（可正确处理被切断的
 * UTF-8/ANSI 序列），并按 per-terminal `seq` 水位做去重与缺口标记。
 *
 * 零回归约束（D-6）：既有 `terminal-buffer.ts` / `TerminalOutput.tsx` 保持不动。
 */

/** 流式终端解析列数（无真实 TTY 宽度时取常用宽屏默认值） */
export const TERMINAL_STREAM_COLS = 120;
/** 流式终端仿真行数（最终画面行数由 scrollback 与渲染上限决定） */
export const TERMINAL_STREAM_ROWS = 30;
/** 回滚缓冲行数 */
export const TERMINAL_STREAM_SCROLLBACK = 5000;
/** 单终端原始字节上限（约 2MB，与既有 2M 字符展示上限同量级；超限保留尾部） */
export const TERMINAL_STREAM_MAX_BYTES = 2_000_000;
/** 单次渲染行数上限，超限保留最后 N 行 */
export const TERMINAL_STREAM_MAX_RENDER_LINES = 2000;
/**
 * 尾部读取额外预留行数：覆盖行尾空白行与折行余量，
 * 保证只读窗口时不会因尾部空白行导致可见行数不足。
 */
const TAIL_READ_EXTRA_LINES = 64;

export interface TerminalStreamBufferOptions {
  cols?: number;
  rows?: number;
  scrollback?: number;
  maxBytes?: number;
}

/** SSE `terminal:output` 批次（agent-api 100ms 合并后下发） */
export interface TerminalStreamBatch {
  seq: number;
  chunks: string[];
  droppedBytes?: number;
}

export interface TerminalStreamApplyResult {
  /** 本批是否被应用（重复 seq 为 false） */
  applied: boolean;
  /** 是否检测到 seq 缺口（需以最新快照重建） */
  gap: boolean;
  /** 是否重复 seq（幂等丢弃） */
  duplicate: boolean;
}

type TerminalModule = {
  Terminal: new (options: {
    cols: number;
    rows: number;
    scrollback: number;
    convertEol?: boolean;
    allowProposedApi?: boolean;
    logLevel?: string;
  }) => Terminal;
};

/** 测试可注入终端加载器（模拟初始化失败降级路径） */
export type TerminalLoader = () => Promise<TerminalModule>;

function base64ToBytes(chunk: string): Uint8Array {
  const normalized = chunk.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function readLine(line: NonNullable<ReturnType<IBuffer['getLine']>>, nullCell: IBufferCell): TerminalLine {
  // 直接按样式合并 span，避免为每个单元格分配对象（2000 行 × 120 列时 GC 明显）
  const spans: TerminalSpan[] = [];
  let prevStyle: TerminalCellStyle | null = null;
  let lastFg = Number.NaN;
  let lastBg = Number.NaN;
  let lastFgRgb = false;
  let lastBgRgb = false;
  let lastBold = false;
  let lastInverse = false;
  let colors: ResolvedCellColors = { fg: undefined as unknown as string };

  for (let x = 0; x < line.length; x += 1) {
    const cell = line.getCell(x, nullCell);
    if (!cell) continue;
    const width = cell.getWidth();
    // 宽字符续格跳过，避免重复输出
    if (width === 0) continue;

    const invisible = Boolean(cell.isInvisible());
    const text = invisible ? ' '.repeat(width) : (cell.getChars() || ' ');
    const bold = Boolean(cell.isBold());
    const inverse = Boolean(cell.isInverse());
    const italic = Boolean(cell.isItalic());
    const underline = Boolean(cell.isUnderline());
    const dim = Boolean(cell.isDim());
    const strikethrough = Boolean(cell.isStrikethrough());
    const overline = Boolean(cell.isOverline());

    const fgDefault = cell.isFgDefault();
    const bgDefault = cell.isBgDefault();
    const fgValue = fgDefault ? -1 : cell.getFgColor();
    const bgValue = bgDefault ? -1 : cell.getBgColor();
    const fgRgb = !fgDefault && cell.isFgRGB();
    const bgRgb = !bgDefault && cell.isBgRGB();

    // 颜色解析按「颜色 + 强调」缓存：连续同风格单元格只解析一次
    if (
      fgValue !== lastFg ||
      bgValue !== lastBg ||
      fgRgb !== lastFgRgb ||
      bgRgb !== lastBgRgb ||
      bold !== lastBold ||
      inverse !== lastInverse
    ) {
      lastFg = fgValue;
      lastBg = bgValue;
      lastFgRgb = fgRgb;
      lastBgRgb = bgRgb;
      lastBold = bold;
      lastInverse = inverse;
      colors = resolveCellColors(
        fgDefault
          ? { kind: 'default' }
          : fgRgb
            ? {
                kind: 'rgb',
                r: (fgValue >> 16) & 0xff,
                g: (fgValue >> 8) & 0xff,
                b: fgValue & 0xff,
              }
            : { kind: 'palette', index: fgValue },
        bgDefault
          ? { kind: 'default' }
          : bgRgb
            ? {
                kind: 'rgb',
                r: (bgValue >> 16) & 0xff,
                g: (bgValue >> 8) & 0xff,
                b: bgValue & 0xff,
              }
            : { kind: 'palette', index: bgValue },
        { bold, inverse },
      );
    }

    const sameStyle =
      prevStyle != null &&
      prevStyle.fg === colors.fg &&
      prevStyle.bg === colors.bg &&
      Boolean(prevStyle.bold) === bold &&
      Boolean(prevStyle.italic) === italic &&
      Boolean(prevStyle.underline) === underline &&
      Boolean(prevStyle.dim) === dim &&
      Boolean(prevStyle.strikethrough) === strikethrough &&
      Boolean(prevStyle.overline) === overline &&
      Boolean(prevStyle.inverse) === inverse &&
      Boolean(prevStyle.invisible) === invisible;

    if (sameStyle && spans.length > 0) {
      spans[spans.length - 1].text += text;
    } else {
      prevStyle = {
        fg: colors.fg,
        bg: colors.bg,
        bold: bold || undefined,
        italic: italic || undefined,
        underline: underline || undefined,
        dim: dim || undefined,
        strikethrough: strikethrough || undefined,
        overline: overline || undefined,
        inverse: inverse || undefined,
        invisible: invisible || undefined,
      };
      spans.push({ text, style: prevStyle });
    }
  }

  // 剔除行尾纯空白 span（有背景色的尾格视为可见内容）
  for (let index = spans.length - 1; index >= 0; index -= 1) {
    const span = spans[index];
    if (span.style.bg) break;
    const trimmed = span.text.replace(/\s+$/, '');
    if (trimmed === '') {
      spans.pop();
      continue;
    }
    if (trimmed !== span.text) spans[index] = { ...span, text: trimmed };
    break;
  }

  return { spans, wrapped: line.isWrapped || undefined };
}

/**
 * 只读取尾部窗口：从 `buffer.length - window` 起遍历，避免每次渲染
 * 全量遍历 scrollback（5000 行）导致主线程冻结（NFR 4.1 / §5.5）。
 */
function readBufferTail(
  buffer: IBuffer,
  maxRenderLines: number,
  extraLines = TAIL_READ_EXTRA_LINES,
): TerminalLine[] {
  const total = buffer.length;
  const windowSize = Math.max(0, maxRenderLines) + Math.max(0, extraLines);
  const start = Math.max(0, total - windowSize);
  const nullCell = buffer.getNullCell();
  const lines: TerminalLine[] = [];
  for (let y = start; y < total; y += 1) {
    const line = buffer.getLine(y);
    if (!line) continue;
    lines.push(readLine(line, nullCell));
  }
  return lines;
}

function isEmptyLine(line: TerminalLine): boolean {
  return line.spans.length === 0;
}

function finalizeLines(lines: TerminalLine[], maxRenderLines: number): TerminalLine[] {
  let end = lines.length;
  while (end > 0 && isEmptyLine(lines[end - 1])) end -= 1;
  let body = lines.slice(0, end);
  if (body.length > maxRenderLines) {
    body = body.slice(-maxRenderLines);
  }
  return body;
}

/** 降级渲染：剥离控制序列后的纯文本行（不 reject、不崩溃；只转换尾部窗口） */
function fallbackLines(text: string, maxRenderLines: number): TerminalLine[] {
  const all = stripTerminalSequences(text).split('\n');
  const start = Math.max(0, all.length - Math.max(0, maxRenderLines) - TAIL_READ_EXTRA_LINES);
  const lines: TerminalLine[] = [];
  for (let index = start; index < all.length; index += 1) {
    const line = all[index];
    lines.push(line === '' ? { spans: [] } : { spans: [{ text: line, style: {} }] });
  }
  return lines;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

/**
 * 只读终端流增量缓冲。
 *
 * - `appendBatch`：按 seq 水位去重追加（重复 seq 幂等丢弃，缺口置 `hasGap`）
 * - `replaceSnapshot`：全量替换（reset + write；刷新/快照重建）
 * - `readLines`：读取当前画面（无法初始化/异常时降级纯文本）
 */
export class TerminalStreamBuffer {
  private terminal: Terminal | null = null;
  private terminalPromise: Promise<Terminal | null> | null = null;
  private chunks: Uint8Array[] = [];
  private writtenChunks = 0;
  private totalBytes = 0;
  private watermark = 0;
  private droppedBytes = 0;
  private gap = false;
  private truncated = false;
  private degraded = false;
  private disposed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private versionValue = 0;
  private repaintListeners = new Set<() => void>();
  private decodedCache: string | null = null;
  private fallbackCache: { maxRenderLines: number; lines: TerminalLine[] } | null = null;

  private readonly cols: number;
  private readonly rows: number;
  private readonly scrollback: number;
  private readonly maxBytes: number;
  private readonly loader: TerminalLoader;

  constructor(options: TerminalStreamBufferOptions = {}, loader?: TerminalLoader) {
    this.cols = options.cols ?? TERMINAL_STREAM_COLS;
    this.rows = options.rows ?? TERMINAL_STREAM_ROWS;
    this.scrollback = options.scrollback ?? TERMINAL_STREAM_SCROLLBACK;
    this.maxBytes = options.maxBytes ?? TERMINAL_STREAM_MAX_BYTES;
    this.loader = loader ?? (() => import('@xterm/headless') as unknown as Promise<TerminalModule>);
  }

  /** 已消费的批次 seq 水位（快照替换会同步到快照 seq） */
  get lastSeq(): number {
    return this.watermark;
  }

  get sizeBytes(): number {
    return this.totalBytes;
  }

  /** 检测到 seq 缺口（输出可能缺失，需以快照重建） */
  get hasGap(): boolean {
    return this.gap;
  }

  /** agent 侧有界缓冲丢弃的字节数 */
  get dropped(): number {
    return this.droppedBytes;
  }

  /** 本终端展示缓冲触发过截断（保留尾部） */
  get isTruncated(): boolean {
    return this.truncated;
  }

  get isDegraded(): boolean {
    return this.degraded;
  }

  /** 画面版本号（`requestRepaint` 自增；供 per-terminal `useSyncExternalStore` 订阅） */
  get version(): number {
    return this.versionValue;
  }

  /**
   * 订阅画面重绘信号：仅本终端输出/状态变化时通知，避免一个终端输出
   * 触发所有终端卡片重读（60ms 去抖由调用方保证）。
   */
  subscribeRepaint(listener: () => void): () => void {
    this.repaintListeners.add(listener);
    return () => {
      this.repaintListeners.delete(listener);
    };
  }

  /** 通知订阅方重读画面（hook 以 60ms 去抖窗口调用；状态更新可立即调用） */
  requestRepaint(): void {
    this.versionValue += 1;
    for (const listener of [...this.repaintListeners]) {
      try {
        listener();
      } catch (err) {
        logger.warn({ err }, 'terminal stream repaint listener failed');
      }
    }
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private getTerminal(): Promise<Terminal | null> {
    if (this.degraded || this.disposed) return Promise.resolve(null);
    if (!this.terminalPromise) {
      this.terminalPromise = (async () => {
        try {
          const module = await this.loader();
          if (this.disposed) return null;
          const terminal = new module.Terminal({
            cols: this.cols,
            rows: this.rows,
            scrollback: this.scrollback,
            convertEol: true,
            allowProposedApi: true,
            logLevel: 'off',
          });
          this.terminal = terminal;
          return terminal;
        } catch (err) {
          this.degraded = true;
          logger.warn({ err }, 'terminal stream init failed, fallback to plain text');
          return null;
        }
      })();
    }
    return this.terminalPromise;
  }

  private pushRaw(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.totalBytes += bytes.length;
    this.decodedCache = null;
    this.fallbackCache = null;
  }

  /** 超过单终端上限时丢弃最早字节（保留尾部）并标记截断 */
  private trimIfNeeded(): void {
    if (this.totalBytes <= this.maxBytes) return;
    this.truncated = true;
    while (this.totalBytes > this.maxBytes && this.chunks.length > 0) {
      const first = this.chunks[0];
      const excess = this.totalBytes - this.maxBytes;
      if (first.length <= excess) {
        this.chunks.shift();
        this.totalBytes -= first.length;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.totalBytes -= excess;
      }
    }
    this.writtenChunks = 0;
    this.decodedCache = null;
    this.fallbackCache = null;
    this.terminal?.reset();
  }

  private async flush(): Promise<void> {
    const terminal = await this.getTerminal();
    if (!terminal) return;
    if (this.writtenChunks >= this.chunks.length) return;
    for (let index = this.writtenChunks; index < this.chunks.length; index += 1) {
      const chunk = this.chunks[index];
      await new Promise<void>((resolve) => {
        terminal.write(chunk, () => resolve());
      });
    }
    this.writtenChunks = this.chunks.length;
  }

  /** 原始字节追加（保留 parser 状态；切断 UTF-8/ANSI 不丢字节） */
  async appendBytes(bytes: Uint8Array): Promise<void> {
    return this.enqueue(async () => {
      if (this.disposed || bytes.length === 0) return;
      this.pushRaw(bytes);
      this.trimIfNeeded();
      await this.flush();
    });
  }

  /** 追加一个 SSE 输出批次（seq 去重 + 缺口标记） */
  async appendBatch(batch: TerminalStreamBatch): Promise<TerminalStreamApplyResult> {
    return this.enqueue(async () => {
      const seq = Number(batch.seq);
      if (!Number.isFinite(seq) || seq <= 0) {
        return { applied: false, gap: false, duplicate: false };
      }
      if (seq <= this.watermark) {
        return { applied: false, gap: false, duplicate: true };
      }

      const gap = this.watermark > 0 && seq !== this.watermark + 1;
      if (gap) this.gap = true;

      if (!this.disposed) {
        for (const encoded of batch.chunks ?? []) {
          try {
            this.pushRaw(base64ToBytes(encoded));
          } catch (err) {
            this.degraded = true;
            logger.warn({ err }, 'terminal stream chunk decode failed, fallback to plain text');
          }
        }
        if (batch.droppedBytes && batch.droppedBytes > 0) {
          this.droppedBytes += batch.droppedBytes;
        }
        this.trimIfNeeded();
        await this.flush();
      }

      this.watermark = seq;
      return { applied: true, gap, duplicate: false };
    });
  }

  /**
   * 全量替换输出快照（刷新/历史/缺口重建）。
   * `snapshot` 为 base64 字符串（契约口径）或已解码字节（测试便捷）。
   * `options.skipIfAhead`：排队执行时若本地水位已越过快照 seq（期间到达更新的
   * 实时批次），放弃替换，避免旧快照覆盖实时流。
   */
  async replaceSnapshot(
    snapshot: string | Uint8Array,
    seq = 0,
    options?: { skipIfAhead?: boolean },
  ): Promise<void> {
    return this.enqueue(async () => {
      if (options?.skipIfAhead && this.watermark > seq) return;
      let bytes: Uint8Array;
      if (typeof snapshot === 'string') {
        try {
          bytes = snapshot ? base64ToBytes(snapshot) : new Uint8Array(0);
        } catch (err) {
          this.degraded = true;
          logger.warn({ err }, 'terminal stream snapshot decode failed, fallback to plain text');
          bytes = new Uint8Array(0);
        }
      } else {
        bytes = snapshot;
      }

      this.chunks = [];
      this.writtenChunks = 0;
      this.totalBytes = 0;
      this.truncated = false;
      this.gap = false;
      this.decodedCache = null;
      this.fallbackCache = null;
      if (bytes.length > 0) this.pushRaw(bytes);
      this.watermark = Number.isFinite(seq) && seq > 0 ? seq : 0;
      this.terminal?.reset();
      await this.flush();
    });
  }

  /** 读取当前画面尾部窗口行（同步：写入已在 append/replace 内等待完成） */
  readLines(maxRenderLines = TERMINAL_STREAM_MAX_RENDER_LINES): TerminalLine[] {
    if (this.degraded || !this.terminal) {
      // 终端尚未初始化/降级：先以纯文本兜底，避免首帧空白（结果按版本缓存）
      if (!this.fallbackCache || this.fallbackCache.maxRenderLines !== maxRenderLines) {
        this.fallbackCache = {
          maxRenderLines,
          lines: finalizeLines(fallbackLines(this.decodeAll(), maxRenderLines), maxRenderLines),
        };
      }
      return this.fallbackCache.lines;
    }
    return finalizeLines(
      readBufferTail(this.terminal.buffer.active, maxRenderLines),
      maxRenderLines,
    );
  }

  private decodeAll(): string {
    if (this.chunks.length === 0) return '';
    if (this.decodedCache != null) return this.decodedCache;
    try {
      this.decodedCache = new TextDecoder().decode(concatBytes(this.chunks));
    } catch (err) {
      logger.warn({ err }, 'terminal stream decode failed');
      return '';
    }
    return this.decodedCache;
  }

  dispose(): void {
    this.disposed = true;
    this.repaintListeners.clear();
    this.terminal?.dispose();
    this.terminal = null;
    this.terminalPromise = null;
    this.chunks = [];
    this.decodedCache = null;
    this.fallbackCache = null;
  }
}
