import type { NeedsYouItemData, NeedsYouKind, WorkspaceData } from '../graphql/types';
import { isInternalRoute } from './workbench-layout';

/**
 * Needs You 聚合收件箱纯函数（提案 §5.3 / 实现方案 F19）。
 * 倒计时仅按服务端 ISO `expiresAt` 计算，不重复 15/30 分钟常量。
 */

export const NEEDS_YOU_KIND_ORDER: readonly NeedsYouKind[] = [
  'PERMISSION',
  'ELICITATION',
  'SESSION_REVIEW',
  'WORKFLOW_HUMAN_NODE',
  'WORKGROUP_STALLED',
];

export interface NeedsYouDeepLink {
  focus: string | null;
  workspaceId: string | null;
}

function safeParam(search: string, key: string): string | null {
  const raw = (search ?? '').replace(/^\?/, '');
  if (!raw) return null;
  try {
    const params = new URLSearchParams(raw);
    const value = params.get(key);
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed.length <= 512 ? trimmed : null;
  } catch {
    return null;
  }
}

/** 安全解析 `/needs-you?focus=&workspaceId=` 深链参数（不抛错、不放大长度）。 */
export function parseNeedsYouDeepLink(search: string): NeedsYouDeepLink {
  return {
    focus: safeParam(search, 'focus'),
    workspaceId: safeParam(search, 'workspaceId'),
  };
}

export function findFocusItem(
  items: readonly NeedsYouItemData[],
  key: string | null | undefined,
): NeedsYouItemData | null {
  if (!key) return null;
  return items.find((item) => item.key === key) ?? null;
}

/** 连续消解：当前项移除后优先聚焦下一条，其次上一条，全部处理完为 null。 */
export function nextFocusKey(
  items: readonly NeedsYouItemData[],
  currentKey: string | null | undefined,
): string | null {
  if (items.length === 0) return null;
  if (!currentKey) return items[0].key;
  const index = items.findIndex((item) => item.key === currentKey);
  if (index < 0) return items[0].key;
  return items[index + 1]?.key ?? items[index - 1]?.key ?? null;
}

export function isExpired(expiresAt: string | null | undefined, now: number): boolean {
  if (!expiresAt) return false;
  const target = Date.parse(expiresAt);
  if (!Number.isFinite(target)) return false;
  return target <= now;
}

