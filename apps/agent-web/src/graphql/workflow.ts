import { gql } from '@apollo/client'

// 对齐 contracts/workflow.graphql（已定稿契约）

export type WorkflowNodeType = 'HUMAN' | 'AI' | 'FLAG'

/**
 * AI 节点打回/返工会话行为（仅 AI 节点有意义；HUMAN/FLAG 恒 null）
 * - NEW_SESSION：拉起全新会话
 * - ORIGINAL_SESSION：继续使用原始会话（resume 原会话）
 */
export type WorkflowNodeSessionBehavior = 'NEW_SESSION' | 'ORIGINAL_SESSION'

export type ResourceCreatedBy = 'HUMAN' | 'AI'

/** 节点会话行为 4 字段（读取侧 `??` 归一，HUMAN/FLAG 恒 null） */
export interface WorkflowNodeSessionBehaviorFields {
  /** 返工时行为：缺省 ORIGINAL_SESSION（=现状） */
  reworkSessionBehavior?: WorkflowNodeSessionBehavior | null
  /** 返工时=原始会话时是否先压缩上下文（缺省 false；仅 ORIGINAL_SESSION 合法） */
  reworkCompactOriginalContext?: boolean | null
  /** 打回后（上游返工完成再次流转到本节点）行为：缺省 NEW_SESSION（=现状） */
  resumeSessionBehavior?: WorkflowNodeSessionBehavior | null
  /** 打回后=原始会话时是否先压缩上下文（缺省 false；仅 ORIGINAL_SESSION 合法） */
  resumeCompactOriginalContext?: boolean | null
}

export type InstantiateSource = 'CONFIGURED' | 'TEMPLATE' | 'BLANK'

/** 资源进程域状态（contracts/resource-scope.graphql） */
export type ResourceScopeStatus =
  | 'NONE'
  | 'PROVISIONING'
  | 'ACTIVE'
  | 'DEGRADED'
  | 'RELEASING'
  | 'RELEASED'
  | 'RELEASE_FAILED'

/** 执行模式：子工作隔离模式 / 普通共享模式 */
export type ResourceScopeIsolationMode = 'SUB_WORKER' | 'SHARED'

/** 根所有者关系：OWNED = 根所有者；INHERITED = 递归继承父级进程域 */
export type ResourceScopeRelation = 'OWNED' | 'INHERITED'

export type ResourceScopeRootKind = 'WORKFLOW' | 'WORKGROUP'

export type ResourceScopeStaleBindingStatus = 'RELEASE_FAILED' | 'RELEASED'

export interface ResourceScopeStaleBindingData {
  controllerId: string
  controllerName: string | null
  status: ResourceScopeStaleBindingStatus
  error: string | null
  recordedAt: string
}

export interface ResourceScopeChildData {
  kind: ResourceScopeRootKind
  id: string
  name: string
}

export interface ResourceScopeRuntimeData {
  cgroupV2: boolean
  dockerProxy: boolean
}

export interface ResourceScopeGatewayData {
  id: string
  controllerId: string
  name: string
  port: number
  status: string
  createdAt: string
  endpoint: string
  resourceScopeId?: string | null
}

export interface ResourceScopeData {
  id: string
  rootKind: ResourceScopeRootKind
  rootId: string
  rootName: string
  controllerId: string
  isolationMode: ResourceScopeIsolationMode
  status: ResourceScopeStatus
  degradeReason: string | null
  releaseError: string | null
  activeSessionCount: number
  children: ResourceScopeChildData[]
  gateways: ResourceScopeGatewayData[]
  staleBindings: ResourceScopeStaleBindingData[]
  canRelease: boolean
  canRetryRelease: boolean
  resourceUnreleased: boolean
  runtime: ResourceScopeRuntimeData | null
  releasedAt: string | null
  createdAt: string
  updatedAt: string
}

/** 已配置工作流来源：PLATFORM（平台模板/空白创建，默认）/ REPO（项目仓库模板） */
export type ConfiguredWorkflowSourceKind = 'PLATFORM' | 'REPO'

