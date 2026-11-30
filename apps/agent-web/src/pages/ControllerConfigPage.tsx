import { useEffect, useRef, useState } from 'react';
import { useApolloClient, useMutation, useQuery } from '@apollo/client/react';
import { CLOUD_HOST, GET_CONTROLLERS, GET_CONTROLLER_WORKSPACES } from '@/graphql/queries';
import { UPGRADE_CLOUD_HOST_AGENT_GEAR } from '@/graphql/mutations';
import type {
  CloudHostData,
  CloudHostQuery,
  CloudHostSetupOperationData,
  GetControllerWorkspacesQuery,
  GetControllersQuery,
  UpgradeCloudHostAgentGearMutation,
} from '@/graphql/types';
import WorkspaceSection from '@/components/settings/WorkspaceSection';
import HarnessToolsSection from '@/components/settings/HarnessToolsSection';
import StopCloudHostDialog from '@/components/cloud-host/StopCloudHostDialog';
import DeleteCloudHostDialog from '@/components/cloud-host/DeleteCloudHostDialog';
import CloudHostWorkloadsSection from '@/components/cloud-host/CloudHostWorkloadsSection';
import CloudHostIssuesLinkageSection from '@/components/cloud-host/CloudHostIssuesLinkageSection';
import GithubProjectSetupDialog from '@/components/cloud-host/GithubProjectSetupDialog';
import McpDefaultSection from '@/components/settings/McpDefaultSection';
import RepoWorkflowSection from '@/components/cloud-host/RepoWorkflowSection';
import RepoWorkflowPromptDialog from '@/components/cloud-host/RepoWorkflowPromptDialog';
import ConfigureRepoWorkflowDialog from '@/components/workflow/ConfigureRepoWorkflowDialog';
import { REPO_WORKFLOW_TEMPLATES, type RepoWorkflowTemplateData } from '@/graphql/workflow';
import { isRepoTemplateScanSupported } from '@/lib/repo-workflow';
import {
  hasPromptedRepoWorkflow,
  markRepoWorkflowPrompted,
} from '@/stores/repo-workflow-prompt';
import {
  canDeleteCloudHost,
  canStopCloudHost,
  cloudHostStatusDotClass,
  cloudHostStatusText,
} from '@/components/cloud-host/cloud-host-status';
import { cloudStorageStatusLabel } from '@/lib/cloud-storage';
import {
  AGENT_GEAR_UPGRADE_POLL_INTERVAL_MS,
  AGENT_GEAR_UPGRADE_TIMEOUT_MESSAGE,
  AGENT_GEAR_UPGRADE_TIMEOUT_MS,
  agentGearUpgradeErrorMessage,
  isAgentGearUpgradeAvailable,
} from '@/lib/cloud-host-agent-gear';
import { useHomeOverview } from '@/stores/homeOverview';
import { useIsMobile } from '../hooks/useIsMobile';
import MobileBackButton from '../components/MobileBackButton';
import { Button } from '@/components/ui/button';
import { Cloud, Cpu, GitBranch, HardDrive, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

interface ControllerConfigPageProps {
  controllerId: string;
  onBack: () => void;
  /** 跳转到设置页「云存储」区块（云电脑配置页已挂载存储入口） */
  onOpenStorage?: () => void;
}

/**
 * 云电脑信息面板：状态 / 失败原因 / 活动会话数 / 停止 / 删除。
 * 工作区与 Harness 工具两栏与普通主机完全一致，面板只做额外汇总。
 */
function CloudHostPanel({
  cloudHost,
  controllerId,
  onStop,
  onDelete,
  onOpenStorage,
  onUpgraded,
}: {
  cloudHost: CloudHostData;
  controllerId: string;
  onStop: () => void;
  onDelete: () => void;
  onOpenStorage: () => void;
  /** 升级成功后刷新控制器/云电脑数据（版本信息收敛） */
  onUpgraded?: () => void;
}) {
  const stoppable = canStopCloudHost(cloudHost);
  const deletable = canDeleteCloudHost(cloudHost);
  const showStorage =
    Boolean(cloudHost.storage) &&
    (cloudHost.status === 'RUNNING' || cloudHost.status === 'STOPPED');
  const client = useApolloClient();
  const [upgradeCloudHostAgentGear, { loading: mutationLoading }] = useMutation<
    UpgradeCloudHostAgentGearMutation
  >(UPGRADE_CLOUD_HOST_AGENT_GEAR);
  const [upgrading, setUpgrading] = useState(false);
  const upgradeTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const mounted = useRef(true);
  const version = cloudHost.agentGearVersion;
  const canUpgrade = isAgentGearUpgradeAvailable(cloudHost);

  const clearUpgradeTimer = () => {
    if (upgradeTimer.current) {
      clearInterval(upgradeTimer.current);
      upgradeTimer.current = null;
    }
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearUpgradeTimer();
    };
  }, []);

  /** D14：mutation 成功后每 2s 轮询 cloudHost(id)，版本收敛或 3 分钟超时收敛。 */
  const pollUntilUpgraded = (startedAt: number) => {
    clearUpgradeTimer();
    const tick = async () => {
      if (!mounted.current) return;
      if (Date.now() - startedAt >= AGENT_GEAR_UPGRADE_TIMEOUT_MS) {
        clearUpgradeTimer();
        setUpgrading(false);
        toast.error(AGENT_GEAR_UPGRADE_TIMEOUT_MESSAGE);
        onUpgraded?.();
        return;
      }
      try {
        const { data } = await client.query<CloudHostQuery>({
          query: CLOUD_HOST,
          variables: { id: cloudHost.id },
          fetchPolicy: 'network-only',
        });
        if (!mounted.current) return;
        const next = data?.cloudHost?.agentGearVersion;
        if (
          next?.currentVersion &&
          next.latestVersion &&
          next.currentVersion === next.latestVersion
        ) {
          clearUpgradeTimer();
          setUpgrading(false);
          toast.success(`工作组件已升级到 ${next.currentVersion}`);
          onUpgraded?.();
        }
      } catch {
        // 轮询失败按重试处理（下一个 tick 再试），超时后提示可重试
      }
    };
    upgradeTimer.current = setInterval(() => void tick(), AGENT_GEAR_UPGRADE_POLL_INTERVAL_MS);
    void tick();
  };

  const handleUpgrade = async () => {
    if (upgrading || mutationLoading) return;
    setUpgrading(true);
    try {
      await upgradeCloudHostAgentGear({ variables: { controllerId } });
      pollUntilUpgraded(Date.now());
    } catch (err) {
      setUpgrading(false);
      toast.error(agentGearUpgradeErrorMessage(err));
    }
  };

  return (
    <div data-testid="cloud-host-panel" className="mb-4 rounded-lg border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Cloud className="size-4 shrink-0" />
          <span className="font-medium">云电脑</span>
          <span className="flex items-center gap-1.5 rounded-full bg-muted px-2 py-0.5 text-xs">
            <span className={`h-2 w-2 rounded-full ${cloudHostStatusDotClass(cloudHost.status)}`} />
            {cloudHostStatusText(cloudHost)}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {(stoppable || cloudHost.status === 'STOPPING') && (
            <Button
              variant="destructive"
              size="sm"
              onClick={onStop}
              disabled={!stoppable || cloudHost.status === 'STOPPING'}
            >
              {cloudHost.status === 'STOPPING' ? '停止中...' : '停止云电脑'}
            </Button>
          )}
          {deletable && (
            <Button variant="outline" size="sm" onClick={onDelete}>
              删除云电脑
            </Button>
          )}
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">活动会话</dt>
          <dd>{cloudHost.activeSessionCount}</dd>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-xs text-muted-foreground">Harness 工具</dt>
          <dd className="break-words">{cloudHost.harnessTypes.join(', ') || '—'}</dd>
        </div>
      </dl>
      {cloudHost.spec && (
        <div
          className="mt-3 flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-3 text-sm"
          data-testid="cloud-host-spec"
        >
          <Cpu className="size-4 shrink-0" />
          <span className="font-medium">规格</span>
          <span className="min-w-0 break-words text-muted-foreground">
            {cloudHost.spec.name}
            {cloudHost.spec.unlimited
              ? ' · 不限制容器，随时可能会被系统销毁'
              : ` · CPU ${cloudHost.spec.cpu} 核 · 内存 ${cloudHost.spec.memoryGi} GiB · 临时存储 ${cloudHost.spec.ephemeralStorageGi} GiB`}
            {` · ${cloudHost.spec.hourlyCredits} credits/小时`}
          </span>
        </div>
      )}
      <div
        className="mt-3 rounded-md border border-border p-3 text-sm"
        data-testid="cloud-host-agent-gear-version"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Cpu className="size-4 shrink-0" />
          <span className="font-medium">工作组件</span>
          <span className="min-w-0 break-words text-muted-foreground">
            当前版本 {version?.currentVersion ?? '—'} · 最新版本{' '}
            {version?.latestVersion ?? '—'}
          </span>
          {canUpgrade && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="ml-auto"
              disabled={upgrading || mutationLoading}
              onClick={() => void handleUpgrade()}
            >
              {upgrading || mutationLoading ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  升级中...
                </>
              ) : (
                '立即升级'
              )}
            </Button>
          )}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          自动升级每 {version?.autoUpdateIntervalMinutes ?? 10} 分钟检查一次
        </p>
      </div>
      {showStorage && cloudHost.storage && (
        <div
          className="mt-3 flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-3 text-sm"
          data-testid="cloud-host-storage"
        >
          <HardDrive className="size-4 shrink-0" />
          <span className="font-medium">云存储</span>
          <span className="min-w-0 break-words text-muted-foreground">
            {cloudHost.storage.name} · {cloudHost.storage.sizeGi}Gi ·{' '}
            {cloudStorageStatusLabel(cloudHost.storage.status)}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto"
            onClick={onOpenStorage}
          >
            查看云存储设置
          </Button>
        </div>
      )}
      {cloudHost.failureReason && (
        <p className="mt-2 break-words text-sm text-destructive-text" data-testid="cloud-host-failure-reason">
          失败原因：{cloudHost.failureReason}
        </p>
      )}
    </div>
  );
}

