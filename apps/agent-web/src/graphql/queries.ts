import { gql } from '@apollo/client'
import { CUSTOM_TOOL_FIELDS } from './custom-tool'
import { SESSION_GIT_STATUS_FIELDS } from './git-changes'

export const GET_PROVIDERS = gql`
  query GetProviders {
    providers {
      id
      name
      type
      endpoint
      credentialType
      credentialValue
      isEnabled
      scope
      workspaceId
      models {
        id
        providerId
        name
        isCustom
        isEnabled
        sortOrder
      }
      createdAt
      updatedAt
    }
  }
`

export const GET_MODELS = gql`
  query GetModels {
    models {
      id
      providerId
      provider {
        id
        name
        type
        isEnabled
      }
      name
      isCustom
      isEnabled
      sortOrder
      contextLength
      scope
      workspaceId
      createdAt
      updatedAt
    }
  }
`

/** 供应商上游模型清单（新增自定义模型时按同名项预填上下文长度） */
export const PROVIDER_MODEL_OPTIONS = gql`
  query ProviderModelOptions($providerId: ID!) {
    providerModelOptions(providerId: $providerId) {
      name
      contextLength
    }
  }
`

export const GET_MODELS_BY_PROVIDER = gql`
  query GetModelsByProvider($providerId: ID!) {
    modelsByProvider(providerId: $providerId) {
      id
      providerId
      name
      isCustom
      isEnabled
      sortOrder
    }
  }
`

/**
 * 新建会话表单的能力门控探测：按控制器 + ACP 服务取最近会话的能力快照。
 * 仅拉取能力相关最小字段，不改变既有会话列表查询载荷。
 */
export const GET_SESSION_CAPABILITY_SNAPSHOTS = gql`
  query GetSessionCapabilitySnapshots($controllerId: ID) {
    sessions(controllerId: $controllerId) {
      id
      controllerId
      acpServerType
      updatedAt
      features {
        id
        status
        detail
      }
      agentCapabilities {
        protocolVersion
        features {
          id
          status
          detail
        }
      }
    }
  }
`

export const GET_SESSIONS = gql`
  query GetSessions {
    sessions {
      id
      userId
      controllerId
      controllerName
      acpServerType
      runtimeKind
      botId
      protocolMode
      terminalTakeoverActive
      tuiAttachAvailable
      cliAttentionActive
      cliAttentionMessage
      status
      title
      externalSessionId
      cwd
      worktreePath
      worktreeBranch
      archived
      createdAt
      updatedAt
      endedAt
    }
  }
`

export const GET_ARCHIVED_SESSIONS = gql`
  query GetArchivedSessions {
    sessions(archived: true) {
      id
      userId
      controllerId
      controllerName
      acpServerType
      runtimeKind
      botId
      protocolMode
      terminalTakeoverActive
      tuiAttachAvailable
      cliAttentionActive
      cliAttentionMessage
      status
      title
      externalSessionId
      cwd
      worktreePath
      worktreeBranch
      archived
      createdAt
      updatedAt
      endedAt
    }
  }
`

export const GET_SESSION = gql`
  query GetSession($id: ID!) {
    session(id: $id) {
      id
      userId
      controllerId
      controllerName
      controllerType
      cloudHost {
        id
        name
        status
        harnessTypes
        defaultSessionId
        activeSessionCount
        failureReason
        deletedAt
      }
      acpServerType
      runtimeKind
      botId
      status
      title
      externalSessionId
      cwd
      worktreePath
      worktreeBranch
      modes {
        id
        name
        description
      }
      currentModeId
      currentModel {
        id
        name
        provider
      }
      availableModels {
        id
        name
        provider
        source
        sourceProvider
        group
        basis
      }
      currentModelId
      modelAccessMode
      configOptions {
        id
        name
        description
        category
        type
        currentValue
        options {
          value
          name
        }
      }
      agentCapabilities {
        protocolVersion
        agentInfo {
          name
          version
        }
        features {
          id
          status
          detail
        }
      }
      features {
        id
        status
        detail
      }
      # 多计划独立存储（sessionplans）：刷新直读，不依赖历史消息加载
      plans {
        planId
        planType
        entries {
          content
          priority
          status
        }
        content
        path
        updatedAt
      }
      # 待发队列（摘要投影：非文本片段 data 恒为 null；编辑态按需 GET_QUEUED_PROMPT 拉全量）
      queuedPrompts {
        id
        sessionId
        content
        parts {
          type
          text
          data
          mimeType
          name
          uri
          description
          size
          title
        }
        mode
        status
        error
        createdAt
        updatedAt
      }
      forkedFromSessionId
      handedOffFromSessionId
      systemPrompt
      promptCapabilities {
        image
        audio
        embeddedContext
      }
      agentInfo {
        name
        version
      }
      authRequired
      authMethods {
        id
        kind
        name
        description
        url
      }
      supportsAdditionalDirectories
      workflowInstanceId
      workflowNodeId
      workgroupInstanceId
      workgroupMemberId
      workingDirectoryId
      archived
      readOnlyReason
      ptyAvailable
      protocolMode
      terminalTakeoverActive
      tuiAttachAvailable
      cliAttentionActive
      cliAttentionMessage
      createdAt
      updatedAt
      endedAt
    }
  }
`