/** 已配置工作流优先执行模式（配置级默认偏好，非实例最终模式） */
export type WorkflowIsolationPreference = 'SUB_WORKER_PREFERRED' | 'SHARED'

export type WorkflowNodeStatus =
  | 'INITIALIZING'
  | 'READY'
  /** 排队中：受控执行节点等待控制器并发槽位；不创建会话、不支持人工操作 */
  | 'QUEUED'
  | 'RUNNING'
  | 'DONE'
  | 'REJECT'
  | 'REWORK'
  | 'FAILED'
  /** 中断自动重试 10 次用尽（阻断流程，可重启节点或会话内指示后恢复） */
  | 'RETRY_FAILED'

export interface WorkflowTemplateNodeData extends WorkflowNodeSessionBehaviorFields {
  nodeKey: string
  type: WorkflowNodeType
  name: string
  description: string | null
  stage: string
  prompts: string[] | null
  artifactTitles: string[] | null
  dependsOn: string[]
  requiresWorktree: boolean
  linkUpstreamPullRequest: boolean
  sortOrder: number | null
}

export interface WorkflowTemplateData {
  id: string
  name: string
  description: string | null
  version: number
  nodes: WorkflowTemplateNodeData[]
  isBuiltin: boolean
  createdBy: ResourceCreatedBy
  /** 所属租户工作区；系统内置模板恒为 null（多租户二期） */
  resourceWorkspaceId?: string | null
  createdAt: string
  updatedAt: string
}

export interface AgentNodeConfigData {
  acpServerType: string
  modeId: string | null
  modelId: string | null
  initNewWorktree: boolean
}

export interface ConfiguredWorkflowNodeData extends WorkflowTemplateNodeData {
  agentConfig: AgentNodeConfigData | null
  sortOrder: number | null
}

export interface ConfiguredWorkflowData {
  id: string
  name: string
  controllerId: string
  /** 配置级优先执行模式；存量缺失读取归一为 SUB_WORKER_PREFERRED */
  preferredIsolationMode: WorkflowIsolationPreference
  sourceTemplateId: string | null
  sourceTemplateVersion: number | null
  /** 来源（存量行归一为 PLATFORM） */
  sourceKind: ConfiguredWorkflowSourceKind
  /** REPO 来源：模板文件相对仓库根的路径 */
  sourceRepoPath: string | null
  /** REPO 来源：模板所在工作目录 id */
  sourceWorkingDirectoryId: string | null
  nodes: ConfiguredWorkflowNodeData[]
  createdBy: ResourceCreatedBy
  /** 所属租户工作区（跟随控制器，多租户二期） */
  resourceWorkspaceId?: string
  createdAt: string
  updatedAt: string
}

/** 项目（仓库）内工作流模板：.zag/workflow/templates/ 下的 JSON 文件 */
export interface RepoWorkflowTemplateData {
  fileName: string
  name: string | null
  description: string | null
  nodeCount: number | null
  valid: boolean
  errors: string[]
  nodes: WorkflowTemplateNodeData[]
}

export interface WorkflowNodeRejectInfoData {
  reason: string
  fromNodeId: string | null
  at: string
}

export interface WorkflowNodeFailInfoData {
  reason: string
  /**
   * SESSION_STUCK（提醒后仍会停止）/ LLM_REPORTED（LLM 调用 failCurrentNode）/
   * SESSION_START_FAILED（节点会话启动失败或被移除）/ RETRY_EXHAUSTED（中断自动重试 10 次用尽）/
   * CONTROLLER_UNAVAILABLE（实例接续时收敛）/ RESOURCE_SCOPE_RELEASED（根进程域释放时收敛）/ MANUAL（人工「立即失败」）
   */
  source: string
  at: string
}

