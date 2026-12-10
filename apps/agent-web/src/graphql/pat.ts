import { gql } from '@apollo/client'

/**
 * 个人访问令牌（PAT）GraphQL 文档（contracts/pat.graphql）。
 *
 * 红线：`rawToken` 仅创建响应返回一次，前端不持久化、不写入任何日志；
 * 列表/撤销出参只含 `tokenPrefix` 前缀预览。
 */

export const PERSONAL_ACCESS_TOKEN_FIELDS = gql`
  fragment PersonalAccessTokenFields on PersonalAccessToken {
    id
    name
    tokenPrefix
    workspaceIds
    scopes
    status
    expiresAt
    revokedAt
    lastUsedAt
    createdAt
  }
`

export const CREATE_PERSONAL_ACCESS_TOKEN = gql`
  mutation CreatePersonalAccessToken($input: CreatePersonalAccessTokenInput!) {
    createPersonalAccessToken(input: $input) {
      rawToken
      token {
        ...PersonalAccessTokenFields
      }
    }
  }
  ${PERSONAL_ACCESS_TOKEN_FIELDS}
`

export const REVOKE_PERSONAL_ACCESS_TOKEN = gql`
  mutation RevokePersonalAccessToken($id: ID!) {
    revokePersonalAccessToken(id: $id) {
      ...PersonalAccessTokenFields
    }
  }
  ${PERSONAL_ACCESS_TOKEN_FIELDS}
`