/** 单条队列项全量读取（编辑态按需拉取含 base64 data 的完整 parts） */
export const GET_QUEUED_PROMPT = gql`
  query GetQueuedPrompt($sessionId: ID!, $queuedPromptId: ID!) {
    queuedPrompt(sessionId: $sessionId, queuedPromptId: $queuedPromptId) {
      id
      sessionId
      content
      parts {
        type
        text
        data
        mimeType
        name
        uri
        description
        size
        title
      }
      mode
      status
      error
      createdAt
      updatedAt
    }
  }
`

export const GET_SESSION_MESSAGES = gql`
  query GetSessionMessages($sessionId: ID!, $before: ID, $limit: Int, $subagentId: String) {
    sessionMessages(sessionId: $sessionId, before: $before, limit: $limit, subagentId: $subagentId) {
      id
      sessionId
      direction
      type
      content
      metadata
      subagentId
      subagentPath
      checkpointId
      reverted
      createdAt
    }
  }
`

/** 回滚影响预览（确认弹窗；控制器离线/超时抛 CHECKPOINT_PREVIEW_UNAVAILABLE） */
export const PREVIEW_CHECKPOINT_REVERT = gql`
  query PreviewCheckpointRevert($sessionId: ID!, $checkpointId: ID!) {
    previewCheckpointRevert(sessionId: $sessionId, checkpointId: $checkpointId) {
      files {
        path
        changeType
      }
      modifiedCount
      addedCount
      deletedCount
      partial
      skippedPaths
      headAdvanced
      commitsSince
    }
  }
`

/** 会话原生 Subagent 子会话树（按 path / createdAt 升序，含占位节点） */
export const GET_SESSION_SUBAGENTS = gql`
  query GetSessionSubagents($sessionId: ID!) {
    sessionSubagents(sessionId: $sessionId) {
      id
      sessionId
      subagentId
      parentSubagentId
      path
      title
      description
      state
      stopReason
      cancelSupported
      toolCallId
      startedAt
      endedAt
      updatedAt
    }
  }
`

/** 会话只读终端快照（刷新/历史基线；SSE 以 seq 水位续流） */
export const GET_SESSION_TERMINALS = gql`
  query GetSessionTerminals($sessionId: ID!) {
    sessionTerminals(sessionId: $sessionId) {
      id
      sessionId
      terminalId
      toolCallId
      command
      cwd
      cols
      rows
      status
      exitCode
      signal
      cancelState
      cancelable
      output
      outputTruncated
      outputBytes
      seq
      createdAt
      updatedAt
    }
  }
`

export const GET_SESSION_INTERACTIONS = gql`
  query GetSessionInteractions($sessionId: ID!) {
    sessionInteractions(sessionId: $sessionId) {
      id
      sessionId
      interactionId
      kind
      status
      mode
      message
      requestedSchema
      url
      elicitationId
      toolCallId
      # 归属子会话 id；null = 主会话/不可归属
      subagentId
      toolCall
      options
      response {
        action
        outcome
        optionId
        values
      }
      expiresAt
      createdAt
      respondedAt
      resolvedAt
      history {
        state
        at
        actor
        detail
      }
    }
  }
`

export const GET_ACP_CAPABILITIES = gql`
  query GetAcpCapabilities($controllerId: ID!) {
    acpCapabilities(controllerId: $controllerId) {
      type
      available
      version
      checkedAt
      protocolMode
      displayName
      tuiAttachAvailable
    }
  }
`

export const GET_ACP_SERVER_OPTIONS = gql`
  query GetAcpServerOptions($controllerId: ID!, $acpServerType: String!) {
    acpServerOptions(controllerId: $controllerId, acpServerType: $acpServerType) {
      modes { id name description }
      models { id name provider }
      currentModeId
      currentModelId
      probedAt
    }
  }
`

