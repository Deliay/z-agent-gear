import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_MODEL_CACHE_SIZE,
  MAX_VIEW_STATE_CACHE_SIZE,
  acquireModel,
  getModel,
  getMonacoModelStoreSize,
  getOrCreateModel,
  getViewState,
  monacoModelUri,
  releaseModel,
  resetMonacoModelStore,
  setViewState,
  updateContent,
} from '../monaco-model-store';

interface FakeModel {
  uri: string;
  value: string;
  disposed: boolean;
  setValue: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  getValue: () => string;
  getLineCount: () => number;
}

function createFakeMonaco() {
  let counter = 0;
  const created = new Map<string, FakeModel>();
  const fake = {
    Uri: {
      parse: (value: string) => value,
    },
    editor: {
      getModel: (uri: string) => created.get(uri) ?? null,
      createModel: (content: string, _language: string, uri: string) => {
        const model: FakeModel = {
          uri,
          value: content,
          disposed: false,
          setValue: vi.fn((next: string) => {
            model.value = next;
          }),
          dispose: vi.fn(() => {
            model.disposed = true;
            created.delete(uri);
          }),
          getValue: () => model.value,
          getLineCount: () => model.value.split('\n').length,
        };
        counter += 1;
        created.set(uri, model);
        return model;
      },
    },
  };
  return { fake, created, get count() { return counter; } };
}

function asFactory(fake: ReturnType<typeof createFakeMonaco>['fake']) {
  return fake as unknown as Parameters<typeof getOrCreateModel>[0];
}