export interface WorkflowNodeData extends WorkflowNodeSessionBehaviorFields {
  id: string
  nodeKey: string
  type: WorkflowNodeType
  name: string
  description: string | null
  status: WorkflowNodeStatus
  stage: string
  sessionId: string | null
  /** 首个人类节点 Issue 上下文预填（仅待处理 HUMAN 节点返回，其余/旧实例为 null） */
  prefilledInput?: string | null
  // 实例快照字段（实例化时从最终节点图复制；旧实例可能缺失）
  prompts: string[] | null
  artifactTitles: string[] | null
  agentConfig: AgentNodeConfigData | null
  requiresWorktree: boolean | null
  linkUpstreamPullRequest: boolean
  sortOrder: number | null
  dependsOn: string[]
  createdAt: string
  startedAt: string | null
  reworkedAt: string | null
  reworkCount: number
  /** 当前中断 episode 已排期的自动重试次数（0~10） */
  retryCount: number
  /** 下次自动重试计划时间（ISO）；null = 无排期 */
  nextRetryAt: string | null
  rejectInfo: WorkflowNodeRejectInfoData | null
  failInfo: WorkflowNodeFailInfoData | null
  /**
   * 节点主会话（`subagentId=null`）最近一次 `usage_update.used` 摘要。
   * 只读派生：仅 AI + DONE + sessionId 时有值；null 表示无用量数据。
   */
  tokenUsage: number | null
  /** 本次进入 QUEUED 的 ISO 时间；非排队态为 null；出队后清空 */
  queuedAt: string | null
  /** 派生只读排位（1-based）：仅 QUEUED 且有有效队列项时有值；不落库 */
  queuePosition: number | null
}

export interface BlackboardEntryData {
  key: string
  value: string
  updatedAt: string
}

export interface WorkflowAdditionalPromptData {
  key: string
  value: string
}

export interface WorkflowPullRequestLinkData {
  pullRequestId: string
  prUrl: string | null
  nodeId: string
  nodeName: string | null
  registeredAt: string
  // ---- check-run 同步状态（只读投影；未同步时为 null） ----
  checkRunUrl: string | null
  lastSyncedCommitSha: string | null
  lastSyncAt: string | null
  lastSyncError: string | null
}

export type WorkflowInstanceUnavailableReason =
  | 'CONTROLLER_OFFLINE'
  | 'CONTROLLER_DELETED'
  | null

export interface WorkflowContinuationData {
  fromControllerId: string
  fromWorkingDirectoryId: string
  toControllerId: string
  toWorkingDirectoryId: string
  at: string
}

/** 首页聚合实例摘要的轻量节点选择集（`nodes { id name type status }`，零额外 DB 查询） */
export interface WorkflowNodeSummaryData {
  id: string
  name: string
  type: WorkflowNodeType
  status: WorkflowNodeStatus
  /** 可选轻量展示字段（列表默认不选择，兼容摘要夹具/按需扩展） */
  queuedAt?: string | null
  queuePosition?: number | null
}

export interface WorkflowInstanceSummaryData {
  id: string
  // 统一实例化三来源中仅 CONFIGURED 来源保证存在，故可空
  configuredWorkflowId: string | null
  controllerId: string
  /** 工作目录（WorkingDirectory）id；注意不是租户工作区 */
  workingDirectoryId: string
  /** 租户工作区 id（多租户二期） */
  resourceWorkspaceId?: string
  name: string
  currentNodeNames: string[]
  lastNodeName: string | null
  lastNodeStatus: WorkflowNodeStatus | null
  archived: boolean
  /** 轻量节点摘要；归档列表等未选择 `nodes` 的查询保持缺失（可选，避免类型漂移） */
  nodes?: WorkflowNodeSummaryData[]
  /** 实例不可用原因；null = 可用（字段级实时判定） */
  unavailableReason?: WorkflowInstanceUnavailableReason
  /** 进程域关系：OWNED 根 / INHERITED 派生 / null 共享模式或旧数据 */
  resourceScopeRelation?: ResourceScopeRelation | null
  /** 执行模式：SUB_WORKER / SHARED / null 旧数据 */
  isolationMode?: ResourceScopeIsolationMode | null
  /** 派生布尔（服务端单一来源）：是否仍持有未释放资源；列表不装配完整 resourceScope */
  resourceUnreleased?: boolean | null
  // 归属对象（集中列表展示所属工作目录/控制器）；可能已被删除，消费方须判空
  workingDirectory: { id: string; name: string } | null
  controller: { id: string; name: string } | null
  createdAt: string
  updatedAt: string
}

