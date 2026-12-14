import { useEffect, useMemo, useRef, useState } from 'react';
import { injectSelectionScript, generateToken } from '../../../lib/preview/html-inject';
import { AnnotationPopup } from './AnnotationPopup';
import { AnnotationList } from './AnnotationList';
import type {
  AnnotationBatch,
  ReviewAnnotationBinding,
  ReviewComment,
} from '../../../lib/preview/types';

/**
 * HTML 沙箱预览 + 元素选择批注（提案 §5.2 实现点 2）。
 *
 * `iframe sandbox="allow-scripts"`（无 `allow-same-origin` → 不透明源）；
 * srcDoc 注入选择脚本（随机令牌），postMessage 回传经 `event.source` + token 双校验。
 * 多选/再点已选取消；「批注」对当前选择集生成批注（每元素一条）；「确认回传」
 * 输出 `AnnotationBatch{target:{source:'html'}}`。内容变更重建 iframe。
 *
 * 评审模式（`mode='review'`，受控）：批注常开、无开关 / 确认回传 / 单文件总体意见；
 * 终态 `editable=false` 仅注入定位脚本（`annotate=false && locate=true`），
 * `activeCommentId` → `postMessage({type:'zag:locate'})` 并等待 `locate-result` 回执。
 */
export interface HtmlPreviewProps extends ReviewAnnotationBinding {
  html: string;
  readOnly?: boolean;
  filePath?: string;
  /** 内容因 maxBytes 截断（顶部提示条） */
  truncated?: boolean;
  onConfirm?: (batch: AnnotationBatch) => void;
}

interface SelectionEntry {
  selector: string;
  innerHtml: string;
}

