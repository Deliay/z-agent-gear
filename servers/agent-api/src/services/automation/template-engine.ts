import {
  FRAGMENT_ELEMENT_MAX_COUNT,
  FRAGMENT_VALUE_MAX_LENGTH,
  applyFormat,
  renderFragments,
  validateFragments,
  type Fragment,
  type FragmentFormat,
} from '../fragment-render.js';
import { AutomationError, AUTOMATION_ERROR_CODES } from './errors.js';

export const AUTOMATION_TEMPLATE_MAX_LENGTH = 16_384;
export const AUTOMATION_DEDUPE_EXPR_MAX_LENGTH = 512;
export const AUTOMATION_DEDUPE_KEY_MAX_LENGTH = 128;
export const AUTOMATION_RENDER_MAX_LENGTH = 32_000;
export const AUTOMATION_RENDER_TRUNCATED_SUFFIX = '\n\n[... 内容已按自动化长度上限截断]';
export const AUTOMATION_RENDER_EFFECTIVE_BUDGET =
  AUTOMATION_RENDER_MAX_LENGTH - AUTOMATION_RENDER_TRUNCATED_SUFFIX.length;
export const AUTOMATION_PLACEHOLDER_MAX_DEPTH = 12;

const ALLOWED_NAMESPACES = new Set(['payload', 'headers', 'trigger', 'meta']);
const FORBIDDEN_PATH_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
]);
/** 强制从 headers.* 剥离的鉴权/签名头（防提示词注入回显凭据）。 */
export const STRIPPED_HEADERS = new Set([
  'authorization',
  'cookie',
  'x-zag-signature-256',
  'x-gitlab-token',
  'linear-signature',
  'x-hub-signature',
  'x-hub-signature-256',
  'proxy-authorization',
  'x-api-key',
]);

export interface TemplateRenderContext {
  payload: unknown;
  headers: Record<string, unknown>;
  trigger: { id: string; name: string; kind: string };
  meta: { triggeredAt: string; source: string; scheduledAt?: string };
  /** 本次触发器配置的实际签名头（统一小写后强制剥离，防自定义头泄露密钥）。 */
  strippedHeaders?: string[];
}

interface PathSegment {
  key?: string;
  index?: number;
}

interface PathSpec {
  raw: string;
  namespace: string;
  segments: PathSegment[];
}

type CompiledPart =
  | { kind: 'plain'; value: string }
  | { kind: 'param'; paramKey: string; spec: PathSpec; format: FragmentFormat };

export interface CompiledTemplate {
  source: string;
  parts: CompiledPart[];
  hasPlaceholders: boolean;
  fragmentCount: number;
}

export interface AutomationRenderResult {
  text: string;
  truncated: boolean;
}

function invalidTemplate(detail?: string): never {
  throw new AutomationError(
    AUTOMATION_ERROR_CODES.invalidTemplate,
    detail ? `invalid template: ${detail}` : undefined,
  );
}

function parsePathSpec(raw: string): PathSpec {
  const trimmed = raw.trim();
  if (!trimmed) invalidTemplate('empty placeholder path');
  const segments: PathSegment[] = [];
  let depth = 0;
  let namespace = '';
  const parts = trimmed.split('.');
  parts.forEach((part, partIndex) => {
    const match = /^([A-Za-z0-9_-]+)((?:\[[0-9]{1,3}\])*)$/.exec(part);
    if (!match) invalidTemplate(`invalid path segment: ${part}`);
    const key = match[1]!;
    if (FORBIDDEN_PATH_KEYS.has(key)) invalidTemplate(`forbidden path key: ${key}`);
    if (partIndex === 0) {
      if (!ALLOWED_NAMESPACES.has(key)) invalidTemplate(`unsupported namespace: ${key}`);
      namespace = key;
    }
    segments.push({ key });
    depth += 1;
    const indexes = match[2] ? match[2].match(/\[([0-9]{1,3})\]/g) ?? [] : [];
    for (const indexToken of indexes) {
      const value = Number(indexToken.slice(1, -1));
      if (!Number.isInteger(value) || value < 0 || value > 999) {
        invalidTemplate('array index out of bounds');
      }
      segments.push({ index: value });
      depth += 1;
    }
    if (depth > AUTOMATION_PLACEHOLDER_MAX_DEPTH) invalidTemplate('path too deep');
  });
  if (!namespace) invalidTemplate('missing namespace');
  return { raw: trimmed, namespace, segments };
}

