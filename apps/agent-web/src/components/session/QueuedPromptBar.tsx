import { useId, useState } from 'react';
import { ChevronDown, ChevronUp, Pencil, Send, Trash2, X, Zap } from 'lucide-react';
import type { QueuedPromptData, QueuedPromptPartData } from '../../graphql/types';
import type { SessionQueueError } from '../../stores/session-queue';

interface QueuedPromptBarProps {
  prompts: QueuedPromptData[];
  /** 队列错误留存（steer_timeout 在队列条常驻提示，dispatch_failed 仅 toast） */
  error?: SessionQueueError | null;
  /** 会话恢复后队列非空：高亮「继续发送 / 清空队列」确认条（PRD 功能点 5） */
  resumeHint?: boolean;
  /** 队列操作进行中（防连点） */
  busy?: boolean;
  /** 只读态禁止写操作（只读提示由会话视图统一展示） */
  readOnly?: boolean;
  onEdit?: (prompt: QueuedPromptData) => void;
  onRemove?: (prompt: QueuedPromptData) => void;
  onSteer?: (prompt: QueuedPromptData) => void;
  onContinue?: () => void;
  onClear?: () => void;
  onDismissError?: () => void;
}

const PART_TYPE_LABELS: Record<string, string> = {
  image: '图片',
  audio: '音频',
  resource: '资源',
  resource_link: '资源链接',
};

/** 非文本片段元信息：类型 / 名称 / 大小（摘要投影不含 base64 data） */
function partLabel(part: QueuedPromptPartData): string {
  const pieces: string[] = [PART_TYPE_LABELS[part.type] ?? part.type];
  const name = part.name ?? part.title ?? part.uri ?? part.description;
  if (name) pieces.push(name);
  if (typeof part.size === 'number' && part.size > 0) {
    pieces.push(`${Math.max(1, Math.round(part.size / 1024))} KB`);
  }
  return pieces.join(' · ');
}

const PREVIEW_MAX_CHARS = 200;

/** 预览先按字符截断再交给 line-clamp，避免 20 条 × 大文本造成 DOM/测量压力 */
function queuedContentPreview(content: string): string {
  const trimmed = content.trim();
  if (trimmed === '') return '（仅附件）';
  return trimmed.length > PREVIEW_MAX_CHARS ? `${trimmed.slice(0, PREVIEW_MAX_CHARS)}…` : trimmed;
}

/**
 * 待发队列管理条（PRD 功能点 2 / 5，T-PQW4~8）。
 *
 * 默认折叠为「待发 N 条」摘要；展开后按顺序展示文本预览与非文本片段占位卡片，
 * 单条支持编辑 / 删除 / 立即纠偏；空队列收起不占位。
 */
