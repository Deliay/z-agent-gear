import { useState } from 'react';
import { ChevronDown, ChevronRight, CheckCircle2, Circle, Loader2 } from 'lucide-react';
import { planEntries, planPreview, planSummary, planTitle } from './plan-summary';
import MarkdownContent from './MarkdownContent';
import type { SessionPlanData } from '../../graphql/types';

interface PlanFloatingCardProps {
  /** 当前计划集合（Session.plans 直读；多计划可切换查看） */
  plans: SessionPlanData[];
}

const statusIcons = {
  pending: Circle,
  in_progress: Loader2,
  completed: CheckCircle2,
};

const statusColors = {
  pending: 'text-muted-foreground',
  in_progress: 'text-primary',
  completed: 'text-success-text',
};

const statusLabels = {
  pending: '待处理',
  in_progress: '进行中',
  completed: '已完成',
};

export default function PlanFloatingCard({ plans }: PlanFloatingCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);

  if (plans.length === 0) return null;

  // 选中的计划被移除时回退到首个计划（无需 effect，派生即可收敛）
  const activePlan = plans.find((plan) => plan.planId === selectedPlanId) ?? plans[0];
  const entries = planEntries(activePlan);

  return (
    <div
      data-testid="plan-floating-card"
      className="sticky top-0 z-10 mb-2 rounded-lg border border-border bg-muted/90 shadow-md backdrop-blur-sm"
    >
      <div className="flex items-center gap-2 px-3 py-2 text-warning-text">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left hover:opacity-80 transition-opacity"
        >
          {expanded ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-warning-text" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-warning-text" />
          )}
          <span className="shrink-0 text-sm font-medium">
            计划{plans.length > 1 ? `（${plans.length}）` : ''}
          </span>
          {!expanded && (
            <span className="ml-auto min-w-0 truncate text-xs text-warning-text max-w-[50%]">
              {planPreview(activePlan)}
            </span>
          )}
          <span className="ml-2 min-w-0 max-w-[60%] shrink truncate text-xs tabular-nums text-warning-text">
            {plans.length > 1 ? `${planTitle(activePlan)} · ` : ''}
            {planSummary(activePlan)}
          </span>
        </button>
        {plans.length > 1 && (
          <select
            aria-label="切换计划"
            value={activePlan.planId}
            onChange={(event) => setSelectedPlanId(event.target.value)}
            className="max-w-36 shrink-0 rounded-md border border-input bg-background px-1.5 py-0.5 text-xs text-foreground"
          >
            {plans.map((plan) => (
              <option key={plan.planId} value={plan.planId}>
                {planTitle(plan)}
              </option>
            ))}
          </select>
        )}
      </div>
      {expanded && (
        <div className="space-y-1.5 border-t border-warning/20 px-3 py-2">
          {activePlan.planType === 'UNKNOWN' ? (
            <p className="text-xs text-muted-foreground">该计划类型暂不支持展示</p>
          ) : activePlan.planType === 'MARKDOWN' ? (
            <div className="max-h-60 overflow-auto">
              <MarkdownContent content={activePlan.content || ''} />
            </div>
          ) : (
            entries.map((entry, i) => {
              const Icon = statusIcons[entry.status as keyof typeof statusIcons] || Circle;
              const colorClass = statusColors[entry.status as keyof typeof statusColors] || 'text-muted-foreground';
              const label = statusLabels[entry.status as keyof typeof statusLabels] || '待处理';
              return (
                <div key={i} className="flex items-start gap-2">
                  <Icon className={`h-3.5 w-3.5 mt-0.5 shrink-0 ${entry.status === 'in_progress' ? 'animate-spin' : ''} ${colorClass}`} />
                  <div className="min-w-0 flex-1">
                    <div className={`text-xs whitespace-pre-wrap break-words ${entry.status === 'completed' ? 'line-through text-muted-foreground' : 'text-foreground'}`}>
                      {entry.content}
                    </div>
                    <div className={`text-xs mt-0.5 ${colorClass}`}>{label}</div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
