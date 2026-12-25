import { logger as rootLogger } from '../../observability/logger.js';
import { withSpan } from '../../observability/trace.js';
import { Session } from '../../models/session.js';
import { SessionInteraction } from '../../models/session-interaction.js';
import { SessionReview } from '../../models/session-review.js';
import { Controller } from '../../models/controller.js';
import { WorkgroupMember } from '../../models/workgroup-member.js';
import { actorFilter, getWorkspaceContext, userOwnedFilter } from '../workspace-context.js';
import { workflowInstanceService } from '../workflow/instance.js';
import { resolveInstanceUnavailableReason } from '../workflow/unavailable.js';
import { listActiveGroupsForInbox } from '../workgroup/summary.js';
import {
  loadMemberRuntime,
  MEMBER_RUNTIME_MAX_IDLE_ACTIONS,
} from '../workgroup/member-runtime.js';
import { getMcpReviewTimeoutMs } from '../session-review-service.js';
import {
  elicitationKey,
  permissionKey,
  reviewKey,
  workflowHumanNodeKey,
  workgroupStalledKey,
} from './keys.js';
import {
  sanitizeElicitationPayload,
  sanitizePermissionPayload,
  sanitizeReviewPayload,
} from './sanitize.js';
import { compareNeedsYouItems } from './sort.js';
import {
  NEEDS_YOU_SOURCE_TIMEOUT_MS,
  type NeedsYouInbox,
  type NeedsYouItem,
  type NeedsYouKind,
} from './types.js';

const log = rootLogger.child({ component: 'needs-you-inbox' });

type Row = Record<string, unknown>;

interface SourceOutput {
  items: NeedsYouItem[];
  count: number;
}

export interface NeedsYouInboxServiceOptions {
  sourceTimeoutMs?: number;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('source timeout')), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  return null;
}

