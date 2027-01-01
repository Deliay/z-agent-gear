import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';

export const BOT_SCOPES = ['WORKSPACE', 'PROJECT'] as const;
export type BotScope = (typeof BOT_SCOPES)[number];

export const BOT_RUNTIME_MODES = ['HOSTED', 'CONTROLLER'] as const;
export type BotRuntimeMode = (typeof BOT_RUNTIME_MODES)[number];

export const BOT_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const BOT_NAME_MAX = 64;
export const BOT_DESCRIPTION_MAX = 2_000;
export const BOT_AVATAR_MAX = 2_048;
export const BOT_SOUL_MAX = 200_000;
export const BOT_MEMORY_MAX = 200_000;
export const BOT_MEMORY_SUMMARY_MAX = 500;
export const BOT_FILE_MAX_BYTES = 1024 * 1024; // 1 MiB

export const BOT_TOOL_GROUP_DEFAULT = [
  'control_plane',
  'knowledge_base',
  'workflow_admin',
  'workgroup',
  'cloud_host',
  'valut',
  'custom_tools',
] as const;

export const BOT_MEMORY_TOOL_GROUP = 'bot_memory';

const botSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
    scope: { type: String, enum: BOT_SCOPES, required: true },
    slug: { type: String, required: true, match: BOT_SLUG_REGEX },
    name: { type: String, required: true, trim: true, maxlength: BOT_NAME_MAX },
    description: { type: String, default: '', maxlength: BOT_DESCRIPTION_MAX },
    avatar: { type: String, default: null, maxlength: BOT_AVATAR_MAX },
    // WORKSPACE 形态的人设正文；PROJECT 形态留空（以 soulMarkdownCache 投影仓库 SOUL.md）
    soulMarkdown: { type: String, default: '', maxlength: BOT_SOUL_MAX },
    // PROJECT 形态仓库 .zag/bots/<slug>/ 只读快照缓存
    soulMarkdownCache: { type: String, default: null, maxlength: BOT_SOUL_MAX },
    soulSyncedAt: { type: Date, default: null },
    memoryMarkdownCache: { type: String, default: null, maxlength: BOT_MEMORY_MAX },
    memorySyncedAt: { type: Date, default: null },
    runtimeMode: { type: String, enum: BOT_RUNTIME_MODES, required: true },
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', default: null },
    workingDirectoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'WorkingDirectory', default: null },
    defaultHarnessKey: { type: String, default: null },
    // null 或当前工作区网关可调用候选（botModelCandidates）；存量不可用值保留不迁移
    defaultModelId: { type: mongoose.Schema.Types.ObjectId, ref: 'Model', default: null },
    defaultModeId: { type: String, default: null },
    enabledToolGroups: { type: [String], default: [...BOT_TOOL_GROUP_DEFAULT] },
    autoDistillMemory: { type: Boolean, default: false },
    autoWakeCloudHost: { type: Boolean, default: false },
    repoWriteConfirmedAt: { type: Date, default: null },
  },
  { collection: 'bots', timestamps: true },
);

botSchema.index({ tenantId: 1 });
botSchema.index({ workspaceId: 1, slug: 1 }, { name: 'uniq_bot_workspace_slug', unique: true });
botSchema.index({ workspaceId: 1, scope: 1, updatedAt: -1 }, { name: 'bot_workspace_scope_updated' });
botSchema.index(
  { workspaceId: 1, controllerId: 1, workingDirectoryId: 1 },
  { name: 'bot_workspace_controller_working_dir' },
);

applyTenantScope(botSchema);
applyWorkspaceScope(botSchema);

export const Bot = mongoose.model('Bot', botSchema);
export type IBot = mongoose.InferSchemaType<typeof botSchema>;
