import type { ConfiguredWorkflowData, WorkflowInstanceSummaryData, WorkflowTemplateData } from './workflow'
import type { CustomToolData } from './custom-tool'

/** 会话模型接入方式（contracts/agent-session.graphql ModelAccessMode；旧会话为 null） */
export type ModelAccessMode = 'PROTOCOL' | 'FILE_SYNC' | 'FALLBACK'

// ---------- 多租户二期：租户工作区与租户成员（contracts/workspace.graphql） ----------

export type WorkspaceType = 'global' | 'normal'

export type TenantRole = 'admin' | 'developer'

export type TenantTypeValue = 'personal' | 'team'

/** `Workspace.tenant` 内联租户摘要（复用 auth.graphql 的 Tenant 形状） */
export interface WorkspaceTenantData {
  id: string
  name: string
  type: TenantTypeValue
  memberCount: number
}

export interface WorkspaceData {
  id: string
  name: string
  type: WorkspaceType
  tenant: WorkspaceTenantData
  /** normal=成员数；global=租户成员数 */
  memberCount: number
  /** 当前用户在本工作区所属租户的角色 */
  myRole: TenantRole
  /** 全局工作区 + developer 时为只读 */
  readOnly: boolean
  createdAt: string
}

export interface TenantMembershipData {
  tenant: WorkspaceTenantData
  role: TenantRole
}

export interface WorkspaceMemberData {
  /** 用户 id */
  id: string
  name: string
  username: string
  /** 仅租户成员列表透出；工作区成员无角色之分 */
  role?: TenantRole | null
  createdAt: string
}

export interface AccountSummaryData {
  username: string
  name: string
  userId: string
}

export interface GetWorkspaceMembersQuery {
  workspaceMembers: WorkspaceMemberData[]
}

export interface GetTenantMembersQuery {
  tenantMembers: WorkspaceMemberData[]
}

export interface SearchAccountsQuery {
  searchAccounts: AccountSummaryData[]
}

export interface CreateTenantWorkspaceMutation {
  createTenantWorkspace: WorkspaceData
}

export interface RenameTenantWorkspaceMutation {
  renameTenantWorkspace: WorkspaceData
}

export interface DeleteTenantWorkspaceMutation {
  deleteTenantWorkspace: boolean
}

export interface AddWorkspaceMemberMutation {
  addTenantWorkspaceMember: WorkspaceData
}

export interface RemoveWorkspaceMemberMutation {
  removeTenantWorkspaceMember: WorkspaceData
}

export interface AddTenantMemberMutation {
  addTenantMember: WorkspaceMemberData
}

export interface RemoveTenantMemberMutation {
  removeTenantMember: boolean
}

export interface ChangeTenantMemberRoleMutation {
  changeTenantMemberRole: WorkspaceMemberData
}

export interface ControllerKeyData {
  id: string
  name: string
  type: string
  keyPrefix: string
  status: string
  rawKey: string | null
  lastUsedAt: string | null
  createdAt: string
  updatedAt: string
}

export type HarnessType = 'OPENCODE' | 'KIMI_CODE' | 'DEEPSEEK_HARNESS'

/** Harness 来源（contracts/cloud-host.graphql HarnessConfigSource） */
export type HarnessConfigSource = 'BUILTIN' | 'CUSTOM'

/** 前台 Harness 选项（纯目录语义，已按租户可见性过滤） */
export interface CloudHostHarnessOptionData {
  harnessKey: string
  displayName: string
  source: HarnessConfigSource
  available: boolean
  /** 派生：绑定容器基础镜像 slug；null/缺省表示不限镜像的通用 Harness */
  containerKey?: string | null
}

/** 工作负载分类：standard = 运行环境/工具，harness = 云容器 harness，container = 容器基础镜像 */
export type CloudWorkloadKind = 'STANDARD' | 'HARNESS' | 'CONTAINER'

export type CloudHostStatus = 'STARTING' | 'RUNNING' | 'STOPPING' | 'STOPPED' | 'FAILED'

// ---------- 云存储（contracts/cloud-storage.graphql） ----------

export type CloudStorageStatus =
  | 'CREATING'
  | 'IDLE'
  | 'ATTACHING'
  | 'ATTACHED'
  | 'ARCHIVING'
  | 'ARCHIVED'
  | 'RESTORING'
  | 'DESTROYING'
  | 'DESTROYED'
  | 'CREATE_FAILED'

export type CloudStorageArchiveStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'

export type CloudStorageRestoreStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'

export interface CloudStorageRestoreData {
  id: string
  status: CloudStorageRestoreStatus
  startedAt?: string | null
  finishedAt?: string | null
  failureReason?: string | null
}

export interface CloudStorageCreatorData {
  id: string
  name: string
}

export interface CloudStorageArchiveData {
  id: string
  fileName: string
  status: CloudStorageArchiveStatus
  cloudHostId?: string | null
  cloudHostName?: string | null
  usageBytes?: number | null
  startedAt?: string | null
  finishedAt?: string | null
  failureReason?: string | null
  sourcePvcReleased?: boolean | null
}

export interface CloudStorageArchiveSpaceData {
  capacityGi: number
  /** 本期无法精确统计归档体积时为 null（UI 提示「由平台管理」） */
  usedGi: number | null
}

export interface CloudStorageData {
  id: string
  name: string
  sizeGi: number
  status: CloudStorageStatus
  /** 实际占用（归档时采集；已挂载期间可刷新）；待挂载为 0，未知为 null */
  usageBytes: number | null
  usageUpdatedAt: string | null
  /** 当前状态费率下的每小时费用（credits） */
  hourlyCredits: number
  /** 全价/归档半价（展示用） */
  hourlyCreditsFull: number
  hourlyCreditsArchived: number
  createdBy: CloudStorageCreatorData
  createdAt: string
  attachedCloudHostId: string | null
  attachedCloudHostName: string | null
  attachedAt: string | null
  currentArchive: CloudStorageArchiveData | null
  currentRestore?: CloudStorageRestoreData | null
  forkedFromStorageId?: string | null
  archiveSpace: CloudStorageArchiveSpaceData
  failureReason: string | null
  destroyedAt: string | null
}

/** 云容器挂载的云存储摘要（contracts/cloud-host.graphql） */
export interface CloudStorageSummaryData {
  id: string
  name: string
  sizeGi: number
  status: CloudStorageStatus
  usageBytes: number | null
  hourlyCredits: number
}

export interface CloudStoragePriceTierData {
  label: string
  amountCredits: number
}

export interface CloudStorageRateQuoteData {
  hourlyCredits: number
  tiers: CloudStoragePriceTierData[]
}

export interface CloudStorageBillingQuoteData {
  sizeGi: number
  full: CloudStorageRateQuoteData
  archived: CloudStorageRateQuoteData
  availableBalance: number | null
}

export interface CloudStorageCapabilitiesData {
  enabled: boolean
}

export interface GetCloudStoragesQuery {
  cloudStorages: CloudStorageData[]
}

export interface GetCloudStorageQuery {
  cloudStorage: CloudStorageData | null
}

export interface CloudStorageBillingQuoteQuery {
  cloudStorageBillingQuote: CloudStorageBillingQuoteData
}

export interface CloudStorageCapabilitiesQuery {
  cloudStorageCapabilities: CloudStorageCapabilitiesData
}

export interface CreateCloudStorageMutation {
  createCloudStorage: CloudStorageData
}

export interface DestroyCloudStorageMutation {
  destroyCloudStorage: CloudStorageData
}

export interface RetryCloudStorageArchiveMutation {
  retryCloudStorageArchive: CloudStorageData
}

export interface RefreshCloudStorageUsageMutation {
  refreshCloudStorageUsage: CloudStorageData
}

export interface ArchiveCloudStorageMutation {
  archiveCloudStorage: CloudStorageData
}

export interface RestoreCloudStorageToArchiveMutation {
  restoreCloudStorageToArchive: CloudStorageData
}

export interface ForkCloudStorageMutation {
  forkCloudStorage: CloudStorageData
}

/** 云容器工作组件（agent-gear）版本信息（contracts/cloud-host.graphql） */
export interface CloudHostAgentGearVersionData {
  /** worker register 上报并落库的当前版本；未上报过为 null */
  currentVersion: string | null
  /** agent-api 从发布源刷新到的最新版本；尚未成功抓取时为 null */
  latestVersion: string | null
  /** current 与 latest 均存在且不一致 */
  upgradeAvailable: boolean
  /** 自动升级检查周期（分钟），默认 10 */
  autoUpdateIntervalMinutes: number
}

/** 前台云容器（contracts/cloud-host.graphql）；非云容器控制器为 null */
export interface CloudHostData {
  id: string
  name: string
  /** 归属控制器；HOME_OVERVIEW/GET_CONTROLLERS 的嵌套字段未选择时不返回 */
  controllerId?: string
  status: CloudHostStatus
  harnessTypes: HarnessType[]
  /** canonical Harness key 集合（含自定义，小写 slug）；旧服务端缺省 */
  harnessKeys?: string[]
  defaultSessionId?: string | null
  activeSessionCount: number
  /** 创建时的容器基础镜像标识快照（历史无快照由服务端回退 ubuntu-container） */
  containerKey?: string
  /** 创建时的容器基础镜像展示名快照（历史无快照由服务端回退 Ubuntu） */
  containerDisplayName?: string
  containerId?: string | null
  createdAt?: string
  readyAt?: string | null
  stoppedAt?: string | null
  failureReason?: string | null
  /** 软删除时间；非空表示已从列表隐藏，仅用于前端只读判定 */
  deletedAt?: string | null
  /** 默认工作目录路径（workingDirectoryId → WorkingDirectory.path；缺失回退 /root/workspace） */
  defaultWorkingDirectory?: string
  /** 是否已创建默认工作目录（workingDirectoryId != null）；用于区分「未创建工作目录」与「默认会话创建失败」 */
  hasDefaultWorkingDirectory?: boolean
  /** 工作目录 id（原 CloudHost DB workspaceId 字段；旧数据缺失时由服务端 fallback） */
  workingDirectoryId?: string | null
  /** 当前正在 runtime 安装的工作负载名；null 表示空闲 */
  workloadInstalling?: string | null
  /** 云容器锁定的 Github 帐号；null=未选定（首次 Git 项目设置可选定一次，之后不可改） */
  githubAccountId?: string | null
  /** 所属租户工作区 id（多租户二期）；缺失/未选择时为 undefined */
  workspaceId?: string | null
  /** 创建时挂载的云存储；未挂载为 null */
  storage?: CloudStorageSummaryData | null
  /** STARTING 且存储正在从归档恢复数据 */
  storageRestoring?: boolean
  /** 创建时的规格快照（规格删除后仍可展示）；旧版云容器为 null */
  spec?: CloudHostSpecData | null
  /** 工作组件版本信息；旧服务端未返回时为 undefined */
  agentGearVersion?: CloudHostAgentGearVersionData | null
}