function isStrippedHeader(ctx: TemplateRenderContext, key: string): boolean {
  if (STRIPPED_HEADERS.has(key)) return true;
  return (ctx.strippedHeaders ?? []).some((header) => String(header).toLowerCase() === key);
}

function lookupPath(ctx: TemplateRenderContext, spec: PathSpec): unknown {
  let current: unknown;
  const [namespaceSegment, ...rest] = spec.segments;
  if (!namespaceSegment?.key) return undefined;
  let propertySegments: PathSegment[];
  if (spec.namespace === 'payload') {
    current = ctx.payload;
    propertySegments = rest;
  } else if (spec.namespace === 'headers') {
    const [headerSegment, ...remaining] = rest;
    if (!headerSegment?.key) return undefined;
    const key = headerSegment.key.toLowerCase();
    if (isStrippedHeader(ctx, key)) return undefined;
    current = ctx.headers?.[key];
    propertySegments = remaining;
  } else if (spec.namespace === 'trigger') {
    current = ctx.trigger;
    propertySegments = rest;
  } else {
    current = ctx.meta;
    propertySegments = rest;
  }

  for (const segment of propertySegments) {
    if (segment.index !== undefined) {
      if (!Array.isArray(current)) return undefined;
      current = current[segment.index];
      continue;
    }
    if (segment.key !== undefined) {
      if (FORBIDDEN_PATH_KEYS.has(segment.key)) return undefined;
      if (!current || typeof current !== 'object') return undefined;
      if (!Object.prototype.hasOwnProperty.call(current, segment.key)) return undefined;
      current = (current as Record<string, unknown>)[segment.key];
    }
  }
  return current;
}

function pushPlainChunks(parts: CompiledPart[], value: string): void {
  if (!value) return;
  for (let offset = 0; offset < value.length; offset += FRAGMENT_VALUE_MAX_LENGTH) {
    parts.push({ kind: 'plain', value: value.slice(offset, offset + FRAGMENT_VALUE_MAX_LENGTH) });
  }
}

/**
 * 编译自动化模板：仅允许 `{{ [json:|uri:]path }}` 安全点路径；静态文本按 ≤4096 自动分片。
 * 保存期调用以校验语法、原型链拦截、总片段数 ≤200。
 */
export function compileAutomationTemplate(source: string): CompiledTemplate {
  if (typeof source !== 'string') invalidTemplate('template must be a string');
  if (source.length > AUTOMATION_TEMPLATE_MAX_LENGTH) invalidTemplate('template too long');
  const parts: CompiledPart[] = [];
  let cursor = 0;
  let paramSeq = 0;
  let hasPlaceholders = false;
  const placeholderRe = /\{\{\s*((?:(?:json|uri)\s*:\s*)?[^{}]+?)\s*\}\}/g;
  let match: RegExpExecArray | null;
  let plainSinceLast = '';

  const flushBefore = (upTo: number) => {
    const staticText = source.slice(cursor, upTo);
    if (staticText.includes('{{') || staticText.includes('}}')) invalidTemplate('unbalanced placeholder');
    plainSinceLast += staticText;
    cursor = upTo;
  };

  while ((match = placeholderRe.exec(source)) !== null) {
    flushBefore(match.index);
    pushPlainChunks(parts, plainSinceLast);
    plainSinceLast = '';
    const content = match[1]!.trim();
    const formatMatch = /^(?:(json|uri)\s*:\s*)?(.+)$/.exec(content);
    if (!formatMatch) invalidTemplate('invalid placeholder syntax');
    const format: FragmentFormat =
      formatMatch[1] === 'json' ? 'Json' : formatMatch[1] === 'uri' ? 'Uri' : 'Generic';
    const spec = parsePathSpec(formatMatch[2]!);
    parts.push({ kind: 'param', paramKey: `p${paramSeq}`, spec, format });
    paramSeq += 1;
    hasPlaceholders = true;
    cursor = match.index + match[0].length;
  }
  const tail = source.slice(cursor);
  if (tail.includes('{{') || tail.includes('}}')) invalidTemplate('unbalanced placeholder');
  plainSinceLast += tail;
  pushPlainChunks(parts, plainSinceLast);

  const fragmentCount = parts.length;
  if (fragmentCount > FRAGMENT_ELEMENT_MAX_COUNT) invalidTemplate('too many template fragments');

  // 经唯一渲染契约 validateFragments 形状预校验（构造占位 Fragment，不执行取值）
  const shapeFragments: Fragment[] = parts.map((part) =>
    part.kind === 'plain'
      ? { type: 'Plain', value: part.value, format: 'Generic' }
      : { type: 'Parameter', value: part.paramKey, format: part.format },
  );
  try {
    validateFragments(shapeFragments);
  } catch {
    invalidTemplate('fragment validation failed');
  }

  return { source, parts, hasPlaceholders, fragmentCount };
}

