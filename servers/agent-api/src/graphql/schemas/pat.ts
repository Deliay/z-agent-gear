// 对齐 contracts/pat.graphql（个人访问令牌，Issue #728）
export const patTypeDefs = `#graphql
  enum PatScope {
    SESSIONS_READ
    SESSIONS_WRITE
    WORKFLOWS_READ
    WORKFLOWS_TRIGGER
    WORKGROUPS_DISPATCH
  }

  enum PatStatus {
    ACTIVE
    EXPIRED
    REVOKED
  }

  type PersonalAccessToken {
    id: ID!
    name: String!
    tokenPrefix: String!
    workspaceIds: [ID!]!
    scopes: [PatScope!]!
    status: PatStatus!
    expiresAt: String!
    revokedAt: String
    lastUsedAt: String
    createdAt: String!
  }

  input CreatePersonalAccessTokenInput {
    name: String!
    workspaceIds: [ID!]!
    scopes: [PatScope!]!
    expiresAt: String!
  }

  type CreatePersonalAccessTokenPayload {
    token: PersonalAccessToken!
    rawToken: String!
  }

  extend type Query {
    personalAccessTokens: [PersonalAccessToken!]!
  }

  extend type Mutation {
    createPersonalAccessToken(input: CreatePersonalAccessTokenInput!): CreatePersonalAccessTokenPayload!
    revokePersonalAccessToken(id: ID!): PersonalAccessToken!
  }
`;