export interface WorkflowInstanceData extends WorkflowInstanceSummaryData {
  workflowWorktreePath: string | null
  /** 存在「待处理且未过期」交互（提问/审批）的节点会话 id 集合 */
  pendingInteractionSessionIds?: string[]
  workflowWorktreeBranch: string | null
  nodes: WorkflowNodeData[]
  blackboard: BlackboardEntryData[]
  blackboardTrash: BlackboardEntryData[]
  additionalPrompts: WorkflowAdditionalPromptData[]
  pullRequestLinks: WorkflowPullRequestLinkData[]
  /** 接续历史（时间升序） */
  continuationHistory?: WorkflowContinuationData[]
  /** 进程域详情（仅详情请求装配；共享模式/旧数据为 null） */
  resourceScope?: ResourceScopeData | null
}

export interface WorkflowTemplateNodeInput extends WorkflowNodeSessionBehaviorFields {
  nodeKey: string
  type: WorkflowNodeType
  name: string
  description?: string | null
  stage: string
  prompts?: string[] | null
  artifactTitles?: string[] | null
  dependsOn: string[]
  requiresWorktree: boolean
  linkUpstreamPullRequest?: boolean
  sortOrder?: number | null
}

export interface WorkflowTemplateInput {
  name: string
  description?: string | null
  nodes: WorkflowTemplateNodeInput[]
}

export interface AgentNodeConfigInput {
  acpServerType: string
  modeId?: string | null
  modelId?: string | null
  initNewWorktree: boolean
}

export interface ConfiguredWorkflowNodeInput extends WorkflowNodeSessionBehaviorFields {
  nodeKey: string
  type: WorkflowNodeType
  name: string
  description?: string | null
  stage: string
  prompts?: string[] | null
  artifactTitles?: string[] | null
  dependsOn: string[]
  requiresWorktree: boolean
  // AI 节点必填；HUMAN/FLAG 节点为 null
  agentConfig?: AgentNodeConfigInput | null
  linkUpstreamPullRequest?: boolean
  sortOrder?: number | null
}

export interface ConfigureWorkflowInput {
  name: string
  controllerId: string
  nodes: ConfiguredWorkflowNodeInput[]
  /** 优先执行模式（可选）：创建缺省 SUB_WORKER_PREFERRED；更新缺省/null 保持原值 */
  preferredIsolationMode?: WorkflowIsolationPreference | null
}

/** 从项目（仓库）模板配置工作流入参 */
export interface ConfigureRepoWorkflowInput {
  workingDirectoryId: string
  fileName: string
  name: string
  nodes: ConfiguredWorkflowNodeInput[]
  /** 优先执行模式（可选）：创建缺省 SUB_WORKER_PREFERRED */
  preferredIsolationMode?: WorkflowIsolationPreference | null
}

export interface InstantiateWorkflowInput {
  source: InstantiateSource
  // source=CONFIGURED 必填
  configuredWorkflowId?: string | null
  // source=TEMPLATE 必填
  templateId?: string | null
  controllerId: string
  workingDirectoryId: string
  name: string
  // 实例化前配置界面编辑后的最终节点图（服务端以此为准校验并快照落库）
  nodes: ConfiguredWorkflowNodeInput[]
  // 是否为工作流创建独立 Worktree（默认 false）
  createWorkflowWorktree?: boolean | null
  /** 执行模式；缺省由服务端按控制器环境解析（云容器默认 SUB_WORKER，非云容器默认 SHARED） */
  isolationMode?: ResourceScopeIsolationMode | null
}

/** 从当前站内浏览的 Issue 创建工作流入参（contracts/workflow.graphql CreateWorkflowFromIssueInput） */
export interface CreateWorkflowFromIssueInput
  extends Omit<InstantiateWorkflowInput, 'name'> {
  repoFullName: string
  issueNumber: number
  /** 省略/null = 服务端按 Issue 标题派生；显式字符串按 1..64 校验 */
  name?: string | null
}

