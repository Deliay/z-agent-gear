import { useState, useEffect, useMemo, useRef } from 'react';
import { useQuery, useLazyQuery, useMutation } from '@apollo/client/react';
import {
  GET_ACP_CAPABILITIES,
  GET_ACP_SERVER_OPTIONS,
  GET_ENABLED_WORKING_DIRECTORIES,
  DETECT_GIT_REPO,
  GET_MCP_SERVERS,
  GET_CUSTOM_MCP_SERVERS,
  GET_SESSION_CAPABILITY_SNAPSHOTS,
} from '../../graphql/queries';
import { REFRESH_ACP_SERVER_OPTIONS } from '../../graphql/mutations';
import type {
  AcpServerOptionsData,
  CloudHostData,
  ControllerDefaultMcpData,
  WorkingDirectoryData,
  CustomMcpServerData,
  GetAcpServerOptionsQuery,
  GitRepoInfoData,
  GetSessionCapabilitySnapshotsQuery,
  RefreshAcpServerOptionsMutation,
} from '../../graphql/types';
import {
  Select as SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectIcon,
  SelectPopup,
  SelectItem,
  SelectItemText,
} from '../../components/ui/select';

interface Controller {
  id: string;
  name: string;
  status: string;
  /** cloud 类型主机携带云容器；普通主机为 undefined/null */
  type?: string;
  cloudHost?: CloudHostData | null;
  /** 交互式终端能力（PTY_CLI 门控；旧控制器缺省 false/undefined） */
  ptyAvailable?: boolean;
  ptyFeatures?: { tuiAttach: boolean; ptyCliHook: boolean } | null;
  /** 新建会话默认注入的 MCP（历史控制器归一为 useAllEnabled=true） */
  defaultMcp?: ControllerDefaultMcpData | null;
}

interface AcpCapability {
  type: string;
  available: boolean;
  version?: string;
  protocolMode?: 'ACP' | 'PTY_CLI';
  displayName?: string;
  tuiAttachAvailable?: boolean;
}

interface McpServer {
  id: string;
  name: string;
  transport: string;
  source: string;
  enabled: boolean;
  status: string;
  /** 派生字段：true = 服务端按会话类型自动注入，用户不可手动勾选 */
  systemAutoInjected?: boolean;
}

interface GetMcpServersData {
  mcpServers: McpServer[];
}

interface GetCustomMcpServersData {
  customMcpServers: CustomMcpServerData[];
}

interface NewSessionDialogProps {
  controllers: Controller[];
  onClose: () => void;
  onCreate: (
    controllerId: string,
    acpServerType: string,
    workingDirectoryId: string,
    enableWorktree?: boolean,
    worktreeBranchSuffix?: string,
    mcpServerIds?: string[],
    existingWorktreePath?: string,
    modeId?: string,
    modelId?: string,
    /** 第 10 参：自定义 MCP（工作区）；缺省=按控制器默认，[] = 显式不注入，与 mcpServerIds 正交 */
    customMcpServerIds?: string[],
    /** 第 11 参：系统提示词（trim 后为空视为未填；≤32,000 字符） */
    systemPrompt?: string,
  ) => void;
  existingWorktreePath?: string;
  existingControllerId?: string;
  existingWorkingDirectoryId?: string;
}

/** Radix Select 不接受空字符串 value；用哨兵表示「不传」 */
const DEFAULT_OPTION_VALUE = '__default__';