/** 云容器创建/运行报价（金额单位 credits） */
export interface CloudHostBillingQuoteData {
  createCredits: number
  perMinuteCredits: number
  availableBalance: number | null
}

export interface CloudHostBillingQuoteQuery {
  cloudHostBillingQuote: CloudHostBillingQuoteData
}

/** 容器规格（contracts/cloud-host.graphql；服务端已按可见性与算力降序过滤） */
export interface CloudHostSpecData {
  id: string
  name: string
  /** CPU 核数；不限制规格恒 0 */
  cpu: number
  /** 内存 GiB；不限制规格恒 0 */
  memoryGi: number
  /** 临时存储 GiB；不限制规格恒 0 */
  ephemeralStorageGi: number
  /** 三项全 0；前端渲染「不限制容器，随时可能会被系统销毁」 */
  unlimited: boolean
  /** 是否为预制规格 */
  isPreset: boolean
  /** 按当前价目算出的每小时运行费用（credits） */
  hourlyCredits: number
}

/** 规格分段计费分档明细 */
export interface CloudHostSpecQuoteTierData {
  label: string
  amountCredits: number
}

/** 规格分段计费报价 */
export interface CloudHostSpecBillingQuoteData {
  hourlyCredits: number
  tiers: CloudHostSpecQuoteTierData[]
  availableBalance: number | null
}

export interface CloudHostSpecsQuery {
  cloudHostSpecs: CloudHostSpecData[]
}

export interface CloudHostSpecBillingQuoteQuery {
  cloudHostSpecBillingQuote: CloudHostSpecBillingQuoteData
}

export type CloudHostSetupKind = 'INSTALL_WORKLOAD' | 'GITHUB_SETUP'

export type CloudHostSetupStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED'

export type CloudHostSetupStepStatus = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SKIPPED'

/** `cloudHostWorkloads` 参数定义（对齐 admin-api 的 paramSchema） */
export interface CloudHostWorkloadParamFieldData {
  key: string
  label: string
  type: string
  options?: string[] | null
  defaultValue?: unknown
}

/** 工作负载直接依赖的可读派生项（面向展示，已剔除容器基础镜像与不可见/缺失项） */
export interface CloudHostWorkloadDependencyData {
  workloadId: string
  name: string
  displayName: string
  workloadKind: CloudWorkloadKind
}

export interface CloudHostWorkloadItemData {
  workloadId: string
  name: string
  /** 展示名称（Harness 类优先显示）；缺省回退 name */
  displayName?: string
  /** 工作负载分类：STANDARD（运行环境/工具）或 HARNESS */
  workloadKind?: CloudWorkloadKind
  paramSchema: CloudHostWorkloadParamFieldData[]
  /** 存量兼容字段：原始直接依赖 ID（不用于展示；展示必须使用 dependsOnWorkloads） */
  dependsOnWorkloadIds: string[]
  /** 派生：面向展示的直接依赖（可选以兼容旧服务端/旧夹具） */
  dependsOnWorkloads?: CloudHostWorkloadDependencyData[]
  isPreset: boolean
  /** 派生：工作负载的预制播种键（仅 preset 行有值；自定义/普通项为 null）；旧服务端可能缺省 */
  presetKey?: string | null
  installed: boolean
  installedAt?: string | null
  source?: string | null
  /** HARNESS 类返回其 harnessKey；standard 为 null */
  harnessKey?: string | null
  /** 派生：直接/传递依赖的容器基础镜像 slug；null 表示通用 */
  containerKey?: string | null
}

export interface CloudHostSetupStepData {
  key: string
  status: CloudHostSetupStepStatus
  detail?: string | null
}

export interface CloudHostSetupOperationData {
  id: string
  kind: CloudHostSetupKind
  status: CloudHostSetupStatus
  steps: CloudHostSetupStepData[]
  sessionId?: string | null
  error?: string | null
  createdAt: string
  updatedAt: string
}

export interface CloudHostWorkloadsQuery {
  cloudHostWorkloads: CloudHostWorkloadItemData[]
}

export interface CloudHostWorkloadCatalogQuery {
  cloudHostWorkloadCatalog: CloudHostWorkloadItemData[]
}

export interface CloudHostSetupOperationQuery {
  cloudHostSetupOperation: CloudHostSetupOperationData | null
}

export interface InstallCloudHostWorkloadMutation {
  installCloudHostWorkload: CloudHostSetupOperationData
}

export interface SetupCloudHostGithubProjectMutation {
  setupCloudHostGithubProject: CloudHostSetupOperationData
}

export interface RetryCloudHostSetupOperationMutation {
  retryCloudHostSetupOperation: CloudHostSetupOperationData
}

export interface CloudHostContainerOptionData {
  workloadId: string
  containerKey: string
  displayName: string
  isPreset: boolean
  isDefault: boolean
}

export interface CloudHostCapabilitiesData {
  enabled: boolean
  /** @deprecated 返回 harnessKey 列表；新代码只读 harnessOptions */
  supportedHarnesses: string[]
  /** 受租户可见性过滤后的 Harness 选项（纯目录）；旧服务端缺省 */
  harnessOptions?: CloudHostHarnessOptionData[]
  /** 受租户可见性过滤后的容器基础镜像选项（纯目录）；旧服务端缺省 */
  containerOptions?: CloudHostContainerOptionData[]
}

export interface CloudHostSessionSummaryData {
  id: string
  title: string
  status: string
  acpServerType: string
}

export interface CloudHostStopImpactData {
  activeSessionCount: number
  sessionsWillBeLost: boolean
  sessions: CloudHostSessionSummaryData[]
  storage?: CloudStorageSummaryData | null
}

export interface GetCloudHostCapabilitiesQuery {
  cloudHostCapabilities: CloudHostCapabilitiesData
}

export interface MyCloudHostsQuery {
  myCloudHosts: CloudHostData[]
}

export interface CloudHostStopImpactQuery {
  cloudHostStopImpact: CloudHostStopImpactData
}

export interface CreateCloudHostMutation {
  createCloudHost: CloudHostData
}

export interface StopCloudHostMutation {
  stopCloudHost: CloudHostData
}

/** 工作组件立即升级结果（accepted=false 不会出现在成功响应，失败走错误） */
export interface UpgradeCloudHostAgentGearMutation {
  upgradeCloudHostAgentGear: {
    accepted: boolean
  }
}

export interface DeleteCloudHostMutation {
  deleteCloudHost: boolean
}

export interface ControllerDefaultMcpData {
  useAllEnabled: boolean
  serverIds: string[]
  /** 工作区级自定义 MCP 默认注入集合；与 useAllEnabled 独立（旧缓存可为 undefined） */
  customMcpServerIds?: string[]
}

export interface ControllerResourceScopeCapabilitiesData {
  supported: boolean
  cgroupV2: boolean
  dockerProxy: boolean
  platform: string | null
}

export interface ControllerData {
  id: string
  name: string
  hostname: string
  type: string
  status: string
  keyId: string
  version: string
  lastHeartbeatAt: string | null
  createdAt: string
  updatedAt: string
  ptyAvailable?: boolean;
  ptyFeatures?: {
    tuiAttach: boolean;
    ptyCliHook: boolean;
  } | null;
  /** 新建会话默认注入的 MCP（历史控制器归一为 useAllEnabled=true） */
  defaultMcp?: ControllerDefaultMcpData | null
  /** cloud 类型主机返回其云容器；local/github 为 null */
  cloudHost?: CloudHostData | null
  /** 进程域隔离能力（旧版/未上报为 null，视为不支持） */
  resourceScopeCapabilities?: ControllerResourceScopeCapabilitiesData | null
  /** agent-gear 版本信息：仅 type=local 求值（云容器走 CloudHost.agentGearVersion） */
  agentGearVersion?: AgentGearVersionData | null
  /** 单个控制器最大同时执行工作流数（默认/存量归一 2；仅并发页签查询选择） */
  maxConcurrentWorkflows?: number | null
  /** 只读派生并发概览（仅并发页签查询选择，不注入 GET_CONTROLLERS） */
  workflowConcurrency?: ControllerWorkflowConcurrencyData | null
}

export interface ControllerWorkflowQueueEntryData {
  workflowInstanceId: string
  workflowInstanceName: string
  /** 实例进入当前控制器队列的时间（ISO 字符串） */
  queuedAt: string
  /** 队列内当前排位（1-based） */
  position: number
}

export interface ControllerWorkflowConcurrencyData {
  maxConcurrentWorkflows: number
  activeWorkflowCount: number
  queuedWorkflowCount: number
  slotsAvailable: number
  queue: ControllerWorkflowQueueEntryData[]
}

/** 控制器并发页签单控制器查询/设置 mutation 的最小返回集 */
export interface ControllerWorkflowSettingsData {
  id: string
  /** 控制器连接态（online/offline）；离线时仅展示提示，不改变并发配置读写语义 */
  status?: string | null
  maxConcurrentWorkflows?: number | null
  workflowConcurrency?: ControllerWorkflowConcurrencyData | null
}

export interface GetControllerWorkflowConcurrencyQuery {
  controller: ControllerWorkflowSettingsData | null
}

export interface SetControllerMaxConcurrentWorkflowsVariables {
  controllerId: string
  maxConcurrentWorkflows: number
}

export interface SetControllerMaxConcurrentWorkflowsMutation {
  setControllerMaxConcurrentWorkflows: ControllerWorkflowSettingsData
}

/** 本地控制器 agent-gear 版本信息（contracts/agent-controller.graphql） */
export interface AgentGearVersionData {
  currentVersion: string | null
  latestVersion: string | null
  upgradeAvailable: boolean
}

export interface WorkingDirectoryData {
  id: string
  userId: string
  controllerId: string
  name: string
  path: string
  isEnabled: boolean
  isGitRepo?: boolean | null
  defaultBranch?: string | null
  createdAt: string
  updatedAt: string
}

export interface GitRepoInfoData {
  isGitRepo: boolean
  currentBranch?: string | null
  branches?: string[] | null
  defaultBranch?: string | null
}

/** 删除工作目录影响预查询（contracts/agent-session.graphql）：连带归档的普通会话数 */
export interface WorkingDirectoryArchiveImpactData {
  sessionCount: number
}

export interface WorkingDirectoryArchiveImpactQuery {
  workingDirectoryArchiveImpact: WorkingDirectoryArchiveImpactData
}