export interface NodeHarnessMappingInput {
  nodeId: string
  acpServerType: string
  // 缺省 = 同一 Harness 保留原值，切换 Harness 时归一为 null；null/空串 = 清空；非空 = trim 后覆盖
  modeId?: string | null
  // 三态语义同 modeId
  modelId?: string | null
}

export interface ContinueWorkflowInstanceInput {
  controllerId: string
  workingDirectoryId: string
  /** 缺省 true */
  createWorkflowWorktree?: boolean | null
  harnessMappings: NodeHarnessMappingInput[]
}

export interface WorkflowNodeUpdateInput extends WorkflowNodeSessionBehaviorFields {
  name?: string | null
  description?: string | null
  stage?: string | null
  prompts?: string[] | null
  artifactTitles?: string[] | null
  requiresWorktree?: boolean | null
  agentConfig?: AgentNodeConfigInput | null
  linkUpstreamPullRequest?: boolean | null
  sortOrder?: number | null
}

// ---------- 资源进程域 fragment / mutation ----------

/** 进程域完整只读字段（不暴露宿主路径）；仅详情查询与释放/重试 mutation 使用 */
export const RESOURCE_SCOPE_FIELDS = gql`
  fragment ResourceScopeFields on ResourceScope {
    id
    rootKind
    rootId
    rootName
    controllerId
    isolationMode
    status
    degradeReason
    releaseError
    activeSessionCount
    children {
      kind
      id
      name
    }
    gateways {
      id
      controllerId
      name
      port
      status
      createdAt
      endpoint
      resourceScopeId
    }
    staleBindings {
      controllerId
      controllerName
      status
      error
      recordedAt
    }
    canRelease
    canRetryRelease
    resourceUnreleased
    runtime {
      cgroupV2
      dockerProxy
    }
    releasedAt
    createdAt
    updatedAt
  }
`

export const RELEASE_RESOURCE_SCOPE = gql`
  mutation ReleaseResourceScope($rootKind: ResourceScopeRootKind!, $rootId: ID!) {
    releaseResourceScope(rootKind: $rootKind, rootId: $rootId) {
      ...ResourceScopeFields
    }
  }
  ${RESOURCE_SCOPE_FIELDS}
`

export const RETRY_RELEASE_RESOURCE_SCOPE = gql`
  mutation RetryReleaseResourceScope($rootKind: ResourceScopeRootKind!, $rootId: ID!) {
    retryReleaseResourceScope(rootKind: $rootKind, rootId: $rootId) {
      ...ResourceScopeFields
    }
  }
  ${RESOURCE_SCOPE_FIELDS}
`

// ---------- Query ----------

export const TEMPLATE_NODE_FIELDS = gql`
  fragment TemplateNodeFields on WorkflowTemplateNode {
    nodeKey
    type
    name
    description
    stage
    prompts
    artifactTitles
    dependsOn
    requiresWorktree
    linkUpstreamPullRequest
    reworkSessionBehavior
    reworkCompactOriginalContext
    resumeSessionBehavior
    resumeCompactOriginalContext
    sortOrder
  }
`

export const GET_WORKFLOW_TEMPLATES = gql`
  query GetWorkflowTemplates {
    workflowTemplates {
      id
      name
      description
      version
      nodes {
        ...TemplateNodeFields
      }
      isBuiltin
      createdBy
      resourceWorkspaceId
      createdAt
      updatedAt
    }
  }
  ${TEMPLATE_NODE_FIELDS}
`

export const CONFIGURED_NODE_FIELDS = gql`
  fragment ConfiguredNodeFields on ConfiguredWorkflowNode {
    nodeKey
    type
    name
    description
    stage
    prompts
    artifactTitles
    dependsOn
    requiresWorktree
    linkUpstreamPullRequest
    reworkSessionBehavior
    reworkCompactOriginalContext
    resumeSessionBehavior
    resumeCompactOriginalContext
    sortOrder
  }
`

