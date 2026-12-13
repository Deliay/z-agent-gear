import { gql } from '@apollo/client';

/**
 * 工作组 GraphQL 域文件（契约 `contracts/workgroup.graphql`，提案 §3.1 / 计划 Phase 5）。
 *
 * - 写入口收敛在平台 MCP，GraphQL 仅保留「归档 / 删除 / Worktree 销毁」生命周期变更；
 * - `Workgroup.messages` 只含元数据，正文经 `workgroupMessageBody` 按需懒加载；
 * - 查询轮询由调用方传 `pollInterval`（`/workgroups/:id` 5s；侧边栏独立列表 15s）；
 * - 本文件只承载 query/mutation 与手写类型（与 knowledge-base / workflow 域文件同形态）。
 */

export type WorkgroupStatus = 'ACTIVE' | 'ARCHIVED';
export type WorkgroupMemberKind = 'ORCHESTRATOR' | 'MEMBER' | 'HUMAN';
export type WorkgroupMemberState = 'CREATING' | 'ACTIVE' | 'DESTROYED' | 'FAILED';
/** 成员 worktree 清理状态机（#648）：NONE → PENDING → REMOVED | FAILED（可重试） */
export type WorkgroupWorktreeCleanupState = 'NONE' | 'PENDING' | 'FAILED' | 'REMOVED';

/**
 * 成员级 harness / 模式 / 模型快照；
 * `agentConfig == null` = 完整继承工作组组默认配置（前端标注「继承」）。
 */
export interface WorkgroupMemberAgentConfigData {
  /** Harness / ACP 类型（快照） */
  acpServerType: string;
  /** 模式快照；null 或 '' = 沿用该 harness 默认模式 */
  modeId: string | null;
  /** 模型快照；null 或 '' = 沿用该 harness 默认模型 */
  modelId: string | null;
}

export interface WorkgroupMemberData {
  id: string;
  /** 工作组内唯一；orchestrator 恒为 "orchestrator" */
  slug: string;
  kind: WorkgroupMemberKind;
  /** 角色主题 */
  subject: string;
  /** 当前状态·主题（status_update 写入） */
  statusSubject: string | null;
  /** 当前状态·描述（status_update 写入） */
  statusDescription: string | null;
  /**
   * 这些运行态字段只由详情查询（`GET_WORKGROUP`）请求；侧边栏基础查询
   * （`GET_WORKGROUPS`）不请求它们，因此类型统一按「可能缺失」处理。
   */
  /** 自我申报状态更新时间（status_update 写入；null = 从未申报） */
  statusUpdatedAt?: string | null;
  /** 成员会话当前运行态 = Session.status 镜像；无会话/会话缺失为 null */
  sessionStatus?: string | null;
  /** 成员会话最后活动时间（该会话最近一条消息时间；近似口径） */
  lastSessionActivityAt?: string | null;
  /** 本停滞周期系统已自动处理次数（0..2） */
  idleActionCount?: number;
  /** 本停滞周期最近一次自动处理时间；null = 未自动处理 */
  idleActionAt?: string | null;
  /** 是否「停滞」：自动推进已用尽（计数达 2）且会话仍为空闲 */
  idleStalled?: boolean;
  state: WorkgroupMemberState;
  /** 当前会话（销毁后保留供只读回看） */
  sessionId: string | null;
  /** 会话拉起失败 / 意外失效原因（FAILED 时非空，恢复成功后清空） */
  failReason?: string | null;
  /** 成员级配置快照；null = 完整继承组默认 */
  agentConfig: WorkgroupMemberAgentConfigData | null;
  createdAt: string;
  destroyedAt: string | null;
}

export interface WorkgroupMessageData {
  id: string;
  /** 工作组内唯一（消息标识） */
  slug: string;
  subject: string;
  description: string;
  /** 发送者角色 slug */
  sender: string;
  /** 接收者角色 slug；空数组 = 全员广播 */
  receivers: string[];
  /** 该消息对 @人类 未读（含广播，排除 @人类 自己发送） */
  unreadForHuman: boolean;
  createdAt: string;
}

export interface WorkgroupData {
  id: string;
  name: string;
  status: WorkgroupStatus;
  controllerId: string;
  workspaceId: string;
  /** 建组时冻结的 Worktree 选项（false = 全部成员共享项目工作区目录） */
  initNewWorktree: boolean;
  createdAt: string;
  /** 发给 @人类（含广播）且未读的消息数 */
  unreadForHuman: number;
  members: WorkgroupMemberData[];
  messages: WorkgroupMessageData[];
}

export interface WorkgroupMessageBodyData {
  id: string;
  body: string;
}

