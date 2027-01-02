// 对齐 contracts/im-integration.graphql（双写守卫见 ./im-integration.test.ts 逐字比对，禁止单边修改）
export const imIntegrationTypeDefs = `#graphql
enum ImPlatform {
  SLACK
  FEISHU
  QQ
  WECHAT
  WECOM
}

enum ImConnectionMode {
  # Slack
  EVENTS_API
  SOCKET_MODE
  # 飞书 / QQ / 企业微信共用语义按平台校验
  WEBHOOK
  LONG_CONNECTION
  # QQ WebSocket Gateway
  WEBSOCKET
  # 企业微信智能机器人长连接
  WECOM_WS
  # 个人微信 iLink 二维码授权 + getupdates 长轮询
  ILINK_POLLING
}

enum ImConnectionStatus {
  DISABLED
  CONNECTING
  CONNECTED
  DISCONNECTED
  ERROR
}

enum ImChannelRouteType {
  DM
  GROUP
  CHANNEL
}

enum ImBindingMethod {
  LINK_CODE
  OAUTH
  QR
}

enum ImUserBindingStatus {
  ACTIVE
  REVOKED
}

# 个人微信扫码授权状态：PENDING/SCANNED 为非终态；CONFIRMED/EXPIRED/FAILED 为终态且不可逆
enum WechatQrAuthStatus {
  # 等待扫码
  PENDING
  # 已扫码，等待手机确认
  SCANNED
  # 已确认且成员绑定写入成功（终态）
  CONFIRMED
  # 已过期（终态；errorCode=IM_QR_AUTH_EXPIRED）
  EXPIRED
  # 已失败（终态；errorCode 为白名单原因）
  FAILED
}

# 服务端生成的回调端点（前端禁止自行拼接；purpose 例如 EVENTS / INTERACTIONS / CARD_CALLBACK / OAUTH_CALLBACK）
type ImCallbackEndpoint {
  purpose: String!
  url: String!
}

type ImAppConnection {
  id: ID!
  platform: ImPlatform!
  name: String!
  mode: ImConnectionMode!
  enabled: Boolean!
  # 非敏感公开配置（如 appId / clientId / corpId / agentId 等，按平台白名单校验）
  publicConfig: JSON
  # 已配置的凭据键名列表；仅返回键名，永不返回值/密文（WECHAT 接入为 []——扫码凭据按成员 ImUserBinding 独立保存）
  configuredCredentials: [String!]!
  # 服务端按模式生成的回调地址列表；长连接/长轮询模式为空
  callbackEndpoints: [ImCallbackEndpoint!]!
  # 运行期健康状态（来自共享健康状态存储）
  status: ImConnectionStatus!
  lastEventAt: String
  lastErrorCode: String
  healthUpdatedAt: String
  createdByUserId: ID!
  createdAt: String!
  updatedAt: String!
}

type ImBindableApp {
  appConnectionId: ID!
  platform: ImPlatform!
  name: String!
  mode: ImConnectionMode!
  bindMethods: [ImBindingMethod!]!
}

type ImUserBinding {
  id: ID!
  platform: ImPlatform!
  appConnectionId: ID!
  appName: String!
  # 平台稳定用户标识（Slack user_id / 飞书 open_id / QQ openid / 企业微信 userid / 个人微信 ilink_user_id）
  externalUserId: String!
  displayName: String
  bindMethod: ImBindingMethod!
  status: ImUserBindingStatus!
  # 该绑定是否已持有加密的成员级平台凭据（个人微信 WECHAT：iLink 扫码授权的 bot_token / ilink_bot_id，永不明文返回）
  credentialSet: Boolean!
  boundAt: String!
  lastUsedAt: String
  revokedAt: String
}

type ImLinkCodePayload {
  code: String!
  expiresAt: String!
  # 展示给用户的引导语，如「在对应 IM 机器人私聊中发送 /zag link <code>」
  instruction: String!
  platform: ImPlatform!
  appConnectionId: ID!
}

type WechatQrAuthPayload {
  qrId: ID!
  status: WechatQrAuthStatus!
  # 展示用二维码内容（上游 qrcode_img_content，非内部轮询 token）；仅 PENDING 返回，其余状态为 null
  qrContent: String
  # 服务端本地渲染的可直接用于 <img src> 的图片 data URL（兼容上游 data:image/* 透传）；仅 PENDING 返回，其余状态为 null
  qrImageDataUrl: String
  expiresAt: String!
  # 终态原因码（IM_QR_AUTH_EXPIRED / IM_BINDING_CONFLICT / IM_CONNECTIVITY_TEST_FAILED / Im connection not enabled）
  errorCode: String
}

type ImOAuthStartPayload {
  authorizeUrl: String!
  expiresAt: String!
}

type ImConnectivityTestResult {
  success: Boolean!
  errorCode: String
  errorMessage: String
  durationMs: Int!
}

type ImChannelTestResult {
  success: Boolean!
  errorCode: String
  errorMessage: String
  durationMs: Int!
}

type BotImChannelBinding {
  id: ID!
  botId: ID!
  workspaceId: ID!
  appConnectionId: ID!
  platform: ImPlatform!
  appName: String!
  routeType: ImChannelRouteType!
  # 平台频道 / 群组 / 私聊对象标识（Slack channel id、飞书 chat_id、QQ group_openid/guild channel id、企业微信 chatid、个人微信私聊对象标识）；
  # 特殊值 "*" 表示应用级默认私聊路由（仅 routeType=DM 允许；同一 appConnection 至多一个默认 DM；个人微信推荐使用）
  channelId: String!
  channelName: String
  enabled: Boolean!
  # 脱敏策略：默认 true；GROUP / CHANNEL 强制 true 且服务端拒绝 false
  redactSensitiveContent: Boolean!
  lastMessageAt: String
  createdByUserId: ID!
  createdAt: String!
  updatedAt: String!
}

input ImCredentialInput {
  # 平台凭据键名（如 Slack: botToken / signingSecret / appToken / clientSecret；
  # 飞书: appSecret / encryptKey / verificationToken；
  # QQ: appSecret（AppId 在 publicConfig.appId；QQ 官方无独立 botSecret）；
  # 企业微信: corpSecret / token / encodingAesKey；个人微信无手工凭据）
  key: String!
  secret: String!
}

input CreateImAppConnectionInput {
  platform: ImPlatform!
  name: String!
  mode: ImConnectionMode!
  enabled: Boolean = true
  publicConfig: JSON
  # WECHAT(ILINK_POLLING) 仅启用通道开关，允许 credentials: []（禁止管理员写入成员扫码凭据）；其余平台必填
  credentials: [ImCredentialInput!]!
}

input UpdateImAppConnectionInput {
  name: String
  mode: ImConnectionMode
  enabled: Boolean
  publicConfig: JSON
  # 传入即新增/轮换对应键的凭据（旧值立即失效）；未传入的键保持不变
  credentials: [ImCredentialInput!]
}

input UpdateBotImChannelBindingInput {
  # 仅 DM/GROUP/CHANNEL 与频道标识不可通过更新迁移到其他 Bot；Bot 归属创建后不可变
  channelName: String
  enabled: Boolean
  redactSensitiveContent: Boolean
}

input CreateBotImChannelBindingInput {
  appConnectionId: ID!
  routeType: ImChannelRouteType!
  # 精确频道/群组/私聊对象标识；"*" 表示应用级默认私聊路由（仅 routeType=DM 允许，每 appConnection 至多一个）
  channelId: String!
  channelName: String
  enabled: Boolean = true
  redactSensitiveContent: Boolean = true
}

extend type Query {
  "租户级 IM 应用配置列表（仅租户管理员可见；凭据仅返回已配置键名）"
  imAppConnections: [ImAppConnection!]!

  "单条 IM 应用配置（仅租户管理员）"
  imAppConnection(id: ID!): ImAppConnection

  "当前用户可显式绑定的已启用 IM 平台接入（成员视图）"
  imBindableApps: [ImBindableApp!]!

  "本人已绑定与被解绑的 IM 账号（仅本人可见；不返回他人绑定）"
  imUserBindings(platform: ImPlatform): [ImUserBinding!]!

  "指定 Bot 的 IM 频道路由绑定（Bot 所属工作区可见）"
  botImChannelBindings(botId: ID!): [BotImChannelBinding!]!

  # 查询本人发起的扫码授权会话状态：仅从 Redis 只读缓存投影，不等待上游长轮询；
  # 仅发起用户本人（userId+tenantId）可读，会话不存在或非本人/跨租户统一抛 IM_QR_AUTH_NOT_FOUND；
  # 过期/旧格式会话收敛为 EXPIRED + errorCode=IM_QR_AUTH_EXPIRED；非终态时按需懒启动单飞后台轮询器。
  "查询本人发起的个人微信扫码授权会话状态（轮询用）"
  wechatQrAuthSession(qrId: ID!): WechatQrAuthPayload!
}

extend type Mutation {
  "创建租户级 IM 应用接入（仅租户管理员；凭据加密落库）"
  createImAppConnection(input: CreateImAppConnectionInput!): ImAppConnection!

  "更新接入配置/启停/轮换凭据（仅租户管理员；凭据永不回读）"
  updateImAppConnection(id: ID!, input: UpdateImAppConnectionInput!): ImAppConnection!

  "删除接入配置（仅租户管理员；删除即停用并入站拒绝，既有频道绑定标记不可用）"
  deleteImAppConnection(id: ID!): Boolean!

  "接入连通性测试（仅租户管理员；按平台验证订阅/握手/发送测试消息，结果脱敏）"
  testImAppConnection(id: ID!, testUserBindingId: ID): ImConnectivityTestResult!

  "生成一次性账号绑定码（当前用户；短时效，仅可用于目标接入平台）"
  generateImUserLinkCode(appConnectionId: ID!): ImLinkCodePayload!

  "解绑本人 IM 账号（仅本人绑定可解绑）"
  revokeImUserBinding(id: ID!): Boolean!

  # 开始个人微信扫码授权绑定（仅当前用户）：校验接入属于当前租户且 platform=WECHAT、未删除、已启用
  # （不存在 Im connection not found；平台不符 IM_NOT_SUPPORTED；停用 Im connection not enabled）；
  # 上游申请失败/缺字段或服务端二维码渲染失败抛 IM_QR_AUTH_NOT_FOUND 且不创建会话；
  # 成功后返回 PENDING 会话（含 qrImageDataUrl）并异步启动按会话单飞的后台轮询器，内部 pollToken 不对外投影；
  # 确认后凭据加密写入该成员 ImUserBinding 并启动按 bindingId 的长轮询，不写租户级接入凭据。
  "开始个人微信扫码授权绑定（仅当前用户；返回二维码与过期时间；确认后凭据加密写入该成员 ImUserBinding 并启动按 bindingId 的长轮询，不写租户级接入凭据）"
  startWechatQrAuth(appConnectionId: ID!): WechatQrAuthPayload!

  "开始平台 OAuth 绑定（平台支持时；返回授权地址，回调完成显式绑定）"
  startImOAuthBinding(appConnectionId: ID!): ImOAuthStartPayload!

  "为指定 Bot 创建 IM 频道路由绑定（Bot 所属工作区可写）"
  createBotImChannelBinding(botId: ID!, input: CreateBotImChannelBindingInput!): BotImChannelBinding!

  "更新频道绑定启停/名称/脱敏策略（公开频道脱敏不可关闭；Bot 归属不可变）"
  updateBotImChannelBinding(id: ID!, input: UpdateBotImChannelBindingInput!): BotImChannelBinding!

  "删除 IM 频道路由绑定（Bot 所属工作区可写）"
  deleteBotImChannelBinding(id: ID!): Boolean!

  "向指定频道绑定发送测试卡片/文本消息（Bot 所属工作区可写）"
  testBotImChannelBinding(id: ID!): ImChannelTestResult!
}
`;
