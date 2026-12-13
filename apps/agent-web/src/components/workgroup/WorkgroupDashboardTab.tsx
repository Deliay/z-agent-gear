import { useRef, useState } from 'react';
import type { WorkgroupMemberData } from '@/graphql/workgroup';
import { cn } from '@/lib/utils';
import {
  isWorkgroupMemberNudgeable,
  workgroupMemberRuntimeVisual,
} from '@/lib/status-matrix';
import { formatRelativeTimeText, formatShortDateTime } from '@/lib/format';
import { harnessLabel } from '@/lib/harness-labels';
import { useNowTick } from '@/hooks/useNowTick';
import { memberWorktreeModeLabel, worktreeScopeLabel } from '@/lib/workgroup-worktree';
import { EmptyState } from '@/components/ui/empty-state';
import WorkgroupNudgeDialog from '@/components/workgroup/WorkgroupNudgeDialog';
import { Users } from 'lucide-react';

export interface WorkgroupDashboardTabProps {
  members: WorkgroupMemberData[];
  /** 当前左侧会话展示的成员 slug（高亮） */
  selectedSlug?: string | null;
  /** 点击成员行：切换左侧会话 */
  onSelectMember: (member: WorkgroupMemberData) => void;
  /** 点击 @人类 行：切右侧 Messages tab（不切左侧会话，D11） */
  onSelectHuman?: (member: WorkgroupMemberData) => void;
  /** 工作组已归档：成员会话仅只读回看 */
  archived?: boolean;
  /**
   * 手动继续失效成员（复用 resumeSession 链路，PRD 功能点 3）；
   * 仅 FAILED 且 sessionId 非空的成员渲染入口。
   */
  onResumeMember?: (member: WorkgroupMemberData) => void | Promise<void>;
  /**
   * 一键催促空闲成员（#761 / PRD 功能点 5）；
   * 仅 `ACTIVE + idling` 成员渲染入口，可选备注随 mutation 提交。
   */
  onNudgeMember?: (member: WorkgroupMemberData, note?: string) => Promise<void>;
}

const KIND_LABELS: Record<WorkgroupMemberData['kind'], string> = {
  ORCHESTRATOR: '编排者',
  MEMBER: '成员',
  HUMAN: '人类参与者',
};

const KIND_CLASSES: Record<WorkgroupMemberData['kind'], string> = {
  ORCHESTRATOR: 'border-transparent bg-primary/10 text-primary',
  MEMBER: 'border-transparent bg-secondary text-secondary-foreground',
  HUMAN: 'border-transparent bg-accent text-accent-foreground',
};

/**
 * 成员级 harness / 模式 / 模型只读展示（#648 功能点 2）：
 * - `agentConfig == null` → 「继承」徽标 + 继承组默认配置文案（契约未暴露组默认快照，故不复述值）；
 * - 有快照 → 「覆盖」徽标 + harness 展示名 · 模式 / 模型（空值显示「默认模式 / 默认模型」）。
 * 无任何编辑入口（创建后只读）。
 */
function MemberConfigCapsule({ member }: { member: WorkgroupMemberData }) {
  if (member.kind === 'HUMAN') return null;

  if (!member.agentConfig) {
    return (
      <p
        data-testid={`workgroup-member-config-${member.slug}`}
        className="mt-1 flex min-w-0 items-center gap-1.5"
      >
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
          继承
        </span>
        <span className="min-w-0 truncate text-xs text-muted-foreground">继承组默认配置</span>
      </p>
    );
  }

  const config = member.agentConfig;
  const mode = config.modeId?.trim() ? config.modeId : '默认模式';
  const model = config.modelId?.trim() ? config.modelId : '默认模型';
  const summary = `${harnessLabel(config.acpServerType)} · ${mode} · ${model}`;

  return (
    <p
      data-testid={`workgroup-member-config-${member.slug}`}
      className="mt-1 flex min-w-0 items-center gap-1.5"
      title={summary}
    >
      <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary">
        覆盖
      </span>
      <span className="min-w-0 truncate text-xs text-muted-foreground">{summary}</span>
    </p>
  );
}

/**
 * 成员工作目录类型（#760 功能点 3）：覆盖请求 + 生效范围，只读展示。
 * - 生效范围 GROUP_SHARED → 复用组共享副本（成员级 INHERIT 才可能出现）；
 * - MEMBER_ISOLATED → 独立副本；
 * - null → 直接使用项目工作区目录。
 */
