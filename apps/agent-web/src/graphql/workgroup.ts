import { gql } from '@apollo/client';
import {
  RESOURCE_SCOPE_FIELDS,
  type ResourceScopeData,
  type ResourceScopeIsolationMode,
  type ResourceScopeRelation,
} from './workflow';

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
/**
 * 群消息投递方式（发送期意图，不是投递结果）：
 * - `QUEUE`（默认）：排队，接收者当前回合结束后送达，不打断；
 * - `INTERRUPT`（紧急）：允许打断，等待接收者真正停下后再送达。
 */
export type WorkgroupMessageDelivery = 'QUEUE' | 'INTERRUPT';
/** 成员 worktree 清理状态机（#648）：NONE → PENDING → REMOVED | FAILED（可重试） */
export type WorkgroupWorktreeCleanupState = 'NONE' | 'PENDING' | 'FAILED' | 'REMOVED';
/** 组级 Worktree 三态策略（#760，创建时冻结）：不建 / 组共享 / 每成员独立 */
export type WorktreeMode = 'NONE' | 'GROUP_SHARED' | 'PER_MEMBER';
/** 成员级覆盖请求（#760，创建角色时冻结）：跟随组 / 独立副本 / 直接工作目录（WORKSPACE 为兼容窗口 deprecated 值） */
export type WorkgroupMemberWorktreeMode =
  | 'INHERIT'
  | 'ISOLATED'
  | 'WORKING_DIRECTORY'
  /** @deprecated 使用 WORKING_DIRECTORY */
  | 'WORKSPACE';
/** 成员 Worktree 生效范围（物化口径）：组共享 / 成员独立；null = 不持有副本 */
export type WorkgroupWorktreeScope = 'GROUP_SHARED' | 'MEMBER_ISOLATED';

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

/** 成员当前 Harness 的可选模型（读时取自会话 ACP 协商快照，不落库） */
export interface WorkgroupMemberModelOptionData {
  id: string;
  name: string;
  provider: string | null;
}

/** 成员当前 Harness 的可选模式（读时取成员会话 modes，不落库） */
export interface WorkgroupMemberModeOptionData {
  id: string;
  name: string;
  description: string | null;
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
  /**
   * 以下模型读模型字段（#762）只在详情查询（`GET_WORKGROUP`）与 switch mutation 请求，
   * 侧边栏基础列表不请求，因此类型统一按「可能缺失」处理。
   */
  /** 当前生效模型 id（会话 ?? 成员快照 ?? 组默认） */
  effectiveModelId?: string | null;
  /** 当前生效模式 id（同口径；'' 仅表示该 harness 默认模式快照值） */
  effectiveModeId?: string | null;
  /** 该成员当前 Harness 的可选模型清单；无会话为 null */
  availableModels?: WorkgroupMemberModelOptionData[] | null;
  /** 该成员当前 Harness 的可选模式清单；无会话为 null，空数组 = 无模式清单 */
  availableModes?: WorkgroupMemberModeOptionData[] | null;
  /** 成员级 Worktree 覆盖请求（缺省 INHERIT） */
  worktreeMode: WorkgroupMemberWorktreeMode;
  /** 生效范围；null = 不持有副本（直接使用工作目录） */
  worktreeScope: WorkgroupWorktreeScope | null;
  /** 实际工作目录快照（GROUP_SHARED 时等于组级路径；不持副本时 null） */
  worktreePath: string | null;
  /** 实际分支快照（GROUP_SHARED 恒 null：复用不签分支） */
  worktreeBranch: string | null;
  createdAt: string;
  destroyedAt: string | null;
}

/**
 * 组默认 Agent 配置（#765 只读投影，创建时冻结）：
 * `modeId` / `modelId` 为空串或 null = 沿用该 harness 的默认模式/模型。
 */
export interface WorkgroupAgentConfigData {
  acpServerType: string;
  modeId: string | null;
  modelId: string | null;
}

/**
 * 工作目录摘要（#765 非持久化读投影）：
 * 关联工作目录行缺失时为 null；`controllerName` 控制器行缺失时为 null。
 */
export interface WorkgroupWorkingDirectoryData {
  id: string;
  name: string;
  path: string;
  controllerName: string | null;
}

