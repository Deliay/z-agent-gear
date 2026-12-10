import type { PatScope, PatStatus, PersonalAccessTokenData } from '@/graphql/types';
import { getApiBase } from './api-base';

/**
 * 个人访问令牌（PAT）产品面纯函数（契约 contracts/pat.graphql；提案 §5.5）。
 *
 * 单一来源：scope 预设、到期计算、前缀掩码、MCP 接入配置片段与错误文案映射
 * 均收敛在本模块，组件不得各自维护第二套口径。
 */

/** 产品面权限预设：查看（只读）/ 调度（含查看） */
export type PatPreset = 'read' | 'dispatch';

/** 契约细粒度 scope 与产品面两档预设的映射（提案 D3） */
export const PAT_SCOPE_PRESETS: Record<PatPreset, readonly PatScope[]> = {
  read: ['SESSIONS_READ', 'WORKFLOWS_READ'],
  dispatch: [
    'SESSIONS_READ',
    'SESSIONS_WRITE',
    'WORKFLOWS_READ',
    'WORKFLOWS_TRIGGER',
    'WORKGROUPS_DISPATCH',
  ],
};

export const PAT_PRESET_LABELS: Record<PatPreset, string> = {
  read: '查看',
  dispatch: '调度',
};

export const PAT_PRESET_DESCRIPTIONS: Record<PatPreset, string> = {
  read: '查询工作区、控制器、会话与工作流',
  dispatch: '查询，并创建会话、发送消息、触发工作流、派发工作组任务',
};

const WRITE_SCOPES = new Set<PatScope>([
  'SESSIONS_WRITE',
  'WORKFLOWS_TRIGGER',
  'WORKGROUPS_DISPATCH',
]);

/** 预设 → 契约 scopes（返回副本，避免调用方篡改常量） */
export function buildScopes(preset: PatPreset): PatScope[] {
  return [...PAT_SCOPE_PRESETS[preset]];
}

/** 契约 scopes → 产品面预设；只要包含任一写 scope 即视为「调度」 */
export function presetFromScopes(scopes: readonly PatScope[]): PatPreset {
  return scopes.some((scope) => WRITE_SCOPES.has(scope)) ? 'dispatch' : 'read';
}

/** 列表展示用权限摘要（产品面「查看 / 调度」） */
export function scopeSummary(scopes: readonly PatScope[]): string {
  return PAT_PRESET_LABELS[presetFromScopes(scopes)];
}

/** 7/30/90 天：按创建时刻 + N×24h（D8） */
export function expiryFromDays(days: 7 | 30 | 90, now: Date = new Date()): string {
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * 自定义日期（`YYYY-MM-DD`）→ 本地时区当日 23:59:59 的 ISO（D8）。
 * 非法输入返回空串，由调用方在表单层拦截。
 */
export function expiryFromCustomDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return '';
  const [, year, month, day] = match;
  const value = new Date(Number(year), Number(month) - 1, Number(day), 23, 59, 59);
  if (Number.isNaN(value.getTime())) return '';
  // 防止 2026-02-31 之类的日期溢出被静默接受
  if (
    value.getFullYear() !== Number(year) ||
    value.getMonth() !== Number(month) - 1 ||
    value.getDate() !== Number(day)
  ) {
    return '';
  }
  return value.toISOString();
}

/** 到期时间必须晚于当前时刻（契约白名单 `expiry must be in the future`） */
export function isExpiryInFuture(iso: string, now: Date = new Date()): boolean {
  const value = new Date(iso);
  if (Number.isNaN(value.getTime())) return false;
  return value.getTime() > now.getTime();
}

/** 前缀预览：服务端已给 `…` 后缀时保持幂等 */
export function maskToken(prefix: string | null | undefined): string {
  if (!prefix) return '-';
  return prefix.endsWith('…') ? prefix : `${prefix}…`;
}

/** 控制面 MCP 端点：与 GraphQL 同源，取运行时解析的 API base */
export function controlPlaneEndpoint(): string {
  const base = getApiBase().replace(/\/+$/, '');
  return `${base}/mcp/control-plane`;
}

/**
 * 通用 MCP 客户端配置片段（Claude Code / Cursor / Codex 的 `mcpServers` 形态）。
 * 红线：Authorization 仅占位符，永不回填真实令牌。
 */
export function buildMcpConfig(endpoint: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        'agent-gear': {
          type: 'http',
          url: endpoint,
          headers: {
            Authorization: 'Bearer <你的令牌>',
          },
        },
      },
    },
    null,
    2,
  );
}

/** 令牌状态文案（契约派生：REVOKED > EXPIRED > ACTIVE） */
export function patStatusLabel(status: PatStatus): string {
  switch (status) {
    case 'ACTIVE':
      return '有效';
    case 'EXPIRED':
      return '已过期';
    case 'REVOKED':
      return '已撤销';
    default:
      return '未知';
  }
}

/** 令牌状态 → 徽标语义（active=success / expired=warning / revoked=中性） */
export function patStatusVariant(status: PatStatus): 'success' | 'warning' | 'outline' {
  switch (status) {
    case 'ACTIVE':
      return 'success';
    case 'EXPIRED':
      return 'warning';
    default:
      return 'outline';
  }
}

/** 契约错误文案白名单（逐字）→ 中文提示；未知错误回退原文 */
const PAT_ERROR_MESSAGES: Record<string, string> = {
  'at least one workspace is required': '请至少选择一个工作区',
  'at least one scope is required': '请至少选择一种权限范围',
  'expiry must be in the future': '到期时间必须晚于当前时间',
  'personal access token not found': '访问令牌不存在或已被删除',
  'personal access token limit reached': '令牌数量已达上限，请先撤销不再使用的令牌',
  'workspace not found': '所选工作区不存在或无访问权限',
  'name must be 1-64 characters': '令牌名称需为 1-64 个字符',
  'invalid scope': '权限范围不合法',
};

/** 从 Apollo / GraphQL 错误中提取可读文案 */
export function patErrorMessage(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : (error as { message?: unknown } | null)?.message;
  const message = typeof raw === 'string' ? raw : '';
  if (!message) return '操作失败，请稍后重试';
  for (const [key, value] of Object.entries(PAT_ERROR_MESSAGES)) {
    if (message.includes(key)) return value;
  }
  return message;
}

/** 工作区展示名（工作区被删除时回退 id，不丢条目） */
export function workspaceLabels(
  workspaceIds: readonly string[],
  workspaces: ReadonlyArray<{ id: string; name: string }>,
): string[] {
  const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
  return workspaceIds.map((id) => byId.get(id) ?? id);
}

/** 判断令牌是否仍可用于接入（有效状态） */
export function isTokenActive(token: Pick<PersonalAccessTokenData, 'status'>): boolean {
  return token.status === 'ACTIVE';
}
