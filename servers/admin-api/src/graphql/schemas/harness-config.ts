export const harnessConfigTypeDefs = `#graphql
  # Harness 来源：BUILTIN = 内置；CUSTOM = 自定义 Harness 工作负载
  enum HarnessConfigSource {
    BUILTIN
    CUSTOM
  }

  # 历史大写枚举（deprecated；无 Query/Mutation 再使用，供旧客户端 codegen 过渡）
  enum HarnessProtocolMode {
    ACP
    PTY_CLI
  }

  enum HarnessType {
    OPENCODE
    KIMI_CODE
    DEEPSEEK_HARNESS
  }

  # Harness 平台配置（harnessconfigs 集合，admin-api 唯一写方，agent-api 只读镜像）
  # - 列表 = 内置 + 全部 Harness 类型工作负载（管理端不做租户过滤）
  # - 主键口径 harnessKey（小写 slug）；未配置行以默认 /compact 归一返回
  type HarnessConfig {
    harnessKey: String!
    displayName: String!
    source: HarnessConfigSource!
    compactCommand: String!
    protocolMode: HarnessProtocolMode!
    tuiAttachCommand: [String!]!
    ptyCliCommand: [String!]!
    hookEnvName: String
    updatedAt: String!
  }

  input HarnessRuntimeConfigInput {
    protocolMode: HarnessProtocolMode
    tuiAttachCommand: [String!]
    ptyCliCommand: [String!]
    hookEnvName: String
  }

  extend type Query {
    # 全量 Harness 配置（内置 + 自定义；未配置的以默认 /compact 归一返回）
    adminHarnessConfigs: [HarnessConfig!]!
  }

  extend type Mutation {
    # 按 harnessKey upsert；key 非法/不存在返回 invalid harness key
    upsertHarnessConfig(harnessKey: String!, compactCommand: String!, runtime: HarnessRuntimeConfigInput): HarnessConfig!
  }
`;
