import mongoose from 'mongoose';
import { GraphQLError } from 'graphql';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { actorFilter } from '../workspace-context.js';

/** 实例列表默认页大小（契约 `first: Int = 20`） */
export const DEFAULT_WORKFLOW_INSTANCE_PAGE_SIZE = 20;
/** 实例列表单页上限（契约 1~100） */
export const MAX_WORKFLOW_INSTANCE_PAGE_SIZE = 100;

export const INVALID_CURSOR_MESSAGE = 'invalid cursor';
export const INVALID_PAGE_SIZE_MESSAGE = 'first must be between 1 and 100';

export interface InstanceCursor {
  createdAt: Date;
  id: string;
}

export interface WorkflowInstancePageOptions {
  workingDirectoryId?: string | null;
    /** @deprecated 兼容别名 */
    workspaceId?: string | null;
  controllerId?: string | null;
  archived?: boolean;
  first?: number | null;
  after?: string | null;
}

export interface WorkflowInstancePage {
  docs: Record<string, unknown>[];
  nextCursor: string | null;
  hasNextPage: boolean;
}

function badInput(message: string): GraphQLError {
  return new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });
}

/**
 * 游标编码：Base64URL(JSON `{c: ISO createdAt, i: _id}`)。
 * 游标只包含排序键，不携带身份信息；所有查询仍在当前请求的可见集内执行。
 */
export function encodeInstanceCursor(input: { createdAt: Date; id: string }): string {
  const payload = JSON.stringify({ c: input.createdAt.toISOString(), i: input.id });
  return Buffer.from(payload, 'utf8').toString('base64url');
}

/**
 * 游标解码：校验 Base64URL / JSON / 日期 / ObjectId，任何非法结构统一抛
 * `BAD_USER_INPUT: invalid cursor`，绝不静默回退为第一页或全量列表。
 */
export function decodeInstanceCursor(raw: string): InstanceCursor {
  try {
    if (typeof raw !== 'string' || raw.length === 0) throw new Error('empty cursor');
    // Base64URL 只允许 A-Z a-z 0-9 - _（无 padding）；先拦截明显非法字符
    if (!/^[A-Za-z0-9_-]+$/.test(raw)) throw new Error('not base64url');
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed: unknown = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object') throw new Error('not object');
    const { c, i } = parsed as { c?: unknown; i?: unknown };
    if (typeof c !== 'string' || typeof i !== 'string' || i.length === 0) {
      throw new Error('invalid structure');
    }
    const createdAt = new Date(c);
    if (Number.isNaN(createdAt.getTime())) throw new Error('invalid date');
    if (!mongoose.isValidObjectId(i)) throw new Error('invalid id');
    return { createdAt, id: i };
  } catch {
    throw badInput(INVALID_CURSOR_MESSAGE);
  }
}

/** 页大小归一：缺省 20；非整数 / <1 / >100 显式 BAD_USER_INPUT（不静默截断） */
export function normalizePageSize(first?: number | null): number {
  if (first === undefined || first === null) return DEFAULT_WORKFLOW_INSTANCE_PAGE_SIZE;
  if (
    typeof first !== 'number' ||
    !Number.isInteger(first) ||
    first < 1 ||
    first > MAX_WORKFLOW_INSTANCE_PAGE_SIZE
  ) {
    throw badInput(INVALID_PAGE_SIZE_MESSAGE);
  }
  return first;
}

/**
 * 实例列表游标分页单源实现：
 * - 过滤口径与 `workflowInstanceService.list` 一致（actorFilter + deletedAt + archivedAt + 可选筛选）；
 * - 排序 `createdAt DESC, _id DESC`，游标条件 `$or` 与排序键序一致；
 * - 多取一条判定 `hasNextPage`，`items.length <= first`；
 * - `nextCursor` 仅在还有下一页时返回，末页为 null。
 *
 * 不改变 `list()` 既有语义（homeOverview 继续使用完整列表）。
 */
export async function listWorkflowInstancePage(
  userId: string,
  options: WorkflowInstancePageOptions = {},
  projection: Record<string, 0 | 1> = {},
): Promise<WorkflowInstancePage> {
  const first = normalizePageSize(options.first);
  // 空串不是合法游标（契约：非法游标返回 invalid cursor），只有 undefined/null 视为未传
  const cursor =
    options.after !== undefined && options.after !== null
      ? decodeInstanceCursor(options.after)
      : null;

  const filter: Record<string, unknown> = {
    ...actorFilter(userId),
    deletedAt: null,
    // 归档 true 使用 $type:'date' 命中归档 partial 索引；等价于 archivedAt != null
    archivedAt: options.archived ? { $type: 'date' } : null,
  };
  const directoryId = options.workingDirectoryId ?? options.workspaceId;
  if (directoryId) {
    filter.$or = [
      { workingDirectoryId: directoryId },
      {
        $and: [
          { $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] },
          { workspaceId: directoryId },
        ],
      },
    ];
  }
  if (options.controllerId) filter.controllerId = options.controllerId;

  if (cursor) {
    const cursorOr = [
      { createdAt: { $lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, _id: { $lt: new mongoose.Types.ObjectId(cursor.id) } },
    ];
    const existingOr = filter.$or;
    if (existingOr) {
      delete filter.$or;
      filter.$and = [{ $or: existingOr }, { $or: cursorOr }];
    } else {
      filter.$or = cursorOr;
    }
  }

  const rows = (await WorkflowInstance.find(filter, projection)
    .sort({ createdAt: -1, _id: -1 })
    .limit(first + 1)
    .lean()) as unknown as Record<string, unknown>[];

  const hasNextPage = rows.length > first;
  const docs = hasNextPage ? rows.slice(0, first) : rows;
  const last = docs[docs.length - 1];
  const nextCursor =
    hasNextPage && last
      ? encodeInstanceCursor({
          createdAt: last.createdAt as Date,
          id: String(last._id),
        })
      : null;

  return { docs, nextCursor, hasNextPage };
}