function MemberWorktreeCapsule({ member }: { member: WorkgroupMemberData }) {
  if (member.kind === 'HUMAN') return null;

  const modeLabel = memberWorktreeModeLabel(member.worktreeMode);
  const scopeLabel = worktreeScopeLabel(member.worktreeScope);
  const detail =
    member.worktreeScope === 'GROUP_SHARED'
      ? '复用组共享副本'
      : member.worktreeScope === 'MEMBER_ISOLATED'
        ? '独立副本'
        : '直接使用项目工作区目录';
  const title = member.worktreePath ? `${detail}：${member.worktreePath}` : detail;

  return (
    <p
      data-testid={`workgroup-member-worktree-${member.slug}`}
      className="mt-1 flex min-w-0 items-center gap-1.5"
      title={title}
    >
      <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
        {modeLabel}
      </span>
      <span className="min-w-0 truncate text-xs text-muted-foreground">
        {scopeLabel} · {detail}
      </span>
    </p>
  );
}

/**
 * Dashboard 页签：成员（角色）列表与当前状态。
 *
 * 行点击切换左侧 `SessionView` 的会话；状态徽标复用 `lib/status-matrix`
 * 的语义 Token（禁止新增固定色值）。
 */
export default function WorkgroupDashboardTab({
  members,
  selectedSlug = null,
  onSelectMember,
  onSelectHuman,
  archived = false,
  onResumeMember,
  onNudgeMember,
}: WorkgroupDashboardTabProps) {
  const [resumingSlug, setResumingSlug] = useState<string | null>(null);
  const [nudgingSlug, setNudgingSlug] = useState<string | null>(null);
  const [nudgeTarget, setNudgeTarget] = useState<WorkgroupMemberData | null>(null);
  const busyRef = useRef(false);
  // 本地 30s 心跳：不依赖 Apollo 轮询重渲染，静止页面也推进「最后活动于 X」
  const nowTick = useNowTick();
  const now = new Date(nowTick);

  // 恢复与催促共享一把互斥锁：任一操作进行中，全部成员操作入口禁用
  const busySlug = resumingSlug ?? nudgingSlug;

  const handleResume = async (member: WorkgroupMemberData) => {
    // 互斥：恢复期间其余成员入口一律禁用（PRD「重复点击 / 并发触发仅一次生效」）
    if (busyRef.current || !onResumeMember) return;
    busyRef.current = true;
    setResumingSlug(member.slug);
    try {
      await onResumeMember(member);
    } finally {
      busyRef.current = false;
      setResumingSlug(null);
    }
  };

  const handleConfirmNudge = async (note?: string) => {
    if (!nudgeTarget || !onNudgeMember || busyRef.current) return;
    busyRef.current = true;
    setNudgingSlug(nudgeTarget.slug);
    try {
      await onNudgeMember(nudgeTarget, note);
      // 成功后由父级 refetch 刷新成员行；关闭弹窗
      setNudgeTarget(null);
    } finally {
      busyRef.current = false;
      setNudgingSlug(null);
    }
  };

  if (members.length === 0) {
    return (
      <EmptyState
        icon={Users}
        title="暂无成员"
        description="工作组创建后会自动拉起编排者（orchestrator）角色。"
      />
    );
  }

  return (
    <div className="space-y-2" data-testid="workgroup-dashboard">
      {archived && (
        <p
          data-testid="workgroup-dashboard-archived"
          className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          工作组已归档，成员会话仅供只读回看。
        </p>
      )}
      <ul className="space-y-2">
        {members.map((member) => {
          const isHuman = member.kind === 'HUMAN';
          const visual = workgroupMemberRuntimeVisual(member);
          const selected = !isHuman && member.slug === selectedSlug;
          const ended = member.state === 'DESTROYED';
          const canContinue =
            !archived &&
            !isHuman &&
            member.state === 'FAILED' &&
            Boolean(member.sessionId) &&
            Boolean(onResumeMember);
          const canNudge =
            !isHuman && isWorkgroupMemberNudgeable(member, archived) && Boolean(onNudgeMember);
          const resuming = resumingSlug === member.slug;
          const nudging = nudgingSlug === member.slug;
          // 恢复 / 催促期间禁用全部成员操作入口（含其他成员），避免并发被静默丢弃
          const actionInFlight = busySlug !== null;
          const actionBlockedByOther = actionInFlight && busySlug !== member.slug;
          const resumeBlockedByOther = actionInFlight && !resuming;
          const idleActionCount = member.idleActionCount ?? 0;
          const lastActivity = formatRelativeTimeText(member.lastSessionActivityAt, now);
          const statusUpdated = formatShortDateTime(member.statusUpdatedAt);
          const idleActionAt = formatShortDateTime(member.idleActionAt);
          // 「最后活动于」按 PRD 只用于空闲 / 停滞行；申报更新时间对所有非 HUMAN 成员展示
          const showRuntimeDetails =
            !isHuman &&
            !ended &&
            (member.sessionStatus === 'idling' || Boolean(member.idleStalled));
          const failureHint =
            !isHuman && member.state === 'FAILED'
              ? `${member.failReason ? `失败原因：${member.failReason}` : '会话异常结束或拉起失败。'}${
                  canContinue ? '可点击「继续」恢复。' : '需编排者重建角色。'
                }`
              : null;

          return (
            <li key={member.id}>
              <div className="flex min-w-0 items-stretch gap-1.5">
                <button
                  type="button"
                  data-testid={`workgroup-member-row-${member.slug}`}
                  data-state={member.state}
                  data-kind={member.kind}
                  aria-pressed={selected}
                  onClick={() => (isHuman ? onSelectHuman?.(member) : onSelectMember(member))}
                  className={cn(
                    'min-w-0 flex-1 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    selected
                      ? 'border-primary/40 bg-primary/5'
                      : 'border-border bg-card hover:bg-accent/40',
                  )}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
                      @{member.slug}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 rounded-full border px-1.5 py-0.5 text-xs font-medium',
                        KIND_CLASSES[member.kind],
                      )}
                    >
                      {KIND_LABELS[member.kind]}
                    </span>
                    {visual && (
                      <span
                        className={cn(
                          'ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium',
                          visual.badge,
                        )}
                      >
                        {visual.label}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 min-w-0 truncate text-sm font-medium text-foreground">
                    {member.subject || member.slug}
                  </p>
                  <MemberConfigCapsule member={member} />
                  <MemberWorktreeCapsule member={member} />
                  {isHuman ? (
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      人类参与者 · 点击查看消息
                    </p>
                  ) : member.statusSubject || member.statusDescription ? (
                    <p className="mt-0.5 min-w-0 truncate text-xs text-muted-foreground">
                      <span className="text-foreground">{member.statusSubject || '状态更新'}</span>
                      {member.statusDescription ? ` · ${member.statusDescription}` : ''}
                    </p>
                  ) : (
                    <p className="mt-0.5 text-xs text-muted-foreground">暂无状态更新</p>
                  )}
                  {!isHuman && (
                    <p
                      data-testid={`workgroup-member-status-updated-${member.slug}`}
                      className="mt-0.5 min-w-0 truncate text-xs text-muted-foreground"
                    >
                      申报更新于{' '}
                      {statusUpdated ? (
                        <span
                          className="tabular-nums"
                          title={member.statusUpdatedAt ?? undefined}
                        >
                          {statusUpdated}
                        </span>
                      ) : (
                        '尚未申报'
                      )}
                    </p>
                  )}
                  {showRuntimeDetails && (
                    <div
                      data-testid={`workgroup-member-runtime-${member.slug}`}
                      className="mt-1 space-y-0.5 text-xs text-muted-foreground"
                    >
                      <p className="min-w-0 truncate">
                        最后活动于{' '}
                        <span className="tabular-nums">{lastActivity ?? '未知'}</span>
                      </p>
                      {member.idleStalled && (
                        <p
                          data-testid={`workgroup-member-stalled-${member.slug}`}
                          className="min-w-0 break-words text-warning-text"
                        >
                          已自动处理{' '}
                          <span className="tabular-nums">{idleActionCount}</span>/2 次
                          {idleActionAt ? ` · 最近处理于 ${idleActionAt}` : ''}
                        </p>
                      )}
                    </div>
                  )}
                  {isHuman ? null : ended ? (
                    <p className="mt-1 text-xs text-muted-foreground">会话已结束，可只读回看。</p>
                  ) : failureHint ? (
                    <p className="mt-1 break-all text-xs text-destructive-text">{failureHint}</p>
                  ) : !member.sessionId ? (
                    <p className="mt-1 text-xs text-muted-foreground">会话创建中…</p>
                  ) : null}
                </button>
                {canContinue && (
                  <button
                    type="button"
                    data-testid={`workgroup-member-continue-${member.slug}`}
                    aria-label={`继续 ${member.slug} 的会话`}
                    aria-busy={resuming}
                    disabled={actionInFlight}
                    title={resumeBlockedByOther ? '正在恢复其他成员，请稍候' : undefined}
                    onClick={() => void handleResume(member)}
                    className="shrink-0 self-stretch rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {resuming ? '继续中...' : '继续'}
                  </button>
                )}
                {canNudge && (
                  <button
                    type="button"
                    data-testid={`workgroup-member-nudge-${member.slug}`}
                    aria-label={`催促继续 ${member.slug}`}
                    aria-busy={nudging}
                    disabled={actionInFlight}
                    title={actionBlockedByOther ? '正在处理其他成员，请稍候' : undefined}
                    onClick={() => setNudgeTarget(member)}
                    className="shrink-0 self-stretch rounded-lg border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {nudging ? '催促中...' : '催促继续'}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <WorkgroupNudgeDialog
        open={nudgeTarget !== null}
        member={nudgeTarget}
        onOpenChange={(open) => {
          if (!open && !busyRef.current) setNudgeTarget(null);
        }}
        onConfirm={handleConfirmNudge}
      />
    </div>
  );
}