/** 一键全部已读结果（#765）：`markedCount` 为本次新标记条数（幂等） */
export interface WorkgroupMessagesReadResultData {
  markedCount: number;
  unreadForHuman: number;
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
  /** 投递方式（只读；历史消息缺字段按 QUEUE 展示） */
  delivery: WorkgroupMessageDelivery;
  createdAt: string;
}

/**
 * 侧边栏工作组列表最小信息（#763）：只含列表所需字段，
 * 不含成员与消息明细，避免请求体随数据量放大。
 */
export interface WorkgroupSummaryData {
  id: string;
  name: string;
  status: WorkgroupStatus;
  createdAt: string;
  /** 发给 @人类（含广播）且未读的消息数（与 Workgroup.unreadForHuman 同口径） */
  unreadForHuman: number;
  /** 非 HUMAN 的 Agent 成员数（与详情页「N 名成员」同口径） */
  memberCount: number;
  /** 派生布尔（服务端单一来源）：是否仍持有未释放资源（仅 OWNED 根派生） */
  resourceUnreleased?: boolean;
}

export interface WorkgroupData {
  id: string;
  name: string;
  status: WorkgroupStatus;
  resourceScope?: ResourceScopeData | null;
  resourceScopeRelation?: ResourceScopeRelation | null;
  isolationMode?: ResourceScopeIsolationMode | null;
  /** 派生布尔（服务端单一来源）：是否仍持有未释放资源 */
  resourceUnreleased?: boolean;
  controllerId: string;
  workspaceId: string;
  /**
   * 以下三个只读投影字段只在详情查询（`GET_WORKGROUP`）请求；
   * 侧边栏基础列表不请求，因此类型按「可能缺失」处理。
   */
  /** 工作组目标（创建时冻结；历史缺失由服务端归一为 ''） */
  goal?: string;
  /** 组默认 Agent 配置；历史缺失/空对象由服务端归一为 null */
  agentConfig?: WorkgroupAgentConfigData | null;
  /** 工作目录摘要；关联行缺失为 null */
  workingDirectory?: WorkgroupWorkingDirectoryData | null;
  /** 组级 Worktree 三态策略（权威事实源，创建时冻结） */
  worktreeMode: WorktreeMode;
  /** 兼容镜像字段：恒等于 worktreeMode === PER_MEMBER */
  initNewWorktree: boolean;
  /** 组级共享副本快照（仅 GROUP_SHARED 非空；清理后保留供追溯） */
  worktreePath: string | null;
  worktreeBranch: string | null;
  worktreeCleanupState: WorkgroupWorktreeCleanupState;
  worktreeCleanupError: string | null;
  worktreeCleanupAttemptedAt: string | null;
  worktreeRemovedAt: string | null;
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
  /** 引用该目录的活跃会话数（成员行恒 0 或 1） */
  activeSessionCount: number;
  cleanupState: WorkgroupWorktreeCleanupState;
  cleanupError: string | null;
  cleanupAttemptedAt: string | null;
  removedAt: string | null;
  /**
   * 派生字段（服务端判定，非持久化）：现在是否允许发起/重试销毁。
   * `NONE` / `FAILED` / 超租约 `PENDING` → true；`REMOVED` / 租约内 `PENDING` → false。
   * 前端不做时间比较、不复制租约常量。
   */
  cleanupRetryable: boolean;
}

/** 组级共享 Worktree 读模型（仅 GROUP_SHARED 的组有值；无记录返回 null） */
export interface WorkgroupSharedWorktreeData {
  worktreePath: string | null;
  worktreeBranch: string | null;
  /** 引用该目录的活跃会话数（限制在工作组内） */
  activeSessionCount: number;
  cleanupState: WorkgroupWorktreeCleanupState;
  cleanupError: string | null;
  cleanupAttemptedAt: string | null;
  removedAt: string | null;
  /** 派生字段：与成员级 cleanupRetryable 逐字同口径 */
  cleanupRetryable: boolean;
}

