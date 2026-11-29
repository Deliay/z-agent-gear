import { gql } from '@apollo/client';

/**
 * 工作组 GraphQL 域文件（契约 `contracts/workgroup.graphql`，提案 §3.1 / 计划 Phase 5）。
 *
 * - 写入口收敛在平台 MCP，GraphQL 仅保留「归档 / 删除」两个生命周期变更；
 * - `Workgroup.messages` 只含元数据，正文经 `workgroupMessageBody` 按需懒加载；
 * - 查询轮询由调用方传 `pollInterval`（`/workgroups/:id` 5s；侧边栏独立列表 15s）；
 * - 本文件只承载 query/mutation 与手写类型（与 knowledge-base / workflow 域文件同形态）。
 */

export type WorkgroupStatus = 'ACTIVE' | 'ARCHIVED';
export type WorkgroupMemberKind = 'ORCHESTRATOR' | 'MEMBER' | 'HUMAN';
export type WorkgroupMemberState = 'CREATING' | 'ACTIVE' | 'DESTROYED' | 'FAILED';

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
  state: WorkgroupMemberState;
  /** 当前会话（销毁后保留供只读回看） */
  sessionId: string | null;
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
    createdAt
    destroyedAt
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

export const GET_WORKGROUPS = gql`
  query GetWorkgroups {
    workgroups {
      ...WorkgroupFields
    }
  }
  ${WORKGROUP_FIELDS}
`;

export const GET_WORKGROUP = gql`
  query GetWorkgroup($id: ID!) {
    workgroup(id: $id) {
      ...WorkgroupFields
    }
  }
  ${WORKGROUP_FIELDS}
`;

export const GET_WORKGROUP_MESSAGE_BODY = gql`
  query GetWorkgroupMessageBody($id: ID!) {
    workgroupMessageBody(id: $id) {
      id
      body
    }
  }
`;

export const ARCHIVE_WORKGROUP = gql`
  mutation ArchiveWorkgroup($id: ID!) {
    archiveWorkgroup(id: $id) {
      ...WorkgroupFields
    }
  }
  ${WORKGROUP_FIELDS}
`;

export const DELETE_WORKGROUP = gql`
  mutation DeleteWorkgroup($id: ID!) {
    deleteWorkgroup(id: $id)
  }
`;

export interface GetWorkgroupsQuery {
  workgroups: WorkgroupData[];
}

export interface GetWorkgroupQuery {
  workgroup: WorkgroupData | null;
}

export interface GetWorkgroupMessageBodyQuery {
  workgroupMessageBody: WorkgroupMessageBodyData | null;
}

export interface ArchiveWorkgroupMutation {
  archiveWorkgroup: WorkgroupData;
}

export interface DeleteWorkgroupMutation {
  deleteWorkgroup: boolean;
}

export interface CreateWorkgroupInputData {
  name: string;
  goal: string;
  controllerId: string;
  acpServerType: string;
  controllerWorkspaceId: string;
  modeId?: string | null;
  modelId?: string | null;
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

export interface CreateWorkgroupMutation {
  createWorkgroup: WorkgroupData;
}

export interface SendWorkgroupMessageMutation {
  sendWorkgroupMessage: WorkgroupMessageData;
}
