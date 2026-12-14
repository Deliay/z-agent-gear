import { describe, expect, it } from 'vitest';
import { MAX_ANNOTATION_BODY_LENGTH, validateAnnotationBody } from '../annotation-limits';

describe('annotation-limits (T-MIA2)', () => {
  it('9,999 / 10,000 通过，10,001 失败，不截断', () => {
    expect(MAX_ANNOTATION_BODY_LENGTH).toBe(10_000);
    expect(validateAnnotationBody('a'.repeat(9_999))).toEqual({ ok: true, length: 9_999, limit: 10_000 });
    expect(validateAnnotationBody('a'.repeat(10_000))).toEqual({ ok: true, length: 10_000, limit: 10_000 });
    const body = 'a'.repeat(10_001);
    const result = validateAnnotationBody(body);
    expect(result).toEqual({ ok: false, length: 10_001, limit: 10_000 });
    expect(body.length).toBe(10_001);
  });

  it('按 trim 后长度校验', () => {
    const padded = `  ${'a'.repeat(10_000)}  `;
    expect(validateAnnotationBody(padded).ok).toBe(true);
    expect(validateAnnotationBody('   ').ok).toBe(false);
    expect(validateAnnotationBody('   ').length).toBe(0);
  });

  it('中文 / emoji 按码点计数', () => {
    expect(validateAnnotationBody('字'.repeat(10_000))).toEqual({ ok: true, length: 10_000, limit: 10_000 });
    expect(validateAnnotationBody('😀'.repeat(10_000)).length).toBe(10_000);
    expect(validateAnnotationBody('😀'.repeat(10_001)).ok).toBe(false);
  });
});
