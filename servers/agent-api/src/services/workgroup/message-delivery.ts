import { WorkgroupError } from './errors.js';
import type { WorkgroupMessageDelivery } from '../../models/workgroup-message.js';

export type { WorkgroupMessageDelivery };

/** MCP 入参允许的小写集合（与契约枚举解耦，错误可读、可被 LLM 纠正） */
export const ALLOWED_MESSAGE_DELIVERIES = ['queue', 'interrupt'] as const;

/**
 * 投递方式归一（发送期意图）：
 * - `undefined` / `null` / `''` → `QUEUE`（缺省链：GraphQL 省略 / MCP 省略 / 历史行缺字段）；
 * - 大小写不敏感命中 `queue` / `interrupt`；
 * - 其它值 → `INVALID_PARAMS`（`details.allowed` 回带小写允许集合）。
 */
export function normalizeMessageDelivery(value: unknown): WorkgroupMessageDelivery {
  if (value === undefined || value === null || value === '') return 'QUEUE';
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'queue') return 'QUEUE';
    if (normalized === 'interrupt') return 'INTERRUPT';
  }
  throw new WorkgroupError(
    'INVALID_PARAMS',
    `delivery 仅支持 ${ALLOWED_MESSAGE_DELIVERIES.join(' / ')}（当前：${String(value)}）`,
    { allowed: [...ALLOWED_MESSAGE_DELIVERIES] },
  );
}

/** 投递判决（纯决策，无 IO；实际投递由 message-dispatch 编排） */
export type DeliveryAction = 'ENQUEUE_DISPATCH' | 'ENQUEUE' | 'STEER' | 'SKIP';

export interface DeliveryPlanInput {
  /** `Session.status`（6 态；`requires_action` 为事件级标记，不构成第 7 态） */
  sessionStatus: string | null | undefined;
  delivery: WorkgroupMessageDelivery;
}

export interface DeliveryPlan {
  action: DeliveryAction;
  reason?: string;
}

const SKIP_STATUSES = new Set(['creating', 'connecting', 'disconnected', 'ended']);

/**
 * 「会话状态 × 投递方式」判决矩阵（提案 §5.1 / 计划 D3）：
 *
 * | status              | QUEUE            | INTERRUPT |
 * |---------------------|------------------|-----------|
 * | idling              | ENQUEUE_DISPATCH | STEER     |
 * | running             | ENQUEUE          | STEER     |
 * | creating/connecting | SKIP             | SKIP      |
 * | disconnected/ended  | SKIP             | SKIP      |
 * | 未知 / 缺失         | SKIP             | SKIP      |
 *
 * `STEER` 分支不自行下发 cancel：由会话域纠偏（`session-queue-steering`）统一发起。
 */
export function planDelivery(input: DeliveryPlanInput): DeliveryPlan {
  const status = typeof input.sessionStatus === 'string' ? input.sessionStatus : '';
  if (status === 'idling') {
    return input.delivery === 'INTERRUPT'
      ? { action: 'STEER', reason: 'session-idling' }
      : { action: 'ENQUEUE_DISPATCH', reason: 'session-idling' };
  }
  if (status === 'running') {
    return input.delivery === 'INTERRUPT'
      ? { action: 'STEER', reason: 'session-running' }
      : { action: 'ENQUEUE', reason: 'session-running' };
  }
  if (SKIP_STATUSES.has(status)) {
    return { action: 'SKIP', reason: `session-${status}` };
  }
  return { action: 'SKIP', reason: status ? `session-${status}` : 'session-missing' };
}
