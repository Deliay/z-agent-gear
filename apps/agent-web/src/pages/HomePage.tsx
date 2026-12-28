import { useNavigate } from 'react-router-dom';
import {
  Activity,
  ClipboardCheck,
  GitBranch,
  GitPullRequest,
  MessageSquarePlus,
  Plus,
  Server,
  Workflow,
} from 'lucide-react';
import { useHomeOverview } from '../stores/homeOverview';
import { useWorkspaceStore } from '../stores/workspace';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/empty-state';
import { Skeleton } from '../components/ui/skeleton';
import { StatusBadge, StatusDot } from '../components/ui/status-badge';
import { NeedsYouHomeCard } from '../components/needs-you/NeedsYouHomeCard';

export default function HomePage() {
  const navigate = useNavigate();
  // 首屏数据由 MainLayout 的 HOME_OVERVIEW 统一下传，此处不再独立查询
  const { data, loading } = useHomeOverview();
  const { current: currentWorkspace } = useWorkspaceStore();

  const sessions = data?.sessions ?? [];
  const controllers = data?.controllers ?? [];
  const sessionTotalCount = data?.sessionTotalCount ?? sessions.length;
  const onlineControllers = controllers.filter((c) => c.status === 'online');

  const recentSessions = [...sessions]
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 5);

  // 工作流与协同动态区：全部消费 HOME_OVERVIEW（零新增查询）
  const workflowInstances = [...(data?.workflowInstances ?? [])]
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 4);
  const pendingTodos = (data?.todos ?? []).filter((todo) => !todo.resolvedAt);
  const pendingReviews = (data?.sessionReviews ?? []).filter((review) => review.status === 'PENDING');
  const attentionCount = pendingTodos.length + pendingReviews.length;

  return (
    <div className="mx-auto min-w-0 max-w-6xl space-y-6 px-4 py-6 sm:px-6 sm:py-8">
      {/* 顶栏：问候语 + 当前工作区胶囊 + 快捷动作 */}
      <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-5">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">
              欢迎使用 Agent Gear
            </h1>
            {currentWorkspace?.name && (
              <span className="inline-flex items-center rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                {currentWorkspace.name}
              </span>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            管理你的 Agent 会话、工作流编排、知识库与云端控制器
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => navigate('/workflows')}>
            <GitBranch className="size-4" strokeWidth={1.75} />
            <span>工作流</span>
          </Button>
          <Button size="sm" onClick={() => navigate('/sessions')}>
            <Plus className="size-4" strokeWidth={1.75} />
            <span>新建会话</span>
          </Button>
        </div>
      </header>

      <NeedsYouHomeCard />

      {/* 3 列 KPI 指标卡 */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3" data-testid="home-kpi-grid">
        <div className="min-w-0 rounded-lg border border-border bg-card p-4 shadow-[0_1px_2px_oklch(0.16_0.01_85/0.04)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-muted-foreground">在线控制器</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-success/12 text-success-text">
              <Activity className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </span>
          </div>
          {loading && !data ? (
            <Skeleton className="mt-2 h-8 w-16" />
          ) : (
            <p data-testid="home-kpi-online" className="mt-2 text-2xl font-semibold tracking-tight text-foreground tabular-nums">{onlineControllers.length}</p>
          )}
        </div>

        <div className="min-w-0 rounded-lg border border-border bg-card p-4 shadow-[0_1px_2px_oklch(0.16_0.01_85/0.04)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-muted-foreground">会话总数</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/12 text-primary">
              <MessageSquarePlus className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </span>
          </div>
          {loading && !data ? (
            <Skeleton className="mt-2 h-8 w-16" />
          ) : (
            <p
              data-testid="home-kpi-sessions"
              className="mt-2 text-2xl font-semibold tracking-tight text-foreground tabular-nums"
            >
              {sessionTotalCount}
            </p>
          )}
        </div>

        <div className="min-w-0 rounded-lg border border-border bg-card p-4 shadow-[0_1px_2px_oklch(0.16_0.01_85/0.04)]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-muted-foreground">控制器总数</span>
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <Server className="size-4" strokeWidth={1.75} aria-hidden="true" />
            </span>
          </div>
          {loading && !data ? (
            <Skeleton className="mt-2 h-8 w-16" />
          ) : (
            <p
              data-testid="home-kpi-controllers"
              className="mt-2 text-2xl font-semibold tracking-tight text-foreground tabular-nums"
            >
              {controllers.length}
            </p>
          )}
        </div>
      </div>

      {/* 双列主内容区：工作流动态 + 协同待处理 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <section
          className="min-w-0 rounded-lg border border-border bg-card p-4 shadow-[0_1px_2px_oklch(0.16_0.01_85/0.04)]"
          data-testid="home-dynamic-workflow"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Workflow className="size-4 text-muted-foreground" strokeWidth={1.75} />
              <span>工作流动态</span>
            </h2>
            <Button size="xs" variant="ghost" onClick={() => navigate('/workflows')}>
              查看全部
            </Button>
          </div>

          {loading && !data ? (
            <div className="space-y-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : workflowInstances.length === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">暂无进行中的工作流</p>
          ) : (
            <ul className="space-y-1">
              {workflowInstances.map((instance) => {
                const status =
                  instance.currentNodeNames.length > 0
                    ? 'RUNNING'
                    : (instance.lastNodeStatus ?? 'INITIALIZING');
                return (
                  <li key={instance.id}>
                    <button
                      type="button"
                      onClick={() => navigate(`/workflows/${instance.id}`)}
                      className="flex min-h-[40px] w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <StatusDot domain="workflowNode" status={status} />
                      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                        {instance.name}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {instance.currentNodeNames[0] ?? instance.lastNodeName ?? '未开始'}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section
          className="min-w-0 rounded-lg border border-border bg-card p-4 shadow-[0_1px_2px_oklch(0.16_0.01_85/0.04)]"
          data-testid="home-dynamic-collab"
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <ClipboardCheck className="size-4 text-muted-foreground" strokeWidth={1.75} />
              <span>协同待处理</span>
            </h2>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ${
                attentionCount > 0
                  ? 'bg-warning/15 text-warning-text'
                  : 'bg-muted text-muted-foreground'
              }`}
            >
              {attentionCount} 项
            </span>
          </div>

          {loading && !data ? (
            <div className="space-y-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : attentionCount === 0 ? (
            <p className="py-2 text-sm text-muted-foreground">暂无待处理的提问、审批与评审</p>
          ) : (
            <ul className="space-y-1">
              {pendingReviews.slice(0, 3).map((review) => (
                <li key={review.id}>
                  <button
                    type="button"
                    onClick={() =>
                      navigate(`/sessions/${review.sessionId}?review=${encodeURIComponent(review.id)}`)
                    }
                    className="flex min-h-[40px] w-full min-w-0 items-center gap-2.5 rounded-md border border-warning/25 bg-warning/8 px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <GitPullRequest className="size-4 shrink-0 text-warning-text" strokeWidth={1.75} />
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      待审查：{review.sessionTitle || review.files[0] || '会话内容'}
                    </span>
                  </button>
                </li>
              ))}
              {pendingTodos.slice(0, 3).map((todo) => (
                <li key={todo.id}>
                  <button
                    type="button"
                    onClick={() => navigate('/sessions')}
                    className="flex min-h-[40px] w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <ClipboardCheck className="size-4 shrink-0 text-info-text" strokeWidth={1.75} />
                    <span className="min-w-0 flex-1 truncate text-foreground">
                      待处理：{todo.title || '会话交互'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* 最近会话 */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-foreground">最近会话</h2>
          <Button size="xs" variant="outline" onClick={() => navigate('/sessions')}>
            查看全部
          </Button>
        </div>

        {loading && !data ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full rounded-lg" />
            <Skeleton className="h-16 w-full rounded-lg" />
          </div>
        ) : recentSessions.length === 0 ? (
          <EmptyState
            icon={MessageSquarePlus}
            title="暂无会话"
            description="创建一个新会话开始使用"
            action={
              <Button onClick={() => navigate('/sessions')}>
                新建会话
              </Button>
            }
          />
        ) : (
          <div className="space-y-2">
            {recentSessions.map((session) => (
              <button
                key={session.id}
                type="button"
                onClick={() => navigate(`/sessions/${session.id}`)}
                className="flex w-full min-w-0 items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  {session.cliAttentionActive ? (
                    <span
                      data-testid="home-session-attention-dot"
                      aria-hidden="true"
                      className="inline-block h-2 w-2 shrink-0 rounded-full bg-warning"
                    />
                  ) : (
                    <StatusDot domain="session" status={session.status} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-foreground">
                      {session.title || '新会话'}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <StatusBadge
                        domain="session"
                        status={session.status}
                        label={session.cliAttentionActive ? '需要关注' : undefined}
                        className={session.cliAttentionActive ? 'border-warning/40 bg-warning/15 text-warning-text' : undefined}
                        size="sm"
                        showDot={false}
                      />
                      {session.controllerName && (
                        <span className="truncate">{session.controllerName}</span>
                      )}
                    </div>
                    {session.cliAttentionActive && session.cliAttentionMessage && (
                      <div
                        data-testid="home-session-attention-message"
                        title={session.cliAttentionMessage}
                        className="mt-0.5 truncate text-xs text-warning-text"
                      >
                        {session.cliAttentionMessage}
                      </div>
                    )}
                  </div>
                </div>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {new Date(session.updatedAt).toLocaleDateString('zh-CN')}
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
