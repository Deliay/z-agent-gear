import type { ElicitationRequestedSchema } from '../graphql/types';

/** 选项值序列化为可读文本：非字符串（对象/数字等）走 JSON，避免 `[object Object]` */
export function optionLabel(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** 从 schema 构建默认值（boolean 默认 false） */
export function buildElicitationDefaults(
  schema: ElicitationRequestedSchema | null | undefined,
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  for (const [name, prop] of Object.entries(schema?.properties ?? {})) {
    if (prop.default !== undefined) {
      defaults[name] = prop.default;
    } else if (prop.type === 'boolean') {
      defaults[name] = false;
    }
  }
  return defaults;
}

export function isEmptyElicitationValue(value: unknown): boolean {
  return value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);
}

export interface UrlParts {
  origin: string;
  host: string;
  rest: string;
}

export function splitUrl(url: string): UrlParts | null {
  try {
    const parsed = new URL(url);
    return {
      origin: `${parsed.protocol}//`,
      host: parsed.host,
      rest: `${parsed.pathname}${parsed.search}${parsed.hash}`,
    };
  } catch {
    return null;
  }
}

/** 必填校验：返回缺失字段名（顺序同 schema.required） */
export function missingRequiredFields(
  schema: ElicitationRequestedSchema | null | undefined,
  values: Record<string, unknown>,
): string[] {
  return (schema?.required ?? []).filter((name) => isEmptyElicitationValue(values[name]));
}

/**
 * 提交值归一：数组字段（ACP question 工具多选题为 `type:'array'` + `items.anyOf`）
 * 必须保持字符串数组回传。历史实现曾按 Issue #445 以逗号拼接为字符串，但 OpenCode
 * 的 question 工具会按 schema 校验表单回填，字符串会导致 form.reply 失败并被取消，
 * 最终映射为 "The user dismissed this question"（Issue #511）。
 */
export function collectElicitationValues(
  values: Record<string, unknown>,
): Record<string, unknown> {
  return { ...values };
}

/**
 * 收件箱卡片支持的问询 schema 子集校验：仅顶层 object + 标量/枚举/标量多选；
 * 嵌套 object、anyOf/oneOf/allOf、无枚举 array 等复杂 schema 必须降级前往会话处理，
 * 否则 ElicitationFields 会退化为文本输入产生不合法值。
 */
function isPrimitiveOptionValue(value: unknown): boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function hasConstOptions(options: unknown): boolean {
  if (!Array.isArray(options) || options.length === 0) return false;
  return options.every((option) => {
    if (!option || typeof option !== 'object') return false;
    const record = option as Record<string, unknown>;
    return isPrimitiveOptionValue(record.const);
  });
}

export function isSupportedElicitationSchema(schema: ElicitationRequestedSchema): boolean {
  if (!schema || schema.type !== 'object') return false;
  const root = schema as unknown as Record<string, unknown>;
  if ('anyOf' in root || 'oneOf' in root || 'allOf' in root) return false;
  const properties = schema.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return false;
  for (const prop of Object.values(properties)) {
    if (!prop || typeof prop !== 'object') return false;
    const candidate = prop as Record<string, unknown>;
    if ('allOf' in candidate || 'anyOf' in candidate) return false;
    if ('oneOf' in candidate) {
      if (candidate.type !== 'string' || !hasConstOptions(candidate.oneOf)) return false;
      continue;
    }
    if (candidate.type === 'object') return false;
    if (candidate.type === 'string') {
      if (candidate.enum !== undefined) {
        if (!Array.isArray(candidate.enum) || candidate.enum.length === 0) return false;
        if (!candidate.enum.every(isPrimitiveOptionValue)) return false;
      }
      continue;
    }
    if (candidate.type === 'number' || candidate.type === 'integer' || candidate.type === 'boolean') continue;
    if (candidate.type === 'array') {
      const items = candidate.items as Record<string, unknown> | undefined;
      if (!items || typeof items !== 'object') return false;
      if (items.type === 'object' || items.type === 'array' || items.properties || items.oneOf && !hasConstOptions(items.oneOf) || items.anyOf && !hasConstOptions(items.anyOf)) {
        return false;
      }
      if (items.enum !== undefined) {
        if (!Array.isArray(items.enum) || items.enum.length === 0) return false;
        if (!items.enum.every(isPrimitiveOptionValue)) return false;
      } else if (items.oneOf !== undefined) {
        if (!hasConstOptions(items.oneOf)) return false;
      } else if (items.anyOf !== undefined) {
        if (!hasConstOptions(items.anyOf)) return false;
      } else {
        return false;
      }
      continue;
    }
    if (!candidate.type) {
      if (candidate.properties || candidate.items) return false;
      continue;
    }
    return false;
  }
  return true;
}
