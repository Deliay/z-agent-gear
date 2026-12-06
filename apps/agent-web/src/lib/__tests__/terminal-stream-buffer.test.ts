import { describe, expect, it } from 'vitest';
import {
  TerminalStreamBuffer,
  type TerminalLoader,
  type TerminalStreamBatch,
} from '../terminal-stream-buffer';
import type { TerminalLine } from '../terminal-buffer';
import { TERMINAL_THEME } from '../terminal-theme';

function lineText(line: TerminalLine): string {
  return line.spans.map((span) => span.text).join('');
}

function textOf(lines: TerminalLine[]): string {
  return lines.map(lineText).join('\n');
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function batch(seq: number, ...chunks: string[]): TerminalStreamBatch {
  return { seq, chunks };
}

describe('terminal-stream-buffer (T-TSW)', () => {
  it('T-TSW1 appendBytes 逐块写入保留 parser 状态，切断 UTF-8/ANSI 不乱码', async () => {
    const buffer = new TerminalStreamBuffer();
    // 把一个 SGR 起始序列与多字节中文从中间切开
    const full = encode('\u001b[31m颜色\r\n正常\u001b[0m');
    const redStart = 1;
    await buffer.appendBytes(full.subarray(0, redStart));
    await buffer.appendBytes(full.subarray(redStart, 4));
    await buffer.appendBytes(full.subarray(4));

    const lines = buffer.readLines();
    const text = textOf(lines);
    expect(text).toContain('颜色');
    expect(text).toContain('正常');
    // 无 UTF-8 替换字符（乱码）
    expect(text).not.toContain('\uFFFD');

    const redSpan = lines
      .flatMap((line) => line.spans)
      .find((span) => span.text.includes('颜色'));
    expect(redSpan?.style.fg).toBe(TERMINAL_THEME.palette[1]);
    buffer.dispose();
  });

  it('T-TSW1b 分块写入跨越 SGR 边界仍保留样式状态', async () => {
    const buffer = new TerminalStreamBuffer();
    await buffer.appendBytes(new Uint8Array(0));
    await buffer.appendBytes(encode('\u001b[32m'));
    await buffer.appendBytes(encode('green'));
    await buffer.appendBytes(encode('\u001b[0m plain'));

    const lines = buffer.readLines();
    const spans = lines.flatMap((line) => line.spans);
    expect(spans.find((span) => span.text.includes('green'))?.style.fg).toBe(
      TERMINAL_THEME.palette[2],
    );
    buffer.dispose();
  });

  it('T-TSW1c base64 批次在多字节码点内部切分仍完整还原（D-3/R5）', async () => {
    const buffer = new TerminalStreamBuffer();
    const text = 'pre中文post\r\n';
    const bytes = encode(text);
    const prefixBytes = encode('pre').length;
    // 在「中」的 3 字节 UTF-8 码点内部切开（prefix + 1 字节）
    const cut = prefixBytes + 1;
    expect(bytes[prefixBytes]).toBe(0xe4);

    const first = await buffer.appendBatch({ seq: 1, chunks: [base64(bytes.subarray(0, cut))] });
    const second = await buffer.appendBatch({ seq: 2, chunks: [base64(bytes.subarray(cut))] });
    expect(first).toMatchObject({ applied: true, gap: false });
    expect(second).toMatchObject({ applied: true, gap: false });

    const rendered = textOf(buffer.readLines());
    expect(rendered).toContain('pre中文post');
    expect(rendered).not.toContain('\uFFFD');
    buffer.dispose();
  });

  it('T-TSW2 replaceSnapshot 全量替换（reset + write）并同步 seq 水位', async () => {
    const buffer = new TerminalStreamBuffer();
    await buffer.appendBytes(encode('old output\n'));
    expect(textOf(buffer.readLines())).toContain('old output');

    await buffer.replaceSnapshot(base64(encode('new snapshot\n')), 7);
    const text = textOf(buffer.readLines());
    expect(text).toContain('new snapshot');
    expect(text).not.toContain('old output');
    expect(buffer.lastSeq).toBe(7);
    buffer.dispose();
  });

  it('T-TSW2b skipIfAhead 排队期间水位已推进时放弃旧快照（不丢实时输出）', async () => {
    const buffer = new TerminalStreamBuffer();
    await buffer.appendBatch(batch(3, base64(encode('live-output'))));

    await buffer.replaceSnapshot(base64(encode('stale-snapshot')), 2, { skipIfAhead: true });

    const text = textOf(buffer.readLines());
    expect(text).toContain('live-output');
    expect(text).not.toContain('stale-snapshot');
    expect(buffer.lastSeq).toBe(3);
    buffer.dispose();
  });

  it('T-TSW3 seq 去重与缺口标记、droppedBytes 累计', async () => {
    const buffer = new TerminalStreamBuffer();
    const first = await buffer.appendBatch(batch(1, base64(encode('a'))));
    expect(first).toMatchObject({ applied: true, gap: false, duplicate: false });

    const duplicate = await buffer.appendBatch(batch(1, base64(encode('b'))));
    expect(duplicate.duplicate).toBe(true);
    expect(duplicate.applied).toBe(false);
    expect(textOf(buffer.readLines())).not.toContain('b');

    const gap = await buffer.appendBatch({ seq: 3, chunks: [base64(encode('c'))], droppedBytes: 12 });
    expect(gap.gap).toBe(true);
    expect(buffer.hasGap).toBe(true);
    expect(buffer.dropped).toBe(12);
    expect(textOf(buffer.readLines())).toContain('a');
    expect(textOf(buffer.readLines())).toContain('c');
    expect(buffer.lastSeq).toBe(3);

    // 快照重建清空缺口标记
    await buffer.replaceSnapshot(base64(encode('snapshot')), 3);
    expect(buffer.hasGap).toBe(false);
    buffer.dispose();
  });

  it('T-TSW3b 超过单终端字节上限时保留尾部并标记截断', async () => {
    const buffer = new TerminalStreamBuffer({ maxBytes: 32 });
    await buffer.appendBytes(encode('HEAD-'.repeat(10)));
    await buffer.appendBytes(encode('TAIL'));

    expect(buffer.isTruncated).toBe(true);
    expect(buffer.sizeBytes).toBeLessThanOrEqual(32);
    const text = textOf(buffer.readLines());
    expect(text).toContain('TAIL');
    expect(text).not.toContain('HEAD-HEAD-HEAD-HEAD-HEAD-HEAD-HEAD-HEAD-');
    buffer.dispose();
  });

  it('T-TSW4 初始化失败/非法序列降级为纯文本，不 reject 不崩溃', async () => {
    const failingLoader: TerminalLoader = async () => {
      throw new Error('xterm unavailable');
    };
    const buffer = new TerminalStreamBuffer({}, failingLoader);
    await expect(
      buffer.appendBytes(encode('\u001b[31mred\u001b[0m ok')),
    ).resolves.toBeUndefined();
    expect(buffer.isDegraded).toBe(true);
    const text = textOf(buffer.readLines());
    expect(text).toContain('red ok');
    expect(text).not.toContain('\u001b');

    await expect(
      buffer.appendBatch({ seq: 1, chunks: ['%%%not-base64%%%'] }),
    ).resolves.toMatchObject({ applied: true });
    expect(() => buffer.readLines()).not.toThrow();
    buffer.dispose();
  });
});
