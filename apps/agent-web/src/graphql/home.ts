import { gql } from '@apollo/client'
import { CLOUD_HOST_FIELDS } from './queries'
import { CONFIGURED_NODE_FIELDS, TEMPLATE_NODE_FIELDS } from './workflow'

// 对齐 contracts/home.graphql（首页展示优化聚合查询，已定稿契约）
//
// 命名 `HomeOverview`（非 `Get*` 前缀）以区别于普通 CRUD 查询，表明这是首页聚合入口。

const HOME_WORKFLOW_INSTANCE_FIELDS = gql`
  fragment HomeWorkflowInstanceFields on WorkflowInstance {
    id
    configuredWorkflowId
    controllerId
    workingDirectoryId
    resourceWorkspaceId
    name
    currentNodeNames
    lastNodeName
    lastNodeStatus
    archived
    unavailableReason
    resourceScopeRelation
    isolationMode
    resourceUnreleased
    # 内嵌子文档，零额外 DB 查询；索引页四档互斥筛选与类型感知状态文案依赖节点类型/状态
    nodes {
      id
      name
      type
      status
    }
    workingDirectory {
      id
      name
    }
    controller {
      id
      name
    }
    createdAt
    updatedAt
  }
`

export { HOME_WORKFLOW_INSTANCE_FIELDS }

export const HOME_OVERVIEW = gql`
  query HomeOverview {
    homeOverview {
      controllers {
        id
        name
        hostname
        type
        status
        keyId
        version
        lastHeartbeatAt
        ptyAvailable
        ptyFeatures {
          tuiAttach
          ptyCliHook
        }
        createdAt
        updatedAt
        resourceScopeCapabilities {
          supported
          cgroupV2
          dockerProxy
          platform
        }
        defaultMcp {
          useAllEnabled
          serverIds
          customMcpServerIds
        }
        gateways {
          gateways {
            id
            controllerId
            name
            port
            status
            createdAt
            endpoint
          }
          total
          limit
        }
        cloudHost {
          ...CloudHostFields
        }
      }
      sessions {
        id
        userId
        controllerId
        controllerName
        acpServerType
        runtimeKind
        botId
        protocolMode
        terminalTakeoverActive
        tuiAttachAvailable
        cliAttentionActive
        cliAttentionMessage
        status
        title
        externalSessionId
        cwd
        worktreePath
        worktreeBranch
        workflowInstanceId
        workflowNodeId
        archived
        createdAt
        updatedAt
        endedAt
      }
      sessionTotalCount
      workingDirectories {
        id
        userId
        controllerId
        name
        path
        isEnabled
        isGitRepo
        defaultBranch
        createdAt
        updatedAt
        worktrees {
          path
          branch
          sessionCount
          sessions {
            id
            title
            status
            worktreePath
            protocolMode
            cliAttentionActive
            cliAttentionMessage
          }
        }
      }
      workflowInstances {
        ...HomeWorkflowInstanceFields
      }
      todos {
        id
        type
        priority
        title
        description
        isRead
        data {
          requestId
          sessionId
          toolCallId
          toolCall {
            toolCallId
            title
            kind
            rawInput
            locations
          }
          options {
            optionId
            name
            kind
          }
        }
        elicitationData {
          requestId
          sessionId
          toolCallId
          mode
          message
          requestedSchema
          elicitationId
          url
        }
        harnessLoginData {
          requestId
          controllerId
          serverType
          trigger
          url
          userCode
          expiresAt
        }
        cliAttentionData {
          sessionId
          attentionSeq
          message
        }
        resolution
        resolvedAt
        expiresAt
        createdAt
      }
      unreadTodoCount
      sessionReviews {
        id
        sessionId
        sessionTitle
        files
        status
        fileReviews
        comment
        cancelReason
        createdAt
        resolvedAt
      }
      configuredWorkflows {
        id
        name
        controllerId
        preferredIsolationMode
        sourceTemplateId
        sourceTemplateVersion
        sourceKind
        sourceRepoPath
        sourceWorkingDirectoryId
        nodes {
          ...ConfiguredNodeFields
          agentConfig {
            acpServerType
            modeId
            modelId
            initNewWorktree
          }
        }
        createdBy
        resourceWorkspaceId
        createdAt
        updatedAt
      }
      workflowTemplates {
        id
        name
        description
        version
        nodes {
          ...TemplateNodeFields
        }
        isBuiltin
        createdBy
        resourceWorkspaceId
        createdAt
        updatedAt
      }
      workspaceContext {
        myWorkspaces {
          id
          name
          type
          tenant {
            id
            name
            type
            memberCount
          }
          memberCount
          myRole
          readOnly
          createdAt
        }
        myTenants {
          tenant {
            id
            name
            type
            memberCount
          }
          role
        }
      }
    }
  }
  ${HOME_WORKFLOW_INSTANCE_FIELDS}
  ${CLOUD_HOST_FIELDS}
  ${CONFIGURED_NODE_FIELDS}
  ${TEMPLATE_NODE_FIELDS}
`
