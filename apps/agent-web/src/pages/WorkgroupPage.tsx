import { useEffect, useState } from 'react';
import { useQuickJumpRecentVisit } from '../hooks/useQuickJumpRecentVisit';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@apollo/client/react';
import { toast } from 'sonner';
import { Archive, MessageSquare, Network, Trash2, Users } from 'lucide-react';
import {
  ARCHIVE_WORKGROUP,
  DELETE_WORKGROUP,
  DESTROY_WORKGROUP_MEMBER,
  GET_WORKGROUP,
  GET_WORKGROUP_SUMMARIES,
  NUDGE_WORKGROUP_MEMBER,
  RETRY_WORKGROUP_MEMBER,
  SWITCH_WORKGROUP_MEMBER_MODEL,
  type ArchiveWorkgroupMutation,
  type DeleteWorkgroupMutation,
  type DestroyWorkgroupMemberMutation,
  type GetWorkgroupQuery,
  type NudgeWorkgroupMemberMutation,
  type RetryWorkgroupMemberMutation,
  type SwitchWorkgroupMemberModelMutation,
  type WorkgroupMemberData,
} from '@/graphql/workgroup';
import {
  RELEASE_RESOURCE_SCOPE,
  type ReleaseResourceScopeMutation,
} from '@/graphql/workflow';
import { RESUME_SESSION } from '@/graphql/mutations';
import type { ResumeSessionMutation } from '@/graphql/types';
import SessionView from '@/components/session/SessionView';
import MobileBackButton from '@/components/MobileBackButton';
import WorkgroupDashboardTab from '@/components/workgroup/WorkgroupDashboardTab';
import WorkgroupMessagesTab from '@/components/workgroup/WorkgroupMessagesTab';
import WorkgroupGraphTab from '@/components/workgroup/WorkgroupGraphTab';
import WorkgroupWorktreesTab from '@/components/workgroup/WorkgroupWorktreesTab';
import WorkgroupArchiveDialog from '@/components/workgroup/WorkgroupArchiveDialog';
import WorkgroupEnvironmentSummary from '@/components/workgroup/WorkgroupEnvironmentSummary';
import ResourceScopePanel from '@/components/resource-scope/ResourceScopePanel';
import InheritedScopeBadge from '@/components/resource-scope/InheritedScopeBadge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDateTime } from '@/lib/format';
import { workgroupStatusVisual } from '@/lib/status-matrix';
import {
  RESOURCE_SCOPE_POLL_INTERVAL_FAST,
  RESOURCE_SCOPE_POLL_INTERVAL_NORMAL,
  shouldPollScope,
  shouldShowUnreleasedBadge,
} from '@/lib/resource-scope';
import type { WorkgroupModelSwitchInput } from '@/lib/workgroup-model-switch';
import { worktreeModeLabel } from '@/lib/workgroup-worktree';
import { cn } from '@/lib/utils';
import { useIsMobile } from '@/hooks/useIsMobile';

type WorkgroupTab = 'dashboard' | 'messages' | 'graph' | 'worktrees';

const TABS: Array<{ key: WorkgroupTab; label: string; testId: string }> = [
  { key: 'dashboard', label: '成员概览', testId: 'workgroup-tab-dashboard' },
  { key: 'messages', label: '群消息', testId: 'workgroup-tab-messages' },
  { key: 'graph', label: '协作拓扑', testId: 'workgroup-tab-graph' },
  { key: 'worktrees', label: 'Worktrees', testId: 'workgroup-tab-worktrees' },
];

/**
 * 工作组详情页 `/workgroups/:id`：
 * - 左栏复用 `SessionView`（默认展示编排者 `orchestrator` 的会话，点击成员切换）；
 * - 右栏头部（名称/状态/成员数/创建时间） + 四 tab（成员概览 / 群消息 / 协作拓扑 / Worktrees；
 *   移动端隐藏拓扑、保留 Worktrees）；
 * - 归档 / 删除两个生命周期操作（写入口其余收敛在平台 MCP）；
 * - 5s 轮询，`notifyOnNetworkStatusChange:false` 避免轮询卸载整页。
 */
