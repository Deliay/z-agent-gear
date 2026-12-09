import { gql } from '@apollo/client'

/**
 * Git 变更与交付（#722）共享字段集。
 *
 * 生成物（`generated/schema.ts` / `generated/operations.ts`）由 `graphql:codegen`
 * 从 `contracts/agent-session.graphql` 生成，禁止手改。
 */

export const GIT_FILE_ENTRY_FIELDS = gql`
  fragment GitFileEntryFields on GitFileEntry {
    path
    oldPath
    changeType
    binary
    additions
    deletions
  }
`

export const SESSION_GIT_STATUS_FIELDS = gql`
  ${GIT_FILE_ENTRY_FIELDS}
  fragment SessionGitStatusFields on SessionGitStatus {
    isGitRepo
    currentBranch
    baseBranch
    ahead
    behind
    staged {
      ...GitFileEntryFields
    }
    unstaged {
      ...GitFileEntryFields
    }
    untracked {
      ...GitFileEntryFields
    }
    totalCount
  }
`
