export const sessionTypeDefs = `#graphql
  scalar JSON
  enum SessionStatus {
    creating
    connecting
    idling
    running
    disconnected
    ended
  }

  enum HarnessProtocolMode {
    ACP
    PTY_CLI
  }

  enum SessionPtyLaunchMode {
    SHELL
    TUI_ATTACH
    PTY_CLI
  }

  enum AcpServerType {
    opencode
    github_copilot
    claude_code
    gemini_cli
    codex
    mimo_code
    kimi_code
    deepseek_harness
  }

  enum AcpMessageDirection {
    input
    output
  }

  enum AcpMessageType {
    text
    image
    tool_call
    tool_result
    # plan 仅历史文档兼容保留：新计划状态不再写入 acpmessages，统一存储于 sessionplans（Session.plans 直读）
    plan
    error
    # 上下文压缩快照（compaction_update / compaction_summary_chunk 归一）
    compaction
    # 系统通知（notice 归一）
    notice
    permission_request
  }

  # 会话计划状态（多计划独立存储；刷新经 Session.plans 直读，不依赖历史消息）
  enum SessionPlanType {
    ITEMS
    MARKDOWN
    UNKNOWN
  }

  type SessionPlanEntry {
    content: String!
    priority: String!
    status: String!
  }

  type SessionPlan {
    planId: ID!
    planType: SessionPlanType!
    entries: [SessionPlanEntry!]!
    content: String
    path: String
    updatedAt: String!
  }

  type AgentMode {
    id: String!
    name: String!
    description: String
  }

  type AgentModelInfo {
    id: String!
    name: String!
    provider: String
    # 来源推断（仅 Session.availableModels 解析器填充，其余位置为 null）
    source: AgentModelSource
    sourceProvider: String
    group: String
    basis: String
  }

  enum ModelAccessMode {
    PROTOCOL
    FILE_SYNC
    FALLBACK
  }

  enum AgentFeatureStatus {
    supported
    partial
    unsupported
  }

  enum AgentModelSource {
    platform
    agent
    custom
    unknown
  }

  type AgentFeatureSupport {
    id: String!
    status: AgentFeatureStatus!
    detail: String
  }

  type AgentCapabilitySnapshot {
    protocolVersion: Int
    agentInfo: AgentInfo
    features: [AgentFeatureSupport!]!
    # 对端声明原文（agentCapabilities / authMethods / clientCapabilities），前端不查询
    raw: JSON
  }

  type SessionConfigOptionValue {
    value: String!
    name: String
  }

  type SessionConfigOption {
    id: String!
    name: String!
    description: String
    category: String
    type: String!
    currentValue: String
    options: [SessionConfigOptionValue!]
  }

  type PromptCapabilities {
    image: Boolean!
    audio: Boolean!
    embeddedContext: Boolean!
  }

  type AgentInfo {
    name: String!
    version: String
  }

  enum AuthMethodKind {
    env_var
    terminal
    agent
  }

  type AuthMethodInfo {
    id: String!
    kind: AuthMethodKind
    name: String
    description: String
    url: String
  }

  input MessageAttachmentInput {
    # image | audio | resource | resource_link
    type: String!
    data: String
    mimeType: String
    uri: String
    text: String
    name: String
    description: String
    size: Int
    title: String
  }

  # 提示词片段类型（本期 text/image；音频/视频类型预留不开放）
  enum PromptPartType {
    text
    image
  }

  # 提示词片段：文本或图片（本期）；音频/视频类型预留不开放
  input PromptPartInput {
    type: PromptPartType!
    # type=text 必填；trim 为空将被服务端过滤
    text: String
    # type=image 必填：base64（不含 data: 前缀）
    data: String
    # type=image 必填：如 image/png
    mimeType: String
    # 可选展示名（如截图文件名）
    name: String
  }

  # 待发提示词消费模式：QUEUE 排队按 FIFO 消费；STEER 立即纠偏（必要时安全中断当前轮次后优先续发）
  enum QueuedPromptMode {
    QUEUE
    STEER
  }

  # 待发提示词状态：PENDING 待发；DISPATCHING 派发中（瞬时）；CANCELLED 已取消（用户删除或连续派发失败终态）
  enum QueuedPromptStatus {
    PENDING
    DISPATCHING
    CANCELLED
  }

  # 提示词片段（输出形态）：type 为归一化字符串（text | image | audio | resource | resource_link），
  # 不复用输入枚举 PromptPartType（attachments 归一化会产生 audio/resource/resource_link）
  type PromptPart {
    type: String!
    text: String
    # base64（不含 data: 前缀，仅 image/audio）；列表态与实时快照投影中恒为 null
    data: String
    mimeType: String
    name: String
    # resource / resource_link 附件归一化字段（与 MessageAttachmentInput 对齐）
    uri: String
    description: String
    size: Int
    title: String
  }

  # 会话待发队列项（SessionQueuedPrompt 聚合，agent-api 唯一事实源）
  type QueuedPrompt {
    id: ID!
    sessionId: ID!
    # 合并文本（多片段文本拼接；无文本片段时为空串）
    content: String!
    # 有序全量片段（无片段时为空数组）；列表/快照摘要投影中非文本块 data 恒为 null
    parts: [PromptPart!]!
    mode: QueuedPromptMode!
    status: QueuedPromptStatus!
    # 派发连续失败终态的原因（可空；用户删除为 null）
    error: String
    createdAt: String!
    updatedAt: String!
  }

  # Review 状态：PENDING 待评审；APPROVED 通过；REJECTED 驳回；COMMENTED 仅评论；CANCELLED 已取消（超时/会话结束/用户取消）
  enum SessionReviewStatus {
    PENDING
    APPROVED
    REJECTED
    COMMENTED
    CANCELLED
  }

  # 提交动作（对齐 GitHub PR Review 语义）
  enum SessionReviewAction {
    approve
    reject
    comment
  }

  # 会话内建 Review（Agent 经平台 MCP review 工具发起，用户逐文件批注并给出总体结论）
  type SessionReview {
    id: ID!
    sessionId: ID!
    # 待评审文件（相对会话工作区的展示路径）
    files: [String!]!
    # 所属会话标题（查询派生，不落库）：homeOverview.sessionReviews / sessionReview(id) / sessionReviews 查询统一补齐，
    # 会话已删除或不可见时为 null；MCP 回执与 SSE 载荷不含该字段
    sessionTitle: String
    # 评审背景说明（Agent 经 MCP review 工具传入；纯文本，仅展示；未提供/纯空白为 null）
    summary: String
    status: SessionReviewStatus!
    # 按文件聚合的批注：{ [file: string]: ReviewComment[] }；PENDING/CANCELLED 为 null
    fileReviews: JSON
    # 总体评审意见
    comment: String
    # 取消原因（status=CANCELLED 时）：timeout | session_closed | user_cancelled | generation_cancelled
    # - timeout：超时（进程定时器或重启后后台兜底扫描收敛）
    # - session_closed：会话 ended/removed 收敛
    # - user_cancelled：用户在面板主动取消
    # - generation_cancelled：用户停止生成 / MCP 请求取消联动收敛
    cancelReason: String
    createdAt: String!
    resolvedAt: String
  }

  # 文件内容（经 fs:read-file relay；仅会话工作区内路径）
  type SessionFileContent {
    path: String!
    content: String!
    truncated: Boolean!
    sizeBytes: Int!
  }

  input SubmitSessionReviewInput {
    # 按文件聚合的批注：{ [file: string]: ReviewComment[] }
    fileReviews: JSON!
    comment: String
    status: SessionReviewAction!
  }

  # 交互式 PTY 终端一次性接入令牌（Issue #725）
  # token 为一次性短时效令牌（Redis GETDEL 消费，TTL 60s）；
  # cwd 由服务端按 worktreePath ?? cwd 锁定，客户端不可自选；
  # ptyId 为平台预分配 PTY 标识（{sessionId}:{uuid}）。
  type SessionTerminalTakeoverPayload {
    session: Session!
    ptyToken: SessionPtyToken!
  }

  type EndSessionTerminalTakeoverPayload {
    success: Boolean!
    resumed: Boolean!
    error: String
    session: Session
  }

  type SessionPtyToken {
    # 一次性令牌（携带即凭据，只返回一次）
    token: String!
    # 浏览器可达的 controller-api Socket.IO 地址
    endpoint: String!
    # 平台预分配 PTY 标识（{sessionId}:{uuid}）
    ptyId: String!
    sessionId: ID!
    controllerId: ID!
    # 锁定目录（worktreePath ?? cwd）
    cwd: String!
    # ISO 8601，60s
    expiresAt: String!
    launchMode: SessionPtyLaunchMode!
    attach: Boolean!
  }

  enum SessionRuntimeKind {
    ACP_CONTROLLER
    HOSTED_TOOL_LOOP
  }

  type Session {
    id: ID!
    # 工作目录 id（原 DB 字段 controllerWorkspaceId；租户工作区仍为 workspaceId）
    workingDirectoryId: ID
    userId: ID!
    # 运行时类型；存量 ACP 会话读侧归一为 ACP_CONTROLLER
    runtimeKind: SessionRuntimeKind!
    # 归属 Bot（Bot 会话才有；普通会话为 null）
    botId: ID
    # 托管会话无控制器：controllerId / controllerName / acpServerType 对 HOSTED_TOOL_LOOP 为 null
    controllerId: ID
    controllerName: String
    # 控制器类型；软删除云容器的 Controller 可能不在列表结果中，会话详情以此判定只读
    controllerType: ControllerType
    # 会话所属云容器（含已软删除留档）；普通主机/不存在时为 null
    cloudHost: CloudHost
    acpServerType: String
    status: SessionStatus!
    title: String
    externalSessionId: String
    cwd: String
    worktreePath: String
    worktreeBranch: String
    modes: [AgentMode!]
    currentModeId: String
    currentModel: AgentModelInfo
    availableModels: [AgentModelInfo!]
    currentModelId: String
    configOptions: [SessionConfigOption!]
    # 能力快照（会话初始化时协商结果；旧会话为 null）
    # 模型接入方式（controller-api 写入；旧会话为 null）
    modelAccessMode: ModelAccessMode
    agentCapabilities: AgentCapabilitySnapshot
    # 能力清单（由快照归一化；无快照返回空数组）
    features: [AgentFeatureSupport!]!
    # 当前计划集合（多计划独立存储；刷新直读，不依赖 history 历史加载）
    plans: [SessionPlan!]!
    # 待发队列（PENDING + DISPATCHING；STEER 优先，其余 createdAt 升序；摘要投影不含 base64 data）
    queuedPrompts: [QueuedPrompt!]!
    # 分叉来源会话（分叉会话才有，普通会话为 null）
    forkedFromSessionId: ID
    # 接力来源会话（跨 Harness 会话接力产生的新会话才有，普通会话为 null）
    handedOffFromSessionId: ID
    # 创建时系统提示词快照（未填写为 null）
    systemPrompt: String
    promptCapabilities: PromptCapabilities
    agentInfo: AgentInfo
    authRequired: Boolean!
    authMethods: [AuthMethodInfo!]
    supportsAdditionalDirectories: Boolean!
    permissionTimeoutAction: PermissionTimeoutAction
    workflowInstanceId: ID
    workflowNodeId: String
    # 归属工作组（工作组角色会话才有，普通会话为 null）
    workgroupInstanceId: ID
    # 归属工作组成员（工作组角色会话才有，普通会话为 null）
    workgroupMemberId: ID
    # 归档状态（true=已归档，收纳进侧边栏「已归档」分组；仅分组展示差异，不影响会话数据与进程）
    archived: Boolean!
    # 只读原因：null=可写；取值见 SessionReadOnlyReason。
    # 控制器缺失 / 工作目录缺失 / 云容器终态三场景统一（写路径拒绝文案统一 session is ended）
    readOnlyReason: SessionReadOnlyReason
    # 会话所属控制器是否支持交互式 PTY 终端
    # （派生读模型：Controller.ptyAvailable 且部署已配置 endpoint；不落库）
    ptyAvailable: Boolean!
    protocolMode: HarnessProtocolMode!
    terminalTakeoverActive: Boolean!
    tuiAttachAvailable: Boolean!
    cliAttentionActive: Boolean!
    cliAttentionMessage: String
    createdAt: String!
    updatedAt: String!
    endedAt: String
  }

  # 会话只读原因（统一只读判定场景，由服务端字段 resolver 实时计算，不落库）
  enum SessionReadOnlyReason {
    # 工作目录已删除
    WORKSPACE_MISSING
    # 控制器已解绑（不存在）
    CONTROLLER_MISSING
    # 云容器已停止/销毁/删除
    CLOUD_HOST_DESTROYED
    # 工作组角色已销毁（成员 DESTROYED 或成员行缺失；role_destroy / 归档后的成员会话）
    WORKGROUP_MEMBER_DESTROYED
    # 工作组成员会话失效（FAILED，保留现场）——仅放行 resume，
    # sendSessionMessage / cancelGeneration 仍拒绝
    WORKGROUP_MEMBER_FAILED
    # 工作组已归档或已删除（全部成员会话只读）
    WORKGROUP_ARCHIVED
  }

  # 删除工作区影响预查询（删除确认提示的连带会话数量；与实际连带归档共用同一匹配口径）
  type WorkingDirectoryArchiveImpact {
    # 该工作目录下将连带归档的普通会话数（不含工作流节点会话与已归档会话）
    sessionCount: Int!
  }

  # @deprecated 兼容别名：请使用 WorkingDirectoryArchiveImpact
  type WorkspaceArchiveImpact {
    # 该工作目录下将连带归档的普通会话数（不含工作流节点会话与已归档会话）
    sessionCount: Int!
  }

  # ---------- 只读终端流（SessionTerminal，Agent 自托管；不走 acpmessages） ----------

  enum SessionTerminalStatus {
    RUNNING
    EXITED
  }

  enum SessionTerminalCancelState {
    NONE
    PENDING
    ACCEPTED
    FAILED
  }

  enum SessionTerminalCancelErrorCode {
    TERMINAL_NOT_FOUND
    TERMINAL_ALREADY_EXITED
    TERMINAL_NOT_CANCELLABLE
    TERMINAL_CANCEL_REJECTED
    CANCEL_TIMEOUT
    CONTROLLER_UNAVAILABLE
  }

  # 只读终端（Agent 自托管；输出快照为 base64 字节，保真承载可能被切断的 UTF-8/ANSI）
  type SessionTerminal {
    id: ID!
    sessionId: ID!
    terminalId: String!
    toolCallId: String
    command: String
    cwd: String
    cols: Int
    rows: Int
    status: SessionTerminalStatus!
    exitCode: Int
    signal: String
    cancelState: SessionTerminalCancelState!
    cancelable: Boolean!
    output: String!
    outputTruncated: Boolean!
    outputBytes: Int!
    seq: Int!
    createdAt: String!
    updatedAt: String!
  }

  type CancelSessionTerminalPayload {
    success: Boolean!
    errorCode: SessionTerminalCancelErrorCode
    message: String
    terminal: SessionTerminal
  }

  enum CheckpointRevertMode {
    CODE_ONLY
    CODE_AND_CONVERSATION
  }

  enum CheckpointFileChangeType {
    modified
    added
    deleted
  }

  type SessionCheckpoint {
    id: ID!
    sessionId: ID!
    turnMessageId: ID
    turnSeq: Int!
    commitSha: String!
    treeSha: String!
    baseHeadSha: String
    changedFilesCount: Int!
    partial: Boolean!
    skippedPaths: [String!]!
    isPreRevert: Boolean!
    revertMode: CheckpointRevertMode
    undoneAt: String
    createdAt: String!
  }

  type CheckpointRevertPreview {
    files: [CheckpointRevertFile!]!
    modifiedCount: Int!
    addedCount: Int!
    deletedCount: Int!
    partial: Boolean!
    skippedPaths: [String!]!
    headAdvanced: Boolean!
    commitsSince: Int!
  }

  type CheckpointRevertFile {
    path: String!
    changeType: CheckpointFileChangeType!
  }

  type RevertCheckpointPayload {
    success: Boolean!
    preRevertCheckpointId: ID
    restoredPromptText: String
    error: String
  }

  type AcpMessage {
    id: ID!
    sessionId: ID!
    direction: AcpMessageDirection!
    type: AcpMessageType!
    content: JSON!
    metadata: String
    messageId: String
    # 归属子会话 id；null = 主会话流
    subagentId: String
    # 归属节点层级路径（根→自身，与 SubagentNode.path 同口径）
    subagentPath: [String!]!
    # 关联的轮次快照 id（该消息执行前创建；其余消息为 null）
    checkpointId: ID
    # true = 已被「回滚代码与对话」标记折叠（不物理删除）
    reverted: Boolean!
    createdAt: String!
  }

  # 原生 Subagent 子会话状态快照（三态；失败/取消由 stopReason 派生）
  enum SubagentState {
    running
    requires_action
    idle
  }

  type SubagentNode {
    id: ID!
    sessionId: ID!
    # ACP 子会话 id
    subagentId: String!
    # null = 主会话直接子节点
    parentSubagentId: String
    # 根→自身 subagentId 链（含自身）
    path: [String!]!
    # patch 语义，可空
    title: String
    description: String
    # 快照，可空（占位节点）
    state: SubagentState
    stopReason: String
    cancelSupported: Boolean!
    # 父会话流锚点，可空
    toolCallId: String
    startedAt: String!
    endedAt: String
    updatedAt: String!
  }

  type AcpCapability {
    type: String!
    available: Boolean!
    version: String
    checkedAt: String
    protocolMode: HarnessProtocolMode!
    displayName: String!
    tuiAttachAvailable: Boolean!
  }

  type AcpModeOption {
    id: String!
    name: String!
    description: String
  }

  type AcpModelOption {
    id: String!
    name: String!
    provider: String
  }

  # 指定 ACP 工具的 Mode/模型选项（由 controller 拉起空实例探测）
  type AcpServerOptions {
    modes: [AcpModeOption!]!
    models: [AcpModelOption!]!
    currentModeId: String
    currentModelId: String
    probedAt: String
  }

  type HistorySessionInfo {
    sessionId: String!
    title: String
    cwd: String!
    updatedAt: String
  }

  # 历史会话分页结果：nextCursor 为空表示末页
  type HistorySessionPage {
    sessions: [HistorySessionInfo!]!
    nextCursor: String
  }

  type ImportSessionResult {
    sessionId: ID!
    acpSessionId: String!
    title: String
    success: Boolean!
    error: String
    messageCount: Int
  }

  type AuthenticateSessionPayload {
    success: Boolean!
    # 认证后是否仍需认证（成功=false；失败/超时=true）
    authRequired: Boolean
    # 失败原因（含超时 authentication timed out）
    error: String
  }

  # 设置页主动发起 Harness 登录（复用 kimi login 设备码流程）
  input StartHarnessLoginInput {
    controllerId: ID!
    serverType: String! = kimi_code
  }

  type StartHarnessLoginPayload {
    requestId: String!
    # 命令是否已下发到控制器（终态由 SSE harness_login_required/resolved 收敛）
    dispatched: Boolean!
  }

  input LogoutHarnessInput {
    controllerId: ID!
    serverType: String! = kimi_code
  }

  type LogoutHarnessPayload {
    requestId: String!
    success: Boolean!
  }

  type DeleteHistorySessionPayload {
    success: Boolean!
    syncedToAgent: Boolean!
    error: String
  }

  type CreateSessionPayload {
    session: Session!
    queuedPrompt: QueuedPrompt
    contextAccepted: Boolean
    code: GitHubTrackerErrorCode
    error: String
  }

  enum PrFeedbackDeliveryMode {
    QUEUE
    STEER
  }

  input CreateSessionFromIssueInput {
    repoFullName: String!
    issueNumber: Int!
    controllerId: ID!
    workingDirectoryId: ID!
    acpServerType: String! = "opencode"
    modeId: ID
    modelId: ID
  }

  input DispatchPrFeedbackInput {
    repoFullName: String!
    pullRequestNumber: Int!
    checkRunIds: [ID!] = []
    reviewThreadIds: [ID!] = []
    customInstruction: String
    deliveryMode: PrFeedbackDeliveryMode = QUEUE
  }

  type ResumeSessionPayload {
    success: Boolean!
    status: SessionStatus!
    error: String
  }

  # ---------- 会话交互卡片（Elicitation / Ask Permission 持久化） ----------

  enum SessionInteractionKind {
    ELICITATION
    PERMISSION
  }

  enum SessionInteractionStatus {
    PENDING
    ACCEPTED
    DECLINED
    CANCELLED
    EXPIRED
    FAILED
  }

  type SessionInteractionEvent {
    state: SessionInteractionStatus!
    at: String!
    actor: String!
    detail: String
  }

  type SessionInteractionResponse {
    action: String
    outcome: String
    optionId: String
    values: JSON
  }

  type SessionInteraction {
    id: ID!
    sessionId: ID!
    interactionId: String!
    kind: SessionInteractionKind!
    status: SessionInteractionStatus!
    mode: String
    message: String
    requestedSchema: JSON
    url: String
    elicitationId: String
    toolCallId: String
    # 归属子会话 id；null = 主会话/不可归属
    subagentId: String
    toolCall: JSON
    options: JSON
    response: SessionInteractionResponse
    expiresAt: String
    createdAt: String!
    respondedAt: String
    resolvedAt: String
    history: [SessionInteractionEvent!]!
  }

  input CreateSessionInput {
    controllerId: ID!
    acpServerType: String! = opencode
    workingDirectoryId: ID
    workspaceId: ID @deprecated(reason: "use workingDirectoryId")
    enableWorktree: Boolean = false
    worktreeBranchSuffix: String
    existingWorktreePath: String
    # 缺省 = 按控制器 defaultMcp 解析；显式传数组（含 []）= 以调用方为准；云会话仍并入 agent-cloud-host-tools
    mcpServerIds: [ID!]
    # 自定义 MCP（工作区级）：缺省 / 显式 [] 均不注入；与 mcpServerIds 正交、可叠加。
    # 经平台代理转发提供——会话仅获得既有代理地址与会话级密钥，真实 endpoint/凭据不出服务端。
    # 签发时校验条目存在且当前工作区可见（不可见/不存在 → custom mcp server not found）
    customMcpServerIds: [ID!]
    # 附加工作目录（绝对路径）：透传 acp:start / session/new，Agent supportsAdditionalDirectories=true 时生效
    additionalDirectories: [String!]
    # 拉起前选择的模式/模型；缺省使用工具默认值
    modeId: ID
    modelId: ID
    # 可选系统提示词（纯文本，trim 后 ≤ 32,000 字符，空串视为未填）：
    # 仅当 Agent 声明 session.systemPrompt 时随 session/new 透传（append 模式）
    systemPrompt: String
  }

  input ForkSessionInput {
    sessionId: ID!
  }

  type ForkSessionPayload {
    session: Session!
  }

  # 交接上下文策略：SUMMARY=仅历史摘要；RECENT_TURNS=仅最近关键轮次（不调用模型）；HYBRID=摘要 + 最近轮次
  enum HandoffContextStrategy {
    SUMMARY
    RECENT_TURNS
    HYBRID
  }

  # 跨 Harness 会话接力入参（Issue #726）。
  # targetModeId/targetModelId 缺省时仅同 acpServerType 继承源会话当前值，跨 Harness 缺省 null；
  # recentTurnsCount 1..20，customNote ≤2,000 字符，越界抛 BAD_USER_INPUT。
  input HandoffSessionInput {
    sourceSessionId: ID!
    targetAcpServerType: String!
    targetModelId: ID
    targetModeId: ID
    strategy: HandoffContextStrategy = HYBRID
    recentTurnsCount: Int = 6
    includeGitDiff: Boolean = true
    customNote: String
  }

  input UpdateSessionTitleInput {
    sessionId: ID!
    # trim 后 1..200 字符；空/超长抛 title must be 1-200 characters
    title: String!
  }

  type UpdateSessionTitlePayload {
    session: Session!
    # 是否已下发 session/set_title（Agent 不支持/未下发为 false）
    syncedToAgent: Boolean!
  }

  # 变更查看维度（三维度总览）
  enum GitDiffScope {
    WORKING_TREE
    VS_BASE
    CHECKPOINT_RANGE
  }

  # 文件变更类型（口径对齐 CheckpointFileChangeType，扩展 renamed/untracked）
  enum GitFileChangeType {
    modified
    added
    deleted
    renamed
    untracked
  }

  # Git 交付闭环错误码（payload.code，SCREAMING 口径）
  enum GitErrorCode {
    GIT_NOT_A_REPO
    PATH_OUT_OF_BOUNDS
    CHECKPOINT_NOT_FOUND
    BASE_REF_NOT_FOUND
    DIFF_UNAVAILABLE
    NOTHING_TO_COMMIT
    NOTHING_TO_PUSH
    PUSH_REJECTED_NON_FAST_FORWARD
    PUSH_DEFAULT_BRANCH_BLOCKED
    PR_HEAD_EQUALS_BASE
    PR_DETACHED_HEAD
    PR_HEAD_NOT_PUSHED
    GITHUB_NOT_BOUND
    GH_UNAVAILABLE
    WORKSPACE_SHARED
    MODEL_UNAVAILABLE
    INSUFFICIENT_BALANCE
    CONTROLLER_UNAVAILABLE
    VALIDATION_ERROR
    UNKNOWN
  }

  # 变更文件条目（清单粒度；additions/deletions 为 stat 口径，二进制为 null）
  type GitFileEntry {
    path: String!
    oldPath: String
    changeType: GitFileChangeType!
    binary: Boolean!
    additions: Int
    deletions: Int
  }

  # 会话 Worktree 级 Git 状态（派生读模型，实时取自控制器，不落库）
  type SessionGitStatus {
    isGitRepo: Boolean!
    currentBranch: String
    baseBranch: String
    ahead: Int!
    behind: Int!
    staged: [GitFileEntry!]!
    unstaged: [GitFileEntry!]!
    untracked: [GitFileEntry!]!
    totalCount: Int!
  }

  # 单文件 Diff 汇总条目（目录 stat 汇总）
  type GitDiffFileSummary {
    path: String!
    oldPath: String
    changeType: GitFileChangeType!
    binary: Boolean!
    additions: Int
    deletions: Int
  }

  # 三维度 Diff 取数结果
  type SessionGitDiff {
    scope: GitDiffScope!
    baseBranch: String
    fromRef: String
    toRef: String
    filePath: String
    patch: String
    truncated: Boolean!
    sizeBytes: Int!
    files: [GitDiffFileSummary!]!
    generatedAt: String!
  }

  # AI 生成的 Commit Message
  type GeneratedCommitMessage {
    message: String!
    model: String
    truncatedInput: Boolean!
  }

  # PR 事实（双通道归一）
  type SessionPullRequest {
    number: Int!
    url: String!
    title: String!
    state: String!
    draft: Boolean!
    baseBranch: String!
    headBranch: String!
    source: String!
  }

  type StageGitFilesPayload {
    success: Boolean!
    status: SessionGitStatus
    code: GitErrorCode
    error: String
  }

  type CommitChangesPayload {
    success: Boolean!
    commitSha: String
    status: SessionGitStatus
    code: GitErrorCode
    error: String
  }

  type PushBranchPayload {
    success: Boolean!
    branch: String
    remote: String
    ahead: Int
    behind: Int
    code: GitErrorCode
    error: String
  }

  type CreatePrPayload {
    success: Boolean!
    created: Boolean!
    pullRequest: SessionPullRequest
    code: GitErrorCode
    error: String
  }

  extend type Query {
    # controllerId 可选：按控制器过滤
    # archived 可选：缺省/false 返回活跃（未归档）会话，true 返回已归档会话；与 includeWorkflowSessions 正交
    sessions(controllerId: ID, includeWorkflowSessions: Boolean, archived: Boolean): [Session!]!
    session(id: ID!): Session
    # subagentId 缺省 = 主会话流（subagentId: null）；指定 = 该子会话流；未知 id → 空列表
    sessionMessages(sessionId: ID!, before: ID, limit: Int, subagentId: String): [AcpMessage!]!
    # 会话只读终端快照（按 createdAt 升序）；归属校验同 sessionMessages（只读留档会话允许）
    sessionTerminals(sessionId: ID!): [SessionTerminal!]!
    # 会话快照列表（turnSeq 升序；含 pre-revert 保护快照）
    sessionCheckpoints(sessionId: ID!): [SessionCheckpoint!]!
    # 回滚影响预览（确认弹窗）：目标 checkpoint 必须属于该会话
    previewCheckpointRevert(sessionId: ID!, checkpointId: ID!): CheckpointRevertPreview!
    # 会话子会话树快照（按 path/createdAt 升序，含占位节点）；无子会话 → 空列表
    sessionSubagents(sessionId: ID!): [SubagentNode!]!
    acpCapabilities(controllerId: ID!): [AcpCapability!]!
    acpServerOptions(controllerId: ID!, acpServerType: String!): AcpServerOptions!
    # 历史会话列表（按 Agent session/list 游标分页）；cursor 缺省取第一页，nextCursor 为空即末页
    listHistorySessions(controllerId: ID!, workingDirectoryId: ID, workspaceId: ID, acpServerType: String = opencode, cursor: String): HistorySessionPage!
    # Review 查询：status 单值或 statuses 集合过滤（二者互斥，同给报
    # Provide either status or statuses, not both / BAD_USER_INPUT）；sessionId 过滤；缺省返回当前用户全部（PENDING 在前）。
    # statuses 为空数组等价无过滤；按非空 statuses 过滤上限 50，其余维持 20。
    sessionReview(id: ID!): SessionReview
    sessionReviews(status: SessionReviewStatus, statuses: [SessionReviewStatus!], sessionId: ID): [SessionReview!]!
    # 读取会话工作区内文件内容（fs:read-file relay；只读会话同样允许）
    sessionFileContent(sessionId: ID!, path: String!): SessionFileContent!
    # 会话交互记录（elicitation / permission）：归属校验同 sessionMessages（只读会话允许），按 createdAt 升序
    sessionInteractions(sessionId: ID!): [SessionInteraction!]!
    # Harness 登录态探测：无在线 kimi_code 控制器 / 版本过旧 / 探测超时或异常统一 UNKNOWN（不抛错）
    harnessLoginStatus(controllerId: ID!, serverType: String! = kimi_code): HarnessLoginStatus!
    # 单条队列项全量读取（编辑态用）：parts 携带完整 data（含 base64）。
    # 非归属会话 → Session not found（不泄露存在性）；本会话内不存在/非法 id 返回 null
    queuedPrompt(sessionId: ID!, queuedPromptId: ID!): QueuedPrompt
    # 会话 Worktree 级 Git 状态（入口角标 + 面板清单 + ahead/behind 徽标）
    sessionGitStatus(sessionId: ID!): SessionGitStatus!
    # 三维度 Diff：目录汇总恒返回；filePath 给定时附单文件 patch（512KB 截断）
    sessionGitDiff(
      sessionId: ID!
      scope: GitDiffScope!
      filePath: String
      staged: Boolean
      baseBranch: String
      fromCheckpointId: ID
      toCheckpointId: ID
    ): SessionGitDiff!
    # 当前分支既有 PR：open 优先，无 open 时取最近一次 closed/merged；null = 无 PR
    sessionPullRequest(sessionId: ID!): SessionPullRequest
    sessionPullRequestDetails(sessionId: ID!): RepoPullRequestDetail
  }

  extend type Mutation {
    createSession(input: CreateSessionInput!): CreateSessionPayload!
    # 从指定会话分叉出新会话（整会话；能力门控 session.fork）：失败不建档（无残留）
    forkSession(input: ForkSessionInput!): ForkSessionPayload!
    # 跨 Harness 会话接力（Issue #726）：同一工作区拉起目标 Harness 新会话并记录血缘
    handoffSession(input: HandoffSessionInput!): CreateSessionPayload!
    # 平台侧改名（即时生效）；Agent 声明 session.set_title 时 best-effort 回写，
    # 失败不阻断（syncedToAgent 记录是否下发）
    updateSessionTitle(input: UpdateSessionTitleInput!): UpdateSessionTitlePayload!
    closeSession(id: ID!): Boolean!
    deleteSession(id: ID!): Boolean!
    # 归档/取消归档会话（仅分组展示差异，不终止进程、不触发 acp 命令）；
    # 工作流节点会话拒绝 ARCHIVE_WORKFLOW_SESSION_UNSUPPORTED
    archiveSession(id: ID!, archived: Boolean!): Boolean!
    # 删除工作区影响预查询：将连带归档的普通会话数（用于删除确认提示，数量与实际归档一致）
    workingDirectoryArchiveImpact(id: ID!): WorkingDirectoryArchiveImpact!
    workspaceArchiveImpact(id: ID!): WorkspaceArchiveImpact! @deprecated(reason: "use workingDirectoryArchiveImpact")
    # parts 为有序提示词片段（text/image）；parts 非空时以 parts 为准组装提示词，content 保留合并文本兼容。
    # 服务端过滤 trim 为空的文本片段，全空抛 BAD_USER_INPUT('empty prompt')。
    # parts 为有序提示词片段（text/image）；attachments（image/audio/resource/resource_link）
    # 归一进同一有序 parts 链路（parts 在前、attachments 追加），12MB 上限，非法 type 抛 BAD_USER_INPUT。
    sendSessionMessage(sessionId: ID!, content: String!, type: AcpMessageType = text, attachments: [MessageAttachmentInput!], parts: [PromptPartInput!]): AcpMessage!
    # 签发交互式 PTY 一次性接入令牌（Issue #725）。写路径准入与 sendSessionMessage 同口径：
    # 非归属会话抛 Session not found；只读六场景 / 全局工作区只读角色抛 session is ended；
    # 控制器 ptyAvailable=false 抛 pty is not available；部署缺 CONTROLLER_API_PUBLIC_WS_ENDPOINT
    # 抛 pty endpoint is not configured。cwd 服务端锁定 worktreePath ?? cwd。
    createSessionPtyToken(sessionId: ID!): SessionPtyToken!
  beginSessionTerminalTakeover(sessionId: ID!): SessionTerminalTakeoverPayload!
  endSessionTerminalTakeover(sessionId: ID!): EndSessionTerminalTakeoverPayload!
    # 提交 Review 结论（PENDING→终态 CAS，重复提交抛 Review not found or already resolved）。
    # 载荷校验失败抛 BAD_USER_INPUT（结构 / 键域 / 数量 / 正文长度 / 总字节），且不改变评审状态。
    submitSessionReview(id: ID!, input: SubmitSessionReviewInput!): SessionReview!
    # 用户主动取消进行中的评审（仅 PENDING 可取消，CAS 失败统一 Review not found or already resolved；
    # 成功写 status=CANCELLED、cancelReason=user_cancelled，唤醒 MCP 等待器并推送 SSE）
    cancelSessionReview(id: ID!): SessionReview!
    # 停止生成：先下发 acp:cancel，再 best-effort 收敛该会话进行中的 PENDING Review
    # （CANCELLED / cancelReason=generation_cancelled）；无可取消评审时无副作用。
    cancelGeneration(sessionId: ID!): Boolean!
    # 中止指定终端进程（触发 ACP terminal/cancel）；写路径权限校验同 cancelGeneration
    cancelSessionTerminal(sessionId: ID!, terminalId: String!): CancelSessionTerminalPayload!
    # 回滚到指定快照（仅 idling；返回 pre-revert 保护快照 id 与目标轮次原文）
    revertSessionToCheckpoint(
      sessionId: ID!
      checkpointId: ID!
      mode: CheckpointRevertMode!
    ): RevertCheckpointPayload!
    # 撤销回滚：仅撤销 CODE_ONLY 回滚（CODE_AND_CONVERSATION 报 UNDO_NOT_SUPPORTED）
    undoCheckpointRevert(sessionId: ID!, preRevertCheckpointId: ID!): Boolean!
    # additionalDirectories 透传至 ACP session/new / session/resume（Agent supportsAdditionalDirectories=true 时生效）
    resumeSession(id: ID!, additionalDirectories: [String!]): ResumeSessionPayload!
    importHistorySessions(controllerId: ID!, workingDirectoryId: ID, workspaceId: ID, acpServerType: String = opencode, sessionIds: [String!]!): [ImportSessionResult!]!
    setSessionMode(sessionId: ID!, modeId: String!): Boolean!
    setSessionModel(sessionId: ID!, modelId: String!): Boolean!
    # value 为字符串承载；服务端按 configOption.type 校验：boolean 仅接受 "true"/"false"
    #（大小写归一）并转布尔下发；非法值抛 BAD_USER_INPUT；其他类型原样透传。
    setSessionConfigOption(sessionId: ID!, configId: String!, value: String!): Boolean!
    deleteHistorySession(sessionId: ID!, syncAgent: Boolean = true): DeleteHistorySessionPayload!
    # 提交 ACP 认证（失败走 {success:false, authRequired:true, error}，含超时；非本人抛 Session not found）
    authenticateAcpSession(sessionId: ID!, methodId: String!, input: JSON): AuthenticateSessionPayload!
    # ACP 登出（成功 true；失败/超时抛 GraphQLError）
    logoutAcpSession(sessionId: ID!): Boolean!
    # 设置页主动发起 Harness 登录（仅下发命令并返回发起回执；离线/单飞行/版本过旧分别抛错）
    startHarnessLogin(input: StartHarnessLoginInput!): StartHarnessLoginPayload!
    # 设置页主动登出 Harness（kimi logout + 凭据目录回退删除；失败抛 GraphQLError）
    logoutHarness(input: LogoutHarnessInput!): LogoutHarnessPayload!
    refreshAcpCapabilities(controllerId: ID!): [AcpCapability!]!
    # 删除该 controllerId+acpServerType 的探测缓存并立即重新探测（失败返回空选项）
    refreshAcpServerOptions(controllerId: ID!, acpServerType: String!): AcpServerOptions!
    # 入队（运行态主操作；空闲态入队即由派发器在 Mutation 内 await 后置消费）。
    # parts 非空时优先、attachments 归一化追加，口径同 sendSessionMessage；mode 仅接受 QUEUE（默认），
    # 传 STEER → BAD_USER_INPUT('use steerSession for steering')；单会话 PENDING 上限 20（QUEUE_FULL）。
    enqueueSessionPrompt(sessionId: ID!, content: String!, parts: [PromptPartInput!], attachments: [MessageAttachmentInput!], mode: QueuedPromptMode = QUEUE): QueuedPrompt!
    # 编辑排队内容（仅 PENDING）：parts 缺省保留非文本片段仅重建文本；显式非空全量替换重算；
    # 显式 [] 特例走纯文本口径（content.trim() 非空，落库 parts=[]）。
    updateQueuedPrompt(sessionId: ID!, queuedPromptId: ID!, content: String!, parts: [PromptPartInput!]): QueuedPrompt!
    # 删除排队项（PENDING → CANCELLED 软取消）；重复删除报 QUEUED_PROMPT_NOT_FOUND
    removeQueuedPrompt(sessionId: ID!, queuedPromptId: ID!): Boolean!
    # 运行中纠偏：content 新建 STEER；queuedPromptId 提升既有 PENDING 为 STEER；两者皆空报错
    steerSession(sessionId: ID!, content: String, parts: [PromptPartInput!], attachments: [MessageAttachmentInput!], queuedPromptId: ID): QueuedPrompt!
    # 「继续发送」/ 手动立即派发队首一条（STEER 优先 + FIFO，不改 mode）；无可派发项幂等返回 null
    dispatchQueuedPrompt(sessionId: ID!): QueuedPrompt
    # AI 生成 Commit Message（仅可写会话；已结束会话禁用防计费滥用与 Key 泄漏）
    generateSessionCommitMessage(sessionId: ID!, scope: GitDiffScope = WORKING_TREE): GeneratedCommitMessage!
    # 暂存 / 取消暂存（paths 相对工作区根；staged=false 为取消暂存）
    stageSessionGitFiles(sessionId: ID!, paths: [String!]!, staged: Boolean!): StageGitFilesPayload!
    # 提交：stageAll=true 全量（git add -A 口径），false 仅提交已暂存内容
    commitSessionChanges(sessionId: ID!, message: String!, stageAll: Boolean = true): CommitChangesPayload!
    # 推送当前分支（无 force 面；默认分支硬禁强推；无 upstream 自动 --set-upstream）
    pushSessionBranch(sessionId: ID!): PushBranchPayload!
    # 创建 PR（幂等：分支已有 PR 时 created=false 并返回既有 PR）
    createSessionPullRequest(
      sessionId: ID!
      title: String!
      body: String
      baseBranch: String
      draft: Boolean = false
    ): CreatePrPayload!
    createSessionFromIssue(input: CreateSessionFromIssueInput!): CreateSessionPayload!
    dispatchPrFeedbackToSession(sessionId: ID!, input: DispatchPrFeedbackInput!): QueuedPrompt!
  }
`;