export interface GitInitResultData {
  success: boolean
}

export interface FolderEntryData {
  name: string
  path: string
  isDirectory: boolean
}

export interface ProviderData {
  id: string
  name: string
  type: string
  endpoint: string
  credentialType: string
  credentialValue: string
  isEnabled: boolean
  /** 平台内置（global）或用户工作区（user）；旧数据可能缺失 */
  scope?: 'user' | 'global'
  /** 所属租户工作区；scope=global 恒为 null（多租户二期） */
  workspaceId?: string | null
  models: Array<{
    id: string
    name: string
    isEnabled: boolean
    sortOrder: number
  }>
  createdAt: string
  updatedAt: string
}

export interface ModelData {
  id: string
  /** global（系统内置）模型由服务端掩蔽为 null */
  providerId: string | null
  provider?: {
    id: string
    name: string
    type: string
    isEnabled: boolean
  }
  name: string
  isCustom: boolean
  isEnabled: boolean
  sortOrder: number
  /** 最长上下文大小（token）；null/缺省 = 未设置 */
  contextLength?: number | null
  scope: 'user' | 'global'
  /** 所属租户工作区；scope=global 恒为 null（多租户二期） */
  workspaceId?: string | null
  createdAt: string
  updatedAt: string
}

export interface AgentModeData {
  id: string
  name: string
  description?: string | null
}

export interface AgentModelInfoData {
  id: string
  name: string
  provider?: string | null
  source?: AgentModelSource | null
  sourceProvider?: string | null
  group?: string | null
  basis?: string | null
}

export type AgentFeatureStatus = 'supported' | 'partial' | 'unsupported'
export type AgentModelSource = 'platform' | 'agent' | 'custom' | 'unknown'

export interface AgentFeatureSupportData {
  id: string
  status: AgentFeatureStatus
  detail?: string | null
}

export interface AgentCapabilitySnapshotData {
  protocolVersion?: number | null
  agentInfo?: AgentInfoData | null
  features: AgentFeatureSupportData[]
}

export interface SessionConfigOptionValueData {
  value: string
  name?: string | null
}

export interface SessionConfigOptionData {
  id: string
  name: string
  description?: string | null
  category?: string | null
  type: string
  currentValue?: string | null
  options?: SessionConfigOptionValueData[] | null
}

export interface PromptCapabilitiesData {
  image: boolean
  audio: boolean
  embeddedContext: boolean
}

export interface AgentInfoData {
  name: string
  version?: string | null
}

export interface AuthMethodInfoData {
  id: string
  /** 契约 AuthMethodKind：null/缺失 = 平台无法理解的方式（前端降级通用形态） */
  kind?: string | null
  name?: string | null
  description?: string | null
  url?: string | null
}

/** ACP 认证结果（契约 AuthenticateSessionPayload） */
export interface AuthenticateSessionPayloadData {
  success: boolean
  authRequired?: boolean | null
  error?: string | null
}

export interface AuthenticateAcpSessionMutation {
  authenticateAcpSession: AuthenticateSessionPayloadData
}

export interface LogoutAcpSessionMutation {
  logoutAcpSession: boolean
}

export type HarnessProtocolModeValue = 'ACP' | 'PTY_CLI';
export type SessionPtyLaunchModeValue = 'SHELL' | 'TUI_ATTACH' | 'PTY_CLI';

/** 会话只读原因（服务端字段 resolver 实时计算；null/缺失 = 可写） */
export type SessionReadOnlyReason =
  | 'WORKSPACE_MISSING'
  | 'CONTROLLER_MISSING'
  | 'CLOUD_HOST_DESTROYED'
  | 'WORKGROUP_MEMBER_DESTROYED'
  | 'WORKGROUP_MEMBER_FAILED'
  | 'WORKGROUP_ARCHIVED'

export type QueuedPromptModeValue = 'QUEUE' | 'STEER'

export type QueuedPromptStatusValue = 'PENDING' | 'DISPATCHING' | 'CANCELLED'

/** 待发提示词片段（输出形态；摘要投影中非文本块 data 为 null） */
export interface QueuedPromptPartData {
  type: string
  text?: string | null
  data?: string | null
  mimeType?: string | null
  name?: string | null
  uri?: string | null
  description?: string | null
  size?: number | null
  title?: string | null
}

/** 待发队列项（contracts/agent-session.graphql QueuedPrompt） */
export interface QueuedPromptData {
  id: string
  sessionId: string
  content: string
  parts: QueuedPromptPartData[]
  mode: QueuedPromptModeValue
  status: QueuedPromptStatusValue
  error?: string | null
  createdAt: string
  updatedAt: string
}

export interface GetQueuedPromptQuery {
  queuedPrompt: QueuedPromptData | null
}

export interface EnqueueSessionPromptMutation {
  enqueueSessionPrompt: QueuedPromptData
}

export interface UpdateQueuedPromptMutation {
  updateQueuedPrompt: QueuedPromptData
}

export interface RemoveQueuedPromptMutation {
  removeQueuedPrompt: boolean
}

export interface SteerSessionMutation {
  steerSession: QueuedPromptData
}

export interface DispatchQueuedPromptMutation {
  dispatchQueuedPrompt: QueuedPromptData | null
}

export interface SessionData {
  id: string
  userId: string
  /** 托管会话（HOSTED_TOOL_LOOP）为 null */
  controllerId: string | null
  /** 托管会话（HOSTED_TOOL_LOOP）为 null */
  controllerName: string | null
  /** 控制器类型；云容器软删除后 controller 可能不在列表结果中，以此判定只读 */
  controllerType?: string | null
  /** 会话所属云容器（含软删除留档）；普通主机为 null */
  cloudHost?: CloudHostData | null
  /** 托管会话（HOSTED_TOOL_LOOP）为 null */
  acpServerType: string | null
  /** 运行时类型（存量会话读侧归一 ACP_CONTROLLER） */
  runtimeKind?: SessionRuntimeKindValue
  /** 归属 Bot（Bot 会话才有；普通会话为 null） */
  botId?: string | null
  status: string
  title: string | null
  externalSessionId: string | null
  cwd: string | null
  worktreePath: string | null
  worktreeBranch: string | null
  /** 归档状态（true=已归档，收纳进侧边栏「已归档」分组） */
  archived: boolean
  /** 工作目录 id */
  workingDirectoryId?: string | null
  /** 只读原因：null=可写；三场景（工作目录/控制器缺失、云容器终态）由服务端统一计算 */
  readOnlyReason?: SessionReadOnlyReason | null
  /** 所属控制器是否支持交互式 PTY 终端（服务端派生：Controller.ptyAvailable 且已配置 endpoint） */
  ptyAvailable?: boolean
  /** 运行形态（缺省归一 ACP） */
  protocolMode?: HarnessProtocolModeValue
  /** 轨道 A：当前是否处于终端接管中 */
  terminalTakeoverActive?: boolean
  /** 服务端派生：当前会话是否可发起原生终端接管 */
  tuiAttachAvailable?: boolean
  /** 轨道 B：终端 CLI 是否需要关注 */
  cliAttentionActive?: boolean
  /** 轨道 B：需要关注摘要（已由服务端清洗截断） */
  cliAttentionMessage?: string | null
  /** 模型接入方式（controller-api 收敛写入；旧会话为 null） */
  modelAccessMode?: ModelAccessMode | null
  modes?: AgentModeData[] | null
  currentModeId?: string | null
  /** 当前模型（契约 Session.currentModel；仅展示用） */
  currentModel?: { id: string; name: string; provider?: string | null } | null
  availableModels?: AgentModelInfoData[] | null
  currentModelId?: string | null
  configOptions?: SessionConfigOptionData[] | null
  agentCapabilities?: AgentCapabilitySnapshotData | null
  features?: AgentFeatureSupportData[] | null
  promptCapabilities?: PromptCapabilitiesData | null
  agentInfo?: AgentInfoData | null
  authRequired?: boolean | null
  authMethods?: AuthMethodInfoData[] | null
  supportsAdditionalDirectories?: boolean | null
  /** 工作流节点会话才有，普通会话为 null */
  workflowInstanceId?: string | null
  workflowNodeId?: string | null
  /** 当前计划集合（多计划独立存储；刷新直读，不依赖历史消息） */
  plans?: SessionPlanData[] | null
  /** 待发队列（PENDING + DISPATCHING；STEER 优先，摘要投影不含 base64 data） */
  queuedPrompts?: QueuedPromptData[] | null
  /** 分叉来源会话 id（分叉会话才有） */
  forkedFromSessionId?: string | null
  /** 接力来源会话 id（跨 Harness 会话接力会话才有） */
  handedOffFromSessionId?: string | null
  /** 归属工作组（工作组角色会话才有，普通会话为 null） */
  workgroupInstanceId?: string | null
  /** 归属工作组成员（工作组角色会话才有，普通会话为 null） */
  workgroupMemberId?: string | null
  /** 创建时系统提示词快照（未填写为 null） */
  systemPrompt?: string | null
  createdAt: string
  updatedAt: string
  endedAt: string | null
}

/** 交互式 PTY 一次性接入令牌（contracts/agent-session.graphql SessionPtyToken） */
export interface SessionPtyTokenData {
  token: string
  endpoint: string
  ptyId: string
  sessionId: string
  controllerId: string
  cwd: string
  expiresAt: string
  launchMode: SessionPtyLaunchModeValue
  attach: boolean
}

export interface BeginSessionTerminalTakeoverPayloadData {
  session: SessionData
  ptyToken: SessionPtyTokenData
}

export interface BeginSessionTerminalTakeoverMutation {
  beginSessionTerminalTakeover: BeginSessionTerminalTakeoverPayloadData;
}

export interface EndSessionTerminalTakeoverPayloadData {
  success: boolean
  resumed: boolean
  error: string | null
  session: SessionData | null
}

export interface EndSessionTerminalTakeoverMutation {
  endSessionTerminalTakeover: EndSessionTerminalTakeoverPayloadData;
}

/** 只读终端流（contracts/agent-session.graphql SessionTerminal；输出为 base64 字节） */
export type SessionTerminalStatusValue = 'RUNNING' | 'EXITED'

export type SessionTerminalCancelStateValue = 'NONE' | 'PENDING' | 'ACCEPTED' | 'FAILED'

export type SessionTerminalCancelErrorCodeValue =
  | 'TERMINAL_NOT_FOUND'
  | 'TERMINAL_ALREADY_EXITED'
  | 'TERMINAL_NOT_CANCELLABLE'
  | 'TERMINAL_CANCEL_REJECTED'
  | 'CANCEL_TIMEOUT'
  | 'CONTROLLER_UNAVAILABLE'

