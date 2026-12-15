/* eslint-disable react-refresh/only-export-components -- 同时导出测试/调用方复用的 model 缓存清理辅助 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnnotationList } from './AnnotationList';
import { useLocateFeedback } from './useLocateFeedback';
import { ConfirmDialog } from '../../ui/confirm-dialog';
import { InlineAnnotationZone } from './InlineAnnotationZone';
import { useMonacoEditor } from './useMonacoEditor';
import { useAnnotationSelection } from './useAnnotationSelection';
import { useAnnotationDecorations } from './useAnnotationDecorations';
import { useAnnotationLayer } from './useAnnotationLayer';
import { resetMonacoModelStore } from '../../../lib/preview/monaco-model-store';
import { clampLineRange, normalizeLineRange } from '../../../lib/preview/annotation-range';
import { validateAnnotationBody } from '../../../lib/preview/annotation-limits';
import { logger } from '../../../lib/logger';
import type {
  AnnotationBatch,
  AnnotationTargetSource,
  LineRange,
  ReviewAnnotationBinding,
  ReviewComment,
} from '../../../lib/preview/types';

export interface CodePreviewProps extends ReviewAnnotationBinding {
  /** 会话标识：用于 model/viewState 会话级隔离（缺省由 store 统一使用 preview 命名空间） */
  sessionId?: string;
  filePath: string;
  content: string;
  /** 传入字符串进入差异模式；null = 新建文件（仅 modified）；缺省 = 普通查看 */
  oldText?: string | null;
  focusLine?: number;
  truncated?: boolean;
  readOnly?: boolean;
  onConfirm?: (batch: AnnotationBatch) => void;
}

/** 测试辅助：清空 model / viewState 缓存 */
export function resetCodePreviewModels(): void {
  resetMonacoModelStore();
}

type PendingAction =
  | {
      kind: 'open';
      range: LineRange;
      source: AnnotationTargetSource;
      activateId?: string;
      locateCommentId?: string;
    }
  | { kind: 'disable-annotate' };

const DEFAULT_PANEL_HEIGHT = 96;

function sameRange(a: LineRange | null, b: LineRange): boolean {
  return Boolean(a && a.startLine === b.startLine && a.endLine === b.endLine);
}

