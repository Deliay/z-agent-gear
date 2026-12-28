export const controllerTypeDefs = `#graphql
  enum ControllerType {
    local
    cloud
    github
  }

  enum ControllerStatus {
    online
    offline
    registering
    unbound
  }

  enum ControllerKeyStatus {
    active
    revoked
    expired
  }

  type ControllerKey {
    id: ID!
    name: String!
    type: ControllerType!
    keyPrefix: String!
    status: ControllerKeyStatus!
    rawKey: String
    lastUsedAt: String
    createdAt: String!
    updatedAt: String!
  }

  type ControllerPtyFeatures {
    tuiAttach: Boolean!
    ptyCliHook: Boolean!
  }

  type Controller {
    id: ID!
    name: String!
    hostname: String!
    type: ControllerType!
    status: ControllerStatus!
    keyId: ID!
    version: String!
    worktreeDir: String
    lastHeartbeatAt: String
    # 交互式终端能力（agent-gear register 上报，白名单归一化写入；未上报/旧版本缺省 false）
    ptyAvailable: Boolean!
    # 细粒度终端能力（TUI 接管 / PTY_CLI Hook 托管；缺省双 false）
    ptyFeatures: ControllerPtyFeatures!
    # 资源进程域能力（agent-gear register 上报，白名单归一化写入；旧版未上报为 null）
    resourceScopeCapabilities: ControllerResourceScopeCapabilities
    createdAt: String!
    updatedAt: String!
  }

  type ControllerWorkflowConcurrency {
    # 当前生效上限（与 Controller.maxConcurrentWorkflows 一致）
    maxConcurrentWorkflows: Int!
    # 当前占用并发槽位的工作流实例数（含调小上限/温和超额后的已持槽实例）
    activeWorkflowCount: Int!
    # 正在 FIFO 排队等待槽位的未删除工作流实例数（不含已预约出队项；
    # 排除 concurrencySlotHeld=true 的内部继承排空临时项）
    queuedWorkflowCount: Int!
    # 剩余可立即分配槽位数：max(0, maxConcurrentWorkflows - activeWorkflowCount - 出队预约占用)。
    # 注意：在途出队预约（queueClaimedAt != null 且 concurrencySlotHeld=false）暂不计入
    # activeWorkflowCount / queuedWorkflowCount，但会扣减 slotsAvailable；
    # 因此 activeWorkflowCount + slotsAvailable 不必恒等于 maxConcurrentWorkflows。
    slotsAvailable: Int!
    # 有序等待队列（按 queueSeq 升序；position 从 1 开始）；不含已预约出队项与内部继承排空临时项
    queue: [ControllerWorkflowQueueEntry!]!
  }

  type ControllerWorkflowQueueEntry {
    workflowInstanceId: ID!
    workflowInstanceName: String!
    # 实例进入当前控制器队列的时间（ISO 字符串）
    queuedAt: String!
    # 队列内当前排位（1-based）
    position: Int!
  }

  extend type Controller {
    defaultMcp: ControllerDefaultMcp!
    # agent-gear 版本信息：仅 type=local 求值（云容器走 CloudHost.agentGearVersion，其它类型 null）。
    # 只读派生，不提供远程升级；本地控制器需按「复制升级命令」引导手动升级并重启。
    agentGearVersion: AgentGearVersion
    # 单个控制器最大同时执行工作流数；默认 2，存量缺失/非法读侧归一为 2
    maxConcurrentWorkflows: Int!
    # 只读派生并发概览（按需解析，不落库）
    workflowConcurrency: ControllerWorkflowConcurrency!
  }

  type AgentGearVersion {
    currentVersion: String
    latestVersion: String
    upgradeAvailable: Boolean!
  }

  # 新建会话默认注入的 MCP（存量控制器缺失时归一为
  # { useAllEnabled: true, serverIds: [], customMcpServerIds: [] }）
  type ControllerDefaultMcp {
    useAllEnabled: Boolean!
    serverIds: [ID!]!
    # 工作区级自定义 MCP 默认注入集合；独立于 useAllEnabled（无启用开关，仅显式列表）
    customMcpServerIds: [ID!]!
  }

  input CreateKeyInput {
    name: String!
    type: ControllerType! = local
  }

  input RenameInput {
    id: ID!
    name: String!
  }

  input RegenerateControllerKeyInput {
    controllerId: ID!
  }

  type CreateKeyPayload {
    key: ControllerKey!
    rawKey: String!
  }

  extend type Query {
    controllerKeys: [ControllerKey!]!
    controllers: [Controller!]!
    controller(id: ID!): Controller
  }

  extend type Mutation {
    createControllerKey(input: CreateKeyInput!): CreateKeyPayload!
    renameControllerKey(input: RenameInput!): ControllerKey!
    renameController(input: RenameInput!): Controller!
    unbindController(id: ID!): Boolean!
    setControllerWorktreeDir(controllerId: ID!, worktreeDir: String!): Controller!
    setControllerDefaultMcp(controllerId: ID!, useAllEnabled: Boolean!, serverIds: [ID!] = [], customMcpServerIds: [ID!]): Controller!
    regenerateControllerKey(input: RegenerateControllerKeyInput!): CreateKeyPayload!
    # 校验：maxConcurrentWorkflows 必须为 1~100 的整数；非法拒绝且零副作用。
    # 只读工作区（global 工作区 + developer 角色）拒绝：global workspace is read-only。
    # 保存后热生效：调大立即触发该控制器 FIFO 出队至新上限；调小不中断已持槽工作流。
    setControllerMaxConcurrentWorkflows(
      controllerId: ID!
      maxConcurrentWorkflows: Int!
    ): Controller!
  }
`;