export default function NewSessionDialog({
  controllers,
  onClose,
  onCreate,
  existingWorktreePath,
  existingControllerId,
  existingWorkingDirectoryId,
}: NewSessionDialogProps) {
  const isPreselected = Boolean(existingWorktreePath && existingControllerId && existingWorkingDirectoryId);
  const [selectedController, setSelectedController] = useState<string>(existingControllerId ?? '');
  const [selectedAcpServer, setSelectedAcpServer] = useState<string>('');
  const [selectedWorkingDirectory, setSelectedWorkingDirectory] = useState<string>(existingWorkingDirectoryId ?? '');
  const [selectedMcpServerIds, setSelectedMcpServerIds] = useState<string[]>([]);
  // #669：自定义 MCP 支持控制器默认注入；两组勾选独立（与个人级 MCP 正交）
  const [selectedCustomMcpIds, setSelectedCustomMcpIds] = useState<string[]>([]);
  const [mcpSearch, setMcpSearch] = useState('');
  const [selectedModeId, setSelectedModeId] = useState('');
  const [selectedModelId, setSelectedModelId] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [systemPromptError, setSystemPromptError] = useState<string | null>(null);
  const [optionsOverride, setOptionsOverride] = useState<AcpServerOptionsData | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [workingDirectoriesRefreshError, setWorkingDirectoriesRefreshError] = useState(false);
  const [isGitRepo, setIsGitRepo] = useState(false);
  const [enableWorktree, setEnableWorktree] = useState(false);
  const [branchSuffix, setBranchSuffix] = useState('');
  // 默认 MCP 预选只在「打开 / 切换控制器」时计算一次，用户手动调整后不被后台刷新覆盖。
  // 个人级与自定义 MCP 使用独立初始化标记：任一数据源延迟/失败不得阻塞另一组预选。
  const mcpInitializedForRef = useRef<string | null>(null);
  const customMcpInitializedForRef = useRef<string | null>(null);
  const [detectGitRepo] = useLazyQuery<{ detectGitRepo: GitRepoInfoData }>(DETECT_GIT_REPO, {
    fetchPolicy: 'network-only',
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const onlineControllers = controllers.filter(
    (c) =>
      c.status === 'online' &&
      (c.type !== 'cloud' || (c.cloudHost?.status === 'RUNNING' && !c.cloudHost.deletedAt)),
  );
  // 云容器仅 RUNNING 可创建会话：当前选中/预选的云容器不可用时给出提示
  const preselectedController = controllers.find((c) => c.id === existingControllerId);
  const preselectedControllerUnavailable =
    preselectedController?.type === 'cloud' &&
    !onlineControllers.some((c) => c.id === preselectedController?.id);
  const selectedControllerData = controllers.find((c) => c.id === selectedController);
  const selectedCloudHostUnavailable =
    selectedControllerData?.type === 'cloud' &&
    !onlineControllers.some((c) => c.id === selectedControllerData.id);
  const selectedControllerSelectable = onlineControllers.some((c) => c.id === selectedController);

  const { data: mcpData } = useQuery<GetMcpServersData>(GET_MCP_SERVERS);
  // 「自定义 MCP（工作区）」组：随 x-workspace-id 上下文切换，与个人级 MCP 分组展示
  const { data: customMcpData } = useQuery<GetCustomMcpServersData>(GET_CUSTOM_MCP_SERVERS);

  // 系统自动注入的平台服务（#615）：由服务端 systemAutoInjected 派生，不作为可勾选项
  const enabledMcpServers = useMemo(
    () => (mcpData?.mcpServers ?? []).filter((s) => s.enabled && !s.systemAutoInjected),
    [mcpData],
  );
  const autoInjectedMcpServers = useMemo(
    () => (mcpData?.mcpServers ?? []).filter((s) => s.enabled && s.systemAutoInjected),
    [mcpData],
  );
  const customMcpServers = useMemo(
    () => customMcpData?.customMcpServers ?? [],
    [customMcpData],
  );
  const filteredMcpServers = mcpSearch
    ? enabledMcpServers.filter((s) => s.name.toLowerCase().includes(mcpSearch.toLowerCase()))
    : enabledMcpServers;
  const enabledMcpIds = useMemo(
    () => enabledMcpServers.map((s) => s.id),
    [enabledMcpServers],
  );
  const availableCustomMcpIds = useMemo(
    () => customMcpServers.map((s) => s.id),
    [customMcpServers],
  );

  const { data: acpData, loading: acpLoading } = useQuery<{ acpCapabilities: AcpCapability[] }>(
    GET_ACP_CAPABILITIES,
    {
      variables: { controllerId: selectedController },
      skip: !selectedController,
    },
  );

  const {
    data: workingDirectoriesData,
    loading: workingDirectoriesLoading,
    refetch: refetchWorkingDirectories,
  } = useQuery<{ workingDirectories: WorkingDirectoryData[] }>(
    GET_ENABLED_WORKING_DIRECTORIES,
    {
      variables: { controllerId: selectedController },
      skip: !selectedController,
      // 统一策略：缓存优先 + 打开/切控制器时后台刷新（Git 设置新增的工作目录随即可见）
      fetchPolicy: 'cache-and-network',
    },
  );

  const acpServers = acpData?.acpCapabilities?.filter((s) => s.available) ?? [];
  const workingDirectories = workingDirectoriesData?.workingDirectories ?? [];
  const ptyCliSupportedByController =
    selectedControllerData?.ptyAvailable === true &&
    selectedControllerData?.ptyFeatures?.ptyCliHook === true;
  const serverUnavailableReason = (server: AcpCapability): string | null => {
    if (server.protocolMode === 'PTY_CLI' && !ptyCliSupportedByController) {
      if (selectedControllerData?.ptyAvailable === false) return '当前控制器不支持终端能力';
      return '当前控制器不支持终端 CLI 托管，请升级控制器';
    }
    return null;
  };
  const enabledAcpServers = acpServers.filter((s) => serverUnavailableReason(s) === null);
  const selectedServer = acpServers.find((s) => s.type === selectedAcpServer) ?? null;
  const selectedServerUnavailableReason = selectedServer ? serverUnavailableReason(selectedServer) : null;
  const selectedIsPtyCli = selectedServer?.protocolMode === 'PTY_CLI';

  // 「+」打开 / 切换控制器时刷新工作目录列表；失败保留旧列表并提示，不阻断提交
  useEffect(() => {
    if (!selectedController) return;
    setWorkingDirectoriesRefreshError(false);
    Promise.resolve(refetchWorkingDirectories?.())
      .then(() => setWorkingDirectoriesRefreshError(false))
      .catch(() => setWorkingDirectoriesRefreshError(true));
    // refetch 引用在 Apollo 中稳定；仅在控制器变化时刷新一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedController]);

  // Auto-select first available ACP server
  useEffect(() => {
    if (enabledAcpServers.length > 0 && !selectedAcpServer) {
      setSelectedAcpServer(enabledAcpServers[0].type);
    }
  }, [enabledAcpServers, selectedAcpServer]);

  // Auto-select first enabled working directory (skip if preselected)
  useEffect(() => {
    if (!isPreselected && workingDirectories.length > 0 && !selectedWorkingDirectory) {
      setSelectedWorkingDirectory(workingDirectories[0].id);
    }
  }, [workingDirectories, selectedWorkingDirectory, isPreselected]);

  // 模式/模型：选定 ACP 服务后探测可选值（与工作流节点同源 acpServerOptions）
  const {
    data: optionsData,
    loading: optionsLoading,
  } = useQuery<GetAcpServerOptionsQuery>(GET_ACP_SERVER_OPTIONS, {
    variables: { controllerId: selectedController, acpServerType: selectedAcpServer },
    skip: !selectedController || !selectedAcpServer || selectedIsPtyCli,
  });
  const [refreshOptions, { loading: refreshingOptions } = { loading: false }] =
    useMutation<RefreshAcpServerOptionsMutation>(REFRESH_ACP_SERVER_OPTIONS);

  // 切换控制器/ACP 服务时清空模式、模型与本地刷新结果
  useEffect(() => {
    setSelectedModeId('');
    setSelectedModelId('');
    setOptionsOverride(null);
    setOptionsError(null);
  }, [selectedController, selectedAcpServer]);

  const options = optionsOverride ?? optionsData?.acpServerOptions ?? null;
  const modes = options?.modes ?? [];
  const models = options?.models ?? [];
  const optionsProbing = Boolean(selectedAcpServer) && (optionsLoading || refreshingOptions);

  // 「系统提示词」能力门控：以同控制器 + 同 ACP 服务最近会话的能力快照为准；
  // 无快照（旧会话/从未建过）按放行处理，避免误判「不支持」。
  const { data: sessionsData } = useQuery<GetSessionCapabilitySnapshotsQuery>(GET_SESSION_CAPABILITY_SNAPSHOTS, {
    variables: { controllerId: selectedController || null },
    skip: !selectedController || !selectedAcpServer || selectedIsPtyCli,
    fetchPolicy: 'cache-first',
  });
  const systemPromptSupport = useMemo(() => {
    const candidates = (sessionsData?.sessions ?? []).filter(
      (item) =>
        item.controllerId === selectedController
        && item.acpServerType === selectedAcpServer
        && Boolean(item.agentCapabilities),
    );
    if (candidates.length === 0) return 'unknown';
    const latest = [...candidates].sort(
      (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    )[0];
    return latest.features?.find((feature) => feature.id === 'session.systemPrompt')?.status ?? 'unknown';
  }, [sessionsData, selectedController, selectedAcpServer]);
  const showSystemPrompt = !selectedIsPtyCli && systemPromptSupport !== 'unsupported';

  // 能力切换为 unsupported 时清空已填写的提示词，避免隐藏字段仍被提交
  useEffect(() => {
    if (showSystemPrompt) return;
    setSystemPrompt('');
    setSystemPromptError(null);
  }, [showSystemPrompt]);

  const handleRefreshOptions = async () => {
    if (!selectedController || !selectedAcpServer || refreshingOptions) return;
    setOptionsError(null);
    try {
      const { data } = await refreshOptions({
        variables: { controllerId: selectedController, acpServerType: selectedAcpServer },
      });
      if (data?.refreshAcpServerOptions) {
        setOptionsOverride(data.refreshAcpServerOptions);
      }
    } catch {
      setOptionsError('刷新失败，可重试');
    }
  };

  // 按控制器默认 MCP 预选（个人级）：useAllEnabled → 全部已启用；否则取 serverIds 交集。
  // 只依赖 mcpData：自定义 MCP 查询失败/延迟不得阻塞个人级默认预选。
  useEffect(() => {
    if (!selectedController || mcpData === undefined) return;
    if (mcpInitializedForRef.current === selectedController) return;
    mcpInitializedForRef.current = selectedController;
    const configured = controllers.find((c) => c.id === selectedController)?.defaultMcp;
    if (!configured || configured.useAllEnabled !== false) {
      setSelectedMcpServerIds(enabledMcpIds);
    } else {
      setSelectedMcpServerIds(configured.serverIds.filter((id) => enabledMcpIds.includes(id)));
    }
  }, [selectedController, mcpData, controllers, enabledMcpIds]);

  // 自定义 MCP 独立按 defaultMcp.customMcpServerIds 预选（#669），并过滤已删除项。
  useEffect(() => {
    if (!selectedController || customMcpData === undefined) return;
    if (customMcpInitializedForRef.current === selectedController) return;
    customMcpInitializedForRef.current = selectedController;
    const configured = controllers.find((c) => c.id === selectedController)?.defaultMcp;
    setSelectedCustomMcpIds(
      (configured?.customMcpServerIds ?? []).filter((id) => availableCustomMcpIds.includes(id)),
    );
  }, [selectedController, customMcpData, controllers, availableCustomMcpIds]);

  const selectedControllerUsesAllEnabledMcp =
    controllers.find((c) => c.id === selectedController)?.defaultMcp?.useAllEnabled !== false;

  // Detect Git repo when working directory is selected
  useEffect(() => {
    if (isPreselected) {
      setIsGitRepo(true);
      return;
    }
    if (selectedWorkingDirectory && selectedController) {
      setIsGitRepo(false);
      setEnableWorktree(false);
      detectGitRepo({
        variables: { controllerId: selectedController, workingDirectoryId: selectedWorkingDirectory },
      }).then((res) => {
        if (res.data?.detectGitRepo?.isGitRepo) {
          setIsGitRepo(true);
          const defaultSuffix = `feat-${Math.random().toString(36).slice(2, 8)}`;
          // C-16：后台工作目录列表刷新不得覆盖用户已编辑的分支后缀
          setBranchSuffix((prev) => prev || defaultSuffix);
        }
      });
    }
    // workingDirectories 仅用于旧逻辑查找工作目录名；不在依赖中，避免列表 refetch 重置 Worktree 开关
  }, [selectedWorkingDirectory, selectedController, detectGitRepo, isPreselected]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedIsPtyCli || selectedServerUnavailableReason) return;
    const trimmedSystemPrompt = systemPrompt.trim();
    if (trimmedSystemPrompt.length > 32000) {
      setSystemPromptError('系统提示词不能超过 32,000 个字符');
      return;
    }
    setSystemPromptError(null);
    if (selectedController && selectedAcpServer && selectedWorkingDirectory) {
      onCreate(
        selectedController,
        selectedAcpServer,
        selectedWorkingDirectory,
        enableWorktree,
        enableWorktree ? branchSuffix : undefined,
        // 显式传数组：空数组 = 不注入（undefined 才走控制器默认）
        selectedMcpServerIds,
        isPreselected ? existingWorktreePath : undefined,
        selectedModeId || undefined,
        selectedModelId || undefined,
        // 第 10 参：自定义 MCP；始终显式传数组（[] = 显式不注入，避免回落控制器默认）
        selectedCustomMcpIds,
        // 第 11 参：系统提示词；不可见（能力不支持）时门控为未填，空串/纯空白视为未填
        showSystemPrompt ? (trimmedSystemPrompt || undefined) : undefined,
      );
      onClose();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="新建会话"
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay/50"
    >
      <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-lg bg-card p-6 shadow-xl">
        <h2 className="mb-4 text-lg font-semibold text-foreground">新建会话</h2>
        <form onSubmit={handleSubmit}>
          <div className="mb-4">
            <label htmlFor="controller" className="mb-2 block text-sm font-medium text-card-foreground">
              控制器
            </label>
            <select
              id="controller"
              value={selectedController}
              onChange={(e) => {
                setSelectedController(e.target.value);
                setSelectedAcpServer('');
                setSelectedWorkingDirectory('');
              }}
              disabled={isPreselected}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-50 disabled:cursor-not-allowed"
              required
            >
              <option value="">选择控制器</option>
              {onlineControllers.map((controller) => (
                <option key={controller.id} value={controller.id}>
                  {controller.name}
                </option>
              ))}
            </select>
            {onlineControllers.length === 0 && (
              <p className="mt-1 text-sm text-destructive-text">无在线控制器</p>
            )}
            {preselectedControllerUnavailable ? (
              <p className="mt-1 text-sm text-destructive-text" data-testid="cloud-host-unavailable-hint">
                该云容器未运行，无法创建会话
              </p>
            ) : selectedCloudHostUnavailable ? (
              <p className="mt-1 text-sm text-muted-foreground" data-testid="cloud-host-unavailable-hint">
                云容器未运行，暂不可创建会话
              </p>
            ) : null}
          </div>

          {selectedController && (
            <div className="mb-4">
              <label className="mb-2 block text-sm font-medium text-card-foreground">
                ACP 服务
              </label>
              {acpLoading ? (
                <p className="text-sm text-muted-foreground">检测 ACP 服务中...</p>
              ) : (
                <SelectRoot
                  value={selectedAcpServer}
                  onValueChange={(value) => setSelectedAcpServer(value || '')}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue>
                      {selectedServer
                        ? `${selectedServer.displayName || selectedServer.type}${selectedIsPtyCli ? ' · 终端 CLI' : ''}`
                        : (selectedAcpServer || '选择 ACP 服务')}
                    </SelectValue>
                    <SelectIcon />
                  </SelectTrigger>
                  <SelectPopup>
                    {(acpServers.length > 0 ? acpServers : [{ type: 'opencode', available: true, version: undefined, protocolMode: 'ACP' as const }]).map((server) => {
                      const unavailable = serverUnavailableReason(server);
                      const mode = server.protocolMode ?? 'ACP';
                      return (
                        <SelectItem key={server.type} value={server.type} disabled={Boolean(unavailable)}>
                          <SelectItemText>
                            <div className="flex min-w-0 flex-col">
                              <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                                <span className="min-w-0 truncate">{server.displayName || server.type}</span>
                                <span
                                  className="shrink-0 rounded-full border border-border/60 bg-muted/50 px-1.5 py-0.5 text-xs font-normal text-muted-foreground"
                                  data-testid={`harness-protocol-badge-${server.type}`}
                                >
                                  {mode === 'PTY_CLI' ? '终端 CLI' : '结构化会话'}
                                </span>
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {server.displayName ? server.type : ''}
                                {server.version ? `${server.displayName ? ' · ' : ''}v${server.version}` : ''}
                                {unavailable ? ` · ${unavailable}` : ''}
                              </span>
                            </div>
                          </SelectItemText>
                        </SelectItem>
                      );
                    })}
                  </SelectPopup>
                </SelectRoot>
              )}
              {selectedServerUnavailableReason && (
                <p
                  role="alert"
                  data-testid="harness-unavailable-hint"
                  className="mt-1.5 text-xs text-warning-text wrap-anywhere"
                >
                  {selectedServerUnavailableReason}
                </p>
              )}
            </div>
          )}

          {selectedController && selectedAcpServer && !selectedIsPtyCli && (
            <div className="mb-4 rounded-md border border-border p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-sm font-medium text-card-foreground">
                  模式与模型（可选）
                </span>
                <button
                  type="button"
                  onClick={() => { void handleRefreshOptions(); }}
                  disabled={optionsProbing}
                  className="rounded-md border border-input bg-background px-2 py-1 text-xs text-card-foreground hover:bg-accent disabled:opacity-50"
                >
                  {refreshingOptions ? '刷新中...' : '刷新'}
                </button>
              </div>
              <div className="space-y-3">
                <div>
                  <span className="mb-1 block text-xs text-muted-foreground">模式</span>
                  <SelectRoot
                    value={selectedModeId || DEFAULT_OPTION_VALUE}
                    onValueChange={(value) =>
                      setSelectedModeId(!value || value === DEFAULT_OPTION_VALUE ? '' : value)
                    }
                  >
                    <SelectTrigger className="w-full" aria-label="模式">
                      <SelectValue>
                        {selectedModeId
                          ? modes.find((m) => m.id === selectedModeId)?.name || selectedModeId
                          : '默认'}
                      </SelectValue>
                      <SelectIcon />
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={DEFAULT_OPTION_VALUE}>
                        <SelectItemText>默认</SelectItemText>
                      </SelectItem>
                      {modes.map((mode) => (
                        <SelectItem key={mode.id} value={mode.id}>
                          <SelectItemText>{mode.name}</SelectItemText>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </SelectRoot>
                </div>
                <div>
                  <span className="mb-1 block text-xs text-muted-foreground">模型</span>
                  <SelectRoot
                    value={selectedModelId || DEFAULT_OPTION_VALUE}
                    onValueChange={(value) =>
                      setSelectedModelId(!value || value === DEFAULT_OPTION_VALUE ? '' : value)
                    }
                  >
                    <SelectTrigger className="w-full" aria-label="模型">
                      <SelectValue>
                        {selectedModelId
                          ? models.find((m) => m.id === selectedModelId)?.name || selectedModelId
                          : '默认'}
                      </SelectValue>
                      <SelectIcon />
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={DEFAULT_OPTION_VALUE}>
                        <SelectItemText>默认</SelectItemText>
                      </SelectItem>
                      {models.map((model) => (
                        <SelectItem key={model.id} value={model.id}>
                          <SelectItemText>{model.name}</SelectItemText>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </SelectRoot>
                </div>
              </div>
              {optionsProbing && (
                <p className="mt-2 text-xs text-muted-foreground">正在探测可选模式与模型…</p>
              )}
              {optionsError && (
                <p className="mt-2 text-xs text-destructive-text">{optionsError}</p>
              )}
            </div>
          )}

          {selectedController && showSystemPrompt && (
            <div className="mb-4" data-testid="system-prompt-field">
              <div className="mb-2 flex items-center justify-between gap-2">
                <label htmlFor="system-prompt" className="block text-sm font-medium text-card-foreground">
                  系统提示词（可选）
                </label>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground" data-testid="system-prompt-counter">
                  {systemPrompt.length} / 32000
                </span>
              </div>
              <textarea
                id="system-prompt"
                data-testid="system-prompt-input"
                value={systemPrompt}
                onChange={(event) => {
                  setSystemPrompt(event.target.value);
                  setSystemPromptError(null);
                }}
                rows={4}
                maxLength={32000}
                placeholder="例如：以资深后端工程师身份工作，优先给出可执行的验证步骤"
                className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
              />
              <p className="mt-1 text-xs text-muted-foreground">
                在 Agent 自身指令之上追加；留空表示不注入，仅对支持系统提示词的 Agent 生效。
              </p>
              {systemPromptError && (
                <p role="alert" data-testid="system-prompt-error" className="mt-1 text-xs text-destructive-text">
                  {systemPromptError}
                </p>
              )}
            </div>
          )}

          {selectedController && (
            <div className="mb-6">
              <label className="mb-2 block text-sm font-medium text-card-foreground">
                工作目录
              </label>
              {workingDirectoriesLoading && !workingDirectoriesData ? (
                <p className="text-sm text-muted-foreground">加载工作目录中...</p>
              ) : workingDirectories.length === 0 ? (
                <div className="rounded-md border border-dashed border-border p-4 text-center text-sm text-muted-foreground">
                  暂无工作目录，请先在设置中管理工作目录
                </div>
              ) : (
                <SelectRoot
                  value={selectedWorkingDirectory}
                  onValueChange={(value) => setSelectedWorkingDirectory(value || '')}
                  disabled={isPreselected}
                >
                  <SelectTrigger
                    aria-label="工作目录"
                    className={`w-full${isPreselected ? ' opacity-50 cursor-not-allowed' : ''}`}
                  >
                    <SelectValue>
                      {selectedWorkingDirectory
                        ? workingDirectories.find((workingDirectory) => workingDirectory.id === selectedWorkingDirectory)?.name || selectedWorkingDirectory
                        : '选择工作目录'}
                    </SelectValue>
                    <SelectIcon />
                  </SelectTrigger>
                  <SelectPopup>
                    {workingDirectories.map((workingDirectory) => (
                      <SelectItem key={workingDirectory.id} value={workingDirectory.id}>
                        <SelectItemText>
                          <div className="flex flex-col">
                            <span className="text-sm font-medium">{workingDirectory.name}</span>
                            <span className="text-xs text-muted-foreground">{workingDirectory.path}</span>
                          </div>
                        </SelectItemText>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </SelectRoot>
              )}
              {workingDirectoriesRefreshError && (
                <p className="mt-1 text-xs text-muted-foreground">刷新失败，可重试</p>
              )}
            </div>
          )}

          {isPreselected && existingWorktreePath && (
            <div className="mb-6">
              <label className="mb-2 block text-sm font-medium text-card-foreground">
                Worktree 路径
              </label>
              <p className="rounded-md border border-input bg-muted px-3 py-2 text-sm text-muted-foreground break-all">
                {existingWorktreePath}
              </p>
            </div>
          )}

          {isGitRepo && !isPreselected && (
            <div className="mb-6 rounded-md border p-3">
              <div className="mb-2 block text-sm font-medium text-card-foreground">
                Worktree 设置
              </div>
              <label className="flex cursor-pointer items-center gap-2 mb-3">
                <input
                  type="checkbox"
                  checked={enableWorktree}
                  onChange={(e) => setEnableWorktree(e.target.checked)}
                  className="h-4 w-4"
                />
                <span className="text-sm text-foreground">启用 Git Worktree 隔离运行目录</span>
              </label>
              {enableWorktree && (
                <div>
                  <label className="block text-xs text-muted-foreground mb-1">分支名称</label>
                  <div className="mb-1 text-sm text-muted-foreground">
                    {workingDirectories.find((workingDirectory) => workingDirectory.id === selectedWorkingDirectory)?.name || ''}/
                  </div>
                  <input
                    type="text"
                    value={branchSuffix}
                    onChange={(e) => setBranchSuffix(e.target.value)}
                    className="w-full rounded-md border px-2 py-1.5 text-sm text-foreground"
                    placeholder="分支后缀"
                  />
                </div>
              )}
            </div>
          )}

          {selectedController && mcpData !== undefined && (
            <div className="mb-6">
              <label className="mb-2 block text-sm font-medium text-card-foreground">
                MCP 服务
              </label>
              <div className="rounded-md border border-border p-3">
                <p className="mb-2 text-xs text-muted-foreground">
                  {selectedControllerUsesAllEnabledMcp
                    ? '默认注入全部已启用的 MCP；可取消勾选'
                    : '按控制器默认设置预选，可调整；全部取消则不注入'}
                </p>
                {enabledMcpServers.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {autoInjectedMcpServers.length > 0 ? '暂无可选 MCP 服务' : '暂无已启用的 MCP 服务'}
                  </p>
                ) : (
                  <>
                    {enabledMcpServers.length > 8 && (
                      <input
                        type="text"
                        value={mcpSearch}
                        onChange={(e) => setMcpSearch(e.target.value)}
                        className="mb-2 w-full rounded-md border px-2 py-1.5 text-sm text-foreground"
                        placeholder="搜索 MCP 服务"
                      />
                    )}
                    <div className="max-h-40 space-y-1 overflow-y-auto">
                      {filteredMcpServers.length === 0 ? (
                        <p className="text-sm text-muted-foreground">无匹配的 MCP 服务</p>
                      ) : (
                        filteredMcpServers.map((server) => (
                          <label key={server.id} className="flex cursor-pointer items-center gap-2">
                            <input
                              type="checkbox"
                              checked={selectedMcpServerIds.includes(server.id)}
                              onChange={(e) => {
                                setSelectedMcpServerIds((prev) =>
                                  e.target.checked
                                    ? [...prev, server.id]
                                    : prev.filter((id) => id !== server.id),
                                );
                              }}
                              className="h-4 w-4"
                            />
                            <span className="text-sm text-foreground">{server.name}</span>
                            {server.source === 'platform' && (
                              <span className="text-xs text-muted-foreground">平台内置</span>
                            )}
                          </label>
                        ))
                      )}
                    </div>
                  </>
                )}

                {autoInjectedMcpServers.length > 0 && (
                  <div
                    data-testid="new-session-auto-injected-mcp"
                    className="mt-3 rounded-md border border-border bg-muted/40 p-2"
                  >
                    <p className="text-xs font-medium text-foreground">系统自动注入</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      以下平台服务随会话自动装配，无需也无法在此勾选
                    </p>
                    <ul className="mt-1 space-y-0.5">
                      {autoInjectedMcpServers.map((server) => (
                        <li
                          key={server.id}
                          className="truncate text-xs text-muted-foreground"
                        >
                          {server.name}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </div>
          )}

          {selectedController && customMcpData !== undefined && (
            <div className="mb-6">
              <label className="mb-2 block text-sm font-medium text-card-foreground">
                自定义 MCP（工作区）
              </label>
              <div className="rounded-md border border-border p-3">
                <p className="mb-2 text-xs text-muted-foreground">
                  工作区级自定义 MCP，按控制器默认预选；经平台代理转发
                </p>
                {customMcpServers.length === 0 ? (
                  <p className="text-sm text-muted-foreground">暂无自定义 MCP</p>
                ) : (
                  <div className="max-h-40 space-y-1 overflow-y-auto">
                    {customMcpServers.map((server) => (
                      <label key={server.id} className="flex cursor-pointer items-center gap-2">
                        <input
                          type="checkbox"
                          checked={selectedCustomMcpIds.includes(server.id)}
                          onChange={(e) => {
                            setSelectedCustomMcpIds((prev) =>
                              e.target.checked
                                ? [...prev, server.id]
                                : prev.filter((id) => id !== server.id),
                            );
                          }}
                          className="h-4 w-4"
                        />
                        <span className="min-w-0 truncate text-sm text-foreground">
                          {server.name}
                        </span>
                        <span className="min-w-0 truncate text-xs text-muted-foreground">
                          {server.endpoint}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-input bg-background px-4 py-2 text-sm text-card-foreground hover:bg-accent"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={!selectedController || !selectedAcpServer || !selectedWorkingDirectory || !selectedControllerSelectable || selectedIsPtyCli || Boolean(selectedServerUnavailableReason)}
              className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              创建会话
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