/** 云容器字段选择（对齐 contracts/cloud-host.graphql），供 GET_CONTROLLERS / HOME_OVERVIEW 复用 */
export const CLOUD_HOST_FIELDS = gql`
  fragment CloudHostFields on CloudHost {
    id
    name
    status
    harnessTypes
    harnessKeys
    defaultSessionId
    activeSessionCount
    failureReason
    deletedAt
    defaultWorkingDirectory
    hasDefaultWorkingDirectory
    workloadInstalling
    githubAccountId
    workingDirectoryId
    storage {
      id
      name
      sizeGi
      status
      usageBytes
      hourlyCredits
    }
    storageRestoring
    containerKey
    containerDisplayName
    spec {
      id
      name
      cpu
      memoryGi
      ephemeralStorageGi
      unlimited
      isPreset
      hourlyCredits
    }
    agentGearVersion {
      currentVersion
      latestVersion
      upgradeAvailable
      autoUpdateIntervalMinutes
    }
  }
`

export const GET_CONTROLLERS = gql`
  query GetControllers {
    controllers {
      id
      name
      hostname
      type
      status
      keyId
      version
      lastHeartbeatAt
      ptyAvailable
      ptyFeatures {
        tuiAttach
        ptyCliHook
      }
      createdAt
      updatedAt
      resourceScopeCapabilities {
        supported
        cgroupV2
        dockerProxy
        platform
      }
      defaultMcp {
        useAllEnabled
        serverIds
        customMcpServerIds
      }
      agentGearVersion {
        currentVersion
        latestVersion
        upgradeAvailable
      }
      cloudHost {
        ...CloudHostFields
      }
    }
  }
  ${CLOUD_HOST_FIELDS}
`

export const CLOUD_HOST_CAPABILITIES = gql`
  query CloudHostCapabilities {
    cloudHostCapabilities {
      enabled
      supportedHarnesses
      harnessOptions {
        harnessKey
        displayName
        source
        available
        containerKey
      }
      containerOptions {
        workloadId
        containerKey
        displayName
        isPreset
        isDefault
      }
    }
  }
`

/** 云容器创建/运行报价（credits；计费不可用时 availableBalance=null） */
export const CLOUD_HOST_BILLING_QUOTE = gql`
  query CloudHostBillingQuote {
    cloudHostBillingQuote {
      createCredits
      perMinuteCredits
      availableBalance
    }
  }
`

/** 当前租户可见的容器规格（服务端按 cpu/内存/临时存储降序，已按白名单过滤） */
export const CLOUD_HOST_SPECS = gql`
  query CloudHostSpecs {
    cloudHostSpecs {
      id
      name
      cpu
      memoryGi
      ephemeralStorageGi
      unlimited
      isPreset
      hourlyCredits
    }
  }
`

/** 选中规格的分段计费报价（创建对话框实时总价；按 CPU/内存/临时存储分档） */
export const CLOUD_HOST_SPEC_BILLING_QUOTE = gql`
  query CloudHostSpecBillingQuote($specId: ID!) {
    cloudHostSpecBillingQuote(specId: $specId) {
      hourlyCredits
      tiers {
        label
        amountCredits
      }
      availableBalance
    }
  }
`

/** 单台云容器（进度对话框轮询启动状态；1.5s 级） */
export const CLOUD_HOST = gql`
  query CloudHost($id: ID!) {
    cloudHost(id: $id) {
      controllerId
      ...CloudHostFields
    }
  }
  ${CLOUD_HOST_FIELDS}
`

export const MY_CLOUD_HOSTS = gql`
  query MyCloudHosts {
    myCloudHosts {
      ...CloudHostFields
    }
  }
  ${CLOUD_HOST_FIELDS}
`

export const CLOUD_HOST_STOP_IMPACT = gql`
  query CloudHostStopImpact($id: ID!) {
    cloudHostStopImpact(id: $id) {
      activeSessionCount
      sessionsWillBeLost
      sessions {
        id
        title
        status
        acpServerType
      }
      storage {
        id
        name
        sizeGi
        status
        usageBytes
        hourlyCredits
      }
    }
  }
`

export const CLOUD_HOST_WORKLOADS = gql`
  query CloudHostWorkloads($controllerId: ID!) {
    cloudHostWorkloads(controllerId: $controllerId) {
      workloadId
      name
      displayName
      workloadKind
      harnessKey
      containerKey
      paramSchema
      dependsOnWorkloadIds
      dependsOnWorkloads {
        workloadId
        name
        displayName
        workloadKind
      }
      isPreset
      installed
      installedAt
      source
      presetKey
    }
  }
`

