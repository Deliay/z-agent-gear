import { useRef, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { GitBranch } from 'lucide-react';
import type { NeedsYouItemData } from '../../graphql/types';
import { COMPLETE_HUMAN_NODE, REJECT_NODE } from '../../graphql/workflow';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';
import { useWorkspaceAccess } from '../../stores/workspace';
import { classifyNeedsYouActionError, needsYouActionErrorMessage, needsYouRoute } from '../../lib/needs-you';
import { workflowNodeStatusLabel } from '../../lib/status-matrix';
import { NeedsYouCard, type NeedsYouResolvedHandler } from './NeedsYouCard';

type CompleteNodeMutation = { completeHumanNode: { id: string; status: string } };
type RejectNodeMutation = { rejectNode: { id: string; status: string } };

function unavailableReasonText(reason: string | null | undefined): string | null {
  if (!reason) return null;
  if (reason === 'CONTROLLER_OFFLINE') return '工作流实例不可用：控制器离线';
  if (reason === 'CONTROLLER_DELETED') return '工作流实例不可用：控制器已删除';
  return `工作流实例不可用（${reason}）`;
}

export interface WorkflowHumanNodeCardProps {
  item: NeedsYouItemData;
  focused?: boolean;
  removing?: boolean;
  onResolved: NeedsYouResolvedHandler;
}

/** 工作流人类节点卡片：产物可选输入后通过 / 打回（理由必填），复用既有 mutations。 */
export function WorkflowHumanNodeCard({
  item,
  focused,
  removing,
  onResolved,
}: WorkflowHumanNodeCardProps) {
  const payload = item.workflowHumanNode;
  const workspaceAccess = useWorkspaceAccess();
  const [completeNode] = useMutation<CompleteNodeMutation>(COMPLETE_HUMAN_NODE);
  const [rejectNode] = useMutation<RejectNodeMutation>(REJECT_NODE);
  const [output, setOutput] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const lastModeRef = useRef<'complete' | 'reject' | null>(null);

  const unavailable = unavailableReasonText(payload?.unavailableReason);
  const readOnlyReason = workspaceAccess.readOnly ? '当前工作区只读，无法完成或打回节点' : null;
  const disabled = submitting || !payload || Boolean(unavailable) || Boolean(readOnlyReason);
  const canReject = payload?.canReject === true;

  const run = async (mode: 'complete' | 'reject') => {
    if (disabled || submittingRef.current || !payload) return;
    if (mode === 'reject' && !reason.trim()) {
      setError('打回需要填写理由');
      return;
    }
    lastModeRef.current = mode;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      if (mode === 'complete') {
        await completeNode({
          variables: {
            instanceId: payload.instanceId,
            nodeId: payload.nodeId,
            input: output.trim() || null,
          },
        });
      } else {
        await rejectNode({
          variables: {
            instanceId: payload.instanceId,
            nodeId: payload.nodeId,
            reason: reason.trim(),
          },
        });
      }
      onResolved(item.key);
    } catch (err) {
      if (classifyNeedsYouActionError(err) === 'already_resolved') {
        onResolved(item.key, { alreadyResolved: true });
      } else {
        setError(needsYouActionErrorMessage(err, mode === 'complete' ? '完成节点失败，请重试' : '打回节点失败，请重试'));
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const goWorkflow = needsYouRoute(payload ? `/workflows/${encodeURIComponent(payload.instanceId)}` : item.route) ?? needsYouRoute(item);
  const retry = () => {
    const last = lastModeRef.current;
    if (last) void run(last);
    else setError(null);
  };

  return (
    <NeedsYouCard
      item={item}
      focused={focused}
      removing={removing}
      error={error}
      onRetry={retry}
      headerAction={
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-warning/15 text-warning-text">
          <GitBranch className="size-4" aria-hidden="true" />
        </span>
      }
    >
      {!payload ? (
        <p className="text-sm text-muted-foreground">该工作流节点信息不完整，请前往工作流查看。</p>
      ) : (
        <div className="space-y-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="rounded-full bg-muted px-2 py-0.5">{workflowNodeStatusLabel(payload.nodeStatus, 'HUMAN')}</span>
            <span className="min-w-0 break-words">{payload.instanceName} · {payload.nodeName}</span>
          </div>
          {payload.nodeDescription && (
            <p className="min-w-0 whitespace-pre-wrap break-words text-sm text-foreground">{payload.nodeDescription}</p>
          )}
          {(unavailable || readOnlyReason) && (
            <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text" data-testid="needs-you-workflow-unavailable">
              {unavailable ?? readOnlyReason}
              {unavailable && '；请前往工作流详情接续或处理。'}
            </p>
          )}
          <div className="space-y-1.5">
            <label htmlFor={`needs-you-workflow-output-${item.key}`} className="block text-xs font-medium text-muted-foreground">
              产物内容（可选）
            </label>
            <Textarea
              id={`needs-you-workflow-output-${item.key}`}
              data-testid="needs-you-workflow-output"
              value={output}
              rows={2}
              disabled={submitting || Boolean(unavailable) || Boolean(readOnlyReason)}
              placeholder="可输入节点产物内容后通过"
              onChange={(event) => setOutput(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor={`needs-you-workflow-reason-${item.key}`} className="block text-xs font-medium text-muted-foreground">
              打回理由{canReject ? '（打回必填）' : ''}
            </label>
            <Textarea
              id={`needs-you-workflow-reason-${item.key}`}
              data-testid="needs-you-workflow-reason"
              value={reason}
              rows={2}
              disabled={submitting || Boolean(unavailable) || Boolean(readOnlyReason) || !canReject}
              placeholder={canReject ? '填写打回理由' : '首节点无上游，不可打回'}
              onChange={(event) => setReason(event.target.value)}
            />
            {!canReject && (
              <p className="text-xs text-muted-foreground" data-testid="needs-you-workflow-cannot-reject">
                当前节点为首节点，无上游可打回。
              </p>
            )}
          </div>
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Button
              type="button"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled}
              aria-busy={submitting || undefined}
              data-testid="needs-you-workflow-complete"
              onClick={() => void run('complete')}
            >
              {submitting ? '提交中…' : '通过'}
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11 w-full sm:w-auto"
              disabled={disabled || !canReject || reason.trim().length === 0}
              title={!canReject ? '首节点无上游，不可打回' : reason.trim().length === 0 ? '打回需填写理由' : undefined}
              data-testid="needs-you-workflow-reject"
              onClick={() => void run('reject')}
            >
              打回
            </Button>
          </div>
          {goWorkflow && (
            <a
              href={goWorkflow}
              className="inline-flex min-h-11 items-center text-xs font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              前往工作流详情
            </a>
          )}
        </div>
      )}
    </NeedsYouCard>
  );
}
