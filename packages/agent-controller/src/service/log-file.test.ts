import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { followLogFile, readLogTail, readLogTailWithOffset, rotateLogFile, LOG_MAX_BYTES } from './log-file.js';

describe('日志轮转与跟踪（T-SVC7 / D9）', () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'zag-log-'));
    file = join(dir, 'agent-gear.log');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('未达阈值不轮转；超阈值轮转 .1~.3 且保留上限', () => {
    writeFileSync(file, 'small', 'utf-8');
    expect(rotateLogFile(file, LOG_MAX_BYTES, 3)).toBe(false);

    writeFileSync(file, 'x'.repeat(32), 'utf-8');
    writeFileSync(`${file}.1`, 'old1', 'utf-8');
    writeFileSync(`${file}.2`, 'old2', 'utf-8');
    writeFileSync(`${file}.3`, 'old3', 'utf-8');
    expect(rotateLogFile(file, 16, 3)).toBe(true);
    expect(existsSync(`${file}.1`)).toBe(true);
    expect(readFileSync(`${file}.1`, 'utf-8')).toBe('x'.repeat(32));
    expect(readFileSync(`${file}.2`, 'utf-8')).toBe('old1');
    expect(readFileSync(`${file}.3`, 'utf-8')).toBe('old2');
    expect(statSync(file).size).toBe(0);
  });

  it('readLogTail 输出末尾 N 行', () => {
    writeFileSync(file, 'a\nb\nc\n', 'utf-8');
    expect(readLogTail(file, 2)).toBe('b\nc\n');
    expect(readLogTail(join(dir, 'missing.log'))).toBe('');
  });

  it('followLogFile 增量输出并在轮转后切到新文件', async () => {
    writeFileSync(file, 'first\n', 'utf-8');
    const chunks: string[] = [];
    let steps = 0;
    let clock = 0;
    await followLogFile(file, {
      intervalMs: 1,
      write: (chunk) => chunks.push(chunk),
      now: () => clock,
      maxDurationMs: 5,
      sleep: async () => {
        steps += 1;
        clock += 1;
        if (steps === 1) {
          writeFileSync(file, 'second\n', { flag: 'a' });
        }
        if (steps === 2) {
          // 模拟轮转：旧文件改名为 .1，新文件重新写
          writeFileSync(`${file}.1`, readFileSync(file));
          writeFileSync(file, 'rotated\n');
        }
      },
    });
    const output = chunks.join('');
    expect(output).toContain('first');
    expect(output).toContain('second');
    expect(output).toContain('rotated');
  });

  it('tail 后从返回偏移继续跟踪：不重复输出已打印内容', async () => {
    writeFileSync(file, 'existing-1\nexisting-2\n', 'utf-8');
    const tail = readLogTailWithOffset(file);
    expect(tail.text).toBe('existing-1\nexisting-2\n');
    const chunks: string[] = [];
    let clock = 0;
    await followLogFile(file, {
      intervalMs: 1,
      startOffset: tail.offset,
      write: (chunk) => chunks.push(chunk),
      now: () => clock,
      maxDurationMs: 4,
      sleep: async () => {
        clock += 1;
        if (clock === 1) writeFileSync(file, 'appended\n', { flag: 'a' });
      },
    });
    expect(chunks.join('')).toBe('appended\n');
  });

  it('以下一轮内容不重复输出（偏移记忆）', async () => {
    writeFileSync(file, 'line1\n', 'utf-8');
    const chunks: string[] = [];
    let clock = 0;
    await followLogFile(file, {
      intervalMs: 1,
      write: (chunk) => chunks.push(chunk),
      now: () => clock,
      maxDurationMs: 6,
      sleep: async () => {
        clock += 1;
      },
    });
    expect(chunks.join('')).toBe('line1\n');
  });
});
