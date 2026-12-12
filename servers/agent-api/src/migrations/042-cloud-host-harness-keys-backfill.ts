import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';

const log = logger.child({ component: 'migration/042-cloud-host-harness-keys-backfill' });

export const name = '042-cloud-host-harness-keys-backfill';

type Collection = ReturnType<typeof mongoose.connection.collection>;

/** 历史 uppercase HarnessType → 小写 harnessKey（与 admin-api 迁移 026 同源）。 */
export const HARNESS_TYPE_TO_KEY: Record<string, string> = {
  OPENCODE: 'opencode',
  KIMI_CODE: 'kimi_code',
  DEEPSEEK_HARNESS: 'deepseek_harness',
};

/**
 * 042-cloud-host-harness-keys-backfill：回填 `cloudhosts.harnessKeys`（幂等、追加式）。
 *
 * - 仅处理 `harnessKeys` 缺失/为空且 deprecated `harnessTypes` 非空的行；
 * - 由 uppercase `harnessTypes` 反推小写 key，去重保序；
 * - 已有非空 `harnessKeys` 不覆盖；`deletedAt` 行同样回填（留档可读）；
 * - 不改 `harnessTypes`，旧读取方仍可用。
 */
export async function run(): Promise<void> {
  const hosts = mongoose.connection.collection('cloudhosts') as Collection;
  const cursor = hosts.find({
    $and: [
      {
        $or: [
          { harnessKeys: { $exists: false } },
          { harnessKeys: null },
          { harnessKeys: { $size: 0 } },
        ],
      },
      { harnessTypes: { $exists: true, $ne: [] } },
    ],
  });

  let scanned = 0;
  let modified = 0;
  for await (const doc of cursor) {
    scanned += 1;
    const legacy = Array.isArray(doc.harnessTypes) ? (doc.harnessTypes as unknown[]).map(String) : [];
    const keys: string[] = [];
    for (const type of legacy) {
      const key = HARNESS_TYPE_TO_KEY[type];
      if (key && !keys.includes(key)) keys.push(key);
    }
    if (keys.length === 0) continue;
    const result = await hosts.updateOne(
      {
        _id: doc._id,
        $and: [
          {
            $or: [
              { harnessKeys: { $exists: false } },
              { harnessKeys: null },
              { harnessKeys: { $size: 0 } },
            ],
          },
        ],
      },
      { $set: { harnessKeys: keys } },
    );
    modified += result.modifiedCount;
  }

  log.info({ scanned, modified }, 'migration completed');
}
