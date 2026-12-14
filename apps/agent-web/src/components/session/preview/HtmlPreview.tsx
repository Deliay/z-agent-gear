import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { injectSelectionScript, generateToken } from '../../../lib/preview/html-inject';
import {
  buildEnvelope,
  isSelectorInvalidReason,
  isZagEnvelope,
  isZagEvent,
  validateSelectPayload,
  type ZagPreviewEnvelope,
  type ZagLocateResultPayload,
  type ZagRect,
  type ZagSelectorInvalidReason,
} from '../../../lib/preview/html-protocol';
import {
  logPreviewEvent,
  PREVIEW_EVENTS,
} from '../../../lib/preview/preview-events';
import type { PopupRectLike } from '../../../lib/preview/popup-position';
import { AnnotationPopup } from './AnnotationPopup';
import { AnnotationList } from './AnnotationList';
import { useLocateFeedback } from './useLocateFeedback';
import type {
  AnnotationBatch,
  HtmlSelectionEntry,
  ReviewAnnotationBinding,
  ReviewComment,
} from '../../../lib/preview/types';

/**
 * HTML 沙箱预览 + 元素批注（提案 §3.2/§3.4 / 实现计划 FE-13）。
 *
 * - srcDoc 只在 html/token 变化时重建，批注模式经 zag:setMode 运行时切换（0 重载）；
 * - 父级是「本次选择 + 已批注」唯一权威，子级 click 只上报意图，syncHighlights 收敛；
 * - 定位经 requestId 映射等待 locate-result，3s 超时按 not-found；
 * - 就绪超时仅在需要交互能力时启动，迟到 ready 自动恢复并冲刷队列。
 */
export interface HtmlPreviewProps extends ReviewAnnotationBinding {
  html: string;
  readOnly?: boolean;
  filePath?: string;
  truncated?: boolean;
  onConfirm?: (batch: AnnotationBatch) => void;
}

const READY_TIMEOUT_MS = 1500;
const LOCATE_TIMEOUT_MS = 3000;

function rectToPlain(rect: DOMRect): PopupRectLike {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
}

function generateContentToken(html: string): string {
  let hash = 7;
  for (let i = 0; i < html.length; i++) {
    hash = (hash * 31 + html.charCodeAt(i)) >>> 0;
  }
  return `${generateToken()}-${hash.toString(36)}`;
}

function annotatedSelectorsOf(comments: ReviewComment[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const comment of comments) {
    if (comment.anchor.kind !== 'html') continue;
    if (seen.has(comment.anchor.selector)) continue;
    seen.add(comment.anchor.selector);
    result.push(comment.anchor.selector);
  }
  return result;
}

interface PendingLocate {
  timer: ReturnType<typeof setTimeout>;
  resolve: (status: 'located' | 'not-found') => void;
}

