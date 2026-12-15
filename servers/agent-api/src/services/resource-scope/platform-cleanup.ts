import mongoose from 'mongoose';
import { Session } from '../../models/session.js';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Workgroup } from '../../models/workgroup.js';
import { WorkgroupMember } from '../../models/workgroup-member.js';
import { Controller } from '../../models/controller.js';
import { workflowEngine } from '../workflow/engine.js';
import { sessionService } from '../session.js';
import { gatewayService } from '../gateway.js';
import { workgroupMemberStateMutex } from '../workgroup/member-state-lock.js';
import { logger as rootLogger } from '../../observability/logger.js';
import type { ScopeLike } from './state-machine.js';

const log = rootLogger.child({ component: 'resource-scope-platform-cleanup' });

export interface PlatformCleanupResult {
  success: boolean;
  errors: string[];
  closedSessions: number;
  convergedWorkflows: number;
  convergedWorkgroups: number;
  deletedGateways: number;
}

const MAX_CONCURRENCY = 10;

async function mapLimit<T>(items: T[], limit: number, worker: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index;
      index += 1;
      await worker(items[current]);
    }
  });
  await Promise.all(runners);
}

/**
 * 平台侧递归收尾（平台侧优先、幂等、可重试、有界并发）。
 * 所有后台查询显式按 resourceScopeId + tenantId + resourceWorkspaceId 约束，
 * 不依赖请求 ALS 与根创建者 userId。
 */