/** 组共享副本销毁结果（单行语义） */
export interface WorkgroupSharedWorktreeDestroyResultData {
  success: boolean;
  /** 幂等跳过（无副本 / REMOVED 终态 / PENDING 租约内 / 批量入口的 ACTIVE 组） */
  skipped: boolean;
  /** 仅表示路径越界（WORKTREE_PATH_INVALID） */
  rejected: boolean;
  error: string | null;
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
  /** 组共享副本处理结果；null = 本次未涉及共享行 */
  shared: WorkgroupSharedWorktreeDestroyResultData | null;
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
    worktreeMode
    worktreeScope
    worktreePath
    worktreeBranch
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

/**
 * 成员模型读模型 fragment（Issue #762）：
 * 契约仅 4 个只读装配字段（不含 `acpServerType`，harness 展示仍取 `agentConfig`）；
 * 只在详情查询与 switch mutation 请求，侧边栏保持零额外装配。
 */
const WORKGROUP_MEMBER_MODEL_FIELDS = gql`
  fragment WorkgroupMemberModelFields on WorkgroupMember {
    effectiveModelId
    effectiveModeId
    availableModels {
      id
      name
      provider
    }
    availableModes {
      id
      name
      description
    }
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
    delivery
    createdAt
  }
`;

/** 侧边栏汇总读模型最小字段集（#763）：禁止在此追加 members/messages 明细 */
const WORKGROUP_SUMMARY_FIELDS = gql`
  fragment WorkgroupSummaryFields on WorkgroupSummary {
    id
    name
    status
    createdAt
    unreadForHuman
    memberCount
    resourceUnreleased
  }
`;

const WORKGROUP_FIELDS = gql`
  fragment WorkgroupFields on Workgroup {
    id
    name
    status
    resourceScopeRelation
    isolationMode
    resourceUnreleased
    controllerId
    workspaceId
    worktreeMode
    initNewWorktree
    worktreePath
    worktreeBranch
    worktreeCleanupState
    worktreeCleanupError
    worktreeCleanupAttemptedAt
    worktreeRemovedAt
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
 * 详情页专用 fragment：在基础字段上追加成员运行态与工作组只读投影（#765）。
 * 侧边栏继续使用 `WORKGROUP_FIELDS`（基础 fragment），保持 15s 轮询零额外聚合。
 */
const WORKGROUP_DETAIL_FIELDS = gql`
  fragment WorkgroupDetailFields on Workgroup {
    ...WorkgroupFields
    resourceScope {
      ...ResourceScopeFields
    }
    goal
    agentConfig {
      acpServerType
      modeId
      modelId
    }
    workingDirectory {
      id
      name
      path
      controllerName
    }
    members {
      ...WorkgroupMemberRuntimeFields
      ...WorkgroupMemberModelFields
    }
  }
  ${WORKGROUP_FIELDS}
  ${RESOURCE_SCOPE_FIELDS}
  ${WORKGROUP_MEMBER_RUNTIME_FIELDS}
  ${WORKGROUP_MEMBER_MODEL_FIELDS}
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
    activeSessionCount
    cleanupState
    cleanupError
    cleanupAttemptedAt
    removedAt
    cleanupRetryable
  }
`;

const SHARED_WORKTREE_FIELDS = gql`
  fragment WorkgroupSharedWorktreeFields on WorkgroupSharedWorktree {
    worktreePath
    worktreeBranch
    activeSessionCount
    cleanupState
    cleanupError
    cleanupAttemptedAt
    removedAt
    cleanupRetryable
  }
`;

const SHARED_WORKTREE_DESTROY_RESULT_FIELDS = gql`
  fragment WorkgroupSharedWorktreeDestroyResultFields on WorkgroupSharedWorktreeDestroyResult {
    success
    skipped
    rejected
    error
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
    shared {
      ...WorkgroupSharedWorktreeDestroyResultFields
    }
  }
  ${SHARED_WORKTREE_DESTROY_RESULT_FIELDS}