export default function WorkgroupPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [requestedTab, setActiveTab] = useState<WorkgroupTab>('dashboard');
  const activeTab: WorkgroupTab = isMobile && requestedTab === 'graph' ? 'dashboard' : requestedTab;
  const visibleTabs = isMobile ? TABS.filter((tab) => tab.key !== 'graph') : TABS;
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [switchingSlug, setSwitchingSlug] = useState<string | null>(null);
  const [scopePollFast, setScopePollFast] = useState(false);

  const { data, loading, refetch } = useQuery<GetWorkgroupQuery>(GET_WORKGROUP, {
    variables: { id: id ?? '' },
    skip: !id,
    pollInterval: scopePollFast
      ? RESOURCE_SCOPE_POLL_INTERVAL_FAST
      : RESOURCE_SCOPE_POLL_INTERVAL_NORMAL,
    notifyOnNetworkStatusChange: false,
  });

  // RELEASING / PROVISIONING 短间隔轮询至终态；其余状态按页面常规 5s 轮询
  const scopeStatus = data?.workgroup?.resourceScope?.status;
  useEffect(() => {
    setScopePollFast(shouldPollScope(scopeStatus));
  }, [scopeStatus]);

  /**
   * 归档/删除后刷新侧边栏摘要（#763）：直接传 DocumentNode、不显式给 variables，
   * Apollo 会按「当前活跃且未 skip」的同文档查询各自的变量重取 —— 活跃段必刷，
   * 已展开过的归档段同样刷新，未展开的归档段不产生请求。
   */
  const [archiveWorkgroup] = useMutation<ArchiveWorkgroupMutation>(ARCHIVE_WORKGROUP, {
    refetchQueries: [GET_WORKGROUP_SUMMARIES],
  });
  const [deleteWorkgroup] = useMutation<DeleteWorkgroupMutation>(DELETE_WORKGROUP);
  const [resumeSession] = useMutation<ResumeSessionMutation>(RESUME_SESSION);
  const [nudgeWorkgroupMember] = useMutation<NudgeWorkgroupMemberMutation>(
    NUDGE_WORKGROUP_MEMBER,
  );
  const [switchWorkgroupMemberModel] = useMutation<SwitchWorkgroupMemberModelMutation>(
    SWITCH_WORKGROUP_MEMBER_MODEL,
  );
  const [destroyWorkgroupMember] = useMutation<DestroyWorkgroupMemberMutation>(
    DESTROY_WORKGROUP_MEMBER,
  );
  const [retryWorkgroupMember] = useMutation<RetryWorkgroupMemberMutation>(
    RETRY_WORKGROUP_MEMBER,
  );
  const [releaseResourceScope] = useMutation<ReleaseResourceScopeMutation>(
    RELEASE_RESOURCE_SCOPE,
    { refetchQueries: [GET_WORKGROUP_SUMMARIES] },
  );

  const workgroup = data?.workgroup;
  useQuickJumpRecentVisit(
    workgroup && id ? { kind: 'WORKGROUP', id, title: workgroup.name, subtitle: null, route: `/workgroups/${id}` } : null,
  );
  const members = workgroup?.members ?? [];
  const agentMembers = members.filter((member) => member.kind !== 'HUMAN');

  // 默认选中编排者；其会话是工作组的入口。成员被销毁后仍保留会话供只读回看。
  const orchestrator =
    members.find((member) => member.kind === 'ORCHESTRATOR') ?? members[0] ?? null;
  const selectedMember =
    members.find((member) => member.slug === selectedSlug) ?? orchestrator;
  const selectedSessionId = selectedMember?.sessionId ?? null;
  const archived = workgroup?.status === 'ARCHIVED';
  /**
   * 只读态同步信号（#765）：`SessionView` 的 key 只保留 sessionId，运行态变化
   * 不再重挂载；页面以成员状态 / 会话状态 / 组状态组合 token 触发服务端只读态重拉。
   */
  const readOnlySyncToken = selectedMember
    ? `${selectedMember.state}:${selectedMember.sessionStatus ?? ''}:${workgroup?.status ?? ''}`
    : undefined;

  const handleSelectMember = (member: WorkgroupMemberData) => {
    if (member.kind === 'HUMAN') {
      // D11：@人类 无会话，点击切右侧 Messages tab（左侧会话保持不变）
      setActiveTab('messages');
      return;
    }
    setSelectedSlug(member.slug);
  };

  const handleArchive = async (destroyWorktrees: boolean) => {
    if (!workgroup) return;
    setArchiving(true);
    try {
      await archiveWorkgroup({ variables: { id: workgroup.id, destroyWorktrees } });
      toast.success('工作组已归档，成员会话仅供只读回看');
      setArchiveOpen(false);
      await refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '归档失败，请重试');
    } finally {
      setArchiving(false);
    }
  };

  const handleReleaseResource = async () => {
    if (!workgroup) return;
    try {
      await releaseResourceScope({
        variables: { rootKind: 'WORKGROUP', rootId: workgroup.id },
      });
      toast.success('已提交资源释放');
      await refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '释放失败，请重试');
    }
  };

  const handleDelete = async (destroyWorktrees: boolean) => {
    if (!workgroup) return;
    setDeleting(true);
    try {
      await deleteWorkgroup({
        variables: { id: workgroup.id, destroyWorktrees },
        refetchQueries: [GET_WORKGROUP_SUMMARIES],
      });
      toast.success('工作组已删除');
      navigate('/');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败，请重试');
      setDeleting(false);
      setDeleteOpen(false);
    }
  };

  /**
   * 失效成员手动继续（PRD 功能点 3，D3 复用 resumeSession 单入口）：
   * 以命令受理为成功口径；成员状态经 `session:status connecting` 回调 CAS 后由 5s 轮询刷新。
   */
  const handleResumeMember = async (member: WorkgroupMemberData) => {
    if (!member.sessionId) return;
    try {
      const { data } = await resumeSession({ variables: { id: member.sessionId } });
      if (data?.resumeSession?.success === false) {
        toast.error(data.resumeSession.error || '恢复会话失败，请稍后重试');
        return;
      }
      toast.success('已发送继续指令，正在恢复成员会话');
      await refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '恢复会话失败，请稍后重试');
    }
  };

  /**
   * 一键催促空闲成员（#761 / PRD 功能点 5）：
   * 服务端负责「落库 @人类 消息 + 注入成员会话 + 复位停滞周期」；
   * 成功后 refetch 刷新成员行与 Messages 页签。失败文案逐字透传并抛回弹窗就地展示。
   */
  const handleNudgeMember = async (member: WorkgroupMemberData, note?: string) => {
    if (!workgroup) return;
    try {
      await nudgeWorkgroupMember({
        variables: {
          id: workgroup.id,
          memberId: member.id,
          note: note ?? null,
        },
      });
      toast.success('已发送催促，成员将继续当前任务');
      await refetch();
    } catch (err) {
      // 失败由弹窗内联展示（便于就地修正备注）；这里不再重复 toast
      throw err instanceof Error ? err : new Error('催促失败，请稍后重试');
    }
  };

  /**
   * 运行期更换成员模型（#762 / PRD 功能点 2 / 3 / 4）：
   * 服务端原子完成「停止 → 等待空闲 → 切换模型 / 模式 → 续跑」；
   * 成功后 toast + refetch 刷新成员行与会话页模型；失败抛回弹窗就地展示，不重复 toast。
   */
  const handleSwitchMemberModel = async (
    member: WorkgroupMemberData,
    input: WorkgroupModelSwitchInput,
  ) => {
    if (!workgroup) return;
    setSwitchingSlug(member.slug);
    try {
      const { data: switchData } = await switchWorkgroupMemberModel({
        variables: {
          id: workgroup.id,
          memberId: member.id,
          modelId: input.modelId,
          modeId: input.modeId ?? null,
          continuePrompt: input.continuePrompt ?? null,
        },
      });
      // 模型展示名优先取 mutation 返回成员的最新清单（避免快照缺清单时 toast 显示原始 id）
      const returned = switchData?.switchWorkgroupMemberModel;
      const modelName =
        returned?.availableModels?.find(
          (option) => option.id === (returned.effectiveModelId ?? input.modelId),
        )?.name ??
        returned?.availableModels?.find((option) => option.id === input.modelId)?.name ??
        member.availableModels?.find((option) => option.id === input.modelId)?.name ??
        input.modelId;
      toast.success(`已更换为 ${modelName}，成员将继续当前任务`);
      await refetch();
    } catch (err) {
      throw err instanceof Error ? err : new Error('更换模型失败，请稍后重试');
    } finally {
      setSwitchingSlug(null);
    }
  };

  /**
   * 用户侧重试拉起（#765 / PRD 功能点 7）：
   * 仅无会话的 FAILED 成员（含历史失败编排者）可用；失败抛出由成员行就地展示。
   */
  const handleRetryMember = async (member: WorkgroupMemberData) => {
    if (!workgroup) return;
    try {
      await retryWorkgroupMember({ variables: { id: workgroup.id, memberId: member.id } });
      toast.success('已重新拉起该成员，正在创建会话');
      await refetch();
    } catch (err) {
      throw err instanceof Error ? err : new Error('重试拉起失败，请稍后重试');
    }
  };

  /**
   * 用户侧销毁成员（#765 / PRD 功能点 7）：
   * 立即停止工作并关闭会话（保留只读回看），不删除工作副本；
   * 失败抛出由二次确认弹窗就地展示。
   */
  const handleDestroyMember = async (member: WorkgroupMemberData) => {
    if (!workgroup) return;
    try {
      await destroyWorkgroupMember({ variables: { id: workgroup.id, memberId: member.id } });
      toast.success('成员已销毁，会话转为只读回看');
      await refetch();
    } catch (err) {
      throw err instanceof Error ? err : new Error('销毁失败，请稍后重试');
    }
  };

  if (loading && !workgroup) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-muted border-t-primary" role="status" aria-label="加载中" />
      </div>
    );
  }

  if (!workgroup) {
    return (
      <div className="p-6">
        <p className="text-muted-foreground">工作组不存在或不可访问</p>
      </div>
    );
  }

  const statusVisual = workgroupStatusVisual(workgroup.status);

  return (
    <div
      data-testid="workgroup-page"
      className="flex h-full min-h-0 flex-col overflow-y-auto bg-background lg:overflow-hidden"
    >
      <div className="grid grid-cols-1 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_420px] xl:grid-cols-[minmax(0,1fr)_460px]">
        {/* 左栏：成员会话（默认 orchestrator，点击成员切换） */}
        <section
          data-testid="workgroup-session-pane"
          data-session-id={selectedSessionId ?? ''}
          aria-label="成员会话"
          className="flex min-h-[calc(var(--app-viewport-height)*0.5)] min-w-0 flex-col border-b border-border lg:min-h-0 lg:border-b-0 lg:border-r"
        >
          {selectedMember && selectedSessionId ? (
            <SessionView
              key={selectedMember.sessionId}
              sessionId={selectedSessionId}
              readOnlySyncToken={readOnlySyncToken}
              onDeleted={() => navigate('/')}
              onForked={(forkedSessionId) => navigate(`/sessions/${forkedSessionId}`)}
            />
          ) : (
            <div className="flex h-full items-center justify-center">
              <EmptyState
                icon={MessageSquare}
                title={selectedMember ? '该成员暂无会话' : '暂无成员会话'}
                description={
                  selectedMember
                    ? selectedMember.state === 'FAILED'
                      ? '成员会话拉起失败，可在成员列表点击「重试拉起」恢复。'
                      : selectedMember.state === 'DESTROYED'
                        ? '成员已销毁，历史会话不可用。'
                        : '成员会话仍在创建中，请稍后刷新。'
                    : '工作组创建后会自动拉起编排者（orchestrator）角色。'
                }
              />
            </div>
          )}
        </section>

        {/* 右栏：头部 + 三 tab */}
        <aside className="flex min-h-0 min-w-0 flex-col">
          <header className="shrink-0 space-y-2 border-b border-border bg-card px-4 py-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <MobileBackButton to="/" />
              <h1 className="min-w-0 max-w-full truncate text-base font-semibold text-foreground">
                {workgroup.name}
              </h1>
              <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', statusVisual.badge)}>
                {statusVisual.label}
              </span>
              {shouldShowUnreleasedBadge(workgroup.resourceUnreleased) && (
                <span
                  data-testid="workgroup-resource-unreleased-badge"
                  className="shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-text"
                >
                  资源未释放
                </span>
              )}
              <span
                data-testid="workgroup-worktree-mode-badge"
                className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
              >
                {worktreeModeLabel(workgroup.worktreeMode)}
              </span>
              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={archived || archiving}
                  onClick={() => setArchiveOpen(true)}
                  title={archived ? '工作组已归档' : '归档工作组'}
                >
                  <Archive />
                  {archived ? '已归档' : '归档'}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  onClick={() => setDeleteOpen(true)}
                  title="删除工作组"
                >
                  <Trash2 />
                  删除
                </Button>
              </div>
            </div>
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Users className="size-3.5 shrink-0" />
                <Badge variant="secondary" className="px-1.5 py-0 tabular-nums">
                  {agentMembers.length}
                </Badge>
                名成员
              </span>
              <span className="min-w-0 truncate">创建于 {formatDateTime(workgroup.createdAt)}</span>
              {workgroup.worktreeMode === 'GROUP_SHARED' && (
                <span
                  data-testid="workgroup-shared-worktree-summary"
                  className="min-w-0 truncate"
                  title={workgroup.worktreePath ?? ''}
                >
                  {workgroup.worktreeCleanupState === 'REMOVED'
                    ? '共享副本已清理'
                    : workgroup.worktreeBranch || workgroup.worktreePath
                      ? `共享副本：${workgroup.worktreeBranch ?? ''}${
                          workgroup.worktreeBranch && workgroup.worktreePath ? ' · ' : ''
                        }${workgroup.worktreePath ?? ''}`
                      : '共享副本创建中'}
                </span>
              )}
              {archived && <span>已归档，成员会话仅只读回看</span>}
            </div>
            <WorkgroupEnvironmentSummary workgroup={workgroup} />
          </header>

          {workgroup.resourceScopeRelation === 'INHERITED' ? (
            workgroup.resourceScope && (
              <div className="shrink-0 border-b border-border px-4 py-3">
                <InheritedScopeBadge scope={workgroup.resourceScope} />
              </div>
            )
          ) : workgroup.resourceScope ? (
            <div
              data-testid="workgroup-resource-scope-section"
              className="shrink-0 border-b border-border px-4 py-3"
            >
              <ResourceScopePanel
                rootKind="WORKGROUP"
                rootId={workgroup.id}
                scope={workgroup.resourceScope}
                resourceUnreleased={workgroup.resourceUnreleased}
                refetchQueries={[GET_WORKGROUP_SUMMARIES]}
                onScopeUpdated={() => {
                  void refetch();
                }}
              />
            </div>
          ) : null}

          <div
            role="tablist"
            aria-label="工作组视图"
            className="flex shrink-0 items-center gap-1 border-b border-border px-3"
          >
            {visibleTabs.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                data-testid={tab.testId}
                aria-selected={activeTab === tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={cn(
                  '-mb-px inline-flex h-10 items-center gap-1 border-b-2 px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                  activeTab === tab.key
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {tab.key === 'graph' && <Network className="size-3.5" />}
                {tab.label}
              </button>
            ))}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {activeTab === 'dashboard' && (
              <WorkgroupDashboardTab
                members={members}
                selectedSlug={selectedMember?.slug ?? null}
                onSelectMember={handleSelectMember}
                onSelectHuman={handleSelectMember}
                archived={archived}
                onResumeMember={handleResumeMember}
                onNudgeMember={handleNudgeMember}
                onSwitchMemberModel={handleSwitchMemberModel}
                switchingSlug={switchingSlug}
                groupAgentConfig={workgroup.agentConfig ?? null}
                onRetryMember={handleRetryMember}
                onDestroyMember={handleDestroyMember}
              />
            )}
            {activeTab === 'messages' && (
              <WorkgroupMessagesTab
                messages={workgroup.messages}
                workgroupId={workgroup.id}
                members={members}
                archived={archived}
                unreadForHuman={workgroup.unreadForHuman}
                onSent={() => void refetch()}
              />
            )}
            {activeTab === 'graph' && (
              <WorkgroupGraphTab
                members={members}
                messages={workgroup.messages}
                selectedSlug={selectedMember?.slug ?? null}
                onSelectMember={handleSelectMember}
              />
            )}
            {activeTab === 'worktrees' && (
              <WorkgroupWorktreesTab
                workgroupId={workgroup.id}
                archived={archived}
                worktreeMode={workgroup.worktreeMode}
              />
            )}
          </div>
        </aside>
      </div>

      <WorkgroupArchiveDialog
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        mode="archive"
        workgroupId={workgroup.id}
        workgroupName={workgroup.name}
        loading={archiving}
        resourceUnreleased={shouldShowUnreleasedBadge(workgroup.resourceUnreleased)}
        onReleaseResource={handleReleaseResource}
        onConfirm={handleArchive}
      />

      <WorkgroupArchiveDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        mode="delete"
        workgroupId={workgroup.id}
        workgroupName={workgroup.name}
        loading={deleting}
        onConfirm={handleDelete}
      />
    </div>
  );
}