export async function cleanupPlatformResources(scope: ScopeLike): Promise<PlatformCleanupResult> {
  const errors: string[] = [];
  const scopeId = scope._id as never;
  const tenantId = scope.tenantId as never;
  const workspaceId = (scope.resourceWorkspaceId ?? null) as never;
  const scopeIdStr = String(scope._id);
  const tenantIdStr = String(scope.tenantId);
  const workspaceIdStr = scope.resourceWorkspaceId ? String(scope.resourceWorkspaceId) : null;
  // 控制器在线才等待 acp:stop 回执（保证平台收尾严格先于 scope:release）；离线跳过等待避免阻塞删除
  let controllerOnline = false;
  try {
    let controller = (await Controller.findById(scope.controllerId)
      .select('status')
      .lean()) as { status?: string } | null;
    // 请求工作区上下文与 controller.workspaceId 不一致时，模型查询可能被工作区插件过滤；回退直查集合
    if (!controller && Controller.collection && mongoose.isValidObjectId(String(scope.controllerId))) {
      controller = (await Controller.collection.findOne(
        { _id: new mongoose.Types.ObjectId(String(scope.controllerId)) },
        { projection: { status: 1 } },
      )) as { status?: string } | null;
    }
    controllerOnline = controller?.status === 'online';
  } catch {
    controllerOnline = false;
  }

  let convergedWorkflows = 0;
  let convergedWorkgroups = 0;
  let closedSessions = 0;
  let deletedGateways = 0;

  // 1. 子工作流：RUNNING/REWORK 节点收敛 FAILED(RESOURCE_SCOPE_RELEASED)
  try {
    const childFilter: Record<string, unknown> = {
      resourceScopeId: scopeId,
      tenantId,
      resourceWorkspaceId: workspaceId,
      deletedAt: null,
    };
    if (scope.rootKind === 'WORKFLOW') childFilter._id = { $ne: scope.rootId };
    const children = await WorkflowInstance.find(childFilter)
      .select('_id nodes')
      .lean();
    for (const child of children) {
      const childId = String(child._id);
      const nodes = (child.nodes ?? []) as Array<{ nodeId: string; status: string }>;
      for (const node of nodes) {
        if (node.status !== 'RUNNING' && node.status !== 'REWORK') continue;
        try {
          await workflowEngine.transition(childId, node.nodeId, 'fail', {
            reason: '根工作流资源已释放',
            source: 'RESOURCE_SCOPE_RELEASED',
          });
          convergedWorkflows += 1;
        } catch (err) {
          const message = `workflow ${childId} node ${node.nodeId}: ${
            err instanceof Error ? err.message : String(err)
          }`;
          errors.push(message);
          log.warn({ err, resourceScopeId: scopeIdStr, workflowInstanceId: childId, nodeId: node.nodeId }, 'converge child workflow node failed');
        }
      }
    }
  } catch (err) {
    errors.push(`workflow cleanup: ${err instanceof Error ? err.message : String(err)}`);
    log.warn({ err, resourceScopeId: scopeIdStr }, 'child workflow cleanup failed');
  }

  // 2. 子工作组：成员 DESTROYED、组 ARCHIVED
  try {
    const groupFilter: Record<string, unknown> = {
      resourceScopeId: scopeId,
      tenantId,
      workspaceId,
      status: 'ACTIVE',
      deletedAt: null,
    };
    if (scope.rootKind === 'WORKGROUP') groupFilter._id = { $ne: scope.rootId };
    const groups = await Workgroup.find(groupFilter).select('_id status').lean();
    for (const group of groups) {
      const groupId = String(group._id);
      const members = await WorkgroupMember.find({
        workgroupId: group._id,
        tenantId,
      })
        .select('_id kind state sessionId')
        .lean();
      for (const member of members) {
        if (member.kind === 'HUMAN') continue;
        if (member.state === 'DESTROYED') continue;
        await workgroupMemberStateMutex.runExclusive(String(member._id), async () => {
          try {
            const destroyed = await WorkgroupMember.findOneAndUpdate(
              { _id: member._id, state: { $in: ['CREATING', 'ACTIVE', 'FAILED'] } },
              { $set: { state: 'DESTROYED', destroyedAt: new Date() } },
              { returnDocument: 'after' },
            ).lean();
            if (destroyed && member.sessionId) {
              const memberSession = await Session.findOne({
                _id: member.sessionId,
                resourceScopeId: scopeId,
                tenantId,
                ...(workspaceIdStr ? { workspaceId: workspaceIdStr } : { workspaceId: null }),
              }).lean();
              if (memberSession) {
                await sessionService.closeByResourceScope(memberSession as unknown as Record<string, unknown>, {
                  tenantId: tenantIdStr,
                  workspaceId: workspaceIdStr,
                  reason: 'resource_scope_release',
                  waitForStopAck: controllerOnline,
                });
              }
            }
          } catch (err) {
            const message = `workgroup ${groupId} member ${String(member._id)}: ${
              err instanceof Error ? err.message : String(err)
            }`;
            errors.push(message);
            log.warn({ err, resourceScopeId: scopeIdStr, workgroupId: groupId, memberId: String(member._id) }, 'converge workgroup member failed');
          }
        });
      }
      try {
        await Workgroup.updateOne(
          { _id: group._id, status: 'ACTIVE', deletedAt: null },
          { $set: { status: 'ARCHIVED', archivedAt: new Date() } },
        );
        convergedWorkgroups += 1;
      } catch (err) {
        errors.push(`workgroup ${groupId} archive: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  } catch (err) {
    errors.push(`workgroup cleanup: ${err instanceof Error ? err.message : String(err)}`);
    log.warn({ err, resourceScopeId: scopeIdStr }, 'child workgroup cleanup failed');
  }

  // 3. 全部未结束会话（受控内部入口，显式 tenantId + workspaceId）
  try {
    const sessionFilter: Record<string, unknown> = {
      resourceScopeId: scopeId,
      tenantId,
      ...(workspaceIdStr ? { workspaceId: workspaceIdStr } : { workspaceId: null }),
      status: { $nin: ['ended'] },
    };
    const sessions = await Session.find(sessionFilter)
      .select('_id resourceScopeId tenantId workspaceId status workflowInstanceId worktreePath cwd')
      .lean();
    await mapLimit(sessions, MAX_CONCURRENCY, async (session) => {
      try {
        const closed = await sessionService.closeByResourceScope(
          session as unknown as Record<string, unknown>,
          {
            tenantId: tenantIdStr,
            workspaceId: workspaceIdStr,
            reason: 'resource_scope_release',
            waitForStopAck: controllerOnline,
          },
        );
        if (closed) closedSessions += 1;
      } catch (err) {
        const message = `session ${String(session._id)}: ${
          err instanceof Error ? err.message : String(err)
        }`;
        errors.push(message);
        log.warn({ err, resourceScopeId: scopeIdStr, sessionId: String(session._id) }, 'close session by scope failed');
      }
    });
  } catch (err) {
    errors.push(`session cleanup: ${err instanceof Error ? err.message : String(err)}`);
    log.warn({ err, resourceScopeId: scopeIdStr }, 'session cleanup failed');
  }

  // 4. Gateway：仅 tenant-scope 过滤（resourceScopeId + tenantId）
  try {
    const result = await gatewayService.deleteByScope({
      _id: scopeIdStr,
      tenantId: tenantIdStr,
    });
    deletedGateways = result.deleted;
    for (const failure of result.errors) errors.push(failure);
  } catch (err) {
    errors.push(`gateway cleanup: ${err instanceof Error ? err.message : String(err)}`);
    log.warn({ err, resourceScopeId: scopeIdStr }, 'gateway cleanup failed');
  }

  return {
    success: errors.length === 0,
    errors,
    closedSessions,
    convergedWorkflows,
    convergedWorkgroups,
    deletedGateways,
  };
}
