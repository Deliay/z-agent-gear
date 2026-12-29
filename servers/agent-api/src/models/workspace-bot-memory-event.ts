import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';
import { BOT_MEMORY_MAX, BOT_MEMORY_SUMMARY_MAX } from './bot.js';

export const WORKSPACE_BOT_MEMORY_EVENT_ACTIONS = [
  'CREATE',
  'UPDATE',
  'APPEND',
  'REVERT',
  'DISTILL',
] as const;
export type WorkspaceBotMemoryEventAction = (typeof WORKSPACE_BOT_MEMORY_EVENT_ACTIONS)[number];

const workspaceBotMemoryEventSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true },
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: 'Workspace', required: true, index: true },
    botId: { type: mongoose.Schema.Types.ObjectId, ref: 'Bot', required: true },
    version: { type: Number, required: true, min: 1 },
    action: { type: String, enum: WORKSPACE_BOT_MEMORY_EVENT_ACTIONS, required: true },
    contentMarkdown: { type: String, default: '', maxlength: BOT_MEMORY_MAX },
    actorName: { type: String, required: true },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    summary: { type: String, default: null, maxlength: BOT_MEMORY_SUMMARY_MAX },
    sourceSessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', default: null },
    createdAt: { type: Date, default: () => new Date() },
  },
  { collection: 'workspacebotmemoryevents', timestamps: false },
);

workspaceBotMemoryEventSchema.index({ tenantId: 1 });
workspaceBotMemoryEventSchema.index(
  { botId: 1, version: 1 },
  { name: 'uniq_workspace_bot_memory_event_version', unique: true },
);
workspaceBotMemoryEventSchema.index(
  { botId: 1, createdAt: -1, _id: -1 },
  { name: 'workspace_bot_memory_event_page' },
);
workspaceBotMemoryEventSchema.index(
  { workspaceId: 1, botId: 1 },
  { name: 'workspace_bot_memory_event_workspace_bot' },
);

applyTenantScope(workspaceBotMemoryEventSchema);
applyWorkspaceScope(workspaceBotMemoryEventSchema);

export const WorkspaceBotMemoryEvent = mongoose.model(
  'WorkspaceBotMemoryEvent',
  workspaceBotMemoryEventSchema,
);
export type IWorkspaceBotMemoryEvent = mongoose.InferSchemaType<typeof workspaceBotMemoryEventSchema>;