/** 无主机上下文的 standard 负载目录（新建云容器时勾选预装） */
export const CLOUD_HOST_WORKLOAD_CATALOG = gql`
  query CloudHostWorkloadCatalog($containerKey: String) {
    cloudHostWorkloadCatalog(containerKey: $containerKey) {
      workloadId
      name
      displayName
      workloadKind
      harnessKey
      containerKey
      paramSchema
      dependsOnWorkloadIds
      dependsOnWorkloads {
        workloadId
        name
        displayName
        workloadKind
      }
      isPreset
      installed
      installedAt
      source
      presetKey
    }
  }
`

export const CLOUD_STORAGE_FIELDS = gql`
  fragment CloudStorageFields on CloudStorage {
    id
    name
    sizeGi
    status
    usageBytes
    usageUpdatedAt
    hourlyCredits
    hourlyCreditsFull
    hourlyCreditsArchived
    createdBy {
      id
      name
    }
    createdAt
    attachedCloudHostId
    attachedCloudHostName
    attachedAt
    currentArchive {
      id
      fileName
      status
      cloudHostId
      cloudHostName
      usageBytes
      startedAt
      finishedAt
      failureReason
      sourcePvcReleased
    }
    currentRestore {
      id
      status
      startedAt
      finishedAt
      failureReason
    }
    forkedFromStorageId
    archiveSpace {
      capacityGi
      usedGi
    }
    failureReason
    destroyedAt
  }
`

/** 当前工作区云存储列表（includeDestroyed=false 主列表；true 用于「已销毁」折叠区） */
export const CLOUD_STORAGES = gql`
  query CloudStorages($onlyAttachable: Boolean, $includeDestroyed: Boolean) {
    cloudStorages(onlyAttachable: $onlyAttachable, includeDestroyed: $includeDestroyed) {
      ...CloudStorageFields
    }
  }
  ${CLOUD_STORAGE_FIELDS}
`

export const CLOUD_STORAGE = gql`
  query CloudStorage($id: ID!) {
    cloudStorage(id: $id) {
      ...CloudStorageFields
    }
  }
  ${CLOUD_STORAGE_FIELDS}
`

/** 存储容量阶梯报价（不传 sizeGi 时服务端按默认 10Gi） */
export const CLOUD_STORAGE_BILLING_QUOTE = gql`
  query CloudStorageBillingQuote($sizeGi: Int) {
    cloudStorageBillingQuote(sizeGi: $sizeGi) {
      sizeGi
      full {
        hourlyCredits
        tiers {
          label
          amountCredits
        }
      }
      archived {
        hourlyCredits
        tiers {
          label
          amountCredits
        }
      }
      availableBalance
    }
  }
`

export const CLOUD_STORAGE_CAPABILITIES = gql`
  query CloudStorageCapabilities {
    cloudStorageCapabilities {
      enabled
    }
  }
`

/** 设置操作字段（进度对话框 1.5s 轮询） */
export const CLOUD_HOST_SETUP_OPERATION_FIELDS = gql`
  fragment CloudHostSetupOperationFields on CloudHostSetupOperation {
    id
    kind
    status
    steps {
      key
      status
      detail
    }
    sessionId
    error
    createdAt
    updatedAt
  }
`

export const CLOUD_HOST_SETUP_OPERATION = gql`
  query CloudHostSetupOperation($id: ID!) {
    cloudHostSetupOperation(id: $id) {
      ...CloudHostSetupOperationFields
    }
  }
  ${CLOUD_HOST_SETUP_OPERATION_FIELDS}
`

export const GET_WORKING_DIRECTORIES = gql`
  query GetWorkingDirectories($controllerId: ID!) {
    workingDirectories(controllerId: $controllerId) {
      id
      userId
      controllerId
      name
      path
      isEnabled
      createdAt
      updatedAt
    }
  }
`

export const GET_ENABLED_WORKING_DIRECTORIES = gql`
  query GetEnabledWorkingDirectories($controllerId: ID!) {
    workingDirectories(controllerId: $controllerId) {
      id
      name
      path
      isEnabled
      isGitRepo
    }
  }
`

export const GET_VISIBLE_WORKING_DIRECTORIES = gql`
  query GetVisibleWorkingDirectories {
    visibleWorkingDirectories {
      id
      controllerId
      name
      path
      isEnabled
      isGitRepo
    }
  }
`