`;

/**
 * 当前用户可见工作组（全量装配）。
 * `archived` 省略 = 全部（兼容现状）；false = 仅活跃；true = 仅已归档。
 *
 * 注意：这是**非列表推荐路径**（会装配成员与消息明细）。侧边栏列表与
 * 「归档/删除、新建工作组、阅读未读消息」三处主动刷新统一使用
 * `GET_WORKGROUP_SUMMARIES`（#763），仅详情 / 旧客户端兼容场景保留本查询。
 */
export const GET_WORKGROUPS = gql`
  query GetWorkgroups($archived: Boolean) {
    workgroups(archived: $archived) {
      ...WorkgroupFields
    }
  }
  ${WORKGROUP_FIELDS}
`;

/**
 * 侧边栏工作组列表（#763 汇总读模型）：
 * - 活跃段与归档段专用，响应只含列表所需信息，不含成员/消息明细；
 * - `archived` 语义与 `workgroups(archived)` 逐字一致（省略=全部、true=仅已归档、false=仅活跃）；
 * - 排序由服务端保证 `createdAt desc + id asc`，前端仍保留本地稳定排序。
 */
export const GET_WORKGROUP_SUMMARIES = gql`
  query GetWorkgroupSummaries($archived: Boolean) {
    workgroupSummaries(archived: $archived) {
      ...WorkgroupSummaryFields
    }
  }
  ${WORKGROUP_SUMMARY_FIELDS}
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

/**
 * Worktrees 页签 / 归档弹窗共用：一次查询同时取「成员独立行」与「组共享行」，
 * 避免两次往返与计数口径分裂（提案 §5.7）。
 */
export const GET_WORKGROUP_WORKTREES_OVERVIEW = gql`
  query GetWorkgroupWorktreesOverview($id: ID!) {
    workgroupWorktrees(id: $id) {
      ...WorkgroupWorktreeFields
    }
    workgroupSharedWorktree(id: $id) {
      ...WorkgroupSharedWorktreeFields
    }
  }
  ${WORKTREE_FIELDS}
  ${SHARED_WORKTREE_FIELDS}
`;

export const GET_WORKGROUP_SHARED_WORKTREE = gql`
  query GetWorkgroupSharedWorktree($id: ID!) {
    workgroupSharedWorktree(id: $id) {
      ...WorkgroupSharedWorktreeFields
    }
  }
  ${SHARED_WORKTREE_FIELDS}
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

export const DESTROY_WORKGROUP_SHARED_WORKTREE = gql`
  mutation DestroyWorkgroupSharedWorktree($id: ID!) {
    destroyWorkgroupSharedWorktree(id: $id) {
      ...WorkgroupSharedWorktreeDestroyResultFields
    }
  }
  ${SHARED_WORKTREE_DESTROY_RESULT_FIELDS}
`;

export interface GetWorkgroupsQuery {
  workgroups: WorkgroupData[];
}

export interface GetWorkgroupsVariables {
  archived?: boolean;
}

export interface GetWorkgroupSummariesQuery {
  workgroupSummaries: WorkgroupSummaryData[];
}

export interface GetWorkgroupSummariesVariables {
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

export interface GetWorkgroupWorktreesOverviewQuery {
  workgroupWorktrees: WorkgroupWorktreeData[];
  workgroupSharedWorktree: WorkgroupSharedWorktreeData | null;
}

export interface GetWorkgroupSharedWorktreeQuery {
  workgroupSharedWorktree: WorkgroupSharedWorktreeData | null;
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

export interface DestroyWorkgroupSharedWorktreeMutation {
  destroyWorkgroupSharedWorktree: WorkgroupSharedWorktreeDestroyResultData;
}

export interface DestroyWorkgroupSharedWorktreeVariables {
  id: string;
}

export interface CreateWorkgroupInputData {
  name: string;
  goal: string;
  controllerId: string;
  acpServerType: string;
  workingDirectoryId: string;
  modeId?: string | null;
  modelId?: string | null;
  /** 组级 Worktree 三态策略（缺省 PER_MEMBER；仅创建时生效，创建后不可修改） */
  worktreeMode?: WorktreeMode | null;
  /** 执行模式（仅用户手动创建生效；缺省由服务端按控制器环境解析） */
  isolationMode?: ResourceScopeIsolationMode | null;
  /** 兼容入参（新前端不再发送）：true = PER_MEMBER、false = NONE */
  initNewWorktree?: boolean | null;
}

export interface WorkgroupMessageInputData {
  slug?: string | null;
  subject?: string | null;
  description?: string | null;
  body: string;
  receivers?: string[] | null;
  /** 投递方式；缺省（省略）= QUEUE（普通，不打断接收者当前回合） */
  delivery?: WorkgroupMessageDelivery | null;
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

/**
 * 工作组成员运行期更换模型（#762）：
 * 服务端原子完成「停止 → 等待空闲 → 切换模型（可选模式）→ 续跑」；
 * `modeId` 缺省 / null / '' 一律表示保持当前模式。
 */
export const SWITCH_WORKGROUP_MEMBER_MODEL = gql`
  mutation SwitchWorkgroupMemberModel(
    $id: ID!
    $memberId: ID!
    $modelId: String!
    $modeId: String
    $continuePrompt: String
  ) {
    switchWorkgroupMemberModel(
      workgroupId: $id
      memberId: $memberId
      modelId: $modelId
      modeId: $modeId
      continuePrompt: $continuePrompt
    ) {
      ...WorkgroupMemberFields
      ...WorkgroupMemberRuntimeFields
      ...WorkgroupMemberModelFields
    }
  }
  ${WORKGROUP_MEMBER_FIELDS}
  ${WORKGROUP_MEMBER_RUNTIME_FIELDS}
  ${WORKGROUP_MEMBER_MODEL_FIELDS}
