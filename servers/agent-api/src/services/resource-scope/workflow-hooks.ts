import { workflowEngine } from '../workflow/engine.js';
import { runWithWorkspace } from '../workspace-context.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { resourceScopeService } from './service.js';

const log = rootLogger.child({ component: 'resource-scope-workflow-hooks' });

/**
 * 根工作流全部 DONE 自动触发整体释放：
 * - 仅 OWNED 根 + SUB_WORKER 触发；子流程/共享模式不触发；
 * - 异步调度脱离当前转移锁与请求 WorkspaceContext（runOutsideTransitionLock + runWithWorkspace(undefined)）；
 * - 失败仅记录日志/状态，不抛出、不回滚完成落库。
 */
export function registerResourceScopeWorkflowHooks(): void {
  workflowEngine.registerHooks({
    onWorkflowFinished: (instance) => {
      const doc = instance as unknown as {
        _id: { toString(): string };
        resourceScopeId?: unknown;
        resourceScopeRelation?: string | null;
        isolationMode?: string | null;
      };
      if (
        !doc.resourceScopeId ||
        doc.resourceScopeRelation !== 'OWNED' ||
        doc.isolationMode !== 'SUB_WORKER'
      ) {
        return Promise.resolve();
      }
      const instanceId = doc._id.toString();
      void workflowEngine
        .runOutsideTransitionLock(instanceId, () =>
          runWithWorkspace(undefined, async () => {
            try {
              await resourceScopeService.releaseForOwner(
                'WORKFLOW',
                instanceId,
                'WORKFLOW_FINISHED',
              );
            } catch (err) {
              log.warn(
                { err, workflowInstanceId: instanceId },
                'resource-scope finished release failed',
              );
            }
          }),
        )
        .catch((err: unknown) => {
          log.warn(
            { err, workflowInstanceId: instanceId },
            'resource-scope finished release dispatch failed',
          );
        });
      return Promise.resolve();
    },
  });
}
