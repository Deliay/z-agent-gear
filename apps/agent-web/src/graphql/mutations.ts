import { gql } from '@apollo/client'
import { CLOUD_HOST_SETUP_OPERATION_FIELDS, CLOUD_STORAGE_FIELDS, CONTROLLER_WORKFLOW_CONCURRENCY_FIELDS } from './queries'
import { SESSION_GIT_STATUS_FIELDS } from './git-changes'

export const CREATE_PROVIDER = gql`
  mutation CreateProvider($input: ProviderInput!) {
    createProvider(input: $input) {
      id
      name
      type
      endpoint
      credentialType
      credentialValue
      isEnabled
      models {
        id
        name
        isEnabled
        sortOrder
      }
      createdAt
      updatedAt
    }
  }
`

export const UPDATE_PROVIDER = gql`
  mutation UpdateProvider($id: ID!, $input: ProviderInput!) {
    updateProvider(id: $id, input: $input) {
      id
      name
      type
      endpoint
      credentialType
      credentialValue
      isEnabled
      models {
        id
        name
        isEnabled
        sortOrder
      }
      createdAt
      updatedAt
    }
  }
`

export const DELETE_PROVIDER = gql`
  mutation DeleteProvider($id: ID!) {
    deleteProvider(id: $id)
  }
`

export const TOGGLE_PROVIDER = gql`
  mutation ToggleProvider($id: ID!) {
    toggleProvider(id: $id) {
      id
      isEnabled
      models {
        id
        isEnabled
      }
    }
  }
`

export const BATCH_ENABLE_PROVIDERS = gql`
  mutation BatchEnableProviders($ids: [ID!]!) {
    batchEnableProviders(ids: $ids) {
      successCount
    }
  }
`

export const BATCH_DISABLE_PROVIDERS = gql`
  mutation BatchDisableProviders($ids: [ID!]!) {
    batchDisableProviders(ids: $ids) {
      successCount
    }
  }
`

export const BATCH_DELETE_PROVIDERS = gql`
  mutation BatchDeleteProviders($ids: [ID!]!) {
    batchDeleteProviders(ids: $ids) {
      successCount
    }
  }
`

export const CREATE_CUSTOM_MODEL = gql`
  mutation CreateCustomModel($input: CustomModelInput!) {
    createCustomModel(input: $input) {
      id
      providerId
      name
      isCustom
      isEnabled
      sortOrder
      contextLength
    }
  }
`

export const UPDATE_MODEL_CONTEXT_LENGTH = gql`
  mutation UpdateModelContextLength($modelId: ID!, $contextLength: Int) {
    updateModelContextLength(modelId: $modelId, contextLength: $contextLength) {
      id
      contextLength
    }
  }
`

export const DELETE_CUSTOM_MODEL = gql`
  mutation DeleteCustomModel($id: ID!) {
    deleteCustomModel(id: $id) {
      id
    }
  }
`

export const TOGGLE_MODEL = gql`
  mutation ToggleModel($id: ID!) {
    toggleModel(id: $id) {
      id
      isEnabled
    }
  }
`

export const UPDATE_MODEL_SORT_ORDER = gql`
  mutation UpdateModelSortOrder($ids: [ID!]!) {
    updateModelSortOrder(ids: $ids) {
      id
      sortOrder
    }
  }
`

export const CREATE_SESSION = gql`
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) {
      session {
        id
        userId
        controllerId
        controllerName
        acpServerType
        status
        protocolMode
        terminalTakeoverActive
        tuiAttachAvailable
        cliAttentionActive
        cliAttentionMessage
        externalSessionId
        cwd
        archived
        createdAt
        updatedAt
        endedAt
      }
    }
  }
`

export const FORK_SESSION = gql`
  mutation ForkSession($input: ForkSessionInput!) {
    forkSession(input: $input) {
      session {
        id
        title
        status
        controllerId
        acpServerType
        forkedFromSessionId
      }
    }
  }
`

export const HANDOFF_SESSION = gql`
  mutation HandoffSession($input: HandoffSessionInput!) {
    handoffSession(input: $input) {
      session {
        id
        title
        status
        controllerId
        acpServerType
        cwd
        worktreePath
        handedOffFromSessionId
      }
    }
  }
`

export const UPDATE_SESSION_TITLE = gql`
  mutation UpdateSessionTitle($input: UpdateSessionTitleInput!) {
    updateSessionTitle(input: $input) {
      session {
        id
        title
      }
      syncedToAgent
    }
  }
`

export const CREATE_WORKING_DIRECTORY = gql`
  mutation CreateWorkingDirectory($input: CreateWorkingDirectoryInput!) {
    createWorkingDirectory(input: $input) {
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

export const DELETE_WORKING_DIRECTORY = gql`
  mutation DeleteWorkingDirectory($id: ID!) {
    deleteWorkingDirectory(id: $id)
  }
