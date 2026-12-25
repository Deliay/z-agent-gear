import { config } from '../../config/index.js';
import { TenantMember } from '../../models/tenant-member.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { evaluateAutomationActorPermission } from '../automation/actor-permission.js';
import { notificationEventPublisher } from '../notification/event-publisher.js';
import { NOTIFICATION_EVENT_TYPES } from '../notification/types.js';
import { workflowEngine } from './engine.js';

const log = rootLogger.child({ component: 'workflow-human-pending' });

export interface WorkflowHumanNodeLike {
  nodeId?: string;
  type?: string;
  name?: string;
  status?: string;
  reworkCount?: number;
  rejectInfo?: { at?: Date | string | null } | null;
  sessionId?: unknown;
}

export interface WorkflowInstanceLike {
  _id?: unknown;
  id?: unknown;
  userId?: unknown;
  tenantId?: unknown;
  name?: string;
  resourceWorkspaceId?: unknown;
  nodes?: WorkflowHumanNodeLike[];
  archivedAt?: Date | null;
  deletedAt?: Date | null;
  finishedAt?: Date | null;
}

export function shouldNotifyNode(node: WorkflowHumanNodeLike | null | undefined): boolean {
  if (!node) return false;
  return node.type === 'HUMAN' && (node.status === 'READY' || node.status === 'RUNNING');
}

function eventIdFor(
  instanceId: string,
  node: WorkflowHumanNodeLike,
  adminUserId?: string,
): string {
  const rejectAt = node.rejectInfo?.at ? new Date(node.rejectInfo.at).getTime() : 0;
  const base = `workflow-human:${instanceId}:${String(node.nodeId ?? '')}:${node.reworkCount ?? 0}:${Number.isFinite(rejectAt) ? rejectAt : 0}`;
  return adminUserId ? `${base}:admin:${adminUserId}` : base;
}

export class HumanPendingNotifier {
  async notifyForCreatedInstance(instance: WorkflowInstanceLike): Promise<void> {
    try {
      const nodes = (instance.nodes ?? []).filter(shouldNotifyNode);
      if (nodes.length === 0) return;
      await this.notifyNodes(instance, nodes);
    } catch (err) {
      log.warn({ err, workflowInstanceId: String(instance._id ?? instance.id ?? '') }, 'workflow human pending notify failed');
    }
  }

  async notifyForTransitionedNodes(
    instance: WorkflowInstanceLike,
    changes: Array<{ node?: WorkflowHumanNodeLike; event?: string }> = [],
  ): Promise<void> {
    try {
      const nodes: WorkflowHumanNodeLike[] = [];
      for (const change of changes) {
        if (change.event === 'rework' || change.event === 'completeRework') continue;
        if (change.node && shouldNotifyNode(change.node)) nodes.push(change.node);
      }
      if (nodes.length === 0) return;
      await this.notifyNodes(instance, nodes);
    } catch (err) {
      log.warn({ err, workflowInstanceId: String(instance._id ?? instance.id ?? '') }, 'workflow human pending transition notify failed');
    }
  }

  private async notifyNodes(instance: WorkflowInstanceLike, nodes: WorkflowHumanNodeLike[]): Promise<void> {
    const instanceId = String(instance._id ?? instance.id ?? '');
    const tenantId = String(instance.tenantId ?? instance.userId ?? '');
    const workspaceId = instance.resourceWorkspaceId ? String(instance.resourceWorkspaceId) : null;
    const actorUserId = String(instance.userId ?? '');
    if (!instanceId || !tenantId || !actorUserId) return;

    let recipients: Array<{ userId: string; adminSuffix?: string }> = [];
    let allowed = false;
    try {
      const permission = await evaluateAutomationActorPermission({
        tenantId,
        workspaceId,
        userId: actorUserId,
      });
      allowed = permission.allowed;
    } catch (err) {
      log.warn({ err, workflowInstanceId: instanceId }, 'workflow human pending actor permission lookup failed');
    }
    if (allowed) {
      recipients = [{ userId: actorUserId }];
    } else {
      const admins = await TenantMember.find({ tenantId, role: 'admin' })
        .sort({ createdAt: 1 })
        .limit(10)
        .select('userId')
        .lean();
      recipients = admins
        .map((admin) => String((admin as { userId?: unknown }).userId ?? ''))
        .filter(Boolean)
        .map((userId) => ({ userId, adminSuffix: userId }));
      if (recipients.length === 0) {
        log.warn({ workflowInstanceId: instanceId, tenantId }, 'workflow human pending has no active admin to notify');
        return;
      }
    }

    const deepLink = `${config.frontendUrl.replace(/\/+$/, '')}/workflows/${instanceId}`;
    for (const node of nodes) {
      const workflowName = String(instance.name ?? '工作流');
      const nodeName = String(node.name ?? node.nodeId ?? '人工节点');
      const summary = `工作流「${workflowName}」的节点「${nodeName}」等待人工审批`;
      for (const recipient of recipients) {
        await notificationEventPublisher.enqueue({
          eventId: eventIdFor(instanceId, node, recipient.adminSuffix),
          eventType: NOTIFICATION_EVENT_TYPES.humanPending,
          category: 'WORKFLOW_INTERVENTION',
          tenantId,
          workspaceId,
          userId: recipient.userId,
          title: '工作流需要人工审批',
          summary: summary.slice(0, 200),
          deepLink,
          data: {
            sessionId: node.sessionId ? String(node.sessionId) : null,
            todoId: null,
            interactionId: null,
            reviewId: null,
            workflowInstanceId: instanceId,
            nodeId: String(node.nodeId ?? ''),
            workflowNodeType: 'HUMAN',
          },
        });
      }
    }
  }
}

export const humanPendingNotifier = new HumanPendingNotifier();

const onNodesTransitionedHook = async (
  instance: WorkflowInstanceLike,
  changes?: Array<{ node?: WorkflowHumanNodeLike; event?: string }>,
) => {
  await humanPendingNotifier.notifyForTransitionedNodes(instance, changes ?? []);
};

export function registerWorkflowHumanPendingHooks(): void {
  workflowEngine.registerHooks({ onNodesTransitioned: onNodesTransitionedHook });
}
