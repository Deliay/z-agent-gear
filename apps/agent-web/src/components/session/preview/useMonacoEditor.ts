import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from 'react';
import { loadMonaco, type MonacoModule } from '../../../lib/preview/monaco-loader';
import { languageFromPath } from '../../../lib/language-from-path';
import { monacoThemeName, syncMonacoTheme } from '../../../lib/preview/monaco-theme';
import {
  acquireModel,
  getOrCreateModel,
  getViewState,
  releaseModel,
  setViewState,
  updateContent,
} from '../../../lib/preview/monaco-model-store';
import type {
  MonacoDiffEditorLike,
  MonacoEditorLike,
  TextModelLike,
} from '../../../lib/preview/monaco-types';

/** Prism 语言名 → monaco 语言 id 的少量差异映射 */
export function monacoLanguage(filePath: string): string {
  const lang = languageFromPath(filePath);
  if (lang === 'markup') return 'html';
  if (lang === 'tsx' || lang === 'jsx') return 'typescript';
  return lang;
}

export interface EditorHandle {
  monaco: MonacoModule;
  /** 批注宿主编辑器（普通编辑器或 DiffEditor 的 modified editor） */
  editor: MonacoEditorLike;
  diffEditor: MonacoDiffEditorLike | null;
  hasDiff: boolean;
  getLineCount: () => number;
  syncContent: (nextContent: string) => number;
  replaceDiffModels: (nextOldText: string | null | undefined, nextContent: string) => void;
  revealLineInCenter: (line: number) => void;
  getLineChanges: () => Array<{ modifiedStartLineNumber: number }>;
  focus: () => void;
  dispose: () => void;
}

export interface UseMonacoEditorOptions {
  sessionId?: string;
  filePath: string;
  content: string;
  oldText?: string | null;
  readOnly?: boolean;
  focusLine?: number;
  /** 编辑器销毁前先清理图层（Portal → Overlay → Zone），保证卸载顺序 */
  beforeDisposeRef?: MutableRefObject<(() => void) | null>;
  /** 内容同步/首次就绪后刷新行数与越界校验 */
  onContentApplied?: (lineCount: number) => void;
}

export interface UseMonacoEditorResult {
  containerRef: RefObject<HTMLDivElement | null>;
  handle: EditorHandle | null;
  handleRef: MutableRefObject<EditorHandle | null>;
  ready: number;
}

let diffModelSequence = 0;

function disposeSafely(disposable: { dispose?: () => void } | null | undefined): void {
  try {
    disposable?.dispose?.();
  } catch {
    // 忽略已销毁对象
  }
}