export interface SessionTerminalData {
  id: string
  sessionId: string
  terminalId: string
  toolCallId: string | null
  command: string | null
  cwd: string | null
  cols: number | null
  rows: number | null
  status: SessionTerminalStatusValue
  exitCode: number | null
  signal: string | null
  cancelState: SessionTerminalCancelStateValue
  cancelable: boolean
  /** 尾部截断后的 base64 输出快照（≤256KiB 原始字节） */
  output: string
  outputTruncated: boolean
  outputBytes: number
  /** 已持久化输出序号水位（SSE 续流衔接） */
  seq: number
  createdAt: string
  updatedAt: string
}

export interface CancelSessionTerminalPayloadData {
  success: boolean
  errorCode: SessionTerminalCancelErrorCodeValue | null
  message: string | null
  terminal: SessionTerminalData | null
}

export interface GetSessionTerminalsQuery {
  sessionTerminals: SessionTerminalData[]
}

export interface CancelSessionTerminalMutation {
  cancelSessionTerminal: CancelSessionTerminalPayloadData
}

export type SessionPlanTypeValue = 'ITEMS' | 'MARKDOWN' | 'UNKNOWN'

export interface SessionPlanEntryData {
  content: string
  priority: string
  status: string
}

/** 多计划独立存储读模型（contracts/agent-session.graphql SessionPlan） */
export interface SessionPlanData {
  planId: string
  planType: SessionPlanTypeValue
  entries: SessionPlanEntryData[]
  content?: string | null
  path?: string | null
  updatedAt: string
}

export interface AcpMessageData {
  id: string
  sessionId: string
  direction: string
  type: string
  content: string
  metadata: string | null
  /** 归属子会话 id；null = 主会话流 */
  subagentId?: string | null
  /** 归属节点层级路径（根→自身）；主会话流为 [] */
  subagentPath?: string[]
  /** 该 input 消息执行前创建的轮次快照 id（其余消息为 null） */
  checkpointId?: string | null
  /** 已被「回滚代码与对话」标记折叠 */
  reverted?: boolean
  createdAt: string
}

/** 原生 Subagent 子会话状态快照（三态；失败/取消由 stopReason 派生） */
export type SubagentState = 'running' | 'requires_action' | 'idle'

export interface SubagentNodeData {
  id: string
  sessionId: string
  /** ACP 子会话 id */
  subagentId: string
  /** null = 主会话直接子节点 */
  parentSubagentId: string | null
  /** 根→自身 subagentId 链（含自身） */
  path: string[]
  title: string | null
  description: string | null
  /** 快照，可空（占位节点） */
  state: SubagentState | null
  stopReason: string | null
  cancelSupported: boolean
  /** 父会话流锚点，可空 */
  toolCallId: string | null
  startedAt: string
  endedAt: string | null
  updatedAt: string
}

export interface AcpCapabilityData {
  type: string
  available: boolean
  version: string | null
  checkedAt: string | null
  protocolMode: HarnessProtocolModeValue;
  displayName: string;
  tuiAttachAvailable: boolean;
}

export interface RefreshAcpCapabilitiesMutation {
  refreshAcpCapabilities: AcpCapabilityData[]
}

export interface GetControllerKeysQuery {
  controllerKeys: ControllerKeyData[]
}

export interface GetControllersQuery {
  controllers: ControllerData[]
}

export interface GetWorkingDirectoriesQuery {
  workingDirectories: WorkingDirectoryData[]
}

export interface GetVisibleWorkingDirectoriesQuery {
  visibleWorkingDirectories: WorkingDirectoryData[]
}

export interface GetProvidersQuery {
  providers: ProviderData[]
}

export interface GetModelsQuery {
  models: ModelData[]
}

/** 供应商上游模型清单条目（providerModelOptions） */
export interface ProviderModelOptionData {
  name: string
  /** 上游尽力提供的上下文长度（token）；取不到为 null */
  contextLength: number | null
}

export interface GetProviderModelOptionsQuery {
  providerModelOptions: ProviderModelOptionData[]
}

export interface GetSessionsQuery {
  sessions: SessionData[]
}

/** 新建会话表单能力门控探测（仅能力快照最小字段） */
export interface GetSessionCapabilitySnapshotsQuery {
  sessions: Array<{
    id: string
    controllerId: string
    acpServerType: string
    updatedAt: string
    features?: SessionData['features']
    agentCapabilities?: SessionData['agentCapabilities']
  }>
}

/** 归档会话（展开侧边栏「已归档」时按需拉取；不进入首页轮询） */
export interface GetArchivedSessionsQuery {
  sessions: SessionData[]
}

export interface GetSessionQuery {
  session: SessionData | null
}

export interface GetSessionMessagesQuery {
  sessionMessages: AcpMessageData[]
}

export interface GetSessionSubagentsQuery {
  sessionSubagents: SubagentNodeData[]
}

export interface GetAcpCapabilitiesQuery {
  acpCapabilities: AcpCapabilityData[]
}

export interface AcpModeOptionData {
  id: string
  name: string
  description: string | null
}

export interface AcpModelOptionData {
  id: string
  name: string
  provider: string | null
}

export interface AcpServerOptionsData {
  modes: AcpModeOptionData[]
  models: AcpModelOptionData[]
  currentModeId: string | null
  currentModelId: string | null
  probedAt: string | null
}

export interface GetAcpServerOptionsQuery {
  acpServerOptions: AcpServerOptionsData
}

export interface RefreshAcpServerOptionsMutation {
  refreshAcpServerOptions: AcpServerOptionsData
}

export interface CloudHostQuery {
  cloudHost: CloudHostData | null
}

export interface SetControllerDefaultMcpMutation {
  setControllerDefaultMcp: ControllerData
}

export interface CreateControllerKeyMutation {
  createControllerKey: {
    key: ControllerKeyData
    rawKey: string
  }
}

export interface RegenerateControllerKeyMutation {
  regenerateControllerKey: {
    key: ControllerKeyData
    rawKey: string
  }
}

export interface CreateWorkingDirectoryMutation {
  createWorkingDirectory: WorkingDirectoryData
}

export interface ToggleWorkingDirectoryMutation {
  toggleWorkingDirectory: WorkingDirectoryData
}

export interface CreateSessionMutation {
  createSession: {
    session: SessionData
  }
}

export interface ForkSessionMutation {
  forkSession: {
    session: SessionData
  }
}

/** 交接上下文策略（contracts HandoffContextStrategy） */
export type HandoffContextStrategy = 'SUMMARY' | 'RECENT_TURNS' | 'HYBRID'

/** 跨 Harness 会话接力入参（contracts HandoffSessionInput） */
export interface HandoffSessionInputData {
  sourceSessionId: string
  targetAcpServerType: string
  targetModeId?: string | null
  targetModelId?: string | null
  strategy?: HandoffContextStrategy
  recentTurnsCount?: number
  includeGitDiff?: boolean
  customNote?: string | null
}

export interface HandoffSessionMutation {
  handoffSession: {
    session: SessionData
  }
}

export interface UpdateSessionTitleMutation {
  updateSessionTitle: {
    session: SessionData
    syncedToAgent: boolean
  }
}

export interface SendSessionMessageMutation {
  sendSessionMessage: AcpMessageData
}

/** 回滚到指定轮次快照（contracts/agent-session.graphql RevertCheckpointPayload） */
export interface RevertSessionToCheckpointMutation {
  revertSessionToCheckpoint: {
    success: boolean
    preRevertCheckpointId: string | null
    restoredPromptText: string | null
    error: string | null
  }
}

/** 撤销回滚（仅 CODE_ONLY 的 pre-revert 保护快照） */
export interface UndoCheckpointRevertMutation {
  undoCheckpointRevert: boolean
}

export interface ResumeSessionMutation {
  resumeSession: {
    success: boolean
    status: string
    error: string | null
  }
}

export interface HistorySessionInfoData {
  sessionId: string
  title: string | null
  cwd: string
  updatedAt: string | null
}

export interface ImportSessionResultData {
  sessionId: string
  acpSessionId: string
  title: string | null
  success: boolean
  error: string | null
  messageCount: number
}

export interface ListHistorySessionsQuery {
  listHistorySessions: {
    sessions: HistorySessionInfoData[]
    nextCursor: string | null
  }
}

export interface ImportHistorySessionsMutation {
  importHistorySessions: ImportSessionResultData[]
}

export interface SetSessionConfigOptionMutation {
  setSessionConfigOption: boolean
}

export interface DeleteHistorySessionMutation {
  deleteHistorySession: {
    success: boolean
    syncedToAgent: boolean
    error: string | null
  }
}

export interface GetWorkingDirectoriesQuery {
  workingDirectories: WorkingDirectoryData[]
}

export interface CreateWorkingDirectoryMutation {
  createWorkingDirectory: WorkingDirectoryData
}

export interface ToggleWorkingDirectoryMutation {
  toggleWorkingDirectory: WorkingDirectoryData
}

export interface SetWorkingDirectoryDefaultBranchMutation {
  setWorkingDirectoryDefaultBranch: WorkingDirectoryData
}

export interface DetectGitRepoQuery {
  detectGitRepo: GitRepoInfoData
}

export interface CreateFolderMutation {
  createFolder: {
    name: string
    path: string
  } | null
}

export interface GatewayData {
  id: string
  controllerId: string
  name: string
  port: number
  status: string
  createdAt: string
  /** 服务端派生的完整外网访问地址（旧缓存/降级可能缺失） */
  endpoint?: string | null
}

export interface GatewayListData {
  gateways: GatewayData[]
  total: number
  limit: number
}

export interface GetGatewaysQuery {
  gateways: GatewayListData
}

export interface CreateGatewayMutation {
  createGateway: GatewayData
}

export interface GatewayPreviewTokenData {
  token: string
  previewNonce: string
  basePath: string
  endpoint: string
  expiresAt: string
}

export interface CreateGatewayPreviewTokenVariables {
  sessionId?: string | null
  controllerId: string
  gatewayName: string
}

export interface CreateGatewayPreviewTokenMutation {
  createGatewayPreviewToken: GatewayPreviewTokenData
}

export interface DeleteGatewayMutation {
  deleteGateway: boolean
}

export interface PermissionOptionData {
  optionId: string
  name: string
  kind: string
}

export interface PermissionToolCallData {
  toolCallId: string
  title?: string
  kind?: string
  rawInput?: Record<string, unknown>
  locations?: Array<{ path: string; line?: number }>
}

export interface PermissionRequestDataFields {
  requestId: string
  sessionId: string
  toolCallId: string
  toolCall?: PermissionToolCallData
  options: PermissionOptionData[]
}