// WORKING_DIRECTORY_ARCHIVE_IMPACT 定义在 mutations.ts：契约（contracts/agent-session.graphql）
// 将 workingDirectoryArchiveImpact 放在 Mutation，只能经 useMutation 执行（useQuery 会报
// Cannot query field "workingDirectoryArchiveImpact" on type "Query"）。

export const BROWSE_FOLDER = gql`
  query BrowseFolder($controllerId: ID!, $path: String) {
    browseFolder(controllerId: $controllerId, path: $path) {
      name
      path
      isDirectory
    }
  }
`

export const GET_HOME_DIRECTORY = gql`
  query GetHomeDirectory($controllerId: ID!) {
    getHomeDirectory(controllerId: $controllerId)
  }
`

export const LIST_HISTORY_SESSIONS = gql`
  query ListHistorySessions($controllerId: ID!, $workingDirectoryId: ID!, $acpServerType: String = "opencode", $cursor: String) {
    listHistorySessions(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, acpServerType: $acpServerType, cursor: $cursor) {
      sessions {
        sessionId
        title
        cwd
        updatedAt
      }
      nextCursor
    }
  }
`

export const DETECT_GIT_REPO = gql`
  query DetectGitRepo($controllerId: ID!, $workingDirectoryId: ID!) {
    detectGitRepo(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId) {
      isGitRepo
      currentBranch
      branches
      defaultBranch
    }
  }
`

export const GET_GATEWAYS = gql`
  query GetGateways($controllerId: ID!) {
    gateways(controllerId: $controllerId) {
      gateways {
        id
        controllerId
        name
        port
        status
        createdAt
        endpoint
      }
      total
      limit
    }
  }
`

export const GET_TODO_LIST = gql`
  query GetTodoList {
    getTodoList {
      id
      type
      priority
      title
      description
      isRead
      data {
        requestId
        sessionId
        toolCallId
        toolCall {
          toolCallId
          title
          kind
          rawInput
          locations
        }
        options {
          optionId
          name
          kind
        }
      }
      elicitationData {
        requestId
        sessionId
        toolCallId
        mode
        message
        requestedSchema
        elicitationId
        url
      }
      cliAttentionData {
        sessionId
        attentionSeq
        message
      }
      createdAt
    }
  }
`

export const GET_UNREAD_TODO_COUNT = gql`
  query GetUnreadTodoCount {
    getUnreadTodoCount
  }
`

export const GET_MCP_SERVERS = gql`
  query GetMcpServers {
    mcpServers {
      id
      name
      transport
      source
      enabled
      systemAutoInjected
      command
      url
      hostname
      status
      tools {
        name
        description
      }
      toolsSyncedAt
      lastHeartbeatAt
      createdAt
      updatedAt
    }
  }
`

export const GET_GITHUB_ACCOUNTS = gql`
  query GetGithubAccounts {
    githubAccounts {
      id
      githubUserId
      githubLogin
      githubAvatarUrl
      workspaceId
      createdAt
      installations {
        id
        installationId
        managementUrl
        repos {
          id
          repoId
          repoName
          fullName
          private
          permissions {
            read
            write
          }
        }
      }
    }
  }
`

export const GET_GITHUB_APP_URL = gql`
  query GetGithubAppUrl {
    githubAppUrl {
      url
      state
    }
  }
`

/** 当前成员的提交人设置（成员独立、无共享/继承；对云容器与本地 Worktree 生效；本地非 Worktree 提交仍由本机 git 配置决定） */
export const GET_COMMIT_SETTINGS = gql`
  query GetCommitSettings {
    commitSettings {
      committerType
      customName
      customEmail
      commitWithBot
    }
  }
`

/** 「导入Github帐号信息」弹窗数据源：当前账户个人租户绑定的全部 GitHub 帐号 */
export const GET_PERSONAL_GITHUB_ACCOUNTS = gql`
  query GetPersonalGithubAccounts {
    personalGithubAccounts {
      id
      githubUserId
      githubLogin
      githubAvatarUrl
    }
  }
`

export const GET_WORKING_DIRECTORY_WORKTREES = gql`
  query WorkingDirectoryWorktrees($controllerId: ID!, $workingDirectoryId: ID!) {
    workingDirectoryWorktrees(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId) {
      path
      branch
      sessionCount
      sessions {
        id
        title
        status
        worktreePath
      }
    }
  }
`

export const GET_MCP_SERVER = gql`
  query GetMcpServer($id: ID!) {
    mcpServer(id: $id) {
      id
      name
      transport
      source
      enabled
      command
      url
      hostname
      status
      tools {
        name
        description
      }
      toolsSyncedAt
      lastHeartbeatAt
      createdAt
      updatedAt
    }
  }
`

