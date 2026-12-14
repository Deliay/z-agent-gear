import type { MonacoModule } from './monaco-loader';
import type { TextModelLike } from './monaco-types';
import { logger } from '../logger';

/**
 * 会话级 Monaco model / viewState LRU 缓存（提案 §4.2 / §5.5 / D18）。
 *
 * - model key = `${sessionId || 'preview'}:${filePath}`，URI 按会话命名空间隔离；
 * - viewState key = `${sessionId || 'preview'}:${filePath}:${viewMode}`；
 * - model LRU 上限 20、viewState LRU 上限 50；仅 refCount=0 的 model 可淘汰并 dispose；
 * - 内容相等跳过 setValue，避免重置撤销栈与光标。
 */

export type ViewMode = 'view' | 'diff';

export const MAX_MODEL_CACHE_SIZE = 20;
export const MAX_VIEW_STATE_CACHE_SIZE = 50;

interface ModelEntry {
  key: string;
  sessionKey: string;
  filePath: string;
  model: TextModelLike;
  lastAccess: number;
  refCount: number;
}

interface ViewStateEntry {
  key: string;
  sessionKey: string;
  filePath: string;
  viewMode: string;
  state: unknown;
  lastAccess: number;
}

const models = new Map<string, ModelEntry>();
const viewStates = new Map<string, ViewStateEntry>();
let accessCounter = 0;

function nextAccess(): number {
  accessCounter += 1;
  return accessCounter;
}

function sessionKeyOf(sessionId: string | undefined): string {
  return sessionId && sessionId.trim() !== '' ? sessionId : 'preview';
}

function modelKeyOf(sessionId: string | undefined, filePath: string): string {
  return `${sessionKeyOf(sessionId)}:${filePath}`;
}

function viewStateKeyOf(sessionId: string | undefined, filePath: string, viewMode: string): string {
  return `${sessionKeyOf(sessionId)}:${filePath}:${viewMode}`;
}

function normalizePath(filePath: string): string {
  return filePath.replace(/^\/+/, '');
}

/** 由会话与路径生成 Monaco model URI（D18：缺省/空串统一 preview 命名空间） */
export function monacoModelUri(sessionId: string | undefined, filePath: string): string {
  const path = normalizePath(filePath);
  if (sessionId && sessionId.trim() !== '') {
    return `file:///sessions/${encodeURIComponent(sessionId)}/${path}`;
  }
  return `file:///preview/${path}`;
}

function touchModel(entry: ModelEntry): void {
  entry.lastAccess = nextAccess();
  models.delete(entry.key);
  models.set(entry.key, entry);
}

function evictModelsIfNeeded(): void {
  if (models.size <= MAX_MODEL_CACHE_SIZE) return;
  const entries = [...models.values()].sort((a, b) => a.lastAccess - b.lastAccess);
  for (const entry of entries) {
    if (models.size <= MAX_MODEL_CACHE_SIZE) break;
    if (entry.refCount > 0) continue;
    models.delete(entry.key);
    try {
      entry.model.dispose();
    } catch {
      // 忽略已销毁 model 的二次 dispose
    }
    logger.debug(
      { event: 'preview.model.evict', sessionId: entry.sessionKey, filePath: entry.filePath, cacheSize: models.size },
      'preview.model.evict',
    );
  }
}

function evictViewStatesIfNeeded(): void {
  if (viewStates.size <= MAX_VIEW_STATE_CACHE_SIZE) return;
  const entries = [...viewStates.values()].sort((a, b) => a.lastAccess - b.lastAccess);
  while (viewStates.size > MAX_VIEW_STATE_CACHE_SIZE) {
    const oldest = entries.shift();
    if (!oldest) break;
    viewStates.delete(oldest.key);
  }
}

export type ModelFactory = {
  editor: {
    createModel: MonacoModule['editor']['createModel'];
    getModel: MonacoModule['editor']['getModel'];
  };
  Uri: MonacoModule['Uri'];
};

/** 获取或创建会话级 model；已存在且内容不同才 setValue（相等跳过） */
export function getOrCreateModel(
  monaco: ModelFactory,
  sessionId: string | undefined,
  filePath: string,
  content: string,
  language: string,
): TextModelLike {
  const key = modelKeyOf(sessionId, filePath);
  const existing = models.get(key);
  if (existing) {
    touchModel(existing);
    if (existing.model.getValue() !== content) {
      existing.model.setValue(content);
    }
    return existing.model;
  }
  const uriValue = monacoModelUri(sessionId, filePath);
  const uri = monaco.Uri.parse(uriValue);
  const existingGlobal = typeof monaco.editor.getModel === 'function'
    ? (monaco.editor.getModel(uri) as unknown as TextModelLike | null)
    : null;
  const model = existingGlobal
    ?? (monaco.editor.createModel(content, language, uri) as unknown as TextModelLike);
  const entry: ModelEntry = {
    key,
    sessionKey: sessionKeyOf(sessionId),
    filePath,
    model,
    lastAccess: nextAccess(),
    refCount: 0,
  };
  models.set(key, entry);
  evictModelsIfNeeded();
  return model;
}

/** 更新已有 model 的内容（不存在时忽略；内容相等跳过 setValue） */
export function updateContent(sessionId: string | undefined, filePath: string, content: string): boolean {
  const entry = models.get(modelKeyOf(sessionId, filePath));
  if (!entry) return false;
  touchModel(entry);
  if (entry.model.getValue() === content) return false;
  entry.model.setValue(content);
  return true;
}

export function getModel(sessionId: string | undefined, filePath: string): TextModelLike | null {
  const entry = models.get(modelKeyOf(sessionId, filePath));
  if (!entry) return null;
  touchModel(entry);
  return entry.model;
}

export function acquireModel(sessionId: string | undefined, filePath: string): void {
  const entry = models.get(modelKeyOf(sessionId, filePath));
  if (!entry) return;
  entry.refCount += 1;
  touchModel(entry);
}

export function releaseModel(sessionId: string | undefined, filePath: string): void {
  const entry = models.get(modelKeyOf(sessionId, filePath));
  if (!entry) return;
  entry.refCount = Math.max(0, entry.refCount - 1);
  touchModel(entry);
  evictModelsIfNeeded();
}

export function getViewState(
  sessionId: string | undefined,
  filePath: string,
  viewMode: string = 'view',
): unknown {
  const key = viewStateKeyOf(sessionId, filePath, viewMode);
  const entry = viewStates.get(key);
  if (!entry) return undefined;
  entry.lastAccess = nextAccess();
  viewStates.delete(key);
  viewStates.set(key, entry);
  return entry.state;
}

export function setViewState(
  sessionId: string | undefined,
  filePath: string,
  viewMode: string = 'view',
  state: unknown,
): void {
  const key = viewStateKeyOf(sessionId, filePath, viewMode);
  viewStates.set(key, {
    key,
    sessionKey: sessionKeyOf(sessionId),
    filePath,
    viewMode,
    state,
    lastAccess: nextAccess(),
  });
  evictViewStatesIfNeeded();
}

/** 测试辅助：清空并 dispose 全部 model 与 viewState */
export function resetMonacoModelStore(): void {
  for (const entry of models.values()) {
    try {
      entry.model.dispose();
    } catch {
      // 忽略重复 dispose
    }
  }
  models.clear();
  viewStates.clear();
  accessCounter = 0;
}

/** 测试/诊断辅助：当前缓存规模 */
export function getMonacoModelStoreSize(): { models: number; viewStates: number } {
  return { models: models.size, viewStates: viewStates.size };
}