export default function QueuedPromptBar({
  prompts,
  error = null,
  resumeHint = false,
  busy = false,
  readOnly = false,
  onEdit,
  onRemove,
  onSteer,
  onContinue,
  onClear,
  onDismissError,
}: QueuedPromptBarProps) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();

  if (prompts.length === 0) return null;

  const actionsDisabled = busy || readOnly;
  // steer_timeout 提示与条目绑定：id 非空按 id 命中；后端实际载荷 id 为 null，
  // 此时绑定「队列中仍存在 STEER 项」；无 STEER 项则不展示。
  const errorPromptPresent = Boolean(
    error
    && error.kind === 'steer_timeout'
    && (error.queuedPromptId
      ? prompts.some((prompt) => prompt.id === error.queuedPromptId)
      : prompts.some((prompt) => prompt.mode === 'STEER')),
  );

  return (
    <div
      className="mx-auto w-full max-w-[780px] px-3 sm:px-4"
      data-testid="queued-prompt-bar"
      data-prompt-count={prompts.length}
    >
      {resumeHint && (
        <div
          className="mb-1 flex flex-wrap items-center gap-2 rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs text-warning-text"
          data-testid="queued-prompt-resume-hint"
          role="status"
        >
          <span className="min-w-0 flex-1">
            会话已恢复，仍有 <span className="tabular-nums">{prompts.length}</span> 条待发消息
          </span>
          <button
            type="button"
            className="rounded-md border border-warning/30 bg-card px-2 py-1 font-medium transition-colors hover:bg-warning/10 disabled:opacity-60"
            onClick={onContinue}
            disabled={actionsDisabled}
            data-testid="queued-prompt-continue"
          >
            继续发送
          </button>
          <button
            type="button"
            className="rounded-md px-2 py-1 text-muted-foreground transition-colors hover:text-destructive-text disabled:opacity-60"
            onClick={onClear}
            disabled={actionsDisabled}
            data-testid="queued-prompt-clear"
          >
            清空队列
          </button>
        </div>
      )}
      {errorPromptPresent && error && (
        <div
          className="mb-1 flex items-center gap-2 rounded-lg border border-warning/25 bg-warning/10 px-3 py-1.5 text-xs text-warning-text"
          role="status"
          data-testid="queued-prompt-error"
        >
          <span className="min-w-0 flex-1">纠偏未能中断当前生成，该消息将随本轮结束优先发送。</span>
          {onDismissError && (
            <button
              type="button"
              className="shrink-0 rounded-md px-1.5 py-0.5 text-muted-foreground transition-colors hover:text-foreground"
              onClick={onDismissError}
              data-testid="queued-prompt-error-dismiss"
            >
              知道了
            </button>
          )}
        </div>
      )}
      <div className="rounded-lg border border-border bg-card/80">
        <button
          type="button"
          className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          aria-controls={expanded ? listId : undefined}
          data-testid="queued-prompt-toggle"
        >
          <span className="font-medium text-foreground">
            待发 <span className="tabular-nums">{prompts.length}</span> 条
          </span>
          <span className="hidden min-w-0 flex-1 truncate sm:inline">
            {queuedContentPreview(prompts[0]?.content ?? '')}
          </span>
          {expanded ? (
            <ChevronUp className="ml-auto size-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDown className="ml-auto size-3.5 shrink-0" aria-hidden="true" />
          )}
        </button>
        {expanded && (
          <ul id={listId} className="max-h-56 space-y-1 overflow-y-auto border-t border-border/60 p-2" data-testid="queued-prompt-list">
            {prompts.map((prompt, index) => {
              const attachments = prompt.parts.filter((part) => part.type !== 'text');
              const isSteer = prompt.mode === 'STEER';
              const itemDisabled = actionsDisabled || prompt.status !== 'PENDING';
              return (
                <li
                  key={prompt.id}
                  className="flex min-w-0 items-start gap-2 rounded-md bg-muted/40 px-2 py-1.5"
                  data-testid="queued-prompt-item"
                  data-prompt-id={prompt.id}
                  data-prompt-mode={prompt.mode}
                >
                  <span className="mt-0.5 shrink-0 text-xs tabular-nums text-muted-foreground" data-testid="queued-prompt-order">
                    {index + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {isSteer && (
                        <span className="shrink-0 rounded-sm bg-primary/15 px-1 text-xs text-primary" data-testid="queued-prompt-steer-badge">
                          纠偏
                        </span>
                      )}
                      <p className="line-clamp-2 min-w-0 wrap-anywhere text-xs text-foreground" data-testid="queued-prompt-content">
                        {queuedContentPreview(prompt.content)}
                      </p>
                    </div>
                    {attachments.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1" data-testid="queued-prompt-parts">
                        {attachments.map((part, partIndex) => (
                          <span
                            key={`${prompt.id}-part-${partIndex}`}
                            className="max-w-full truncate rounded-sm border border-border bg-card px-1.5 py-0.5 text-xs text-muted-foreground"
                            data-testid="queued-prompt-part"
                            data-part-type={part.type}
                            title={partLabel(part)}
                          >
                            {partLabel(part)}
                          </span>
                        ))}
                      </div>
                    )}
                    {prompt.status === 'DISPATCHING' && (
                      <span className="mt-1 block text-xs text-muted-foreground">正在发送…</span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    {!isSteer && (
                      <button
                        type="button"
                        className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-primary/10 hover:text-primary disabled:opacity-50"
                        title="立即纠偏"
                        aria-label={`立即纠偏第 ${index + 1} 条`}
                        onClick={() => onSteer?.(prompt)}
                        disabled={itemDisabled}
                        data-testid="queued-prompt-steer"
                      >
                        <Zap className="size-3.5" aria-hidden="true" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                      title="编辑"
                      aria-label={`编辑第 ${index + 1} 条`}
                      onClick={() => onEdit?.(prompt)}
                      disabled={itemDisabled}
                      data-testid="queued-prompt-edit"
                    >
                      <Pencil className="size-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive-text disabled:opacity-50"
                      title="删除"
                      aria-label={`删除第 ${index + 1} 条`}
                      onClick={() => onRemove?.(prompt)}
                      disabled={itemDisabled}
                      data-testid="queued-prompt-remove"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {expanded && (
          <div className="flex justify-end border-t border-border/60 px-2 py-1" data-testid="queued-prompt-footer">
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-primary disabled:opacity-50"
              onClick={onContinue}
              disabled={actionsDisabled}
              data-testid="queued-prompt-send-next"
            >
              <Send className="size-3" aria-hidden="true" />
              继续发送队首
            </button>
          </div>
        )}
      </div>
      {!resumeHint && prompts.length > 0 && onClear && expanded && (
        <div className="mt-1 text-right">
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:text-destructive-text disabled:opacity-50"
            onClick={onClear}
            disabled={actionsDisabled}
            data-testid="queued-prompt-clear-all"
          >
            <X className="size-3" aria-hidden="true" />
            清空队列
          </button>
        </div>
      )}
    </div>
  );
}