// ---------- 我的费用（contracts/billing.graphql） ----------

export const MY_BILLING_ACCOUNT = gql`
  query MyBillingAccount {
    myBillingAccount {
      id
      ownerType
      ownerId
      ownerName
      cashBalance
      giftBalance
      creditLimit
      frozenAmount
      availableBalance
      status
      insufficientSince
      ledgerCount
      createdAt
      updatedAt
    }
  }
`

export const MY_BILLING_INVOICES = gql`
  query MyBillingInvoices($from: String, $to: String, $type: BillingLedgerType, $category: BillingCategory, $page: Int, $pageSize: Int) {
    myBillingInvoices(from: $from, to: $to, type: $type, category: $category, page: $page, pageSize: $pageSize) {
      id
      accountId
      seq
      type
      category
      amount
      balanceAfter
      refType
      refId
      description
      items { productId quantity unitPrice amount meteringRef segment }
      receiptId
      createdAt
    }
  }
`

export const MY_BILLING_RECEIPTS = gql`
  query MyBillingReceipts($page: Int, $pageSize: Int) {
    myBillingReceipts(page: $page, pageSize: $pageSize) {
      id
      receiptNo
      invoiceId
      accountId
      amount
      balanceAfter
      issuedAt
    }
  }
`

export const MY_BILLING_RECEIPT = gql`
  query MyBillingReceipt($invoiceId: ID!) {
    myBillingReceipt(invoiceId: $invoiceId) {
      id
      receiptNo
      invoiceId
      accountId
      amount
      balanceAfter
      issuedAt
    }
  }
`

export const MY_BILLING_ROLLUPS = gql`
  query MyBillingRollups($granularity: BillingRollupGranularity!, $from: String!, $to: String!) {
    myBillingRollups(granularity: $granularity, from: $from, to: $to) {
      bucketStart
      chargeTotal
      rechargeTotal
      chargeCount
    }
  }
`

export const MY_BILLING_API_KEYS = gql`
  query MyBillingApiKeys {
    myBillingApiKeys {
      id
      name
      keyPrefix
      status
      lastUsedAt
      createdAt
    }
  }
`

export const MY_BILLING_API_CALLS = gql`
  query MyBillingApiCalls($status: String, $page: Int, $pageSize: Int) {
    myBillingApiCalls(status: $status, page: $page, pageSize: $pageSize) {
      id
      requestId
      modelId
      modelName
      inputTokens
      cachedInputTokens
      outputTokens
      cost
      status
      estimated
      invoiceSeq
      startedAt
      finishedAt
    }
  }
`

export const CLOUD_HOST_ISSUES_LINKAGES = gql`
  query CloudHostIssuesLinkages($controllerId: ID!) {
    cloudHostIssuesLinkages(controllerId: $controllerId) {
      id
      controllerId
      workingDirectoryId
      configuredWorkflowId
      configuredWorkflowName
      labelName
      repoFullNames
      createdAt
      updatedAt
    }
  }
`

// ---------- 多租户二期：租户工作区 / 成员（contracts/workspace.graphql） ----------

