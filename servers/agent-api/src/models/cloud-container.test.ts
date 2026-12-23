import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { CloudContainer } from './cloud-container.js';

describe('CloudContainer read-only mirror', () => {
  it('uses cloudcontainers collection with autoIndex:false, timestamps:true and strict:false', () => {
    const schema = CloudContainer.schema;
    expect(schema.get('collection')).toBe('cloudcontainers');
    expect(schema.options.autoIndex).toBe(false);
    expect(schema.options.timestamps).toBe(true);
    expect(schema.options.strict).toBe(false);
  });

  it('declares zero schema indexes and removes field-level index/unique options', () => {
    expect(CloudContainer.schema.indexes()).toEqual([]);
    for (const field of ['hostId', 'tenantId', 'workspaceId', 'name']) {
      const path = CloudContainer.schema.path(field) as unknown as {
        options: { index?: unknown; unique?: unknown };
      };
      expect(path.options.index, field).not.toBe(true);
      expect(path.options.unique, field).not.toBe(true);
    }
  });

  it('aligns key writer fields and workload ObjectId references', () => {
    const schema = CloudContainer.schema;
    for (const field of [
      'name',
      'namespace',
      'refId',
      'image',
      'hostId',
      'controllerKeyId',
      'containerApiKeyId',
      'userId',
      'tenantId',
      'workspaceId',
      'purpose',
      'status',
      'harnessTypes',
      'agentGearMinVersion',
      'agentGearVersion',
      'expiresAt',
      'hostName',
      'exitReason',
      'connectedAt',
      'exitedAt',
      'billingAccountId',
      'billingStartedAt',
      'currentWorkloadName',
      'workloadIds',
      'workloadPlan',
      'specId',
      'specName',
      'specCpu',
      'specMemoryGi',
      'specEphemeralStorageGi',
      'initTrigger',
      'initCompletedAt',
      'installedWorkloads',
      'storageId',
      'storagePvcName',
      'storageSizeGi',
      'storageWorkspaceId',
      'storageStorageClass',
      'storageRestorePath',
      'storageArchiveStatus',
      'storageArchiveId',
      'storageArchiveFileName',
      'storageArchiveUsageBytes',
      'storageArchiveStartedAt',
      'storageArchiveFinishedAt',
      'storageArchiveFailure',
      'storageArchiveSkipped',
      'mustFailure',
    ]) {
      expect(schema.path(field), `missing ${field}`).toBeDefined();
    }

    const workloadId = new mongoose.Types.ObjectId();
    const doc = new CloudContainer({
      hostId: 'h1',
      status: 'exited',
      mustFailure: true,
      purpose: 'harness',
      workloadIds: [workloadId],
      workloadPlan: [{ workloadId, params: {}, implicit: false, required: true }],
    }) as unknown as {
      mustFailure: boolean;
      workloadIds: unknown[];
      workloadPlan: Array<{ workloadId: unknown }>;
      harnessTypes: unknown[];
      installedWorkloads: unknown[];
    };
    expect(doc.mustFailure).toBe(true);
    expect(doc.workloadIds[0]).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(doc.workloadPlan[0]!.workloadId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(doc.harnessTypes).toEqual([]);
    expect(doc.installedWorkloads).toEqual([]);
    expect(new CloudContainer({ hostId: 'h1' }).mustFailure).toBe(false);
    expect(new CloudContainer({ hostId: 'h1' }).workloadIds).toEqual([]);
  });

  it('accepts harness purpose and keeps defaults for historical rows', () => {
    const purposePath = CloudContainer.schema.path('purpose') as unknown as {
      options: { enum?: string[]; default?: unknown };
    };
    expect(purposePath.options.enum).toEqual([
      'idle',
      'harness',
      'admin-task',
      'workflow',
      'session',
    ]);
    expect(purposePath.options.default).toBe('idle');
    const statusPath = CloudContainer.schema.path('status') as unknown as {
      options: { default?: unknown };
    };
    expect(statusPath.options.default).toBe('creating');
  });
});
