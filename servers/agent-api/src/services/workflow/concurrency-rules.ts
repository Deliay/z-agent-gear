/**
 * 控制器工作流并发的纯规则（无 DB / 无 ALS）。
 * 集中受控节点、活跃/排队、重启目标态、队列项有效性与排位容量口径。
 */
export interface ConcurrencyNodeLike {
  nodeId: string;
  type: string;
  status: string;
  dependsOn?: string[];
  queuedAt?: Date | null;
  queueIntent?: string | null;
  queueTargetStatus?: string | null;
  queueReworkReason?: string | null;
  queueReworkFromNodeId?: string | null;
}

export interface ConcurrencyInstanceLike {
  concurrencySlotHeld?: boolean | null;
  concurrencySlotAcquiredAt?: Date | null;
  queueControllerId?: unknown;
  queueSeq?: number | null;
  queueQueuedAt?: Date | null;
  queueClaimedAt?: Date | null;
  queueClaimExpiresAt?: Date | null;
  queueClaimToken?: string | null;
  deletedAt?: Date | null;
  nodes: ConcurrencyNodeLike[];
}

/** 受控执行节点判定：当前领域模型中仅 AI 节点受并发限制。 */
export function isControlledNode(node: { type?: string | null }): boolean {
  return node.type === 'AI';
}

export function hasActiveControlledNode(nodes: Array<{ type?: string | null; status?: string | null }>): boolean {
  return nodes.some(
    (node) =>
      isControlledNode(node) &&
      (node.status === 'RUNNING' || node.status === 'REWORK'),
  );
}

export function hasQueuedNode(nodes: Array<{ status?: string | null }>): boolean {
  return nodes.some((node) => node.status === 'QUEUED');
}

function downstreamsOf(
  nodes: ConcurrencyNodeLike[],
  nodeId: string,
): ConcurrencyNodeLike[] {
  return nodes.filter((node) => (node.dependsOn ?? []).includes(nodeId));
}

/**
 * 故障恢复（restart / resumeFailed）目标态：直接或穿透 FLAG 后存在 REJECT 下游
 * 视为处于返工周期，应恢复为 REWORK；否则 RUNNING。
 */
export function resolveRestartTargetStatus(
  instance: { nodes: ConcurrencyNodeLike[] },
  node: ConcurrencyNodeLike,
): 'RUNNING' | 'REWORK' {
  const visited = new Set<string>([node.nodeId]);
  const hasRejectThroughFlags = (current: ConcurrencyNodeLike): boolean => {
    for (const downstream of downstreamsOf(instance.nodes, current.nodeId)) {
      if (downstream.status === 'REJECT') return true;
      if (downstream.type !== 'FLAG' || visited.has(downstream.nodeId)) continue;
      visited.add(downstream.nodeId);
      if (hasRejectThroughFlags(downstream)) return true;
    }
    return false;
  };
  return hasRejectThroughFlags(node) ? 'REWORK' : 'RUNNING';
}

export interface NormalizedQueueContext {
  queueControllerId: string | null;
  queueSeq: number | null;
  queueQueuedAt: Date | null;
  queueClaimedAt: Date | null;
  queueClaimExpiresAt: Date | null;
  queueClaimToken: string | null;
}

export function normalizeQueueContext(instance: {
  queueControllerId?: unknown;
  queueSeq?: number | null;
  queueQueuedAt?: Date | null;
  queueClaimedAt?: Date | null;
  queueClaimExpiresAt?: Date | null;
  queueClaimToken?: string | null;
}): NormalizedQueueContext {
  const controllerId = instance.queueControllerId ? String(instance.queueControllerId) : null;
  const seq =
    typeof instance.queueSeq === 'number' && Number.isFinite(instance.queueSeq)
      ? instance.queueSeq
      : null;
  return {
    queueControllerId: controllerId,
    queueSeq: seq,
    queueQueuedAt: instance.queueQueuedAt ?? null,
    queueClaimedAt: instance.queueClaimedAt ?? null,
    queueClaimExpiresAt: instance.queueClaimExpiresAt ?? null,
    queueClaimToken: instance.queueClaimToken ?? null,
  };
}

export function hasValidQueueItem(instance: {
  queueControllerId?: unknown;
  queueSeq?: number | null;
}): boolean {
  return (
    Boolean(instance.queueControllerId) &&
    typeof instance.queueSeq === 'number' &&
    Number.isFinite(instance.queueSeq)
  );
}

/** 有效等待队列项：有 queueSeq/Controller 且未被预约、未持槽（内部排空项排除）。 */
export function isWaitingQueueItem(instance: {
  queueControllerId?: unknown;
  queueSeq?: number | null;
  queueClaimedAt?: Date | null;
  concurrencySlotHeld?: boolean | null;
}): boolean {
  return (
    hasValidQueueItem(instance) &&
    (instance.queueClaimedAt ?? null) === null &&
    instance.concurrencySlotHeld !== true
  );
}

export function computeSlotsAvailable(max: number, active: number, claims: number): number {
  return Math.max(0, max - active - claims);
}

/** 出队资格：QUEUED 且直接上游全部 DONE（无上游视为满足）。 */
export function isQueueEligibleNode(
  instance: ConcurrencyInstanceLike,
  node: ConcurrencyNodeLike,
): boolean {
  if (node.status !== 'QUEUED') return false;
  const upstreamIds = node.dependsOn ?? [];
  if (upstreamIds.length === 0) return true;
  const byId = new Map(instance.nodes.map((item) => [item.nodeId, item]));
  return upstreamIds.every((id) => byId.get(id)?.status === 'DONE');
}

export function clearNodeQueueFields(node: {
  queuedAt?: Date | null;
  queueIntent?: string | null;
  queueTargetStatus?: string | null;
  queueReworkReason?: string | null;
  queueReworkFromNodeId?: string | null;
}): void {
  node.queuedAt = null;
  node.queueIntent = null;
  node.queueTargetStatus = null;
  node.queueReworkReason = null;
  node.queueReworkFromNodeId = null;
}
