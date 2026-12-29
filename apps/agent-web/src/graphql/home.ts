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
        workingDirectoryId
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
      needsYouCount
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


// ---------------------------------------------------------------------------
// 工作台多窗格 / 全局快速跳转 / Needs You（contracts/home.graphql 增量）
// ---------------------------------------------------------------------------

/** 全局快速跳转模糊检索（当前工作区可见实体 + 最近访问由客户端本地管理） */
export const QUICK_JUMP_SEARCH = gql`
  query QuickJumpSearch($query: String!, $limit: Int) {
    quickJumpSearch(query: $query, limit: $limit) {
      items {
        id
        kind
        title
        subtitle
        route
        workspaceId
        updatedAt
      }
      truncated
      partial
    }
  }
`

export const NEEDS_YOU_ITEM_FIELDS = gql`
  fragment NeedsYouItemFields on NeedsYouItem {
    key
    kind
    sourceId
    title
    subtitle
    route
    createdAt
    expiresAt
    sessionId
    permission {
      requestId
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
    elicitation {
      requestId
      mode
      message
      requestedSchema
      url
    }
    review {
      reviewId
      files
      summary
    }
    workflowHumanNode {
      instanceId
      nodeId
      instanceName
      nodeName
      nodeDescription
      nodeStatus
      canReject
      unavailableReason
    }
    workgroupStalled {
      workgroupId
      workgroupName
      memberId
      memberSlug
      memberSubject
      statusSubject
      statusDescription
      lastSessionActivityAt
      idleActionAt
    }
  }
`

/** Needs You 聚合收件箱（五类待处理项只读聚合，服务端完成过期过滤与统一排序） */
export const NEEDS_YOU_INBOX = gql`
  query NeedsYouInbox($limit: Int) {
    needsYouInbox(limit: $limit) {
      items {
        ...NeedsYouItemFields
      }
      totalCount
      truncated
      partial
    }
  }
  ${NEEDS_YOU_ITEM_FIELDS}
`

/**
 * 运行时守卫：确保 NEEDS_YOU_INBOX 真实 DocumentNode 内含被引用的 fragment 定义。
 * graphql-codegen 仅校验 SDL/gql 模板字符串，漏插 `${FRAGMENT}` 时类型仍生成但服务端会报
 * Unknown fragment；useNeedsYouInbox 查询前调用此守卫提前暴露配置错误。
 */
export function assertNeedsYouInboxDocument(): void {
  const fragmentNames = new Set(
    NEEDS_YOU_INBOX.definitions
      .filter((definition) => definition.kind === 'FragmentDefinition')
      .map((definition) => definition.name.value),
  );
  for (const definition of NEEDS_YOU_INBOX.definitions) {
    if (definition.kind !== 'OperationDefinition') continue;
    const visitSelection = (selection: { kind: string; name?: { value: string }; selectionSet?: { selections: unknown[] } }): void => {
      if (selection.kind === 'FragmentSpread' && selection.name && !fragmentNames.has(selection.name.value)) {
        throw new Error(`NEEDS_YOU_INBOX missing fragment definition: ${selection.name.value}`);
      }
      for (const nested of selection.selectionSet?.selections ?? []) {
        visitSelection(nested as { kind: string; name?: { value: string }; selectionSet?: { selections: unknown[] } });
      }
    };
    visitSelection(definition as unknown as { kind: string; selectionSet?: { selections: unknown[] } });
  }
}

assertNeedsYouInboxDocument();
