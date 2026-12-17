import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

/** 工作目录（原 ControllerWorkspace，集合 `workingdirectories`）：控制器/云容器上的 Git 项目目录。 */
const workingDirectorySchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', required: true, index: true },
    name: { type: String, required: true },
    path: { type: String, required: true },
    isEnabled: { type: Boolean, default: true },
    isGitRepo: { type: Boolean, default: null },
    defaultBranch: { type: String, default: null },
  },
  { collection: 'workingdirectories', timestamps: true },
);

workingDirectorySchema.index({ userId: 1, controllerId: 1 });

applyTenantScope(workingDirectorySchema);

export const WorkingDirectory = mongoose.model('WorkingDirectory', workingDirectorySchema);
export type IWorkingDirectory = mongoose.InferSchemaType<typeof workingDirectorySchema>;