export function validateAutomationTemplate(source: string | null | undefined): CompiledTemplate | null {
  if (source === null || source === undefined || source === '') return null;
  return compileAutomationTemplate(source);
}

/**
 * 解析去重键表达式：纯路径（`payload.issue.id`）或模板串（`gitlab:{{payload.id}}`）。
 */
export function compileDedupeKeyExpr(expr: string | null | undefined): CompiledTemplate | null {
  if (expr === null || expr === undefined) return null;
  const trimmed = typeof expr === 'string' ? expr.trim() : '';
  if (!trimmed) return null;
  if (trimmed.length > AUTOMATION_DEDUPE_EXPR_MAX_LENGTH) invalidTemplate('dedupe key expression too long');
  if (trimmed.includes('{{') || trimmed.includes('}}')) {
    return compileAutomationTemplate(trimmed);
  }
  // 纯路径：直接按占位符语法解析（非法路径/命名空间抛 AUTOMATION_INVALID_TEMPLATE）
  return compileAutomationTemplate(`{{${trimmed}}}`);
}

function resolveParam(raw: unknown, format: FragmentFormat, paramKey: string): {
  fragment: Fragment;
  value: string;
  rendered: string;
} {
  if (raw === null || raw === undefined) {
    if (format === 'Json') {
      return {
        fragment: { type: 'Plain', value: 'null', format: 'Generic' },
        value: '',
        rendered: 'null',
      };
    }
    return {
      fragment: { type: 'Plain', value: '', format: 'Generic' },
      value: '',
      rendered: '',
    };
  }
  if (typeof raw === 'object') {
    const serialized = JSON.stringify(raw) ?? 'null';
    if (format === 'Uri') {
      return {
        fragment: { type: 'Parameter', value: paramKey, format: 'Uri' },
        value: serialized,
        rendered: applyFormat(serialized, 'Uri'),
      };
    }
    // Generic 与 Json 对对象/数组均只序列化一次，以 Generic 传入防二次加引号
    return {
      fragment: { type: 'Parameter', value: paramKey, format: 'Generic' },
      value: serialized,
      rendered: serialized,
    };
  }
  const primitive = typeof raw === 'string' ? raw : String(raw);
  if (format === 'Generic') {
    return {
      fragment: { type: 'Parameter', value: paramKey, format: 'Generic' },
      value: primitive,
      rendered: primitive,
    };
  }
  if (format === 'Json') {
    return {
      fragment: { type: 'Parameter', value: paramKey, format: 'Json' },
      value: primitive,
      rendered: applyFormat(primitive, 'Json'),
    };
  }
  return {
    fragment: { type: 'Parameter', value: paramKey, format: 'Uri' },
    value: primitive,
    rendered: applyFormat(primitive, 'Uri'),
  };
}

function truncateJsonLiteral(rendered: string, remaining: number): string {
  if (rendered === 'null' || rendered === 'true' || rendered === 'false') {
    return rendered.slice(0, remaining);
  }
  let candidate = rendered;
  while (candidate.length > 0) {
    const quoted = JSON.stringify(candidate);
    if (quoted.length <= remaining) return quoted;
    candidate = candidate.slice(0, Math.max(0, candidate.length - Math.max(1, Math.ceil((quoted.length - remaining) / 2))));
  }
  return JSON.stringify('');
}

/**
 * 安全渲染自动化模板：预算裁剪后委托 `renderFragments`（noop Valut resolver），
 * 输出硬上限 32,000 字符并追加截断标记，绝不触发 `fragment template too large`。
 */