/** 剩余时间 mm:ss（仅按 ISO expiresAt；归零返回 "00:00"）。 */
export function formatCountdown(
  expiresAt: string | null | undefined,
  now: number,
): string | null {
  if (!expiresAt) return null;
  const target = Date.parse(expiresAt);
  if (!Number.isFinite(target)) return null;
  const remainingMs = Math.max(0, target - now);
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** 无明确截止项展示已等待时长。 */
export function formatWaitDuration(createdAt: string, now: number): string {
  const start = Date.parse(createdAt);
  if (!Number.isFinite(start)) return '';
  const ms = Math.max(0, now - start);
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `已等待 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `已等待 ${hours} 小时`;
  const days = Math.floor(hours / 24);
  return `已等待 ${days} 天`;
}

export function needsYouKindLabel(kind: NeedsYouKind): string {
  switch (kind) {
    case 'PERMISSION':
      return '权限审批';
    case 'ELICITATION':
      return '问询';
    case 'SESSION_REVIEW':
      return '变更评审';
    case 'WORKFLOW_HUMAN_NODE':
      return '工作流人类节点';
    case 'WORKGROUP_STALLED':
      return '工作群组停滞';
  }
}

export function needsYouSourceContext(item: NeedsYouItemData): string {
  if (item.subtitle && item.subtitle.trim()) return item.subtitle.trim();
  switch (item.kind) {
    case 'PERMISSION':
      return '会话权限审批';
    case 'ELICITATION':
      return '会话问询';
    case 'SESSION_REVIEW':
      return '会话变更评审';
    case 'WORKFLOW_HUMAN_NODE':
      return item.workflowHumanNode
        ? `${item.workflowHumanNode.instanceName} · ${item.workflowHumanNode.nodeName}`
        : '工作流人类节点';
    case 'WORKGROUP_STALLED':
      return item.workgroupStalled
        ? `${item.workgroupStalled.workgroupName} · @${item.workgroupStalled.memberSlug}`
        : '工作群组';
  }
}

export type NeedsYouActionErrorKind = 'already_resolved' | 'unavailable' | 'retryable' | 'validation' | 'auth';

interface GraphQLErrorLike {
  message?: string;
  extensions?: { code?: string } | null;
}
interface ErrorLike {
  message?: string;
  graphQLErrors?: GraphQLErrorLike[];
  errors?: GraphQLErrorLike[];
  networkError?: { message?: string } | null;
  cause?: { message?: string } | null;
}

function collectErrorInfo(error: unknown): { messages: string[]; codes: string[] } {
  const messages: string[] = [];
  const codes: string[] = [];
  if (!error || typeof error !== 'object') return { messages, codes };
  const candidate = error as ErrorLike;
  if (typeof candidate.message === 'string') messages.push(candidate.message);
  for (const list of [candidate.graphQLErrors, candidate.errors]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item?.message === 'string') messages.push(item.message);
      const code = item?.extensions?.code;
      if (typeof code === 'string') codes.push(code);
    }
  }
  if (typeof candidate.networkError?.message === 'string') messages.push(candidate.networkError.message);
  if (typeof candidate.cause?.message === 'string') messages.push(candidate.cause.message);
  return { messages, codes };
}

const ALREADY_RESOLVED_PHRASES = [
  'Todo item not found or already handled',
  'Review not found or already resolved',
  'already resolved',
  'already handled',
  '已处理',
  '已过期',
];

const UNAVAILABLE_PHRASES = [
  '工作流实例不可用',
  '控制器离线',
  '控制器已删除',
];

const UNAVAILABLE_CODES = ['INVALID_STATE', 'NOT_FOUND'];

/** 将既有服务端文案/错误码映射为收敛类别（已消解 / 校验 / 鉴权 / 可重试）。 */
export function classifyNeedsYouActionError(error: unknown): NeedsYouActionErrorKind {
  const { messages, codes } = collectErrorInfo(error);
  const joined = messages.join('\n');
  if (UNAVAILABLE_PHRASES.some((phrase) => joined.includes(phrase))) {
    return 'unavailable';
  }
  if (ALREADY_RESOLVED_PHRASES.some((phrase) => joined.includes(phrase))) {
    return 'already_resolved';
  }
  // 通用 NOT_FOUND/INVALID_STATE 不等于真实 CAS 冲突：保留卡片并展示不可用/可重试错误
  if (UNAVAILABLE_CODES.some((code) => codes.includes(code))) {
    return 'unavailable';
  }
  if (codes.includes('BAD_USER_INPUT') || joined.includes('BAD_USER_INPUT')) {
    return 'validation';
  }
  if (joined.includes('Not authenticated')) return 'auth';
  return 'retryable';
}

export function needsYouActionErrorMessage(error: unknown, fallback = '操作失败，请重试'): string {
  const { messages } = collectErrorInfo(error);
  const raw = messages.find((message) => message.trim().length > 0)?.trim();
  return raw || fallback;
}

/** 深链指向其他工作区时，仅当在用户可见 `myWorkspaces` 中命中且不同于当前才切换。 */
export function canSwitchWorkspaceForFocus(
  workspaceId: string | null | undefined,
  currentWorkspaceId: string | null | undefined,
  myWorkspaces: readonly WorkspaceData[],
): boolean {
  if (!workspaceId) return false;
  if (workspaceId === currentWorkspaceId) return false;
  return myWorkspaces.some((workspace) => workspace.id === workspaceId);
}

export const MOBILE_COUNT_LABEL = (count: number): string => {
  if (!Number.isFinite(count) || count <= 0) return '';
  return count > 99 ? '99+' : String(Math.floor(count));
};

export function needsYouRoute(itemOrRoute: NeedsYouItemData | string): string | null {
  const route = typeof itemOrRoute === 'string' ? itemOrRoute : itemOrRoute.route;
  return isInternalRoute(route) ? route : null;
}

export function focusDeepLinkUrl(focus: string, workspaceId?: string | null): string {
  const params = new URLSearchParams({ focus });
  if (workspaceId) params.set('workspaceId', workspaceId);
  return `/needs-you?${params.toString()}`;
}
