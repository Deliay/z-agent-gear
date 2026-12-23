import mongoose from 'mongoose';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { controllerService } from '../controller.js';
import { computeSlotsAvailable, isWaitingQueueItem } from './concurrency-rules.js';

function normalizeMaxConcurrentWorkflows(raw: unknown): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 100) return raw;
  return 2;
}

export interface ControllerWorkflowQueueEntryData {
  workflowInstanceId: string;
  workflowInstanceName: string;
  queuedAt: string;
  position: number;
}

export interface ControllerWorkflowConcurrencyData {
  maxConcurrentWorkflows: number;
  activeWorkflowCount: number;
  queuedWorkflowCount: number;
  slotsAvailable: number;
  queue: ControllerWorkflowQueueEntryData[];
}

export function emptyWorkflowConcurrency(
  maxConcurrentWorkflows = 2,
): ControllerWorkflowConcurrencyData {
  const max = normalizeMaxConcurrentWorkflows(maxConcurrentWorkflows);
  return {
    maxConcurrentWorkflows: max,
    activeWorkflowCount: 0,
    queuedWorkflowCount: 0,
    slotsAvailable: max,
    queue: [],
  };
}

function toIso(value: unknown, fallback = new Date().toISOString()): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? fallback : value.toISOString();
  }
  if (typeof value === 'string') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
  }
  return fallback;
}

function validIds(ids: string[]): string[] {
  return [...new Set(ids.filter((id) => typeof id === 'string' && mongoose.isValidObjectId(id)))];
}

/**
 * 请求域只读并发概览装配（在调用方请求 ALS 工作区上下文内执行，受 workspace/tenant 可见性插件裁剪）。
 */
export async function loadWorkflowConcurrencyForControllers(
  controllerIds: string[],
  options: {
    userId?: string;
    controllers?: Map<string, Record<string, unknown>>;
  } = {},
): Promise<Map<string, ControllerWorkflowConcurrencyData>> {
  const ids = validIds(controllerIds);
  const result = new Map<string, ControllerWorkflowConcurrencyData>();
  if (ids.length === 0) return result;

  let controllerMap = options.controllers;
  if (!controllerMap && options.userId) {
    controllerMap = await controllerService.findByIds(ids, options.userId);
  }

  const activeRows = (await (WorkflowInstance as any)
    .find({
      controllerId: { $in: ids },
      concurrencySlotHeld: true,
      deletedAt: null,
    })
    .select('controllerId')
    .lean()) as Array<{ controllerId: unknown }>;
  const activeByController = new Map<string, number>();
  for (const row of activeRows) {
    const id = String(row.controllerId);
    activeByController.set(id, (activeByController.get(id) ?? 0) + 1);
  }

  const claimRows = (await (WorkflowInstance as any)
    .find({
      controllerId: { $in: ids },
      concurrencySlotHeld: { $ne: true },
      queueClaimedAt: { $ne: null },
      deletedAt: null,
    })
    .select('controllerId')
    .lean()) as Array<{ controllerId: unknown }>;
  const claimsByController = new Map<string, number>();
  for (const row of claimRows) {
    const id = String(row.controllerId);
    claimsByController.set(id, (claimsByController.get(id) ?? 0) + 1);
  }

  const waitingRows = (await (WorkflowInstance as any)
    .find({
      queueControllerId: { $in: ids },
      queueSeq: { $type: 'number' },
      queueClaimedAt: null,
      concurrencySlotHeld: { $ne: true },
      deletedAt: null,
    })
    .sort({ queueSeq: 1 })
    .select('_id name queueControllerId queueSeq queueQueuedAt queueClaimedAt concurrencySlotHeld')
    .lean()) as Array<Record<string, unknown>>;

  const queueByController = new Map<string, ControllerWorkflowQueueEntryData[]>();
  for (const row of waitingRows) {
    if (!isWaitingQueueItem(row as never)) continue;
    const controllerId = String(row.queueControllerId);
    const list = queueByController.get(controllerId) ?? [];
    list.push({
      workflowInstanceId: String(row._id),
      workflowInstanceName: typeof row.name === 'string' ? row.name : '',
      queuedAt: toIso(row.queueQueuedAt),
      position: list.length + 1,
    });
    queueByController.set(controllerId, list);
  }

  for (const id of ids) {
    const controller = controllerMap?.get(id);
    const maxConcurrentWorkflows = normalizeMaxConcurrentWorkflows(
      controller?.maxConcurrentWorkflows ?? controller?.maxConcurrentWorkflows,
    );
    const activeWorkflowCount = activeByController.get(id) ?? 0;
    const claims = claimsByController.get(id) ?? 0;
    const queue = queueByController.get(id) ?? [];
    result.set(id, {
      maxConcurrentWorkflows,
      activeWorkflowCount,
      queuedWorkflowCount: queue.length,
      slotsAvailable: computeSlotsAvailable(maxConcurrentWorkflows, activeWorkflowCount, claims),
      queue,
    });
  }
  return result;
}

/**
 * 批量计算实例的队列排位（1-based）：查询涉及控制器的有效等待队列并按 queueSeq 排序。
 * 返回 Map 同时包含 `${controllerId}:${instanceId}` 与 `instanceId` 两种键，方便 loader/调用方使用。
 */
export async function loadQueuePositionsByInstance(
  keys: Array<{ controllerId: string; instanceId: string }>,
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const controllerIds = validIds(keys.map((key) => key.controllerId));
  if (controllerIds.length === 0) return result;
  const waitingRows = (await (WorkflowInstance as any)
    .find({
      queueControllerId: { $in: controllerIds },
      queueSeq: { $type: 'number' },
      queueClaimedAt: null,
      concurrencySlotHeld: { $ne: true },
      deletedAt: null,
    })
    .sort({ queueSeq: 1 })
    .select('_id queueControllerId queueSeq queueQueuedAt queueClaimedAt concurrencySlotHeld')
    .lean()) as Array<Record<string, unknown>>;
  const positionsByController = new Map<string, Map<string, number>>();
  for (const row of waitingRows) {
    if (!isWaitingQueueItem(row as never)) continue;
    const controllerId = String(row.queueControllerId);
    const perController = positionsByController.get(controllerId) ?? new Map<string, number>();
    const position = perController.size + 1;
    const instanceId = String(row._id);
    perController.set(instanceId, position);
    result.set(`${controllerId}:${instanceId}`, position);
    result.set(instanceId, position);
    positionsByController.set(controllerId, perController);
  }
  for (const key of keys) {
    const position = positionsByController.get(key.controllerId)?.get(key.instanceId);
    if (position !== undefined) {
      result.set(`${key.controllerId}:${key.instanceId}`, position);
      result.set(key.instanceId, position);
    }
  }
  return result;
}