export const GET_CONFIGURED_WORKFLOWS = gql`
  query GetConfiguredWorkflows($controllerId: ID) {
    configuredWorkflows(controllerId: $controllerId) {
      id
      name
      controllerId
      preferredIsolationMode
      sourceTemplateId
      sourceTemplateVersion
      sourceKind
      sourceRepoPath
      sourceWorkingDirectoryId
      nodes {
        ...ConfiguredNodeFields
        agentConfig {
          acpServerType
          modeId
          modelId
          initNewWorktree
        }
      }
      createdBy
      resourceWorkspaceId
      createdAt
      updatedAt
    }
  }
  ${CONFIGURED_NODE_FIELDS}
`

/**
 * 项目（仓库）工作流模板扫描：控制器离线/版本不足/目录不存在时返回空数组（降级不抛错）。
 * 节点图用于配置弹窗预填。
 */
export const REPO_WORKFLOW_TEMPLATES = gql`
  query RepoWorkflowTemplates($workingDirectoryId: ID!) {
    repoWorkflowTemplates(workingDirectoryId: $workingDirectoryId) {
      fileName
      name
      description
      nodeCount
      valid
      errors
      nodes {
        ...TemplateNodeFields
      }
    }
  }
  ${TEMPLATE_NODE_FIELDS}
`

/**
 * 工作流实例列表共用字段集：列表查询（分页连接）与侧边栏归档分组复用，
 * 避免两处字段漂移。`nodes { id type status }` 是状态筛选桶的派生依赖，必须保留。
 */
export const WORKFLOW_INSTANCE_LIST_FIELDS = gql`
  fragment WorkflowInstanceListFields on WorkflowInstance {
    id
    configuredWorkflowId
    controllerId
    workingDirectoryId
    resourceWorkspaceId
    name
    currentNodeNames
    lastNodeName
    lastNodeStatus
    archived
    unavailableReason
    resourceScopeRelation
    isolationMode
    resourceUnreleased
    workingDirectory { id name }
    controller { id name }
    nodes { id type status }
    createdAt
    updatedAt
  }
`

export const GET_WORKFLOW_INSTANCES = gql`
  query GetWorkflowInstances(
    $workingDirectoryId: ID
    $controllerId: ID
    $archived: Boolean
    $first: Int
    $after: String
  ) {
    workflowInstances(
      workingDirectoryId: $workingDirectoryId
      controllerId: $controllerId
      archived: $archived
      first: $first
      after: $after
    ) {
      items {
        ...WorkflowInstanceListFields
      }
      nextCursor
      hasNextPage
    }
  }
  ${WORKFLOW_INSTANCE_LIST_FIELDS}
`

export const GET_WORKFLOW_INSTANCE = gql`
  query GetWorkflowInstance($id: ID!) {
    workflowInstance(id: $id) {
      id
      configuredWorkflowId
      controllerId
      workingDirectoryId
      resourceWorkspaceId
      name
      currentNodeNames
      lastNodeName
      lastNodeStatus
      archived
      unavailableReason
      resourceScopeRelation
      isolationMode
      resourceUnreleased
      resourceScope {
        ...ResourceScopeFields
      }
      workingDirectory { id name }
      controller { id name }
      workflowWorktreePath
      workflowWorktreeBranch
      nodes {
        id
        nodeKey
        type
        name
        description
        status
        stage
        sessionId
        prefilledInput
        prompts
        artifactTitles
        agentConfig {
          acpServerType
          modeId
          modelId
          initNewWorktree
        }
        requiresWorktree
        sortOrder
        dependsOn
        linkUpstreamPullRequest
        reworkSessionBehavior
        reworkCompactOriginalContext
        resumeSessionBehavior
        resumeCompactOriginalContext
        createdAt
        startedAt
        reworkedAt
        reworkCount
        retryCount
        nextRetryAt
        tokenUsage
        queuedAt
        queuePosition
        rejectInfo {
          reason
          fromNodeId
          at
        }
        failInfo {
          reason
          source
          at
        }
      }
      blackboard {
        key
        value
        updatedAt
      }
      blackboardTrash {
        key
        value
        updatedAt
      }
      additionalPrompts {
        key
        value
      }
      pendingInteractionSessionIds
      continuationHistory {
        fromControllerId
        fromWorkingDirectoryId
        toControllerId
        toWorkingDirectoryId
        at
      }
      pullRequestLinks {
        pullRequestId
        prUrl
        nodeId
        nodeName
        registeredAt
        checkRunUrl
        lastSyncedCommitSha
        lastSyncAt
        lastSyncError
      }
      createdAt
      updatedAt
    }
  }
  ${RESOURCE_SCOPE_FIELDS}
`

