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

    // 协议级：非法矩形丢弃为 null，但选择本身仍被接受
    const payload = {
      selector: '#go',
      innerHtml: '<b>ok</b>',
      truncated: false,
      selected: true,
      rect: { x: NaN, y: 0, width: 10, height: 10 },
    };
    expect(validateSelectPayload(payload)).toEqual({
      ok: true,
      payload: { ...payload, rect: null },
    });
    expect(validateSelectPayload({ ...payload, rect: { x: 0, y: 0, width: -1, height: 10 } })).toEqual({
      ok: true,
      payload: { ...payload, rect: null },
    });
    expect(validateSelectPayload({ ...payload, rect: 'bad' })).toEqual({
      ok: true,
      payload: { ...payload, rect: null },
    });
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

    // innerHtml 长度统一按码点：4000 个 emoji 合法，4001 个 emoji 超限
    const emoji4000 = '😀'.repeat(4000);
    const emojiAccepted = validateSelectPayload({ ...base, innerHtml: emoji4000 });
    expect(emojiAccepted.ok).toBe(true);
    if (emojiAccepted.ok) expect(emojiAccepted.payload.innerHtml).toBe(emoji4000);
    expect(validateSelectPayload({ ...base, innerHtml: '😀'.repeat(4001) }))
      .toEqual({ ok: false, reason: 'too-long' });
  });
});
