import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/045-resource-scope-indexes' });

export const name = '045-resource-scope-indexes';

type Collection = ReturnType<typeof mongoose.connection.collection>;

export const RESOURCE_SCOPE_INDEXES = [
  {
    collection: 'resourcescopes',
    keys: { rootKind: 1, rootId: 1 },
    options: { name: 'resource_scope_root_unique', unique: true },
  },
  {
    collection: 'resourcescopes',
    keys: { tenantId: 1, userId: 1, status: 1 },
    options: { name: 'resource_scope_tenant_user_status' },
  },
  {
    collection: 'resourcescopes',
    keys: { resourceWorkspaceId: 1, status: 1 },
    options: { name: 'resource_scope_workspace_status' },
  },
  {
    collection: 'resourcescopes',
    keys: { controllerId: 1, status: 1 },
    options: { name: 'resource_scope_controller_status' },
  },
  {
    collection: 'resourcescopes',
    keys: { rootId: 1 },
    options: { name: 'resource_scope_root_id' },
  },
  {
    collection: 'resourcescopes',
    keys: { 'staleBindings.controllerId': 1, 'staleBindings.status': 1 },
    options: { name: 'resource_scope_stale_bindings_reconcile' },
  },
  {
    collection: 'workflowinstances',
    keys: { resourceScopeId: 1 },
    options: { name: 'workflow_instance_resource_scope' },
  },
  {
    collection: 'workgroups',
    keys: { resourceScopeId: 1 },
    options: { name: 'workgroup_resource_scope' },
  },
  {
    collection: 'sessions',
    keys: { resourceScopeId: 1, status: 1 },
    options: { name: 'session_resource_scope_status' },
  },
  {
    collection: 'gateways',
    keys: { resourceScopeId: 1 },
    options: { name: 'gateway_resource_scope' },
  },
] as const;

export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip resource scope indexes');
    return;
  }
  for (const entry of RESOURCE_SCOPE_INDEXES) {
    const collection = db.collection(entry.collection) as Collection;
    await ensureIndex(collection, entry.keys as never, entry.options as never);
  }
  log.info(
    { indexCount: RESOURCE_SCOPE_INDEXES.length },
    'resource scope indexes ensured',
  );
}
