import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { CloudWorkload } from '../models/cloud-workload.js';
import { cloudWorkloadService } from './cloud-workload.js';
import { connectTestDb, clearTestDb, disconnectTestDb } from './billing/testing/mongo.js';

describe('CloudWorkloadService CONTAINER kind & dependency mutual exclusion', () => {
  beforeAll(async () => {
    await connectTestDb();
  }, 60000);
  afterAll(async () => {
    await disconnectTestDb();
  });
  beforeEach(async () => {
    await clearTestDb();
  });

  it('T-ADM-C1: creates CONTAINER workload without scripts and validates containerKey/containerImage/dependencies', async () => {
    const created = await cloudWorkloadService.create({
      name: 'Custom Alpine',
      workloadKind: 'CONTAINER',
      containerKey: 'alpine-container',
      containerImage: 'registry.example.com/worker-alpine:latest',
      displayName: 'Alpine',
    });
    expect(created.workloadKind).toBe('CONTAINER');
    expect(created.containerKey).toBe('alpine-container');
    expect(created.containerImage).toBe('registry.example.com/worker-alpine:latest');
    expect(created.initScript).toBeNull();
    expect(created.postScript).toBeNull();

    await expect(
      cloudWorkloadService.create({
        name: 'Bad Container Key',
        workloadKind: 'CONTAINER',
        containerKey: 'INVALID KEY',
        containerImage: 'registry.example.com/worker:latest',
      }),
    ).rejects.toThrow('invalid container key');

    await expect(
      cloudWorkloadService.create({
        name: 'Missing Image',
        workloadKind: 'CONTAINER',
        containerKey: 'no-img-container',
      }),
    ).rejects.toThrow('container image is required');

    await expect(
      cloudWorkloadService.create({
        name: 'Container With Dep',
        workloadKind: 'CONTAINER',
        containerKey: 'dep-container',
        containerImage: 'registry.example.com/worker:latest',
        dependsOnWorkloadIds: [created.id],
      }),
    ).rejects.toThrow('container workload cannot have dependencies');

    await expect(
      cloudWorkloadService.create({
        name: 'Standard With Container Field',
        workloadKind: 'STANDARD',
        initScript: 'echo ok',
        containerImage: 'registry.example.com/worker:latest',
      }),
    ).rejects.toThrow('container config is only allowed for container workload');
  });

  it('T-ADM-C2: rejects standard/harness workload depending directly or transitively on multiple containers', async () => {
    const ubuntu = await cloudWorkloadService.create({
      name: 'Ubuntu',
      workloadKind: 'CONTAINER',
      containerKey: 'ubuntu-container',
      containerImage: 'registry.example.com/worker:latest',
    });
    const nixos = await cloudWorkloadService.create({
      name: 'NixOS',
      workloadKind: 'CONTAINER',
      containerKey: 'nixos-container',
      containerImage: 'registry.example.com/worker-nixos:latest',
    });

    await expect(
      cloudWorkloadService.create({
        name: 'Direct Conflict',
        workloadKind: 'STANDARD',
        initScript: 'echo conflict',
        dependsOnWorkloadIds: [ubuntu.id, nixos.id],
      }),
    ).rejects.toThrow('workload cannot depend on multiple containers');

    const ubuntuTool = await cloudWorkloadService.create({
      name: 'Ubuntu Tool',
      workloadKind: 'STANDARD',
      initScript: 'echo u',
      dependsOnWorkloadIds: [ubuntu.id],
    });
    const nixosTool = await cloudWorkloadService.create({
      name: 'NixOS Tool',
      workloadKind: 'STANDARD',
      initScript: 'echo n',
      dependsOnWorkloadIds: [nixos.id],
    });

    await expect(
      cloudWorkloadService.create({
        name: 'Transitive Conflict',
        workloadKind: 'STANDARD',
        initScript: 'echo conflict2',
        dependsOnWorkloadIds: [ubuntuTool.id, nixosTool.id],
      }),
    ).rejects.toThrow('workload cannot depend on multiple containers');
  });

  it('T-ADM-C3: protects preset container from delete & key change while allowing containerImage update', async () => {
    const doc = await CloudWorkload.create({
      name: 'NixOS',
      displayName: 'NixOS',
      workloadKind: 'container',
      isPreset: true,
      presetKey: 'nixos-container',
      containerKey: 'nixos-container',
      containerImage: 'registry.example.com/worker-nixos:v1',
    });

    await expect(cloudWorkloadService.delete(String(doc._id))).rejects.toThrow(
      'preset workload cannot be deleted',
    );
    await expect(
      cloudWorkloadService.update(String(doc._id), { containerKey: 'other-container' }),
    ).rejects.toThrow('container key is immutable');

    const updated = await cloudWorkloadService.update(String(doc._id), {
      containerImage: 'registry.example.com/worker-nixos:v2',
      displayName: 'NixOS 25.05',
    });
    expect(updated?.containerImage).toBe('registry.example.com/worker-nixos:v2');
    expect(updated?.displayName).toBe('NixOS 25.05');
  });
});