export async function renderAutomationTemplate(
  compiled: CompiledTemplate,
  ctx: TemplateRenderContext,
  renderIds: { userId: string; tenantId: string; workspaceId: string },
): Promise<AutomationRenderResult> {
  const fragments: Fragment[] = [];
  const params: Record<string, string> = {};
  let total = 0;
  let truncated = false;

  const appendBoundedPlain = (value: string): void => {
    if (!value) return;
    for (let offset = 0; offset < value.length; offset += FRAGMENT_VALUE_MAX_LENGTH) {
      if (fragments.length >= FRAGMENT_ELEMENT_MAX_COUNT - 1) {
        truncated = true;
        return;
      }
      const chunk = value.slice(offset, offset + FRAGMENT_VALUE_MAX_LENGTH);
      fragments.push({ type: 'Plain', value: chunk, format: 'Generic' });
      total += chunk.length;
    }
  };

  for (const part of compiled.parts) {
    if (part.kind === 'plain') {
      if (total + part.value.length <= AUTOMATION_RENDER_EFFECTIVE_BUDGET) {
        fragments.push({ type: 'Plain', value: part.value, format: 'Generic' });
        total += part.value.length;
        continue;
      }
      const remaining = AUTOMATION_RENDER_EFFECTIVE_BUDGET - total;
      if (remaining > 0) {
        appendBoundedPlain(part.value.slice(0, remaining));
      }
      truncated = true;
      break;
    }

    const raw = lookupPath(ctx, part.spec);
    const resolved = resolveParam(raw, part.format, part.paramKey);
    if (total + resolved.rendered.length <= AUTOMATION_RENDER_EFFECTIVE_BUDGET) {
      if (resolved.fragment.type === 'Parameter') {
        params[resolved.fragment.value] = resolved.value;
      }
      if (!(resolved.fragment.type === 'Plain' && resolved.fragment.value === '')) {
        fragments.push(resolved.fragment);
      }
      total += resolved.rendered.length;
      continue;
    }

    const remaining = AUTOMATION_RENDER_EFFECTIVE_BUDGET - total;
    if (remaining > 0) {
      let piece: string;
      if (part.format === 'Json') {
        piece = truncateJsonLiteral(resolved.rendered, remaining);
      } else {
        piece = resolved.rendered.slice(0, remaining);
      }
      appendBoundedPlain(piece);
    }
    truncated = true;
    break;
  }

  if (truncated) {
    const remainingForSuffix = AUTOMATION_RENDER_MAX_LENGTH - total;
    const suffix =
      AUTOMATION_RENDER_TRUNCATED_SUFFIX.length <= remainingForSuffix
        ? AUTOMATION_RENDER_TRUNCATED_SUFFIX
        : AUTOMATION_RENDER_TRUNCATED_SUFFIX.slice(0, Math.max(0, remainingForSuffix));
    if (fragments.length >= FRAGMENT_ELEMENT_MAX_COUNT) {
      const removed = fragments.pop();
      total -= removed && removed.type === 'Plain' ? removed.value.length : 0;
    }
    if (suffix) {
      fragments.push({ type: 'Plain', value: suffix, format: 'Generic' });
    }
  }

  const text = await renderFragments(
    fragments,
    {
      userId: renderIds.userId,
      tenantId: renderIds.tenantId,
      workspaceId: renderIds.workspaceId,
      params,
    },
    async () => null,
  );
  return { text: text.slice(0, AUTOMATION_RENDER_MAX_LENGTH), truncated };
}

/** 从已编译去重键表达式提取展示键（D1：含占位符但全为空白 → 返回 null 跳过去重）。 */
export function extractDedupeKey(
  compiled: CompiledTemplate | null,
  ctx: TemplateRenderContext,
): string | null {
  if (!compiled) return null;
  let combined = '';
  let anyNonBlankPlaceholder = false;
  for (const part of compiled.parts) {
    if (part.kind === 'plain') {
      combined += part.value;
      continue;
    }
    const raw = lookupPath(ctx, part.spec);
    let value: string;
    if (raw === null || raw === undefined) {
      value = '';
    } else if (typeof raw === 'object') {
      value = JSON.stringify(raw) ?? '';
    } else {
      value = String(raw);
    }
    if (value.trim() !== '') anyNonBlankPlaceholder = true;
    combined += value;
  }
  if (compiled.hasPlaceholders && !anyNonBlankPlaceholder) return null;
  const key = combined.trim();
  if (!key) return null;
  return key.slice(0, AUTOMATION_DEDUPE_KEY_MAX_LENGTH);
}
