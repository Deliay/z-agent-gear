import DataLoader from 'dataloader';
import { controllerService } from '../../services/controller.js';
import {
  emptyWorkflowConcurrency,
  loadQueuePositionsByInstance,
  loadWorkflowConcurrencyForControllers,
  type ControllerWorkflowConcurrencyData,
} from '../../services/workflow/workflow-concurrency-query.js';
import { normalizeMaxConcurrentWorkflows } from '../../models/controller.js';
import { workingDirectoryService } from '../../services/working-directory.js';
import { prHandlerRegistry } from '../../services/workflow/pr-handler-registry.js';
import { sessionInteractionService } from '../../services/session-interaction-service.js';
import { tokenUsageService } from '../../services/workflow/token-usage.js';
import {
  loadResourceUnreleasedByRootIds,
  loadScopeSummaries,
  type ResourceScopeViewModel,
} from '../../services/resource-scope/read-model.js';
import { logger as rootLogger } from '../../observability/logger.js';

type Doc = Record<string, unknown>;

const log = rootLogger.child({ component: 'workflow-instance-loaders' });

export interface WorkflowInstanceLoaders {
  /** 工作目录 id → 可见工作区视图（不可见/已删除为 null） */
  workspace: DataLoader<string, Doc | null>;
  /** 控制器 id → 可见控制器视图（不可见/已删除为 null）；同时供 unavailableReason 复用 */
  controller: DataLoader<string, Doc | null>;
  /** 实例 id → 该实例登记的 PR 链路（无登记为空数组） */
  pullRequestLinks: DataLoader<string, Doc[]>;
  /** 会话 id → 是否存在待处理且未过期交互 */
  pendingInteractionSessions: DataLoader<string, boolean>;
  /** 会话 id → 主会话最新 usage_update.used（无用量为 null） */
  tokenUsage: DataLoader<string, number | null>;
  /** scope id → 资源进程域详情读模型（仅详情/字段被选择时触发） */
  resourceScopeById: DataLoader<string, ResourceScopeViewModel | null>;
  /** 同 resourceScopeById（显式详情别名，保持读模型单一装配点） */
  resourceScopeDetailById: DataLoader<string, ResourceScopeViewModel | null>;
  /** OWNED 根 id → resourceUnreleased 派生布尔（单次批量 $in；INHERITED 不调用） */
  resourceUnreleasedByOwnedRoot: DataLoader<string, boolean>;
  /** controller id → 控制器展示名（staleBindings.controllerName 批量 join） */
  staleBindingControllerNames: DataLoader<string, string | null>;
  /** controller id → 只读并发概览（批量取可见控制器 + 批量统计，失败降级安全空概览） */
  controllerWorkflowConcurrency: DataLoader<string, ControllerWorkflowConcurrencyData>;
  /** `${controllerId}:${instanceId}` → 实例队列排位（1-based；无/失败为 null） */
  queuePositionByInstance: DataLoader<string, number | null>;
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
      const map = await workingDirectoryService.findByIdsVisible(unique, userId);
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

  const resourceScopeById = new DataLoader<string, ResourceScopeViewModel | null>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const map = await loadScopeSummaries(unique);
      return ids.map((id) => map.get(id) ?? null);
    } catch (err) {
      warnDegraded('resourceScopeById', unique.length, err);
      return ids.map(() => null);
    }
  });

  const resourceScopeDetailById = new DataLoader<string, ResourceScopeViewModel | null>(
    async (ids) => {
      const unique = [...new Set(ids)];
      try {
        const map = await loadScopeSummaries(unique);
        return ids.map((id) => map.get(id) ?? null);
      } catch (err) {
        warnDegraded('resourceScopeDetailById', unique.length, err);
        return ids.map(() => null);
      }
    },
  );

  const resourceUnreleasedByOwnedRoot = new DataLoader<string, boolean>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const map = await loadResourceUnreleasedByRootIds(unique);
      return ids.map((id) => map.get(id) ?? false);
    } catch (err) {
      warnDegraded('resourceUnreleasedByOwnedRoot', unique.length, err);
      return ids.map(() => false);
    }
  });

  const staleBindingControllerNames = new DataLoader<string, string | null>(async (ids) => {
    const unique = [...new Set(ids)];
    try {
      const controllers = await controllerService.findByIds(unique, userId);
      return ids.map((id) => {
        const row = controllers.get(id);
        return row && typeof row.name === 'string' ? row.name : null;
      });
    } catch (err) {
      warnDegraded('staleBindingControllerNames', unique.length, err);
      return ids.map(() => null);
    }
  });

  const controllerWorkflowConcurrency = new DataLoader<string, ControllerWorkflowConcurrencyData>(
    async (ids) => {
      const unique = [...new Set(ids)];
      try {
        const controllers = await controllerService.findByIds(unique, userId);
        const map = await loadWorkflowConcurrencyForControllers(unique, { controllers });
        return ids.map((id) => {
          const row = map.get(id);
          if (row) return row;
          const controller = controllers.get(id);
          const max = normalizeMaxConcurrentWorkflows(controller?.maxConcurrentWorkflows);
          return emptyWorkflowConcurrency(max);
        });
      } catch (err) {
        warnDegraded('controllerWorkflowConcurrency', unique.length, err);
        return ids.map(() => emptyWorkflowConcurrency(2));
      }
    },
  );

  const queuePositionByInstance = new DataLoader<string, number | null>(async (keys) => {
    const unique = [...new Set(keys)];
    try {
      const parsed = unique.map((key) => {
        const index = key.indexOf(':');
        return index > 0
          ? { controllerId: key.slice(0, index), instanceId: key.slice(index + 1), key }
          : { controllerId: '', instanceId: key, key };
      });
      const map = await loadQueuePositionsByInstance(
        parsed.filter((entry) => entry.controllerId).map(({ controllerId, instanceId }) => ({ controllerId, instanceId })),
      );
      return keys.map((key) => map.get(key) ?? null);
    } catch (err) {
      warnDegraded('queuePositionByInstance', unique.length, err);
      return keys.map(() => null);
    }
  });

  return {
    workspace,
    controller,
    pullRequestLinks,
    pendingInteractionSessions,
    tokenUsage,
    resourceScopeById,
    resourceScopeDetailById,
    resourceUnreleasedByOwnedRoot,
    staleBindingControllerNames,
    controllerWorkflowConcurrency,
    queuePositionByInstance,
  };
}