export type ElicitationAction = 'accept' | 'decline' | 'cancel'

export interface ElicitationSchemaOneOfOption {
  const: unknown
  title?: string
  description?: string
}

export interface ElicitationSchemaProperty {
  type?: string
  title?: string
  description?: string
  enum?: unknown[]
  oneOf?: ElicitationSchemaOneOfOption[]
  format?: string
  minLength?: number
  maxLength?: number
  minimum?: number
  maximum?: number
  default?: unknown
  items?: {
    enum?: unknown[]
    oneOf?: ElicitationSchemaOneOfOption[]
    anyOf?: ElicitationSchemaOneOfOption[]
  }
}

export interface ElicitationRequestedSchema {
  type: 'object'
  title?: string
  description?: string
  properties?: Record<string, ElicitationSchemaProperty>
  required?: string[]
}

export interface ElicitationRequestDataFields {
  requestId: string
  sessionId: string
  toolCallId?: string | null
  mode: 'form' | 'url'
  message: string
  requestedSchema?: ElicitationRequestedSchema | null
  elicitationId?: string | null
  url?: string | null
}

/** Kimi Code（Harness）登录引导数据（contracts/agent-session.graphql） */
export interface HarnessLoginRequestDataFields {
  requestId: string
  controllerId: string
  serverType: string
  /** 触发登录检查的来源：probe-options / acp:start / acp:resume / settings（settings 源不建待办） */
  trigger: string
  /** `kimi login` stdio 原文登录链接（http(s)） */
  url: string
  /** `kimi login` stdio 原文设备码 */
  userCode: string
  expiresAt: string
}

/** 登录引导弹窗动作（本期仅取消） */
export type HarnessLoginAction = 'cancel'

export interface RespondHarnessLoginMutation {
  respondHarnessLogin: boolean
}

/** 会话交互卡片（contracts/agent-session.graphql —— SessionInteraction） */
export type SessionInteractionKind = 'ELICITATION' | 'PERMISSION'
export type SessionInteractionStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'FAILED'

export interface SessionInteractionEventData {
  state: SessionInteractionStatus
  at: string
  actor: string
  detail: string | null
}

export interface SessionInteractionResponseData {
  action?: string | null
  outcome?: string | null
  optionId?: string | null
  values?: Record<string, unknown> | null
}

export interface SessionInteractionData {
  id: string
  sessionId: string
  interactionId: string
  kind: SessionInteractionKind
  status: SessionInteractionStatus
  mode: 'form' | 'url' | null
  message: string | null
  requestedSchema: ElicitationRequestedSchema | null
  url: string | null
  elicitationId: string | null
  toolCallId: string | null
  /** 归属子会话 id；null = 主会话/不可归属 */
  subagentId?: string | null
  toolCall: PermissionToolCallData | null
  options: PermissionOptionData[] | null
  response: SessionInteractionResponseData | null
  expiresAt: string | null
  createdAt: string
  respondedAt: string | null
  resolvedAt: string | null
  history: SessionInteractionEventData[]
}

export interface GetSessionInteractionsQuery {
  sessionInteractions: SessionInteractionData[]
}

export interface SessionInteractionEventPayload {
  sessionId: string
  interactionId: string
  kind: SessionInteractionKind
  status: SessionInteractionStatus
}

export interface TodoItemData {
  id: string
  type: string
  priority: string
  title: string
  description: string | null
  isRead: boolean
  data: PermissionRequestDataFields | null
  elicitationData?: ElicitationRequestDataFields | null
  /** type=harness_login_request 时存在 */
  harnessLoginData?: HarnessLoginRequestDataFields | null
  /** type=cli_attention_request 时存在 */
  cliAttentionData?: {
    sessionId: string
    attentionSeq: number
    message: string
  } | null
  resolution?: ElicitationResolution | null
  resolvedAt?: string | null
  expiresAt?: string | null
  createdAt: string
}

export type ElicitationResolution = 'accepted' | 'declined' | 'cancelled' | 'expired' | 'failed'

export interface GetTodoListQuery {
  getTodoList: TodoItemData[]
}

export interface GetUnreadTodoCountQuery {
  getUnreadTodoCount: number
}

export interface RespondPermissionMutation {
  respondPermission: boolean
}

export interface RespondElicitationMutation {
  respondElicitation: boolean
}

export interface MarkTodoReadMutation {
  markTodoRead: boolean
}

export interface MarkAllTodoReadMutation {
  markAllTodoRead: boolean
}

export interface UpdatePermissionTimeoutMutation {
  updatePermissionTimeout: boolean
}

export interface UpdateGlobalPermissionTimeoutMutation {
  updateGlobalPermissionTimeout: boolean
}

export interface GitHubRepoPermissionsData {
  read: boolean
  write: boolean
}

export interface GitHubRepoData {
  id: string
  repoId: number
  repoName: string
  fullName: string
  private: boolean
  permissions: GitHubRepoPermissionsData
}

export interface GitHubInstallationData {
  id: string
  installationId: number
  managementUrl: string
  repos?: GitHubRepoData[] | null
  createdAt: string
}

export interface GitHubAccountData {
  id: string
  githubUserId: number
  githubLogin: string
  githubAvatarUrl?: string | null
  installations?: GitHubInstallationData[] | null
  /** 所属租户工作区；读口径=当前∪全局（多租户二期） */
  workspaceId?: string | null
  createdAt: string
}

export interface GitHubAppUrlData {
  url: string
  state: string
}

export interface GetGithubAccountsQuery {
  githubAccounts: GitHubAccountData[]
}

export interface GetGithubAppUrlQuery {
  githubAppUrl: GitHubAppUrlData
}

export interface UnbindGitHubAccountMutation {
  unbindGitHubAccount: boolean
}

/** 提交人类型：仅自定义 / 未设置（GITHUB_ACCOUNT 已移除） */
export type CommitterType = 'CUSTOM' | 'UNSET'

/** 成员级提交人设置（对云容器与本地 Worktree 生效；本地非 Worktree 提交仍由本机 git 配置决定；成员独立、无共享/继承） */
export interface CommitSettings {
  committerType: CommitterType
  /** committerType = CUSTOM 时为自定义用户名/邮箱，其余为 null */
  customName: string | null
  customEmail: string | null
  /** 与 bot 共同提交：仅 CUSTOM 时可为 true；UNSET 恒 false */
  commitWithBot: boolean
}

export interface CommitSettingsInput {
  committerType: CommitterType
  customName?: string | null
  customEmail?: string | null
  /** 缺省 false；UNSET 时服务端归一 false */
  commitWithBot?: boolean
}

/** 「导入Github帐号信息」弹窗条目（Query.personalGithubAccounts） */
export interface PersonalGithubAccount {
  id: string
  githubUserId: number
  githubLogin: string
  githubAvatarUrl?: string | null
}

export interface GetPersonalGithubAccountsQuery {
  personalGithubAccounts: PersonalGithubAccount[]
}

export interface GetCommitSettingsQuery {
  commitSettings: CommitSettings
}

export interface UpdateCommitSettingsMutation {
  updateCommitSettings: CommitSettings
}

export interface RefreshGitHubInstallationsMutation {
  refreshGitHubInstallations: GitHubAccountData
}

export interface WorkingDirectoryWorktreeSessionData {
  id: string
  title: string | null
  status: string
  worktreePath: string | null
  protocolMode?: HarnessProtocolModeValue
  cliAttentionActive?: boolean
  cliAttentionMessage?: string | null
}

export interface WorkingDirectoryWorktreeData {
  path: string
  branch: string | null
  sessionCount: number
  sessions: WorkingDirectoryWorktreeSessionData[]
}

export interface GetWorkingDirectoryWorktreesQuery {
  workingDirectoryWorktrees: WorkingDirectoryWorktreeData[]
}

export interface WorktreeDeleteFailureData {
  sessionId: string
  error: string
}

export interface DeleteWorktreeResultData {
  success: boolean
  closedSessionIds: string[]
  failures: WorktreeDeleteFailureData[]
  error: string | null
}

export interface DeleteWorktreeMutation {
  deleteWorktree: DeleteWorktreeResultData
}

export interface RegenerateControllerKeyMutation {
  regenerateControllerKey: {
    key: ControllerKeyData
    rawKey: string
  }
}

// ---------- 首页聚合查询（HOME_OVERVIEW，对齐 contracts/home.graphql） ----------

export interface HomeOverviewControllerData extends ControllerData {
  /** 嵌套惰性字段：纯 DB 查询，不随控制器在线状态降级；失败为空列表 */
  gateways: GatewayListData
}

export interface HomeOverviewWorkingDirectoryData extends WorkingDirectoryData {
  /** 嵌套惰性字段：经 Redis relay 扇出，离线或失败/超时为空列表 */
  worktrees: WorkingDirectoryWorktreeData[]
}

export interface HomeOverviewData {
  controllers: HomeOverviewControllerData[]
  /** 未归档活跃会话（服务端已按未归档过滤，D12） */
  sessions: SessionData[]
  sessionTotalCount: number
  /** Needs You 待处理总数（与 needsYouInbox.totalCount 同口径；单分支失败降级 0） */
  needsYouCount: number
  workingDirectories: HomeOverviewWorkingDirectoryData[]
  workflowInstances: WorkflowInstanceSummaryData[]
  todos: TodoItemData[]
  unreadTodoCount: number
  /** Review 列表（PENDING 在前、终态 resolvedAt 倒序、上限 20） */
  sessionReviews: SessionReviewSummaryData[]
  /** 已配置工作流（随 15s 轮询刷新） */
  configuredWorkflows: ConfiguredWorkflowData[]
  /** 工作流模板（随 15s 轮询刷新） */
  workflowTemplates: WorkflowTemplateData[]
  /** 工作区上下文（原 GetWorkspaceContext 组合查询，随 15s 轮询刷新） */
  workspaceContext: WorkspaceContextData
}

/** 工作区上下文包络（homeOverview.workspaceContext） */
export interface WorkspaceContextData {
  myWorkspaces: WorkspaceData[]
  myTenants: TenantMembershipData[]
}

/** Review 摘要（HOME_OVERVIEW.sessionReviews / GET_SESSION_REVIEW 共用） */
export interface SessionReviewSummaryData {
  id: string
  sessionId: string
  /** 所属会话标题（HomeOverview 聚合补齐；B3） */
  sessionTitle?: string | null
  files: string[]
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'COMMENTED' | 'CANCELLED'
  fileReviews: unknown
  comment: string | null
  cancelReason: string | null
  createdAt: string
  resolvedAt: string | null
}

export interface HomeOverviewQuery {
  homeOverview: HomeOverviewData
}

