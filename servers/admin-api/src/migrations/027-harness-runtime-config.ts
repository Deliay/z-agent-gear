import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';

const log = logger.child({ component: 'migration/027-harness-runtime-config' });

export const name = '027-harness-runtime-config';

type Collection = ReturnType<typeof mongoose.connection.collection>;

/** 幂等补齐 Harness 运行形态与接管命令字段（不覆盖已有合法值）。 */
export async function run(): Promise<void> {
  const workloads = mongoose.connection.collection('cloudworkloads') as Collection;
  const configs = mongoose.connection.collection('harnessconfigs') as Collection;

  let matched = 0;
  let modified = 0;

  const harnessRows = await workloads.find({ workloadKind: 'harness' }).toArray();
  matched += harnessRows.length;
  for (const row of harnessRows) {
    const patch: Record<string, unknown> = {};
    if (row.isPreset === true) {
      if (row.protocolMode !== 'ACP') patch.protocolMode = 'ACP';
    } else if (row.protocolMode !== 'ACP' && row.protocolMode !== 'PTY_CLI') {
      patch.protocolMode = 'ACP';
    }
    if (!Array.isArray(row.ptyCliCommand)) patch.ptyCliCommand = [];
    if (row.hookEnvName === undefined) patch.hookEnvName = null;
    if (Object.keys(patch).length === 0) continue;
    const result = await workloads.updateOne({ _id: row._id }, { $set: patch });
    modified += result.modifiedCount;
  }

  const configRows = await configs.find({}).toArray();
  matched += configRows.length;
  for (const row of configRows) {
    if (Array.isArray(row.tuiAttachCommand)) continue;
    const result = await configs.updateOne(
      { _id: row._id },
      { $set: { tuiAttachCommand: [] } },
    );
    modified += result.modifiedCount;
  }

  // 缺失 protocolMode 的 harness 行补齐（含后续查找的 null/缺失）
  const patchMissing = await workloads.updateMany(
    {
      workloadKind: 'harness',
      $or: [{ protocolMode: { $exists: false } }, { protocolMode: null }],
    },
    { $set: { protocolMode: 'ACP' } },
  );
  modified += patchMissing.modifiedCount;
  const patchNullPty = await workloads.updateMany(
    {
      workloadKind: 'harness',
      $or: [{ ptyCliCommand: { $exists: false } }, { ptyCliCommand: null }],
    },
    { $set: { ptyCliCommand: [] } },
  );
  modified += patchNullPty.modifiedCount;
  const patchNullHook = await workloads.updateMany(
    {
      workloadKind: 'harness',
      $or: [{ hookEnvName: { $exists: false } }, { hookEnvName: null }],
    },
    { $set: { hookEnvName: null } },
  );
  modified += patchNullHook.modifiedCount;
  const patchNullTui = await configs.updateMany(
    {
      $or: [{ tuiAttachCommand: { $exists: false } }, { tuiAttachCommand: null }],
    },
    { $set: { tuiAttachCommand: [] } },
  );
  modified += patchNullTui.modifiedCount;

  log.info({ matched, modified }, 'harness runtime config migration completed');
}