/** 成员 Worktree 读模型（一行 = 一个登记了 worktree 的非 HUMAN 成员，含已销毁成员） */
export interface WorkgroupWorktreeData {
  /** 成员 id */
  id: string;
  memberSlug: string;
  subject: string;
  kind: WorkgroupMemberKind;
  memberState: WorkgroupMemberState;
  sessionId: string | null;
  /** running / idling / ended / …；无会话或会话缺失为 null */
  sessionStatus: string | null;
  /** 生效 harness（成员快照 ?? 组默认） */
  acpServerType: string;
  worktreeBranch: string | null;
  worktreePath: string | null;
  cleanupState: WorkgroupWorktreeCleanupState;
  cleanupError: string | null;
  cleanupAttemptedAt: string | null;
  removedAt: string | null;
}

export interface WorkgroupWorktreeItemResultData {
  id: string;
  memberSlug: string;
  success: boolean;
  /** 幂等跳过（REMOVED 终态 / PENDING 在飞 / 无 worktree） */
  skipped: boolean;
  /** 越界拒绝（WORKTREE_PATH_INVALID）：状态不变、不可重试 */
  rejected: boolean;
  error: string | null;
}

export interface WorkgroupWorktreeDestroyResultData {
  destroyed: number;
  failed: number;
  skipped: number;
  rejected: number;
  results: WorkgroupWorktreeItemResultData[];
}

const WORKGROUP_MEMBER_FIELDS = gql`
  fragment WorkgroupMemberFields on WorkgroupMember {
    id
    slug
    kind
    subject
    statusSubject
    statusDescription
    state
    sessionId
    failReason
    agentConfig {
      acpServerType
      modeId
      modelId
    }
    createdAt
    destroyedAt
  }
`;

/**
 * 成员运行态 fragment（Issue #761）：
 * 只在详情查询请求，侧边栏基础列表不请求，避免服务端按选择集做额外聚合。
 */
const WORKGROUP_MEMBER_RUNTIME_FIELDS = gql`
  fragment WorkgroupMemberRuntimeFields on WorkgroupMember {
    statusUpdatedAt
    sessionStatus
    lastSessionActivityAt
    idleActionCount
    idleActionAt
    idleStalled
  }
`;

const WORKGROUP_MESSAGE_FIELDS = gql`
  fragment WorkgroupMessageFields on WorkgroupMessage {
    id
    slug
    subject
    description
    sender
    receivers
    unreadForHuman
    createdAt
  }
`;

const WORKGROUP_FIELDS = gql`
  fragment WorkgroupFields on Workgroup {
    id
    name
    status
    controllerId
    workspaceId
    initNewWorktree
    createdAt
    unreadForHuman
    members {
      ...WorkgroupMemberFields
    }
    messages {
      ...WorkgroupMessageFields
    }
  }
  ${WORKGROUP_MEMBER_FIELDS}
  ${WORKGROUP_MESSAGE_FIELDS}
`;

/**
 * 详情页专用 fragment：在基础字段上追加成员运行态。
 * 侧边栏继续使用 `WORKGROUP_FIELDS`（基础 fragment），保持 15s 轮询零额外聚合。
 */
const WORKGROUP_DETAIL_FIELDS = gql`
  fragment WorkgroupDetailFields on Workgroup {
    id
    name
    status
    controllerId
    workspaceId
    initNewWorktree
    createdAt
    unreadForHuman
    members {
      ...WorkgroupMemberFields
      ...WorkgroupMemberRuntimeFields
    }
    messages {
      ...WorkgroupMessageFields
    }
  }
  ${WORKGROUP_MEMBER_FIELDS}
  ${WORKGROUP_MEMBER_RUNTIME_FIELDS}
  ${WORKGROUP_MESSAGE_FIELDS}
`;

const WORKTREE_FIELDS = gql`
  fragment WorkgroupWorktreeFields on WorkgroupWorktree {
    id
    memberSlug
    subject
    kind
    memberState
    sessionId
    sessionStatus
    acpServerType
    worktreeBranch
    worktreePath
    cleanupState
    cleanupError
    cleanupAttemptedAt
    removedAt
  }
`;

const WORKTREE_DESTROY_RESULT_FIELDS = gql`
  fragment WorkgroupWorktreeDestroyResultFields on WorkgroupWorktreeDestroyResult {
    destroyed
    failed
    skipped
    rejected
    results {
      id
      memberSlug
      success
      skipped
      rejected
      error
    }
  }
`;

/**
 * 当前用户可见工作组。
 * `archived` 省略 = 全部（兼容现状）；false = 仅活跃；true = 仅已归档。
 */
export const GET_WORKGROUPS = gql`
  query GetWorkgroups($archived: Boolean) {
    workgroups(archived: $archived) {
      ...WorkgroupFields
    }
  }
  ${WORKGROUP_FIELDS}
`;

export const GET_WORKGROUP = gql`
  query GetWorkgroup($id: ID!) {
    workgroup(id: $id) {
      ...WorkgroupDetailFields
    }
  }
  ${WORKGROUP_DETAIL_FIELDS}
`;

export const GET_WORKGROUP_MESSAGE_BODY = gql`
  query GetWorkgroupMessageBody($id: ID!) {
    workgroupMessageBody(id: $id) {
      id
      body
    }
  }
`;

