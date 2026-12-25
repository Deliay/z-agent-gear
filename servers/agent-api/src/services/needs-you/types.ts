export type NeedsYouKind =
  | 'PERMISSION'
  | 'ELICITATION'
  | 'SESSION_REVIEW'
  | 'WORKFLOW_HUMAN_NODE'
  | 'WORKGROUP_STALLED';

export type PermissionOptionKind = 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always';

export interface NeedsYouPermissionToolCall {
  toolCallId: string;
  title: string | null;
  kind: string | null;
  rawInput: unknown;
  locations: unknown;
}

export interface NeedsYouPermissionOption {
  optionId: string;
  name: string;
  kind: PermissionOptionKind;
}

export interface NeedsYouPermissionPayload {
  requestId: string;
  toolCall: NeedsYouPermissionToolCall | null;
  options: NeedsYouPermissionOption[];
}

export interface NeedsYouElicitationPayload {
  requestId: string;
  mode: 'form' | 'url' | null;
  message: string | null;
  requestedSchema: Record<string, unknown> | null;
  url: string | null;
}

export interface NeedsYouReviewPayload {
  reviewId: string;
  files: string[];
  summary: string | null;
}

export interface NeedsYouWorkflowHumanNodePayload {
  instanceId: string;
  nodeId: string;
  instanceName: string;
  nodeName: string;
  nodeDescription: string | null;
  nodeStatus: 'READY' | 'RUNNING' | 'REWORK';
  canReject: boolean;
  unavailableReason: 'CONTROLLER_OFFLINE' | 'CONTROLLER_DELETED' | null;
}

export interface NeedsYouWorkgroupStalledPayload {
  workgroupId: string;
  workgroupName: string;
  memberId: string;
  memberSlug: string;
  memberSubject: string | null;
  statusSubject: string | null;
  statusDescription: string | null;
  lastSessionActivityAt: string | null;
  idleActionAt: string | null;
}

export interface NeedsYouItem {
  key: string;
  kind: NeedsYouKind;
  sourceId: string;
  title: string;
  subtitle: string | null;
  route: string;
  createdAt: string;
  expiresAt: string | null;
  sessionId: string | null;
  permission: NeedsYouPermissionPayload | null;
  elicitation: NeedsYouElicitationPayload | null;
  review: NeedsYouReviewPayload | null;
  workflowHumanNode: NeedsYouWorkflowHumanNodePayload | null;
  workgroupStalled: NeedsYouWorkgroupStalledPayload | null;
}

export interface NeedsYouInbox {
  items: NeedsYouItem[];
  totalCount: number;
  truncated: boolean;
  partial: boolean;
}

/** 单源超时预算（毫秒；L2 可确定性注入） */
export const NEEDS_YOU_SOURCE_TIMEOUT_MS = 1500;
