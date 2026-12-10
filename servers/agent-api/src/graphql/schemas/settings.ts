// 对齐 contracts/settings.graphql（设置页聚合查询，已定稿契约）
export const settingsTypeDefs = `#graphql
  # Harness（Agent 工具）登录态（派生值，不落库）：stat ~/.kimi-code/credentials/*.json 存在性
  enum HarnessLoginStatus {
    LOGGED_IN
    LOGGED_OUT
    # 无法判定（无在线 kimi_code 控制器 / 版本过旧 / 探测超时或异常）
    UNKNOWN
  }

  type SettingsOverview {
    # 替代 commitSettings
    commitSettings: CommitSettings!
    # 替代 providers（设置页两处共用，聚合后只取一次）
    providers: [Provider!]!
    # 替代 models
    models: [Model!]!
    # 替代 controllerKeys
    controllerKeys: [ControllerKey!]!
    # 替代 mcpServers
    mcpServers: [McpServer!]!
    # 替代 valutEntries
    valutEntries: [ValutNamespaceGroup!]!
    # 替代 customMcpServers
    customMcpServers: [CustomMcpServer!]!
    # 替代 customTools
    customTools: [CustomTool!]!
    # 替代 githubAccounts
    githubAccounts: [GitHubAccount!]!
    # 替代 githubAppUrl（{url,state}；只读上下文求值失败时 degrade 为 {url:'',state:''}）
    githubAppUrl: GitHubAppUrl!
    # 替代 myExternalLogins
    myExternalLogins: [ExternalLoginInfo!]!
    # 替代 authProviders
    authProviders: [AuthProviderInfo!]!
    # 替代 cloudStorageCapabilities
    cloudStorageCapabilities: CloudStorageCapabilities!
    # 替代 cloudStorages(includeDestroyed:false)
    cloudStorages: [CloudStorage!]!
    # 第 15 分支：Harness 登录态（在线 kimi_code 控制器派生；无候选/探测失败 degrade 为 UNKNOWN）
    harnessLoginStatus: HarnessLoginStatus!
    # 第 16 分支：个人访问令牌（PAT 列表；分支失败 degrade 为空数组，仅本卡片内联错误）
    personalAccessTokens: [PersonalAccessToken!]!
  }

  extend type Query {
    settingsOverview: SettingsOverview!
  }
`;
