// 对齐 contracts/home.graphql（首页展示优化聚合查询，已定稿契约）
export const homeTypeDefs = `#graphql
  type HomeOverview {
    # 控制器概览（首页卡片 + 侧边栏顶层分组）
    controllers: [Controller!]!
    # 最近会话列表（排除工作流节点会话，与既有 sessions 查询口径一致；服务端按未归档活跃会话过滤）
    sessions: [Session!]!
    # 会话总数（与 sessions 同口径计数：未归档活跃会话数）
    sessionTotalCount: Int!
    # 归档清单不再随首页返回：改为展开时按需拉取 sessions(archived:true) /
    # workflowInstances(archived:true)，且不提供数量。
    # 工作目录（侧边栏工作目录分组；不返回已删除或非 online 控制器下的工作目录）
    workingDirectories: [WorkingDirectory!]!
    # @deprecated 兼容别名：与 workingDirectories 同源同值
    workspaces: [ControllerWorkspace!]! @deprecated(reason: "use workingDirectories")
    # 全部活跃工作流实例（跨工作区）
    workflowInstances: [WorkflowInstance!]!
    # 待办列表
    todos: [TodoItem!]!
    # 未读待办数
    unreadTodoCount: Int!
    # Review 列表（PENDING 在前，其后按 resolvedAt 倒序的最近终态；总量上限 20；单分支失败降级 []）
    sessionReviews: [SessionReview!]!
    # 已配置工作流（随 15s 轮询定时刷新；设置-工作流区块/新建工作流弹窗共用）
    configuredWorkflows: [ConfiguredWorkflow!]!
    # 工作流模板（随 15s 轮询定时刷新）
    workflowTemplates: [WorkflowTemplate!]!
    # 工作区上下文（原前端组合查询 GetWorkspaceContext = myWorkspaces + myTenants；随 15s 轮询定时刷新）
    workspaceContext: WorkspaceContext!
    # 当前工作区 Needs You 待处理总数（与 needsYouInbox.totalCount 同口径；单分支失败降级 0）
    needsYouCount: Int!
  }

  # 工作区上下文包络（复用既有 Workspace / TenantMembership 类型，零业务实体新增）
  type WorkspaceContext {
    myWorkspaces: [Workspace!]!
    myTenants: [TenantMembership!]!
  }

  extend type Controller {
    # 嵌套惰性解析：仅查询语句选择时执行（纯 DB 查询，不随控制器在线状态降级；异常时降级空列表）
    gateways: GatewayList!
  }

  extend type WorkingDirectory {
    # 嵌套惰性解析：仅查询语句选择时按工作目录扇出 Worktree；离线或失败返回空列表
    worktrees: [WorkingDirectoryWorktree!]!
  }

  extend type ControllerWorkspace {
    # @deprecated 兼容别名：与 WorkingDirectory.worktrees 同源同值
    worktrees: [WorkspaceWorktree!]!
  }

  enum QuickJumpKind {
    SESSION
    BOT
    CONTROLLER
    WORKING_DIRECTORY
    WORKFLOW_INSTANCE
    WORKGROUP
    KNOWLEDGE_BASE_DOCUMENT
  }

  type QuickJumpItem {
    # kind 内唯一；KNOWLEDGE_BASE_DOCUMENT 为 '<knowledgeBaseId>:<documentPath>'
    id: ID!
    kind: QuickJumpKind!
    title: String!
    # 由服务端按 kind 拼装的展示副信息（归属目录/控制器/KB/当前节点等），仅含当前用户可见信息
    subtitle: String
    # 站内路由（以 '/' 开头，不含外链/协议）；前端跳转前仍校验仅站内相对路径
    route: String!
    # 当前请求工作区 id（用于前端丢弃切换工作区前的在途结果）。
    # 可空：有 WorkspaceContext 时返回当前工作区 id；无上下文（半迁移/无头单测）为 null，
    # 前端仅在当前未确定工作区时接受该回退响应，否则丢弃。
    workspaceId: ID
    # ISO 字符串；按实体最近更新时间（KB 文档语义见下），可能 null
    updatedAt: String
  }

  type QuickJumpResult {
    items: [QuickJumpItem!]!
    # 命中量超过 limit 或任一来源候选被截断时为 true（前端提示继续输入）
    truncated: Boolean!
    # 至少一个来源失败/超时并降级为空时为 true（前端内联提示结果可能不完整，可重试）
    partial: Boolean!
  }

  # 待处理聚合（Needs You）：五类只读项共用外层结构，按 kind 装配对应 payload
  enum NeedsYouKind {
    PERMISSION
    ELICITATION
    SESSION_REVIEW
    WORKFLOW_HUMAN_NODE
    WORKGROUP_STALLED
  }

  type NeedsYouPermissionPayload {
    requestId: String!
    # 复用 contracts/agent-session.graphql 既有类型；Mongo Mixed 映射前必须清洗：
    # 仅当 toolCall 为对象且含非空字符串 toolCallId 时返回（字段按类型截取，缺失/畸形返回 null），
    # 否则 toolCall=null（不导致非空字段序列化崩溃）。
    toolCall: PermissionToolCall
    # 清洗后的合法选项：仅保留 optionId/name 为非空字符串且 kind ∈ PermissionOptionKind 的项，
    # 丢弃畸形/未知 kind、按 optionId 去重，兜底为 []；不伪造选项。
    options: [PermissionOption!]!
  }

  type NeedsYouElicitationPayload {
    requestId: String!
    # form | url（仅 elicitation）
    mode: String
    message: String
    # elicitation 表单 schema（既有契约口径）
    requestedSchema: JSON
    # url 模式安全外链（仅 http/https）
    url: String
  }

  type NeedsYouReviewPayload {
    reviewId: ID!
    files: [String!]!
    summary: String
  }

  type NeedsYouWorkflowHumanNodePayload {
    instanceId: ID!
    nodeId: ID!
    instanceName: String!
    nodeName: String!
    nodeDescription: String
    # 等待人工处理的节点状态：READY / RUNNING / REWORK（既有 WorkflowNodeStatus）
    nodeStatus: WorkflowNodeStatus!
    # 是否有上游可打回（首节点无上游不可打回）；与 rejectNode 服务端校验同口径
    canReject: Boolean!
    # 工作流实例不可用原因（控制器离线/已删除）；非空时卡片禁用完成/打回并引导接续
    unavailableReason: WorkflowInstanceUnavailableReason
  }

  type NeedsYouWorkgroupStalledPayload {
    workgroupId: ID!
    workgroupName: String!
    memberId: ID!
    memberSlug: String!
    memberSubject: String
    statusSubject: String
    statusDescription: String
    # 近似的最后活动时间（既有成员运行态口径，非进入空闲精确时刻）
    lastSessionActivityAt: String
    # 升级到人的时间（成员 idleActionAt）；无则 null
    idleActionAt: String
  }

  type NeedsYouItem {
    # 稳定键：permission:<interactionId> / elicitation:<interactionId> /
    # review:<reviewId> / workflow:<instanceId>:<nodeId> /
    # workgroup:<workgroupId>:<memberSlug>
    key: ID!
    kind: NeedsYouKind!
    # 来源实体主键：PERMISSION/ELICITATION 取 SessionInteraction._id（不是 interactionId；
    # requestId 幂等键在 payload.requestId 与 key 中使用）；SESSION_REVIEW 取 SessionReview._id；
    # WORKFLOW_HUMAN_NODE 取 WorkflowNode.nodeId（与 GraphQL WorkflowNode.id 同值）；
    # WORKGROUP_STALLED 取 WorkgroupMember._id。
    sourceId: ID!
    title: String!
    subtitle: String
    # 目标上下文页路由（以 '/' 开头）；卡片可跳转查看完整上下文
    route: String!
    # 等待开始时间（近似口径：交互/Review 为 createdAt；
    # 工作流人类节点为节点 createdAt/startedAt 的进入等待近似；工作组为升级时间）
    createdAt: String!
    # 权威/派生截止时间：权限审批/问询为 SessionInteraction.expiresAt；
    # Review 为 createdAt + 既有评审超时配置（派生，不落库）；人类节点/停滞升级为 null
    expiresAt: String
    # 通用上下文关联
    sessionId: ID
    # 按 kind 仅对应一个 payload 非空，其余为 null
    permission: NeedsYouPermissionPayload
    elicitation: NeedsYouElicitationPayload
    review: NeedsYouReviewPayload
    workflowHumanNode: NeedsYouWorkflowHumanNodePayload
    workgroupStalled: NeedsYouWorkgroupStalledPayload
  }

  type NeedsYouInbox {
    # 已过滤过期/已消解并统一排序；长度 <= limit
    items: [NeedsYouItem!]!
    # 所有可处理项总数（未截断前）
    totalCount: Int!
    # totalCount > items.length 时为 true（前端提示仅展示前 N 项）
    truncated: Boolean!
    # 任一来源失败/超时降级时为 true（前端提示可能不完整，可重试）
    partial: Boolean!
  }

  extend type Query {
    homeOverview: HomeOverview!
    # 当前工作区可见实体的全局快速跳转只读检索。
    # - query：trim 后为空返回空 items（不扫描全量）；长度上限 100，超限 BAD_USER_INPUT；
    # - limit：缺省 20，允许 1..50，越界 BAD_USER_INPUT；
    # - 未登录：Not authenticated；
    # - 有 WorkspaceContext：按当前工作区返回，workspaceId=context.id；
    # - 无 WorkspaceContext（半迁移/单测无头场景）：按既有 actorFilter(userId) 一期回退运行，
    #   workspaceId=null；需要工作区上下文的 Bot/知识库来源安全跳过（不报 workspace not found），
    #   且 partial=true；
    # - 任何来源错误不阻断其他来源，置 partial=true 并记结构化日志。
    quickJumpSearch(query: String!, limit: Int = 20): QuickJumpResult!

    # 当前工作区 Needs You 聚合收件箱（五类待处理只读聚合）。
    # - limit：缺省 50，允许 1..100，越界 BAD_USER_INPUT；
    # - 未登录：Not authenticated；
    # - 有 WorkspaceContext：按当前工作区过滤；无上下文（半迁移/单测无头场景）沿用
    #   userOwnedFilter(userId)/actorFilter(userId) 一期回退，不涉及需要工作区上下文的 KB/Bot 服务；
    # - 任何来源错误不阻断其他来源，置 partial=true 并记结构化日志。
    needsYouInbox(limit: Int = 50): NeedsYouInbox!
  }
`;