`;

export interface SwitchWorkgroupMemberModelMutation {
  switchWorkgroupMemberModel: WorkgroupMemberData;
}

export interface SwitchWorkgroupMemberModelVariables {
  id: string;
  memberId: string;
  modelId: string;
  modeId?: string | null;
  continuePrompt?: string | null;
}

/**
 * 一键全部已读（#765）：把当前对 @人类 未读的消息批量标为已读（幂等）。
 * 归档组同样可用（查看语义，不受全局工作区只读拦截）。
 */
export const MARK_WORKGROUP_MESSAGES_READ = gql`
  mutation MarkWorkgroupMessagesRead($id: ID!) {
    markWorkgroupMessagesRead(id: $id) {
      markedCount
      unreadForHuman
    }
  }
`;

/**
 * 用户侧销毁成员（#765）：立即停止工作并关闭会话（保留只读回看），不删除工作副本。
 * HUMAN / ORCHESTRATOR → INVALID_PARAMS；归档组 → INVALID_STATE；已销毁幂等。
 */
export const DESTROY_WORKGROUP_MEMBER = gql`
  mutation DestroyWorkgroupMember($id: ID!, $memberId: ID!) {
    destroyWorkgroupMember(id: $id, memberId: $memberId) {
      ...WorkgroupMemberFields
    }
  }
  ${WORKGROUP_MEMBER_FIELDS}
`;

/**
 * 用户侧重试拉起（#765）：仅 `state=FAILED && sessionId=null`（创建阶段失败）。
 * 有可恢复会话的失败成员走既有「继续」（resumeSession）。
 */
export const RETRY_WORKGROUP_MEMBER = gql`
  mutation RetryWorkgroupMember($id: ID!, $memberId: ID!) {
    retryWorkgroupMember(id: $id, memberId: $memberId) {
      ...WorkgroupMemberFields
      ...WorkgroupMemberRuntimeFields
      ...WorkgroupMemberModelFields
    }
  }
  ${WORKGROUP_MEMBER_FIELDS}
  ${WORKGROUP_MEMBER_RUNTIME_FIELDS}
  ${WORKGROUP_MEMBER_MODEL_FIELDS}
`;

export interface MarkWorkgroupMessagesReadMutation {
  markWorkgroupMessagesRead: WorkgroupMessagesReadResultData;
}

export interface MarkWorkgroupMessagesReadVariables {
  id: string;
}

export interface DestroyWorkgroupMemberMutation {
  destroyWorkgroupMember: WorkgroupMemberData;
}

export interface DestroyWorkgroupMemberVariables {
  id: string;
  memberId: string;
}

export interface RetryWorkgroupMemberMutation {
  retryWorkgroupMember: WorkgroupMemberData;
}

export interface RetryWorkgroupMemberVariables {
  id: string;
  memberId: string;
}
