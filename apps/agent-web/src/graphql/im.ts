import { gql } from '@apollo/client';

/**
 * IM 双向交互闭环 GraphQL 文档（契约 `contracts/im-integration.graphql`）。
 *
 * 选择集与契约字段逐字一致；复用字段集一律使用标准 fragment，禁止字符串拼接。
 * 凭据永不回显：仅选择 `configuredCredentials`（键名）与 `credentialSet`。
 */

export const IM_CALLBACK_ENDPOINT_FIELDS = gql`
  fragment ImCallbackEndpointFields on ImCallbackEndpoint {
    purpose
    url
  }
`;

export const IM_APP_CONNECTION_FIELDS = gql`
  fragment ImAppConnectionFields on ImAppConnection {
    id
    platform
    name
    mode
    enabled
    publicConfig
    configuredCredentials
    callbackEndpoints {
      ...ImCallbackEndpointFields
    }
    status
    lastEventAt
    lastErrorCode
    healthUpdatedAt
    createdByUserId
    createdAt
    updatedAt
  }
  ${IM_CALLBACK_ENDPOINT_FIELDS}
`;

export const IM_BINDABLE_APP_FIELDS = gql`
  fragment ImBindableAppFields on ImBindableApp {
    appConnectionId
    platform
    name
    mode
    bindMethods
  }
`;

export const IM_USER_BINDING_FIELDS = gql`
  fragment ImUserBindingFields on ImUserBinding {
    id
    platform
    appConnectionId
    appName
    externalUserId
    displayName
    bindMethod
    status
    credentialSet
    boundAt
    lastUsedAt
    revokedAt
  }
`;

export const IM_LINK_CODE_PAYLOAD_FIELDS = gql`
  fragment ImLinkCodePayloadFields on ImLinkCodePayload {
    code
    expiresAt
    instruction
    platform
    appConnectionId
  }
`;

export const WECHAT_QR_AUTH_PAYLOAD_FIELDS = gql`
  fragment WechatQrAuthPayloadFields on WechatQrAuthPayload {
    qrId
    status
    qrContent
    qrImageDataUrl
    expiresAt
    errorCode
  }
`;

export const IM_OAUTH_START_PAYLOAD_FIELDS = gql`
  fragment ImOAuthStartPayloadFields on ImOAuthStartPayload {
    authorizeUrl
    expiresAt
  }
`;

export const IM_CONNECTIVITY_TEST_RESULT_FIELDS = gql`
  fragment ImConnectivityTestResultFields on ImConnectivityTestResult {
    success
    errorCode
    errorMessage
    durationMs
  }
`;

export const IM_CHANNEL_TEST_RESULT_FIELDS = gql`
  fragment ImChannelTestResultFields on ImChannelTestResult {
    success
    errorCode
    errorMessage
    durationMs
  }
`;

export const BOT_IM_CHANNEL_BINDING_FIELDS = gql`
  fragment BotImChannelBindingFields on BotImChannelBinding {
    id
    botId
    workspaceId
    appConnectionId
    platform
    appName
    routeType
    channelId
    channelName
    enabled
    redactSensitiveContent
    lastMessageAt
    createdByUserId
    createdAt
    updatedAt
  }
`;

export const GET_IM_APP_CONNECTIONS = gql`
  query GetImAppConnections {
    imAppConnections {
      ...ImAppConnectionFields
    }
  }
  ${IM_APP_CONNECTION_FIELDS}
`;

export const GET_IM_APP_CONNECTION = gql`
  query GetImAppConnection($id: ID!) {
    imAppConnection(id: $id) {
      ...ImAppConnectionFields
    }
  }
  ${IM_APP_CONNECTION_FIELDS}
`;

export const GET_IM_BINDABLE_APPS = gql`
  query GetImBindableApps {
    imBindableApps {
      ...ImBindableAppFields
    }
  }
  ${IM_BINDABLE_APP_FIELDS}
`;

export const GET_IM_USER_BINDINGS = gql`
  query GetImUserBindings($platform: ImPlatform) {
    imUserBindings(platform: $platform) {
      ...ImUserBindingFields
    }
  }
  ${IM_USER_BINDING_FIELDS}
`;

