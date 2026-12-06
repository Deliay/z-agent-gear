import { CheckCircle2, Circle, Loader2 } from 'lucide-react';
import AcpCard from './AcpCard';
import MarkdownContent from './MarkdownContent';
import { planEntries, planSummary, planTitle } from './plan-summary';
import type { SessionPlanData } from '../../graphql/types';

interface PlanCardProps {
  /** 单个计划（多计划各自成卡；计划状态唯一来源 Session.plans） */
  plan: SessionPlanData;
  defaultCollapsed?: boolean;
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

export default function PlanCard({ plan, defaultCollapsed = true }: PlanCardProps) {
  const entries = planEntries(plan);
  const isUnknown = plan.planType === 'UNKNOWN';
  const isMarkdown = plan.planType === 'MARKDOWN';

  if (!isUnknown && !isMarkdown && entries.length === 0) return null;

  return (
    <AcpCard
      title={planTitle(plan)}
      summary={planSummary(plan)}
      defaultCollapsed={defaultCollapsed}
      color="yellow"
    >
      {isUnknown ? (
        <p className="text-sm text-muted-foreground" data-testid="plan-unknown">
          该计划类型暂不支持展示
        </p>
      ) : isMarkdown ? (
        <div className="space-y-2" data-testid="plan-markdown">
          {plan.path && (
            <div className="min-w-0 break-all font-mono text-xs text-muted-foreground">{plan.path}</div>
          )}
          <div className="max-h-80 overflow-auto">
            <MarkdownContent content={plan.content || ''} />
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {entries.map((entry, i) => {
            const Icon = statusIcons[entry.status as keyof typeof statusIcons] || Circle;
            const colorClass = statusColors[entry.status as keyof typeof statusColors] || 'text-muted-foreground';
            const label = statusLabels[entry.status as keyof typeof statusLabels] || '待处理';
            return (
              <div key={i} className="flex items-start gap-2">
                <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${entry.status === 'in_progress' ? 'animate-spin' : ''} ${colorClass}`} />
                <div className="min-w-0 flex-1">
                  <div className={`text-sm whitespace-pre-wrap break-words ${entry.status === 'completed' ? 'line-through text-muted-foreground' : 'text-foreground'}`}>
                    {entry.content}
                  </div>
                  <div className={`text-xs mt-0.5 ${colorClass}`}>{label}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </AcpCard>
  );
}
