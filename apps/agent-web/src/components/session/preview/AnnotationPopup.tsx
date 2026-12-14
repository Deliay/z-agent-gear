import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  computePopupPosition,
  normalizePopupRect,
  type PopupPosition,
  type PopupRectLike,
} from '../../../lib/preview/popup-position';

/**
 * 批注输入弹层（提案 §5.1 / 实现计划 FE-10）：
 * portal 到 body + fixed 定位 + 视口上下翻转/水平钳制/内部滚动 +
 * Cmd/Ctrl+Enter 提交、Esc 取消（IME 组合输入不误触发）。
 */
export interface AnnotationPopupProps {
  /** 锚点摘要（展示于弹层顶部） */
  anchorLabel: string;
  onConfirm: (body: string) => void;
  onCancel: () => void;
  /** 锚定矩形（选区/元素/触发按钮），缺省回退容器矩形 */
  anchorRect?: PopupRectLike | null;
  /** 预览容器矩形（兜底锚定） */
  containerRect?: PopupRectLike | null;
  /** 快捷键提示文案 */
  shortcutHint?: string;
}

export function AnnotationPopup({
  anchorLabel,
  onConfirm,
  onCancel,
  anchorRect,
  containerRect,
  shortcutHint = 'Ctrl/⌘ + Enter 提交 · Esc 取消',
}: AnnotationPopupProps) {
  const [body, setBody] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  const resolveAnchor = useCallback((): PopupRectLike | null => {
    if (normalizePopupRect(anchorRect)) return anchorRect ?? null;
    if (normalizePopupRect(containerRect)) return containerRect ?? null;
    return null;
  }, [anchorRect, containerRect]);

  const measurePosition = useCallback((): PopupPosition => {
    const measured = popupRef.current?.getBoundingClientRect();
    return computePopupPosition(
      resolveAnchor(),
      { width: window.innerWidth, height: window.innerHeight },
      { width: measured?.width ?? 0, height: measured?.height ?? 0 },
    );
  }, [resolveAnchor]);

  const [position, setPosition] = useState<PopupPosition>(() =>
    computePopupPosition(
      resolveAnchor(),
      { width: typeof window === 'undefined' ? 1024 : window.innerWidth, height: typeof window === 'undefined' ? 768 : window.innerHeight },
      { width: 0, height: 0 },
    ),
  );

  useLayoutEffect(() => {
    setPosition(measurePosition());
    const handleResize = (): void => setPosition(measurePosition());
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [measurePosition]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = (): void => {
    const trimmed = body.trim();
    if (trimmed === '') return;
    onConfirm(trimmed);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    const native = event.nativeEvent;
    if (native.isComposing || native.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel();
      return;
    }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      submit();
    }
  };

  const content = (
    <div
      ref={popupRef}
      role="dialog"
      aria-label="添加批注"
      className="fixed z-50 flex max-w-[calc(100vw-16px)] flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
      style={{
        position: 'fixed',
        left: position.left,
        top: position.top,
        width: position.width,
        maxHeight: position.maxHeight > 0 ? position.maxHeight : undefined,
      }}
      data-testid="annotation-popup"
    >
      <div className="shrink-0 truncate text-xs text-muted-foreground" title={anchorLabel}>
        {anchorLabel}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <textarea
          ref={inputRef}
          className="min-h-16 w-full resize-none rounded-md border border-input bg-background p-2 text-sm text-foreground [field-sizing:content] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="输入批注内容"
          aria-label="批注内容"
          data-testid="annotation-input"
        />
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2">
        <span className="hidden min-w-0 truncate text-xs text-muted-foreground sm:inline">{shortcutHint}</span>
        <div className="ml-auto flex shrink-0 justify-end gap-2">
          <button
            type="button"
            className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onCancel}
            data-testid="annotation-cancel"
          >
            取消
          </button>
          <button
            type="button"
            className="rounded-md bg-primary px-2 py-1 text-xs text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            onClick={submit}
            disabled={body.trim() === ''}
            data-testid="annotation-confirm"
          >
            确认追加
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document === 'undefined') return content;
  return createPortal(content, document.body);
}
