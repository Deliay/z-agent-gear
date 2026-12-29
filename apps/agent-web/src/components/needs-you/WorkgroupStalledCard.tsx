import { useRef, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { Users } from 'lucide-react';
import type { NeedsYouItemData } from '../../graphql/types';
import type { WorkgroupMemberData, NudgeWorkgroupMemberMutation } from '../../graphql/workgroup';
import { NUDGE_WORKGROUP_MEMBER } from '../../graphql/workgroup';
import { Button } from '../ui/button';
import WorkgroupNudgeDialog from '../workgroup/WorkgroupNudgeDialog';
import { useWorkspaceAccess } from '../../stores/workspace';
import { classifyNeedsYouActionError, needsYouActionErrorMessage, needsYouRoute } from '../../lib/needs-you';
import { NeedsYouCard, type NeedsYouResolvedHandler } from './NeedsYouCard';

function formatMoment(iso: string | null | undefined): string {
  if (!iso) return '暂无';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '暂无';
  return parsed.toLocaleString('zh-CN');
}

export interface WorkgroupStalledCardProps {
  item: NeedsYouItemData;
  focused?: boolean;
  removing?: boolean;
  onResolved: NeedsYouResolvedHandler;
}

/** 工作群组停滞升级卡片：展示停滞成员状态，卡片内催促（复用 WorkgroupNudgeDialog 语义）。 */
export function WorkgroupStalledCard({
  item,
  focused,
  removing,
  onResolved,
}: WorkgroupStalledCardProps) {
  const payload = item.workgroupStalled;
  const workspaceAccess = useWorkspaceAccess();
  const [nudgeMember] = useMutation<NudgeWorkgroupMemberMutation>(NUDGE_WORKGROUP_MEMBER);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lastNoteRef = useRef<{ note?: string } | null>(null);
  const readOnlyReason = workspaceAccess.readOnly ? '当前工作区只读，无法催促成员' : null;
  const route = needsYouRoute(item);

  const member = payload
    ? ({
        id: payload.memberId,
        slug: payload.memberSlug,
        subject: payload.memberSubject ?? payload.memberSlug,
        kind: 'WORKER',
        state: 'ACTIVE',
        sessionId: null,
        agentConfig: null,
        statusSubject: payload.statusSubject ?? null,
        statusDescription: payload.statusDescription ?? null,
      } as unknown as WorkgroupMemberData)
    : null;

  const handleConfirm = async (note?: string) => {
    if (!payload) return;
    lastNoteRef.current = { note };
    try {
      await nudgeMember({
        variables: {
          id: payload.workgroupId,
          memberId: payload.memberId,
          note: note ?? null,
        },
      });
      onResolved(item.key);
    } catch (err) {
      if (classifyNeedsYouActionError(err) === 'already_resolved') {
        onResolved(item.key, { alreadyResolved: true });
        return;
      }
      const message = needsYouActionErrorMessage(err, '催促失败，请重试');
      setError(message);
      throw new Error(message, { cause: err });
    }
  };

  return (
    <>
      <NeedsYouCard
        item={item}
        focused={focused}
        removing={removing}
        error={error}
        onRetry={() => {
          setError(null);
          const last = lastNoteRef.current;
          if (last) void handleConfirm(last.note).catch(() => undefined);
          else setDialogOpen(true);
        }}
        headerAction={
          <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-info/15 text-info-text">
            <Users className="size-4" aria-hidden="true" />
          </span>
        }
      >
        {!payload ? (
          <p className="text-sm text-muted-foreground">该工作群组停滞信息不完整，请前往工作组查看。</p>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-2 text-xs text-muted-foreground sm:grid-cols-2">
              <div className="min-w-0">
                <span className="block text-muted-foreground">停滞成员</span>
                <span className="block break-words text-foreground">
                  {payload.memberSubject ?? payload.memberSlug}（@{payload.memberSlug}）
                </span>
              </div>
              <div className="min-w-0">
                <span className="block text-muted-foreground">当前状态</span>
                <span className="block break-words text-foreground">
                  {payload.statusSubject || payload.statusDescription || '空闲停滞'}
                </span>
              </div>
              {payload.statusDescription && payload.statusSubject && (
                <div className="min-w-0 sm:col-span-2">
                  <span className="block break-words text-foreground">{payload.statusDescription}</span>
                </div>
              )}
              <div className="min-w-0">
                <span className="block text-muted-foreground">最后活动</span>
                <span className="block tabular-nums text-foreground">{formatMoment(payload.lastSessionActivityAt)}</span>
              </div>
              <div className="min-w-0">
                <span className="block text-muted-foreground">升级到人时间</span>
                <span className="block tabular-nums text-foreground">{formatMoment(payload.idleActionAt)}</span>
              </div>
            </div>
            {readOnlyReason && (
              <p className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text" data-testid="needs-you-workgroup-readonly">
                {readOnlyReason}
              </p>
            )}
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Button
                type="button"
                className="min-h-11 w-full sm:w-auto"
                disabled={Boolean(readOnlyReason)}
                data-testid="needs-you-workgroup-nudge"
                onClick={() => setDialogOpen(true)}
              >
                催促成员
              </Button>
              {route && (
                <a
                  href={route}
                  className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-input px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-auto"
                >
                  前往工作组
                </a>
              )}
            </div>
          </div>
        )}
      </NeedsYouCard>
      <WorkgroupNudgeDialog
        open={dialogOpen}
        member={member}
        onOpenChange={(next) => setDialogOpen(next)}
        onConfirm={handleConfirm}
      />
    </>
  );
}
