import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useApolloClient, useMutation, useQuery } from '@apollo/client/react';
import { CLOUD_HOST, GET_CONTROLLERS, GET_WORKING_DIRECTORIES } from '@/graphql/queries';
import { UPGRADE_CLOUD_HOST_AGENT_GEAR } from '@/graphql/mutations';
import type {
  CloudHostData,
  CloudHostQuery,
  CloudHostSetupOperationData,
  GetWorkingDirectoriesQuery,
  GetControllersQuery,
  UpgradeCloudHostAgentGearMutation,
} from '@/graphql/types';
import WorkingDirectorySection from '@/components/settings/WorkingDirectorySection';
import HarnessToolsSection from '@/components/settings/HarnessToolsSection';
import StopCloudHostDialog from '@/components/cloud-host/StopCloudHostDialog';
import DeleteCloudHostDialog from '@/components/cloud-host/DeleteCloudHostDialog';
import CloudHostWorkloadsSection from '@/components/cloud-host/CloudHostWorkloadsSection';
import CloudHostIssuesLinkageSection from '@/components/cloud-host/CloudHostIssuesLinkageSection';
import GithubProjectSetupDialog from '@/components/cloud-host/GithubProjectSetupDialog';
import McpDefaultSection from '@/components/settings/McpDefaultSection';
import RepoWorkflowSection from '@/components/cloud-host/RepoWorkflowSection';
import ControllerWorkflowConcurrencySection from '@/components/settings/ControllerWorkflowConcurrencySection';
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
  cloudHostStatusText,
} from '@/components/cloud-host/cloud-host-status';
import { cloudStorageStatusLabel } from '@/lib/cloud-storage';
import { harnessLabel } from '@/lib/harness-labels';
import {
  AGENT_GEAR_UPGRADE_TIMEOUT_MESSAGE,
  agentGearUpgradeErrorMessage,
  isAgentGearUpgradeAvailable,
} from '@/lib/cloud-host-agent-gear';
import {
  createCloudHostUpgradePoller,
  type CloudHostUpgradePoller,
} from '@/lib/cloud-host-upgrade-poller';
import { useHomeOverview } from '@/stores/homeOverview';
import { useIsMobile } from '../hooks/useIsMobile';
import MobileBackButton from '../components/MobileBackButton';
import { Button } from '@/components/ui/button';
import { StatusBadge, StatusDot } from '@/components/ui/status-badge';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Cloud, Cpu, GitBranch, HardDrive, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';

interface ControllerConfigPageProps {
  controllerId: string;
  onBack: () => void;
  /** 跳转到设置页「云存储」区块（云容器配置页已挂载存储入口） */
  onOpenStorage?: () => void;
}

