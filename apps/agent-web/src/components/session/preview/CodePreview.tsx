/* eslint-disable react-refresh/only-export-components -- 同时导出测试/调用方复用的 model 缓存清理辅助 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadMonaco, type MonacoModule } from '../../../lib/preview/monaco-loader';
import { languageFromPath } from '../../../lib/language-from-path';
import { AnnotationPopup } from './AnnotationPopup';
import { AnnotationList } from './AnnotationList';
import { useLocateFeedback } from './useLocateFeedback';
import type { PopupRectLike } from '../../../lib/preview/popup-position';
import type {
  AnnotationBatch,
  ReviewAnnotationBinding,
  ReviewComment,
} from '../../../lib/preview/types';

/**
 * 代码组件（提案 §5.2 实现点 1）：Monaco editor core（裁决 7，动态 import 懒加载）。
 *
 * 预览模式（缺省）：行定位（revealLineInCenter + 高亮装饰 3s 淡出保留常驻标记）、
 * 差异展示、批注模式（点击选行 / Shift 连选、React overlay 批注编辑器、批注列表、
 * 总体意见、「确认回传」输出 `AnnotationBatch{target:{source:'code',filePath}}`）、
 * readOnly、truncated 顶部提示条、model 按 filePath 复用保留 viewState。
 *
 * 评审模式（`mode='review'`，受控）：批注恒开、无「批注模式」开关 / 「确认回传」/
 * 单文件总体意见；`onAddComment` 实时上抛；`activeCommentId` 按行定位并高亮，
 * 行号越界回执 `not-found`（`editable=false` 时仅定位，不可新增）。
 */

/** Prism 语言名 → monaco 语言 id 的少量差异映射 */
function monacoLanguage(filePath: string): string {
  const lang = languageFromPath(filePath);
  if (lang === 'markup') return 'html';
  if (lang === 'tsx' || lang === 'jsx') return 'typescript';
  return lang;
}

interface LineRange {
  startLine: number;
  endLine: number;
}

export interface CodePreviewProps extends ReviewAnnotationBinding {
  filePath: string;
  content: string;
  /** 传入字符串进入差异模式；null = 新建文件（仅 modified）；缺省 = 普通查看 */
  oldText?: string | null;
  focusLine?: number;
  truncated?: boolean;
  readOnly?: boolean;
  onConfirm?: (batch: AnnotationBatch) => void;
}

// model / viewState 按 filePath 复用（切 tab 保留滚动与光标位置）。
// model 以 uri 为键 getOrCreate（B2 返工：内容更新不再隐式建 model 导致泄漏）。
const viewStates = new Map<string, unknown>();
const modelCache = new Map<string, unknown>();

function getOrCreateModel(
  monaco: MonacoModule,
  filePath: string,
  content: string,
  language: string,
): { setValue: (value: string) => void } {
  // filePath 可能是绝对路径（真实 ACP 工具调用的 locations.path）或相对路径；
  // 绝对路径直接拼 `file:///` 会得到 `file:////...`，Monaco Uri.parse 抛
  // 「path cannot begin with two slash characters」。统一压成一个前导斜杠。
  const uri = monaco.Uri.parse(`file:///${filePath.replace(/^\/+/, '')}`);
  let model = modelCache.get(filePath) as { setValue: (value: string) => void } | undefined;
  if (!model) {
    const existing = monaco.editor.getModel(uri) as { setValue: (value: string) => void } | null;
    model = existing ?? (monaco.editor.createModel(content, language, uri) as unknown as { setValue: (value: string) => void });
    modelCache.set(filePath, model);
  } else {
    model.setValue(content);
  }
  return model;
}

/** 测试辅助：清空 model 缓存 */
export function resetCodePreviewModels(): void {
  modelCache.clear();
  viewStates.clear();
}

type MouseDownHost = {
  onMouseDown?: (fn: (e: { target: { position?: { lineNumber: number } }; event: { shiftKey: boolean } }) => void) => void;
};

type EditorHandle = {
  dispose: () => void;
  revealLineInCenter?: (line: number) => void;
  getLineChanges?: () => Array<{ modifiedStartLineNumber: number }>;
  deltaDecorations?: (old: string[], next: Array<Record<string, unknown>>) => string[];
  getModel?: () => { getLineCount?: () => number } | null;
  getScrolledVisiblePosition?: (position: { lineNumber: number; column: number }) => {
    top: number;
    left: number;
    height: number;
    width?: number;
  } | null;
  saveViewState?: () => unknown;
  restoreViewState?: (state: unknown) => void;
};