/** 设置页聚合查询（contracts/settings.graphql）：打开设置页仅 1 次请求 */
export const SETTINGS_OVERVIEW = gql`
  query SettingsOverview {
    settingsOverview {
      commitSettings {
        committerType
        customName
        customEmail
        commitWithBot
      }
      providers {
        id
        name
        type
        endpoint
        credentialType
        credentialValue
        isEnabled
        scope
        workspaceId
        models {
          id
          providerId
          name
          isCustom
          isEnabled
          sortOrder
        }
        createdAt
        updatedAt
      }
      models {
        id
        providerId
        provider {
          id
          name
          type
          isEnabled
        }
        name
        isCustom
        isEnabled
        sortOrder
        contextLength
        scope
        workspaceId
        createdAt
        updatedAt
      }
      controllerKeys {
        id
        name
        type
        keyPrefix
        status
        rawKey
        lastUsedAt
        createdAt
        updatedAt
      }
      mcpServers {
        id
        name
        transport
        source
        enabled
        systemAutoInjected
        command
        url
        hostname
        status
        tools {
          name
          description
        }
        toolsSyncedAt
        lastHeartbeatAt
        createdAt
        updatedAt
      }
      valutEntries {
        namespace {
          name
          displayName
          managed
        }
        entries {
          id
          namespace
          namespaceDisplayName
          key
          editable
          deletable
          refs {
            feature
            refId
            refLabel
            createdAt
          }
          createdBy
          createdAt
          updatedAt
        }
      }
      customMcpServers {
        id
        name
        description
        endpoint
        authType
        customHeaders {
          key
          values
        }
        bearerEntryId
        bearerEntryManaged
        workspaceId
        createdBy
        createdAt
        updatedAt
      }
      customTools {
        ...CustomToolFields
      }
      githubAccounts {
        id
        githubUserId
        githubLogin
        githubAvatarUrl
        workspaceId
        createdAt
        installations {
          id
          installationId
          managementUrl
          repos {
            id
            repoId
            repoName
            fullName
            private
            permissions {
              read
              write
            }
          }
        }
      }
      githubAppUrl {
        url
        state
      }
      myExternalLogins {
        id
        providerId
        providerType
        providerDisplayName
        providerEnabled
        externalUsername
        displayName
        createdAt
        lastLoginAt
      }
      authProviders {
        id
        type
        displayName
      }
      cloudStorageCapabilities {
        enabled
      }
      cloudStorages {
        ...CloudStorageFields
      }
      harnessLoginStatus
      personalAccessTokens {
        id
        name
        tokenPrefix
        workspaceIds
        scopes
        status
        expiresAt
        revokedAt
        lastUsedAt
        createdAt
      }
    }
  }
  ${CLOUD_STORAGE_FIELDS}
  ${CUSTOM_TOOL_FIELDS}
`

/** Harness 登录态探测（设置页/会话温和提示）：控制器离线/版本过旧统一 UNKNOWN。 */
export const HARNESS_LOGIN_STATUS = gql`
  query HarnessLoginStatus($controllerId: ID!) {
    harnessLoginStatus(controllerId: $controllerId, serverType: "kimi_code")
  }
`

export const GET_WORKSPACE_MEMBERS = gql`
  query GetWorkspaceMembers($workspaceId: ID!) {
    workspaceMembers(workspaceId: $workspaceId) {
      id
      name
      username
      role
      createdAt
    }
  }
`

export const GET_TENANT_MEMBERS = gql`
  query GetTenantMembers($tenantId: ID!) {
    tenantMembers(tenantId: $tenantId) {
      id
      name
      username
      role
      createdAt
    }
  }
`

export const SEARCH_ACCOUNTS = gql`
  query SearchAccounts($keyword: String!) {
    searchAccounts(keyword: $keyword) {
      username
      name
      userId
    }
  }
`

// ---------- MCP+Valut 功能迭代：Valut / 自定义 MCP（contracts/valut.graphql、contracts/custom-mcp.graphql） ----------

/**
 * Valut 条目按 namespace 聚合（当前工作区可见集，随 x-workspace-id 上下文切换）。
 * 安全红线：选择集**不含 value 字段**——界面任何状态都拿不到明文值，编辑 = 重填新值（D10）。
 */
export const GET_VALUT_ENTRIES = gql`
  query GetValutEntries {
    valutEntries {
      namespace {
        name
        displayName
        managed
      }
      entries {
        id
        namespace
        namespaceDisplayName
        key
        editable
        deletable
        refs {
          feature
          refId
          refLabel
          createdAt
        }
        createdBy
        createdAt
        updatedAt
      }
    }
  }
`

/** 自定义 MCP「选择 token」数据源：仅 manual namespace、当前工作区可见集（服务端强制过滤）。 */
export const GET_VALUT_MANUAL_OPTIONS = gql`
  query GetValutManualOptions {
    valutManualOptions {
      id
      namespace
      namespaceDisplayName
      key
      editable
      deletable
      refs {
        feature
        refId
        refLabel
        createdAt
      }
      createdBy
      createdAt
      updatedAt
    }
  }
`

/** 自定义 MCP（工作区）列表：endpoint 仅展示地址本身，真实凭据不出服务端（平台代理转发）。 */
export const GET_CUSTOM_MCP_SERVERS = gql`
  query GetCustomMcpServers {
    customMcpServers {
      id
      name
      description
      endpoint
      authType
      customHeaders {
        key
        values
      }
      bearerEntryId
      bearerEntryManaged
      workspaceId
      createdBy
      createdAt
      updatedAt
    }
  }
`

/** 当前用户全部第三方登录绑定（需登录）。 */
export const GET_MY_EXTERNAL_LOGINS = gql`
  query GetMyExternalLogins {
    myExternalLogins {
      id
      providerId
      providerType
      providerDisplayName
      providerEnabled
      externalUsername
      displayName
      createdAt
      lastLoginAt
    }
  }
`

