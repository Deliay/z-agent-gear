import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { CodePreview } from './CodePreview';
import { HtmlPreview } from './HtmlPreview';
import { MarkdownPreview } from './MarkdownPreview';
import { ReviewCommentList } from './ReviewCommentList';
import { useSessionFileContent } from './useSessionFileContent';
import {
  GET_SESSION_REVIEW,
  SUBMIT_SESSION_REVIEW,
  CANCEL_SESSION_REVIEW,
  type SessionReviewData,
  type SessionReviewCommentData,
  type SessionReviewStatus,
} from '../../../graphql/preview';
import type { ReviewComment, ReviewCommentPatch } from '../../../lib/preview/types';
import {
  REVIEW_STATUS_BADGE_CLASSES,
  reviewCancelReasonLabel,
  reviewCancelReasonTitle,
  reviewStatusLabel,
} from './review-status';
import { subscribeSessionReviewRefresh } from '../../sidebar/review-refresh';
import { ConfirmDialog } from '../../ui/confirm-dialog';
import {
  addReviewComment,
  clearReviewDraft,
  enterReviewDraftProtection,
  leaveReviewDraftProtection,
  removeReviewComment,
  setReviewDraftActiveFile,
  setReviewDraftSummary,
  updateReviewComment,
  useReviewDraft,
} from '../../../stores/review-draft';
import {
  buildReviewSubmission,
  classifyReviewSubmitError,
  formatReviewDraftAsText,
  hasReviewDraftContent,
  reviewSubmitErrorCode,
  reviewSubmitErrorMessage,
} from '../../../lib/review-submission';
import { logger } from '../../../lib/logger';
import { flushReviewDraftState } from '../../../stores/review-draft';
import { sanitizeReviewDraft, subscribeReviewDraftPersistError } from '../../../lib/review-draft';
import { formatDateTime } from '../../../lib/format';

/**
 * Review 标签页（#757 核心重写，叠加 #759 打磨）：
 * - 草稿提升至按 reviewId 隔离的模块级 store：切文件 / 切标签 / 刷新 / 离开会话不丢；
 * - review 模式内容组件受控、批注恒开、无「确认回传」与单文件总体意见；
 * - 「本文件批注」列表查看 / 就地编辑 / 删除 / 点击定位，锚点失效降级「位置已变化」；
 * - 终态统一视图模型（服务端 fileReviews 只读回看）；终态非空草稿进入保护态（复制 / 丢弃）；
 * - 提交一次携带全部文件批注；错误按 already-resolved / validation / auth / retryable 分流；
 * - 评审背景 / 空反馈防呆 / 取消评审 / 终态停轮询沿用 #759 口径。
 */

export interface ReviewPanelProps {
  reviewId: string;
  sessionId: string;
  /** 单条评审状态回写（§5.6：面板为单条权威源，终态/取消变化即时通知上层标签状态表） */
  onStatusChange?: (reviewId: string, status: SessionReviewStatus) => void;
  /** 评审不存在/不可见时的「返回会话」动作 */
  onBackToSession?: () => void;
}

type FileReviews = Record<string, ReviewComment[]>;

const EMPTY_FILES: string[] = [];

function componentKind(filePath: string): 'markdown' | 'html' | 'code' {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'markdown';
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html';
  return 'code';
}

/** 按目录分组（顶层目录 → 文件列表） */
function groupByDirectory(files: string[]): Array<{ dir: string; files: string[] }> {
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const index = file.lastIndexOf('/');
    const dir = index > 0 ? file.slice(0, index) : '.';
    const list = groups.get(dir) ?? [];
    list.push(file);
    groups.set(dir, list);
  }
  return [...groups.entries()].map(([dir, list]) => ({ dir, files: list }));
}

/** 服务端历史批注读取即清洗：未知锚点 / 空正文 / 未声明文件丢弃（防脏数据渲染异常） */
function cloneFileReviews(
  fileReviews: Record<string, SessionReviewCommentData[] | undefined> | null | undefined,
  files: string[],
): FileReviews {
  if (!fileReviews) return {};
  const sanitized = sanitizeReviewDraft(
    {
      v: 1,
      reviewId: 'server',
      updatedAt: Date.now(),
      fileReviews: fileReviews as unknown as Record<string, ReviewComment[]>,
      summary: '',
      activeFile: null,
    },
    'server',
    files,
  );
  return sanitized?.fileReviews ?? {};
}