function toIso(value: unknown): string | null {
  return toDate(value)?.toISOString() ?? null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function uniqueObjectIds(values: unknown[]): Row['_id'][] {
  const seen = new Set<string>();
  const result: unknown[] = [];
  for (const value of values) {
    if (value === null || value === undefined) continue;
    const key = String(value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result as Row['_id'][];
}

const WORKFLOW_ACTIVE_HUMAN_STATUSES = new Set(['READY', 'RUNNING', 'REWORK']);

/**
 * Needs You 聚合收件箱（5 类只读派生项；不新增持久化事实源）。
 * 各来源复用既有可见性口径，单源失败/超时降级 partial，单条畸形数据跳过不拖垮整表。
 */
export class NeedsYouInboxService {
  private readonly sourceTimeoutMs: number;

  constructor(options: NeedsYouInboxServiceOptions = {}) {
    this.sourceTimeoutMs = options.sourceTimeoutMs ?? NEEDS_YOU_SOURCE_TIMEOUT_MS;
  }

  async list(userId: string, limit: number): Promise<NeedsYouInbox> {
    return this.load(userId, limit, false);
  }

  async count(userId: string): Promise<number> {
    const result = await this.load(userId, 1, true);
    return result.totalCount;
  }

  private async loadSessionTitles(
    userId: string,
    sessionIds: unknown[],
  ): Promise<Map<string, string>> {
    const ids = uniqueObjectIds(sessionIds);
    if (ids.length === 0) return new Map();
    const sessions = (await Session.find({
      _id: { $in: ids },
      ...actorFilter(userId),
    })
      .select('_id title')
      .lean()) as unknown as Array<{ _id: unknown; title?: string }>;
    const map = new Map<string, string>();
    for (const session of sessions) {
      map.set(String(session._id), typeof session.title === 'string' ? session.title : '');
    }
    return map;
  }

  private async loadInteractions(
    userId: string,
    now: Date,
    countOnly: boolean,
  ): Promise<SourceOutput> {
    const ws = getWorkspaceContext();
    const filter: Record<string, unknown> = {
      userId,
      ...(ws ? { tenantId: ws.tenantId } : {}),
      status: 'PENDING',
      expiresAt: { $gt: now },
      kind: { $in: ['PERMISSION', 'ELICITATION'] },
    };
    const fields = countOnly
      ? '_id sessionId expiresAt status'
      : '_id interactionId kind mode message requestedSchema url toolCall options expiresAt createdAt sessionId';
    const docs = (await SessionInteraction.find(filter)
      .select(fields)
      .sort({ createdAt: 1, _id: 1 })
      .lean()) as unknown as Row[];
    if (docs.length === 0) return { items: [], count: 0 };

    const sessions = await this.loadSessionTitles(
      userId,
      docs.map((doc) => doc.sessionId),
    );
    const visible = docs.filter((doc) => sessions.has(String(doc.sessionId ?? '')));
    if (countOnly) return { items: [], count: visible.length };

    const items: NeedsYouItem[] = [];
    for (const doc of visible) {
      try {
        const interactionId = nonEmptyString(doc.interactionId);
        const sessionId = nonEmptyString(String(doc.sessionId ?? ''));
        const kind = doc.kind === 'PERMISSION' || doc.kind === 'ELICITATION' ? doc.kind : null;
        const expiresAt = toIso(doc.expiresAt);
        const createdAt = toIso(doc.createdAt);
        if (!interactionId || !sessionId || !kind || !expiresAt || !createdAt) {
          log.warn({ kind: 'interaction', userId, reason: 'missing_required_fields' }, 'needs-you item skipped');
          continue;
        }
        const sessionTitle = sessions.get(sessionId) || null;
        const route = `/sessions/${sessionId}#interaction-${interactionId}`;
        if (kind === 'PERMISSION') {
          const payload = {
            requestId: interactionId,
            ...sanitizePermissionPayload({ ...doc, requestId: interactionId }),
          };
          items.push({
            key: permissionKey(interactionId),
            kind: 'PERMISSION',
            sourceId: String(doc._id),
            title: payload.toolCall?.title
              ? `权限审批：${payload.toolCall.title}`
              : '权限审批请求',
            subtitle: sessionTitle ?? payload.toolCall?.kind ?? null,
            route,
            createdAt,
            expiresAt,
            sessionId,
            permission: payload,
            elicitation: null,
            review: null,
            workflowHumanNode: null,
            workgroupStalled: null,
          });
        } else {
          const payload = {
            requestId: interactionId,
            ...sanitizeElicitationPayload({ ...doc, requestId: interactionId }),
          };
          items.push({
            key: elicitationKey(interactionId),
            kind: 'ELICITATION',
            sourceId: String(doc._id),
            title: sessionTitle ? `会话「${sessionTitle}」请求输入` : 'Agent 请求输入',
            subtitle: payload.message ?? sessionTitle ?? null,
            route,
            createdAt,
            expiresAt,
            sessionId,
            permission: null,
            elicitation: payload,
            review: null,
            workflowHumanNode: null,
            workgroupStalled: null,
          });
        }
      } catch (err) {
        log.warn({ err, kind: 'interaction', userId }, 'needs-you item skipped due to malformed data');
      }
    }
    return { items, count: items.length };
  }

  private async loadReviews(userId: string, now: Date, countOnly: boolean): Promise<SourceOutput> {
    const timeoutMs = getMcpReviewTimeoutMs();
    const cutoff = new Date(now.getTime() - timeoutMs);
    const filter: Record<string, unknown> = {
      ...userOwnedFilter(userId),
      status: 'PENDING',
      createdAt: { $gt: cutoff },
    };
    const fields = countOnly
      ? '_id sessionId createdAt'
      : '_id sessionId files summary createdAt status tenantId userId';
    const docs = (await SessionReview.find(filter)
      .select(fields)
      .sort({ createdAt: 1, _id: 1 })
      .lean()) as unknown as Row[];
    if (docs.length === 0) return { items: [], count: 0 };

    const sessions = await this.loadSessionTitles(
      userId,
      docs.map((doc) => doc.sessionId),
    );
    const visible = docs.filter((doc) => sessions.has(String(doc.sessionId ?? '')));
    if (countOnly) return { items: [], count: visible.length };

    const items: NeedsYouItem[] = [];
    for (const doc of visible) {
      try {
        const reviewId = nonEmptyString(String(doc._id ?? ''));
        const sessionId = nonEmptyString(String(doc.sessionId ?? ''));
        const createdAtDate = toDate(doc.createdAt);
        if (!reviewId || !sessionId || !createdAtDate) {
          log.warn({ kind: 'review', userId, reason: 'missing_required_fields' }, 'needs-you item skipped');
          continue;
        }
        const createdAt = createdAtDate.toISOString();
        const expiresAt = new Date(createdAtDate.getTime() + timeoutMs).toISOString();
        const sessionTitle = sessions.get(sessionId) || null;
        const payload = {
          reviewId,
          ...sanitizeReviewPayload({ ...doc, reviewId }),
        };
        items.push({
          key: reviewKey(reviewId),
          kind: 'SESSION_REVIEW',
          sourceId: String(doc._id),
          title: sessionTitle ? `评审请求：${sessionTitle}` : '会话评审请求',
          subtitle: payload.summary ?? `${payload.files.length} 个文件`,
          route: `/sessions/${sessionId}?review=${reviewId}`,
          createdAt,
          expiresAt,
          sessionId,
          permission: null,
          elicitation: null,
          review: payload,
          workflowHumanNode: null,
          workgroupStalled: null,
        });
      } catch (err) {
        log.warn({ err, kind: 'review', userId }, 'needs-you item skipped due to malformed data');
      }
    }
    return { items, count: items.length };
  }

  private async loadWorkflowHumanNodes(
    userId: string,
    countOnly: boolean,
  ): Promise<SourceOutput> {
    const instances = (await workflowInstanceService.listLight(userId, {
      archived: false,
    })) as Row[];
    interface NodeEntry {
      instance: Row;
      node: Row;
      instanceId: string;
      nodeId: string;
      instanceName: string;
      nodeName: string;
      nodeStatus: 'READY' | 'RUNNING' | 'REWORK';
    }
    const entries: NodeEntry[] = [];
    for (const instance of instances) {
      if (instance.finishedAt !== null && instance.finishedAt !== undefined) continue;
      const instanceId = nonEmptyString(String(instance._id ?? instance.id ?? ''));
      const instanceName = nonEmptyString(instance.name);
      if (!instanceId || !instanceName) continue;
      const nodes = Array.isArray(instance.nodes) ? (instance.nodes as Row[]) : [];
      for (const node of nodes) {
        if (node.type !== 'HUMAN') continue;
        const nodeStatus = node.status as NodeEntry['nodeStatus'];
        if (!WORKFLOW_ACTIVE_HUMAN_STATUSES.has(String(nodeStatus))) continue;
        const nodeId = nonEmptyString(node.nodeId);
        const nodeName = nonEmptyString(node.name);
        const nodeCreatedAt = toDate(node.startedAt ?? node.createdAt);
        if (!nodeId || !nodeName || !nodeCreatedAt) {
          log.warn({ kind: 'workflow', userId, reason: 'missing_required_fields' }, 'needs-you item skipped');
          continue;
        }
        entries.push({
          instance,
          node,
          instanceId,
          nodeId,
          instanceName,
          nodeName,
          nodeStatus,
        });
      }
    }
    if (entries.length === 0) return { items: [], count: 0 };
    if (countOnly) return { items: [], count: entries.length };

    const controllerIds = uniqueObjectIds(entries.map((entry) => entry.instance.controllerId));
    const controllers = controllerIds.length
      ? ((await Controller.find({ _id: { $in: controllerIds } })
          .select('status')
          .lean()) as unknown as Array<{ _id: unknown; status?: string | null }>)
      : [];
    const controllerStatus = new Map<string, string | null>();
    for (const controller of controllers) {
      controllerStatus.set(String(controller._id), controller.status ?? null);
    }

    const items: NeedsYouItem[] = [];
    for (const entry of entries) {
      try {
        const controllerId = entry.instance.controllerId
          ? String(entry.instance.controllerId)
          : '';
        const unavailableReason = await resolveInstanceUnavailableReason(entry.instance, async (id) =>
          controllerStatus.has(id) ? { status: controllerStatus.get(id) } : null,
        );
        const dependsOn = Array.isArray(entry.node.dependsOn)
          ? (entry.node.dependsOn as unknown[])
          : [];
        const createdAt = toIso(entry.node.startedAt ?? entry.node.createdAt)!;
        const sessionId = entry.node.sessionId ? String(entry.node.sessionId) : null;
        items.push({
          key: workflowHumanNodeKey(entry.instanceId, entry.nodeId),
          kind: 'WORKFLOW_HUMAN_NODE',
          sourceId: entry.nodeId,
          title: entry.instanceName,
          subtitle: `${entry.nodeName} · ${entry.nodeStatus}`,
          route: `/workflows/${entry.instanceId}`,
          createdAt,
          expiresAt: null,
          sessionId,
          permission: null,
          elicitation: null,
          review: null,
          workflowHumanNode: {
            instanceId: entry.instanceId,
            nodeId: entry.nodeId,
            instanceName: entry.instanceName,
            nodeName: entry.nodeName,
            nodeDescription: optionalString(entry.node.description),
            nodeStatus: entry.nodeStatus,
            canReject: dependsOn.length > 0,
            unavailableReason,
          },
          workgroupStalled: null,
        });
        void controllerId;
      } catch (err) {
        log.warn({ err, kind: 'workflow', userId }, 'needs-you item skipped due to malformed data');
      }
    }
    return { items, count: items.length };
  }

  private async loadWorkgroupStalled(
    userId: string,
    countOnly: boolean,
  ): Promise<SourceOutput> {
    const groups = await listActiveGroupsForInbox(userId);
    if (groups.length === 0) return { items: [], count: 0 };
    const groupById = new Map(groups.map((group) => [group.id, group]));
    const workgroupIds = groups.map((group) => group.id);
    const ws = getWorkspaceContext();
    const filter: Record<string, unknown> = {
      workgroupId: { $in: workgroupIds },
      kind: { $ne: 'HUMAN' },
      state: 'ACTIVE',
      idleActionCount: { $gte: MEMBER_RUNTIME_MAX_IDLE_ACTIONS },
      ...(ws ? { tenantId: ws.tenantId } : {}),
    };
    const fields = countOnly
      ? '_id workgroupId slug sessionId idleActionAt'
      : '_id workgroupId slug subject statusSubject statusDescription sessionId idleActionCount idleActionAt';
    const members = (await WorkgroupMember.find(filter)
      .select(fields)
      .sort({ createdAt: 1, _id: 1 })
      .lean()) as unknown as Row[];
    if (members.length === 0) return { items: [], count: 0 };

    const sessionIds = members
      .map((member) => (member.sessionId ? String(member.sessionId) : ''))
      .filter(Boolean);
    const runtime = await loadMemberRuntime(sessionIds);

    interface MemberEntry {
      member: Row;
      runtime: NonNullable<ReturnType<typeof runtime.get>>;
      workgroupId: string;
      workgroupName: string;
      memberSlug: string;
      idleActionAt: Date;
    }
    const entries: MemberEntry[] = [];
    for (const member of members) {
      const workgroupId = nonEmptyString(String(member.workgroupId ?? ''));
      const memberSlug = nonEmptyString(member.slug);
      const idleActionAt = toDate(member.idleActionAt);
      const group = workgroupId ? groupById.get(workgroupId) : undefined;
      if (!workgroupId || !group || !memberSlug || !idleActionAt) {
        log.warn({ kind: 'workgroup', userId, reason: 'missing_required_fields' }, 'needs-you item skipped');
        continue;
      }
      const sessionId = member.sessionId ? String(member.sessionId) : '';
      const memberRuntime = runtime.get(sessionId);
      if (!memberRuntime || memberRuntime.sessionStatus !== 'idling') continue;
      entries.push({
        member,
        runtime: memberRuntime,
        workgroupId,
        workgroupName: group.name,
        memberSlug,
        idleActionAt,
      });
    }
    if (entries.length === 0) return { items: [], count: 0 };
    if (countOnly) return { items: [], count: entries.length };

    const items: NeedsYouItem[] = [];
    for (const entry of entries) {
      try {
        const idleActionAt = entry.idleActionAt.toISOString();
        const memberSubject = optionalString(entry.member.subject);
        const statusDescription = optionalString(entry.member.statusDescription);
        const statusSubject = optionalString(entry.member.statusSubject);
        items.push({
          key: workgroupStalledKey(entry.workgroupId, entry.memberSlug),
          kind: 'WORKGROUP_STALLED',
          sourceId: String(entry.member._id),
          title: entry.workgroupName,
          subtitle:
            [memberSubject, statusDescription ?? statusSubject].filter(Boolean).join(' · ') || null,
          route: `/workgroups/${entry.workgroupId}`,
          createdAt: idleActionAt,
          expiresAt: null,
          sessionId: entry.member.sessionId ? String(entry.member.sessionId) : null,
          permission: null,
          elicitation: null,
          review: null,
          workflowHumanNode: null,
          workgroupStalled: {
            workgroupId: entry.workgroupId,
            workgroupName: entry.workgroupName,
            memberId: String(entry.member._id),
            memberSlug: entry.memberSlug,
            memberSubject,
            statusSubject,
            statusDescription,
            lastSessionActivityAt: entry.runtime.lastSessionActivityAt,
            idleActionAt,
          },
        });
      } catch (err) {
        log.warn({ err, kind: 'workgroup', userId }, 'needs-you item skipped due to malformed data');
      }
    }
    return { items, count: items.length };
  }

  private async load(userId: string, limit: number, countOnly: boolean): Promise<NeedsYouInbox> {
    const now = new Date();
    const ws = getWorkspaceContext();
    const workspaceId = ws?.id ?? null;
    const startedAt = Date.now();

    return withSpan(
      'needsyou.inbox',
      { userId, workspaceId, limit, countOnly },
      async (span) => {
        const sources: Array<{ name: string; run: () => Promise<SourceOutput> }> = [
          {
            name: 'INTERACTIONS',
            run: () => this.loadInteractions(userId, now, countOnly),
          },
          {
            name: 'SESSION_REVIEW',
            run: () => this.loadReviews(userId, now, countOnly),
          },
          {
            name: 'WORKFLOW_HUMAN_NODE',
            run: () => this.loadWorkflowHumanNodes(userId, countOnly),
          },
          {
            name: 'WORKGROUP_STALLED',
            run: () => this.loadWorkgroupStalled(userId, countOnly),
          },
        ];

        const settled = await Promise.allSettled(
          sources.map(async (source) => ({
            name: source.name,
            output: await withTimeout(source.run(), this.sourceTimeoutMs),
          })),
        );

        let partial = false;
        let totalCount = 0;
        const merged: NeedsYouItem[] = [];
        const branchCounts: Record<string, number> = {};

        for (let index = 0; index < settled.length; index += 1) {
          const outcome = settled[index]!;
          const sourceName = sources[index]!.name;
          if (outcome.status === 'rejected') {
            partial = true;
            branchCounts[sourceName] = 0;
            const reason = outcome.reason;
            log.warn(
              {
                err: reason instanceof Error ? reason : undefined,
                branch: sourceName,
                userId,
                workspaceId,
              },
              'needs-you source degraded',
            );
            continue;
          }
          const { output } = outcome.value;
          branchCounts[sourceName] = countOnly ? output.count : output.items.length;
          totalCount += output.count;
          merged.push(...output.items);
        }

        if (!countOnly) merged.sort(compareNeedsYouItems);
        const items = countOnly ? [] : merged.slice(0, Math.max(limit, 0));
        const truncated = totalCount > items.length;
        const durationMs = Date.now() - startedAt;

        span.setAttribute('partial', partial);
        span.setAttribute('totalCount', totalCount);
        span.setAttribute('truncated', truncated);
        span.setAttribute('branchCounts', JSON.stringify(branchCounts));
        span.setAttribute('durationMs', durationMs);
        log.info(
          {
            userId,
            workspaceId,
            totalCount,
            partial,
            truncated,
            branchCounts,
            durationMs,
            countOnly,
          },
          'needsyou.inbox completed',
        );

        return { items, totalCount, truncated, partial };
      },
    );
  }
}

export const needsYouInboxService = new NeedsYouInboxService();