// ---------- 设置页聚合（contracts/settings.graphql） ----------

/** MCP 服务（SETTINGS_OVERVIEW.mcpServers） */
export interface McpServerData {
  id: string
  name: string
  transport: string
  source: 'proxy' | 'manual' | 'platform'
  enabled: boolean
  /** 派生字段：true = 服务端按会话类型自动注入，用户不可手动勾选（#615） */
  systemAutoInjected: boolean
  command: string | null
  url: string | null
  hostname: string | null
  status: 'active' | 'offline' | 'disabled'
  tools: Array<{ name: string; description: string | null }>
  toolsSyncedAt?: string | null
  lastHeartbeatAt: string | null
  createdAt: string
  updatedAt: string
}

/** 设置页单次聚合返回（14 个只读分支） */
// ---------- 个人访问令牌（contracts/pat.graphql） ----------

/** 令牌作用域（细粒度授权单位；产品面收敛为「查看 / 调度」两档预设） */
export type PatScope =
  | 'SESSIONS_READ'
  | 'SESSIONS_WRITE'
  | 'WORKFLOWS_READ'
  | 'WORKFLOWS_TRIGGER'
  | 'WORKGROUPS_DISPATCH'

/** 令牌状态（派生：REVOKED > EXPIRED > ACTIVE） */
export type PatStatus = 'ACTIVE' | 'EXPIRED' | 'REVOKED'

/** 个人访问令牌（出参永不包含令牌原文，仅 tokenPrefix 前缀预览） */
export interface PersonalAccessTokenData {
  id: string
  name: string
  tokenPrefix: string
  workspaceIds: string[]
  scopes: PatScope[]
  status: PatStatus
  expiresAt: string
  revokedAt: string | null
  lastUsedAt: string | null
  createdAt: string
}

export interface CreatePersonalAccessTokenInputData {
  name: string
  workspaceIds: string[]
  scopes: PatScope[]
  expiresAt: string
}

/** 创建成功响应：rawToken 仅此一次返回 */
export interface CreatePersonalAccessTokenPayloadData {
  token: PersonalAccessTokenData
  rawToken: string
}

export interface CreatePersonalAccessTokenMutation {
  createPersonalAccessToken: CreatePersonalAccessTokenPayloadData
}

export interface RevokePersonalAccessTokenMutation {
  revokePersonalAccessToken: PersonalAccessTokenData
}

export interface SettingsOverviewData {
  commitSettings: CommitSettings
  providers: ProviderData[]
  models: ModelData[]
  controllerKeys: ControllerKeyData[]
  mcpServers: McpServerData[]
  valutEntries: ValutNamespaceGroupData[]
  customMcpServers: CustomMcpServerData[]
  customTools: CustomToolData[]
  githubAccounts: GitHubAccountData[]
  githubAppUrl: GitHubAppUrlData
  myExternalLogins: ExternalLoginInfoData[]
  authProviders: AuthProviderOptionData[]
  cloudStorageCapabilities: CloudStorageCapabilitiesData
  cloudStorages: CloudStorageData[]
  /** 第 15 分支：Harness 登录态（无候选/探测失败为 UNKNOWN） */
  harnessLoginStatus: HarnessLoginStatusValue
  /** 第 16 分支：个人访问令牌（分支失败 degrade 为空数组） */
  personalAccessTokens: PersonalAccessTokenData[]
}

/** Harness（Agent 工具）登录态（contracts/settings.graphql） */
export type HarnessLoginStatusValue = 'LOGGED_IN' | 'LOGGED_OUT' | 'UNKNOWN'

export interface StartHarnessLoginPayloadData {
  requestId: string
  dispatched: boolean
}

export interface StartHarnessLoginMutation {
  startHarnessLogin: StartHarnessLoginPayloadData
}

export interface LogoutHarnessPayloadData {
  requestId: string
  success: boolean
}

export interface LogoutHarnessMutation {
  logoutHarness: LogoutHarnessPayloadData
}

export interface HarnessLoginStatusQuery {
  harnessLoginStatus: HarnessLoginStatusValue
}

export interface SettingsOverviewQuery {
  settingsOverview: SettingsOverviewData
}

// ---------- 我的费用（contracts/billing.graphql） ----------

export type BillingRollupGranularity = 'minute' | 'hour' | 'day'

export interface MyBillingAccountData {
  id: string
  ownerType: 'front_user' | 'admin_user' | 'tenant'
  ownerId: string
  ownerName: string
  cashBalance: number
  giftBalance: number
  creditLimit: number
  frozenAmount: number
  availableBalance: number
  status: string
  insufficientSince: string | null
  ledgerCount: number
  createdAt: string
  updatedAt: string
}

export interface MyInvoiceItemData {
  productId: string
  quantity: number
  unitPrice: number
  amount: number
  meteringRef: string | null
  segment?: string | null
}

export interface MyBillingInvoiceData {
  id: string
  accountId: string
  seq: number
  type: 'charge' | 'recharge' | 'adjust'
  category: 'container' | 'model' | 'manual' | 'storage'
  amount: number
  balanceAfter: number
  refType: string | null
  refId: string | null
  description: string
  items: MyInvoiceItemData[]
  receiptId: string | null
  createdAt: string
}

export interface MyBillingReceiptData {
  id: string
  receiptNo: string
  invoiceId: string
  accountId: string
  amount: number
  balanceAfter: number
  issuedAt: string
}

export interface MyBillingRollupData {
  bucketStart: string
  chargeTotal: number
  rechargeTotal: number
  chargeCount: number
}

export interface MyBillingApiKeyData {
  id: string
  name: string
  keyPrefix: string
  status: string
  lastUsedAt: string | null
  createdAt: string
}

export interface GetMyBillingAccountQuery {
  myBillingAccount: MyBillingAccountData
}

export interface GetMyBillingInvoicesQuery {
  myBillingInvoices: MyBillingInvoiceData[]
}

export interface GetMyBillingReceiptsQuery {
  myBillingReceipts: MyBillingReceiptData[]
}

export interface GetMyBillingReceiptQuery {
  myBillingReceipt: MyBillingReceiptData | null
}

export interface GetMyBillingRollupsQuery {
  myBillingRollups: MyBillingRollupData[]
}

export interface GetMyBillingApiKeysQuery {
  myBillingApiKeys: MyBillingApiKeyData[]
}

export interface MyBillingApiCallData {
  id: string
  requestId: string
  modelId: string
  modelName: string
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  cost: number
  status: string
  estimated: boolean
  invoiceSeq: number | null
  startedAt: string
  finishedAt: string | null
}

export interface GetMyBillingApiCallsQuery {
  myBillingApiCalls: MyBillingApiCallData[]
}

/** 云容器 GitHub Issues 联动配置（对齐 contracts/cloud-host.graphql） */
export interface CloudHostIssuesLinkageData {
  id: string
  controllerId: string
  /** 本地控制器绑定的工作目录；云容器为 null */
  workingDirectoryId: string | null
  configuredWorkflowId: string
  configuredWorkflowName: string
  labelName: string
  repoFullNames: string[]
  createdAt: string
  updatedAt: string
}

export interface CloudHostIssuesLinkagesQuery {
  cloudHostIssuesLinkages: CloudHostIssuesLinkageData[]
}

export interface CloudHostIssuesLinkageInput {
  controllerId: string
  /** 本地控制器必填（属于该控制器）；云容器忽略 */
  workingDirectoryId?: string | null
  configuredWorkflowId: string
  labelName: string
  repoFullNames: string[]
}

export interface CreateCloudHostIssuesLinkageMutation {
  createCloudHostIssuesLinkage: CloudHostIssuesLinkageData
}

export interface UpdateCloudHostIssuesLinkageMutation {
  updateCloudHostIssuesLinkage: CloudHostIssuesLinkageData
}

export interface DeleteCloudHostIssuesLinkageMutation {
  deleteCloudHostIssuesLinkage: boolean
}

export interface CleanupCloudHostIssuesLabelsResultData {
  deleted: string[]
  failed: string[]
}

export interface CleanupCloudHostIssuesLabelsMutation {
  cleanupCloudHostIssuesLabels: CleanupCloudHostIssuesLabelsResultData
}

// ---------- MCP+Valut 功能迭代：Valut / 自定义 MCP（contracts/valut.graphql、contracts/custom-mcp.graphql） ----------

/** 契约枚举 `CustomMcpAuthType` */
export type CustomMcpAuthType = 'none' | 'bearer'

/** `ValutRef`：哪些数据在引用该条目（可多条） */
export interface ValutRefData {
  feature: string
  refId: string
  refLabel: string | null
  createdAt: string
}

/**
 * `ValutEntry`——**无 value 字段**（契约安全红线：明文不出服务端，任何选择集均不含值）。
 */
