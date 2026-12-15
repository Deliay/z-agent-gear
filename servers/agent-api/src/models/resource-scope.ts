import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';
import { applyWorkspaceScope } from '../services/workspace-scope.js';

export const RESOURCE_SCOPE_STATUSES = [
  'NONE',
  'PROVISIONING',
  'ACTIVE',
  'DEGRADED',
  'RELEASING',
  'RELEASED',
  'RELEASE_FAILED',
] as const;
export type ResourceScopeStatus = (typeof RESOURCE_SCOPE_STATUSES)[number];

export const RESOURCE_SCOPE_ISOLATION_MODES = ['SUB_WORKER', 'SHARED'] as const;
export type ResourceScopeIsolationMode = (typeof RESOURCE_SCOPE_ISOLATION_MODES)[number];

export const RESOURCE_SCOPE_RELATIONS = ['OWNED', 'INHERITED'] as const;
export type ResourceScopeRelation = (typeof RESOURCE_SCOPE_RELATIONS)[number];

export const RESOURCE_SCOPE_ROOT_KINDS = ['WORKFLOW', 'WORKGROUP'] as const;
export type ResourceScopeRootKind = (typeof RESOURCE_SCOPE_ROOT_KINDS)[number];

export const RESOURCE_SCOPE_STALE_BINDING_STATUSES = ['RELEASE_FAILED', 'RELEASED'] as const;
export type ResourceScopeStaleBindingStatus =
  (typeof RESOURCE_SCOPE_STALE_BINDING_STATUSES)[number];

const staleBindingSchema = new mongoose.Schema(
  {
    controllerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Controller', required: true },
    generation: { type: Number, required: true, default: 0 },
    status: {
      type: String,
      enum: RESOURCE_SCOPE_STALE_BINDING_STATUSES,
      required: true,
      default: 'RELEASE_FAILED',
    },
    error: { type: String, default: null },
    recordedAt: { type: Date, required: true, default: Date.now },
  },
  { _id: false },
);

const runtimeSchema = new mongoose.Schema(
  {
    generation: { type: Number, default: 0 },
    cgroupV2: { type: Boolean, default: false },
    dockerProxy: { type: Boolean, default: false },
    proxySocket: { type: String, default: null },
    tmpPath: { type: String, default: null },
    boundAt: { type: Date, default: null },
  },
  { _id: false },
);

const resourceScopeSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    resourceWorkspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workspace',
      default: null,
      index: true,
    },
    rootKind: { type: String, enum: RESOURCE_SCOPE_ROOT_KINDS, required: true },
    rootId: { type: mongoose.Schema.Types.ObjectId, required: true },
    rootName: { type: String, required: true },
    controllerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Controller',
      required: true,
      index: true,
    },
    isolationMode: {
      type: String,
      enum: RESOURCE_SCOPE_ISOLATION_MODES,
      required: true,
      default: 'SUB_WORKER',
    },
    status: {
      type: String,
      enum: RESOURCE_SCOPE_STATUSES,
      default: 'NONE',
    },
    degradeReason: { type: String, default: null },
    releaseError: { type: String, default: null },
    releaseReason: { type: String, default: null },
    releaseAttempts: { type: Number, default: 0 },
    generation: { type: Number, default: 0 },
    runtime: { type: runtimeSchema, default: null },
    staleBindings: { type: [staleBindingSchema], default: [] },
    releasedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

resourceScopeSchema.index(
  { rootKind: 1, rootId: 1 },
  { unique: true, name: 'resource_scope_root_unique' },
);
resourceScopeSchema.index(
  { tenantId: 1, userId: 1, status: 1 },
  { name: 'resource_scope_tenant_user_status' },
);
resourceScopeSchema.index(
  { resourceWorkspaceId: 1, status: 1 },
  { name: 'resource_scope_workspace_status' },
);
resourceScopeSchema.index(
  { controllerId: 1, status: 1 },
  { name: 'resource_scope_controller_status' },
);
resourceScopeSchema.index({ rootId: 1 }, { name: 'resource_scope_root_id' });
resourceScopeSchema.index(
  { 'staleBindings.controllerId': 1, 'staleBindings.status': 1 },
  { name: 'resource_scope_stale_bindings_reconcile' },
);

applyTenantScope(resourceScopeSchema);
applyWorkspaceScope(resourceScopeSchema, { workspaceField: 'resourceWorkspaceId' });

export const ResourceScope = mongoose.model('ResourceScope', resourceScopeSchema);
export type IResourceScope = mongoose.InferSchemaType<typeof resourceScopeSchema>;