// ---------- Mutation ----------

export const CREATE_WORKFLOW_TEMPLATE = gql`
  mutation CreateWorkflowTemplate($input: WorkflowTemplateInput!) {
    createWorkflowTemplate(input: $input) {
      id
      name
      version
      isBuiltin
    }
  }
`

export const UPDATE_WORKFLOW_TEMPLATE = gql`
  mutation UpdateWorkflowTemplate($id: ID!, $input: WorkflowTemplateInput!) {
    updateWorkflowTemplate(id: $id, input: $input) {
      id
      name
      version
    }
  }
`

export const DELETE_WORKFLOW_TEMPLATE = gql`
  mutation DeleteWorkflowTemplate($id: ID!) {
    deleteWorkflowTemplate(id: $id)
  }
`

export const CONFIGURE_WORKFLOW = gql`
  mutation ConfigureWorkflow($templateId: ID!, $input: ConfigureWorkflowInput!) {
    configureWorkflow(templateId: $templateId, input: $input) {
      id
      name
      controllerId
      preferredIsolationMode
      sourceKind
      sourceTemplateId
      sourceTemplateVersion
    }
  }
`

/** 从项目（仓库）模板配置工作流（sourceKind=REPO，快照落库） */
export const CONFIGURE_REPO_WORKFLOW = gql`
  mutation ConfigureRepoWorkflow($input: ConfigureRepoWorkflowInput!) {
    configureRepoWorkflow(input: $input) {
      id
      name
      controllerId
      preferredIsolationMode
      sourceKind
      sourceRepoPath
      sourceWorkingDirectoryId
    }
  }
`

export const UPDATE_CONFIGURED_WORKFLOW = gql`
  mutation UpdateConfiguredWorkflow($id: ID!, $input: ConfigureWorkflowInput!) {
    updateConfiguredWorkflow(id: $id, input: $input) {
      id
      name
      controllerId
      preferredIsolationMode
      sourceKind
      sourceRepoPath
      sourceWorkingDirectoryId
      sourceTemplateId
      sourceTemplateVersion
    }
  }
`

export const DELETE_CONFIGURED_WORKFLOW = gql`
  mutation DeleteConfiguredWorkflow($id: ID!) {
    deleteConfiguredWorkflow(id: $id)
  }
`

export const DELETE_WORKFLOW_INSTANCE = gql`
  mutation DeleteWorkflowInstance($id: ID!) {
    deleteWorkflowInstance(id: $id)
  }
`

export const ARCHIVE_WORKFLOW_INSTANCE = gql`
  mutation ArchiveWorkflowInstance($id: ID!, $archived: Boolean!) {
    archiveWorkflowInstance(id: $id, archived: $archived)
  }
`

export const RENAME_WORKFLOW_INSTANCE = gql`
  mutation RenameWorkflowInstance($id: ID!, $name: String!) {
    renameWorkflowInstance(id: $id, name: $name) {
      id
      name
    }
  }
`

export const CONTINUE_WORKFLOW_INSTANCE = gql`
  mutation ContinueWorkflowInstance($id: ID!, $input: ContinueWorkflowInstanceInput!) {
    continueWorkflowInstance(id: $id, input: $input) {
      id
      unavailableReason
    }
  }
`

