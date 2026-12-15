import { Workgroup, type WorkgroupStatus } from '../../models/workgroup.js';
import { WorkgroupMember, HUMAN_SLUG } from '../../models/workgroup-member.js';
import { WorkgroupMessage } from '../../models/workgroup-message.js';
import { actorFilter } from '../workspace-context.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { loadResourceUnreleasedForOwned } from '../resource-scope/read-model.js';

const logger = rootLogger.child({ component: 'workgroup-summary' });

/**
 * 工作组列表轻量读模型（侧边栏专用，提案 §5.4 / 计划 D16/D17/D28）。
 *
 * - **固定 3 次查询**：工作组列表 1 次 + 成员计数聚合 1 次 + 未读计数聚合 1 次；
 *   空列表短路为 1 次；
 * - 响应仅 6 字段，不含成员与消息明细（请求体不随数据量增长）；
 * - 未读判定与 `human-unread.ts` 逐字同口径（广播或定向含 `human`、排除自己发送、无已读记录）；
 * - 聚合条件**显式**带 `tenantId` 与已鉴权 `groupIds`（深度防御）；`tenantId`/`groupIds`
 *   保持 `.lean()` 返回的 `ObjectId` 实例，不转字符串（Mongoose `aggregate` 不做自动转型，D28）；
 * - 排序 `createdAt desc + _id asc`（与侧边栏既有展示一致，防轮询跳动）。
 */
export interface WorkgroupSummaryView {
  id: string;
  name: string;
  status: WorkgroupStatus;
  createdAt: string;
  unreadForHuman: number;
  memberCount: number;
  resourceUnreleased: boolean;
}

interface CountRow {
  _id: unknown;
  count: number;
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : '';
}

export async function listWorkgroupSummaries(
  userId: string,
  archived?: boolean,
): Promise<WorkgroupSummaryView[]> {
  const startedAt = Date.now();
  const groups = await Workgroup.find({
    ...actorFilter(userId),
    deletedAt: null,
    ...(archived === undefined ? {} : { status: archived ? 'ARCHIVED' : 'ACTIVE' }),
  })
    .sort({ createdAt: -1, _id: 1 })
    .select('_id name status tenantId createdAt resourceScopeId resourceScopeRelation')
    .lean();

  if (groups.length === 0) {
    logger.debug(
      { event: 'workgroup-summary-list', count: 0, queryCount: 1, durationMs: Date.now() - startedAt },
      'workgroup summaries listed',
    );
    return [];
  }

  // D28：保持 lean() 的 ObjectId 实例（aggregate 不自动做字符串→ObjectId 转型）
  const groupIds = groups.map((group) => group._id);
  const tenantIds = Array.from(
    new Map(groups.map((group) => [String(group.tenantId), group.tenantId])).values(),
  );

  const [memberCounts, unreadCounts] = await Promise.all([
    WorkgroupMember.aggregate<CountRow>([
      {
        $match: {
          tenantId: { $in: tenantIds },
          workgroupId: { $in: groupIds },
          kind: { $ne: 'HUMAN' },
        },
      },
      { $group: { _id: '$workgroupId', count: { $sum: 1 } } },
    ]),
    // 未读口径与 human-unread.ts 逐字对齐（单一来源注释指向该文件）
    WorkgroupMessage.aggregate<CountRow>([
      {
        $match: {
          tenantId: { $in: tenantIds },
          workgroupId: { $in: groupIds },
          senderSlug: { $ne: HUMAN_SLUG },
          $or: [{ receiverSlugs: HUMAN_SLUG }, { receiverSlugs: { $size: 0 } }],
        },
      },
      {
        $lookup: {
          from: 'workgroupmessagereads',
          let: { messageId: '$_id', tenantId: '$tenantId' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$messageId', '$$messageId'] },
                    { $eq: ['$memberSlug', HUMAN_SLUG] },
                    { $eq: ['$tenantId', '$$tenantId'] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'humanReads',
        },
      },
      { $match: { humanReads: { $size: 0 } } },
      { $group: { _id: '$workgroupId', count: { $sum: 1 } } },
    ]),
  ]);

  const memberCountByGroup = new Map(
    memberCounts.map((row) => [String(row._id), Number(row.count) || 0]),
  );
  const unreadByGroup = new Map(
    unreadCounts.map((row) => [String(row._id), Number(row.count) || 0]),
  );

  const rootRows = groups.map((group) => ({
    id: String(group._id),
    _id: group._id,
    resourceScopeId: (group as unknown as { resourceScopeId?: unknown }).resourceScopeId,
    resourceScopeRelation:
      (group as unknown as { resourceScopeRelation?: string | null }).resourceScopeRelation ?? null,
  }));
  let unreleasedByRoot = new Map<string, boolean>();
  try {
    unreleasedByRoot = await loadResourceUnreleasedForOwned('WORKGROUP', rootRows);
  } catch (err) {
    logger.warn({ err } , 'workgroup summary resourceUnreleased degraded');
  }

  const summaries = groups.map((group) => {
    const id = String(group._id);
    return {
      id,
      name: String(group.name),
      status: group.status as WorkgroupStatus,
      createdAt: iso(group.createdAt),
      unreadForHuman: unreadByGroup.get(id) ?? 0,
      memberCount: memberCountByGroup.get(id) ?? 0,
      resourceUnreleased: unreleasedByRoot.get(id) ?? false,
    };
  });

  logger.debug(
    {
      event: 'workgroup-summary-list',
      count: summaries.length,
      queryCount: 4,
      durationMs: Date.now() - startedAt,
    },
    'workgroup summaries listed',
  );
  return summaries;
}