/** 终态回看：服务端历史批注 + 未提交草稿（保护态）合并展示 */
function mergeFileReviews(server: FileReviews, draft: FileReviews): FileReviews {
  const merged: FileReviews = {};
  for (const [file, comments] of Object.entries(server)) merged[file] = [...comments];
  for (const [file, comments] of Object.entries(draft)) {
    merged[file] = [...(merged[file] ?? []), ...comments];
  }
  return merged;
}

export function ReviewPanel({ reviewId, sessionId, onStatusChange, onBackToSession }: ReviewPanelProps) {
  const [backgroundOpen, setBackgroundOpen] = useState(true);
  const [fileTreeOpen, setFileTreeOpen] = useState(true);
  const [cancelOpen, setCancelOpen] = useState(false);
  // 终态后停止详情轮询（评审结束后后台刷新归零）；切换 reviewId 时复位
  const [pollStopped, setPollStopped] = useState(false);
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  const [locateFailedIds, setLocateFailedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [submitted, setSubmitted] = useState<SessionReviewData | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const reviewIdRef = useRef(reviewId);

  const { data, loading: reviewLoading, refetch: refetchReview } = useQuery<{
    sessionReview: SessionReviewData | null;
  }>(GET_SESSION_REVIEW, {
    variables: { id: reviewId },
    fetchPolicy: 'cache-and-network',
    // 轮询不卸载已渲染内容（不闪骨架 / 不打断批注输入）
    notifyOnNetworkStatusChange: false,
    // 终态停止轮询；PENDING 保留 15s 兜底（SSE 漏事件时仍能收敛）
    pollInterval: pollStopped ? 0 : 15_000,
  });
  const review = submitted ?? data?.sessionReview ?? null;
  const resolved = review ? review.status !== 'PENDING' : false;
  const files = review?.files ?? EMPTY_FILES;

  const draft = useReviewDraft(reviewId, review ? files : null);
  const draftHasContent = hasReviewDraftContent(draft);

  useEffect(() => {
    if (reviewIdRef.current === reviewId) return;
    reviewIdRef.current = reviewId;
    setActiveCommentId(null);
    setLocateFailedIds(new Set());
    setSubmitted(null);
    setSubmitError(null);
    setPollStopped(false);
    setBackgroundOpen(true);
    setFileTreeOpen(true);
    setCancelOpen(false);
  }, [reviewId]);

  useEffect(() => {
    if (resolved) setPollStopped(true);
  }, [resolved]);

  // 终态 + 草稿非空 → 保护态；回到 PENDING（极少见）则解除保护态
  useEffect(() => {
    if (!review) return;
    if (resolved && draftHasContent) enterReviewDraftProtection(reviewId, files);
    else if (!resolved && draft.protection) leaveReviewDraftProtection(reviewId, files);
  }, [resolved, draftHasContent, draft.protection, reviewId, review, files]);

  // 草稿持久化降级（存储不可用 / 体积超限）一次性提示：评审与提交不阻断
  useEffect(() => {
    return subscribeReviewDraftPersistError((result) => {
      toast.warning(
        result === 'oversize'
          ? '草稿过大，本次仅保存在内存中，刷新后可能无法恢复'
          : '本地草稿保存不可用，刷新后无法恢复',
      );
    });
  }, []);

  // SSE 刷新信号：仅命中当前 reviewId（空载荷兼容旧整体广播）才精准 refetch
  useEffect(() => {
    return subscribeSessionReviewRefresh((payload) => {
      if (!payload || !payload.reviewId || payload.reviewId === reviewId) {
        void refetchReview();
      }
    });
  }, [refetchReview, reviewId]);

  const serverFileReviews = useMemo(
    () => cloneFileReviews(review?.fileReviews, files),
    [review?.fileReviews, files],
  );
  const viewFileReviews = useMemo<FileReviews>(() => {
    if (!resolved) return draft.fileReviews;
    if (draft.protection && draftHasContent) return mergeFileReviews(serverFileReviews, draft.fileReviews);
    return serverFileReviews;
  }, [draft.fileReviews, draft.protection, draftHasContent, resolved, serverFileReviews]);

  const activeFile =
    draft.activeFile && files.includes(draft.activeFile) ? draft.activeFile : files[0] ?? null;
  const activeComments = activeFile ? viewFileReviews[activeFile] ?? [] : [];
  const editable = !resolved && !draft.protection;

  // 单条评审状态权威回写：获得非空评审 / 状态变化（轮询或 SSE 触发 refetch）时通知上层。
  // 无评审不回调；依赖仅 id/status/回调，避免每次轮询数据对象变化都触发。
  const reviewStatus = review?.status;
  const resolvedReviewId = review?.id;
  useEffect(() => {
    if (!resolvedReviewId || !reviewStatus) return;
    onStatusChange?.(resolvedReviewId, reviewStatus);
  }, [resolvedReviewId, reviewStatus, onStatusChange]);

  const {
    status: fileStatus,
    content: fileContent,
    truncated: fileTruncated,
    error: fileError,
    retry: retryFile,
  } = useSessionFileContent(sessionId, activeFile ?? '', !activeFile);

  const [submitReview, { loading: submitting }] = useMutation<{ submitSessionReview: SessionReviewData }>(
    SUBMIT_SESSION_REVIEW,
    {
      refetchQueries: [{ query: GET_SESSION_REVIEW, variables: { id: reviewId } }],
    },
  );
  const [cancelReview, { loading: canceling }] = useMutation<{ cancelSessionReview: SessionReviewData }>(
    CANCEL_SESSION_REVIEW,
    {
      refetchQueries: [{ query: GET_SESSION_REVIEW, variables: { id: reviewId } }],
    },
  );

  const groups = useMemo(() => groupByDirectory(files), [files]);

  // 批注汇总（待审取草稿；终态回看取服务端快照）：与文件树计数同源
  const annotatedFileCount = useMemo(
    () => Object.values(viewFileReviews).filter((comments) => comments.length > 0).length,
    [viewFileReviews],
  );
  const annotationCount = useMemo(
    () => Object.values(viewFileReviews).reduce((total, comments) => total + comments.length, 0),
    [viewFileReviews],
  );
  const pendingAnnotationCount = useMemo(
    () => Object.values(draft.fileReviews).reduce((total, comments) => total + comments.length, 0),
    [draft.fileReviews],
  );
  const emptyFeedback = pendingAnnotationCount === 0 && draft.summary.trim() === '';

  const handleAddComment = useCallback(
    (comment: ReviewComment) => {
      if (!activeFile) return;
      addReviewComment(reviewId, files, activeFile, comment);
    },
    [activeFile, files, reviewId],
  );

  const handleLocateResult = useCallback((commentId: string, status: 'located' | 'not-found') => {
    setLocateFailedIds((prev) => {
      const next = new Set(prev);
      if (status === 'located') next.delete(commentId);
      else next.add(commentId);
      return next;
    });
  }, []);

  const submit = useCallback(
    async (action: 'approve' | 'reject' | 'comment') => {
      if (!review) return;
      if (action !== 'approve' && emptyFeedback) return;
      // 提交前强制落盘：即使 mutation 失败也不丢最近输入
      flushReviewDraftState(reviewId);
      setSubmitError(null);
      const payload = buildReviewSubmission(draft.fileReviews, draft.summary, files);
      try {
        const result = await submitReview({
          variables: {
            id: reviewId,
            input: { fileReviews: payload.fileReviews, comment: payload.comment, status: action },
          },
        });
        const returned = result.data?.submitSessionReview ?? null;
        clearReviewDraft(reviewId);
        setActiveCommentId(null);
        setLocateFailedIds(new Set());
        if (returned) setSubmitted(returned);
        toast.success('评审已提交');
      } catch (error) {
        const kind = classifyReviewSubmitError(error);
        // 结构化日志：错误类型/状态/错误码，不含批注正文与总体意见
        logger.error(
          { reviewId, reason: kind, status: review.status, code: reviewSubmitErrorCode(error) },
          '[review-submit-failed]',
        );
        const message = reviewSubmitErrorMessage(error);
        setSubmitError(message);
        toast.error(message);
        if (kind === 'already-resolved') {
          // 评审可能已被超时/用户取消收敛：以服务端终态为准
          void refetchReview();
        }
      }
    },
    [draft.fileReviews, draft.summary, emptyFeedback, files, refetchReview, review, reviewId, submitReview],
  );

  const handleCancel = useCallback(async () => {
    try {
      await cancelReview({ variables: { id: reviewId } });
      toast.success('评审已取消');
      setCancelOpen(false);
      // 取消成功后以服务端终态为准（refetchQueries 已收敛，这里再兜底一次）
      void refetchReview();
    } catch (error) {
      // 失败：提示可重试，刷新后仍以服务端为准（通常已被提交/超时/会话关闭收敛）
      toast.error(`取消失败：${(error as Error).message}，请重试`);
      setCancelOpen(false);
      void refetchReview();
    }
  }, [cancelReview, refetchReview, reviewId]);

  const discardDraft = useCallback(() => {
    clearReviewDraft(reviewId);
    setActiveCommentId(null);
    setLocateFailedIds(new Set());
  }, [reviewId]);

  const copyDraft = useCallback(async () => {
    const text = formatReviewDraftAsText(draft, files);
    if (!text) {
      toast.error('没有可复制的批注');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast.success('批注已复制');
    } catch {
      toast.error('复制失败，请手动选择文本复制');
    }
  }, [draft, files]);

  if (reviewLoading && !review) {
    return <div className="animate-pulse p-4 text-sm text-muted-foreground" data-testid="review-skeleton">加载中…</div>;
  }
  if (!review) {
    return (
      <div className="flex flex-col gap-2 p-4 text-sm text-muted-foreground" data-testid="review-not-found">
        <div>Review 不存在或已删除</div>
        {onBackToSession && (
          <button
            type="button"
            className="self-start rounded-sm border border-input px-2 py-1 text-xs hover:bg-muted"
            onClick={onBackToSession}
            data-testid="review-back-to-session"
          >
            返回会话
          </button>
        )}
      </div>
    );
  }

  const background = review.summary?.trim() ? review.summary : null;
  const badgeLabel = reviewStatusLabel(review.status);
  // 未知/历史取消原因降级：不展示原始英文枚举，仅保留「已取消」徽标
  const cancelReason = review.status === 'CANCELLED' ? reviewCancelReasonLabel(review.cancelReason) : null;
  const cancelReasonTitle = review.status === 'CANCELLED' ? reviewCancelReasonTitle(review.cancelReason) : null;

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" data-testid="review-panel">
      <div className="flex items-center gap-2 border-b border-border px-2 py-1">
        <span
          className={`shrink-0 rounded-sm px-2 py-0.5 text-xs ${REVIEW_STATUS_BADGE_CLASSES[review.status]}`}
          data-testid="review-status-badge"
        >
          {badgeLabel}
        </span>
        {review.comment && <span className="min-w-0 truncate text-xs text-muted-foreground">{review.comment}</span>}
        {cancelReason && (
          <span
            className="shrink-0 text-xs text-muted-foreground"
            title={cancelReasonTitle ?? undefined}
            data-testid="review-cancel-reason"
          >
            （{cancelReason}）
          </span>
        )}
        {resolved && review.resolvedAt && (
          <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground" data-testid="review-resolved-at">
            {formatDateTime(review.resolvedAt)}
          </span>
        )}
      </div>

      {background && (
        <div className="border-b border-border" data-testid="review-background">
          <button
            type="button"
            className="flex w-full items-center gap-1.5 px-2 py-1.5 text-left text-xs font-medium text-foreground hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={backgroundOpen}
            data-testid="review-background-toggle"
            onClick={() => setBackgroundOpen((prev) => !prev)}
          >
            {backgroundOpen ? (
              <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            ) : (
              <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            )}
            评审背景
          </button>
          {backgroundOpen && (
            <p
              className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words px-2 pb-2 text-xs text-muted-foreground"
              data-testid="review-background-content"
            >
              {background}
            </p>
          )}
        </div>
      )}

      {draft.protection && (
        <div className="border-b border-warning/40 bg-warning/10 px-2 py-1.5 text-xs" data-testid="review-protection">
          <div className="text-warning-text">评审已结束，以下批注未提交</div>
          {draft.summary.trim() !== '' && (
            <p
              className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-muted-foreground"
              data-testid="review-protection-summary"
            >
              总体意见：{draft.summary}
            </p>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="rounded-sm border border-input px-2 py-0.5 text-xs hover:bg-muted"
              onClick={() => void copyDraft()}
              data-testid="review-protection-copy"
            >
              复制批注
            </button>
            <button
              type="button"
              className="rounded-sm border border-input px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted"
              onClick={discardDraft}
              data-testid="review-protection-discard"
            >
              丢弃草稿
            </button>
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* 左侧文件树（可折叠；折叠后保留恢复入口） */}
        {fileTreeOpen ? (
          <div className="flex w-48 shrink-0 flex-col border-r border-border" data-testid="review-file-tree">
            <button
              type="button"
              className="flex items-center gap-1 border-b border-border/60 px-2 py-1 text-left text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-expanded={fileTreeOpen}
              data-testid="review-file-tree-toggle"
              onClick={() => setFileTreeOpen(false)}
            >
              <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              文件
            </button>
            <div className="min-h-0 flex-1 overflow-auto p-2">
              {groups.map((group) => (
                <div key={group.dir} className="mb-2">
                  <div className="truncate px-1 text-xs text-muted-foreground" title={group.dir}>{group.dir}</div>
                  {group.files.map((file) => (
                    <button
                      key={file}
                      type="button"
                      className={`flex w-full items-center justify-between truncate rounded-sm px-1 py-0.5 text-left text-xs ${file === activeFile ? 'bg-muted font-medium' : 'hover:bg-muted/50'}`}
                      onClick={() => {
                        setReviewDraftActiveFile(reviewId, files, file);
                        setActiveCommentId(null);
                      }}
                      title={file}
                      data-testid="review-file-item"
                      data-active={file === activeFile}
                    >
                      <span className="min-w-0 truncate">{file.split('/').pop()}</span>
                      {(viewFileReviews[file]?.length ?? 0) > 0 && (
                        <span className="ml-1 rounded-sm bg-muted px-1 text-xs tabular-nums" data-testid="review-file-count">
                          {viewFileReviews[file].length}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="flex w-7 shrink-0 flex-col items-center gap-1 border-r border-border py-2 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={fileTreeOpen}
            aria-label="展开文件树"
            data-testid="review-file-tree-expand"
            onClick={() => setFileTreeOpen(true)}
          >
            <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
          </button>
        )}
        {/* 右侧内容 + 本文件批注列表 */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="min-h-0 flex-1">
            {!activeFile && <div className="p-4 text-sm text-muted-foreground" data-testid="review-no-files">无评审文件</div>}
            {activeFile && fileStatus === 'loading' && (
              <div className="animate-pulse p-4 text-sm text-muted-foreground" data-testid="review-file-skeleton">加载中…</div>
            )}
            {activeFile && fileStatus === 'error' && (
              <div className="flex flex-col gap-2 p-4 text-sm" data-testid="review-file-error">
                <div className="text-destructive-text">加载失败：{fileError?.message ?? '文件内容读取失败'}</div>
                <div className="text-xs text-muted-foreground">
                  控制器可能离线、文件不可读，或 agent-gear 版本过低；若持续失败，请确认控制器上的 agent-gear 已升级到最新版本。
                </div>
                <button
                  type="button"
                  className="self-start rounded-sm border border-input px-2 py-1 text-xs hover:bg-muted"
                  data-testid="review-file-retry"
                  onClick={retryFile}
                >
                  重试
                </button>
              </div>
            )}
            {/* B2：内容恒只读（含 PENDING）；评审模式批注恒可用（终态只读定位） */}
            {activeFile && fileStatus === 'ready' && (
              <ReviewFileContent
                key={activeFile}
                sessionId={sessionId}
                filePath={activeFile}
                content={fileContent}
                truncated={fileTruncated}
                readOnly
                mode="review"
                comments={activeComments}
                editable={editable}
                activeCommentId={activeCommentId}
                onAddComment={handleAddComment}
                onUpdateComment={(patch) => updateReviewComment(reviewId, files, activeFile, patch.id, patch.body)}
                onRemoveComment={(commentId) => removeReviewComment(reviewId, files, activeFile, commentId)}
                onActivateComment={setActiveCommentId}
                onLocateResult={handleLocateResult}
              />
            )}
          </div>
          {activeFile && (
            <ReviewCommentList
              comments={activeComments}
              editable={editable}
              onUpdate={(commentId, body) => updateReviewComment(reviewId, files, activeFile, commentId, body)}
              onRemove={(commentId) => removeReviewComment(reviewId, files, activeFile, commentId)}
              onActivate={setActiveCommentId}
              locateFailedIds={locateFailedIds}
              emptyText={resolved && annotationCount === 0 ? '无批注内容' : undefined}
            />
          )}
        </div>
      </div>

      {/* 底部提交区（仅待审且未进入保护态） */}
      {!resolved && !draft.protection ? (
        <div className="border-t border-border p-2" data-testid="review-submit-area">
          <div className="mb-1 text-xs text-muted-foreground" data-testid="review-annotation-count">
            已批注 <span className="tabular-nums">{annotatedFileCount}</span> 个文件 · 共{' '}
            <span className="tabular-nums">{annotationCount}</span> 条批注
          </div>
          <textarea
            className="min-h-12 w-full rounded-sm border border-input bg-background p-2 text-xs"
            placeholder="总体评审意见"
            aria-label="总体评审意见"
            value={draft.summary}
            onChange={(event) => setReviewDraftSummary(reviewId, files, event.target.value)}
            data-testid="review-summary"
          />
          {submitError && (
            <p className="mt-1 text-xs text-destructive-text" data-testid="review-submit-error">
              {submitError}
            </p>
          )}
          {emptyFeedback && (
            <p className="mt-1 text-xs text-warning-text" data-testid="review-empty-feedback-hint">
              请至少添加一条批注或填写总体评审意见
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              className="rounded-sm border border-input px-2 py-1 text-xs text-muted-foreground hover:bg-muted disabled:opacity-50"
              onClick={() => setCancelOpen(true)}
              disabled={submitting || canceling}
              data-testid="review-cancel"
            >
              取消评审
            </button>
            <div className="flex gap-2">
              <button
                type="button"
                className="rounded-sm bg-success px-3 py-1 text-xs text-success-foreground hover:opacity-90 disabled:opacity-50"
                onClick={() => void submit('approve')}
                disabled={submitting}
                data-testid="review-approve"
              >
                通过
              </button>
              <button
                type="button"
                className="rounded-sm bg-destructive px-3 py-1 text-xs text-destructive-foreground hover:opacity-90 disabled:opacity-50"
                onClick={() => void submit('reject')}
                disabled={submitting || emptyFeedback}
                title={emptyFeedback ? '请至少添加一条批注或填写总体评审意见' : undefined}
                data-testid="review-reject"
              >
                驳回
              </button>
              <button
                type="button"
                className="rounded-sm bg-muted px-3 py-1 text-xs hover:opacity-90 disabled:opacity-50"
                onClick={() => void submit('comment')}
                disabled={submitting || emptyFeedback}
                title={emptyFeedback ? '请至少添加一条批注或填写总体评审意见' : undefined}
                data-testid="review-comment"
              >
                仅评论
              </button>
            </div>
          </div>
        </div>
      ) : resolved ? (
        <div className="border-t border-border p-2 text-xs text-muted-foreground" data-testid="review-resolved">
          评审已完成：{badgeLabel}
          {cancelReason ? `（${cancelReason}）` : ''}
          {review.comment ? ` — ${review.comment}` : ''}
        </div>
      ) : null}

      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title="取消本次评审？"
        description="取消后 Agent 将收到已取消结果，本次批注不会提交。"
        confirmLabel="确认取消评审"
        loading={canceling}
        onConfirm={handleCancel}
      />
    </div>
  );
}

interface ReviewFileContentProps {
  sessionId: string;
  filePath: string;
  content: string;
  truncated: boolean;
  readOnly: boolean;
  mode: 'review';
  comments: ReviewComment[];
  editable: boolean;
  activeCommentId: string | null;
  onAddComment: (comment: ReviewComment) => void;
  onUpdateComment: (patch: ReviewCommentPatch) => void;
  onRemoveComment: (commentId: string) => void;
  onActivateComment: (commentId: string | null) => void;
  onLocateResult: (commentId: string, status: 'located' | 'not-found') => void;
}

function ReviewFileContent({
  sessionId,
  filePath,
  content,
  truncated,
  readOnly,
  mode,
  comments,
  editable,
  activeCommentId,
  onAddComment,
  onUpdateComment,
  onRemoveComment,
  onActivateComment,
  onLocateResult,
}: ReviewFileContentProps) {
  const kind = componentKind(filePath);
  if (kind === 'markdown') {
    return (
      <MarkdownPreview
        source={content}
        filePath={filePath}
        truncated={truncated}
        readOnly={readOnly}
        mode={mode}
        comments={comments}
        editable={editable}
        activeCommentId={activeCommentId}
        onAddComment={onAddComment}
        onLocateResult={onLocateResult}
      />
    );
  }
  if (kind === 'html') {
    return (
      <HtmlPreview
        html={content}
        filePath={filePath}
        truncated={truncated}
        readOnly={readOnly}
        mode={mode}
        comments={comments}
        editable={editable}
        activeCommentId={activeCommentId}
        onAddComment={onAddComment}
        onLocateResult={onLocateResult}
      />
    );
  }
  return (
    <CodePreview
      sessionId={sessionId}
      filePath={filePath}
      content={content}
      truncated={truncated}
      readOnly={readOnly}
      mode={mode}
      comments={comments}
      editable={editable}
      activeCommentId={activeCommentId}
      onAddComment={onAddComment}
      onUpdateComment={onUpdateComment}
      onRemoveComment={onRemoveComment}
      onActivateComment={onActivateComment}
      onLocateResult={onLocateResult}
    />
  );
}