/**
 * 本地控制器顶部信息卡（需求 #613，D12）：当前 / 最新 agent-gear 版本 + 手动升级引导。
 * 只读派生，不提供「立即升级」（本地不做远程升级）；最新版本获取失败仅展示当前版本。
 */
function LocalAgentGearVersionCard({ controller }: { controller: GetControllersQuery['controllers'][number] }) {
  const version = controller.agentGearVersion;
  const currentVersion = version?.currentVersion ?? controller.version ?? null;
  const latestVersion = version?.latestVersion ?? null;
  const command = 'npm i -g agent-gear@latest';
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      toast.success('已复制升级命令');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('复制失败，请手动复制升级命令');
    }
  };

  return (
    <div
      className="mb-4 rounded-lg border border-border p-4 text-sm"
      data-testid="local-agent-gear-version"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Cpu className="size-4 shrink-0" />
        <span className="font-medium">本地控制器工作组件</span>
        <span className="min-w-0 break-words text-muted-foreground">
          当前版本 {currentVersion ?? '—'}
          {latestVersion ? ` · 最新版本 ${latestVersion}` : ''}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="ml-auto"
          aria-label="复制升级命令"
          onClick={() => void handleCopy()}
        >
          {copied ? '已复制' : '复制升级命令'}
        </Button>
      </div>
      <p className="mt-1 break-all rounded bg-muted px-2 py-1 font-mono text-xs text-muted-foreground">
        {command}
      </p>
      <p className="mt-1 break-all font-mono text-xs text-muted-foreground" data-testid="local-agent-gear-pnpm-command">
        或 pnpm add -g agent-gear@latest
      </p>
      <p className="mt-1 text-xs text-muted-foreground">
        {version?.upgradeAvailable
          ? '有新版本可用：本地控制器需手动升级并重启 agent-gear 后生效。'
          : latestVersion
            ? '已是可用最新版本；本地控制器需手动升级并重启 agent-gear 后生效。'
            : '暂时无法获取最新版本；本地控制器需手动升级并重启 agent-gear 后生效。'}
      </p>
    </div>
  );
}