export const GET_WORKGROUP_WORKTREES = gql`
  query GetWorkgroupWorktrees($id: ID!) {
    workgroupWorktrees(id: $id) {
      ...WorkgroupWorktreeFields
    }
  }
  ${WORKTREE_FIELDS}
`;

export const ARCHIVE_WORKGROUP = gql`
  mutation ArchiveWorkgroup($id: ID!, $destroyWorktrees: Boolean) {
    archiveWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees) {
      ...WorkgroupFields
    }
  }
  ${WORKGROUP_FIELDS}
`;

export const DELETE_WORKGROUP = gql`
  mutation DeleteWorkgroup($id: ID!, $destroyWorktrees: Boolean) {
    deleteWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees)
  }
`;

export const DESTROY_WORKGROUP_WORKTREE = gql`
  mutation DestroyWorkgroupWorktree($id: ID!, $memberId: ID!) {
    destroyWorkgroupWorktree(id: $id, memberId: $memberId) {
      ...WorkgroupWorktreeDestroyResultFields
    }
  }
  ${WORKTREE_DESTROY_RESULT_FIELDS}
`;

export const DESTROY_WORKGROUP_WORKTREES = gql`
  mutation DestroyWorkgroupWorktrees($id: ID!) {
    destroyWorkgroupWorktrees(id: $id) {
      ...WorkgroupWorktreeDestroyResultFields
    }
  }
  ${WORKTREE_DESTROY_RESULT_FIELDS}
`;

export interface GetWorkgroupsQuery {
  workgroups: WorkgroupData[];
}

export interface GetWorkgroupsVariables {
  archived?: boolean;
}

export interface GetWorkgroupQuery {
  workgroup: WorkgroupData | null;
}

export interface GetWorkgroupMessageBodyQuery {
  workgroupMessageBody: WorkgroupMessageBodyData | null;
}

export interface GetWorkgroupWorktreesQuery {
  workgroupWorktrees: WorkgroupWorktreeData[];
}

export interface ArchiveWorkgroupMutation {
  archiveWorkgroup: WorkgroupData;
}

export interface ArchiveWorkgroupVariables {
  id: string;
  destroyWorktrees?: boolean;
}

export interface DeleteWorkgroupMutation {
  deleteWorkgroup: boolean;
}

export interface DeleteWorkgroupVariables {
  id: string;
  destroyWorktrees?: boolean;
}

export interface DestroyWorkgroupWorktreeMutation {
  destroyWorkgroupWorktree: WorkgroupWorktreeDestroyResultData;
}

export interface DestroyWorkgroupWorktreeVariables {
  id: string;
  memberId: string;
}

export interface DestroyWorkgroupWorktreesMutation {
  destroyWorkgroupWorktrees: WorkgroupWorktreeDestroyResultData;
}

export interface DestroyWorkgroupWorktreesVariables {
  id: string;
}

export interface CreateWorkgroupInputData {
  name: string;
  goal: string;
  controllerId: string;
  acpServerType: string;
  controllerWorkspaceId: string;
  modeId?: string | null;
  modelId?: string | null;
  /** 每个成员独立 Worktree（缺省 true；false = 全部成员共享项目工作区目录，仅创建时生效） */
  initNewWorktree?: boolean | null;
}

export interface WorkgroupMessageInputData {
  slug?: string | null;
  subject?: string | null;
  description?: string | null;
  body: string;
  receivers?: string[] | null;
}

export const CREATE_WORKGROUP = gql`
  mutation CreateWorkgroup($input: CreateWorkgroupInput!) {
    createWorkgroup(input: $input) {
      ...WorkgroupFields
    }
  }
  ${WORKGROUP_FIELDS}
`;

export const SEND_WORKGROUP_MESSAGE = gql`
  mutation SendWorkgroupMessage($id: ID!, $input: WorkgroupMessageInput!) {
    sendWorkgroupMessage(id: $id, input: $input) {
      ...WorkgroupMessageFields
    }
  }
  ${WORKGROUP_MESSAGE_FIELDS}
`;

export const NUDGE_WORKGROUP_MEMBER = gql`
  mutation NudgeWorkgroupMember($id: ID!, $memberId: ID!, $note: String) {
    nudgeWorkgroupMember(id: $id, memberId: $memberId, note: $note) {
      ...WorkgroupMessageFields
    }
  }
  ${WORKGROUP_MESSAGE_FIELDS}
`;

export interface CreateWorkgroupMutation {
  createWorkgroup: WorkgroupData;
}

export interface SendWorkgroupMessageMutation {
  sendWorkgroupMessage: WorkgroupMessageData;
}

export interface NudgeWorkgroupMemberMutation {
  nudgeWorkgroupMember: WorkgroupMessageData;
}

export interface NudgeWorkgroupMemberVariables {
  id: string;
  memberId: string;
  note?: string | null;
}
