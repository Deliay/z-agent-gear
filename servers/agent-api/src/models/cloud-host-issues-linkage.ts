import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

/**
 * 云容器 GitHub Issues 联动配置（集合 `cloud_host_issues_linkages`）。
 *
 * 每条配置 = 一个已配置工作流 + 一个触发标签 + 一组仓库；
 * 同一控制器同一工作目录内标签名唯一（大小写不敏感，冗余 `labelNameLower` 参与唯一索引）；
 * 云容器行 `workingDirectoryId=null` 保持「同云容器内标签唯一」原语义。
 * 兼容窗口内不声明新唯一索引（避免 autoIndex 对 null 误冲突），仅保留旧唯一索引并由双写旧字段保护。
 */
const cloudHostIssuesLinkageSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', required: true },
    /** 本地控制器绑定的工作目录（本地必填；云容器为 null，继续走 CloudHost.workingDirectoryId 推导） */
    workingDirectoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'WorkingDirectory',
      default: null,
    },
    /** @deprecated 兼容窗口旧字段：双写同值 */
    controllerWorkspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ControllerWorkspace',
      default: null,
    },
    configuredWorkflowId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ConfiguredWorkflow',
      required: true,
    },
    /** 工作流名称快照（配置删除后仍可读） */
    configuredWorkflowName: { type: String, required: true },
    /** 触发标签（trim 后落库） */
    labelName: { type: String, required: true },
    /** 小写归一列（唯一索引与事件匹配口径） */
    labelNameLower: { type: String, required: true },
    repoFullNames: { type: [String], default: [] },
  },
  { collection: 'cloud_host_issues_linkages', timestamps: true },
);

// 同控制器同工作目录内标签同名唯一（大小写不敏感由 labelNameLower 承担）；
// 云容器行 controllerWorkspaceId=null 视为普通值，保持「同云容器内标签唯一」原语义（C5：
// 兼容窗口只保留旧唯一索引；新唯一索引延后至清理阶段 048 创建）。
cloudHostIssuesLinkageSchema.index(
  { controllerId: 1, controllerWorkspaceId: 1, labelNameLower: 1 },
  { unique: true, name: 'uniq_cloud_host_issues_linkage_workspace_label' },
);
cloudHostIssuesLinkageSchema.index({ userId: 1 });
// 事件入口按仓库反查候选配置
cloudHostIssuesLinkageSchema.index({ repoFullNames: 1 });

/** 写入前兜底归一：标签 trim + 小写列、仓库 trim/去重/去空。 */
cloudHostIssuesLinkageSchema.pre('validate', function preValidate(
  this: {
    labelName?: string;
    labelNameLower?: string;
    repoFullNames?: unknown[];
    workingDirectoryId?: mongoose.Types.ObjectId | null;
    controllerWorkspaceId?: mongoose.Types.ObjectId | null;
  },
) {
  if (this.workingDirectoryId && !this.controllerWorkspaceId) this.controllerWorkspaceId = this.workingDirectoryId;
  if (this.controllerWorkspaceId && !this.workingDirectoryId) this.workingDirectoryId = this.controllerWorkspaceId;
  if (typeof this.labelName === 'string') {
    this.labelName = this.labelName.trim();
    this.labelNameLower = this.labelName.toLowerCase();
  }
  if (Array.isArray(this.repoFullNames)) {
    this.repoFullNames = dedupeRepoNames(this.repoFullNames);
  }
});

export const LABEL_NAME_MAX_LENGTH = 50;
export const REPO_FULL_NAMES_MAX = 50;

/** 仓库列表归一：trim、去空、去重（保留首次出现顺序）。 */
export function dedupeRepoNames(repos: readonly unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of repos) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(value);
  }
  return result;
}

applyTenantScope(cloudHostIssuesLinkageSchema);

export const CloudHostIssuesLinkage = mongoose.model('CloudHostIssuesLinkage', cloudHostIssuesLinkageSchema);
export type ICloudHostIssuesLinkage = mongoose.InferSchemaType<
  typeof cloudHostIssuesLinkageSchema
>;