export default function ControllerConfigPage({ controllerId, onBack, onOpenStorage }: ControllerConfigPageProps) {
  const { data: controllerData, refetch } = useQuery<GetControllersQuery>(GET_CONTROLLERS);
  const { refetch: refetchHome } = useHomeOverview();
  const controller = controllerData?.controllers.find((c) => c.id === controllerId);
  const cloudHost = controller?.type === 'cloud' ? controller.cloudHost : null;
  /** 非云专属能力对本地控制器开放（#613）：云电脑与原「仅云」能力门控统一由该判定承接 */
  const supportsRepoFeatures = controller?.type === 'cloud' || controller?.type === 'local';
  const isLocal = controller?.type === 'local';
  const isMobile = useIsMobile();

  const [activeSection, setActiveSection] = useState<'workspace' | 'harness' | 'mcp' | 'workloads' | 'github' | 'workflow'>('workspace');
  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [githubSetupOpen, setGithubSetupOpen] = useState(false);
  const client = useApolloClient();
  const [repoPrompt, setRepoPrompt] = useState<{
    workspaceId: string;
    templates: RepoWorkflowTemplateData[];
  } | null>(null);
  const [repoConfigure, setRepoConfigure] = useState<{
    workspaceId: string;
    template: RepoWorkflowTemplateData;
  } | null>(null);

  const refreshHostData = () => {
    void refetch();
    refetchHome();
  };

  /**
   * 检测项目工作流模板（D4/D5）：云电脑 RUNNING / 本地控制器在线且版本支持、同会话未提示过时发起一次；
   * 存在合法模板才弹提示（空结果/失败/版本不足均不打扰）。
   */
  const detectRepoWorkflow = async (workspaceId: string) => {
    const cloudHostReady = Boolean(cloudHost && cloudHost.status === 'RUNNING' && !cloudHost.deletedAt);
    const localReady = isLocal && controller?.status === 'online';
    if (!cloudHostReady && !localReady) return;
    if (!isRepoTemplateScanSupported(controller?.version)) return;
    if (hasPromptedRepoWorkflow(workspaceId)) return;
    try {
      const result = await client.query<{ repoWorkflowTemplates: RepoWorkflowTemplateData[] }>({
        query: REPO_WORKFLOW_TEMPLATES,
        variables: { workspaceId },
        fetchPolicy: 'network-only',
      });
      const valid = (result.data?.repoWorkflowTemplates ?? []).filter((item) => item.valid);
      if (valid.length === 0) return;
      markRepoWorkflowPrompted(workspaceId);
      setRepoPrompt({ workspaceId, templates: valid });
    } catch {
      // 扫描失败降级不打扰（可手动在「工作流」区块重新检测）
    }
  };

  /** GitHub 项目设置成功：refetch 工作区列表，按 path === defaultWorkspace 定位后检测（D4）。 */
  const handleGithubFinished = async (operation: CloudHostSetupOperationData) => {
    if (operation.status !== 'SUCCEEDED' || !cloudHost?.defaultWorkspace) return;
    try {
      const result = await client.query<GetControllerWorkspacesQuery>({
        query: GET_CONTROLLER_WORKSPACES,
        variables: { controllerId },
        fetchPolicy: 'network-only',
      });
      const workspace = (result.data?.controllerWorkspaces ?? []).find(
        (item) => item.path === cloudHost.defaultWorkspace,
      );
      if (workspace) void detectRepoWorkflow(workspace.id);
    } catch {
      // 工作区列表取数失败不打扰
    }
  };

  const workloadsSection = cloudHost ? (
    <div className="min-w-0 space-y-4">
      <p className="text-sm text-muted-foreground">
        安装后立即在云电脑内生效，不提供卸载。
      </p>
      <CloudHostWorkloadsSection
        controllerId={controllerId}
        cloudHost={cloudHost}
        onChanged={refreshHostData}
      />
    </div>
  ) : null;

  const githubSection = supportsRepoFeatures ? (
    <div className="min-w-0 space-y-4">
      {cloudHost && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            GitHub 项目设置：安装后自动克隆仓库并初始化项目工作区。
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-label="GitHub 项目设置"
            disabled={cloudHost.status !== 'RUNNING' || Boolean(cloudHost.deletedAt)}
            onClick={() => setGithubSetupOpen(true)}
          >
            <GitBranch className="size-3.5" />
            GitHub 项目设置
          </Button>
        </div>
      )}
      <CloudHostIssuesLinkageSection
        controllerId={controllerId}
        controllerType={controller?.type}
        onConfigureWorkflow={onBack}
      />
    </div>
  ) : null;

  const workflowSection = supportsRepoFeatures ? (
    <RepoWorkflowSection
      controllerId={controllerId}
      controllerType={controller?.type}
      controllerVersion={controller?.version}
      controllerStatus={controller?.status}
      cloudHost={cloudHost}
      onChanged={refreshHostData}
    />
  ) : null;

  const panel = cloudHost ? (
    <CloudHostPanel
      cloudHost={cloudHost}
      controllerId={controllerId}
      onStop={() => setStopDialogOpen(true)}
      onDelete={() => setDeleteDialogOpen(true)}
      onOpenStorage={() => (onOpenStorage ?? onBack)()}
      onUpgraded={refreshHostData}
    />
  ) : isLocal && controller ? (
    <LocalAgentGearVersionCard controller={controller} />
  ) : null;

  const repoWorkflowDialogs = (
    <>
      <RepoWorkflowPromptDialog
        open={Boolean(repoPrompt)}
        onOpenChange={(open) => {
          if (!open) setRepoPrompt(null);
        }}
        workspaceId={repoPrompt?.workspaceId ?? ''}
        templates={repoPrompt?.templates ?? []}
        onConfigure={(template) => {
          if (!repoPrompt) return;
          setRepoConfigure({ workspaceId: repoPrompt.workspaceId, template });
          setRepoPrompt(null);
        }}
      />
      <ConfigureRepoWorkflowDialog
        open={Boolean(repoConfigure)}
        onOpenChange={(open) => {
          if (!open) setRepoConfigure(null);
        }}
        workspaceId={repoConfigure?.workspaceId ?? ''}
        controllerId={controllerId}
        template={repoConfigure?.template ?? null}
      />
    </>
  );

  const dialogs = cloudHost && controller ? (
    <>
      <StopCloudHostDialog
        open={stopDialogOpen}
        cloudHost={cloudHost}
        onClose={() => setStopDialogOpen(false)}
        onStopped={() => {
          setStopDialogOpen(false);
          refreshHostData();
        }}
      />
      <DeleteCloudHostDialog
        open={deleteDialogOpen}
        cloudHost={cloudHost}
        controllerId={controllerId}
        onClose={() => setDeleteDialogOpen(false)}
        onDeleted={() => {
          setDeleteDialogOpen(false);
          refreshHostData();
          onBack();
        }}
      />
      <GithubProjectSetupDialog
        open={githubSetupOpen}
        controllerId={controller.id}
        cloudHost={cloudHost}
        onClose={() => {
          setGithubSetupOpen(false);
          refreshHostData();
        }}
        onFinished={handleGithubFinished}
      />
      {repoWorkflowDialogs}
    </>
  ) : controller ? (
    repoWorkflowDialogs
  ) : null;

  if (isMobile) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <MobileBackButton to="/settings" />
          <span className={`h-2 w-2 rounded-full shrink-0 ${controller?.status === 'online' ? 'bg-success' : 'bg-muted-foreground'}`} />
          <span className="font-medium truncate">{controller?.name || '加载中...'}</span>
        </div>
        {/* tab 常驻在滚动容器外，内容滚动时仍可切换 */}
        <div className="flex shrink-0 gap-1 overflow-x-auto border-b px-4 py-2">
          <button type="button" data-testid="config-tab-workspace" onClick={() => setActiveSection('workspace')} className={`rounded-md px-3 py-1.5 text-sm font-medium ${activeSection === 'workspace' ? 'bg-accent' : 'hover:bg-accent'}`}>工作区</button>
          <button type="button" data-testid="config-tab-harness" onClick={() => setActiveSection('harness')} className={`rounded-md px-3 py-1.5 text-sm font-medium ${activeSection === 'harness' ? 'bg-accent' : 'hover:bg-accent'}`}>Harness 工具</button>
          <button type="button" data-testid="config-tab-mcp" onClick={() => setActiveSection('mcp')} className={`rounded-md px-3 py-1.5 text-sm font-medium ${activeSection === 'mcp' ? 'bg-accent' : 'hover:bg-accent'}`}>默认 MCP</button>
          {cloudHost && (
            <button type="button" data-testid="config-tab-workloads" onClick={() => setActiveSection('workloads')} className={`rounded-md px-3 py-1.5 text-sm font-medium ${activeSection === 'workloads' ? 'bg-accent' : 'hover:bg-accent'}`}>工作负载</button>
          )}
          {supportsRepoFeatures && (
            <button type="button" data-testid="config-tab-github" onClick={() => setActiveSection('github')} className={`shrink-0 rounded-md px-3 py-1.5 text-sm font-medium ${activeSection === 'github' ? 'bg-accent' : 'hover:bg-accent'}`}>GitHub</button>
          )}
          {supportsRepoFeatures && (
            <button type="button" data-testid="config-tab-workflow" onClick={() => setActiveSection('workflow')} className={`shrink-0 rounded-md px-3 py-1.5 text-sm font-medium ${activeSection === 'workflow' ? 'bg-accent' : 'hover:bg-accent'}`}>工作流</button>
          )}
        </div>
        <div className="flex-1 overflow-y-auto" data-testid="mobile-section-scroll">
          {panel && <div className="px-4 pt-4">{panel}</div>}
          <div className="p-4">
            {activeSection === 'workspace' && (
              <WorkspaceSection
                controllerId={controllerId}
                controllerOnline={controller?.status === 'online'}
                onWorkspaceCreated={(workspace) => void detectRepoWorkflow(workspace.id)}
              />
            )}
            {activeSection === 'harness' && (
              <HarnessToolsSection controllerId={controllerId} />
            )}
            {activeSection === 'mcp' && controller && (
              <McpDefaultSection controller={controller} />
            )}
            {activeSection === 'workloads' && workloadsSection}
            {activeSection === 'github' && githubSection}
            {activeSection === 'workflow' && workflowSection}
          </div>
        </div>
        {dialogs}
      </div>
    );
  }

  return (
    <div className="grid h-full grid-cols-[200px_1fr]">
      <nav className="border-r p-4">
        <div className="space-y-1">
          <button
            type="button"
            onClick={onBack}
            className="w-full rounded-md px-3 py-2 text-sm text-left hover:bg-accent hover:text-accent-foreground"
          >
            ← 返回
          </button>
          <div className="mt-4 flex items-center gap-2 px-3">
          <span className={`h-2 w-2 rounded-full shrink-0 ${controller?.status === 'online' ? 'bg-success' : 'bg-muted-foreground'}`} />
            <span className="font-medium truncate">{controller?.name || '加载中...'}</span>
          </div>
          <div className="mt-6 space-y-1">
            <button
              type="button"
              data-testid="config-tab-workspace"
              onClick={() => setActiveSection('workspace')}
              className={`w-full rounded-md px-3 py-2 text-sm text-left ${activeSection === 'workspace' ? 'bg-accent' : 'hover:bg-accent'}`}
            >
              工作区
            </button>
            <button
              type="button"
              data-testid="config-tab-harness"
              onClick={() => setActiveSection('harness')}
              className={`w-full rounded-md px-3 py-2 text-sm text-left ${activeSection === 'harness' ? 'bg-accent' : 'hover:bg-accent'}`}
            >
              可用 Harness 工具
            </button>
            <button
              type="button"
              data-testid="config-tab-mcp"
              onClick={() => setActiveSection('mcp')}
              className={`w-full rounded-md px-3 py-2 text-sm text-left ${activeSection === 'mcp' ? 'bg-accent' : 'hover:bg-accent'}`}
            >
              默认 MCP
            </button>
            {cloudHost && (
              <button
                type="button"
                data-testid="config-tab-workloads"
                onClick={() => setActiveSection('workloads')}
                className={`w-full rounded-md px-3 py-2 text-sm text-left ${activeSection === 'workloads' ? 'bg-accent' : 'hover:bg-accent'}`}
              >
                工作负载
              </button>
            )}
            {supportsRepoFeatures && (
              <button
                type="button"
                data-testid="config-tab-github"
                onClick={() => setActiveSection('github')}
                className={`w-full rounded-md px-3 py-2 text-sm text-left ${activeSection === 'github' ? 'bg-accent' : 'hover:bg-accent'}`}
              >
                GitHub
              </button>
            )}
            {supportsRepoFeatures && (
              <button
                type="button"
                data-testid="config-tab-workflow"
                onClick={() => setActiveSection('workflow')}
                className={`w-full rounded-md px-3 py-2 text-sm text-left ${activeSection === 'workflow' ? 'bg-accent' : 'hover:bg-accent'}`}
              >
                工作流
              </button>
            )}
          </div>
        </div>
      </nav>
      <div className="overflow-y-auto p-8">
        <nav
          aria-label="控制器配置面包屑"
          data-testid="controller-config-breadcrumb"
          className="mb-4 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
        >
          <button
            type="button"
            data-testid="breadcrumb-back-settings"
            onClick={onBack}
            className="cursor-pointer hover:text-foreground hover:underline"
          >
            设置中心
          </button>
          <span>/</span>
          <button
            type="button"
            onClick={onBack}
            className="cursor-pointer hover:text-foreground hover:underline"
          >
            控制器管理
          </button>
          <span>/</span>
          <span className="font-medium text-foreground">
            {activeSection === 'workspace'
              ? '工作区配置'
              : activeSection === 'harness'
                ? '可用 Harness 工具'
                : activeSection === 'mcp'
                  ? '默认 MCP'
                  : activeSection === 'github'
                    ? 'GitHub 设置'
                    : activeSection === 'workflow'
                      ? '工作流配置'
                      : '工作负载'}
          </span>
        </nav>
        {panel}
        {activeSection === 'workspace' ? (
          <WorkspaceSection
            controllerId={controllerId}
            controllerOnline={controller?.status === 'online'}
            onWorkspaceCreated={(workspace) => void detectRepoWorkflow(workspace.id)}
          />
        ) : activeSection === 'harness' ? (
          <HarnessToolsSection controllerId={controllerId} />
        ) : activeSection === 'mcp' ? (
          controller ? <McpDefaultSection controller={controller} /> : null
        ) : activeSection === 'github' ? (
          githubSection
        ) : activeSection === 'workflow' ? (
          workflowSection
        ) : (
          workloadsSection
        )}
      </div>
      {dialogs}
    </div>
  );
}
