import { describe, expect, it } from 'vitest';
import {
  APP_COMPUTED_STYLE_KEYS,
  INNER_HTML_MAX_LENGTH,
  OUTER_HTML_MAX_LENGTH,
  SELECTOR_MAX_LENGTH,
  TEXT_SNIPPET_MAX_LENGTH,
  buildEnvelope,
  isAllowedRect,
  isZagCommand,
  isZagEnvelope,
  isZagEvent,
  normalizeRect,
  validateElementPickedPayload,
  validateRouteChangePayload,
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

function validPickedPayload(overrides: Record<string, unknown> = {}) {
  return {
    selector: '#save.btn-primary',
    tagName: 'button',
    id: 'save',
    classes: ['btn-primary'],
    textSnippet: '保存',
    outerHtmlSnippet: '<button id="save" class="btn-primary">保存</button>',
    innerHtml: '保存',
    truncated: false,
    computedStyles: { display: 'flex', color: 'rgb(0, 0, 0)', gap: '8px' },
    boundingRect: { x: 1, y: 2, width: 120, height: 36 },
    routeUrl: '/orders?status=open',
    selected: true,
    ...overrides,
  };
}

describe('html-protocol · 应用预览扩展（T-PROTO-APP）', () => {
  it('新命令/事件类型纳入信封判定，既有 HtmlPreview 类型兼容', () => {
    const inspectCommand = buildEnvelope('tok', 'zag:setInspectMode', { enabled: true });
    expect(isZagEnvelope(inspectCommand, 'tok')).toBe(true);
    expect(isZagCommand(inspectCommand, 'tok')).toBe(true);
    expect(isZagEvent(inspectCommand, 'tok')).toBe(false);

    const pickedEvent = buildEnvelope('tok', 'zag:element-picked', validPickedPayload());
    expect(isZagEvent(pickedEvent, 'tok')).toBe(true);
    expect(isZagCommand(pickedEvent, 'tok')).toBe(false);
    expect(isZagEvent(buildEnvelope('tok', 'zag:route-change', { routeUrl: '/x' }), 'tok')).toBe(true);
    expect(isZagEnvelope(buildEnvelope('tok', 'zag:ready', { capabilities: { inspect: true }, routeUrl: '/' }))).toBe(true);
  });

  it('validateElementPickedPayload 接受合法完整载荷，非法矩形降级 null', () => {
    const parsed = validateElementPickedPayload(validPickedPayload());
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.payload).toMatchObject(validPickedPayload());
      expect(parsed.payload.boundingRect).toEqual({ x: 1, y: 2, width: 120, height: 36 });
    }

    const badRect = validateElementPickedPayload(validPickedPayload({ boundingRect: { x: 'bad' } }));
    expect(badRect).toEqual({
      ok: true,
      payload: { ...validPickedPayload(), boundingRect: null },
    });
  });

  it('validateElementPickedPayload 超长/缺失/非法类型被拒绝', () => {
    expect(validateElementPickedPayload(null)).toEqual({ ok: false, reason: 'syntax-error' });
    expect(validateElementPickedPayload(validPickedPayload({ selector: '' }))).toEqual({ ok: false, reason: 'syntax-error' });
    expect(validateElementPickedPayload(validPickedPayload({ selector: 'a'.repeat(SELECTOR_MAX_LENGTH + 1) })))
      .toEqual({ ok: false, reason: 'too-long' });
    expect(validateElementPickedPayload(validPickedPayload({ outerHtmlSnippet: 'a'.repeat(OUTER_HTML_MAX_LENGTH + 1) })))
      .toEqual({ ok: false, reason: 'too-long' });
    expect(validateElementPickedPayload(validPickedPayload({ textSnippet: 'a'.repeat(TEXT_SNIPPET_MAX_LENGTH + 1) })))
      .toEqual({ ok: false, reason: 'too-long' });
    expect(validateElementPickedPayload(validPickedPayload({ tagName: '' }))).toEqual({ ok: false, reason: 'syntax-error' });
    expect(validateElementPickedPayload(validPickedPayload({ classes: ['a', 1] }))).toEqual({ ok: false, reason: 'syntax-error' });
    expect(validateElementPickedPayload(validPickedPayload({ selected: 'yes' }))).toEqual({ ok: false, reason: 'syntax-error' });
    expect(validateElementPickedPayload(validPickedPayload({ routeUrl: 42 }))).toEqual({ ok: false, reason: 'syntax-error' });
  });

  it('computedStyles 白名单：仅允许约定 4 组样式键且值为字符串', () => {
    expect(APP_COMPUTED_STYLE_KEYS).toContain('display');
    expect(APP_COMPUTED_STYLE_KEYS).toContain('flexDirection');
    expect(validateElementPickedPayload(validPickedPayload({
      computedStyles: { display: 'grid', gridTemplateColumns: '1fr 1fr' },
    })).ok).toBe(true);
    expect(validateElementPickedPayload(validPickedPayload({
      computedStyles: { unknownStyle: 'x' },
    }))).toEqual({ ok: false, reason: 'syntax-error' });
    expect(validateElementPickedPayload(validPickedPayload({
      computedStyles: { display: 1 },
    }))).toEqual({ ok: false, reason: 'syntax-error' });
    expect(validateElementPickedPayload(validPickedPayload({ computedStyles: 'display:flex' })))
      .toEqual({ ok: false, reason: 'syntax-error' });
  });

  it('validateRouteChangePayload 校验 routeUrl 字符串', () => {
    expect(validateRouteChangePayload({ routeUrl: '/orders?status=open' })).toEqual({
      ok: true,
      payload: { routeUrl: '/orders?status=open' },
    });
    expect(validateRouteChangePayload({ routeUrl: '' })).toEqual({ ok: false, reason: 'syntax-error' });
    expect(validateRouteChangePayload({ routeUrl: 1 })).toEqual({ ok: false, reason: 'syntax-error' });
    expect(validateRouteChangePayload(null)).toEqual({ ok: false, reason: 'syntax-error' });
  });
});