const INNER_HTML_STORE_LIMIT = 4000;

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
  const [token, setToken] = useState(() => generateToken());
  const [annotate, setAnnotate] = useState(false);
  const [selection, setSelection] = useState<SelectionEntry[]>([]);
  const [localComments, setLocalComments] = useState<ReviewComment[]>([]);
  const [popupOpen, setPopupOpen] = useState(false);
  const [summary, setSummary] = useState('');
  const commentsRef = useRef<ReviewComment[]>([]);

  const effectiveComments = useMemo(
    () => (controlled ? comments ?? [] : localComments),
    [controlled, comments, localComments],
  );
  const selectEnabled = controlled ? editable : annotate;
  const locateEnabled = controlled;

  // 内容变更重建 iframe（新令牌，旧脚本消息一律失效）
  const srcDoc = useMemo(
    () => injectSelectionScript(html, { annotate: selectEnabled, locate: locateEnabled, token }),
    [html, selectEnabled, locateEnabled, token],
  );
  useEffect(() => {
    setToken(generateToken());
    setSelection([]);
  }, [html]);

  // 只读 / 关闭批注后立即收起弹层，防止终态或预览关闭开关后仍能确认批注
  useEffect(() => {
    if (selectEnabled) return;
    setPopupOpen(false);
    setSelection([]);
  }, [selectEnabled]);

  // 定位逻辑只在 activeCommentId 变化时读一次批注
  useEffect(() => {
    commentsRef.current = effectiveComments;
  }, [effectiveComments]);

  useEffect(() => {
    if (!selectEnabled && !locateEnabled) return;
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data as {
        zagPreview?: boolean;
        token?: string;
        type?: string;
        payload?: (SelectionEntry & { truncated?: boolean; selected?: boolean }) | { status?: string };
      };
      if (!data?.zagPreview || data.token !== token || !data.payload) return;
      if (data.type === 'locate-result') {
        const status = (data.payload as { status?: string }).status;
        if (activeCommentId) onLocateResult?.(activeCommentId, status === 'located' ? 'located' : 'not-found');
        return;
      }
      if (data.type !== 'select' || !selectEnabled) return;
      const payload = data.payload as SelectionEntry & { truncated?: boolean; selected?: boolean };
      const entry: SelectionEntry = {
        selector: payload.selector,
        innerHtml: (payload.innerHtml ?? '').slice(0, INNER_HTML_STORE_LIMIT),
      };
      setSelection((prev) => {
        const exists = prev.find((item) => item.selector === entry.selector);
        // 再次点击已选元素 = 取消（脚本按 toggle 回传 selected 标志）
        if (exists && payload.selected === false) {
          return prev.filter((item) => item.selector !== entry.selector);
        }
        if (exists) return prev.map((item) => (item.selector === entry.selector ? entry : item));
        return [...prev, entry];
      });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [activeCommentId, locateEnabled, onLocateResult, selectEnabled, token]);

  // 定位：activeCommentId → iframe postMessage（无法选中元素时等待 locate-result 回执）
  useEffect(() => {
    if (!controlled || !activeCommentId) return;
    const comment = commentsRef.current.find((item) => item.id === activeCommentId);
    if (!comment || comment.anchor.kind !== 'html') return;
    const target = iframeRef.current?.contentWindow;
    if (!target) {
      onLocateResult?.(activeCommentId, 'not-found');
      return;
    }
    target.postMessage(
      { zagPreview: true, token, type: 'zag:locate', payload: { selector: comment.anchor.selector } },
      '*',
    );
  }, [controlled, activeCommentId, token, onLocateResult]);

  const addComment = (body: string): void => {
    // 终态（editable=false）/ 预览关闭批注模式的兜底拒绝：即使弹层在状态切换瞬间仍可见也不写草稿
    if (!selectEnabled || body === '') return;
    const now = new Date().toISOString();
    const created = selection.map((entry, index) => ({
      id: `html-${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${index}`,
      anchor: { kind: 'html' as const, selector: entry.selector, innerHtml: entry.innerHtml },
      body,
      createdAt: now,
    }));
    if (controlled) {
      for (const comment of created) onAddComment?.(comment);
    } else {
      setLocalComments((prev) => [...prev, ...created]);
    }
    setSelection([]);
    setPopupOpen(false);
  };

  const confirm = (): void => {
    onConfirm?.({
      target: { source: 'html', ...(filePath ? { filePath } : {}) },
      comments: localComments,
      ...(summary.trim() !== '' ? { summary: summary.trim() } : {}),
    });
    // A2：确认回传后清空批注状态
    setLocalComments([]);
    setSummary('');
    setSelection([]);
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-testid="html-preview">
      {truncated && (
        <div className="border-b border-warning/40 bg-warning/10 px-2 py-1 text-xs" data-testid="html-truncated">
          文件过大，内容已截断展示
        </div>
      )}
      {!controlled && (
        <div className="flex items-center gap-2 border-b border-border px-2 py-1">
          <button
            type="button"
            className={`rounded-sm px-2 py-1 text-xs ${annotate ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}
            onClick={() => {
              setAnnotate((value) => !value);
              setPopupOpen(false);
              setSelection([]);
            }}
            data-testid="html-annotate-toggle"
          >
            批注模式
          </button>
          {annotate && selection.length > 0 && (
            <button
              type="button"
              className="rounded-sm bg-primary px-2 py-1 text-xs text-primary-foreground"
              onClick={() => setPopupOpen(true)}
              data-testid="html-annotate-selected"
            >
              批注（已选 {selection.length}）
            </button>
          )}
          {annotate && (
            <button
              type="button"
              className="rounded-sm bg-primary px-2 py-1 text-xs text-primary-foreground disabled:opacity-50"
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
            type="button"
            className="rounded-sm bg-primary px-2 py-1 text-xs text-primary-foreground"
            onClick={() => setPopupOpen(true)}
            data-testid="html-annotate-selected"
          >
            批注（已选 {selection.length}）
          </button>
        </div>
      )}
      <iframe
        ref={iframeRef}
        key={srcDoc.length + ':' + token}
        title="html-preview"
        sandbox="allow-scripts"
        srcDoc={srcDoc}
        className="min-h-64 w-full flex-1 border-0"
        data-testid="html-preview-frame"
      />
      {selectEnabled && popupOpen && (
        <div className="relative border-t border-border p-2">
          <AnnotationPopup
            anchorLabel={`已选 ${selection.length} 个元素`}
            onConfirm={addComment}
            onCancel={() => setPopupOpen(false)}
          />
        </div>
      )}
      {!controlled && annotate && (
        <div className="relative border-t border-border p-2">
          <AnnotationList comments={localComments} onRemove={(id) => setLocalComments((prev) => prev.filter((c) => c.id !== id))} />
          <div className="mt-2">
            <input
              className="w-full rounded-sm border border-input bg-background px-2 py-1 text-xs"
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