/** 身份选择页摘要（免登录；不消费 pending ticket，过期返回 null）。 */
export const GET_PENDING_EXTERNAL_LOGIN_INFO = gql`
  query PendingExternalLoginInfo($pendingToken: String!) {
    pendingExternalLoginInfo(pendingToken: $pendingToken) {
      providerDisplayName
      externalUsername
    }
  }
`

/** 可绑定的第三方登录方式（enabled + enableFrontLogin）。 */
export const GET_AUTH_PROVIDERS = gql`
  query AuthProviders {
    authProviders {
      id
      type
      displayName
    }
  }
`

/** 会话 Worktree 级 Git 状态（入口角标 + 面板清单 + ahead/behind）。 */
export const SESSION_GIT_STATUS = gql`
  ${SESSION_GIT_STATUS_FIELDS}
  query SessionGitStatus($sessionId: ID!) {
    sessionGitStatus(sessionId: $sessionId) {
      ...SessionGitStatusFields
    }
  }
`

/** 三维度 Git Diff：filePath 给定时附单文件 unified diff patch（512KB 截断）。 */
export const SESSION_GIT_DIFF = gql`
  query SessionGitDiff(
    $sessionId: ID!
    $scope: GitDiffScope!
    $filePath: String
    $staged: Boolean
    $baseBranch: String
    $fromCheckpointId: ID
    $toCheckpointId: ID
  ) {
    sessionGitDiff(
      sessionId: $sessionId
      scope: $scope
      filePath: $filePath
      staged: $staged
      baseBranch: $baseBranch
      fromCheckpointId: $fromCheckpointId
      toCheckpointId: $toCheckpointId
    ) {
      scope
      baseBranch
      fromRef
      toRef
      filePath
      patch
      truncated
      sizeBytes
      generatedAt
      files {
        path
        oldPath
        changeType
        binary
        additions
        deletions
      }
    }
  }
`

/** 当前分支既有 PR：open 优先，无 open 时取最近 closed/merged；null = 无 PR。 */
export const SESSION_PULL_REQUEST = gql`
  query SessionPullRequest($sessionId: ID!) {
    sessionPullRequest(sessionId: $sessionId) {
      number
      url
      title
      state
      draft
      baseBranch
      headBranch
      source
    }
  }
`

/** 会话轮次快照（「单轮变更」维度选择器；按 turnSeq 升序）。 */
export const SESSION_CHECKPOINTS = gql`
  query SessionCheckpoints($sessionId: ID!) {
    sessionCheckpoints(sessionId: $sessionId) {
      id
      sessionId
      turnSeq
      commitSha
      changedFilesCount
      isPreRevert
      createdAt
    }
  }
`

/** 通知设置聚合（契约 contracts/notification.graphql；独立分支查询，不并入 settingsOverview） */
export const NOTIFICATION_SETTINGS = gql`
  query NotificationSettings {
    notificationSettings {
      preferences {
        categories {
          category
          enabled
        }
        quietHours {
          enabled
          startTime
          endTime
          timezone
        }
        webActiveSuppression {
          mode
          delaySeconds
        }
      }
      push {
        enabled
        vapidPublicKey
        subscriptions {
          id
          userAgent
          createdAt
          lastUsedAt
        }
      }
      webhooks {
        id
        scope
        name
        url
        eventCategories
        enabled
        createdAt
        lastDeliveryAt
        lastDeliveryStatus
        secretSet
      }
    }
  }
`

/** 单控制器工作流并发设置与概览选择集（仅并发页签按需查询，不注入 GET_CONTROLLERS / HOME_OVERVIEW） */
export const CONTROLLER_WORKFLOW_CONCURRENCY_FIELDS = gql`
  fragment ControllerWorkflowConcurrencyFields on Controller {
    id
    status
    maxConcurrentWorkflows
    workflowConcurrency {
      maxConcurrentWorkflows
      activeWorkflowCount
      queuedWorkflowCount
      slotsAvailable
      queue {
        workflowInstanceId
        workflowInstanceName
        queuedAt
        position
      }
    }
  }
`

export const GET_CONTROLLER_WORKFLOW_CONCURRENCY = gql`
  query GetControllerWorkflowConcurrency($controllerId: ID!) {
    controller(id: $controllerId) {
      ...ControllerWorkflowConcurrencyFields
    }
  }
  ${CONTROLLER_WORKFLOW_CONCURRENCY_FIELDS}
`