export function useMonacoEditor({
  sessionId,
  filePath,
  content,
  oldText,
  readOnly = false,
  focusLine,
  beforeDisposeRef,
  onContentApplied,
}: UseMonacoEditorOptions): UseMonacoEditorResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<EditorHandle | null>(null);
  const [handleState, setHandleState] = useState<EditorHandle | null>(null);
  const [ready, setReady] = useState(0);

  const contentRef = useRef(content);
  const oldTextRef = useRef(oldText);
  const readOnlyRef = useRef(readOnly);
  const focusLineRef = useRef(focusLine);
  const onContentAppliedRef = useRef(onContentApplied);
  const lastAppliedOldTextRef = useRef<string | null | undefined>(oldText);

  useEffect(() => {
    contentRef.current = content;
    oldTextRef.current = oldText;
    readOnlyRef.current = readOnly;
    focusLineRef.current = focusLine;
    onContentAppliedRef.current = onContentApplied;
  });

  const hasDiff = oldText !== undefined;

  useEffect(() => {
    let disposed = false;
    let unsubscribeTheme: (() => void) | null = null;
    let handle: EditorHandle | null = null;

    void loadMonaco()
      .then((monaco) => {
        if (disposed || !containerRef.current) return;
        const container = containerRef.current;
        const language = monacoLanguage(filePath);
        const initialTheme = monacoThemeName();
        unsubscribeTheme = syncMonacoTheme(monaco);

        if (hasDiff) {
          let diffModelCounter = 0;
          const createDiffModel = (value: string, side: 'original' | 'modified'): TextModelLike => {
            diffModelCounter += 1;
            diffModelSequence += 1;
            const uri = monaco.Uri.parse(
              `inmemory://diff/${encodeURIComponent(sessionId ?? 'preview')}/${diffModelSequence}-${diffModelCounter}/${side}`,
            );
            return monaco.editor.createModel(value, language, uri) as unknown as TextModelLike;
          };

          let originalModel = createDiffModel(oldTextRef.current ?? '', 'original');
          let modifiedModel = createDiffModel(contentRef.current, 'modified');
          const diffEditor = monaco.editor.createDiffEditor(container, {
            readOnly: true,
            renderSideBySide: true,
            theme: initialTheme,
            automaticLayout: true,
            glyphMargin: true,
            minimap: { enabled: false },
          }) as unknown as MonacoDiffEditorLike;

          diffEditor.setModel({ original: originalModel, modified: modifiedModel });
          const modifiedEditor = diffEditor.getModifiedEditor();
          const savedDiffState = getViewState(sessionId, filePath, 'diff');
          if (savedDiffState && modifiedEditor.restoreViewState) {
            modifiedEditor.restoreViewState(savedDiffState);
          }

          // #481：diff 异步计算完成后定位；给定 focusLine 时以其为准且不回退首块
          const revealDiffFocus = (): void => {
            const changes = diffEditor.getLineChanges?.() ?? [];
            const target = focusLineRef.current ?? changes[0]?.modifiedStartLineNumber;
            if (typeof target !== 'number' || target < 1) return;
            modifiedEditor.revealLineInCenter?.(target);
          };
          revealDiffFocus();
          const diffSubscription = diffEditor.onDidUpdateDiff?.(revealDiffFocus);

          lastAppliedOldTextRef.current = oldTextRef.current;

          handle = {
            monaco,
            editor: modifiedEditor,
            diffEditor,
            hasDiff: true,
            getLineCount: () => {
              const modifiedLineCount = modifiedModel.getLineCount?.();
              if (typeof modifiedLineCount === 'number') return modifiedLineCount;
              return modifiedEditor.getModel?.()?.getLineCount?.() ?? 1;
            },
            syncContent: (nextContent: string) => {
              if (modifiedModel.getValue() !== nextContent) {
                modifiedModel.setValue(nextContent);
              }
              return modifiedModel.getLineCount?.() ?? modifiedEditor.getModel?.()?.getLineCount?.() ?? 1;
            },
            replaceDiffModels: (nextOldText, nextContent) => {
              if (!diffEditor) return;
              const previousOriginal = originalModel;
              const previousModified = modifiedModel;
              const nextOriginal = createDiffModel(nextOldText ?? '', 'original');
              const nextModified = createDiffModel(nextContent, 'modified');
              // D3：先 setModel 解绑，再 dispose 旧模型
              diffEditor.setModel({ original: nextOriginal, modified: nextModified });
              disposeSafely(previousOriginal);
              disposeSafely(previousModified);
              originalModel = nextOriginal;
              modifiedModel = nextModified;
              lastAppliedOldTextRef.current = nextOldText;
              revealDiffFocus();
            },
            revealLineInCenter: (line: number) => modifiedEditor.revealLineInCenter?.(line),
            getLineChanges: () => diffEditor.getLineChanges?.() ?? [],
            focus: () => modifiedEditor.focus?.(),
            dispose: () => {
              diffSubscription?.dispose?.();
              try {
                diffEditor.setModel(null);
              } catch {
                // 忽略已失效 diff 宿主
              }
              disposeSafely(originalModel);
              disposeSafely(modifiedModel);
              disposeSafely(diffEditor);
            },
          };
        } else {
          const model = getOrCreateModel(monaco, sessionId, filePath, contentRef.current, language);
          acquireModel(sessionId, filePath);
          const created = monaco.editor.create(container, {
            model: model as never,
            language,
            readOnly: readOnlyRef.current,
            theme: initialTheme,
            automaticLayout: true,
            wordBasedSuggestions: 'currentDocument',
            minimap: { enabled: false },
            glyphMargin: true,
          }) as unknown as MonacoEditorLike;

          const savedState = getViewState(sessionId, filePath, 'view');
          if (savedState && created.restoreViewState) {
            created.restoreViewState(savedState);
          }

          const modelForHandle = model;
          handle = {
            monaco,
            editor: created,
            diffEditor: null,
            hasDiff: false,
            getLineCount: () => {
              const lineCount = modelForHandle.getLineCount?.();
              if (typeof lineCount === 'number') return lineCount;
              return created.getModel?.()?.getLineCount?.() ?? 1;
            },
            syncContent: (nextContent: string) => {
              updateContent(sessionId, filePath, nextContent);
              return modelForHandle.getLineCount?.() ?? created.getModel?.()?.getLineCount?.() ?? 1;
            },
            replaceDiffModels: () => {
              // 非 diff 视图无 original/modified 模型
            },
            revealLineInCenter: (line: number) => created.revealLineInCenter?.(line),
            getLineChanges: () => [],
            focus: () => created.focus?.(),
            dispose: () => {
              try {
                const state = created.saveViewState?.();
                if (state !== undefined) setViewState(sessionId, filePath, 'view', state);
              } catch {
                // 忽略 viewState 保存失败
              }
              disposeSafely(created);
              releaseModel(sessionId, filePath);
            },
          };
        }

        handleRef.current = handle;
        setHandleState(handle);
        setReady((value) => value + 1);
        onContentAppliedRef.current?.(handle.getLineCount());
      })
      .catch(() => {
        // 加载失败由上层/浏览器错误边界呈现；不阻塞其他内容
      });

    const beforeDispose = beforeDisposeRef;
    return () => {
      disposed = true;
      // 先清理 Overlay / ViewZone 图层，再释放编辑器
      beforeDispose?.current?.();
      if (beforeDispose) beforeDispose.current = null;
      unsubscribeTheme?.();
      unsubscribeTheme = null;
      if (handle) {
        if (handle.hasDiff && handle.diffEditor) {
          const modifiedEditor = handle.diffEditor.getModifiedEditor();
          try {
            const diffState = modifiedEditor.saveViewState?.();
            if (diffState !== undefined) setViewState(sessionId, filePath, 'diff', diffState);
          } catch {
            // 忽略 viewState 保存失败
          }
        }
        handle.dispose();
        if (handleRef.current === handle) handleRef.current = null;
        setHandleState((current) => (current === handle ? null : current));
      }
    };
    // 创建依赖仅文件身份与是否差异视图（F2：交互状态不重建编辑器）
  }, [sessionId, filePath, hasDiff, beforeDisposeRef]);

  // 内容同步（不重建宿主）：普通编辑器走 LRU updateContent；diff 直接改 modified（相等跳过）
  useEffect(() => {
    const handle = handleRef.current;
    if (!handle || ready === 0) return;
    const lineCount = handle.syncContent(content);
    onContentAppliedRef.current?.(lineCount);
  }, [content, ready]);

  // oldText 运行期替换（D3：仅 hasDiff 且 oldText 值实际变化时 setModel 后 dispose 旧模型）
  useEffect(() => {
    const handle = handleRef.current;
    if (!handle || ready === 0 || !hasDiff) return;
    if (lastAppliedOldTextRef.current === oldText) return;
    handle.replaceDiffModels(oldText, contentRef.current);
    const lineCount = handle.getLineCount();
    onContentAppliedRef.current?.(lineCount);
  }, [oldText, ready, hasDiff]);

  // readOnly 走 updateOptions；DiffEditor 恒只读
  useEffect(() => {
    const handle = handleRef.current;
    if (!handle || ready === 0 || handle.hasDiff) return;
    handle.editor.updateOptions?.({ readOnly });
  }, [readOnly, ready]);

  return { containerRef, handle: handleState, handleRef, ready };
}