export function CodePreview({
  sessionId,
  filePath,
  content,
  oldText,
  focusLine,
  truncated = false,
  readOnly = false,
  onConfirm,
  mode = 'preview',
  comments,
  editable: editableProp = true,
  activeCommentId = null,
  onAddComment,
  onUpdateComment,
  onRemoveComment,
  onActivateComment,
  onLocateResult,
}: CodePreviewProps) {
  const controlled = mode === 'review';
  const layerCleanupRef = useRef<(() => void) | null>(null);
  const { containerRef, handle } = useMonacoEditor({
    sessionId,
    filePath,
    content,
    oldText,
    readOnly,
    focusLine,
    beforeDisposeRef: layerCleanupRef,
  });
  const editor = handle?.editor ?? null;

  const [annotate, setAnnotate] = useState(false);
  const [localComments, setLocalComments] = useState<ReviewComment[]>([]);
  const [summary, setSummary] = useState('');
  const [draft, setDraft] = useState('');
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [previewActiveId, setPreviewActiveId] = useState<string | null>(null);
  const [zoneHeight, setZoneHeight] = useState(DEFAULT_PANEL_HEIGHT);
  const [focusSignal, setFocusSignal] = useState(0);
  const [locateNotice, setLocateNotice] = useState<string | null>(null);
  const [lineCount, setLineCount] = useState(1);
  const [lastOpenRange, setLastOpenRange] = useState<LineRange | null>(null);
  const effectiveLineCount = Math.max(1, handle?.getLineCount() ?? lineCount);

  const effectiveComments = useMemo(
    () => (controlled ? comments ?? [] : localComments),
    [controlled, comments, localComments],
  );
  const effectiveCommentsRef = useRef(effectiveComments);
  const { locateFailedIds, markLocated, markFailed, reset: resetLocateFeedback } = useLocateFeedback(
    effectiveComments.map((comment) => comment.id),
    `${filePath}:${content}`,
  );
  const locatePreviewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const annotateEnabled = controlled ? true : annotate;
  const panelEditable = controlled ? editableProp : annotateEnabled;
  const canAddAnnotation = panelEditable;
  const effectiveActiveId = controlled ? activeCommentId : previewActiveId;

  const suppressBeforeOpenRef = useRef(false);
  const lastOpenRangeRef = useRef<LineRange | null>(null);
  const onActivateCommentRef = useRef(onActivateComment);
  const onLocateResultRef = useRef(onLocateResult);
  const escapeOpenRef = useRef<() => void>(() => {});
  const internalActivationRef = useRef<string | null>(null);
  const lastLocateRequestRef = useRef<{ id: string; handle: unknown } | null>(null);

  const discardDraft = useCallback(() => {
    setDraft('');
    setEditingCommentId(null);
    setEditDraft('');
  }, []);

  const hasUnsavedDraft = useCallback((): boolean => {
    if (draft.trim() !== '') return true;
    if (editingCommentId) {
      const original = effectiveCommentsRef.current.find((item) => item.id === editingCommentId)?.body ?? '';
      if (editDraft !== original) return true;
    }
    return false;
  }, [draft, editingCommentId, editDraft]);
  const hasUnsavedDraftRef = useRef(hasUnsavedDraft);

  const selection = useAnnotationSelection({
    editor,
    annotateEnabled,
    editable: panelEditable,
    comments: effectiveComments,
    lineCount: effectiveLineCount,
    beforeOpen: (range, source) => {
      if (suppressBeforeOpenRef.current) return true;
      const currentOpenRange = lastOpenRangeRef.current;
      if (!currentOpenRange) return true;
      if (!hasUnsavedDraftRef.current()) return true;
      if (sameRange(currentOpenRange, range)) return true;
      // 推迟到确认弹窗确认后由 CodePreview 执行目标切换
      setPendingAction({ kind: 'open', range, source });
      return false;
    },
    onOpen: (_range, source) => {
      setLocateNotice(null);
      setFocusSignal((value) => value + 1);
      const currentLineCount = handle?.getLineCount() ?? lineCount;
      logger.debug(
        {
          event: 'preview.annotation.zone.open',
          sessionId,
          filePath,
          lineCount: currentLineCount,
          commentCount: effectiveCommentsRef.current.length,
        },
        'preview.annotation.zone.open',
      );
      if (source !== 'locate') {
        setPreviewActiveId(null);
        if (controlled) onActivateCommentRef.current?.(null);
      }
    },
    onClose: () => {
      discardDraft();
      setPreviewActiveId(null);
      onActivateCommentRef.current?.(null);
    },
    // 焦点不在行内面板内（例如点击正文聚焦编辑器）时，Esc 也应收起面板；
    // 编辑态语义由 escapeOpenRef 统一处理：第一次退出编辑，第二次收起。
    onEscapeOpen: () => escapeOpenRef.current(),
  });

  useAnnotationDecorations({
    editor,
    selectionRange: selection.state.phase === 'idle' ? null : selection.range,
    comments: effectiveComments,
    activeCommentId: effectiveActiveId,
    lineCount: effectiveLineCount,
    showAddGlyph: annotateEnabled && panelEditable,
    focusLine,
  });

  const panelRange = selection.state.phase === 'open'
    ? selection.range
    : selection.state.phase === 'selecting'
      ? lastOpenRange
      : null;
  const panelOpen = selection.state.phase !== 'idle' && panelRange !== null;
  const layer = useAnnotationLayer({
    editor,
    monaco: handle?.monaco ?? null,
    sessionId,
    filePath,
    active: panelOpen,
    range: panelRange,
    lineCount: effectiveLineCount,
    panelHeight: zoneHeight,
    registerCleanup: layerCleanupRef,
  });

  // 内容 / oldText 同步后刷新行数并复核目标与激活锚点（D13：越界收起面板并提示，不删除批注）
  useEffect(() => {
    if (!handle) return;
    const nextLineCount = Math.max(1, handle.getLineCount());
    setLineCount(nextLineCount);
    // 同一 effect 内同一 activeCommentId 至多回执一次 not-found：
    // 面板目标越界与激活锚点越界可能同时命中，不能重复回调。
    const reportedNotFoundIds = new Set<string>();
    const reportLocateNotFoundOnce = (commentId: string): void => {
      if (reportedNotFoundIds.has(commentId)) return;
      reportedNotFoundIds.add(commentId);
      onLocateResultRef.current?.(commentId, 'not-found');
    };
    if (selection.state.phase === 'open' && selection.range) {
      const clamped = clampLineRange(selection.range, nextLineCount);
      const outOfBounds =
        clamped.startLine !== selection.range.startLine || clamped.endLine !== selection.range.endLine;
      if (outOfBounds) {
        setLocateNotice('位置已变化，批注仍保留');
        if (controlled && activeCommentId) reportLocateNotFoundOnce(activeCommentId);
        selection.close();
      }
    }
    if (controlled && activeCommentId) {
      const activeComment = effectiveCommentsRef.current.find((item) => item.id === activeCommentId);
      if (
        activeComment
        && activeComment.anchor.kind === 'code'
        && (activeComment.anchor.startLine < 1
          || activeComment.anchor.endLine > nextLineCount
          || activeComment.anchor.endLine < activeComment.anchor.startLine)
      ) {
        setLocateNotice('位置已变化，批注仍保留');
        reportLocateNotFoundOnce(activeCommentId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, oldText, handle]);

  // focusLine：普通/差异均滚动居中（差异异步定位由 useMonacoEditor 处理；装饰由独立焦点集合）
  useEffect(() => {
    if (!focusLine || !handle) return;
    handle.revealLineInCenter(focusLine);
  }, [focusLine, handle]);

  // 同步最新回调/草稿判断到 ref，供事件与受控定位 effect 读取（避免渲染期写 ref）
  useEffect(() => {
    effectiveCommentsRef.current = effectiveComments;
    onActivateCommentRef.current = onActivateComment;
    onLocateResultRef.current = onLocateResult;
    hasUnsavedDraftRef.current = hasUnsavedDraft;
  });

  const selectionStart = selection.range?.startLine ?? null;
  const selectionEnd = selection.range?.endLine ?? null;
  useEffect(() => {
    if (selection.state.phase === 'open' && selectionStart !== null && selectionEnd !== null) {
      const nextRange = { startLine: selectionStart, endLine: selectionEnd };
      lastOpenRangeRef.current = nextRange;
      setLastOpenRange((prev) => (
        prev && prev.startLine === selectionStart && prev.endLine === selectionEnd ? prev : nextRange
      ));
    } else if (selection.state.phase === 'idle') {
      lastOpenRangeRef.current = null;
      setLastOpenRange((prev) => (prev === null ? prev : null));
    }
  }, [selection.state.phase, selectionStart, selectionEnd]);

  const applyOpened = (
    range: LineRange,
    source: AnnotationTargetSource,
    extra?: { activateId?: string; locateCommentId?: string; locateStatus?: boolean },
  ): void => {
    if (extra?.activateId !== undefined) {
      if (controlled) {
        // 父级通常已设置 activeCommentId；避免重复设置
      } else {
        setPreviewActiveId(extra.activateId);
      }
    }
    if (extra?.locateStatus) {
      const id = extra.locateCommentId ?? (controlled ? activeCommentId ?? undefined : extra.activateId);
      if (id) onLocateResultRef.current?.(id, 'located');
    }
    setLocateNotice(null);
    if (source === 'locate') {
      setFocusSignal((value) => value + 1);
    }
    void range;
  };

  const openDirect = (
    rawRange: LineRange,
    source: AnnotationTargetSource,
    extra?: { activateId?: string; locateCommentId?: string; locateStatus?: boolean },
  ): boolean => {
    const currentLineCount = Math.max(1, handle?.getLineCount() ?? effectiveLineCount);
    const range = clampLineRange(normalizeLineRange(rawRange.startLine, rawRange.endLine), currentLineCount);
    const currentOpen = selection.state.phase === 'open';
    const sameTarget = sameRange(lastOpenRangeRef.current, range);
    if (currentOpen && !sameTarget && hasUnsavedDraftRef.current()) {
      setPendingAction({ kind: 'open', range, source, ...extra });
      return false;
    }
    if (!sameTarget) discardDraft();
    suppressBeforeOpenRef.current = true;
    selection.openTarget(range, source);
    suppressBeforeOpenRef.current = false;
    applyOpened(range, source, extra);
    return true;
  };

  const locateComment = (commentId: string): 'located' | 'not-found' => {
    const comment = effectiveCommentsRef.current.find((item) => item.id === commentId);
    if (!comment || comment.anchor.kind !== 'code') {
      onLocateResultRef.current?.(commentId, 'not-found');
      setLocateNotice('位置已变化，批注仍保留');
      return 'not-found';
    }
    const currentLineCount = Math.max(1, handle?.getLineCount() ?? effectiveLineCount);
    const { startLine, endLine } = comment.anchor;
    if (
      startLine < 1
      || startLine > currentLineCount
      || endLine < startLine
      || endLine > currentLineCount
    ) {
      onLocateResultRef.current?.(commentId, 'not-found');
      setLocateNotice('位置已变化，批注仍保留');
      return 'not-found';
    }
    handle?.revealLineInCenter(startLine);
    const range = { startLine, endLine };
    const opened = openDirect(range, 'locate', {
      activateId: controlled ? undefined : commentId,
      locateCommentId: commentId,
      locateStatus: true,
    });
    if (!opened) {
      // 等待确认弹窗确认后执行定位
      return 'located';
    }
    return 'located';
  };
  const locateCommentRef = useRef(locateComment);

  useEffect(() => {
    locateCommentRef.current = locateComment;
  });

  // 受控 activeCommentId → 精确定位并展开行内面板。
  // - 必须等待编辑器 handle ready 且批注已出现在 comments 中，避免未就绪先回执 not-found；
  // - 行内点击批注触发的内部激活只同步列表选中态/高亮，不重新定位或弹草稿确认；
  // - comments 更新（编辑/新增）不重复定位已处理过的同一 activeCommentId。
  useEffect(() => {
    if (!controlled) return;
    if (!activeCommentId) {
      internalActivationRef.current = null;
      lastLocateRequestRef.current = null;
      return;
    }
    if (!handle) return;
    const commentExists = effectiveComments.some((item) => item.id === activeCommentId);
    if (!commentExists) return;
    if (internalActivationRef.current === activeCommentId) {
      internalActivationRef.current = null;
      lastLocateRequestRef.current = { id: activeCommentId, handle };
      return;
    }
    if (lastLocateRequestRef.current?.id === activeCommentId && lastLocateRequestRef.current.handle === handle) {
      return;
    }
    lastLocateRequestRef.current = { id: activeCommentId, handle };
    locateCommentRef.current(activeCommentId);
  }, [controlled, activeCommentId, handle, effectiveComments]);

  const handleToolbarAdd = (): void => {
    if (!panelEditable) return;
    const currentLineCount = Math.max(1, handle?.getLineCount() ?? effectiveLineCount);
    const editorSelection = editor?.getSelection?.();
    let range: LineRange;
    if (editorSelection) {
      range = normalizeLineRange(editorSelection.startLineNumber, editorSelection.endLineNumber);
    } else {
      const line = editor?.getPosition?.()?.lineNumber ?? 1;
      range = { startLine: line, endLine: line };
    }
    range = clampLineRange(range, currentLineCount);
    openDirect(range, 'toolbar');
  };

  const handleConfirmNew = (body: string): void => {
    const validation = validateAnnotationBody(body);
    if (!validation.ok || !selection.range) return;
    const range = selection.range;
    const comment: ReviewComment = {
      id: `code-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${effectiveComments.length}`,
      anchor: { kind: 'code', filePath, startLine: range.startLine, endLine: range.endLine },
      body: body.trim(),
      createdAt: new Date().toISOString(),
    };
    if (controlled) onAddComment?.(comment);
    else setLocalComments((prev) => [...prev, comment]);
    setDraft('');
    logger.debug(
      {
        event: 'preview.annotation.zone.commit',
        sessionId,
        filePath,
        mode: 'new',
        bodyLength: body.trim().length,
      },
      'preview.annotation.zone.commit',
    );
  };

  const handleStartEdit = (comment: ReviewComment): void => {
    if (!panelEditable) return;
    setEditingCommentId(comment.id);
    setEditDraft(comment.body);
  };

  const handleCancelEdit = (): void => {
    setEditingCommentId(null);
    setEditDraft('');
    setFocusSignal((value) => value + 1);
  };

  const handleSaveEdit = (commentId: string, body: string): void => {
    const validation = validateAnnotationBody(body);
    if (!validation.ok) return;
    const trimmed = body.trim();
    if (controlled) onUpdateComment?.({ id: commentId, body: trimmed });
    else setLocalComments((prev) => prev.map((item) => (item.id === commentId ? { ...item, body: trimmed } : item)));
    setEditingCommentId(null);
    setEditDraft('');
    logger.debug(
      {
        event: 'preview.annotation.zone.commit',
        sessionId,
        filePath,
        mode: 'edit',
        bodyLength: trimmed.length,
      },
      'preview.annotation.zone.commit',
    );
  };

  const handleRemoveComment = (commentId: string): void => {
    if (controlled) onRemoveComment?.(commentId);
    else setLocalComments((prev) => prev.filter((item) => item.id !== commentId));
    if (editingCommentId === commentId) {
      setEditingCommentId(null);
      setEditDraft('');
    }
  };

  const handleCancelPanel = (): void => {
    discardDraft();
    selection.close();
    handle?.focus();
  };

  // 编辑器聚焦时的 Esc：编辑态先退出编辑（保持面板），否则直接取消并收起
  useEffect(() => {
    escapeOpenRef.current = () => {
      if (editingCommentId) {
        handleCancelEdit();
        return;
      }
      handleCancelPanel();
    };
  });

  const handleToggleAnnotate = (): void => {
    if (annotate) {
      if (selection.state.phase === 'open' && hasUnsavedDraft()) {
        setPendingAction({ kind: 'disable-annotate' });
        return;
      }
      discardDraft();
      selection.close();
      setAnnotate(false);
      setPreviewActiveId(null);
      return;
    }
    setAnnotate(true);
  };

  const confirmDiscardPending = (): void => {
    const action = pendingAction;
    setPendingAction(null);
    if (!action) return;
    if (action.kind === 'disable-annotate') {
      discardDraft();
      selection.close();
      setAnnotate(false);
      setPreviewActiveId(null);
      handle?.focus();
      return;
    }
    discardDraft();
    const currentLineCount = Math.max(1, handle?.getLineCount() ?? effectiveLineCount);
    const range = clampLineRange(normalizeLineRange(action.range.startLine, action.range.endLine), currentLineCount);
    suppressBeforeOpenRef.current = true;
    selection.openTarget(range, action.source);
    suppressBeforeOpenRef.current = false;
    applyOpened(range, action.source, {
      activateId: action.activateId,
      locateCommentId: action.locateCommentId,
      locateStatus: action.source === 'locate' && Boolean(action.locateCommentId),
    });
  };

  const cancelPending = (): void => {
    setPendingAction(null);
    if (selection.state.phase === 'open') setFocusSignal((value) => value + 1);
    else handle?.focus();
  };

  const confirmPreview = (): void => {
    onConfirm?.({
      target: { source: 'code', filePath },
      comments: localComments,
      ...(summary.trim() !== '' ? { summary: summary.trim() } : {}),
    });
    setLocalComments([]);
    setSummary('');
    discardDraft();
    selection.close();
    setPreviewActiveId(null);
    resetLocateFeedback();
    if (locatePreviewTimerRef.current !== null) {
      clearTimeout(locatePreviewTimerRef.current);
      locatePreviewTimerRef.current = null;
    }
  };

  useEffect(() => () => {
    if (locatePreviewTimerRef.current !== null) {
      clearTimeout(locatePreviewTimerRef.current);
      locatePreviewTimerRef.current = null;
    }
  }, []);

  const handleListActivate = (comment: ReviewComment): void => {
    const outcome = locateComment(comment.id);
    if (outcome === 'located') {
      markLocated(comment.id);
      if (!controlled) {
        if (locatePreviewTimerRef.current !== null) clearTimeout(locatePreviewTimerRef.current);
        locatePreviewTimerRef.current = setTimeout(() => {
          locatePreviewTimerRef.current = null;
          setPreviewActiveId(null);
        }, 2000);
      }
    } else {
      markFailed(comment.id);
    }
  };

  const handleZoneActivateComment = useCallback((commentId: string) => {
    if (controlled) {
      // 标记为内部激活：ReviewPanel 回写 activeCommentId 后仅同步高亮，不触发重新定位
      internalActivationRef.current = commentId;
      onActivateComment?.(commentId);
    } else {
      setPreviewActiveId(commentId);
    }
  }, [controlled, onActivateComment]);

  const renderZone = () => {
    if (!panelRange) return null;
    return (
      <InlineAnnotationZone
        range={panelRange}
        comments={effectiveComments}
        editable={panelEditable}
        draft={draft}
        onDraftChange={setDraft}
        editingCommentId={editingCommentId}
        editBody={editDraft}
        onEditBodyChange={setEditDraft}
        onStartEdit={handleStartEdit}
        onCancelEdit={handleCancelEdit}
        onSaveEdit={handleSaveEdit}
        onRemoveComment={handleRemoveComment}
        onCommit={handleConfirmNew}
        onCancel={handleCancelPanel}
        onActivateComment={handleZoneActivateComment}
        activeCommentId={effectiveActiveId}
        onHeightChange={setZoneHeight}
        focusSignal={focusSignal}
      />
    );
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-testid="code-preview">
      {truncated && (
        <div className="border-b border-warning/40 bg-warning/10 px-2 py-1 text-xs" data-testid="code-truncated">
          文件过大，内容已截断展示
        </div>
      )}
      {(!controlled || canAddAnnotation) && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-2 py-1">
          {!controlled && (
            <button
              type="button"
              className={`rounded-sm px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                annotate ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'
              }`}
              onClick={handleToggleAnnotate}
              data-testid="code-annotate-toggle"
            >
              批注模式
            </button>
          )}
          {canAddAnnotation && (
            <button
              type="button"
              className="rounded-sm border border-input px-2 py-1 text-xs text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={handleToolbarAdd}
              data-testid="code-add-annotation"
            >
              为所选行添加批注
            </button>
          )}
          {!controlled && annotate && (
            <button
              type="button"
              className="rounded-sm bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={confirmPreview}
              disabled={localComments.length === 0}
              data-testid="code-confirm"
            >
              确认回传
            </button>
          )}
        </div>
      )}
      {locateNotice && (
        <div
          className="border-b border-warning/40 bg-warning/10 px-2 py-1 text-xs text-warning-text"
          data-testid="code-locate-notice"
        >
          {locateNotice}
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <div ref={containerRef} className="absolute inset-0 min-w-0" data-testid="code-editor-host" />
      </div>
      {panelOpen && layer.fallback && (
        <div className="shrink-0 border-t border-border" data-testid="code-annotation-fallback">
          {renderZone()}
        </div>
      )}
      {panelOpen && !layer.fallback && layer.overlayHost && createPortal(renderZone(), layer.overlayHost)}
      {!controlled && annotate && (
        <div className="border-t border-border p-2">
          <AnnotationList
            comments={localComments}
            onRemove={handleRemoveComment}
            onUpdate={(commentId, body) => handleSaveEdit(commentId, body)}
            onActivate={handleListActivate}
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
      <ConfirmDialog
        open={pendingAction !== null}
        onOpenChange={(open) => {
          if (!open) cancelPending();
        }}
        title="放弃未提交的批注？"
        description={
          pendingAction?.kind === 'disable-annotate'
            ? '关闭批注模式将丢弃当前未提交的批注内容。'
            : '切换目标行将丢弃当前未提交的批注内容。'
        }
        confirmLabel="确认放弃"
        onConfirm={confirmDiscardPending}
      />
    </div>
  );
}