`

export const CLEAR_WORKING_DIRECTORIES = gql`
  mutation ClearWorkingDirectories($controllerId: ID!) {
    clearWorkingDirectories(controllerId: $controllerId)
  }
`

export const TOGGLE_WORKING_DIRECTORY = gql`
  mutation ToggleWorkingDirectory($id: ID!) {
    toggleWorkingDirectory(id: $id) {
      id
      isEnabled
    }
  }
`

export const CLOSE_SESSION = gql`
  mutation CloseSession($id: ID!) {
    closeSession(id: $id)
  }
`

export const DELETE_SESSION = gql`
  mutation DeleteSession($id: ID!) {
    deleteSession(id: $id)
  }
`

/** 归档/取消归档会话（仅分组展示差异，不终止进程）；工作流节点会话服务端拒绝 */
export const ARCHIVE_SESSION = gql`
  mutation ArchiveSession($id: ID!, $archived: Boolean!) {
    archiveSession(id: $id, archived: $archived)
  }
`

/** ACP 认证提交（#628）：失败走 {success:false, authRequired:true, error}，超时文案由服务端给出 */
export const AUTHENTICATE_ACP_SESSION = gql`
  mutation AuthenticateAcpSession($sessionId: ID!, $methodId: String!, $input: JSON) {
    authenticateAcpSession(sessionId: $sessionId, methodId: $methodId, input: $input) {
      success
      authRequired
      error
    }
  }
`

/** ACP 登出（#628）：成功 true；失败/超时抛 GraphQL error（文案逐字展示） */
export const LOGOUT_ACP_SESSION = gql`
  mutation LogoutAcpSession($sessionId: ID!) {
    logoutAcpSession(sessionId: $sessionId)
  }
`

/**
 * 删除工作目录影响预查询：将连带归档的普通会话数（删除/清空确认提示，与实际归档同口径）。
 * 契约位置为 Mutation（`contracts/agent-session.graphql`），必须经 `useMutation` 执行。
 */
export const WORKING_DIRECTORY_ARCHIVE_IMPACT = gql`
  mutation WorkingDirectoryArchiveImpact($id: ID!) {
    workingDirectoryArchiveImpact(id: $id) {
      sessionCount
    }
  }
`

export const DELETE_HISTORY_SESSION = gql`
  mutation DeleteHistorySession($sessionId: ID!, $syncAgent: Boolean) {
    deleteHistorySession(sessionId: $sessionId, syncAgent: $syncAgent) {
      success
      syncedToAgent
      error
    }
  }
`

export const SEND_SESSION_MESSAGE = gql`
  mutation SendSessionMessage($sessionId: ID!, $content: String!, $type: AcpMessageType, $parts: [PromptPartInput!], $attachments: [MessageAttachmentInput!]) {
    sendSessionMessage(sessionId: $sessionId, content: $content, type: $type, parts: $parts, attachments: $attachments) {
      id
      sessionId
      direction
      type
      content
      metadata
      createdAt
    }
  }
`

/** 签发交互式 PTY 一次性接入令牌（每个终端 Tab 独立申请，令牌不可复用） */
export const CREATE_SESSION_PTY_TOKEN = gql`
  mutation CreateSessionPtyToken($sessionId: ID!) {
    createSessionPtyToken(sessionId: $sessionId) {
      token
      endpoint
      ptyId
      sessionId
      controllerId
      cwd
      expiresAt
      launchMode
      attach
    }
  }
`

/** 轨道 A：开始终端接管（服务端挂起原 ACP 进程后签发 TUI_ATTACH 一次性令牌） */
export const BEGIN_SESSION_TERMINAL_TAKEOVER = gql`
  mutation BeginSessionTerminalTakeover($sessionId: ID!) {
    beginSessionTerminalTakeover(sessionId: $sessionId) {
      session {
        id
        protocolMode
        terminalTakeoverActive
        tuiAttachAvailable
        cliAttentionActive
        cliAttentionMessage
        status
      }
      ptyToken {
        token
        endpoint
        ptyId
        sessionId
        controllerId
        cwd
        expiresAt
        launchMode
        attach
      }
    }
  }
`

/** 轨道 A：结束终端接管（服务端清理 TUI 进程并恢复 Chat） */
export const END_SESSION_TERMINAL_TAKEOVER = gql`
  mutation EndSessionTerminalTakeover($sessionId: ID!) {
    endSessionTerminalTakeover(sessionId: $sessionId) {
      success
      resumed
      error
      session {
        id
        protocolMode
        terminalTakeoverActive
        tuiAttachAvailable
        cliAttentionActive
        cliAttentionMessage
        status
      }
    }
  }
`

export const CANCEL_GENERATION = gql`
  mutation CancelGeneration($sessionId: ID!) {
    cancelGeneration(sessionId: $sessionId)
  }
