import { gql } from '@apollo/client';

/**
 * 会话内容预览与 Review 查询（#461）：
 * - `sessionFileContent`：fs:read-file relay 读取会话工作区内文件
 * - `sessionReview` / `submitSessionReview`：会话内建 Review 生命周期
 */

export interface SessionReviewCommentData {
  id: string;
  anchor: {
    kind: string;
    filePath?: string;
    startLine?: number;
    endLine?: number;
    selector?: string;
    innerHtml?: string;
    text?: string;
    startOffset?: number;
    endOffset?: number;
  };
  body: string;
  createdAt: string;
}

/** Review 状态机（契约 agent-session.graphql SessionReviewStatus） */
export type SessionReviewStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'COMMENTED' | 'CANCELLED';

export interface SessionReviewData {
  id: string;
  sessionId: string;
  /** 所属会话标题（查询派生，会话已删除时为 null） */
  sessionTitle?: string | null;
  files: string[];
  /** 评审背景说明（Agent 经 MCP review 传入；纯文本，仅展示；未提供/纯空白为 null） */
  summary?: string | null;
  status: SessionReviewStatus;
  fileReviews: Record<string, SessionReviewCommentData[]> | null;
  comment: string | null;
  cancelReason: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface SessionFileContentData {
  path: string;
  content: string;
  truncated: boolean;
  sizeBytes: number;
}

export const GET_SESSION_FILE_CONTENT = gql`
  query GetSessionFileContent($sessionId: ID!, $path: String!) {
    sessionFileContent(sessionId: $sessionId, path: $path) {
      path
      content
      truncated
      sizeBytes
    }
  }
`;

export const GET_SESSION_REVIEW = gql`
  query GetSessionReview($id: ID!) {
    sessionReview(id: $id) {
      id
      sessionId
      files
      summary
      status
      fileReviews
      comment
      cancelReason
      createdAt
      resolvedAt
    }
  }
`;

export const GET_SESSION_REVIEWS = gql`
  query GetSessionReviews($sessionId: ID) {
    sessionReviews(sessionId: $sessionId) {
      id
      sessionId
      files
      summary
      status
    }
  }
`;

/**
 * 侧边栏 Review 收纳行展开时的条目（GET_SIDEBAR_SESSION_REVIEWS 子集）。
 *
 * 待审查组（`statuses: [PENDING]`）未选择 `cancelReason` / `resolvedAt`，故两者为可选；
 * 消费方必须显式判空（禁止假定字段恒存在）。
 */
export interface SidebarSessionReviewItem {
  id: string;
  sessionId: string;
  sessionTitle: string | null;
  files: string[];
  status: SessionReviewStatus;
  createdAt: string;
  /** 仅 history 组查询 */
  cancelReason?: string | null;
  /** 仅 history 组查询 */
  resolvedAt?: string | null;
}

export interface SidebarSessionReviewsData {
  /** 待审查（statuses: [PENDING]） */
  pending: SidebarSessionReviewItem[];
  /** 已审查终态（APPROVED/REJECTED/COMMENTED/CANCELLED） */
  history: SidebarSessionReviewItem[];
}

/** 会话「评审记录」弹层条目（含结论与时间字段） */
export interface SessionReviewRecordItem extends SidebarSessionReviewItem {
  resolvedAt?: string | null;
}

export interface SessionReviewRecordsData {
  pending: SessionReviewRecordItem[];
  history: SessionReviewRecordItem[];
}

/**
 * 会话内「评审记录」弹层查询（#757 D7）：会话维度别名双查询，一次取回待审与历史。
 * 待审 `statuses: [PENDING]`（上限 50）；历史用四终态 `statuses`（上限 50）；
 * `skip: !open` 懒加载，零契约变更（复用既有 SessionReview 字段与过滤参数）。
 */
export const GET_SESSION_REVIEW_RECORDS = gql`
  query GetSessionReviewRecords($sessionId: ID!) {
    pending: sessionReviews(statuses: [PENDING], sessionId: $sessionId) {
      id
      sessionId
      sessionTitle
      files
      status
      createdAt
    }
    history: sessionReviews(statuses: [APPROVED, REJECTED, COMMENTED, CANCELLED], sessionId: $sessionId) {
      id
      sessionId
      sessionTitle
      files
      status
      createdAt
      resolvedAt
      cancelReason
    }
  }
`;


/**
 * 侧边栏 Review 收纳行展开按需查询（contract D6）：
 * 别名双查询一次取回待审查与已审查两组，`statuses` 过滤与 `sessionTitle` 均由契约冻结。
 * 与 `GET_ARCHIVED_SESSIONS` 同口径：`skip: !open` 懒加载。
 */
export const GET_SIDEBAR_SESSION_REVIEWS = gql`
  query GetSidebarSessionReviews {
    pending: sessionReviews(statuses: [PENDING]) {
      id
      sessionId
      sessionTitle
      files
      status
      createdAt
    }
    history: sessionReviews(statuses: [APPROVED, REJECTED, COMMENTED, CANCELLED]) {
      id
      sessionId
      sessionTitle
      files
      status
      cancelReason
      resolvedAt
    }
  }
`;

export const SUBMIT_SESSION_REVIEW = gql`
  mutation SubmitSessionReview($id: ID!, $input: SubmitSessionReviewInput!) {
    submitSessionReview(id: $id, input: $input) {
      id
      sessionId
      files
      summary
      status
      fileReviews
      comment
      cancelReason
      createdAt
      resolvedAt
    }
  }
`;

export const CANCEL_SESSION_REVIEW = gql`
  mutation CancelSessionReview($id: ID!) {
    cancelSessionReview(id: $id) {
      id
      sessionId
      files
      summary
      status
      fileReviews
      comment
      cancelReason
      createdAt
      resolvedAt
    }
  }
`;
