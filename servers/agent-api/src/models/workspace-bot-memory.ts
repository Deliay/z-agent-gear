import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';
import { BOT_MEMORY_MAX } from './bot.js';

const workspaceBotMemorySchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
    botId: { type: mongoose.Schema.Types.ObjectId, ref: 'Bot', required: true },
    contentMarkdown: { type: String, default: '', maxlength: BOT_MEMORY_MAX },
    version: { type: Number, required: true, default: 1, min: 1 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { collection: 'workspacebotmemories', timestamps: true },
);

workspaceBotMemorySchema.index({ tenantId: 1 });
workspaceBotMemorySchema.index({ botId: 1 }, { name: 'uniq_workspace_bot_memory_bot', unique: true });
workspaceBotMemorySchema.index({ workspaceId: 1, updatedAt: -1 }, { name: 'workspace_bot_memory_workspace_updated' });

applyTenantScope(workspaceBotMemorySchema);
applyWorkspaceScope(workspaceBotMemorySchema);

export const WorkspaceBotMemory = mongoose.model('WorkspaceBotMemory', workspaceBotMemorySchema);
export type IWorkspaceBotMemory = mongoose.InferSchemaType<typeof workspaceBotMemorySchema>;