export const INSTANTIATE_WORKFLOW = gql`
  mutation InstantiateWorkflow($input: InstantiateWorkflowInput!) {
    instantiateWorkflow(input: $input) {
      id
      name
      workingDirectoryId
      currentNodeNames
    }
  }
`

export const CREATE_WORKFLOW_FROM_ISSUE = gql`
  mutation CreateWorkflowFromIssue($input: CreateWorkflowFromIssueInput!) {
    createWorkflowFromIssue(input: $input) {
      id
      name
      workingDirectoryId
      currentNodeNames
    }
  }
`

export const UPDATE_WORKFLOW_NODE = gql`
  mutation UpdateWorkflowNode($instanceId: ID!, $nodeId: ID!, $input: WorkflowNodeUpdateInput!) {
    updateWorkflowNode(instanceId: $instanceId, nodeId: $nodeId, input: $input) {
      id
      status
      queuedAt
      queuePosition
    }
  }
`

export const COMPLETE_HUMAN_NODE = gql`
  mutation CompleteHumanNode($instanceId: ID!, $nodeId: ID!, $input: String) {
    completeHumanNode(instanceId: $instanceId, nodeId: $nodeId, input: $input) {
      id
      status
      queuedAt
      queuePosition
    }
  }
`

export const REJECT_NODE = gql`
  mutation RejectNode($instanceId: ID!, $nodeId: ID!, $reason: String!) {
    rejectNode(instanceId: $instanceId, nodeId: $nodeId, reason: $reason) {
      id
      status
      queuedAt
      queuePosition
    }
  }
`

export const FAIL_WORKFLOW_NODE = gql`
  mutation FailWorkflowNode($instanceId: ID!, $nodeId: ID!, $reason: String) {
    failNode(instanceId: $instanceId, nodeId: $nodeId, reason: $reason) {
      id
      status
      queuedAt
      queuePosition
      failInfo {
        reason
        source
        at
      }
    }
  }
`

export const RESTART_NODE = gql`
  mutation RestartNode($instanceId: ID!, $nodeId: ID!, $agentConfig: AgentNodeConfigInput) {
    restartNode(instanceId: $instanceId, nodeId: $nodeId, agentConfig: $agentConfig) {
      id
      status
      queuedAt
      queuePosition
    }
  }
`

export const SET_WORKFLOW_ADDITIONAL_PROMPT = gql`
  mutation SetWorkflowAdditionalPrompt($instanceId: ID!, $key: String!, $value: String!) {
    setWorkflowAdditionalPrompt(instanceId: $instanceId, key: $key, value: $value) {
      id
      additionalPrompts {
        key
        value
      }
    }
  }
`

export const REMOVE_WORKFLOW_ADDITIONAL_PROMPT = gql`
  mutation RemoveWorkflowAdditionalPrompt($instanceId: ID!, $key: String!) {
    removeWorkflowAdditionalPrompt(instanceId: $instanceId, key: $key) {
      id
      additionalPrompts {
        key
        value
      }
    }
  }
`

// ---------- Query/Mutation 结果类型 ----------

export interface GetWorkflowTemplatesQuery {
  workflowTemplates: WorkflowTemplateData[]
}

export interface GetConfiguredWorkflowsQuery {
  configuredWorkflows: ConfiguredWorkflowData[]
}

export interface WorkflowInstanceConnectionData {
  items: WorkflowInstanceSummaryData[]
  nextCursor: string | null
  hasNextPage: boolean
}

export interface GetWorkflowInstancesQuery {
  workflowInstances: WorkflowInstanceConnectionData
}

export interface GetWorkflowInstanceQuery {
  workflowInstance: WorkflowInstanceData | null
}

export interface ReleaseResourceScopeMutation {
  releaseResourceScope: ResourceScopeData
}

export interface ReleaseResourceScopeVariables {
  rootKind: ResourceScopeRootKind
  rootId: string
}

export interface RetryReleaseResourceScopeMutation {
  retryReleaseResourceScope: ResourceScopeData
}

export interface RetryReleaseResourceScopeVariables {
  rootKind: ResourceScopeRootKind
  rootId: string
}