`

/** 入队（运行态主操作；空闲态入队即由派发器立即消费） */
export const ENQUEUE_SESSION_PROMPT = gql`
  mutation EnqueueSessionPrompt(
    $sessionId: ID!
    $content: String!
    $parts: [PromptPartInput!]
  ) {
    enqueueSessionPrompt(
      sessionId: $sessionId
      content: $content
      parts: $parts
    ) {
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

/** 编辑排队内容（仅 PENDING；parts 缺省=保留非文本片段，显式 [] = 清空片段走纯文本） */
export const UPDATE_QUEUED_PROMPT = gql`
  mutation UpdateQueuedPrompt(
    $sessionId: ID!
    $queuedPromptId: ID!
    $content: String!
    $parts: [PromptPartInput!]
  ) {
    updateQueuedPrompt(
      sessionId: $sessionId
      queuedPromptId: $queuedPromptId
      content: $content
      parts: $parts
    ) {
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

/** 删除排队项（PENDING → CANCELLED 软取消） */
export const REMOVE_QUEUED_PROMPT = gql`
  mutation RemoveQueuedPrompt($sessionId: ID!, $queuedPromptId: ID!) {
    removeQueuedPrompt(sessionId: $sessionId, queuedPromptId: $queuedPromptId)
  }
`

/** 运行中纠偏：新建 STEER 项或将既有 PENDING 项提升为 STEER */
export const STEER_SESSION = gql`
  mutation SteerSession(
    $sessionId: ID!
    $content: String
    $parts: [PromptPartInput!]
    $queuedPromptId: ID
  ) {
    steerSession(
      sessionId: $sessionId
      content: $content
      parts: $parts
      queuedPromptId: $queuedPromptId
    ) {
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

/** 恢复确认「继续发送」/ 手动立即派发：STEER 优先 + FIFO 派发队首一条；无可派发返回 null */
export const DISPATCH_QUEUED_PROMPT = gql`
  mutation DispatchQueuedPrompt($sessionId: ID!) {
    dispatchQueuedPrompt(sessionId: $sessionId) {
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

/** 中止指定终端进程（只中止该终端，不影响会话其他工作） */
export const CANCEL_SESSION_TERMINAL = gql`
  mutation CancelSessionTerminal($sessionId: ID!, $terminalId: String!) {
    cancelSessionTerminal(sessionId: $sessionId, terminalId: $terminalId) {
      success
      errorCode
      message
      terminal {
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
  }
`

export const RESUME_SESSION = gql`
  mutation ResumeSession($id: ID!) {
    resumeSession(id: $id) {
      success
      status
      error
    }
  }
`

export const SET_SESSION_MODE = gql`
  mutation SetSessionMode($sessionId: ID!, $modeId: String!) {
    setSessionMode(sessionId: $sessionId, modeId: $modeId)
  }
`

export const SET_SESSION_MODEL = gql`
  mutation SetSessionModel($sessionId: ID!, $modelId: String!) {
    setSessionModel(sessionId: $sessionId, modelId: $modelId)
  }
`;

export const SET_SESSION_CONFIG_OPTION = gql`
  mutation SetSessionConfigOption($sessionId: ID!, $configId: String!, $value: String!) {
    setSessionConfigOption(sessionId: $sessionId, configId: $configId, value: $value)
  }
`;

export const IMPORT_HISTORY_SESSIONS = gql`
  mutation ImportHistorySessions($controllerId: ID!, $workingDirectoryId: ID!, $acpServerType: String = "opencode", $sessionIds: [String!]!) {
    importHistorySessions(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, acpServerType: $acpServerType, sessionIds: $sessionIds) {
      sessionId
      acpSessionId
      title
      success
      error
      messageCount
    }
  }
`

export const REFRESH_ACP_CAPABILITIES = gql`
  mutation RefreshAcpCapabilities($controllerId: ID!) {
    refreshAcpCapabilities(controllerId: $controllerId) {
      type
      available
      version
      checkedAt
    }
  }
`

export const INIT_GIT_REPO = gql`
  mutation InitGitRepo($controllerId: ID!, $workingDirectoryId: ID!) {
    initGitRepo(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId)
  }
`

export const SET_WORKING_DIRECTORY_DEFAULT_BRANCH = gql`
  mutation SetWorkingDirectoryDefaultBranch($id: ID!, $defaultBranch: String!) {
    setWorkingDirectoryDefaultBranch(id: $id, defaultBranch: $defaultBranch) {
      id
      defaultBranch
    }
  }
`

export const SET_CONTROLLER_WORKTREE_DIR = gql`
  mutation SetControllerWorktreeDir($controllerId: ID!, $worktreeDir: String!) {
    setControllerWorktreeDir(controllerId: $controllerId, worktreeDir: $worktreeDir) {
      id
      worktreeDir
    }
  }
`

export const CREATE_FOLDER = gql`
  mutation CreateFolder($controllerId: ID!, $parentPath: String!, $folderName: String!) {
    createFolder(controllerId: $controllerId, parentPath: $parentPath, folderName: $folderName) {
      name
      path
    }
  }
`

export const CREATE_GATEWAY = gql`
  mutation CreateGateway($controllerId: ID!, $name: String!, $port: Int!) {
    createGateway(controllerId: $controllerId, name: $name, port: $port) {
      id
      controllerId
      name
      port
      status
      createdAt
      endpoint
    }
  }
`

/** 为会话内「应用预览」签发绑定当前用户/租户/工作区与目标网关的短时预览令牌 */
export const CREATE_GATEWAY_PREVIEW_TOKEN = gql`
  mutation CreateGatewayPreviewToken($sessionId: ID, $controllerId: ID!, $gatewayName: String!) {
    createGatewayPreviewToken(sessionId: $sessionId, controllerId: $controllerId, gatewayName: $gatewayName) {
      token
      previewNonce
      basePath
      endpoint
      expiresAt
    }
  }
`

export const DELETE_GATEWAY = gql`
  mutation DeleteGateway($controllerId: ID!, $name: String!) {
    deleteGateway(controllerId: $controllerId, name: $name)
  }
`

export const RESPOND_PERMISSION = gql`
  mutation RespondPermission($requestId: String!, $outcome: String!, $optionId: String) {
    respondPermission(requestId: $requestId, outcome: $outcome, optionId: $optionId)
  }
`

export const RESPOND_ELICITATION = gql`
  mutation RespondElicitation($requestId: String!, $action: ElicitationAction!, $values: JSON) {
    respondElicitation(requestId: $requestId, action: $action, values: $values)
  }
`

export const RESPOND_HARNESS_LOGIN = gql`
  mutation RespondHarnessLogin($requestId: String!, $action: HarnessLoginAction!) {
    respondHarnessLogin(requestId: $requestId, action: $action)
  }
`

export const MARK_TODO_READ = gql`
  mutation MarkTodoRead($todoId: ID!) {
    markTodoRead(todoId: $todoId)
  }
`

export const MARK_ALL_TODO_READ = gql`
  mutation MarkAllTodoRead {
    markAllTodoRead
  }
`

export const UPDATE_PERMISSION_TIMEOUT = gql`
  mutation UpdatePermissionTimeout($sessionId: ID, $timeoutAction: PermissionTimeoutAction!) {
    updatePermissionTimeout(sessionId: $sessionId, timeoutAction: $timeoutAction)
  }
`

export const UNBIND_GITHUB_ACCOUNT = gql`
  mutation UnbindGitHubAccount($accountId: ID!) {
    unbindGitHubAccount(accountId: $accountId)
  }
`

/** 保存当前成员的提交人设置（仅 committerType / customName / customEmail） */
export const UPDATE_COMMIT_SETTINGS = gql`
  mutation UpdateCommitSettings($input: CommitSettingsInput!) {
    updateCommitSettings(input: $input) {
      committerType
      customName
      customEmail
      commitWithBot
    }
  }
`

export const REFRESH_GITHUB_INSTALLATIONS = gql`
  mutation RefreshGitHubInstallations($accountId: ID!) {
    refreshGitHubInstallations(accountId: $accountId) {
      id
      installations {
        id
        repos {
          id
          repoName
          fullName
          permissions {
            read
            write
          }
        }
      }
    }
  }
`

export const UPDATE_GLOBAL_PERMISSION_TIMEOUT = gql`
  mutation UpdateGlobalPermissionTimeout($timeoutAction: GlobalPermissionTimeoutAction!) {
    updateGlobalPermissionTimeout(timeoutAction: $timeoutAction)
  }
`

export const DELETE_WORKTREE = gql`
  mutation DeleteWorktree($controllerId: ID!, $workingDirectoryId: ID!, $worktreePath: String!) {
    deleteWorktree(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, worktreePath: $worktreePath) {
      success
      closedSessionIds
      failures {
        sessionId
        error
      }
      error
    }
  }
`

export const SET_MCP_SERVER_ENABLED = gql`
  mutation SetMcpServerEnabled($id: ID!, $enabled: Boolean!) {
    setMcpServerEnabled(id: $id, enabled: $enabled) {
      id
      name
      enabled
      status
    }
  }
`

export const REGENERATE_CONTROLLER_KEY = gql`
  mutation RegenerateControllerKey($input: RegenerateControllerKeyInput!) {
    regenerateControllerKey(input: $input) {
      key {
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
      rawKey
    }
  }
`

// ---------- 云容器（contracts/cloud-host.graphql） ----------

export const CREATE_CLOUD_HOST = gql`
  mutation CreateCloudHost($input: CreateCloudHostInput!) {
    createCloudHost(input: $input) {
      id
      name
      controllerId
      status
      containerKey
      containerDisplayName
      harnessTypes
      defaultSessionId
      activeSessionCount
      failureReason
      deletedAt
      hasDefaultWorkingDirectory
    }
  }
`

export const STOP_CLOUD_HOST = gql`
  mutation StopCloudHost($id: ID!, $force: Boolean, $archiveStorage: Boolean) {
    stopCloudHost(id: $id, force: $force, archiveStorage: $archiveStorage) {
      id
      name
      controllerId
      status
      harnessTypes
      defaultSessionId
      activeSessionCount
      failureReason
      deletedAt
    }
  }
`

export const DELETE_CLOUD_HOST = gql`
  mutation DeleteCloudHost($id: ID!) {
    deleteCloudHost(id: $id)
  }
`

export const UPGRADE_CLOUD_HOST_AGENT_GEAR = gql`
  mutation UpgradeCloudHostAgentGear($controllerId: ID!) {
    upgradeCloudHostAgentGear(controllerId: $controllerId) {
      accepted
    }
  }
`

export const INSTALL_CLOUD_HOST_WORKLOAD = gql`
  mutation InstallCloudHostWorkload($input: InstallCloudHostWorkloadInput!) {
    installCloudHostWorkload(input: $input) {
      ...CloudHostSetupOperationFields
    }
  }
  ${CLOUD_HOST_SETUP_OPERATION_FIELDS}
`

export const SETUP_CLOUD_HOST_GITHUB_PROJECT = gql`
  mutation SetupCloudHostGithubProject($input: SetupCloudHostGithubProjectInput!) {
    setupCloudHostGithubProject(input: $input) {
      ...CloudHostSetupOperationFields
    }
  }
  ${CLOUD_HOST_SETUP_OPERATION_FIELDS}
`

export const RETRY_CLOUD_HOST_SETUP_OPERATION = gql`
  mutation RetryCloudHostSetupOperation($id: ID!) {
    retryCloudHostSetupOperation(id: $id) {
      ...CloudHostSetupOperationFields
    }
  }
  ${CLOUD_HOST_SETUP_OPERATION_FIELDS}
`

// ---------- 云存储（contracts/cloud-storage.graphql） ----------

export const CREATE_CLOUD_STORAGE = gql`
  mutation CreateCloudStorage($input: CreateCloudStorageInput!) {
    createCloudStorage(input: $input) {
      ...CloudStorageFields
    }
  }
  ${CLOUD_STORAGE_FIELDS}
`

export const DESTROY_CLOUD_STORAGE = gql`
  mutation DestroyCloudStorage($id: ID!) {
    destroyCloudStorage(id: $id) {
      ...CloudStorageFields
    }
  }
  ${CLOUD_STORAGE_FIELDS}
`

export const RETRY_CLOUD_STORAGE_ARCHIVE = gql`
  mutation RetryCloudStorageArchive($id: ID!) {
    retryCloudStorageArchive(id: $id) {
      ...CloudStorageFields
    }
  }
  ${CLOUD_STORAGE_FIELDS}
`

export const REFRESH_CLOUD_STORAGE_USAGE = gql`
  mutation RefreshCloudStorageUsage($id: ID!) {
    refreshCloudStorageUsage(id: $id) {
      ...CloudStorageFields
    }
  }
  ${CLOUD_STORAGE_FIELDS}
`

export const ARCHIVE_CLOUD_STORAGE = gql`
  mutation ArchiveCloudStorage($id: ID!) {
    archiveCloudStorage(id: $id) {
      ...CloudStorageFields
    }
  }
  ${CLOUD_STORAGE_FIELDS}
`

export const RESTORE_CLOUD_STORAGE_TO_ARCHIVE = gql`
  mutation RestoreCloudStorageToArchive($id: ID!) {
    restoreCloudStorageToArchive(id: $id) {
      ...CloudStorageFields
    }
  }
  ${CLOUD_STORAGE_FIELDS}
`

export const FORK_CLOUD_STORAGE = gql`
  mutation ForkCloudStorage($id: ID!, $input: ForkCloudStorageInput!) {
    forkCloudStorage(id: $id, input: $input) {
      ...CloudStorageFields
    }
  }
  ${CLOUD_STORAGE_FIELDS}
`

// ---------- 控制器默认 MCP / ACP 选项刷新 ----------

export const SET_CONTROLLER_DEFAULT_MCP = gql`
  mutation SetControllerDefaultMcp(
    $controllerId: ID!
    $useAllEnabled: Boolean!
    $serverIds: [ID!]
    $customMcpServerIds: [ID!]
  ) {
    setControllerDefaultMcp(
      controllerId: $controllerId
      useAllEnabled: $useAllEnabled
      serverIds: $serverIds
      customMcpServerIds: $customMcpServerIds
    ) {
      id
      defaultMcp {
        useAllEnabled
        serverIds
        customMcpServerIds
      }
    }
  }
`

export const REFRESH_ACP_SERVER_OPTIONS = gql`
  mutation RefreshAcpServerOptions($controllerId: ID!, $acpServerType: String!) {
    refreshAcpServerOptions(controllerId: $controllerId, acpServerType: $acpServerType) {
      modes { id name description }
      models { id name provider }
      currentModeId
      currentModelId
      probedAt
    }
  }
`

// ---------- 我的费用（contracts/billing.graphql） ----------

export const CREATE_MY_BILLING_API_KEY = gql`
  mutation CreateMyBillingApiKey($name: String!) {
    createMyBillingApiKey(name: $name) {
      apiKey { id name keyPrefix status lastUsedAt createdAt }
      secret
    }
  }
`

export const REVOKE_MY_BILLING_API_KEY = gql`
  mutation RevokeMyBillingApiKey($id: ID!) {
    revokeMyBillingApiKey(id: $id) {
      id
      name
      keyPrefix
      status
      lastUsedAt
      createdAt
    }
  }
`

export const CREATE_CLOUD_HOST_ISSUES_LINKAGE = gql`
  mutation CreateCloudHostIssuesLinkage($input: CloudHostIssuesLinkageInput!) {
    createCloudHostIssuesLinkage(input: $input) {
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

export const UPDATE_CLOUD_HOST_ISSUES_LINKAGE = gql`
  mutation UpdateCloudHostIssuesLinkage($id: ID!, $input: CloudHostIssuesLinkageInput!) {
    updateCloudHostIssuesLinkage(id: $id, input: $input) {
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

export const DELETE_CLOUD_HOST_ISSUES_LINKAGE = gql`
  mutation DeleteCloudHostIssuesLinkage($id: ID!) {
    deleteCloudHostIssuesLinkage(id: $id)
  }
`

export const CLEANUP_CLOUD_HOST_ISSUES_LABELS = gql`
  mutation CleanupCloudHostIssuesLabels($controllerId: ID!) {
    cleanupCloudHostIssuesLabels(controllerId: $controllerId) {
      deleted
      failed
    }
  }
`

// ---------- 多租户二期：工作区 CRUD / 成员管理（仅租户 admin） ----------

const WORKSPACE_FIELDS = gql`
  fragment WorkspaceFields on Workspace {
    id
    name
    type
    tenant {
      id
      name
      type
      memberCount
    }
    memberCount
    myRole
    readOnly
    createdAt
  }
`

export const CREATE_TENANT_WORKSPACE = gql`
  mutation CreateTenantWorkspace($name: String!) {
    createTenantWorkspace(name: $name) {
      ...WorkspaceFields
    }
  }
  ${WORKSPACE_FIELDS}
`

export const RENAME_TENANT_WORKSPACE = gql`
  mutation RenameTenantWorkspace($id: ID!, $name: String!) {
    renameTenantWorkspace(id: $id, name: $name) {
      ...WorkspaceFields
    }
  }
  ${WORKSPACE_FIELDS}
`

export const DELETE_TENANT_WORKSPACE = gql`
  mutation DeleteTenantWorkspace($id: ID!) {
    deleteTenantWorkspace(id: $id)
  }
`

export const ADD_WORKSPACE_MEMBER = gql`
  mutation AddWorkspaceMember($workspaceId: ID!, $userId: ID!) {
    addTenantWorkspaceMember(workspaceId: $workspaceId, userId: $userId) {
      ...WorkspaceFields
    }
  }
  ${WORKSPACE_FIELDS}
`

export const REMOVE_WORKSPACE_MEMBER = gql`
  mutation RemoveWorkspaceMember($workspaceId: ID!, $userId: ID!) {
    removeTenantWorkspaceMember(workspaceId: $workspaceId, userId: $userId) {
      ...WorkspaceFields
    }
  }
  ${WORKSPACE_FIELDS}
`

export const ADD_TENANT_MEMBER = gql`
  mutation AddTenantMember($tenantId: ID!, $username: String!, $role: TenantRole) {
    addTenantMember(tenantId: $tenantId, username: $username, role: $role) {
      id
      name
      username
      role
      createdAt
    }
  }
`

export const REMOVE_TENANT_MEMBER = gql`
  mutation RemoveTenantMember($tenantId: ID!, $userId: ID!) {
    removeTenantMember(tenantId: $tenantId, userId: $userId)
  }
`

export const CHANGE_TENANT_MEMBER_ROLE = gql`
  mutation ChangeTenantMemberRole($tenantId: ID!, $userId: ID!, $role: TenantRole!) {
    changeTenantMemberRole(tenantId: $tenantId, userId: $userId, role: $role) {
      id
      name
      username
      role
      createdAt
    }
  }
`

// ---------- MCP+Valut 功能迭代：Valut / 自定义 MCP（contracts/valut.graphql、contracts/custom-mcp.graphql） ----------

/** Valut 条目出参（**无 value 字段**——安全红线，编辑=重写新值不回显）。 */
const VALUT_ENTRY_FIELDS = gql`
  fragment ValutEntryFields on ValutEntry {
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
`

export const CREATE_VALUT_ENTRY = gql`
  mutation CreateValutEntry($input: CreateValutEntryInput!) {
    createValutEntry(input: $input) {
      ...ValutEntryFields
    }
  }
  ${VALUT_ENTRY_FIELDS}
`

export const UPDATE_VALUT_ENTRY = gql`
  mutation UpdateValutEntry($id: ID!, $value: String!) {
    updateValutEntry(id: $id, value: $value) {
      ...ValutEntryFields
    }
  }
  ${VALUT_ENTRY_FIELDS}
`

export const DELETE_VALUT_ENTRY = gql`
  mutation DeleteValutEntry($id: ID!) {
    deleteValutEntry(id: $id)
  }
`

const CUSTOM_MCP_SERVER_FIELDS = gql`
  fragment CustomMcpServerFields on CustomMcpServer {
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
`

export const CREATE_CUSTOM_MCP_SERVER = gql`
  mutation CreateCustomMcpServer($input: CreateCustomMcpServerInput!) {
    createCustomMcpServer(input: $input) {
      ...CustomMcpServerFields
    }
  }
  ${CUSTOM_MCP_SERVER_FIELDS}
`

export const UPDATE_CUSTOM_MCP_SERVER = gql`
  mutation UpdateCustomMcpServer($id: ID!, $input: UpdateCustomMcpServerInput!) {
    updateCustomMcpServer(id: $id, input: $input) {
      ...CustomMcpServerFields
    }
  }
  ${CUSTOM_MCP_SERVER_FIELDS}
`

export const DELETE_CUSTOM_MCP_SERVER = gql`
  mutation DeleteCustomMcpServer($id: ID!) {
    deleteCustomMcpServer(id: $id)
  }
`

const AUTH_PAYLOAD_FIELDS = gql`
  fragment AuthPayloadFields on AuthPayload {
    token
    user {
      id
      name
      tenant {
        id
        name
        type
        memberCount
      }
    }
  }
`

/** 身份选择页：绑定已有帐号（验密后建立绑定并登录）。 */
export const BIND_EXTERNAL_LOGIN_WITH_PASSWORD = gql`
  mutation BindExternalLoginWithPassword(
    $pendingToken: String!
    $username: String!
    $password: String!
  ) {
    bindExternalLoginWithPassword(
      pendingToken: $pendingToken
      username: $username
      password: $password
    ) {
      ...AuthPayloadFields
    }
  }
  ${AUTH_PAYLOAD_FIELDS}
`

/** 身份选择页：创建新帐号（沿用原自动开户）。 */
export const PROVISION_EXTERNAL_LOGIN = gql`
  mutation ProvisionExternalLogin($pendingToken: String!) {
    provisionExternalLogin(pendingToken: $pendingToken) {
      ...AuthPayloadFields
    }
  }
  ${AUTH_PAYLOAD_FIELDS}
`

/** 设置页：为当前用户签发前台绑定票据（600s）。 */
export const CREATE_FRONT_BIND_TICKET = gql`
  mutation CreateFrontBindTicket($providerId: ID!) {
    createFrontBindTicket(providerId: $providerId)
  }
`

/** 设置页：解绑本人一条第三方登录绑定。 */
export const UNBIND_EXTERNAL_LOGIN = gql`
  mutation UnbindExternalLogin($id: ID!) {
    unbindExternalLogin(id: $id)
  }
`

/** 设置页：主动发起 Harness 登录（返回发起回执，终态经 SSE 收敛）。 */
export const START_HARNESS_LOGIN = gql`
  mutation StartHarnessLogin($input: StartHarnessLoginInput!) {
    startHarnessLogin(input: $input) {
      requestId
      dispatched
    }
  }
`

/** 设置页：主动登出 Harness。 */
export const LOGOUT_HARNESS = gql`
  mutation LogoutHarness($input: LogoutHarnessInput!) {
    logoutHarness(input: $input) {
      requestId
      success
    }
  }
`

/** 回滚到指定轮次快照（仅 idling；返回 pre-revert 撤销点与目标轮次原文） */
export const REVERT_SESSION_TO_CHECKPOINT = gql`
  mutation RevertSessionToCheckpoint(
    $sessionId: ID!
    $checkpointId: ID!
    $mode: CheckpointRevertMode!
  ) {
    revertSessionToCheckpoint(
      sessionId: $sessionId
      checkpointId: $checkpointId
      mode: $mode
    ) {
      success
      preRevertCheckpointId
      restoredPromptText
      error
    }
  }
`

/** 撤销回滚（仅 CODE_ONLY 的 pre-revert 保护快照） */
export const UNDO_CHECKPOINT_REVERT = gql`
  mutation UndoCheckpointRevert($sessionId: ID!, $preRevertCheckpointId: ID!) {
    undoCheckpointRevert(
      sessionId: $sessionId
      preRevertCheckpointId: $preRevertCheckpointId
    )
  }
`

/** AI 生成提交说明（仅可写会话；结果仅建议稿，可编辑后提交）。 */
export const GENERATE_SESSION_COMMIT_MESSAGE = gql`
  mutation GenerateSessionCommitMessage($sessionId: ID!, $scope: GitDiffScope) {
    generateSessionCommitMessage(sessionId: $sessionId, scope: $scope) {
      message
      model
      truncatedInput
    }
  }
`

/** 暂存 / 取消暂存（成功后返回最新状态，清单与角标原子刷新）。 */
export const STAGE_SESSION_GIT_FILES = gql`
  ${SESSION_GIT_STATUS_FIELDS}
  mutation StageSessionGitFiles($sessionId: ID!, $paths: [String!]!, $staged: Boolean!) {
    stageSessionGitFiles(sessionId: $sessionId, paths: $paths, staged: $staged) {
      success
      status {
        ...SessionGitStatusFields
      }
      code
      error
    }
  }
`

/** 提交（stageAll 缺省 true = 暂存内容 + 未暂存一并提交）。 */
export const COMMIT_SESSION_CHANGES = gql`
  ${SESSION_GIT_STATUS_FIELDS}
  mutation CommitSessionChanges($sessionId: ID!, $message: String!, $stageAll: Boolean) {
    commitSessionChanges(sessionId: $sessionId, message: $message, stageAll: $stageAll) {
      success
      commitSha
      status {
        ...SessionGitStatusFields
      }
      code
      error
    }
  }
`

/** 推送当前分支（无 force 面；默认分支硬禁强推）。 */
export const PUSH_SESSION_BRANCH = gql`
  mutation PushSessionBranch($sessionId: ID!) {
    pushSessionBranch(sessionId: $sessionId) {
      success
      branch
      remote
      ahead
      behind
      code
      error
    }
  }
`

/** 创建 PR（幂等：分支已有 open PR 时 created=false 并返回既有事实）。 */
export const CREATE_SESSION_PULL_REQUEST = gql`
  mutation CreateSessionPullRequest(
    $sessionId: ID!
    $title: String!
    $body: String
    $baseBranch: String
    $draft: Boolean
  ) {
    createSessionPullRequest(
      sessionId: $sessionId
      title: $title
      body: $body
      baseBranch: $baseBranch
      draft: $draft
    ) {
      success
      created
      pullRequest {
        number
        url
        title
        state
        draft
        baseBranch
        headBranch
        source
      }
      code
      error
    }
  }
`

export const REGISTER_PUSH_SUBSCRIPTION = gql`
  mutation RegisterPushSubscription($input: RegisterPushSubscriptionInput!) {
    registerPushSubscription(input: $input) {
      id
      userAgent
      createdAt
      lastUsedAt
    }
  }
`

export const UNREGISTER_PUSH_SUBSCRIPTION = gql`
  mutation UnregisterPushSubscription($endpoint: String!) {
    unregisterPushSubscription(endpoint: $endpoint)
  }
`

export const TEST_PUSH_NOTIFICATION = gql`
  mutation TestPushNotification {
    testPushNotification
  }
`

export const UPDATE_NOTIFICATION_PREFERENCES = gql`
  mutation UpdateNotificationPreferences($input: NotificationPreferencesInput!) {
    updateNotificationPreferences(input: $input) {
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
  }
`

export const TOUCH_NOTIFICATION_ACTIVITY = gql`
  mutation TouchNotificationActivity($visible: Boolean!) {
    touchNotificationActivity(visible: $visible)
  }
`

export const CREATE_WEBHOOK_ENDPOINT = gql`
  mutation CreateWebhookEndpoint($input: CreateWebhookEndpointInput!) {
    createWebhookEndpoint(input: $input) {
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
`

export const UPDATE_WEBHOOK_ENDPOINT = gql`
  mutation UpdateWebhookEndpoint($id: ID!, $input: UpdateWebhookEndpointInput!) {
    updateWebhookEndpoint(id: $id, input: $input) {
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
`

export const DELETE_WEBHOOK_ENDPOINT = gql`
  mutation DeleteWebhookEndpoint($id: ID!) {
    deleteWebhookEndpoint(id: $id)
  }
`

export const TEST_WEBHOOK_ENDPOINT = gql`
  mutation TestWebhookEndpoint($id: ID!) {
    testWebhookEndpoint(id: $id) {
      success
      statusCode
      error
      durationMs
    }
  }
`

/** 设置控制器最大同时执行工作流数（1~100 整数；保存后后端热生效并唤醒排队调度） */
export const SET_CONTROLLER_MAX_CONCURRENT_WORKFLOWS = gql`
  mutation SetControllerMaxConcurrentWorkflows($controllerId: ID!, $maxConcurrentWorkflows: Int!) {
    setControllerMaxConcurrentWorkflows(
      controllerId: $controllerId
      maxConcurrentWorkflows: $maxConcurrentWorkflows
    ) {
      ...ControllerWorkflowConcurrencyFields
    }
  }
  ${CONTROLLER_WORKFLOW_CONCURRENCY_FIELDS}
`
