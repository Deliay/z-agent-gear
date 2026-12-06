import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { prHandlerRegistry } from './pr-handler-registry.js';
import {
  captureSnapshot,
  TODO_MAX_CONTENT_LENGTH,
  TODO_MAX_ENTRIES,
  syncTodoPanel,
  type TodoEntry,
} from './pr-check-run-sync.js';
import type { WorkflowInstanceDoc } from './engine.js';

const SESSION_PLAN_CHANNEL = 'session:plan';

const logger = rootLogger.child({ component: 'pr-check-run-subscriber' });

/**
 * todo panel（ACP plan）中央订阅：把工作流节点会话的计划状态投影到 check-run 子项。
 *
 * 消费源已从 `session:message` 的 `plan` 消息迁移到 `session:plan`
 * （`plan:upsert` / `plan:remove`）——计划独立存储于 `sessionplans`，不进入消息流。
 *
 * 四条件（PRD 功能点 2）：
 * 1. 载荷为计划状态变更（`plan:upsert` items 型 或 `plan:remove`）；
 * 2. 会话属于工作流实例节点且实例未删除；
 * 3. 该节点已绑定 Pull Request（存在登记）；
 * 4. 当前提交曾写入过本节点 check-run（`lastCheckRunId` 非空）。
 *
 * 全链路 try/catch 收口，永不抛出；注销后（登记已删）自然零写入。
 */
export class PrCheckRunSubscriber {
  private subscriber: Redis | null = null;
  /**
   * 每个会话当前投影到 todo 面板的 planId（多计划场景防错乱）：
   * `default` 优先；否则选择最近更新的非默认 items 计划。
   */
  private activePlanIds = new Map<string, string>();
  private activePlanUpdatedAt = new Map<string, number>();

  start(): void {
    if (this.subscriber) return;
    const subscriber = getRedisClient().duplicate();
    this.subscriber = subscriber;

    subscriber.subscribe(SESSION_PLAN_CHANNEL).catch((err: Error) => {
      logger.error({ err, channel: SESSION_PLAN_CHANNEL }, 'failed to subscribe to session plan channel');
    });

    subscriber.on('message', (channel: string, message: string) => {
      if (channel !== SESSION_PLAN_CHANNEL) return;
      void this.handlePlanEvent(message);
    });
  }

  async stop(): Promise<void> {
    if (!this.subscriber) return;
    const subscriber = this.subscriber;
    this.subscriber = null;
    try {
      await subscriber.unsubscribe(SESSION_PLAN_CHANNEL);
    } catch {
      // ignore
    }
    subscriber.disconnect();
  }

  /** 处理一条 `session:plan` 载荷（导出让单测覆盖四条件） */
  async handlePlanEvent(raw: string): Promise<void> {
    const payload = parsePayload(raw);
    if (!payload) return;
    const { type, sessionId, plan } = payload;

    if (type === 'plan:remove') {
      const active = this.activePlanIds.get(sessionId);
      if (!active || active !== payload.planId) return;
      this.activePlanIds.delete(sessionId);
      this.activePlanUpdatedAt.delete(sessionId);
      await this.syncForSession(sessionId, []);
      return;
    }
    if (type !== 'plan:upsert' || !plan) return;
    if (String(plan.planType ?? '').toUpperCase() !== 'ITEMS') return;

    const planId = typeof plan.planId === 'string' && plan.planId ? plan.planId : 'default';
    const updatedAt = Date.parse(String(plan.updatedAt ?? '')) || 0;
    const active = this.activePlanIds.get(sessionId);

    if (planId !== 'default') {
      // default 计划存在时优先展示 default（避免多计划互相覆盖）
      if (active === 'default') return;
      if (active && active !== planId) {
        const activeUpdatedAt = this.activePlanUpdatedAt.get(sessionId) ?? 0;
        if (updatedAt <= activeUpdatedAt) return;
      }
    }

    this.activePlanIds.set(sessionId, planId);
    this.activePlanUpdatedAt.set(sessionId, updatedAt || Date.now());
    const entries = projectTodoEntries(plan.entries);
    await this.syncForSession(sessionId, entries);
  }

  private async syncForSession(sessionId: string, entries: TodoEntry[]): Promise<void> {
    try {
      // 条件 2：会话属于工作流实例节点（deletedAt 为空 + 登记在库）
      const instance = (await WorkflowInstance.findOne({
        'nodes.sessionId': sessionId,
        deletedAt: null,
      })) as unknown as WorkflowInstanceDoc | null;
      if (!instance) return;
      const node = instance.nodes.find((n) => n.sessionId?.toString() === sessionId);
      if (!node) return;

      // 条件 3：节点已绑定 PR
      const handler = await prHandlerRegistry.findByNode(instance._id.toString(), node.nodeId);
      if (!handler) return;

      const snapshot = captureSnapshot(instance, node, handler);

      // 条件 4：当前提交曾写入过 check-run
      if (!snapshot.lastCheckRunId) return;

      await syncTodoPanel(snapshot, entries);
    } catch (err) {
      logger.warn({ event: 'sync-failed', sessionId, err }, 'todo sync failed');
    }
  }
}

/**
 * 计划条目 → todo 条目（白名单/截断口径与既有 `parseTodoEntries` 一致：
 * 最多 100 条、单条 content ≤ 500）。
 */
export function projectTodoEntries(rawEntries: unknown): TodoEntry[] {
  if (!Array.isArray(rawEntries)) return [];
  const entries: TodoEntry[] = [];
  for (const raw of rawEntries.slice(0, TODO_MAX_ENTRIES)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const text = typeof item.content === 'string' ? item.content : null;
    const status = item.status;
    if (!text || (status !== 'pending' && status !== 'in_progress' && status !== 'completed')) {
      continue;
    }
    entries.push({
      content: text.slice(0, TODO_MAX_CONTENT_LENGTH),
      status,
      ...(typeof item.priority === 'string' ? { priority: item.priority } : {}),
    });
  }
  return entries;
}

interface SessionPlanPayload {
  type: string;
  sessionId: string;
  planId?: string;
  plan?: { planId?: unknown; planType?: unknown; entries?: unknown; updatedAt?: unknown };
}

function parsePayload(raw: string): SessionPlanPayload | null {
  try {
    const parsed = JSON.parse(raw) as {
      type?: unknown;
      sessionId?: unknown;
      plan?: unknown;
    };
    if (typeof parsed.type !== 'string' || typeof parsed.sessionId !== 'string' || !parsed.sessionId) {
      return null;
    }
    return {
      type: parsed.type,
      sessionId: parsed.sessionId,
      ...(typeof (parsed as { planId?: unknown }).planId === 'string'
        ? { planId: (parsed as { planId: string }).planId }
        : {}),
      ...(parsed.plan && typeof parsed.plan === 'object'
        ? { plan: parsed.plan as SessionPlanPayload['plan'] }
        : {}),
    };
  } catch {
    return null;
  }
}

export const prCheckRunSubscriber = new PrCheckRunSubscriber();
