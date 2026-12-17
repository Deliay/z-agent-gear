import mongoose from 'mongoose';

/**
 * 工作目录数据层兼容（anti-corruption layer）：
 * 新集合 `workingdirectories` 优先，miss 回退旧集合 `controllerworkspaces`；
 * 受影响的业务集合按字段名映射提供读写 helper。所有旧集合/旧字段名字符串仅集中于此。
 */
export const WORKING_DIRECTORY_COLLECTION = 'workingdirectories';
export const LEGACY_WORKING_DIRECTORY_COLLECTION = 'controllerworkspaces';

export function legacyCollection(name = LEGACY_WORKING_DIRECTORY_COLLECTION) {
  return mongoose.connection.collection(name);
}

export function workingDirectoryCollection() {
  return mongoose.connection.collection(WORKING_DIRECTORY_COLLECTION);
}

/** 读取：canonical 新字段优先，缺失/为空回退旧字段。 */
export function pickWorkingDirectoryId(
  doc: Record<string, unknown> | null | undefined,
  legacyField: string,
): unknown {
  if (!doc) return null;
  const canonical = doc.workingDirectoryId;
  if (canonical !== undefined && canonical !== null && canonical !== '') return canonical;
  return doc[legacyField] ?? null;
}

/** 写入：同时写 canonical 新字段与旧字段（同值）。 */
export function workingDirectoryFieldWriteSet(
  value: unknown,
  legacyField: string,
): Record<string, unknown> {
  return { workingDirectoryId: value, [legacyField]: value };
}

/** 查询过滤：新字段匹配或（新字段缺失/为空且旧字段匹配），兼容历史旧行与双写行。 */
export function workingDirectoryFieldFilter(
  value: unknown,
  legacyField: string,
): Record<string, unknown> {
  return {
    $or: [
      { workingDirectoryId: value },
      { $and: [{ $or: [{ workingDirectoryId: { $exists: false } }, { workingDirectoryId: null }] }, { [legacyField]: value }] },
    ],
  };
}


/** 单字段“缺失或为空”过滤（兼容旧数据 fallback）。 */
export function workingDirectoryFieldMissingFilter(
  field = 'workingDirectoryId',
): Record<string, unknown> {
  return { $or: [{ [field]: { $exists: false } }, { [field]: null }] };
}

/** 仅旧字段匹配：canonical 缺失/为空且 legacy 字段匹配。 */
export function legacyWorkingDirectoryFieldFilter(
  value: unknown,
  legacyField: string,
): Record<string, unknown> {
  return {
    $and: [workingDirectoryFieldMissingFilter(), { [legacyField]: value }],
  };
}

/** canonical 与旧字段均缺失/为空（CAS 仅空时回填、按 cwd 回退匹配等场景）。 */
export function workingDirectoryBothMissingFilter(
  legacyField: string,
): Record<string, unknown> {
  return {
    $and: [
      workingDirectoryFieldMissingFilter('workingDirectoryId'),
      workingDirectoryFieldMissingFilter(legacyField),
    ],
  };
}

/** 至少存在一方工作目录引用：canonical 非空，或 canonical 缺失/为空且旧字段非空。 */
export function workingDirectoryPresentFilter(
  legacyField = 'workspaceId',
): Record<string, unknown> {
  return {
    $or: [
      { workingDirectoryId: { $ne: null } },
      {
        $and: [
          workingDirectoryFieldMissingFilter('workingDirectoryId'),
          { [legacyField]: { $ne: null } },
        ],
      },
    ],
  };
}
/** 旧集合按任意查询取单行（兼容历史数据读取回退）。 */
export async function legacyFindOneWorkingDirectory(
  query: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  try {
    if (mongoose.connection.readyState !== 1) return null;
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(query)) {
      if (key === '_id' || key === 'controllerId' || key === 'userId') {
        if (typeof value === 'string' && mongoose.isValidObjectId(value)) {
          normalized[key] = new mongoose.Types.ObjectId(value);
          continue;
        }
      }
      normalized[key] = value;
    }
    return (await legacyCollection().findOne(normalized as never)) as Record<string, unknown> | null;
  } catch {
    return null;
  }
}

/** 批量查询旧集合（兼容历史数据列举）。 */
export async function legacyFindWorkingDirectories(
  filter: Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
  try {
    if (mongoose.connection.readyState !== 1) return [];
    return (await legacyCollection()
      .find(normalizeObjectIdQuery(filter) as never)
      .toArray()) as unknown as Record<string, unknown>[];
  } catch {
    return [];
  }
}

/** 同时删除新旧集合同 _id 的工作目录行（供云容器创建回滚等场景使用）。 */
export async function deleteWorkingDirectoryRows(id: unknown): Promise<void> {
  if (mongoose.connection.readyState !== 1) return;
  const filter = { _id: id } as never;
  await Promise.allSettled([
    workingDirectoryCollection().deleteOne(filter),
    legacyCollection().deleteOne(filter),
  ]);
}

/** 将旧集合文档镜像到新集合（保留 _id；已存在不覆盖）。 */
export async function mirrorLegacyWorkingDirectoryToCanonical(
  doc: Record<string, unknown>,
): Promise<void> {
  if (mongoose.connection.readyState !== 1) return;
  const { _id, ...rest } = doc;
  await workingDirectoryCollection().updateOne(
    { _id } as never,
    { $setOnInsert: rest },
    { upsert: true },
  );
}

/** 将新集合/内存文档镜像到旧集合（保留 _id；已存在不覆盖）。 */
export async function mirrorWorkingDirectoryToLegacy(
  doc: Record<string, unknown>,
): Promise<void> {
  if (mongoose.connection.readyState !== 1) return;
  const { _id, ...rest } = doc;
  await legacyCollection().updateOne(
    { _id } as never,
    { $setOnInsert: { ...rest, _legacyMirror: true } },
    { upsert: true },
  );
}

/** 归一化查询中可转 ObjectId 的字符串字段（_id/controllerId/userId/tenantId 等）。 */
export function normalizeObjectIdQuery(filter: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(filter)) {
    if (key === '_id' || key === 'controllerId' || key === 'userId' || key === 'tenantId') {
      if (typeof value === 'string' && mongoose.isValidObjectId(value)) {
        out[key] = new mongoose.Types.ObjectId(value);
        continue;
      }
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        typeof (value as { equals?: unknown }).equals !== 'function'
      ) {
        const rec = value as Record<string, unknown>;
        const next: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(rec)) {
          if (k === '$in' || k === '$nin' || k === '$eq') {
            next[k] = Array.isArray(v)
              ? v.map((item) =>
                  typeof item === 'string' && mongoose.isValidObjectId(item)
                    ? new mongoose.Types.ObjectId(item)
                    : item,
                )
              : typeof v === 'string' && mongoose.isValidObjectId(v)
                ? new mongoose.Types.ObjectId(v)
                : v;
          } else if (typeof v === 'string' && mongoose.isValidObjectId(v)) {
            next[k] = new mongoose.Types.ObjectId(v);
          } else {
            next[k] = v;
          }
        }
        out[key] = next;
        continue;
      }
    }
    out[key] = value;
  }
  return out;
}
