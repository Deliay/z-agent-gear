import mongoose from 'mongoose';

/**
 * `cloudworkloads` 只读模型（写方为 admin-api）。
 * agent-api 仅按 presetKey/harnessType 读取 harness 预制项构造 workloadPlan。
 */
const cloudWorkloadSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    presetKey: { type: String, default: null },
    workloadKind: { type: String, default: 'standard' },
    // 历史列（deprecated）；新读取路径以 harnessKey 为准，缺失时回退 harnessType
    harnessType: { type: String, default: null },
    // Harness 标识（小写 slug，同时是 ACP server type）
    harnessKey: { type: String, default: null },
    // 容器基础镜像标识与 OCI 地址（仅 workloadKind='container'）
    containerKey: { type: String, default: null },
    containerImage: { type: String, default: null },
    displayName: { type: String, default: null },
    acpCommand: { type: String, default: null },
    acpArgs: { type: [String], default: [] },
    probeCommand: { type: String, default: null },
    protocolMode: { type: String, enum: ['ACP', 'PTY_CLI'], default: 'ACP' },
    ptyCliCommand: { type: [String], default: [] },
    hookEnvName: { type: String, default: null },
    // 可见性（public/hidden）+ 可见租户名单；存量缺省按 public
    visibility: { type: String, default: 'public' },
    visibleTenantIds: { type: [String], default: [] },
    initScript: { type: String, default: null },
    postScript: { type: String, default: null },
    paramSchema: { type: [mongoose.Schema.Types.Mixed], default: [] },
    dependsOnWorkloadIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    isPreset: { type: Boolean, default: false },
  },
  { collection: 'cloudworkloads', strict: false },
);

export const CloudWorkload = mongoose.model('CloudWorkload', cloudWorkloadSchema);