export interface ValutEntryData {
  id: string
  namespace: string
  namespaceDisplayName: string
  key: string
  editable: boolean
  deletable: boolean
  refs: ValutRefData[]
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface ValutNamespaceData {
  /** manual | service-{feature} */
  name: string
  displayName: string
  /** true=服务托管（service-*），用户不可直接新增 */
  managed: boolean
}

export interface ValutNamespaceGroupData {
  namespace: ValutNamespaceData
  entries: ValutEntryData[]
}

export interface GetValutEntriesQuery {
  valutEntries: ValutNamespaceGroupData[]
}

export interface GetValutManualOptionsQuery {
  valutManualOptions: ValutEntryData[]
}

export interface CreateValutEntryInput {
  key: string
  value: string
}

export interface CreateValutEntryMutation {
  createValutEntry: ValutEntryData
}

export interface UpdateValutEntryMutation {
  updateValutEntry: ValutEntryData
}

export interface DeleteValutEntryMutation {
  deleteValutEntry: boolean
}

/** `CustomMcpHeader`：同名 header 允许多值 */
export interface CustomMcpHeaderData {
  key: string
  values: string[]
}

export interface CustomMcpServerData {
  id: string
  name: string
  description: string | null
  /** http(s) URL（仅地址本身；调用由平台代理转发完成） */
  endpoint: string
  authType: CustomMcpAuthType
  customHeaders: CustomMcpHeaderData[]
  /** bearer 时对应的 Valut 条目（自建或引用） */
  bearerEntryId: string | null
  /** true=自建（service-mcp-bearer-tokens，可就地更新）；false=引用 manual（穿透编辑） */
  bearerEntryManaged: boolean | null
  workspaceId: string
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface GetCustomMcpServersQuery {
  customMcpServers: CustomMcpServerData[]
}

export interface CustomMcpHeaderInput {
  key: string
  values: string[]
}

export interface CustomMcpAuthInput {
  type: CustomMcpAuthType
  /** type=bearer 且新建/就地重填：token 明文（仅入参，永不回显） */
  newToken?: string | null
  /** type=bearer 且引用：仅 manual 条目 */
  existingEntryId?: string | null
}

export interface CreateCustomMcpServerInput {
  name: string
  description?: string | null
  endpoint: string
  auth: CustomMcpAuthInput
  customHeaders?: CustomMcpHeaderInput[] | null
}

export interface UpdateCustomMcpServerInput {
  name?: string
  description?: string | null
  endpoint?: string
  /** 省略=不动；bearer+newToken=更新自建值；bearer+existingEntryId=改挂 manual 引用 */
  auth?: CustomMcpAuthInput | null
  customHeaders?: CustomMcpHeaderInput[] | null
}

export interface CreateCustomMcpServerMutation {
  createCustomMcpServer: CustomMcpServerData
}

export interface UpdateCustomMcpServerMutation {
  updateCustomMcpServer: CustomMcpServerData
}

export interface DeleteCustomMcpServerMutation {
  deleteCustomMcpServer: boolean
}

// ---------- 外部身份绑定（#510，contracts/auth.graphql） ----------

export interface ExternalLoginInfoData {
  id: string
  providerId: string
  providerType: 'oidc' | 'github_oauth'
  providerDisplayName: string
  providerEnabled: boolean
  externalUsername: string
  displayName?: string | null
  createdAt: string
  lastLoginAt?: string | null
}

export interface PendingExternalLoginInfoData {
  providerDisplayName: string
  externalUsername: string
}

export interface AuthProviderOptionData {
  id: string
  type: 'oidc' | 'github_oauth'
  displayName: string
}

export interface GetMyExternalLoginsQuery {
  myExternalLogins: ExternalLoginInfoData[]
}

export interface GetPendingExternalLoginInfoQuery {
  pendingExternalLoginInfo: PendingExternalLoginInfoData | null
}

export interface GetAuthProvidersQuery {
  authProviders: AuthProviderOptionData[]
}

export interface BindExternalLoginWithPasswordMutation {
  bindExternalLoginWithPassword: {
    token: string
    user: {
      id: string
      name: string
      tenant?: {
        id: string
        name: string
        type: 'personal' | 'team'
        memberCount: number
      } | null
    }
  }
}

export interface ProvisionExternalLoginMutation {
  provisionExternalLogin: BindExternalLoginWithPasswordMutation['bindExternalLoginWithPassword']
}

export interface CreateFrontBindTicketMutation {
  createFrontBindTicket: string
}

export interface UnbindExternalLoginMutation {
  unbindExternalLogin: boolean
}

// ---------- 统一通知（contracts/notification.graphql） ----------

export type NotificationCategoryValue =
  | 'PERMISSION_REQUEST'
  | 'ELICITATION_REQUEST'
  | 'HARNESS_LOGIN_REQUEST'
  | 'WORKFLOW_INTERVENTION'
  | 'WORKGROUP_INTERVENTION'
  | 'SESSION_COMPLETED'
  | 'SESSION_FAILED'
  | 'SESSION_DISCONNECTED'
  | 'SESSION_REVIEW_REQUESTED'
  | 'AUTOMATION_FAILED'
  | 'CLI_ATTENTION_REQUEST'

export type SuppressionModeValue = 'OFF' | 'DELAY' | 'SUPPRESS'

export type WebhookScopeValue = 'USER' | 'WORKSPACE'

export type WebhookDeliveryStatusValue =
  | 'PENDING'
  | 'DELIVERED'
  | 'FAILED'
  | 'SKIPPED'
  | 'DEAD_LETTER'

export interface NotificationCategorySettingData {
  category: NotificationCategoryValue
  enabled: boolean
}

export interface QuietHoursData {
  enabled: boolean
  startTime: string
  endTime: string
  timezone: string
}

export interface WebActiveSuppressionData {
  mode: SuppressionModeValue
  delaySeconds: number
}

export interface NotificationPreferencesData {
  categories: NotificationCategorySettingData[]
  quietHours: QuietHoursData
  webActiveSuppression: WebActiveSuppressionData
}

export interface PushSubscriptionInfoData {
  id: string
  userAgent: string | null
  createdAt: string
  lastUsedAt: string | null
}

export interface PushStatusData {
  enabled: boolean
  vapidPublicKey: string | null
  subscriptions: PushSubscriptionInfoData[]
}

export interface WebhookEndpointData {
  id: string
  scope: WebhookScopeValue
  name: string
  url: string
  eventCategories: NotificationCategoryValue[]
  enabled: boolean
  createdAt: string
  lastDeliveryAt: string | null
  lastDeliveryStatus: WebhookDeliveryStatusValue | null
  secretSet: boolean
}

export interface NotificationSettingsData {
  preferences: NotificationPreferencesData
  push: PushStatusData
  webhooks: WebhookEndpointData[]
}

export interface NotificationSettingsQuery {
  notificationSettings: NotificationSettingsData
}

export interface RegisterPushSubscriptionMutation {
  registerPushSubscription: PushSubscriptionInfoData
}

export interface UnregisterPushSubscriptionMutation {
  unregisterPushSubscription: boolean
}

export interface TestPushNotificationMutation {
  testPushNotification: boolean
}

export interface UpdateNotificationPreferencesMutation {
  updateNotificationPreferences: NotificationPreferencesData
}

export interface TouchNotificationActivityMutation {
  touchNotificationActivity: boolean
}

export interface CreateWebhookEndpointMutation {
  createWebhookEndpoint: WebhookEndpointData
}

export interface UpdateWebhookEndpointMutation {
  updateWebhookEndpoint: WebhookEndpointData
}

export interface DeleteWebhookEndpointMutation {
  deleteWebhookEndpoint: boolean
}

export interface WebhookTestResultData {
  success: boolean
  statusCode: number | null
  error: string | null
  durationMs: number
}

export interface TestWebhookEndpointMutation {
  testWebhookEndpoint: WebhookTestResultData
}

export interface NotificationCategorySettingInputData {
  category: NotificationCategoryValue
  enabled: boolean
}

export interface NotificationPreferencesInputData {
  categories: NotificationCategorySettingInputData[]
  quietHours: QuietHoursData
  webActiveSuppression: WebActiveSuppressionData
}

// ---------- 常驻 Bot（contracts/bot.graphql） ----------

export type SessionRuntimeKindValue = 'ACP_CONTROLLER' | 'HOSTED_TOOL_LOOP'

export type BotScopeValue = 'WORKSPACE' | 'PROJECT'

export type BotRuntimeModeValue = 'HOSTED' | 'CONTROLLER'

export type WorkspaceBotMemoryEventActionValue = 'CREATE' | 'UPDATE' | 'APPEND' | 'REVERT' | 'DISTILL'

export interface BotData {
  id: string
  workspaceId: string
  scope: BotScopeValue
  slug: string
  name: string
  description: string | null
  avatar: string | null
  soulMarkdown: string
  runtimeMode: BotRuntimeModeValue
  controllerId: string | null
  workingDirectoryId: string | null
  controllerName: string | null
  workingDirectoryName: string | null
  controllerOnline: boolean | null
  soulSyncedAt: string | null
  memorySyncedAt: string | null
  defaultHarnessKey: string | null
  defaultModelId: string | null
  defaultModeId: string | null
  enabledToolGroups: string[]
  autoDistillMemory: boolean
  autoWakeCloudHost: boolean
  createdAt: string
  updatedAt: string
}

export interface BotToolGroupMetaData {
  key: string
  label: string
  description: string
  defaultEnabled: boolean
  reserved: boolean
}

export interface WorkspaceBotMemoryData {
  botId: string
  contentMarkdown: string
  version: number
  updatedAt: string
}

export interface WorkspaceBotMemoryEventData {
  id: string
  botId: string
  version: number
  action: WorkspaceBotMemoryEventActionValue
  contentMarkdown: string
  actorName: string
  summary: string | null
  sourceSessionId: string | null
  createdAt: string
}

export interface ProjectBotMemoryData {
  botId: string
  contentMarkdown: string
  sha256: string | null
  syncedAt: string | null
  isOfflineSnapshot: boolean
  notice: string | null
}

export type BotOpenSessionErrorCodeValue =
  | 'CONTROLLER_OFFLINE'
  | 'CLOUD_HOST_WAKE_IN_PROGRESS'
  | 'CLOUD_HOST_WAKE_FAILED'
  | 'CONTROLLER_NOT_FOUND'
  | 'WORKING_DIRECTORY_NOT_FOUND'
  | 'HARNESS_NOT_AVAILABLE'
  | 'WORKSPACE_READ_ONLY'

export interface BotSessionSummaryData {
  id: string
  title: string | null
  status: string
  runtimeKind: SessionRuntimeKindValue
  botId: string | null
  controllerId: string | null
  controllerName: string | null
  acpServerType: string | null
  archived: boolean
  createdAt: string
  updatedAt: string
  endedAt: string | null
}

export interface OpenBotSessionPayloadData {
  session: BotSessionSummaryData | null
  reused: boolean
  errorCode: BotOpenSessionErrorCodeValue | null
  errorMessage: string | null
}

export interface DistillBotMemoryPayloadData {
  proposalId: string | null
  previewOnly: boolean
  applied: boolean
  target: BotScopeValue
  baseVersion: number | null
  proposedContentMarkdown: string | null
  diff: string | null
  notice: string | null
}

export interface CreateBotInputData {
  scope: BotScopeValue
  slug: string
  name: string
  description?: string | null
  avatar?: string | null
  soulMarkdown?: string | null
  runtimeMode?: BotRuntimeModeValue | null
  controllerId?: string | null
  workingDirectoryId?: string | null
  defaultHarnessKey?: string | null
  defaultModelId?: string | null
  defaultModeId?: string | null
  enabledToolGroups?: string[] | null
  autoDistillMemory?: boolean
  autoWakeCloudHost?: boolean
  repoWriteAcknowledged?: boolean
}

export interface UpdateBotInputData {
  name?: string | null
  description?: string | null
  avatar?: string | null
  soulMarkdown?: string | null
  runtimeMode?: BotRuntimeModeValue | null
  controllerId?: string | null
  workingDirectoryId?: string | null
  defaultHarnessKey?: string | null
  defaultModelId?: string | null
  defaultModeId?: string | null
  enabledToolGroups?: string[] | null
  autoDistillMemory?: boolean
  autoWakeCloudHost?: boolean
  repoWriteAcknowledged?: boolean
}

export interface GetBotsQuery {
  bots: BotData[]
}

export interface GetBotQuery {
  bot: BotData | null
}

export interface GetBotModelCandidatesQuery {
  botModelCandidates: ModelData[]
}

export type GetBotModelCandidatesQueryVariables = Record<string, never>

export interface GetBotToolGroupsQuery {
  botToolGroups: BotToolGroupMetaData[]
}

export interface GetWorkspaceBotMemoryQuery {
  workspaceBotMemory: WorkspaceBotMemoryData | null
}

export interface GetWorkspaceBotMemoryEventsQuery {
  workspaceBotMemoryEvents: WorkspaceBotMemoryEventData[]
}

export interface GetProjectBotMemoryQuery {
  projectBotMemory: ProjectBotMemoryData
}

export interface CreateBotMutation {
  createBot: BotData
}

export interface UpdateBotMutation {
  updateBot: BotData
}

export interface DeleteBotMutation {
  deleteBot: boolean
}

export interface OpenBotSessionMutation {
  openBotSession: OpenBotSessionPayloadData
}

export interface UpdateWorkspaceBotMemoryMutation {
  updateWorkspaceBotMemory: WorkspaceBotMemoryData
}

export interface RevertWorkspaceBotMemoryMutation {
  revertWorkspaceBotMemory: WorkspaceBotMemoryData
}

export interface UpdateProjectBotMemoryMutation {
  updateProjectBotMemory: ProjectBotMemoryData
}

export interface DistillBotMemoryMutation {
  distillBotMemory: DistillBotMemoryPayloadData
}


// ---------- 工作台快速跳转与 Needs You（contracts/home.graphql 增量） ----------

export type QuickJumpKind =
  | 'SESSION'
  | 'BOT'
  | 'CONTROLLER'
  | 'WORKING_DIRECTORY'
  | 'WORKFLOW_INSTANCE'
  | 'WORKGROUP'
  | 'KNOWLEDGE_BASE_DOCUMENT'

export interface QuickJumpItemData {
  id: string
  kind: QuickJumpKind
  title: string
  subtitle?: string | null
  route: string
  workspaceId?: string | null
  updatedAt?: string | null
}

export interface QuickJumpResultData {
  items: QuickJumpItemData[]
  truncated: boolean
  partial: boolean
}

export type NeedsYouKind =
  | 'PERMISSION'
  | 'ELICITATION'
  | 'SESSION_REVIEW'
  | 'WORKFLOW_HUMAN_NODE'
  | 'WORKGROUP_STALLED'

export interface NeedsYouPermissionToolCallData {
  toolCallId: string
  title?: string | null
  kind?: string | null
  rawInput?: unknown
  locations?: unknown
}

export interface NeedsYouPermissionOptionData {
  optionId: string
  name: string
  kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always'
}

export interface NeedsYouPermissionPayloadData {
  requestId: string
  toolCall?: NeedsYouPermissionToolCallData | null
  options: NeedsYouPermissionOptionData[]
}

export interface NeedsYouElicitationPayloadData {
  requestId: string
  mode?: string | null
  message?: string | null
  requestedSchema?: ElicitationRequestedSchema | null
  url?: string | null
}

export interface NeedsYouReviewPayloadData {
  reviewId: string
  files: string[]
  summary?: string | null
}

export interface NeedsYouWorkflowHumanNodePayloadData {
  instanceId: string
  nodeId: string
  instanceName: string
  nodeName: string
  nodeDescription?: string | null
  nodeStatus: 'INITIALIZING' | 'READY' | 'QUEUED' | 'RUNNING' | 'DONE' | 'REJECT' | 'REWORK' | 'FAILED' | 'RETRY_FAILED'
  canReject: boolean
  unavailableReason?: string | null
}

export interface NeedsYouWorkgroupStalledPayloadData {
  workgroupId: string
  workgroupName: string
  memberId: string
  memberSlug: string
  memberSubject?: string | null
  statusSubject?: string | null
  statusDescription?: string | null
  lastSessionActivityAt?: string | null
  idleActionAt?: string | null
}

export interface NeedsYouItemData {
  key: string
  kind: NeedsYouKind
  sourceId: string
  title: string
  subtitle?: string | null
  route: string
  createdAt: string
  expiresAt?: string | null
  sessionId?: string | null
  permission?: NeedsYouPermissionPayloadData | null
  elicitation?: NeedsYouElicitationPayloadData | null
  review?: NeedsYouReviewPayloadData | null
  workflowHumanNode?: NeedsYouWorkflowHumanNodePayloadData | null
  workgroupStalled?: NeedsYouWorkgroupStalledPayloadData | null
}

export interface NeedsYouInboxData {
  items: NeedsYouItemData[]
  totalCount: number
  truncated: boolean
  partial: boolean
}

export interface QuickJumpSearchQuery {
  quickJumpSearch: QuickJumpResultData
}

export interface QuickJumpSearchQueryVariables {
  query: string
  limit?: number | null
}

export interface NeedsYouInboxQuery {
  needsYouInbox: NeedsYouInboxData
}

export interface NeedsYouInboxQueryVariables {
  limit?: number | null
}

// ---------- IM 双向交互闭环（contracts/im-integration.graphql） ----------

export type ImPlatform = 'SLACK' | 'FEISHU' | 'QQ' | 'WECHAT' | 'WECOM';

export type ImConnectionMode =
  | 'EVENTS_API'
  | 'SOCKET_MODE'
  | 'WEBHOOK'
  | 'LONG_CONNECTION'
  | 'WEBSOCKET'
  | 'WECOM_WS'
  | 'ILINK_POLLING';

export type ImConnectionStatus =
  | 'DISABLED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'DISCONNECTED'
  | 'ERROR';

export type ImChannelRouteType = 'DM' | 'GROUP' | 'CHANNEL';

export type ImBindingMethod = 'LINK_CODE' | 'OAUTH' | 'QR';

export type ImUserBindingStatus = 'ACTIVE' | 'REVOKED';

export type WechatQrAuthStatus = 'PENDING' | 'SCANNED' | 'CONFIRMED' | 'EXPIRED' | 'FAILED';

export interface ImCallbackEndpointData {
  purpose: string;
  url: string;
}

export interface ImAppConnectionData {
  id: string;
  platform: ImPlatform;
  name: string;
  mode: ImConnectionMode;
  enabled: boolean;
  publicConfig: unknown;
  configuredCredentials: string[];
  callbackEndpoints: ImCallbackEndpointData[];
  status: ImConnectionStatus;
  lastEventAt: string | null;
  lastErrorCode: string | null;
  healthUpdatedAt: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ImBindableAppData {
  appConnectionId: string;
  platform: ImPlatform;
  name: string;
  mode: ImConnectionMode;
  bindMethods: ImBindingMethod[];
}

export interface ImUserBindingData {
  id: string;
  platform: ImPlatform;
  appConnectionId: string;
  appName: string;
  externalUserId: string;
  displayName: string | null;
  bindMethod: ImBindingMethod;
  status: ImUserBindingStatus;
  credentialSet: boolean;
  boundAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface ImLinkCodePayloadData {
  code: string;
  expiresAt: string;
  instruction: string;
  platform: ImPlatform;
  appConnectionId: string;
}

export interface WechatQrAuthPayloadData {
  qrId: string;
  status: WechatQrAuthStatus;
  qrContent: string | null;
  qrImageDataUrl: string | null;
  expiresAt: string;
  errorCode: string | null;
}

export interface ImOAuthStartPayloadData {
  authorizeUrl: string;
  expiresAt: string;
}

export interface ImConnectivityTestResultData {
  success: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  durationMs: number;
}

export interface ImChannelTestResultData {
  success: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  durationMs: number;
}

export interface BotImChannelBindingData {
  id: string;
  botId: string;
  workspaceId: string;
  appConnectionId: string;
  platform: ImPlatform;
  appName: string;
  routeType: ImChannelRouteType;
  channelId: string;
  channelName: string | null;
  enabled: boolean;
  redactSensitiveContent: boolean;
  lastMessageAt: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ImCredentialInputData {
  key: string;
  secret: string;
}

export interface CreateImAppConnectionInputData {
  platform: ImPlatform;
  name: string;
  mode: ImConnectionMode;
  enabled?: boolean;
  publicConfig?: unknown;
  credentials: ImCredentialInputData[];
}

export interface UpdateImAppConnectionInputData {
  name?: string | null;
  mode?: ImConnectionMode | null;
  enabled?: boolean | null;
  publicConfig?: unknown;
  credentials?: ImCredentialInputData[] | null;
}

export interface CreateBotImChannelBindingInputData {
  appConnectionId: string;
  routeType: ImChannelRouteType;
  channelId: string;
  channelName?: string | null;
  enabled?: boolean;
  redactSensitiveContent?: boolean;
}

export interface UpdateBotImChannelBindingInputData {
  channelName?: string | null;
  enabled?: boolean;
  redactSensitiveContent?: boolean;
}

export interface GetImAppConnectionsQuery {
  imAppConnections: ImAppConnectionData[];
}

export interface GetImAppConnectionQuery {
  imAppConnection: ImAppConnectionData | null;
}

export interface GetImBindableAppsQuery {
  imBindableApps: ImBindableAppData[];
}

export interface GetImUserBindingsQuery {
  imUserBindings: ImUserBindingData[];
}

export interface GetBotImChannelBindingsQuery {
  botImChannelBindings: BotImChannelBindingData[];
}

export interface GetWechatQrAuthSessionQuery {
  wechatQrAuthSession: WechatQrAuthPayloadData;
}

export interface CreateImAppConnectionMutation {
  createImAppConnection: ImAppConnectionData;
}

export interface UpdateImAppConnectionMutation {
  updateImAppConnection: ImAppConnectionData;
}

export interface DeleteImAppConnectionMutation {
  deleteImAppConnection: boolean;
}

export interface TestImAppConnectionMutation {
  testImAppConnection: ImConnectivityTestResultData;
}

export interface GenerateImUserLinkCodeMutation {
  generateImUserLinkCode: ImLinkCodePayloadData;
}

export interface RevokeImUserBindingMutation {
  revokeImUserBinding: boolean;
}

export interface StartWechatQrAuthMutation {
  startWechatQrAuth: WechatQrAuthPayloadData;
}

export interface StartImOAuthBindingMutation {
  startImOAuthBinding: ImOAuthStartPayloadData;
}

export interface CreateBotImChannelBindingMutation {
  createBotImChannelBinding: BotImChannelBindingData;
}

export interface UpdateBotImChannelBindingMutation {
  updateBotImChannelBinding: BotImChannelBindingData;
}

export interface DeleteBotImChannelBindingMutation {
  deleteBotImChannelBinding: boolean;
}

export interface TestBotImChannelBindingMutation {
  testBotImChannelBinding: ImChannelTestResultData;
}
