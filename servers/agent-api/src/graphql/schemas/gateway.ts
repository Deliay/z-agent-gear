export const gatewayTypeDefs = `#graphql
  type Gateway {
    id: ID!
    controllerId: ID!
    name: String!
    port: Int!
    status: String!
    createdAt: String!
    endpoint: String!
    # 创建该端点的会话若归属进程域则关联；无进程域为 null（只读）
    resourceScopeId: ID
  }

  type GatewayList {
    gateways: [Gateway!]!
    total: Int!
    limit: Int!
  }

  type GatewayPreviewToken {
    token: String!
    previewNonce: String!
    basePath: String!
    endpoint: String!
    expiresAt: String!
  }

  extend type Query {
    gateways(controllerId: ID!): GatewayList!
  }

  extend type Mutation {
    createGateway(controllerId: ID!, name: String!, port: Int!): Gateway!
    deleteGateway(controllerId: ID!, name: String!): Boolean!
    createGatewayPreviewToken(
      sessionId: ID
      controllerId: ID!
      gatewayName: String!
    ): GatewayPreviewToken!
  }
`;
