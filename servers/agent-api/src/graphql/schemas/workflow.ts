// 对齐 contracts/workflow.graphql（已定稿契约，字段逐一对齐）
export const workflowTypeDefs = `#graphql
  enum WorkflowNodeType {
    HUMAN
    AI
    FLAG
  }

  enum ResourceCreatedBy {
    HUMAN
    AI
  }

  enum InstantiateSource {
    CONFIGURED
    TEMPLATE
    BLANK
  }

  enum WorkflowNodeStatus {
    INITIALIZING
    READY
    # 排队中：受控执行节点等待控制器并发槽位；不创建会话，不支持人工完成/打回/立即失败/重启/编辑
    QUEUED
    RUNNING
    DONE
    REJECT
    REWORK
    FAILED
    # 中断自动重试 10 次用尽：阻断流程，需人工介入
    RETRY_FAILED
  }

  # AI 节点打回/返工会话行为（仅 AI 节点有意义；HUMAN/FLAG 恒 null）
  # - NEW_SESSION：拉起全新会话
  # - ORIGINAL_SESSION：继续使用原始会话（resume 原会话）
  enum WorkflowNodeSessionBehavior {
    NEW_SESSION
    ORIGINAL_SESSION
  }

  # ---------- 工作流模板 ----------

  type WorkflowTemplateNode {
    nodeKey: String!
    type: WorkflowNodeType!
    name: String!
    description: String
    stage: String!
    prompts: [String!]
    artifactTitles: [String!]
    dependsOn: [String!]!
    requiresWorktree: Boolean!
    # 人类节点：是否联动上游 Pull Request
    linkUpstreamPullRequest: Boolean!
    # ---- 会话行为（仅 AI 节点有意义；HUMAN/FLAG 恒 null，读取侧按默认值归一） ----
    # 返工时行为：缺省 ORIGINAL_SESSION（=现状，继续原始会话）
    reworkSessionBehavior: WorkflowNodeSessionBehavior
    # 返工时=原始会话时是否先压缩上下文（缺省 false；仅 ORIGINAL_SESSION 合法）
    reworkCompactOriginalContext: Boolean
    # 打回后行为：缺省 NEW_SESSION（=现状，新会话）
    resumeSessionBehavior: WorkflowNodeSessionBehavior
    # 打回后=原始会话时是否先压缩上下文（缺省 false；仅 ORIGINAL_SESSION 合法）
    resumeCompactOriginalContext: Boolean
    # 展示顺序（仅影响 UI 排列，不影响执行顺序）
    sortOrder: Int
  }

  type WorkflowTemplate {
    id: ID!
    name: String!
    description: String
    version: Int!
    nodes: [WorkflowTemplateNode!]!
    isBuiltin: Boolean!
    createdBy: ResourceCreatedBy!
    resourceWorkspaceId: ID
    createdAt: String!
    updatedAt: String!
  }

  # ---------- 已配置工作流（模板快照副本） ----------

  type AgentNodeConfig {
    acpServerType: String!
    modeId: String
    modelId: String
    initNewWorktree: Boolean!
  }

  type ConfiguredWorkflowNode {
    nodeKey: String!
    type: WorkflowNodeType!
    name: String!
    description: String
    stage: String!
    prompts: [String!]
    artifactTitles: [String!]
    dependsOn: [String!]!
    requiresWorktree: Boolean!
    agentConfig: AgentNodeConfig
    # 人类节点：是否联动上游 Pull Request
    linkUpstreamPullRequest: Boolean!
    # ---- 会话行为（仅 AI 节点有意义；HUMAN/FLAG 恒 null，读取侧按默认值归一） ----
    # 返工时行为：缺省 ORIGINAL_SESSION（=现状，继续原始会话）
    reworkSessionBehavior: WorkflowNodeSessionBehavior
    # 返工时=原始会话时是否先压缩上下文（缺省 false；仅 ORIGINAL_SESSION 合法）
    reworkCompactOriginalContext: Boolean
    # 打回后行为：缺省 NEW_SESSION（=现状，新会话）
    resumeSessionBehavior: WorkflowNodeSessionBehavior
    # 打回后=原始会话时是否先压缩上下文（缺省 false；仅 ORIGINAL_SESSION 合法）
    resumeCompactOriginalContext: Boolean
    # 展示顺序（仅影响 UI 排列，不影响执行顺序）
    sortOrder: Int
  }

  type ConfiguredWorkflow {
    id: ID!
    name: String!
    controllerId: ID!
    # 配置级优先执行模式（非实例最终模式）：SUB_WORKER_PREFERRED 实例化时按控制器能力解析为
    # SUB_WORKER（支持）或直接 SHARED（不支持）；SHARED 恒普通共享。存量缺失读取归一 SUB_WORKER_PREFERRED。
    preferredIsolationMode: WorkflowIsolationPreference!
    sourceTemplateId: ID
    sourceTemplateVersion: Int
    # 来源（缺省 PLATFORM；存量行无字段视为 PLATFORM）
    sourceKind: ConfiguredWorkflowSourceKind!
    # REPO 来源：模板文件相对仓库根的路径（如 .zag/workflow/templates/dev-flow.json）
    sourceRepoPath: String
    # REPO 来源：模板所在工作目录 id
    sourceWorkingDirectoryId: ID
    # @deprecated 兼容别名：与 sourceWorkingDirectoryId 同值
    sourceWorkspaceId: ID @deprecated(reason: "use sourceWorkingDirectoryId")
    nodes: [ConfiguredWorkflowNode!]!
    createdBy: ResourceCreatedBy!
    resourceWorkspaceId: ID!
    createdAt: String!
    updatedAt: String!
  }

  # 已配置工作流来源：PLATFORM（平台模板/空白创建，默认）/ REPO（项目仓库模板）
  enum ConfiguredWorkflowSourceKind {
    PLATFORM
    REPO
  }

  # 已配置工作流优先执行模式（配置级默认偏好，非实例最终模式）
  enum WorkflowIsolationPreference {
    # 子工作隔离模式优先：实例化时控制器支持则进入 SUB_WORKER，否则使用 SHARED
    SUB_WORKER_PREFERRED
    # 普通共享模式：实例化始终使用 SHARED
    SHARED
  }

  # 项目（仓库）内工作流模板：.zag/workflow/templates/ 下的 JSON 文件（一文件一模板）
  type RepoWorkflowTemplate {
    fileName: String!
    name: String
    description: String
    nodeCount: Int
    valid: Boolean!
    errors: [String!]!
    # valid=true 时为解析归一后的节点图；valid=false 时为空数组
    nodes: [WorkflowTemplateNode!]!
  }

  # ---------- 工作流实例 ----------

  type WorkflowNodeRejectInfo {
    reason: String!
    fromNodeId: String
    at: String!
  }

  type WorkflowNodeFailInfo {
    reason: String!
    # 失败来源：SESSION_STUCK / LLM_REPORTED / SESSION_START_FAILED /
    # RETRY_EXHAUSTED / CONTROLLER_UNAVAILABLE（实例接续时收敛）/
    # MANUAL（人工「立即失败」）/
    # RESOURCE_SCOPE_RELEASED（根进程域释放时收敛运行中子流程节点）
    source: String!
    at: String!
  }

  # 工作流实例不可用原因（null = 可用）
  enum WorkflowInstanceUnavailableReason {
    # 控制器离线（Controller.status != online）
    CONTROLLER_OFFLINE
    # 控制器已被删除（Controller 文档不存在）
    CONTROLLER_DELETED
  }

  # 一次工作流实例接续记录（时间升序追加）
  type WorkflowContinuation {
    fromControllerId: ID!
    fromWorkingDirectoryId: ID!
    fromWorkspaceId: ID! @deprecated(reason: "use fromWorkingDirectoryId")
    toControllerId: ID!
    toWorkingDirectoryId: ID!
    toWorkspaceId: ID! @deprecated(reason: "use toWorkingDirectoryId")
    # ISO 字符串（本仓库无 DateTime scalar）
    at: String!
  }

  type WorkflowNode {
    id: ID!
    nodeKey: String!
    type: WorkflowNodeType!
    name: String!
    description: String
    status: WorkflowNodeStatus!
    stage: String!
    sessionId: ID
    # 实例快照字段（实例化时复制；旧实例可能缺失）
    prompts: [String!]
    artifactTitles: [String!]
    agentConfig: AgentNodeConfig
    dependsOn: [String!]
    requiresWorktree: Boolean
    # 人类节点：是否联动上游 Pull Request（实例快照）
    linkUpstreamPullRequest: Boolean!
    # ---- 会话行为（仅 AI 节点有意义；HUMAN/FLAG 恒 null，读取侧按默认值归一） ----
    # 返工时行为：缺省 ORIGINAL_SESSION（=现状，继续原始会话）
    reworkSessionBehavior: WorkflowNodeSessionBehavior
    # 返工时=原始会话时是否先压缩上下文（缺省 false；仅 ORIGINAL_SESSION 合法）
    reworkCompactOriginalContext: Boolean
    # 打回后行为：缺省 NEW_SESSION（=现状，新会话）
    resumeSessionBehavior: WorkflowNodeSessionBehavior
    # 打回后=原始会话时是否先压缩上下文（缺省 false；仅 ORIGINAL_SESSION 合法）
    resumeCompactOriginalContext: Boolean
    # 展示顺序（仅影响 UI 排列，不影响执行顺序）
    sortOrder: Int
    # 首个人类节点 Issue 上下文预填（Issue 上下文，非已完成产物）：
    # - 仅 createWorkflowFromIssue 创建的首个 HUMAN 节点会写入；其余场景/旧实例为 null；
    # - 只在该 HUMAN 节点处于待处理状态（READY/RUNNING/REWORK）时返回，节点完成后读取侧归一为 null；
    # - 不写入黑板、不进入下游提示词，仅作为人类节点完成输入框的默认内容；
    # - 用户完成节点时以提交的 input 生成「输入」产物并清理预填。
    prefilledInput: String
    createdAt: String!
    startedAt: String
    reworkedAt: String
    reworkCount: Int!
    # 当前中断 episode 已排期的自动重试次数（0~10）
    retryCount: Int!
    # 下次自动重试计划时间（ISO 字符串）；null = 无排期
    nextRetryAt: String
    rejectInfo: WorkflowNodeRejectInfo
    failInfo: WorkflowNodeFailInfo
    # 节点主会话（subagentId=null）最近一次 usage_update.used；
    # 仅 AI 节点、状态为 DONE 且存在 sessionId 时有值；只读派生字段，不落库。
    tokenUsage: Int
    # 进入 QUEUED 的时间（ISO 字符串）；非排队态为 null；出队后清空
    queuedAt: String
    # 派生只读字段：该节点所属实例在控制器 FIFO 队列中的当前排位（1-based）；
    # 仅 node.status=QUEUED 且有有效队列项时有值，否则为 null；不落库。
    # 同一实例的多个 QUEUED 节点共享同一排位。
    queuePosition: Int
  }

  type BlackboardEntry {
    key: String!
    value: String!
    updatedAt: String!
  }

  # 工作流级追加提示词（key 去重，同 key 只插入一次；系统键 github-pr / github-pr-review）
  type WorkflowAdditionalPrompt {
    key: String!
    value: String!
  }

  # 当前实例关联的 Pull Request（工作流完成/归档/删除后为空）
  type WorkflowPullRequestLink {
    pullRequestId: String!
    prUrl: String
    nodeId: String!
    nodeName: String
    # ISO 字符串（本仓库无 DateTime scalar）
    registeredAt: String!
    # ---- 本期新增：check-run 同步状态（只读投影） ----
    # 最近写入的 check-run 页面地址
    checkRunUrl: String
    # 上次写入 check-run 的 commit
    lastSyncedCommitSha: String
    # 最近同步时间（ISO 字符串，与 registeredAt 同口径）
    lastSyncAt: String
    # 最近同步失败提示（白名单短文案，不含凭据）
    lastSyncError: String
  }

  type WorkflowInstance {
    # 资源进程域（仅 OWNED 根与 INHERITED 子流程有值；共享模式为 null）
    resourceScope: ResourceScope
    resourceScopeRelation: ResourceScopeRelation
    isolationMode: ResourceScopeIsolationMode
    # 派生布尔（不落库）：是否仍持有未释放资源
    resourceUnreleased: Boolean!
    id: ID!
    # 统一实例化三来源（CONFIGURED/TEMPLATE/BLANK）中仅 CONFIGURED 来源保证存在，故可空
    configuredWorkflowId: ID
    controllerId: ID!
    workingDirectoryId: ID!
    workspaceId: ID! @deprecated(reason: "use workingDirectoryId")
    resourceWorkspaceId: ID!
    name: String!
    currentNodeNames: [String!]!
    lastNodeName: String
    lastNodeStatus: String
    archived: Boolean!
    # 工作流 Worktree 路径（createWorkflowWorktree=true 且 Git 工作区时存在）
    workflowWorktreePath: String
    # 工作流 Worktree 分支名（createWorkflowWorktree=true 且 Git 工作区时存在）
    workflowWorktreeBranch: String
    nodes: [WorkflowNode!]!
    blackboard: [BlackboardEntry!]!
    blackboardTrash: [BlackboardEntry!]!
    # 工作流级追加提示词（只读展示）
    additionalPrompts: [WorkflowAdditionalPrompt!]!
    # 当前实例关联的 Pull Request
    pullRequestLinks: [WorkflowPullRequestLink!]!
    # 存在「待处理且未过期」交互的节点会话 id 集合（实例级一次查询，避免 N+1）
    pendingInteractionSessionIds: [ID!]!
    # 实例不可用原因；null = 可用（字段级 resolver 实时计算，不落库）
    unavailableReason: WorkflowInstanceUnavailableReason
    # 接续历史（时间升序）；无接续过为空数组
    continuationHistory: [WorkflowContinuation!]!
    # 归属对象（供集中列表展示所属工作区/控制器）；可能已被删除，消费方须判空
    workingDirectory: WorkingDirectory
    workspace: ControllerWorkspace @deprecated(reason: "use workingDirectory")
    controller: Controller
    createdAt: String!
    updatedAt: String!
  }

  # 工作流实例分页连接（根查询 workflowInstances 专用）
  type WorkflowInstanceConnection {
    items: [WorkflowInstance!]!
    nextCursor: String
    hasNextPage: Boolean!
  }

  # ---------- Input ----------

  input WorkflowTemplateNodeInput {
    nodeKey: String!
    type: WorkflowNodeType!
    name: String!
    description: String
    stage: String!
    prompts: [String!]
    artifactTitles: [String!]
    dependsOn: [String!]!
    requiresWorktree: Boolean!
    # 人类节点：是否联动上游 Pull Request
    linkUpstreamPullRequest: Boolean
    # ---- 会话行为（仅 AI 节点；缺省 = 现状） ----
    # 返工时行为：缺省 ORIGINAL_SESSION；仅 ORIGINAL_SESSION 时 compact 合法
    reworkSessionBehavior: WorkflowNodeSessionBehavior
    reworkCompactOriginalContext: Boolean
    # 打回后行为：缺省 NEW_SESSION；仅 ORIGINAL_SESSION 时 compact 合法
    resumeSessionBehavior: WorkflowNodeSessionBehavior
    resumeCompactOriginalContext: Boolean
    # 展示顺序（仅影响 UI 排列，不影响执行顺序）
    sortOrder: Int
  }

  input WorkflowTemplateInput {
    name: String!
    description: String
    nodes: [WorkflowTemplateNodeInput!]!
  }

  input AgentNodeConfigInput {
    acpServerType: String!
    modeId: String
    modelId: String
    initNewWorktree: Boolean!
  }

  input ConfiguredWorkflowNodeInput {
    nodeKey: String!
    type: WorkflowNodeType!
    name: String!
    description: String
    stage: String!
    prompts: [String!]
    artifactTitles: [String!]
    dependsOn: [String!]!
    requiresWorktree: Boolean!
    agentConfig: AgentNodeConfigInput
    # 人类节点：是否联动上游 Pull Request
    linkUpstreamPullRequest: Boolean
    # ---- 会话行为（仅 AI 节点；缺省 = 现状） ----
    # 返工时行为：缺省 ORIGINAL_SESSION；仅 ORIGINAL_SESSION 时 compact 合法
    reworkSessionBehavior: WorkflowNodeSessionBehavior
    reworkCompactOriginalContext: Boolean
    # 打回后行为：缺省 NEW_SESSION；仅 ORIGINAL_SESSION 时 compact 合法
    resumeSessionBehavior: WorkflowNodeSessionBehavior
    resumeCompactOriginalContext: Boolean
    # 展示顺序（仅影响 UI 排列，不影响执行顺序）
    sortOrder: Int
  }

  input ConfigureWorkflowInput {
    name: String!
    controllerId: ID!
    nodes: [ConfiguredWorkflowNodeInput!]!
    # 优先执行模式（可选）：创建缺省 SUB_WORKER_PREFERRED；更新缺省/null 保持原值
    preferredIsolationMode: WorkflowIsolationPreference
  }

  input ConfigureRepoWorkflowInput {
    # 工作目录 id（Required 组归一）
    workingDirectoryId: ID
    workspaceId: ID @deprecated(reason: "use workingDirectoryId")
    # 来源模板文件名（.zag/workflow/templates/ 下的文件名，纯展示与追溯）
    fileName: String!
    name: String!
    # 全量节点图（以项目模板为基础，含每个 AI 节点的 agentConfig）；完整图校验
    nodes: [ConfiguredWorkflowNodeInput!]!
    # 优先执行模式（可选）：创建缺省 SUB_WORKER_PREFERRED；更新缺省/null 保持原值
    preferredIsolationMode: WorkflowIsolationPreference
  }

  # ---------- 统一实例化 ----------

  input InstantiateWorkflowInput {
    source: InstantiateSource!
    configuredWorkflowId: ID
    templateId: ID
    controllerId: ID!
    workingDirectoryId: ID
    workspaceId: ID @deprecated(reason: "use workingDirectoryId")
    name: String!
    nodes: [ConfiguredWorkflowNodeInput!]!
    # 是否为工作流创建独立 Worktree（默认 false）
    createWorkflowWorktree: Boolean
    # 执行模式（用户手动实例化与 GitHub Issue 标签触发生效；显式入参优先级最高）。
    # 仅 creationOrigin=USER / ISSUE_TRIGGER 且 source=CONFIGURED 且缺省/null 时按已配置工作流 preferredIsolationMode
    # 与目标控制器 resourceScopeCapabilities.supported === true 解析；TEMPLATE/BLANK 维持既有默认；
    # SESSION 与其它 AUTOMATION（如 /mcp/control-plane trigger_workflow）忽略偏好。
    isolationMode: ResourceScopeIsolationMode
  }

  # ---------- 从 Issue 创建工作流 ----------

  # 输入：从当前站内浏览的 Issue 创建工作流
  # - repoFullName + issueNumber 指定当前 Issue；服务端按当前用户与控制器/工作目录上下文重新读取 Issue 详情，
  #   不接受客户端传入的 Issue 正文/标题/链接/提交人，避免伪造内容绕过读取授权。
  # - 实例化相关字段与 InstantiateWorkflowInput 同构（三来源、控制器、工作目录、节点图、Worktree、隔离模式）。
  # - name 语义严格区分「未提供」与「提供空串」：
  #   * name == null（省略或显式 null）：由服务端在读取 Issue 详情后按 Issue #947 命名规则从 Issue 标题派生；
  #   * name != null（显式字符串，含 "" 或纯空白）：不派生，必须经 normalizeWorkflowName 校验
  #     （trim 后 1..64 字符），空白或超长一律抛 invalid workflow name 拒绝创建。
  input CreateWorkflowFromIssueInput {
    repoFullName: String!
    issueNumber: Int!
    source: InstantiateSource!
    configuredWorkflowId: ID
    templateId: ID
    controllerId: ID!
    workingDirectoryId: ID!
    name: String
    nodes: [ConfiguredWorkflowNodeInput!]!
    createWorkflowWorktree: Boolean
    isolationMode: ResourceScopeIsolationMode
  }

  # ---------- 已实例化工作流接续 ----------

  # 逐节点 Harness 映射：覆盖实例中全部未完成 AI 节点
  input NodeHarnessMappingInput {
    nodeId: ID!
    acpServerType: String!
    # 接续后 Mode：字段缺省 = 同一 Harness 保留原值，切换 Harness 时归一为 null；
    # null / 空字符串 = 清空；非空字符串 = trim 后覆盖（长度上限 128）
    modeId: String
    # 接续后 Model，三态语义同 modeId
    modelId: String
  }

  input ContinueWorkflowInstanceInput {
    controllerId: ID!
    workingDirectoryId: ID
    workspaceId: ID @deprecated(reason: "use workingDirectoryId")
    # 是否创建全新工作流 Worktree（默认 true；非 Git 工作区拒绝）
    createWorkflowWorktree: Boolean
    # 必须恰好覆盖全部未完成 AI 节点；逐一校验目标控制器能力；映射可携带 Mode/Model（可选）
    harnessMappings: [NodeHarnessMappingInput!]!
  }

  # ---------- 实例节点编辑 ----------

  input WorkflowNodeUpdateInput {
    name: String
    description: String
    stage: String
    prompts: [String!]
    artifactTitles: [String!]
    requiresWorktree: Boolean
    agentConfig: AgentNodeConfigInput
    # 人类节点：是否联动上游 Pull Request
    linkUpstreamPullRequest: Boolean
    # ---- 会话行为（仅 AI 节点可写；HUMAN/FLAG 传入非 null 时归一为 null） ----
    # 返工时行为：缺省不动；仅 ORIGINAL_SESSION 时 compact 合法
    reworkSessionBehavior: WorkflowNodeSessionBehavior
    reworkCompactOriginalContext: Boolean
    # 打回后行为：缺省不动；仅 ORIGINAL_SESSION 时 compact 合法
    resumeSessionBehavior: WorkflowNodeSessionBehavior
    resumeCompactOriginalContext: Boolean
    # 展示顺序（仅影响 UI 排列，不影响执行顺序）
    sortOrder: Int
  }

  # ---------- Query / Mutation ----------

  extend type Query {
    workflowTemplates: [WorkflowTemplate!]!
    workflowTemplate(id: ID!): WorkflowTemplate
    configuredWorkflows(controllerId: ID): [ConfiguredWorkflow!]!
    configuredWorkflow(id: ID!): ConfiguredWorkflow
    # 扫描指定工作目录（ControllerWorkspace）的项目工作流模板。
    # 控制器离线/版本不足/目录不存在时返回空列表（前端按云容器状态另行提示）。
    repoWorkflowTemplates(workingDirectoryId: ID, workspaceId: ID): [RepoWorkflowTemplate!]!
    # workspaceId / controllerId 均可选：都不传 = 当前用户全部实例；二者同传取交集
    # first 缺省 20（1~100）；after 为不透明游标（空串视为非法）；非法参数返回 BAD_USER_INPUT
    # 排序 createdAt DESC, _id DESC；列表默认排除黑板/提示词等重型字段
    workflowInstances(
      workingDirectoryId: ID
      workspaceId: ID @deprecated(reason: "use workingDirectoryId")
      controllerId: ID
      archived: Boolean
      first: Int = 20
      after: String
    ): WorkflowInstanceConnection!
    workflowInstance(id: ID!): WorkflowInstance
  }

  extend type Mutation {
    createWorkflowTemplate(input: WorkflowTemplateInput!): WorkflowTemplate!
    updateWorkflowTemplate(id: ID!, input: WorkflowTemplateInput!): WorkflowTemplate!
    deleteWorkflowTemplate(id: ID!): Boolean!
    configureWorkflow(templateId: ID!, input: ConfigureWorkflowInput!): ConfiguredWorkflow!
    # 允许修改全量节点图（完整图校验），nodeKey 集合可变；实例保有自身快照不受影响。
    # preferredIsolationMode 缺省/null 保持原值。适用于 PLATFORM 与 REPO 来源；
    # REPO 来源保持来源字段不变，输入 controllerId 必须等于原绑定控制器，否则拒绝：
    # repo workflow controller cannot be changed（零副作用）。
    updateConfiguredWorkflow(id: ID!, input: ConfigureWorkflowInput!): ConfiguredWorkflow!
    deleteConfiguredWorkflow(id: ID!): Boolean!
    configureRepoWorkflow(input: ConfigureRepoWorkflowInput!): ConfiguredWorkflow!
    instantiateWorkflow(input: InstantiateWorkflowInput!): WorkflowInstance!
    # 从 Issue 手动创建工作流（creationOrigin=USER）：
    # - 预校验失败（未登录/工作区只读/Issue 不可读/仓库未授权/授权不足/限流/控制器或工作目录/节点图或
    #   Harness 配置非法/名称非法）抛错且零副作用，不产生实例、Worktree 或资源进程域残留；
    # - 成功：返回新建 WorkflowInstance，首个人类节点 status=READY 且 prefilledInput 为结构化 Issue 上下文；
    #   不自动完成首节点、不写 Issue 标签触发记录、不向 GitHub 写入任何内容；
    # - 允许同一 Issue 重复调用创建多个独立实例（无唯一性约束）。
    createWorkflowFromIssue(input: CreateWorkflowFromIssueInput!): WorkflowInstance!
    updateWorkflowNode(instanceId: ID!, nodeId: ID!, input: WorkflowNodeUpdateInput!): WorkflowNode!
    completeHumanNode(instanceId: ID!, nodeId: ID!, input: String): WorkflowNode!
    rejectNode(instanceId: ID!, nodeId: ID!, reason: String!): WorkflowNode!
    # 重启节点（RUNNING/REWORK/FAILED/RETRY_FAILED 会话失败或卡住时人工触发，关闭旧会话拉起全新会话；
    # RETRY_FAILED 来源用于自动重试用尽后的人工恢复）
    restartNode(instanceId: ID!, nodeId: ID!, agentConfig: AgentNodeConfigInput): WorkflowNode!
    # 立即失败（人工止损）：仅 AI 节点 RUNNING/REWORK→FAILED；中断会话并取消全部中断自动重试，
    # 阻断工作流等待人工介入；failInfo.source='MANUAL'；reason 缺省「人工标记失败」且 trim 后 ≤500 截断
    failNode(instanceId: ID!, nodeId: ID!, reason: String): WorkflowNode!
    deleteWorkflowInstance(id: ID!): Boolean!
    archiveWorkflowInstance(id: ID!, archived: Boolean!): Boolean!
    # 修改工作流实例名称（trim 后 1~64 字符；已删除实例拒绝）
    renameWorkflowInstance(id: ID!, name: String!): WorkflowInstance!
    # 写入/覆盖工作流追加提示词（同 key 覆盖）；系统键拒绝人工写入
    setWorkflowAdditionalPrompt(instanceId: ID!, key: String!, value: String!): WorkflowInstance!
    # 删除工作流追加提示词（不存在时幂等成功）；系统键拒绝人工删除
    removeWorkflowAdditionalPrompt(instanceId: ID!, key: String!): WorkflowInstance!
    # 已实例化工作流接续：仅不可用实例允许；已完成/已删除拒绝
    continueWorkflowInstance(id: ID!, input: ContinueWorkflowInstanceInput!): WorkflowInstance!
  }
`;