describe('monaco-model-store (T-MIA3)', () => {
  beforeEach(() => {
    resetMonacoModelStore();
    vi.clearAllMocks();
  });

  it('URI：缺省/空串使用 preview 命名空间；显式会话使用 sessions 命名空间', () => {
    expect(monacoModelUri(undefined, 'src/a.ts')).toBe('file:///preview/src/a.ts');
    expect(monacoModelUri('', '/src/a.ts')).toBe('file:///preview/src/a.ts');
    expect(monacoModelUri('sess-1', 'src/a.ts')).toBe('file:///sessions/sess-1/src/a.ts');
    expect(monacoModelUri('sess/1', 'src/a.ts')).toBe('file:///sessions/sess%2F1/src/a.ts');
    expect(monacoModelUri('sess-1', '/home/worker/a.ts')).toBe('file:///sessions/sess-1/home/worker/a.ts');
  });

  it('多会话同名文件内容隔离，viewState 按 viewMode 隔离', () => {
    const { fake } = createFakeMonaco();
    const m1 = getOrCreateModel(asFactory(fake), 's1', 'src/index.ts', 'one', 'typescript');
    const m2 = getOrCreateModel(asFactory(fake), 's2', 'src/index.ts', 'two', 'typescript');
    expect(m1).not.toBe(m2);
    expect(m1.getValue()).toBe('one');
    expect(m2.getValue()).toBe('two');
    expect(getMonacoModelStoreSize()).toEqual({ models: 2, viewStates: 0 });

    setViewState('s1', 'src/index.ts', 'view', { top: 1 });
    setViewState('s1', 'src/index.ts', 'diff', { top: 9 });
    expect(getViewState('s1', 'src/index.ts', 'view')).toEqual({ top: 1 });
    expect(getViewState('s1', 'src/index.ts', 'diff')).toEqual({ top: 9 });
    expect(getViewState('s2', 'src/index.ts', 'view')).toBeUndefined();
    expect(getViewState(undefined, 'src/index.ts', 'view')).toBeUndefined();
    setViewState(undefined, 'src/index.ts', 'view', { top: 3 });
    expect(getViewState('', 'src/index.ts', 'view')).toEqual({ top: 3 });
  });

  it('内容相等跳过 setValue；updateContent 不同才更新', () => {
    const { fake } = createFakeMonaco();
    const model = getOrCreateModel(asFactory(fake), 's1', 'a.ts', 'same', 'typescript') as unknown as FakeModel;
    expect(model.setValue).not.toHaveBeenCalled();
    getOrCreateModel(asFactory(fake), 's1', 'a.ts', 'same', 'typescript');
    expect(model.setValue).not.toHaveBeenCalled();
    getOrCreateModel(asFactory(fake), 's1', 'a.ts', 'changed', 'typescript');
    expect(model.setValue).toHaveBeenCalledWith('changed');
    model.setValue.mockClear();
    expect(updateContent('s1', 'a.ts', 'changed')).toBe(false);
    expect(model.setValue).not.toHaveBeenCalled();
    expect(updateContent('s1', 'a.ts', 'next')).toBe(true);
    expect(model.setValue).toHaveBeenCalledWith('next');
    expect(model.getValue()).toBe('next');
  });

  it('LRU 上限 20 淘汰最久未用且 refCount=0 的 model 并 dispose', () => {
    const { fake } = createFakeMonaco();
    const models: FakeModel[] = [];
    for (let i = 0; i < MAX_MODEL_CACHE_SIZE; i += 1) {
      models.push(getOrCreateModel(asFactory(fake), 's1', `f${i}.ts`, `v${i}`, 'typescript') as unknown as FakeModel);
    }
    expect(getMonacoModelStoreSize().models).toBe(20);
    // 访问 f0 使其成为最近使用
    getOrCreateModel(asFactory(fake), 's1', 'f0.ts', 'v0', 'typescript');
    const extra = getOrCreateModel(asFactory(fake), 's1', 'extra.ts', 'x', 'typescript') as unknown as FakeModel;
    expect(extra).toBeTruthy();
    expect(getMonacoModelStoreSize().models).toBe(20);
    // f1 最久未用被淘汰
    expect(models[1].disposed).toBe(true);
    expect(models[0].disposed).toBe(false);
  });

  it('被引用 model 不参与淘汰；release 后恢复可淘汰', () => {
    const { fake } = createFakeMonaco();
    const pinned = getOrCreateModel(asFactory(fake), 's1', 'pinned.ts', 'v', 'typescript') as unknown as FakeModel;
    acquireModel('s1', 'pinned.ts');
    acquireModel('s1', 'pinned.ts');
    // 使其成为最久未用后填满缓存
    for (let i = 0; i < MAX_MODEL_CACHE_SIZE + 2; i += 1) {
      getOrCreateModel(asFactory(fake), 's1', `f${i}.ts`, `v${i}`, 'typescript');
    }
    expect(pinned.disposed).toBe(false);
    expect(getModel('s1', 'pinned.ts')).toBe(pinned);
    releaseModel('s1', 'pinned.ts');
    releaseModel('s1', 'pinned.ts');
    acquireModel('s1', 'pinned.ts');
    releaseModel('s1', 'pinned.ts');
    // 再新增一项触发淘汰
    getOrCreateModel(asFactory(fake), 's1', 'trigger.ts', 't', 'typescript');
    expect(getMonacoModelStoreSize().models).toBeLessThanOrEqual(MAX_MODEL_CACHE_SIZE);
  });

  it('viewState LRU 上限 50，reset 清空并 dispose 全部 model', () => {
    const { fake } = createFakeMonaco();
    const model = getOrCreateModel(asFactory(fake), 's1', 'a.ts', 'x', 'typescript') as unknown as FakeModel;
    for (let i = 0; i < MAX_VIEW_STATE_CACHE_SIZE + 5; i += 1) {
      setViewState('s1', `f${i}.ts`, 'view', { i });
    }
    expect(getMonacoModelStoreSize().viewStates).toBe(MAX_VIEW_STATE_CACHE_SIZE);
    expect(getViewState('s1', 'f0.ts', 'view')).toBeUndefined();
    expect(getViewState('s1', `f${MAX_VIEW_STATE_CACHE_SIZE + 4}.ts`, 'view')).toEqual({
      i: MAX_VIEW_STATE_CACHE_SIZE + 4,
    });
    resetMonacoModelStore();
    expect(model.disposed).toBe(true);
    expect(getMonacoModelStoreSize()).toEqual({ models: 0, viewStates: 0 });
    expect(getViewState('s1', 'f49.ts', 'view')).toBeUndefined();
  });
});