export function HtmlPreview({
  html,
  filePath,
  truncated = false,
  onConfirm,
  mode = 'preview',
  comments,
  editable = true,
  activeCommentId = null,
  onAddComment,
  onLocateResult,
}: HtmlPreviewProps) {
  const controlled = mode === 'review';
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerButtonRef = useRef<HTMLButtonElement>(null);
  const toggleButtonRef = useRef<HTMLButtonElement>(null);

  // 渲染期即派生当前内容版本的 token，避免新 html 首帧以旧 token 提交/触发旧 iframe 加载
  const contentToken = useMemo(() => generateContentToken(html), [html]);
  const token = contentToken;
  const contentVersion = contentToken;
  const prevTokenRef = useRef(token);
  const [annotate, setAnnotate] = useState(false);
  const [selection, setSelection] = useState<HtmlSelectionEntry[]>([]);
  const selectionRef = useRef<HtmlSelectionEntry[]>([]);
  const [localComments, setLocalComments] = useState<ReviewComment[]>([]);
  const [popupOpen, setPopupOpen] = useState(false);
  const [popupAnchor, setPopupAnchor] = useState<PopupRectLike | null>(null);
  const [popupContainerRect, setPopupContainerRect] = useState<PopupRectLike | null>(null);
  const [summary, setSummary] = useState('');
  const childReadyRef = useRef(false);
  const queueRef = useRef<ZagPreviewEnvelope[]>([]);
  const [notReady, setNotReady] = useState(false);
  const notReadyRef = useRef(false);
  const readyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iframeLoadedRef = useRef(false);
  const pendingLocatesRef = useRef<Map<string, PendingLocate>>(new Map());
  const locateCounterRef = useRef(0);
  const recentRectRef = useRef<{ selector: string; rect: ZagRect } | null>(null);

  const effectiveComments = useMemo(
    () => (controlled ? comments ?? [] : localComments),
    [controlled, comments, localComments],
  );
  const annotatedSelectors = useMemo(
    () => annotatedSelectorsOf(effectiveComments),
    [effectiveComments],
  );
  const commentsRef = useRef<ReviewComment[]>(effectiveComments);
  const annotatedRef = useRef<string[]>(annotatedSelectors);

  const selectEnabled = controlled ? editable : annotate;
  const locateEnabled = controlled || annotate;
  const effectiveSelectEnabled = selectEnabled && !notReady;
  const refs = useRef({
    token,
    selectEnabled,
    locateEnabled,
    effectiveSelectEnabled,
    controlled,
  });
  useEffect(() => {
    commentsRef.current = effectiveComments;
    annotatedRef.current = annotatedSelectors;
    refs.current = { token, selectEnabled, locateEnabled, effectiveSelectEnabled, controlled };
  }, [annotatedSelectors, controlled, effectiveComments, effectiveSelectEnabled, locateEnabled, selectEnabled, token]);

  const { locateFailedIds, markLocated, markFailed, reset: resetLocateFeedback } = useLocateFeedback(
    effectiveComments.map((comment) => comment.id),
    contentVersion,
  );

  const clearReadyTimer = useCallback(() => {
    if (readyTimerRef.current !== null) {
      clearTimeout(readyTimerRef.current);
      readyTimerRef.current = null;
    }
  }, []);

  const clearPendingLocates = useCallback(() => {
    const entries = Array.from(pendingLocatesRef.current.values());
    pendingLocatesRef.current.clear();
    for (const entry of entries) {
      clearTimeout(entry.timer);
      entry.resolve('not-found');
    }
  }, []);

  // 内容变更：清空旧会话状态（新 token/key 已在同一渲染提交生效）
  useEffect(() => {
    if (prevTokenRef.current === token) return;
    prevTokenRef.current = token;
    clearReadyTimer();
    clearPendingLocates();
    iframeLoadedRef.current = false;
    childReadyRef.current = false;
    queueRef.current = [];
    setNotReady(false);
    notReadyRef.current = false;
    selectionRef.current = [];
    setSelection([]);
    setPopupOpen(false);
    setPopupAnchor(null);
    setPopupContainerRect(null);
    recentRectRef.current = null;
    resetLocateFeedback();
  }, [clearPendingLocates, clearReadyTimer, resetLocateFeedback, token]);

  const focusContainer = useCallback(() => {
    containerRef.current?.focus();
  }, []);

  const sendDirectCommand = useCallback((
    type: ZagPreviewEnvelope['type'],
    payload?: unknown,
    requestId?: string,
  ): boolean => {
    const envelope = buildEnvelope(refs.current.token, type, payload, requestId);
    const win = iframeRef.current?.contentWindow;
    if (!win) return false;
    try {
      win.postMessage(envelope, '*');
      return true;
    } catch {
      return false;
    }
  }, []);

  const postCommand = useCallback((type: ZagPreviewEnvelope['type'], payload?: unknown, requestId?: string) => {
    const envelope = buildEnvelope(refs.current.token, type, payload, requestId);
    const win = iframeRef.current?.contentWindow;
    if (childReadyRef.current && win) {
      try {
        win.postMessage(envelope, '*');
        return;
      } catch {
        // fallthrough to queue
      }
    }
    queueRef.current.push(envelope);
  }, []);

  const startReadyTimer = useCallback(() => {
    if (childReadyRef.current || readyTimerRef.current !== null) return;
    readyTimerRef.current = setTimeout(() => {
      readyTimerRef.current = null;
      if (childReadyRef.current) return;
      setNotReady(true);
      notReadyRef.current = true;
      logPreviewEvent(PREVIEW_EVENTS.htmlNotReady, { reason: 'timeout' });
      if (!refs.current.controlled) {
        setAnnotate(false);
        selectionRef.current = [];
        setSelection([]);
        setPopupOpen(false);
        setPopupAnchor(null);
        setPopupContainerRect(null);
        recentRectRef.current = null;
        containerRef.current?.focus();
      }
    }, READY_TIMEOUT_MS);
  }, []);

  // 模式切换只发消息，不改变 srcDoc/key
  useEffect(() => {
    postCommand('zag:setMode', { annotate: selectEnabled, locate: locateEnabled });
  }, [selectEnabled, locateEnabled, postCommand]);

  // 已批注集合变化时向子级同步高亮
  const selectedKey = selection.map((entry) => entry.selector).join('\u0000');
  const annotatedKey = annotatedSelectors.join('\u0000');
  useEffect(() => {
    postCommand('zag:syncHighlights', {
      selected: selectionRef.current.map((entry) => entry.selector),
      annotated: annotatedRef.current,
    });
  }, [selectedKey, annotatedKey, postCommand]);

  // 关闭批注模式 / 转终态：收起弹层并清理临时选中
  const prevSelectEnabledRef = useRef(selectEnabled);
  useEffect(() => {
    const was = prevSelectEnabledRef.current;
    prevSelectEnabledRef.current = selectEnabled;
    if (selectEnabled || !was) return;
    selectionRef.current = [];
    setSelection([]);
    setPopupOpen(false);
    setPopupAnchor(null);
    setPopupContainerRect(null);
    recentRectRef.current = null;
    focusContainer();
    postCommand('zag:clearSelection', {});
    postCommand('zag:syncHighlights', { selected: [], annotated: annotatedRef.current });
  }, [focusContainer, postCommand, selectEnabled]);

  // 滚动后过期矩形自动弃用
  useEffect(() => {
    const onScroll = (): void => {
      recentRectRef.current = null;
    };
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, []);

  // 组件卸载清理计时器与挂起定位
  useEffect(() => () => {
    clearReadyTimer();
    clearPendingLocates();
  }, [clearPendingLocates, clearReadyTimer]);

  const locateComment = useCallback((commentId: string): Promise<'located' | 'not-found'> => {
    const comment = commentsRef.current.find((item) => item.id === commentId);
    if (!comment || comment.anchor.kind !== 'html') return Promise.resolve('not-found');
    const selector = comment.anchor.selector;
    const iframeWindow = iframeRef.current?.contentWindow;
    if (!iframeWindow) return Promise.resolve('not-found');
    const requestId = `loc-${Date.now().toString(36)}-${++locateCounterRef.current}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingLocatesRef.current.delete(requestId);
        logPreviewEvent(PREVIEW_EVENTS.locateNotFound, { reason: 'locate-timeout' });
        resolve('not-found');
      }, LOCATE_TIMEOUT_MS);
      pendingLocatesRef.current.set(requestId, { timer, resolve });
      postCommand('zag:locate', { selector, requestId }, requestId);
    });
  }, [postCommand]);

  const logSelectorInvalid = useCallback((reason: ZagSelectorInvalidReason) => {
    logPreviewEvent(PREVIEW_EVENTS.htmlSelectorInvalid, { reason });
    toast.error('该元素暂不支持批注');
  }, []);

  const sendCurrentSync = useCallback(() => {
    postCommand('zag:syncHighlights', {
      selected: selectionRef.current.map((entry) => entry.selector),
      annotated: annotatedRef.current,
    });
  }, [postCommand]);

  // 子级消息处理
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      const win = iframeRef.current?.contentWindow;
      if (!win || event.source !== win) {
        logPreviewEvent(PREVIEW_EVENTS.htmlMessageDropped, { reason: 'source-mismatch' });
        return;
      }
      const data = event.data;
      if (!isZagEnvelope(data)) {
        logPreviewEvent(PREVIEW_EVENTS.htmlMessageDropped, { reason: 'invalid-envelope' });
        return;
      }
      if (data.token !== token) {
        logPreviewEvent(PREVIEW_EVENTS.htmlMessageDropped, { reason: 'token-mismatch' });
        return;
      }
      if (!isZagEvent(data)) {
        logPreviewEvent(PREVIEW_EVENTS.htmlMessageDropped, { reason: 'unexpected-type' });
        return;
      }

      if (data.type === 'zag:ready') {
        clearReadyTimer();
        setNotReady(false);
        notReadyRef.current = false;
        childReadyRef.current = true;
        // 先下发当前模式，确保队列中的 locate 等命令在正确 MODE 下执行
        try {
          win.postMessage(
            buildEnvelope(refs.current.token, 'zag:setMode', {
              annotate: refs.current.selectEnabled,
              locate: refs.current.locateEnabled,
            }),
            '*',
          );
        } catch {
          // ignore
        }
        const queued = queueRef.current;
        queueRef.current = [];
        for (const envelope of queued) {
          try {
            win.postMessage(envelope, '*');
          } catch {
            // ignore
          }
        }
        try {
          win.postMessage(
            buildEnvelope(refs.current.token, 'zag:syncHighlights', {
              selected: selectionRef.current.map((entry) => entry.selector),
              annotated: annotatedRef.current,
            }),
            '*',
          );
        } catch {
          // ignore
        }
        return;
      }

      if (data.type === 'zag:scroll') {
        recentRectRef.current = null;
        return;
      }

      if (data.type === 'zag:select') {
        if (!refs.current.effectiveSelectEnabled) {
          sendCurrentSync();
          return;
        }
        const validation = validateSelectPayload(data.payload);
        if (!validation.ok) {
          logSelectorInvalid(validation.reason);
          sendCurrentSync();
          return;
        }
        const payload = validation.payload;
        const entry: HtmlSelectionEntry = {
          selector: payload.selector,
          innerHtml: payload.innerHtml,
        };
        const prev = selectionRef.current;
        const exists = prev.some((item) => item.selector === entry.selector);
        const next = exists
          ? prev.filter((item) => item.selector !== entry.selector)
          : [...prev, entry];
        selectionRef.current = next;
        setSelection(next);
        if (next.length === 0) {
          recentRectRef.current = null;
          setPopupOpen(false);
          setPopupAnchor(null);
          setPopupContainerRect(null);
        } else if (!exists) {
          if (payload.rect) {
            recentRectRef.current = { selector: entry.selector, rect: payload.rect };
          } else if (
            recentRectRef.current &&
            !next.some((item) => item.selector === recentRectRef.current!.selector)
          ) {
            recentRectRef.current = null;
          }
        }
        postCommand('zag:syncHighlights', {
          selected: next.map((item) => item.selector),
          annotated: annotatedRef.current,
        });
        return;
      }

      if (data.type === 'zag:selector-invalid') {
        const payload = data.payload as { reason?: unknown } | undefined;
        const reason = isSelectorInvalidReason(payload?.reason) ? payload!.reason : 'round-trip-mismatch';
        logSelectorInvalid(reason);
        sendCurrentSync();
        return;
      }

      if (data.type === 'zag:locate-result') {
        const payload = data.payload as Partial<ZagLocateResultPayload> | undefined;
        const requestId = typeof payload?.requestId === 'string'
          ? payload.requestId
          : typeof data.requestId === 'string' ? data.requestId : '';
        const status = payload?.status === 'located' ? 'located' : 'not-found';
        const pending = pendingLocatesRef.current.get(requestId);
        if (!pending) return;
        clearTimeout(pending.timer);
        pendingLocatesRef.current.delete(requestId);
        pending.resolve(status);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [clearReadyTimer, logSelectorInvalid, postCommand, sendCurrentSync, token]);

  // 受控态 activeCommentId 变化 → 共用 locateComment 入口回执；内容刷新后重放当前定位
  useEffect(() => {
    if (!controlled) return;
    if (!activeCommentId) {
      postCommand('zag:clearLocate', {});
      return;
    }
    const comment = commentsRef.current.find((item) => item.id === activeCommentId);
    if (!comment || comment.anchor.kind !== 'html') return;
    let cancelled = false;
    void locateComment(activeCommentId).then((outcome) => {
      if (!cancelled) onLocateResult?.(activeCommentId, outcome);
    });
    return () => {
      cancelled = true;
    };
  }, [activeCommentId, controlled, locateComment, onLocateResult, postCommand, token]);

  const handleIframeLoad = (): void => {
    iframeLoadedRef.current = true;
    if (refs.current.selectEnabled || refs.current.locateEnabled) {
      startReadyTimer();
      if (!childReadyRef.current) sendDirectCommand('zag:ping', {});
    }
  };

  const handleToggleAnnotate = (): void => {
    if (notReadyRef.current) return;
    const next = !annotate;
    setAnnotate(next);
    setPopupOpen(false);
    setPopupAnchor(null);
    setPopupContainerRect(null);
    if (!next) focusContainer();
    if (next && !childReadyRef.current) {
      startReadyTimer();
      if (iframeLoadedRef.current) sendDirectCommand('zag:ping', {});
    }
  };

  const openPopup = (): void => {
    // 优先级：触发按钮（批注已选 N）→ 最近有效选中元素矩形 → toggle 缺省回退 → 预览容器
    let anchor: PopupRectLike | null = null;
    const triggerRect = triggerButtonRef.current?.getBoundingClientRect();
    if (triggerRect && (triggerRect.width > 0 || triggerRect.height > 0)) {
      anchor = rectToPlain(triggerRect);
    }
    if (!anchor) {
      const recent = recentRectRef.current;
      const iframe = iframeRef.current;
      if (recent && iframe && selectionRef.current.some((entry) => entry.selector === recent.selector)) {
        const iframeRect = iframe.getBoundingClientRect();
        const iframeWidth = iframe.clientWidth;
        const iframeHeight = iframe.clientHeight;
        const inIframeViewport = iframeWidth <= 0 || iframeHeight <= 0 || (
          recent.rect.x >= 0 &&
          recent.rect.y >= 0 &&
          recent.rect.x + recent.rect.width <= iframeWidth + 1 &&
          recent.rect.y + recent.rect.height <= iframeHeight + 1
        );
        if (inIframeViewport) {
          const candidate: PopupRectLike = {
            left: iframeRect.left + recent.rect.x,
            top: iframeRect.top + recent.rect.y,
            right: iframeRect.left + recent.rect.x + recent.rect.width,
            bottom: iframeRect.top + recent.rect.y + recent.rect.height,
            width: recent.rect.width,
            height: recent.rect.height,
          };
          const intersectsParentViewport = (candidate.bottom ?? 0) > 0 &&
            (candidate.top ?? 0) < window.innerHeight &&
            (candidate.right ?? 0) > 0 &&
            (candidate.left ?? 0) < window.innerWidth;
          if (intersectsParentViewport) anchor = candidate;
        }
      }
    }
    if (!anchor) {
      const toggleRect = toggleButtonRef.current?.getBoundingClientRect();
      if (toggleRect && (toggleRect.width > 0 || toggleRect.height > 0)) {
        anchor = rectToPlain(toggleRect);
      }
    }
    const container = containerRef.current;
    if (container) {
      const rect = container.getBoundingClientRect();
      setPopupContainerRect({
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
      });
    } else {
      setPopupContainerRect(null);
    }
    setPopupAnchor(anchor);
    setPopupOpen(true);
  };

  const addComment = (body: string): void => {
    const current = selectionRef.current;
    if (!refs.current.effectiveSelectEnabled || body.trim() === '') return;
    if (current.length === 0) {
      setPopupOpen(false);
      setPopupAnchor(null);
      setPopupContainerRect(null);
      focusContainer();
      return;
    }
    const now = new Date().toISOString();
    const created: ReviewComment[] = current.map((entry, index) => ({
      id: `html-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${index}`,
      anchor: { kind: 'html', selector: entry.selector, innerHtml: entry.innerHtml },
      body,
      createdAt: now,
    }));
    if (controlled) {
      for (const comment of created) onAddComment?.(comment);
    } else {
      setLocalComments((prev) => [...prev, ...created]);
    }
    selectionRef.current = [];
    setSelection([]);
    setPopupOpen(false);
    setPopupAnchor(null);
    setPopupContainerRect(null);
    recentRectRef.current = null;
    focusContainer();
    const annotated = annotatedSelectorsOf([...commentsRef.current, ...created]);
    postCommand('zag:clearSelection', {});
    postCommand('zag:syncHighlights', { selected: [], annotated });
  };

  const confirm = (): void => {
    onConfirm?.({
      target: { source: 'html', ...(filePath ? { filePath } : {}) },
      comments: localComments,
      ...(summary.trim() !== '' ? { summary: summary.trim() } : {}),
    });
    setLocalComments([]);
    setSummary('');
    selectionRef.current = [];
    setSelection([]);
    setPopupOpen(false);
    setPopupAnchor(null);
    setPopupContainerRect(null);
    recentRectRef.current = null;
    clearPendingLocates();
    resetLocateFeedback();
    postCommand('zag:clearSelection', {});
    postCommand('zag:clearLocate', {});
    postCommand('zag:syncHighlights', { selected: [], annotated: [] });
  };

  const handleListLocate = async (id: string): Promise<void> => {
    const outcome = await locateComment(id);
    if (!commentsRef.current.some((comment) => comment.id === id)) return;
    if (outcome === 'located') markLocated(id);
    else markFailed(id);
  };

  const removeLocalComment = (id: string): void => {
    const next = commentsRef.current.filter((comment) => comment.id !== id);
    setLocalComments(next);
    postCommand('zag:syncHighlights', {
      selected: selectionRef.current.map((entry) => entry.selector),
      annotated: annotatedSelectorsOf(next),
    });
  };

  const updateLocalComment = (id: string, body: string): void => {
    setLocalComments((prev) => prev.map((comment) => {
      if (comment.id !== id) return comment;
      return { ...comment, body };
    }));
  };

  const srcDoc = useMemo(
    () => injectSelectionScript(html, { token, initial: { annotate: false, locate: false } }),
    [html, token],
  );

  return (
    <div
      ref={containerRef}
      tabIndex={-1}
      className="flex h-full min-h-0 min-w-0 flex-col focus-visible:outline-none"
      data-testid="html-preview"
    >
      {truncated && (
        <div className="border-b border-warning/40 bg-warning/10 px-2 py-1 text-xs" data-testid="html-truncated">
          文件过大，内容已截断展示
        </div>
      )}
      {notReady && (
        <div
          role="status"
          className="border-b border-warning/40 bg-warning/10 px-2 py-1 text-xs text-warning-text"
          data-testid="html-not-ready"
        >
          预览未就绪，请重新打开
        </div>
      )}
      {!controlled && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-2 py-1">
          <button
            ref={toggleButtonRef}
            type="button"
            className={`rounded-sm px-2 py-1 text-xs disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${annotate ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
            onClick={handleToggleAnnotate}
            disabled={notReady}
            data-testid="html-annotate-toggle"
          >
            批注模式
          </button>
          {annotate && selection.length > 0 && (
            <button
              ref={triggerButtonRef}
              type="button"
              className="rounded-sm bg-primary px-2 py-1 text-xs text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={openPopup}
              data-testid="html-annotate-selected"
            >
              批注（已选 {selection.length}）
            </button>
          )}
          {annotate && (
            <button
              type="button"
              className="rounded-sm bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={confirm}
              disabled={localComments.length === 0}
              data-testid="html-confirm"
            >
              确认回传
            </button>
          )}
        </div>
      )}
      {controlled && selection.length > 0 && selectEnabled && (
        <div className="flex items-center gap-2 border-b border-border px-2 py-1">
          <button
            ref={triggerButtonRef}
            type="button"
            className="rounded-sm bg-primary px-2 py-1 text-xs text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={openPopup}
            data-testid="html-annotate-selected"
          >
            批注（已选 {selection.length}）
          </button>
        </div>
      )}
      <iframe
        ref={iframeRef}
        key={contentVersion}
        title="html-preview"
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        onLoad={handleIframeLoad}
        onScroll={() => {
          recentRectRef.current = null;
        }}
        className="min-h-64 w-full min-w-0 flex-1 border-0"
        data-testid="html-preview-frame"
      />
      {selectEnabled && popupOpen && (
        <AnnotationPopup
          anchorLabel={`已选 ${selection.length} 个元素`}
          anchorRect={popupAnchor}
          containerRect={popupContainerRect}
          onConfirm={addComment}
          onCancel={() => { setPopupOpen(false); focusContainer(); }}
        />
      )}
      {!controlled && annotate && (
        <div className="border-t border-border p-2">
          <AnnotationList
            comments={localComments}
            onRemove={removeLocalComment}
            onUpdate={updateLocalComment}
            onLocate={(id) => void handleListLocate(id)}
            locateFailedIds={locateFailedIds}
          />
          <div className="mt-2">
            <input
              className="w-full rounded-sm border border-input bg-background px-2 py-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              placeholder="总体意见（可选）"
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              data-testid="html-summary"
            />
          </div>
        </div>
      )}
    </div>
  );
}
