export const QUICK_JUMP_KINDS = [
  'SESSION',
  'BOT',
  'CONTROLLER',
  'WORKING_DIRECTORY',
  'WORKFLOW_INSTANCE',
  'WORKGROUP',
  'KNOWLEDGE_BASE_DOCUMENT',
] as const;

export type QuickJumpKind = (typeof QUICK_JUMP_KINDS)[number];

export interface QuickJumpItem {
  id: string;
  kind: QuickJumpKind;
  title: string;
  subtitle: string | null;
  route: string;
  workspaceId: string | null;
  updatedAt: string | null;
}

export interface QuickJumpResult {
  items: QuickJumpItem[];
  truncated: boolean;
  partial: boolean;
}

export interface QuickJumpSourceResult {
  items: QuickJumpItem[];
  truncated: boolean;
}

export interface ScoredQuickJumpItem extends QuickJumpItem {
  score: number;
}

/** 每源候选上限：min(max(limit * 3, 30), 60) */
export function quickJumpCandidateCap(limit: number): number {
  return Math.min(Math.max(limit * 3, 30), 60);
}

/** 单源超时预算（毫秒；L2 单测确定性覆盖） */
export const QUICK_JUMP_SOURCE_TIMEOUT_MS = 150;
