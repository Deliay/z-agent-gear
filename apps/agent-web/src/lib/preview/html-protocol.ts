/**
 * HTML 预览父 ↔ iframe 消息协议 v1（提案 §3.2 / 实现计划 FE-5）。
 * 未知 type、版本不匹配、来源/token 不匹配一律静默忽略。
 */
export const ZAG_PREVIEW_VERSION = 1;
export const SELECTOR_MAX_LENGTH = 2048;
export const INNER_HTML_MAX_LENGTH = 4000;

export type ZagPreviewCommandType =
  | 'zag:setMode'
  | 'zag:clearSelection'
  | 'zag:clearLocate'
  | 'zag:syncHighlights'
  | 'zag:locate'
  | 'zag:ping';

export type ZagPreviewEventType =
  | 'zag:ready'
  | 'zag:select'
  | 'zag:scroll'
  | 'zag:locate-result'
  | 'zag:selector-invalid';

export type ZagPreviewMessageType = ZagPreviewCommandType | ZagPreviewEventType;

export interface ZagRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ZagCapabilities {
  annotate: boolean;
  locate: boolean;
  highlight: boolean;
}

export interface ZagSetModePayload {
  annotate: boolean;
  locate: boolean;
}

export interface ZagSyncHighlightsPayload {
  selected: string[];
  annotated: string[];
}

export interface ZagLocatePayload {
  selector: string;
  requestId: string;
}

export interface ZagReadyPayload {
  capabilities: ZagCapabilities;
}

export interface ZagSelectPayload {
  selector: string;
  innerHtml: string;
  truncated: boolean;
  selected: boolean;
  /** 非法矩形丢弃为 null（仍接受该次选择，弹层回退到按钮/容器锚定） */
  rect: ZagRect | null;
}

export interface ZagLocateResultPayload {
  requestId: string;
  status: 'located' | 'not-found';
}

export type ZagSelectorInvalidReason = 'round-trip-mismatch' | 'syntax-error' | 'too-long';

export interface ZagSelectorInvalidPayload {
  reason: ZagSelectorInvalidReason;
}

export interface ZagPreviewEnvelope<T = unknown> {
  zagPreview: true;
  v: 1;
  token: string;
  type: ZagPreviewMessageType;
  requestId?: string;
  payload?: T;
}

const COMMAND_TYPES = new Set<string>([
  'zag:setMode',
  'zag:clearSelection',
  'zag:clearLocate',
  'zag:syncHighlights',
  'zag:locate',
  'zag:ping',
]);

const EVENT_TYPES = new Set<string>([
  'zag:ready',
  'zag:select',
  'zag:scroll',
  'zag:locate-result',
  'zag:selector-invalid',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isZagEnvelope(value: unknown, expectedToken?: string): value is ZagPreviewEnvelope {
  if (!isPlainObject(value)) return false;
  if (value.zagPreview !== true) return false;
  if (value.v !== ZAG_PREVIEW_VERSION) return false;
  if (typeof value.token !== 'string' || value.token.length === 0) return false;
  if (expectedToken !== undefined && value.token !== expectedToken) return false;
  if (typeof value.type !== 'string' || !COMMAND_TYPES.has(value.type) && !EVENT_TYPES.has(value.type)) {
    return false;
  }
  if (value.requestId !== undefined && typeof value.requestId !== 'string') return false;
  if (value.payload !== undefined && !isPlainObject(value.payload)) return false;
  return true;
}

export function isZagCommand(value: unknown, expectedToken?: string): value is ZagPreviewEnvelope {
  return isZagEnvelope(value, expectedToken) && COMMAND_TYPES.has(value.type);
}

export function isZagEvent(value: unknown, expectedToken?: string): value is ZagPreviewEnvelope {
  return isZagEnvelope(value, expectedToken) && EVENT_TYPES.has(value.type);
}

export function buildEnvelope<T = unknown>(
  token: string,
  type: ZagPreviewMessageType,
  payload?: T,
  requestId?: string,
): ZagPreviewEnvelope<T> {
  const envelope: ZagPreviewEnvelope<T> = {
    zagPreview: true,
    v: ZAG_PREVIEW_VERSION,
    token,
    type,
  };
  if (requestId !== undefined) envelope.requestId = requestId;
  if (payload !== undefined) envelope.payload = payload;
  return envelope;
}

export function normalizeRect(value: unknown): ZagRect | null {
  if (!isPlainObject(value)) return null;
  const { x, y, width, height } = value;
  if (
    typeof x !== 'number' || !Number.isFinite(x) ||
    typeof y !== 'number' || !Number.isFinite(y) ||
    typeof width !== 'number' || !Number.isFinite(width) ||
    typeof height !== 'number' || !Number.isFinite(height)
  ) {
    return null;
  }
  if (width < 0 || height < 0) return null;
  return { x, y, width, height };
}

export function isAllowedRect(value: unknown): value is ZagRect {
  return normalizeRect(value) !== null;
}

/** 码点长度（与 sanitizeInnerHtml 的 Array.from 截断口径一致） */
export function codePointLength(value: string): number {
  return Array.from(value).length;
}

export type SelectPayloadValidation =
  | { ok: true; payload: ZagSelectPayload }
  | { ok: false; reason: ZagSelectorInvalidReason };

export function validateSelectPayload(value: unknown): SelectPayloadValidation {
  if (!isPlainObject(value)) return { ok: false, reason: 'syntax-error' };
  const { selector, innerHtml, truncated, selected, rect } = value;
  if (typeof selector !== 'string' || selector.length === 0) {
    return { ok: false, reason: 'syntax-error' };
  }
  if (codePointLength(selector) > SELECTOR_MAX_LENGTH) return { ok: false, reason: 'too-long' };
  if (typeof innerHtml !== 'string') return { ok: false, reason: 'syntax-error' };
  if (codePointLength(innerHtml) > INNER_HTML_MAX_LENGTH) return { ok: false, reason: 'too-long' };
  if (typeof truncated !== 'boolean' || typeof selected !== 'boolean') {
    return { ok: false, reason: 'syntax-error' };
  }
  // 非法 rect 只丢弃矩形，不拒绝选择
  const normalized = normalizeRect(rect);
  return {
    ok: true,
    payload: {
      selector,
      innerHtml,
      truncated,
      selected,
      rect: normalized,
    },
  };
}

export function isSelectorInvalidReason(value: unknown): value is ZagSelectorInvalidReason {
  return value === 'round-trip-mismatch' || value === 'syntax-error' || value === 'too-long';
}
