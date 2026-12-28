// 与 servers/admin-api/src/models/harness-config.ts 同步演进（本文件为只读镜像）
import mongoose from 'mongoose';

/**
 * Harness 平台配置只读镜像（集合 `harnessconfigs`，唯一写方为 admin-api）。
 *
 * - 主键口径 `harnessKey`（小写 slug），索引 `uniq_harness_config_key` 由 admin-api
 *   迁移 `026-cloud-workload-harness-registry` 创建（本服务不重复建，`autoIndex=false` 纪律同
 *   authproviders 镜像）；
 * - `harnessType` 为 deprecated 冗余列（仅内置 key 回写），历史行保留；
 * - agent-api 仅在工作流返工/复工恢复原始会话时读取压缩指令。
 */
const harnessConfigSchema = new mongoose.Schema(
  {
    harnessKey: { type: String, required: true, trim: true },
    harnessType: { type: String, default: null },
    // 原始上下文压缩指令（trim 后 1~64、以 / 开头；默认 /compact）
    compactCommand: { type: String, required: true, trim: true },
    tuiAttachCommand: { type: [String], default: [] },
  },
  { collection: 'harnessconfigs', timestamps: true, autoIndex: false },
);

harnessConfigSchema.index({ harnessKey: 1 }, { unique: true, name: 'uniq_harness_config_key' });

export const HarnessConfig = mongoose.model('HarnessConfig', harnessConfigSchema);
export type IHarnessConfig = mongoose.InferSchemaType<typeof harnessConfigSchema>;
