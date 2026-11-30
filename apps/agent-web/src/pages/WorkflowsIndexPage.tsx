import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { GitBranch, Plus } from 'lucide-react';
import { useIsMobile } from '../hooks/useIsMobile';
import { useAuth } from '../stores/auth';
import { useHomeOverview } from '../stores/homeOverview';
import Sidebar from '../components/Sidebar';
import { EmptyState } from '../components/ui/empty-state';
import { Button } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { StatusBadge } from '../components/ui/status-badge';
import InstantiateWorkflowDialog from '../components/workflow/InstantiateWorkflowDialog';

export default function WorkflowsIndexPage() {
  const isMobile = useIsMobile();
  const { user } = useAuth();
  const { data, loading } = useHomeOverview();
  const navigate = useNavigate();
  const [showInstantiateDialog, setShowInstantiateDialog] = useState<string | null>(null);

  if (isMobile) {
    return <Sidebar name={user?.name ?? ''} mobile activeDomain="workflows" />;
  }

  const workflowInstances = [...(data?.workflowInstances ?? [])].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
  const controllers = data?.controllers ?? [];
  const defaultController = controllers.find((c) => c.status === 'online') ?? controllers[0];

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-8" data-testid="workflows-index-page">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">工作流实例</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            编排、追踪与审批多节点 Agent 工作流
          </p>
        </div>
        {defaultController && (
          <Button size="sm" onClick={() => setShowInstantiateDialog(defaultController.id)}>
            <Plus className="size-4" strokeWidth={1.75} />
            <span>实例化工作流</span>
          </Button>
        )}
      </div>

      {loading && !data ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2" data-testid="workflows-index-skeleton">
          <Skeleton variant="card" />
          <Skeleton variant="card" />
          <Skeleton variant="card" />
          <Skeleton variant="card" />
        </div>
      ) : workflowInstances.length === 0 ? (
        <EmptyState
          icon={GitBranch}
          title="暂无活跃工作流实例"
          description="从已配置的工作流或模板创建一个新实例开始编排"
          action={
            defaultController ? (
              <Button size="sm" onClick={() => setShowInstantiateDialog(defaultController.id)}>
                <Plus className="size-4" strokeWidth={1.75} />
                <span>实例化工作流</span>
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {workflowInstances.map((wf) => {
            const status =
              wf.currentNodeNames.length > 0
                ? 'RUNNING'
                : (wf.lastNodeStatus ?? 'INITIALIZING');
            return (
              <button
                key={wf.id}
                type="button"
                onClick={() => navigate(`/workflows/${wf.id}`)}
                className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card p-4 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium text-foreground">
                    {wf.name}
                  </span>
                  <StatusBadge domain="workflowNode" status={status} size="sm" />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="truncate">
                    {wf.controller?.name || '未知控制器'} ·{' '}
                    {wf.currentNodeNames[0] ?? wf.lastNodeName ?? '未开始'}
                  </span>
                  <span className="shrink-0 tabular-nums">
                    {new Date(wf.updatedAt).toLocaleDateString('zh-CN')}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {showInstantiateDialog && (
        <InstantiateWorkflowDialog
          open={true}
          onOpenChange={() => setShowInstantiateDialog(null)}
          controllerId={showInstantiateDialog}
        />
      )}
    </div>
  );
}