type ScrolledPositionProvider = {
  getScrolledVisiblePosition?: EditorHandle['getScrolledVisiblePosition'];
};

function computeCodeAnchorRect(
  editor: ScrolledPositionProvider | null,
  host: HTMLElement | null,
  line: number,
): PopupRectLike | null {
  if (!host) return null;
  const hostRect = host.getBoundingClientRect();
  if (editor?.getScrolledVisiblePosition) {
    try {
      const pos = editor.getScrolledVisiblePosition({ lineNumber: line, column: 1 });
      if (pos && Number.isFinite(pos.top) && Number.isFinite(pos.left)) {
        const height = pos.height > 0 ? pos.height : 18;
        const width = pos.width ?? 0;
        return {
          left: hostRect.left + pos.left,
          top: hostRect.top + pos.top,
          right: hostRect.left + pos.left + width,
          bottom: hostRect.top + pos.top + height,
          width,
          height,
        };
      }
    } catch {
      // fallback below
    }
  }
  // D2：无行位置 API 时锚定宿主右上安全区
  return {
    left: hostRect.right,
    top: hostRect.top + 8,
    right: hostRect.right,
    bottom: hostRect.top + 8,
    width: 0,
    height: 0,
  };
}

export function CodePreview({
  filePath,
  content,
  oldText,
  focusLine,
  truncated = false,
  readOnly = false,
  onConfirm,
  mode = 'preview',
  comments,
  editable = true,
  activeCommentId = null,
  onAddComment,
  onLocateResult,
}: CodePreviewProps) {
  const controlled = mode === 'review';
  const previewRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<EditorHandle | null>(null);
  const monacoRef = useRef<MonacoModule | null>(null);
  const [editorReady, setEditorReady] = useState(0);
  const [annotate, setAnnotate] = useState(false);
  const [range, setRange] = useState<LineRange | null>(null);
  const [popupOpen, setPopupOpen] = useState(false);
  const [popupAnchorRect, setPopupAnchorRect] = useState<PopupRectLike | null>(null);
  const [popupContainerRect, setPopupContainerRect] = useState<PopupRectLike | null>(null);
  const [localComments, setLocalComments] = useState<ReviewComment[]>([]);
  const [summary, setSummary] = useState('');
  const anchorLineRef = useRef<number | null>(null);
  const highlightRef = useRef<string[]>([]);
  const locateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commentsRef = useRef<ReviewComment[]>([]);

  const effectiveComments = useMemo(
    () => (controlled ? comments ?? [] : localComments),
    [controlled, comments, localComments],
  );
  useEffect(() => {
    commentsRef.current = effectiveComments;
  }, [effectiveComments]);
  // 评审模式批注恒开；终态只读（editable=false）时仅保留定位能力
  const annotateEnabled = controlled ? true : annotate;
  const selectionEnabled = annotateEnabled && (!controlled || editable);
  const { locateFailedIds, markLocated, markFailed, reset: resetLocateFeedback } = useLocateFeedback(
    effectiveComments.map((comment) => comment.id),
    `${filePath}:${content}`,
  );

  const focusPreview = useCallback(() => {
    previewRef.current?.focus();
  }, []);

  const clearLocateHighlight = useCallback(() => {
    if (locateTimerRef.current !== null) {
      clearTimeout(locateTimerRef.current);
      locateTimerRef.current = null;
    }
    const currentEditor = editorRef.current;
    if (currentEditor?.deltaDecorations && highlightRef.current.length > 0) {
      try {
        highlightRef.current = currentEditor.deltaDecorations(highlightRef.current, []);
      } catch {
        highlightRef.current = [];
      }
    }
  }, []);

  const isDiff = oldText !== undefined && oldText !== null;

  // 关闭批注模式 / 转终态：收起弹层并归还焦点到预览容器
  const prevSelectionEnabledRef = useRef(selectionEnabled);
  useEffect(() => {
    const was = prevSelectionEnabledRef.current;
    prevSelectionEnabledRef.current = selectionEnabled;
    if (selectionEnabled || !was) return;
    setPopupOpen(false);
    setRange(null);
    focusPreview();
  }, [focusPreview, selectionEnabled]);

  // 编辑器（或 diff 编辑器）创建/销毁
  useEffect(() => {
    let disposed = false;
    let savedState: unknown = viewStates.get(filePath);
    let editor: EditorHandle | null = null;
    let focusTimer: ReturnType<typeof setTimeout> | null = null;

    // A5：行选（点击/Shift 连选）对普通编辑器与 diff 的 modified 编辑器同源绑定
    const bindLineSelection = (ed: MouseDownHost & ScrolledPositionProvider): void => {
      if (!selectionEnabled || !ed.onMouseDown) return;
      ed.onMouseDown((event) => {
        const line = event.target.position?.lineNumber;
        if (!line) return;
        if (event.event.shiftKey && anchorLineRef.current) {
          setRange({
            startLine: Math.min(anchorLineRef.current, line),
            endLine: Math.max(anchorLineRef.current, line),
          });
          const host = containerRef.current;
          if (host) {
            setPopupAnchorRect(computeCodeAnchorRect(ed, host, Math.min(anchorLineRef.current, line)));
          }
        } else {
          anchorLineRef.current = line;
          setRange({ startLine: line, endLine: line });
          setPopupOpen(true);
          const host = containerRef.current;
          if (host) {
            setPopupAnchorRect(computeCodeAnchorRect(ed, host, line));
            const rect = host.getBoundingClientRect();
            setPopupContainerRect({
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            });
          }
        }
      });
    };

    void loadMonaco().then((monaco) => {
      if (disposed || !containerRef.current) return;
      monacoRef.current = monaco;
      const language = monacoLanguage(filePath);
      const theme = document.documentElement.classList.contains('dark') ? 'vs-dark' : 'vs';
      if (isDiff) {
        const diffEditor = monaco.editor.createDiffEditor(containerRef.current, {
          readOnly: true,
          renderSideBySide: true,
          theme,
          automaticLayout: true,
        });
        const original = monaco.editor.createModel(oldText ?? '', language);
        const modified = monaco.editor.createModel(content, language);
        diffEditor.setModel({ original, modified });
        editor = diffEditor.getModifiedEditor() as unknown as EditorHandle;
        // 首个差异块聚焦（#481）：Monaco 的 diff 由 worker 异步计算，
        // `setModel` 之后立刻 `getLineChanges()` 返回 null（实测 ~200ms 后才有值），
        // 因此必须在 `onDidUpdateDiff` 之后再 reveal，否则视口停在文件首行。
        // 调用方给定 focusLine 时以其为准（即时可定位，差异块计算完成后不回退到首块）。
        const revealDiffFocus = (): void => {
          const changes = diffEditor.getLineChanges?.() ?? [];
          const target = focusLine ?? changes[0]?.modifiedStartLineNumber;
          if (typeof target !== 'number' || target < 1) return;
          diffEditor.getModifiedEditor().revealLineInCenter(target);
        };
        revealDiffFocus();
        const diffUpdateSubscription = diffEditor.onDidUpdateDiff?.(revealDiffFocus);
        // A5：diff 模式批注——行选绑定到 modified 编辑器（PRD 主场景：行内审查改动）
        bindLineSelection(diffEditor.getModifiedEditor() as unknown as MouseDownHost & ScrolledPositionProvider);
        const modifiedEditor = diffEditor.getModifiedEditor();
        editorRef.current = {
          dispose: () => {
            diffUpdateSubscription?.dispose();
            original.dispose();
            modified.dispose();
            diffEditor.dispose();
          },
          revealLineInCenter: (line: number) => modifiedEditor.revealLineInCenter(line),
          getLineChanges: () => (diffEditor.getLineChanges?.() ?? []) as Array<{ modifiedStartLineNumber: number }>,
          getModel: () => (modifiedEditor.getModel?.() as { getLineCount?: () => number } | null) ?? null,
          deltaDecorations: modifiedEditor.deltaDecorations
            ? (old, next) =>
                (modifiedEditor.deltaDecorations as unknown as (
                  oldDecorations: string[],
                  nextDecorations: Array<Record<string, unknown>>,
                ) => string[])(old, next)
            : undefined,
          getScrolledVisiblePosition: modifiedEditor.getScrolledVisiblePosition
            ? (position) => modifiedEditor.getScrolledVisiblePosition(position)
            : undefined,
        };
        setEditorReady((value) => value + 1);
        return;
      }
      const model = getOrCreateModel(monaco, filePath, content, language);
      const created = monaco.editor.create(containerRef.current, {
        model: model as never,
        language,
        readOnly,
        theme,
        automaticLayout: true,
        wordBasedSuggestions: 'currentDocument',
        minimap: { enabled: false },
      });
      editor = created as unknown as EditorHandle;
      if (savedState && created.restoreViewState) {
        created.restoreViewState(savedState as never);
      }
      // A5：行选绑定（与 diff 的 modified 编辑器同源逻辑）
      bindLineSelection(created as unknown as MouseDownHost & ScrolledPositionProvider);
      editorRef.current = {
        dispose: () => {
          if (created.saveViewState) viewStates.set(filePath, created.saveViewState());
          created.dispose();
        },
        revealLineInCenter: (line: number) => created.revealLineInCenter(line),
        deltaDecorations: created.deltaDecorations
          ? (old, next) =>
              (created.deltaDecorations as unknown as (
                oldDecorations: string[],
                nextDecorations: Array<Record<string, unknown>>,
              ) => string[])(old, next)
          : undefined,
        getModel: () => (created.getModel?.() as { getLineCount?: () => number } | null) ?? null,
        getScrolledVisiblePosition: created.getScrolledVisiblePosition
          ? (position) => created.getScrolledVisiblePosition(position)
          : undefined,
      };
      if (focusLine && created.revealLineInCenter) {
        created.revealLineInCenter(focusLine);
        if (created.deltaDecorations) {
          // 高亮装饰 3s 淡出，保留常驻标记
          const highlight = created.deltaDecorations([], [{
            range: new monaco.Range(focusLine, 1, focusLine, 1),
            options: { isWholeLine: true, className: 'zag-focus-highlight' },
          }]);
          focusTimer = setTimeout(() => {
            focusTimer = null;
            if (!disposed) {
              created.deltaDecorations?.(highlight, [{
                range: new monaco.Range(focusLine, 1, focusLine, 1),
                options: { isWholeLine: true, className: 'zag-focus-marker' },
              }]);
            }
          }, 3000);
        }
      }
      setEditorReady((value) => value + 1);
    });

    return () => {
      disposed = true;
      if (focusTimer !== null) {
        clearTimeout(focusTimer);
        focusTimer = null;
      }
      if (locateTimerRef.current !== null) {
        clearTimeout(locateTimerRef.current);
        locateTimerRef.current = null;
      }
      highlightRef.current = [];
      if (editor && editor.saveViewState) savedState = editor.saveViewState();
      if (savedState) viewStates.set(filePath, savedState);
      editorRef.current?.dispose();
      editorRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, content, oldText, readOnly, annotateEnabled, selectionEnabled]);

  useEffect(() => {
    if (focusLine && editorRef.current?.revealLineInCenter) {
      editorRef.current.revealLineInCenter(focusLine);
    }
  }, [focusLine]);

  const addComment = useCallback((body: string) => {
    if (body === '' || !range) return;
    const comment: ReviewComment = {
      id: `code-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${effectiveComments.length}`,
      anchor: { kind: 'code', filePath, startLine: range.startLine, endLine: range.endLine },
      body,
      createdAt: new Date().toISOString(),
    };
    if (controlled) onAddComment?.(comment);
    else setLocalComments((prev) => [...prev, comment]);
    setRange(null);
    setPopupOpen(false);
    focusPreview();
  }, [controlled, effectiveComments.length, filePath, focusPreview, onAddComment, range]);

  // 双模式共用定位入口（D19）：受控态 activeCommentId effect 与预览态列表点击共用
  const locateComment = useCallback((commentId: string): 'located' | 'not-found' => {
    const comment = commentsRef.current.find((item) => item.id === commentId);
    if (!comment || comment.anchor.kind !== 'code') return 'not-found';
    const editor = editorRef.current;
    if (!editor) return 'not-found';
    const line = comment.anchor.startLine;
    const lineCount = editor.getModel?.()?.getLineCount?.() ?? content.split('\n').length;
    if (!Number.isFinite(line) || line < 1 || line > lineCount) {
      return 'not-found';
    }
    // 按行范围高亮（PRD §3.4.2）；endLine 超出当前文件行数时收敛到最后一行
    const requestedEnd = Math.max(line, comment.anchor.endLine);
    const endLine = Math.min(requestedEnd, lineCount);
    editor.revealLineInCenter?.(line);
    const monaco = monacoRef.current;
    if (locateTimerRef.current !== null) {
      clearTimeout(locateTimerRef.current);
      locateTimerRef.current = null;
    }
    if (editor.deltaDecorations && monaco) {
      const rangeRef = new monaco.Range(line, 1, endLine, 1);
      highlightRef.current = editor.deltaDecorations(highlightRef.current, [
        { range: rangeRef, options: { isWholeLine: true, className: 'zag-focus-highlight' } },
      ]);
      const currentEditor = editor;
      locateTimerRef.current = setTimeout(() => {
        locateTimerRef.current = null;
        if (editorRef.current !== currentEditor) return;
        try {
          highlightRef.current = currentEditor.deltaDecorations
            ? currentEditor.deltaDecorations(highlightRef.current, [])
            : [];
        } catch {
          highlightRef.current = [];
        }
      }, 2000);
    }
    return 'located';
  }, [content]);

  // 受控态：activeCommentId 变化 → 共用入口定位并回执（不阻断编辑/提交）
  useEffect(() => {
    if (!controlled || !activeCommentId) return;
    const comment = commentsRef.current.find((item) => item.id === activeCommentId);
    if (!comment || comment.anchor.kind !== 'code') return;
    if (!editorRef.current) return;
    const outcome = locateComment(activeCommentId);
    onLocateResult?.(activeCommentId, outcome);
  }, [controlled, activeCommentId, editorReady, locateComment, onLocateResult]);

  // 清除定位高亮（切换批注 / 关闭定位）
  useEffect(() => {
    if (!controlled) return;
    if (activeCommentId) return;
    clearLocateHighlight();
  }, [clearLocateHighlight, controlled, activeCommentId]);

  const confirm = useCallback(() => {
    onConfirm?.({
      target: { source: 'code', filePath },
      comments: localComments,
      ...(summary.trim() !== '' ? { summary: summary.trim() } : {}),
    });
    // A2：确认回传后清空批注状态（防止同一批注重复回传/跨文件残留）
    setLocalComments([]);
    setSummary('');
    setRange(null);
    clearLocateHighlight();
    resetLocateFeedback();
  }, [clearLocateHighlight, filePath, localComments, onConfirm, resetLocateFeedback, summary]);

  const handleListLocate = useCallback((id: string) => {
    const outcome = locateComment(id);
    if (outcome === 'located') markLocated(id);
    else markFailed(id);
  }, [locateComment, markFailed, markLocated]);

  const updateLocalComment = useCallback((id: string, body: string) => {
    setLocalComments((prev) => prev.map((comment) => (
      comment.id === id ? { ...comment, body } : comment
    )));
  }, []);

  return (
    <div
      ref={previewRef}
      tabIndex={-1}
      className="flex h-full min-h-0 min-w-0 flex-col focus-visible:outline-none"
      data-testid="code-preview"
    >
      {truncated && (
        <div className="border-b border-warning/40 bg-warning/10 px-2 py-1 text-xs" data-testid="code-truncated">
          文件过大，内容已截断展示
        </div>
      )}
      {!controlled && (
        <div className="flex items-center gap-2 border-b border-border px-2 py-1">
          {/* B2：批注入口与 readOnly 解耦（内容只读、批注恒可用） */}
          <button
            type="button"
            className={`rounded-sm px-2 py-1 text-xs ${annotate ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
            onClick={() => {
              const next = !annotate;
              setAnnotate(next);
              setRange(null);
              setPopupOpen(false);
              if (!next) focusPreview();
            }}
            data-testid="code-annotate-toggle"
          >
            批注模式
          </button>
          {annotate && (
            <button
              type="button"
              className="rounded-sm bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50"
              onClick={confirm}
              disabled={localComments.length === 0}
              data-testid="code-confirm"
            >
              确认回传
            </button>
          )}
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <div ref={containerRef} className="absolute inset-0 min-w-0" data-testid="code-editor-host" />
        {selectionEnabled && popupOpen && range && (
          <AnnotationPopup
            anchorLabel={range.startLine === range.endLine ? `L${range.startLine}` : `L${range.startLine}-L${range.endLine}`}
            anchorRect={popupAnchorRect}
            containerRect={popupContainerRect}
            onConfirm={addComment}
            onCancel={() => { setPopupOpen(false); setRange(null); focusPreview(); }}
          />
        )}
      </div>
      {!controlled && annotate && (
        <div className="border-t border-border p-2">
          <AnnotationList
            comments={localComments}
            onRemove={(id) => setLocalComments((prev) => prev.filter((c) => c.id !== id))}
            onUpdate={updateLocalComment}
            onLocate={handleListLocate}
            locateFailedIds={locateFailedIds}
          />
          <div className="mt-2">
            <input
              className="w-full rounded-sm border border-input bg-background px-2 py-1 text-xs"
              placeholder="总体意见（可选）"
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              data-testid="code-summary"
            />
          </div>
        </div>
      )}
    </div>
  );
}
