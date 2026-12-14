import { describe, expect, it } from 'vitest';
import {
  buildEnvelope,
  INNER_HTML_MAX_LENGTH,
  isAllowedRect,
  isZagCommand,
  isZagEnvelope,
  isZagEvent,
  normalizeRect,
  SELECTOR_MAX_LENGTH,
  validateSelectPayload,
} from '../html-protocol';

describe('html-protocol（T-PROTO1~3）', () => {
  it('T-PROTO1 未知类型/版本不匹配/缺少标记/token 不匹配均被拒绝', () => {
    const valid = buildEnvelope('tok', 'zag:ping', {});
    expect(isZagEnvelope(valid)).toBe(true);
    expect(isZagEnvelope(valid, 'tok')).toBe(true);
    expect(isZagEnvelope(valid, 'other')).toBe(false);
    expect(isZagCommand(valid, 'tok')).toBe(true);
    expect(isZagEvent(valid, 'tok')).toBe(false);

    expect(isZagEnvelope({ ...valid, type: 'zag:unknown' })).toBe(false);
    expect(isZagEnvelope({ ...valid, v: 2 })).toBe(false);
    expect(isZagEnvelope({ ...valid, zagPreview: false })).toBe(false);
    expect(isZagEnvelope({ ...valid, token: '' })).toBe(false);
    expect(isZagEnvelope(null)).toBe(false);
    expect(isZagEvent(buildEnvelope('tok', 'zag:ready', { capabilities: {} }), 'tok')).toBe(true);
  });

  it('T-PROTO2 rect 非数值/NaN/Infinity/负尺寸丢弃', () => {
    expect(normalizeRect({ x: 1, y: 2, width: 30, height: 40 })).toEqual({ x: 1, y: 2, width: 30, height: 40 });
    expect(isAllowedRect({ x: 1, y: 2, width: 30, height: 40 })).toBe(true);
    expect(normalizeRect({ x: '1', y: 2, width: 30, height: 40 })).toBeNull();
    expect(normalizeRect({ x: NaN, y: 2, width: 30, height: 40 })).toBeNull();
    expect(normalizeRect({ x: 1, y: Infinity, width: 30, height: 40 })).toBeNull();
    expect(normalizeRect({ x: 1, y: 2, width: -1, height: 40 })).toBeNull();
    expect(normalizeRect(null)).toBeNull();
  });

  it('T-PROTO3 selector/innerHtml 超限被拒绝并映射 selector-invalid 语义', () => {
    const base = {
      selector: '#go',
      innerHtml: '<b>ok</b>',
      truncated: false,
      selected: true,
      rect: { x: 0, y: 0, width: 10, height: 10 },
    };
    expect(validateSelectPayload(base)).toEqual({ ok: true, payload: base });
    expect(validateSelectPayload({ ...base, selector: 'a'.repeat(SELECTOR_MAX_LENGTH + 1) }))
      .toEqual({ ok: false, reason: 'too-long' });
    expect(validateSelectPayload({ ...base, innerHtml: 'a'.repeat(INNER_HTML_MAX_LENGTH + 1) }))
      .toEqual({ ok: false, reason: 'too-long' });
    expect(validateSelectPayload({ ...base, selector: '' }))
      .toEqual({ ok: false, reason: 'syntax-error' });
    expect(validateSelectPayload({ ...base, rect: { x: 0, y: 0, width: '1', height: 10 } }))
      .toEqual({ ok: false, reason: 'syntax-error' });
  });
});
