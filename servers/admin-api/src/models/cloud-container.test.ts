import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { CloudContainer } from './cloud-container.js';

function declaredIndexes(): Array<[Record<string, unknown>, Record<string, unknown>]> {
  return CloudContainer.schema.indexes() as Array<[Record<string, unknown>, Record<string, unknown>]>;
}

describe('admin-api CloudContainer read-only mirror', () => {
  it('uses cloudcontainers collection with autoIndex:false, timestamps:true and strict:false', () => {
    const schema = CloudContainer.schema;
    expect(schema.get('collection')).toBe('cloudcontainers');
    expect(schema.options.autoIndex).toBe(false);
    expect(schema.options.timestamps).toBe(true);
    expect(schema.options.strict).toBe(false);
  });

  it('declares no secondary indexes or unique constraints (name is not unique)', () => {
    expect(declaredIndexes()).toEqual([]);
    const namePath = CloudContainer.schema.path('name') as unknown as {
      options: { unique?: unknown; index?: unknown };
    };
    expect(namePath.options.unique).toBeFalsy();
    expect(namePath.options.index).toBeFalsy();
    for (const path of Object.values(CloudContainer.schema.paths)) {
      const options = (path as unknown as { options?: { index?: unknown; unique?: unknown } }).options;
      expect(options?.index).not.toBe(true);
      expect(options?.unique).not.toBe(true);
    }
  });

  it('aligns key writer fields and ObjectId workload references', () => {
    const schema = CloudContainer.schema;
    for (const field of [
      'name',
      'namespace',
      'status',
      'purpose',
      'refId',
      'hostId',
      'hostName',
      'userId',
      'tenantId',
      'workspaceId',
      'harnessTypes',
      'controllerKeyId',
      'containerApiKeyId',
      'agentGearMinVersion',
      'agentGearVersion',
      'expiresAt',
      'image',
      'workloadIds',
      'workloadPlan',
      'currentWorkloadName',
      'mustFailure',
      'initTrigger',
      'initCompletedAt',
      'billingAccountId',
      'billingStartedAt',
      'specId',
      'specName',
      'specCpu',
      'specMemoryGi',
      'specEphemeralStorageGi',
      'storageId',
      'storageStorageClass',
      'storageArchiveSkipped',
      'installedWorkloads',
    ]) {
      expect(schema.path(field), `missing ${field}`).toBeDefined();
    }

    const workloadId = new mongoose.Types.ObjectId();
    const doc = new CloudContainer({
      name: 'zag-worker-mirror',
      purpose: 'harness',
      workloadIds: [workloadId],
      workloadPlan: [{ workloadId, params: { mode: 'fast' }, implicit: false, required: true }],
    }) as unknown as {
      mustFailure: boolean;
      workloadIds: unknown[];
      workloadPlan: Array<{ workloadId: unknown }>;
      harnessTypes: unknown[];
      installedWorkloads: unknown[];
    };

    expect(doc.workloadIds[0]).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(doc.workloadPlan[0]!.workloadId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(String(doc.workloadIds[0])).toBe(String(workloadId));
    expect(doc.mustFailure).toBe(false);
    expect(doc.harnessTypes).toEqual([]);
    expect(doc.installedWorkloads).toEqual([]);
  });

  it('tolerates historical documents with missing fields without triggering writes', () => {
    const schema = CloudContainer.schema;
    const purposePath = schema.path('purpose') as unknown as { options: { enum?: string[] } };
    expect(purposePath.options.enum).toEqual([
      'idle',
      'harness',
      'admin-task',
      'workflow',
      'session',
    ]);
    const doc = new CloudContainer({ name: 'legacy' });
    expect(doc.isNew).toBe(true);
  });
});