/**
 * 云容器信息面板：状态 / 失败原因 / 活动会话数 / 停止 / 删除。
 * 工作目录与 Harness 工具两栏与普通主机完全一致，面板只做额外汇总。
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
  /** 升级成功后刷新控制器/云容器数据（版本信息收敛） */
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
  const upgradePollerRef = useRef<CloudHostUpgradePoller | null>(null);
  const upgradeGenerationRef = useRef(0);
  const mounted = useRef(true);
  const latestIdentityRef = useRef({ controllerId, hostId: cloudHost.id });
  const version = cloudHost.agentGearVersion;
  const canUpgrade = isAgentGearUpgradeAvailable(cloudHost);

  const cancelUpgradePolling = useCallback(() => {
    upgradePollerRef.current?.cancel();
    upgradePollerRef.current = null;
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      upgradeGenerationRef.current += 1;
      cancelUpgradePolling();
    };
  }, [cancelUpgradePolling]);

  // controllerId / cloudHost.id 变化：同步身份、提升代际、取消旧调度并复位升级中状态
  useLayoutEffect(() => {
    latestIdentityRef.current = { controllerId, hostId: cloudHost.id };
    upgradeGenerationRef.current += 1;
    cancelUpgradePolling();
    setUpgrading(false);
  }, [controllerId, cloudHost.id, cancelUpgradePolling]);

  /** mutation 成功后按 2s 串行轮询 cloudHost(id)，版本收敛或 3 分钟超时仅结算一次。 */
  const handleUpgrade = async () => {
    if (upgrading || mutationLoading) return;
    const generation = upgradeGenerationRef.current + 1;
    upgradeGenerationRef.current = generation;
    const targetControllerId = controllerId;
    const targetHostId = cloudHost.id;
    setUpgrading(true);
    try {
      await upgradeCloudHostAgentGear({ variables: { controllerId: targetControllerId } });
      if (
        !mounted.current ||
        generation !== upgradeGenerationRef.current ||
        latestIdentityRef.current.controllerId !== targetControllerId ||
        latestIdentityRef.current.hostId !== targetHostId
      ) {
        return;
      }
      cancelUpgradePolling();
      const poller = createCloudHostUpgradePoller({
        fetchHost: async () => {
          const { data } = await client.query<CloudHostQuery>({
            query: CLOUD_HOST,
            variables: { id: targetHostId },
            fetchPolicy: 'network-only',
          });
          return data?.cloudHost ?? null;
        },
        onSettled: (result) => {
          if (
            !mounted.current ||
            generation !== upgradeGenerationRef.current ||
            latestIdentityRef.current.controllerId !== targetControllerId ||
            latestIdentityRef.current.hostId !== targetHostId
          ) {
            return;
          }
          upgradePollerRef.current = null;
          setUpgrading(false);
          if (result.outcome === 'success') {
            toast.success(`工作组件已升级到 ${result.currentVersion}`);
          } else {
            toast.error(AGENT_GEAR_UPGRADE_TIMEOUT_MESSAGE);
          }
          onUpgraded?.();
        },
      });
      upgradePollerRef.current = poller;
      poller.start(Date.now());
    } catch (err) {
      if (
        !mounted.current ||
        generation !== upgradeGenerationRef.current ||
        latestIdentityRef.current.controllerId !== targetControllerId ||
        latestIdentityRef.current.hostId !== targetHostId
      ) {
        return;
      }
      setUpgrading(false);
      toast.error(agentGearUpgradeErrorMessage(err));
    }
  };

  return (
    <div data-testid="cloud-host-panel" className="mb-4 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Cloud className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-medium">云容器</span>
          <StatusBadge
            domain="cloudHost"
            status={cloudHost.status}
            label={cloudHostStatusText(cloudHost)}
          />
          <Badge
            variant="outline"
            className="shrink-0 text-xs"
            data-testid="cloud-host-container-badge"
          >
            {cloudHost.containerDisplayName?.trim() || 'Ubuntu'}
          </Badge>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {(stoppable || cloudHost.status === 'STOPPING') && (
            <Button
              variant="destructive"
              size="sm"
              onClick={onStop}
              disabled={!stoppable || cloudHost.status === 'STOPPING'}
            >
              {cloudHost.status === 'STOPPING' ? '停止中...' : '停止云容器'}
            </Button>
          )}
          {deletable && (
            <Button variant="outline" size="sm" onClick={onDelete}>
              删除云容器
            </Button>
          )}
        </div>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-muted-foreground">活动会话</dt>
          <dd className="tabular-nums font-medium">{cloudHost.activeSessionCount}</dd>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-xs text-muted-foreground">Harness 工具</dt>
          <dd className="break-words">
            {(cloudHost.harnessKeys ?? cloudHost.harnessTypes)
              .map((key) => harnessLabel(key))
              .join(', ') || '—'}
          </dd>
        </div>
      </dl>
      {cloudHost.spec && (
        <div
          className="mt-3 flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-border p-3 text-sm"
          data-testid="cloud-host-spec"
        >
          <Cpu className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-medium">规格</span>
          <span className="min-w-0 break-words tabular-nums text-muted-foreground">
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
          <Cpu className="size-4 shrink-0 text-muted-foreground" />
          <span className="font-medium">工作组件</span>
          <span className="min-w-0 break-words tabular-nums text-muted-foreground">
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
  const [controllersPollInterval, setControllersPollInterval] = useState(0);
  const { data: controllerData, refetch } = useQuery<GetControllersQuery>(GET_CONTROLLERS, {
    pollInterval: controllersPollInterval,
  });
  const { refetch: refetchHome } = useHomeOverview();
  const controller = controllerData?.controllers.find((c) => c.id === controllerId);
  const cloudHost = controller?.type === 'cloud' ? controller.cloudHost : null;
  // 仅云容器处于启动中/停止中且未软删时按 3s 条件刷新；进入稳定状态后自动归 0
  const shouldPollControllers =
    controller?.type === 'cloud' &&
    Boolean(cloudHost) &&
    !cloudHost?.deletedAt &&
    (cloudHost?.status === 'STARTING' || cloudHost?.status === 'STOPPING');
  useEffect(() => {
    setControllersPollInterval(shouldPollControllers ? 3000 : 0);
  }, [shouldPollControllers]);
  /** 非云专属能力对本地控制器开放（#613）：云容器与原「仅云」能力门控统一由该判定承接 */
  const supportsRepoFeatures = controller?.type === 'cloud' || controller?.type === 'local';
  const isLocal = controller?.type === 'local';
  const isMobile = useIsMobile();

  const [activeSection, setActiveSection] = useState<'working-directory' | 'harness' | 'mcp' | 'workloads' | 'github' | 'workflow' | 'concurrency'>('working-directory');
  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [githubSetupOpen, setGithubSetupOpen] = useState(false);
  const client = useApolloClient();
  const [repoPrompt, setRepoPrompt] = useState<{
    workingDirectoryId: string;
    templates: RepoWorkflowTemplateData[];
  } | null>(null);
  const [repoConfigure, setRepoConfigure] = useState<{
    workingDirectoryId: string;
    template: RepoWorkflowTemplateData;
  } | null>(null);

  const refreshHostData = () => {
    void refetch();
    refetchHome();
  };

  /**
   * 检测项目工作流模板（D4/D5）：云容器 RUNNING / 本地控制器在线且版本支持、同会话未提示过时发起一次；
   * 存在合法模板才弹提示（空结果/失败/版本不足均不打扰）。
   */
  const detectRepoWorkflow = async (workingDirectoryId: string) => {
    const cloudHostReady = Boolean(cloudHost && cloudHost.status === 'RUNNING' && !cloudHost.deletedAt);
    const localReady = isLocal && controller?.status === 'online';
    if (!cloudHostReady && !localReady) return;
    if (!isRepoTemplateScanSupported(controller?.version)) return;
    if (hasPromptedRepoWorkflow(workingDirectoryId)) return;
    try {
      const result = await client.query<{ repoWorkflowTemplates: RepoWorkflowTemplateData[] }>({
        query: REPO_WORKFLOW_TEMPLATES,
        variables: { workingDirectoryId },
        fetchPolicy: 'network-only',
      });
      const valid = (result.data?.repoWorkflowTemplates ?? []).filter((item) => item.valid);
      if (valid.length === 0) return;
      markRepoWorkflowPrompted(workingDirectoryId);
      setRepoPrompt({ workingDirectoryId, templates: valid });
    } catch {
      // 扫描失败降级不打扰（可手动在「工作流」区块重新检测）
    }
  };

  /** GitHub 项目设置成功：refetch 工作目录列表，按 path === defaultWorkingDirectory 定位后检测（D4）。 */
  const handleGithubFinished = async (operation: CloudHostSetupOperationData) => {
    if (operation.status !== 'SUCCEEDED' || !cloudHost?.defaultWorkingDirectory) return;
    try {
      const result = await client.query<GetWorkingDirectoriesQuery>({
        query: GET_WORKING_DIRECTORIES,
        variables: { controllerId },
        fetchPolicy: 'network-only',
      });
      const workingDirectory = (result.data?.workingDirectories ?? []).find(
        (item) => item.path === cloudHost.defaultWorkingDirectory,
      );
      if (workingDirectory) void detectRepoWorkflow(workingDirectory.id);
    } catch {
      // 工作目录列表取数失败不打扰
    }
  };

  const workloadsSection = cloudHost ? (
    <div className="min-w-0 space-y-4">
      <p className="text-sm text-muted-foreground">
        安装后立即在云容器内生效，不提供卸载。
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
            GitHub 项目设置：安装后自动克隆仓库并初始化工作目录。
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
        workingDirectoryId={repoPrompt?.workingDirectoryId ?? ''}
        templates={repoPrompt?.templates ?? []}
        onConfigure={(template) => {
          if (!repoPrompt) return;
          setRepoConfigure({ workingDirectoryId: repoPrompt.workingDirectoryId, template });
          setRepoPrompt(null);
        }}
      />
      <ConfigureRepoWorkflowDialog
        open={Boolean(repoConfigure)}
        onOpenChange={(open) => {
          if (!open) setRepoConfigure(null);
        }}
        workingDirectoryId={repoConfigure?.workingDirectoryId ?? ''}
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

  const tabsNode = (
    <Tabs
      value={activeSection}
      onValueChange={(v) => setActiveSection(v as typeof activeSection)}
      variant="underline"
      className="shrink-0"
    >
      <TabsList className="max-w-full overflow-x-auto" aria-label="控制器配置分区">
        {/* data-testid 保留旧值以兼容既有 E2E 选择器 */}
        <TabsTrigger value="working-directory" data-testid="config-tab-workspace">工作目录</TabsTrigger>
        <TabsTrigger value="harness" data-testid="config-tab-harness">Harness 工具</TabsTrigger>
        <TabsTrigger value="mcp" data-testid="config-tab-mcp">默认 MCP</TabsTrigger>
        {cloudHost && (
          <TabsTrigger value="workloads" data-testid="config-tab-workloads">工作负载</TabsTrigger>
        )}
        {supportsRepoFeatures && (
          <TabsTrigger value="github" data-testid="config-tab-github">GitHub 联动</TabsTrigger>
        )}
        {supportsRepoFeatures && (
          <TabsTrigger value="workflow" data-testid="config-tab-workflow">仓库工作流</TabsTrigger>
        )}
        {supportsRepoFeatures && (
          <TabsTrigger value="concurrency" data-testid="config-tab-concurrency">工作流并发</TabsTrigger>
        )}
      </TabsList>
    </Tabs>
  );

  const sectionBody = (
    <>
      {activeSection === 'working-directory' && (
        <WorkingDirectorySection
          controllerId={controllerId}
          controllerOnline={controller?.status === 'online'}
          onWorkingDirectoryCreated={(workingDirectory) => void detectRepoWorkflow(workingDirectory.id)}
        />
      )}
      {activeSection === 'harness' && <HarnessToolsSection controllerId={controllerId} />}
      {activeSection === 'mcp' && controller && <McpDefaultSection controller={controller} />}
      {activeSection === 'workloads' && workloadsSection}
      {activeSection === 'github' && githubSection}
      {activeSection === 'workflow' && workflowSection}
      {activeSection === 'concurrency' && supportsRepoFeatures && (
        <ControllerWorkflowConcurrencySection
          controllerId={controllerId}
          controllerStatus={controller?.status}
        />
      )}
    </>
  );

  const statusDot = (
    <StatusDot domain="controller" status={controller?.status} />
  );

  if (isMobile) {
    return (
      <div className="flex h-full min-w-0 flex-col">
        <div className="flex items-center gap-2 border-b px-4 py-3">
          <MobileBackButton to="/settings" />
          {statusDot}
          <span className="truncate font-medium">{controller?.name || '加载中...'}</span>
        </div>
        {/* tab 常驻在滚动容器外，内容滚动时仍可切换 */}
        <div className="shrink-0 border-b px-4">{tabsNode}</div>
        <div className="flex-1 overflow-y-auto overflow-x-hidden" data-testid="mobile-section-scroll">
          {panel && <div className="px-4 pt-4">{panel}</div>}
          <div className="p-4">{sectionBody}</div>
        </div>
        {dialogs}
      </div>
    );
  }

  return (
    <div className="flex h-full min-w-0 flex-col bg-background">
      <div className="shrink-0 border-b px-8 pt-6">
        <nav
          aria-label="控制器配置面包屑"
          data-testid="controller-config-breadcrumb"
          className="mb-3 flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground"
        >
          <button
            type="button"
            data-testid="breadcrumb-back-settings"
            onClick={onBack}
            className="cursor-pointer hover:text-foreground hover:underline"
          >
            设置中心
          </button>
          <span aria-hidden="true">/</span>
          <button
            type="button"
            onClick={onBack}
            className="cursor-pointer hover:text-foreground hover:underline"
          >
            控制器与云容器
          </button>
          <span aria-hidden="true">/</span>
          <span className="flex items-center gap-2 font-medium text-foreground">
            {statusDot}
            {controller?.name || '加载中...'}
          </span>
        </nav>
        {tabsNode}
      </div>
      <div className="min-w-0 flex-1 space-y-6 overflow-y-auto overflow-x-hidden p-8">
        {panel}
        {sectionBody}
      </div>
      {dialogs}
    </div>
  );
}
