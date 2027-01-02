// 严格对齐 contracts/cloud-host.graphql
export const cloudHostTypeDefs = `#graphql
  enum HarnessType {
    OPENCODE
    KIMI_CODE
    DEEPSEEK_HARNESS
  }

  enum HarnessConfigSource {
    BUILTIN
    CUSTOM
  }

  type CloudHostHarnessOption {
    harnessKey: String!
    displayName: String!
    source: HarnessConfigSource!
    available: Boolean!
    # 派生：该 Harness 工作负载直接或传递依赖的容器基础镜像 slug；
    # null 表示不限镜像的通用 Harness（内置 3 个及通用自定义 Harness）
    containerKey: String
  }

  # 工作负载分类：standard = 运行环境/工具，harness = 云容器 harness
  type CloudHostContainerOption {
    workloadId: ID!
    containerKey: String!
    displayName: String!
    isPreset: Boolean!
    isDefault: Boolean!
  }

  enum CloudWorkloadKind {
    STANDARD
    HARNESS
    CONTAINER
  }

  enum CloudHostStatus {
    STARTING
    RUNNING
    STOPPING
    STOPPED
    FAILED
  }

  # 云容器工作组件（agent-gear）版本信息
  type CloudHostAgentGearVersion {
    # 当前运行版本（worker register 上报并落库；未上报/离线前未上报过为 null）
    currentVersion: String
    # 发布源最新版本（agent-api 每 10 分钟刷新；尚未成功抓取时为 null）
    latestVersion: String
    # current 与 latest 均存在且不一致
    upgradeAvailable: Boolean!
    # 自动升级检查周期（分钟），与 worker 侧生效周期一致，默认 10
    autoUpdateIntervalMinutes: Int!
  }

  # 云容器工作组件立即升级结果
  type CloudHostAgentGearUpgradeResult {
    # 升级指令已被云容器接受（随后自动重启生效）；false 不会出现在成功响应（失败走错误）
    accepted: Boolean!
  }

  # 云容器规格（前台可见性过滤后的只读视图）
  type CloudHostSpec {
    id: ID!
    name: String!
    cpu: Int!
    memoryGi: Int!
    ephemeralStorageGi: Int!
    # 三项全 0；前端渲染「不限制容器，随时可能会被系统销毁」
    unlimited: Boolean!
    # 是否为预制规格
    isPreset: Boolean!
    hourlyCredits: Float!
  }

  # 规格分段计费分档明细
  type CloudHostSpecQuoteTier {
    label: String!
    amountCredits: Float!
  }

  # 规格分段计费报价（创建对话框实时总价）
  type CloudHostSpecBillingQuote {
    hourlyCredits: Float!
    tiers: [CloudHostSpecQuoteTier!]!
    availableBalance: Float
  }

  type CloudHost {
    id: ID!
    name: String!
    controllerId: ID!
    status: CloudHostStatus!
    harnessTypes: [HarnessType!]! @deprecated(reason: "use harnessKeys")
    harnessKeys: [String!]!
    defaultSessionId: ID
    activeSessionCount: Int!
    containerId: String
    createdAt: String!
    readyAt: String
    stoppedAt: String
    failureReason: String
    deletedAt: String
    # 工作目录 id（原 DB workspaceId → WorkingDirectory；旧行仅含 workspaceId 时服务端 fallback 读取）
    workingDirectoryId: ID
    # 默认工作目录路径（workingDirectoryId → WorkingDirectory.path；缺失回退 /home/worker/workspace）
    defaultWorkingDirectory: String!
    # 是否已创建工作目录（workingDirectoryId != null）
    hasDefaultWorkingDirectory: Boolean!
    # @deprecated 兼容别名：与 defaultWorkingDirectory 同值
    defaultWorkspace: String! @deprecated(reason: "use defaultWorkingDirectory")
    # @deprecated 兼容别名：与 hasDefaultWorkingDirectory 同值
    hasDefaultWorkspace: Boolean! @deprecated(reason: "use hasDefaultWorkingDirectory")
    # 当前正在 runtime 安装的工作负载名；null 表示空闲
    workloadInstalling: String
    # 云容器锁定的 Github 帐号；null = 未选定（可在首次 Git 项目设置时选定一次），一经绑定不可修改
    githubAccountId: ID
    # 所属租户工作区 id（多租户二期；服务端取当前上下文，不入参）
    workspaceId: ID!
    # 创建时挂载的云存储；未挂载为 null
    storage: CloudStorageSummary
    # STARTING 且存储正在从归档恢复数据时为 true（仅字段级展示，不新增容器状态）
    storageRestoring: Boolean!
    # 工作组件版本信息（字段级组装；单字段失败降级为 null，不拖垮查询）
    agentGearVersion: CloudHostAgentGearVersion!
    # 创建时规格快照（不回查规格表：规格删除后仍可展示）；旧版云容器为 null
    spec: CloudHostSpec
    containerKey: String!
    containerDisplayName: String!
  }

  # 云容器创建/运行报价（金额单位 credits，来自 admin-api 价目档）
  type CloudHostBillingQuote {
    createCredits: Float!
    perMinuteCredits: Float!
    availableBalance: Float
  }

  enum CloudHostSetupKind {
    INSTALL_WORKLOAD
    GITHUB_SETUP
  }

  enum CloudHostSetupStatus {
    RUNNING
    SUCCEEDED
    FAILED
  }

  enum CloudHostSetupStepStatus {
    PENDING
    RUNNING
    SUCCEEDED
    FAILED
    SKIPPED
  }

  type CloudHostWorkloadDependency {
    workloadId: ID!
    name: String!
    displayName: String!
    workloadKind: CloudWorkloadKind!
  }

  type CloudHostWorkloadItem {
    workloadId: ID!
    name: String!
    displayName: String!
    workloadKind: CloudWorkloadKind!
    paramSchema: JSON!
    dependsOnWorkloadIds: [ID!]!
    dependsOnWorkloads: [CloudHostWorkloadDependency!]!
    isPreset: Boolean!
    installed: Boolean!
    installedAt: String
    source: String
    harnessKey: String
    containerKey: String
    # 派生：工作负载的预制播种键（仅 preset 行有值；自定义/普通项为 null）。
    # 用于前端按服务端标识识别当前镜像对应的 Github 预制项（github / github-nixos），
    # 避免依赖可展示名称字符串匹配；旧服务端不返回该字段时前端按名称兼容回退。
    presetKey: String
  }

  type CloudHostSetupStep {
    key: String!
    status: CloudHostSetupStepStatus!
    detail: String
  }

  type CloudHostSetupOperation {
    id: ID!
    kind: CloudHostSetupKind!
    status: CloudHostSetupStatus!
    steps: [CloudHostSetupStep!]!
    sessionId: ID
    error: String
    createdAt: String!
    updatedAt: String!
  }

  type CloudHostSessionSummary {
    id: ID!
    title: String!
    status: String!
    acpServerType: String!
  }

  type CloudHostStopImpact {
    activeSessionCount: Int!
    sessionsWillBeLost: Boolean!
    sessions: [CloudHostSessionSummary!]!
    storage: CloudStorageSummary
  }

  type CloudHostCapabilities {
    enabled: Boolean!
    supportedHarnesses: [String!]! @deprecated(reason: "use harnessOptions")
    harnessOptions: [CloudHostHarnessOption!]!
    containerOptions: [CloudHostContainerOption!]!
  }

  # 控制器 GitHub Issues 联动配置（每控制器多条；名称沿用历史 CloudHost 前缀）
  type CloudHostIssuesLinkage {
    id: ID!
    controllerId: ID!
    workingDirectoryId: ID
    controllerWorkspaceId: ID @deprecated(reason: "use workingDirectoryId")
    configuredWorkflowId: ID!
    configuredWorkflowName: String!
    labelName: String!
    repoFullNames: [String!]!
    createdAt: String!
    updatedAt: String!
  }

  input CloudHostIssuesLinkageInput {
    controllerId: ID!
    workingDirectoryId: ID
    controllerWorkspaceId: ID @deprecated(reason: "use workingDirectoryId")
    configuredWorkflowId: ID!
    labelName: String!
    repoFullNames: [String!]!
  }

  type CloudHostIssuesLabelCleanupResult {
    deleted: [String!]!
    failed: [String!]!
  }

  input CreateCloudHostInput {
    name: String!
    harnessKeys: [String!]
    harnessTypes: [HarnessType!] @deprecated(reason: "use harnessKeys")
    # 可选：创建时附加预装的 standard 负载（去重后 ≤5；依赖由服务端后序展开）
    workloadIds: [ID!]
    # false 时 ready 不自动建默认会话（由 setup 的 session 步骤建项目会话）
    createDefaultSession: Boolean = true
    # 可选：创建时锁定 Github 帐号（必须是当前用户已绑定帐号；缺省 = 未选定）
    githubAccountId: ID
    # 可选：创建时挂载当前工作区 IDLE/ARCHIVED 云存储；缺省 = 不挂载（报文与现状一致）
    storageId: ID
    # 必填：容器规格 ID（必须对当前租户可见；不可见/不存在抛 spec not found）
    specId: ID!
    # 可选：容器基础镜像标识（slug，缺省 ubuntu-container）
    containerKey: String
  }

  input InstallCloudHostWorkloadInput {
    controllerId: ID!
    workloadId: ID!
    params: JSON
  }

  input SetupCloudHostGithubProjectInput {
    controllerId: ID!
    # 云容器已锁定帐号时必须等于锁定帐号（否则 github account is locked）；未锁定时本次设置将其锁定
    accountId: ID!
    repoFullName: String!
    # 语义：clone 前缀地址（工作根目录），不是最终目录。
    # 支持 \`~\` 或 \`~/\` 开头：服务端展开为容器用户主目录（/home/worker）后再归一。
    # 最终目录 = <targetPath>/<repoFullName>，由服务端用 path.posix.join 权威拼接。
    targetPath: String!
    workloadIds: [ID!]
    # false 时 session 步骤记 SKIPPED（多 Harness 不自动创建会话）；工作区初始化照常执行，缺省 true
    createSession: Boolean = true
  }

  extend type Query {
    cloudHostCapabilities: CloudHostCapabilities!
    myCloudHosts: [CloudHost!]!
    # 进度对话框轮询云容器启动状态（1.5s 级）；仅返回当前用户的云容器（软删除仍返回）
    cloudHost(id: ID!): CloudHost
    cloudHostStopImpact(id: ID!): CloudHostStopImpact!
    cloudHostWorkloads(controllerId: ID!): [CloudHostWorkloadItem!]!
    # 无主机上下文的 standard 负载目录（创建云容器时勾选；installed 固定 false）
    cloudHostWorkloadCatalog(containerKey: String): [CloudHostWorkloadItem!]!
    cloudHostSetupOperation(id: ID!): CloudHostSetupOperation
    # 云容器 GitHub Issues 联动配置列表（仅本人云容器；无配置返回 []）
    cloudHostIssuesLinkages(controllerId: ID!): [CloudHostIssuesLinkage!]!
    # 云容器创建/运行报价（计费不可用时 availableBalance=null、价格回退默认值）
    cloudHostBillingQuote: CloudHostBillingQuote!
    # 当前租户可见的规格列表（白名单过滤）
    cloudHostSpecs: [CloudHostSpec!]!
    # 按规格计算每小时运行费用与分档明细（规格须对当前租户可见）
    cloudHostSpecBillingQuote(specId: ID!): CloudHostSpecBillingQuote!
  }

  extend type Mutation {
    createCloudHost(input: CreateCloudHostInput!): CloudHost!
    stopCloudHost(id: ID!, force: Boolean, archiveStorage: Boolean): CloudHost!
    deleteCloudHost(id: ID!): Boolean!
    installCloudHostWorkload(input: InstallCloudHostWorkloadInput!): CloudHostSetupOperation!
    # Git 项目设置幂等口径：目标目录已是同一仓库（remote 归一后精确匹配）时直接复用该目录，
    # 不拉取、不改动目录内容；目标目录为空目录时自动移除后继续克隆；
    # 被其他项目占用（其他仓库 / 非空普通目录 / 同名文件）时失败并提示
    # 「目标目录已存在其他项目，请修改前缀地址」，被占用内容不被改动。
    setupCloudHostGithubProject(input: SetupCloudHostGithubProjectInput!): CloudHostSetupOperation!
    retryCloudHostSetupOperation(id: ID!): CloudHostSetupOperation!
    createCloudHostIssuesLinkage(input: CloudHostIssuesLinkageInput!): CloudHostIssuesLinkage!
    updateCloudHostIssuesLinkage(id: ID!, input: CloudHostIssuesLinkageInput!): CloudHostIssuesLinkage!
    deleteCloudHostIssuesLinkage(id: ID!): Boolean!
    cleanupCloudHostIssuesLabels(controllerId: ID!): CloudHostIssuesLabelCleanupResult!
    # 立即升级云容器工作组件：版本不一致且 RUNNING 时可用；
    # 触发后云容器短暂断连并以新版本恢复在线
    # 错误白名单（逐字透传，未命中收敛 internal error）：
    #   Not authenticated
    #   Cloud host not found
    #   cloud host is not running
    #   container is not online
    #   agent-gear upgrade is not supported by the current version
    #   agent-gear upgrade already in progress
    upgradeCloudHostAgentGear(controllerId: ID!): CloudHostAgentGearUpgradeResult!
  }

  extend type Controller {
    cloudHost: CloudHost
  }
`;
