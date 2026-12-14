import { describe, it, expect } from 'vitest';
import {
  ReviewValidationError,
  SESSION_REVIEW_MAX_COMMENTS_PER_FILE,
  SESSION_REVIEW_MAX_COMMENTS_TOTAL,
  SESSION_REVIEW_MAX_PAYLOAD_BYTES,
  SESSION_REVIEW_MAX_TEXT_CHARS,
  validateReviewSubmission,
} from './session-review-validation.js';

/**
 * T-RLH1~10：Review 提交载荷纯函数校验（结构 / 键域归一 / 值 / 数量 / 文本 / 字节 / 白名单）。
 * 纯函数无 IO，断言只看返回值与冻结文案。
 */
const allowedFiles = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts'];

function expectRejected(fileReviews: unknown, message: string, comment?: string | null) {
  const result = validateReviewSubmission({ fileReviews, comment, allowedFiles });
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.message).toBe(message);
}

function comments(count: number, body = 'x'): Array<Record<string, unknown>> {
  return Array.from({ length: count }, (_, index) => ({ id: `c${index}`, body }));
}

describe('validateReviewSubmission（T-RLH1~10）', () => {
  it('T-RLH1 顶层结构：数组/字符串/null 拒绝，object 原型与 null 原型通过，{} 通过', () => {
    expectRejected([], 'fileReviews must be a plain object');
    expectRejected('x', 'fileReviews must be a plain object');
    expectRejected(null, 'fileReviews must be a plain object');

    const plain = validateReviewSubmission({ fileReviews: {}, allowedFiles });
    expect(plain.ok).toBe(true);

    const nullProto = Object.create(null) as Record<string, unknown>;
    nullProto['src/a.ts'] = [];
    const withNullProto = validateReviewSubmission({ fileReviews: nullProto, allowedFiles });
    expect(withNullProto.ok).toBe(true);
  });

  it('T-RLH2 键域与归一：./ 与反斜杠命中、未知键拒绝、归一键冲突拒绝、越界拒绝、长键截断 200', () => {
    const normalized = validateReviewSubmission({
      fileReviews: { './src/a.ts': [], 'src\\b.ts': [] },
      allowedFiles,
    });
    expect(normalized.ok).toBe(true);
    if (normalized.ok) {
      expect(Object.keys(normalized.value.fileReviews)).toEqual(['src/a.ts', 'src/b.ts']);
    }

    expectRejected(
      { 'src/unknown.ts': [] },
      'fileReviews contains unknown file path: src/unknown.ts',
    );

    expectRejected(
      { './src/a.ts': [], 'src/a.ts': [] },
      'duplicate file path after normalization: src/a.ts',
    );

    expectRejected(
      { '/etc/passwd': [] },
      'fileReviews contains unknown file path: /etc/passwd',
    );
    expectRejected(
      { '../outside.ts': [] },
      'fileReviews contains unknown file path: ../outside.ts',
    );

    const longKey = `src/${'a'.repeat(260)}.ts`;
    const longResult = validateReviewSubmission({ fileReviews: { [longKey]: [] }, allowedFiles });
    expect(longResult.ok).toBe(false);
    if (!longResult.ok) {
      expect(longResult.message).toHaveLength(
        'fileReviews contains unknown file path: '.length + 200,
      );
      expect(longResult.message).not.toContain('\n');
    }
  });

  it('T-RLH3 值/元素/正文类型：冻结文案', () => {
    expectRejected(
      { 'src/a.ts': 'x' },
      'fileReviews value must be an array: src/a.ts',
    );
    expectRejected(
      { 'src/a.ts': ['x'] },
      'comment must be a plain object: src/a.ts',
    );
    expectRejected(
      { 'src/a.ts': [{ id: 'c1', body: 1 }] },
      'comment body must be a string: src/a.ts',
    );
  });

  it('T-RLH4 单文件数量：100 通过，101 拒绝', () => {
    const ok = validateReviewSubmission({
      fileReviews: { 'src/a.ts': comments(SESSION_REVIEW_MAX_COMMENTS_PER_FILE) },
      allowedFiles,
    });
    expect(ok.ok).toBe(true);

    expectRejected(
      { 'src/a.ts': comments(SESSION_REVIEW_MAX_COMMENTS_PER_FILE + 1) },
      'too many comments for file: src/a.ts (max 100)',
    );
  });

  it('T-RLH5 总数量：500 通过，501 拒绝', () => {
    const total = SESSION_REVIEW_MAX_COMMENTS_TOTAL;
    const ok = validateReviewSubmission({
      fileReviews: {
        'src/a.ts': comments(100),
        'src/b.ts': comments(100),
        'src/c.ts': comments(100),
        'src/d.ts': comments(100),
        'src/e.ts': comments(100),
      },
      allowedFiles,
    });
    expect(ok.ok).toBe(true);
    expect(total).toBe(500);

    expectRejected(
      {
        'src/a.ts': comments(100),
        'src/b.ts': comments(100),
        'src/c.ts': comments(100),
        'src/d.ts': comments(100),
        'src/e.ts': comments(100),
        'src/f.ts': comments(1),
      },
      'too many comments (max 500)',
    );
  });

  it('T-RLH6 文本长度：10000 通过，10001 拒绝（正文 / 总体意见）', () => {
    const exact = validateReviewSubmission({
      fileReviews: { 'src/a.ts': [{ id: 'c1', body: 'x'.repeat(SESSION_REVIEW_MAX_TEXT_CHARS) }] },
      comment: 'y'.repeat(SESSION_REVIEW_MAX_TEXT_CHARS),
      allowedFiles,
    });
    expect(exact.ok).toBe(true);

    expectRejected(
      { 'src/a.ts': [{ id: 'c1', body: 'x'.repeat(SESSION_REVIEW_MAX_TEXT_CHARS + 1) }] },
      'comment body too long (max 10000 characters)',
    );
    expectRejected(
      { 'src/a.ts': [] },
      'comment too long (max 10000 characters)',
      'y'.repeat(SESSION_REVIEW_MAX_TEXT_CHARS + 1),
    );
  });

  it('T-RLH7 字节优先与总字节：畸形超大载荷先于遍历拒绝；恰 256KiB 通过、+1 拒绝', () => {
    // 数组元素不是 plain object，但载荷已超字节上限 → 必须返回字节错误而不是结构错误
    const oversizedMalformed = {
      'src/a.ts': 'x'.repeat(SESSION_REVIEW_MAX_PAYLOAD_BYTES + 32),
    };
    expectRejected(
      oversizedMalformed,
      `review payload too large (max ${SESSION_REVIEW_MAX_PAYLOAD_BYTES} bytes)`,
    );

    // 构造恰好在字节上限内（ASCII 精确控制，正文分片保持每条 ≤10000 码点、总量 ≤500）
    const payloadFiles = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'];
    const makePayload = (fill: number) => {
      let remaining = fill;
      const payload: Record<string, Array<Record<string, unknown>>> = {};
      for (const file of payloadFiles) {
        payload[file] = Array.from({ length: 100 }, (_, index) => {
          const chunk = Math.min(remaining, SESSION_REVIEW_MAX_TEXT_CHARS);
          remaining -= chunk;
          return { id: `c${index}`, body: 'x'.repeat(chunk) };
        });
      }
      return payload;
    };
    const overhead = Buffer.byteLength(JSON.stringify(makePayload(0)), 'utf8');
    const exactPayload = makePayload(SESSION_REVIEW_MAX_PAYLOAD_BYTES - overhead);
    expect(Buffer.byteLength(JSON.stringify(exactPayload), 'utf8')).toBe(
      SESSION_REVIEW_MAX_PAYLOAD_BYTES,
    );
    expect(
      validateReviewSubmission({ fileReviews: exactPayload, allowedFiles }).ok,
    ).toBe(true);

    const overPayload = makePayload(SESSION_REVIEW_MAX_PAYLOAD_BYTES - overhead + 1);
    expectRejected(
      overPayload,
      `review payload too large (max ${SESSION_REVIEW_MAX_PAYLOAD_BYTES} bytes)`,
    );
  });

  it('T-RLH8 码点计数：中文/emoji 按 Unicode 码点（不因 UTF-16 代理对提前判超）', () => {
    const emoji = '😀'.repeat(SESSION_REVIEW_MAX_TEXT_CHARS);
    const ok = validateReviewSubmission({
      fileReviews: { 'src/a.ts': [{ id: 'c1', body: emoji }] },
      allowedFiles,
    });
    expect(ok.ok).toBe(true);

    expectRejected(
      { 'src/a.ts': [{ id: 'c1', body: `${emoji}😀` }] },
      'comment body too long (max 10000 characters)',
    );
  });

  it('T-RLH9 白名单拷贝：保留 id/anchor/body/createdAt，丢弃未知字段，不修改原对象', () => {
    const original = {
      id: 'c1',
      anchor: { kind: 'code' },
      body: 'fix',
      createdAt: '2026-11-05T00:00:00Z',
      extra: 'drop',
      secret: { token: 'nope' },
    };
    const fileReviews = { 'src/a.ts': [original] };
    const result = validateReviewSubmission({ fileReviews, allowedFiles });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.fileReviews['src/a.ts']).toEqual([
        {
          id: 'c1',
          anchor: { kind: 'code' },
          body: 'fix',
          createdAt: '2026-11-05T00:00:00Z',
        },
      ]);
    }
    expect(original).toHaveProperty('extra', 'drop');
    expect(original).toHaveProperty('secret');
  });

  it('T-RLH10 错误类型：ReviewValidationError.code=BAD_USER_INPUT', () => {
    const err = new ReviewValidationError('boom');
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('BAD_USER_INPUT');
    expect(err.message).toBe('boom');
  });

  it('T-RLH10b 失败 code 归类（structure/path/value/count/text/size）', () => {
    const codeOf = (fileReviews: unknown, comment?: string | null) => {
      const result = validateReviewSubmission({ fileReviews, comment, allowedFiles });
      return result.ok ? 'ok' : result.code;
    };
    expect(codeOf([])).toBe('structure');
    expect(
      codeOf({ 'src/a.ts': 'x'.repeat(SESSION_REVIEW_MAX_PAYLOAD_BYTES + 32) }),
    ).toBe('size');
    expect(codeOf({ 'src/unknown.ts': [] })).toBe('path');
    expect(codeOf({ 'src/a.ts': 'x' })).toBe('value');
    expect(codeOf({ 'src/a.ts': comments(101) })).toBe('count');
    expect(codeOf({ 'src/a.ts': [{ id: 'c1', body: 'x'.repeat(10_001) }] })).toBe('text');
  });

  it('T-RLH10c 原型键（__proto__/constructor）不被静默丢弃', () => {
    const fileReviews = Object.fromEntries([
      ['__proto__', []],
      ['constructor', []],
      ['src/a.ts', []],
    ]);
    const result = validateReviewSubmission({
      fileReviews,
      allowedFiles: ['__proto__', 'constructor', 'src/a.ts'],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      for (const key of ['__proto__', 'constructor', 'src/a.ts']) {
        expect(Object.prototype.hasOwnProperty.call(result.value.fileReviews, key)).toBe(true);
        expect(result.value.fileReviews[key]).toEqual([]);
      }
    }
  });
});
