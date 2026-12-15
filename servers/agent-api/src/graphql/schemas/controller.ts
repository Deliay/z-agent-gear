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
    # 资源进程域能力（agent-gear register 上报，白名单归一化写入；旧版未上报为 null）
    resourceScopeCapabilities: ControllerResourceScopeCapabilities
    createdAt: String!
    updatedAt: String!
  }

  extend type Controller {
    defaultMcp: ControllerDefaultMcp!
    agentGearVersion: AgentGearVersion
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
  }
`;