export const GET_BOT_IM_CHANNEL_BINDINGS = gql`
  query GetBotImChannelBindings($botId: ID!) {
    botImChannelBindings(botId: $botId) {
      ...BotImChannelBindingFields
    }
  }
  ${BOT_IM_CHANNEL_BINDING_FIELDS}
`;

export const GET_WECHAT_QR_AUTH_SESSION = gql`
  query GetWechatQrAuthSession($qrId: ID!) {
    wechatQrAuthSession(qrId: $qrId) {
      ...WechatQrAuthPayloadFields
    }
  }
  ${WECHAT_QR_AUTH_PAYLOAD_FIELDS}
`;

export const CREATE_IM_APP_CONNECTION = gql`
  mutation CreateImAppConnection($input: CreateImAppConnectionInput!) {
    createImAppConnection(input: $input) {
      ...ImAppConnectionFields
    }
  }
  ${IM_APP_CONNECTION_FIELDS}
`;

export const UPDATE_IM_APP_CONNECTION = gql`
  mutation UpdateImAppConnection($id: ID!, $input: UpdateImAppConnectionInput!) {
    updateImAppConnection(id: $id, input: $input) {
      ...ImAppConnectionFields
    }
  }
  ${IM_APP_CONNECTION_FIELDS}
`;

export const DELETE_IM_APP_CONNECTION = gql`
  mutation DeleteImAppConnection($id: ID!) {
    deleteImAppConnection(id: $id)
  }
`;

export const TEST_IM_APP_CONNECTION = gql`
  mutation TestImAppConnection($id: ID!, $testUserBindingId: ID) {
    testImAppConnection(id: $id, testUserBindingId: $testUserBindingId) {
      ...ImConnectivityTestResultFields
    }
  }
  ${IM_CONNECTIVITY_TEST_RESULT_FIELDS}
`;

export const GENERATE_IM_USER_LINK_CODE = gql`
  mutation GenerateImUserLinkCode($appConnectionId: ID!) {
    generateImUserLinkCode(appConnectionId: $appConnectionId) {
      ...ImLinkCodePayloadFields
    }
  }
  ${IM_LINK_CODE_PAYLOAD_FIELDS}
`;

export const REVOKE_IM_USER_BINDING = gql`
  mutation RevokeImUserBinding($id: ID!) {
    revokeImUserBinding(id: $id)
  }
`;

export const START_WECHAT_QR_AUTH = gql`
  mutation StartWechatQrAuth($appConnectionId: ID!) {
    startWechatQrAuth(appConnectionId: $appConnectionId) {
      ...WechatQrAuthPayloadFields
    }
  }
  ${WECHAT_QR_AUTH_PAYLOAD_FIELDS}
`;

export const START_IM_OAUTH_BINDING = gql`
  mutation StartImOAuthBinding($appConnectionId: ID!) {
    startImOAuthBinding(appConnectionId: $appConnectionId) {
      ...ImOAuthStartPayloadFields
    }
  }
  ${IM_OAUTH_START_PAYLOAD_FIELDS}
`;

export const CREATE_BOT_IM_CHANNEL_BINDING = gql`
  mutation CreateBotImChannelBinding($botId: ID!, $input: CreateBotImChannelBindingInput!) {
    createBotImChannelBinding(botId: $botId, input: $input) {
      ...BotImChannelBindingFields
    }
  }
  ${BOT_IM_CHANNEL_BINDING_FIELDS}
`;

export const UPDATE_BOT_IM_CHANNEL_BINDING = gql`
  mutation UpdateBotImChannelBinding($id: ID!, $input: UpdateBotImChannelBindingInput!) {
    updateBotImChannelBinding(id: $id, input: $input) {
      ...BotImChannelBindingFields
    }
  }
  ${BOT_IM_CHANNEL_BINDING_FIELDS}
`;

export const DELETE_BOT_IM_CHANNEL_BINDING = gql`
  mutation DeleteBotImChannelBinding($id: ID!) {
    deleteBotImChannelBinding(id: $id)
  }
`;

export const TEST_BOT_IM_CHANNEL_BINDING = gql`
  mutation TestBotImChannelBinding($id: ID!) {
    testBotImChannelBinding(id: $id) {
      ...ImChannelTestResultFields
    }
  }
  ${IM_CHANNEL_TEST_RESULT_FIELDS}
`;
