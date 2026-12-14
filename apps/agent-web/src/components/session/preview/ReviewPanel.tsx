import { useMemo, useState, useCallback, useEffect } from 'react';
import { useQuery, useMutation } from '@apollo/client/react';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { CodePreview } from './CodePreview';
import { HtmlPreview } from './HtmlPreview';
import { MarkdownPreview } from './MarkdownPreview';
import { useSessionFileContent } from './useSessionFileContent';
import {
  GET_SESSION_REVIEW,
  SUBMIT_SESSION_REVIEW,
  CANCEL_SESSION_REVIEW,
  type SessionReviewData,
  type SessionReviewCommentData,
  type SessionReviewStatus,
} from '../../../graphql/preview';
import type { AnnotationBatch } from '../../../lib/preview/types';
import {
  REVIEW_STATUS_BADGE_CLASSES,
  reviewCancelReasonLabel,
  reviewStatusLabel,
} from './review-status';
import { subscribeSessionReviewRefresh } from '../../sidebar/review-refresh';
import { ConfirmDialog } from '../../ui/confirm-dialog';

/**
 * Review 标签页（#759 打磨）：
 * - 顶部可折叠「评审背景」（默认展开、纯文本、空白不占位）；
 * - 左侧文件树可折叠、长路径悬浮可见完整路径；
 * - 右侧按扩展名分流只读内容组件（Markdown/HTML/Code 统一透传截断提示）；
 * - 底部实时汇总「已批注 N 个文件 · 共 M 条批注」+ 总体意见；
 * - 空反馈防呆：0 批注且总体意见为空时「驳回 / 仅评论」禁用，「通过」始终可用；
 * - 取消评审（二次确认）+ 终态只读展示；
 * - 详情仅 PENDING 轮询，终态停止；SSE 刷新信号按 reviewId 精准 refetch。
 */

export interface ReviewPanelProps {
  reviewId: string;
  sessionId: string;
  onAnnotation?: (batch: AnnotationBatch) => void;
  /** 单条评审状态回写（§5.6：面板为单条权威源，终态/取消变化即时通知上层标签状态表） */
  onStatusChange?: (reviewId: string, status: SessionReviewStatus) => void;
}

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

