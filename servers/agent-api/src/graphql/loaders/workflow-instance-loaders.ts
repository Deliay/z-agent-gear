import DataLoader from 'dataloader';
import { controllerService } from '../../services/controller.js';
import { controllerWorkspaceService } from '../../services/controller-workspace.js';
import { prHandlerRegistry } from '../../services/workflow/pr-handler-registry.js';
import { sessionInteractionService } from '../../services/session-interaction-service.js';
import { tokenUsageService } from '../../services/workflow/token-usage.js';
import { logger as rootLogger } from '../../observability/logger.js';

type Doc = Record<string, unknown>;

const log = rootLogger.child({ component: 'workflow-instance-loaders' });

export interface WorkflowInstanceLoaders {
  /** 项目工作区 id → 可见工作区视图（不可见/已删除为 null） */
  workspace: DataLoader<string, Doc | null>;
  /** 控制器 id → 可见控制器视图（不可见/已删除为 null）；同时供 unavailableReason 复用 */
  controller: DataLoader<string, Doc | null>;
  /** 实例 id → 该实例登记的 PR 链路（无登记为空数组） */
  pullRequestLinks: DataLoader<string, Doc[]>;
  /** 会话 id → 是否存在待处理且未过期交互 */
  pendingInteractionSessions: DataLoader<string, boolean>;
  /** 会话 id → 主会话最新 usage_update.used（无用量为 null） */
  tokenUsage: DataLoader<string, number | null>;
}

function warnDegraded(loader: string, batchSize: number, err: unknown): void {
  // pino 原生签名：错误对象必须进 err 字段，第二参数只作固定文案
  log.warn({ err, loader, batchSize }, 'workflow instance loader degraded');
}

/**
 * 请求级批量加载器集合（提案 §5.2.5）。
 *
 * **每请求新建**：闭包绑定当前 `userId`，不放入模块级单例，避免跨请求/跨用户串用缓存。
 * 单类批量查询失败只降级该类字段（null / 空数组），记 warn，不阻断列表主体。
 */
export function createWorkflowInstanceLoaders(input: {
  userId: string;
}): WorkflowInstanceLoaders {
  const { userId } = input;

  const workspace = new DataLoader<string, Doc | null>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const map = await controllerWorkspaceService.findByIdsVisible(unique, userId);
      return ids.map((id) => map.get(id) ?? null);
    } catch (err) {
      warnDegraded('workspace', unique.length, err);
      return ids.map(() => null);
    }
  });

  const controller = new DataLoader<string, Doc | null>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const map = await controllerService.findByIds(unique, userId);
      return ids.map((id) => map.get(id) ?? null);
    } catch (err) {
      warnDegraded('controller', unique.length, err);
      return ids.map(() => null);
    }
  });

  const pullRequestLinks = new DataLoader<string, Doc[]>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const map = await prHandlerRegistry.listByInstances(unique);
      return ids.map((id) => map.get(id) ?? []);
    } catch (err) {
      warnDegraded('pullRequestLinks', unique.length, err);
      return ids.map(() => []);
    }
  });

  const pendingInteractionSessions = new DataLoader<string, boolean>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const pending = await sessionInteractionService.findPendingBySessionIds(unique);
      const pendingSet = new Set(pending.map(String));
      return ids.map((id) => pendingSet.has(id));
    } catch (err) {
      warnDegraded('pendingInteractionSessions', unique.length, err);
      return ids.map(() => false);
    }
  });

  const tokenUsage = new DataLoader<string, number | null>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const map = await tokenUsageService.latestUsageBySessionIds(unique);
      return ids.map((id) => map.get(id) ?? null);
    } catch (err) {
      warnDegraded('tokenUsage', unique.length, err);
      return ids.map(() => null);
    }
  });

  return { workspace, controller, pullRequestLinks, pendingInteractionSessions, tokenUsage };
}
