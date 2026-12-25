import type {
  NeedsYouElicitationPayload,
  NeedsYouPermissionOption,
  NeedsYouPermissionPayload,
  NeedsYouPermissionToolCall,
  NeedsYouReviewPayload,
  PermissionOptionKind,
} from './types.js';

const OPTION_KINDS: readonly PermissionOptionKind[] = [
  'allow_once',
  'allow_always',
  'reject_once',
  'reject_always',
];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isJsonValue(value: unknown, seen: WeakSet<object>): boolean {
  if (value === null) return true;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return true;
  if (type === 'number') return Number.isFinite(value as number);
  if (type !== 'object') return false;
  if (seen.has(value as object)) return false;
  seen.add(value as object);
  let valid: boolean;
  if (Array.isArray(value)) {
    valid = value.every((entry) => isJsonValue(entry, seen));
  } else if (isPlainObject(value)) {
    valid = Object.values(value).every((entry) => isJsonValue(entry, seen));
  } else {
    valid = false;
  }
  seen.delete(value as object);
  return valid;
}

/** JSON-safe 值（原语/数组/plain object，无循环/函数/非有限数）。 */
export function isJsonSafe(value: unknown): boolean {
  if (value === undefined) return false;
  return isJsonValue(value, new WeakSet());
}

/** 顶层必须为 plain JSON 对象（schema）。 */
export function isPlainJson(value: unknown): value is Record<string, unknown> {
  return isPlainObject(value) && isJsonSafe(value);
}

export function truncateString(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 3))}...`;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? value : null;
}

export function sanitizePermissionPayload(
  raw: Record<string, unknown> | null | undefined,
): Omit<NeedsYouPermissionPayload, 'requestId'> {
  let toolCall: NeedsYouPermissionToolCall | null = null;
  const candidate = raw?.toolCall;
  if (isPlainObject(candidate)) {
    const toolCallId = nonEmptyString(candidate.toolCallId);
    if (toolCallId) {
      toolCall = {
        toolCallId,
        title: typeof candidate.title === 'string' ? candidate.title : null,
        kind: typeof candidate.kind === 'string' ? candidate.kind : null,
        rawInput: isJsonSafe(candidate.rawInput) ? candidate.rawInput : null,
        locations: isJsonSafe(candidate.locations) ? candidate.locations : null,
      };
    }
  }
  const options: NeedsYouPermissionOption[] = [];
  const seen = new Set<string>();
  const rawOptions = raw?.options;
  if (Array.isArray(rawOptions)) {
    for (const entry of rawOptions) {
      if (!isPlainObject(entry)) continue;
      const optionId = nonEmptyString(entry.optionId);
      const name = nonEmptyString(entry.name);
      const kind = entry.kind as PermissionOptionKind;
      if (!optionId || !name || !OPTION_KINDS.includes(kind)) continue;
      if (seen.has(optionId)) continue;
      seen.add(optionId);
      options.push({ optionId, name, kind });
    }
  }
  return { toolCall, options };
}

export function sanitizeElicitationPayload(
  raw: Record<string, unknown> | null | undefined,
): Omit<NeedsYouElicitationPayload, 'requestId'> {
  const mode = raw?.mode === 'form' || raw?.mode === 'url' ? raw.mode : null;
  return {
    mode,
    message: typeof raw?.message === 'string' ? raw.message : null,
    requestedSchema: isPlainJson(raw?.requestedSchema) ? raw.requestedSchema : null,
    url: typeof raw?.url === 'string' ? raw.url : null,
  };
}

export function sanitizeReviewPayload(
  raw: Record<string, unknown> | null | undefined,
): Omit<NeedsYouReviewPayload, 'reviewId'> {
  const files: string[] = [];
  const seen = new Set<string>();
  const rawFiles = raw?.files;
  if (Array.isArray(rawFiles)) {
    for (const entry of rawFiles) {
      let path: string | null = null;
      if (typeof entry === 'string') {
        path = nonEmptyString(entry);
      } else if (isPlainObject(entry)) {
        path = nonEmptyString(entry.path);
      }
      if (!path || seen.has(path)) continue;
      seen.add(path);
      files.push(path);
    }
  }
  const summaryRaw = raw?.summary;
  const summary =
    typeof summaryRaw === 'string' && summaryRaw.trim() !== '' ? summaryRaw : null;
  return { files, summary };
}
