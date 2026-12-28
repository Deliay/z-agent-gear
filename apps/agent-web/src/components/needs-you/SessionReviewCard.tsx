import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { FileCheck2, Mic } from 'lucide-react';
import type { NeedsYouItemData } from '../../graphql/types';
import type { SubmitSessionReviewMutation } from '../../graphql/generated/operations';
import { SUBMIT_SESSION_REVIEW } from '../../graphql/preview';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';
import { ReviewDiffSummary } from './ReviewDiffSummary';
import DictationStatusBar from '../session/DictationStatusBar';
import { useDictation } from '../../hooks/useDictation';
import { useNowTick } from '../../hooks/useNowTick';
import { classifyNeedsYouActionError, isExpired, needsYouActionErrorMessage, needsYouRoute } from '../../lib/needs-you';
import { NeedsYouCard, type NeedsYouResolvedHandler } from './NeedsYouCard';

type ReviewAction = 'approve' | 'reject' | 'comment';

export interface SessionReviewCardProps {
  item: NeedsYouItemData;
  focused?: boolean;
  removing?: boolean;
  onResolved: NeedsYouResolvedHandler;
}

/** 会话变更评审卡片：简化 Diff 摘要 + 总体意见/语音听写 + 通过/驳回/仅评论。 */
export function SessionReviewCard({ item, focused, removing, onResolved }: SessionReviewCardProps) {
  const payload = item.review;
  const now = useNowTick(1000, Boolean(item.expiresAt));
  const expired = isExpired(item.expiresAt, now);
  const [submitReview] = useMutation<SubmitSessionReviewMutation>(SUBMIT_SESSION_REVIEW);
  const [comment, setComment] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingCaretRef = useRef<number | null>(null);
  const lastActionRef = useRef<ReviewAction | null>(null);

  const dictation = useDictation({
    value: comment,
    getCaret: () => textareaRef.current?.selectionStart ?? comment.length,
    getElement: () => textareaRef.current,
    onValueChange: (next, caret) => {
      setComment(next);
      pendingCaretRef.current = caret;
    },
    sessionId: item.key,
    disabled: submitting || expired,
  });

  useEffect(() => {
    if (pendingCaretRef.current === null) return;
    const element = textareaRef.current;
    if (!element) return;
    const caret = pendingCaretRef.current;
    pendingCaretRef.current = null;
    element.focus();
    element.setSelectionRange?.(caret, caret);
  }, [comment]);

  const files = useMemo(() => (Array.isArray(payload?.files) ? payload!.files : []), [payload]);
  const emptyComment = comment.trim().length === 0;
  const disabled = submitting || expired || !payload?.reviewId;

  const submit = async (action: ReviewAction) => {
    if (disabled || submittingRef.current || !payload) return;
    if (action !== 'approve' && emptyComment) {
      setError('驳回或仅评论需填写意见');
      return;
    }
    lastActionRef.current = action;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await submitReview({
        variables: {
          id: payload.reviewId,
          input: {
            fileReviews: {},
            comment: comment.trim() ? comment.trim() : null,
            status: action,
          },
        },
      });
      onResolved(item.key);
    } catch (err) {
      if (classifyNeedsYouActionError(err) === 'already_resolved') {
        onResolved(item.key, { alreadyResolved: true });
      } else {
        setError(needsYouActionErrorMessage(err, '评审提交失败，请重试'));
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const reviewHrefCandidate = item.sessionId
    ? `/sessions/${encodeURIComponent(item.sessionId)}?review=${encodeURIComponent(payload?.reviewId ?? item.sourceId)}`
    : null;
  const reviewHref = needsYouRoute(reviewHrefCandidate ?? item.route) ?? needsYouRoute(item);
  const retry = () => {
    const last = lastActionRef.current;
    if (last) void submit(last);
    else setError(null);
  };

  return (
    <NeedsYouCard
      item={item}
      focused={focused}
      removing={removing}
      expiredOverride={expired}
      now={item.expiresAt ? now : undefined}
      error={error}
      onRetry={retry}
      headerAction={
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-warning/15 text-warning-text">
          <FileCheck2 className="size-4" aria-hidden="true" />
        </span>
      }
    >
      {!payload ? (
        <p className="text-sm text-muted-foreground">该评审信息不完整，请前往会话查看。</p>
      ) : (
        <div className="space-y-3">
          {payload.summary && (
            <p className="min-w-0 break-words text-sm text-foreground">{payload.summary}</p>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span data-testid="needs-you-review-file-count" className="rounded-full bg-muted px-2 py-0.5 tabular-nums">
              {files.length} 个文件
            </span>
            {files[0] && <span className="min-w-0 break-all font-mono">{files[0]}</span>}
            {files.length > 1 && <span>等 {files.length} 个文件</span>}
          </div>
          {item.sessionId && files.length > 0 && (
            <ReviewDiffSummary sessionId={item.sessionId} files={files} />
          )}
          <div className="space-y-2">
            <label htmlFor={`needs-you-review-comment-${item.key}`} className="block text-xs font-medium text-muted-foreground">
              总体意见（驳回 / 仅评论必填）
            </label>
            <Textarea
              id={`needs-you-review-comment-${item.key}`}
              ref={textareaRef}
              data-testid="needs-you-review-comment"
              value={comment}
              disabled={submitting || expired}
              rows={3}
              maxLength={10000}
              placeholder="填写总体评审意见，可语音听写后编辑确认"
              onChange={(event) => {
                const next = event.target.value;
                dictation.handleManualChange(comment, next, event.target.selectionStart ?? next.length);
                setComment(next);
              }}
            />
            {!dictation.supported ? (
              <p className="text-xs text-muted-foreground" data-testid="needs-you-dictation-unsupported">
                当前浏览器不支持语音听写，可手动输入。
              </p>
            ) : dictation.status !== 'idle' ? (
              <DictationStatusBar status={dictation.status} onStop={dictation.stop} onCancel={dictation.cancel} />
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-11"
                disabled={submitting || expired}
                data-testid="needs-you-review-dictation"
                onClick={dictation.start}
              >
                <Mic className="size-3.5" aria-hidden="true" />
                语音听写
              </Button>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button
              type="button"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled}
              data-testid="needs-you-review-approve"
              onClick={() => void submit('approve')}
            >
              通过
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled || emptyComment}
              title={emptyComment ? '驳回需填写意见' : undefined}
              data-testid="needs-you-review-reject"
              onClick={() => void submit('reject')}
            >
              驳回
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled || emptyComment}
              title={emptyComment ? '仅评论需填写意见' : undefined}
              data-testid="needs-you-review-comment-submit"
              onClick={() => void submit('comment')}
            >
              仅评论
            </Button>
          </div>
          {emptyComment && (
            <p className="text-xs text-muted-foreground">驳回或仅评论需填写意见；通过可不填。</p>
          )}
          {reviewHref && (
            <a
              href={reviewHref}
              className="inline-flex min-h-11 items-center text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              查看完整评审
            </a>
          )}
        </div>
      )}
    </NeedsYouCard>
  );
}