export function ReviewPanel({ reviewId, sessionId, onStatusChange }: ReviewPanelProps) {
  const [currentFile, setCurrentFile] = useState<string | null>(null);
  const [fileReviews, setFileReviews] = useState<Record<string, SessionReviewCommentData[]>>({});
  // 本地总体意见（避免与 review.summary「评审背景」混淆；testid 保持 review-summary 兼容）
  const [overallComment, setOverallComment] = useState('');
  const [backgroundOpen, setBackgroundOpen] = useState(true);
  const [fileTreeOpen, setFileTreeOpen] = useState(true);
  const [cancelOpen, setCancelOpen] = useState(false);
  // 终态后停止详情轮询（评审结束后后台刷新归零）；切换 reviewId 时复位
  const [pollStopped, setPollStopped] = useState(false);

  const { data, loading: reviewLoading, refetch: refetchReview } = useQuery<{
    sessionReview: SessionReviewData | null;
  }>(GET_SESSION_REVIEW, {
    variables: { id: reviewId },
    fetchPolicy: 'cache-and-network',
    // 终态停止轮询；PENDING 保留 15s 兜底（SSE 漏事件时仍能收敛）
    pollInterval: pollStopped ? 0 : 15_000,
  });
  const review = data?.sessionReview ?? null;
  const resolved = review ? review.status !== 'PENDING' : false;

  useEffect(() => {
    // 切换 reviewId 时清空全部本地评审态，避免跨评审串用批注/选中文件/总体意见
    setCurrentFile(null);
    setFileReviews({});
    setOverallComment('');
    setBackgroundOpen(true);
    setFileTreeOpen(true);
    setCancelOpen(false);
    setPollStopped(false);
  }, [reviewId]);

  useEffect(() => {
    if (resolved) setPollStopped(true);
  }, [resolved]);

  // SSE 刷新信号：仅命中当前 reviewId（空载荷兼容旧整体广播）才精准 refetch
  useEffect(() => {
    return subscribeSessionReviewRefresh((payload) => {
      if (!payload || !payload.reviewId || payload.reviewId === reviewId) {
        void refetchReview();
      }
    });
  }, [refetchReview, reviewId]);

  // 单条评审状态权威回写：获得非空评审 / 状态变化（轮询或 SSE 触发 refetch）时通知上层。
  // 无评审不回调；依赖仅 id/status/回调，避免每次轮询数据对象变化都触发。
  const reviewStatus = review?.status;
  const resolvedReviewId = review?.id;
  useEffect(() => {
    if (!resolvedReviewId || !reviewStatus) return;
    onStatusChange?.(resolvedReviewId, reviewStatus);
  }, [resolvedReviewId, reviewStatus, onStatusChange]);

  const activeFile = currentFile ?? review?.files[0] ?? null;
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

  const groups = useMemo(() => groupByDirectory(review?.files ?? []), [review?.files]);

  // 批注汇总：已批注文件数（非空 key）与批注总条数，与文件树计数同源
  const annotatedFileCount = useMemo(
    () => Object.values(fileReviews).filter((comments) => comments.length > 0).length,
    [fileReviews],
  );
  const annotationCount = useMemo(
    () => Object.values(fileReviews).reduce((total, comments) => total + comments.length, 0),
    [fileReviews],
  );
  const emptyFeedback = annotationCount === 0 && overallComment.trim() === '';

  const handleFileAnnotation = useCallback(
    (file: string) => (batch: AnnotationBatch) => {
      // A2：批注按文件聚合进 file_reviews（key 隔离 + 组件确认后清空，无跨文件串扰）。
      // A1：组件确认后清空本地列表，本侧按 id 合并追加——同文件多轮/往返批注累积不丢失。
      // B5-1：Review 场景批注经 file_reviews 结构化回传 Agent，不回传输入区（PRD §3.3）。
      setFileReviews((prev) => {
        const existing = prev[file] ?? [];
        const seen = new Set(existing.map((comment) => comment.id));
        const additions = (batch.comments as unknown as SessionReviewCommentData[]).filter(
          (comment) => !seen.has(comment.id),
        );
        return { ...prev, [file]: [...existing, ...additions] };
      });
    },
    [],
  );

  const submit = useCallback(
    async (action: 'approve' | 'reject' | 'comment') => {
      if (action !== 'approve' && emptyFeedback) return;
      try {
        await submitReview({
          variables: {
            id: reviewId,
            input: { fileReviews, comment: overallComment.trim() !== '' ? overallComment.trim() : null, status: action },
          },
        });
        toast.success('评审已提交');
      } catch (error) {
        toast.error(`评审提交失败：${(error as Error).message}，可重试`);
        // 提交时评审可能已被超时/用户取消收敛：以服务端终态为准，避免停留在可重复提交的表单
        void refetchReview();
      }
    },
    [emptyFeedback, fileReviews, overallComment, refetchReview, reviewId, submitReview],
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

  if (reviewLoading && !review) {
    return <div className="animate-pulse p-4 text-sm text-muted-foreground" data-testid="review-skeleton">加载中…</div>;
  }
  if (!review) {
    return <div className="p-4 text-sm text-muted-foreground" data-testid="review-not-found">Review 不存在或已删除</div>;
  }

  const background = review.summary?.trim() ? review.summary : null;
  const badgeLabel = reviewStatusLabel(review.status);
  // 未知/历史取消原因降级：不展示原始英文枚举，仅保留「已取消」徽标
  const cancelReason = review.status === 'CANCELLED' ? reviewCancelReasonLabel(review.cancelReason) : null;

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
          <span className="shrink-0 text-xs text-muted-foreground" data-testid="review-cancel-reason">
            （{cancelReason}）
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
                      onClick={() => setCurrentFile(file)}
                      title={file}
                      data-testid="review-file-item"
                      data-active={file === activeFile}
                    >
                      <span className="min-w-0 truncate">{file.split('/').pop()}</span>
                      {(fileReviews[file]?.length ?? 0) > 0 && (
                        <span className="ml-1 rounded-sm bg-muted px-1 text-xs tabular-nums" data-testid="review-file-count">
                          {fileReviews[file].length}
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
        {/* 右侧内容组件 */}
        <div className="min-w-0 flex-1">
          {!activeFile && <div className="p-4 text-sm text-muted-foreground">无评审文件</div>}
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
          {/* B2：内容恒只读（含 PENDING），批注恒可用 */}
          {activeFile && fileStatus === 'ready' && (
            <ReviewFileContent
              key={activeFile}
              filePath={activeFile}
              content={fileContent}
              truncated={fileTruncated}
              readOnly
              onConfirm={handleFileAnnotation(activeFile)}
            />
          )}
        </div>
      </div>

      {/* 底部提交区 */}
      {!resolved ? (
        <div className="border-t border-border p-2" data-testid="review-submit-area">
          <div className="mb-1 text-xs text-muted-foreground" data-testid="review-annotation-count">
            已批注 <span className="tabular-nums">{annotatedFileCount}</span> 个文件 · 共{' '}
            <span className="tabular-nums">{annotationCount}</span> 条批注
          </div>
          <textarea
            className="min-h-12 w-full rounded-sm border border-input bg-background p-2 text-xs"
            placeholder="总体评审意见"
            aria-label="总体评审意见"
            value={overallComment}
            onChange={(event) => setOverallComment(event.target.value)}
            data-testid="review-summary"
          />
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
      ) : (
        <div className="border-t border-border p-2 text-xs text-muted-foreground" data-testid="review-resolved">
          评审已完成：{badgeLabel}
          {cancelReason ? `（${cancelReason}）` : ''}
          {review.comment ? ` — ${review.comment}` : ''}
        </div>
      )}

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

function ReviewFileContent({
  filePath,
  content,
  truncated,
  readOnly,
  onConfirm,
}: {
  filePath: string;
  content: string;
  truncated: boolean;
  readOnly: boolean;
  onConfirm: (batch: AnnotationBatch) => void;
}) {
  const kind = componentKind(filePath);
  if (kind === 'markdown') {
    return (
      <MarkdownPreview
        source={content}
        filePath={filePath}
        truncated={truncated}
        readOnly={readOnly}
        onConfirm={onConfirm}
      />
    );
  }
  if (kind === 'html') {
    return (
      <HtmlPreview html={content} filePath={filePath} truncated={truncated} readOnly={readOnly} onConfirm={onConfirm} />
    );
  }
  return <CodePreview filePath={filePath} content={content} truncated={truncated} readOnly={readOnly} onConfirm={onConfirm} />;
}
