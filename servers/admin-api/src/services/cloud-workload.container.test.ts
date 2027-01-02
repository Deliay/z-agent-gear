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

  it('T-ADM-C4: rejects non-empty scripts on CONTAINER create/update and normalizes blank scripts to null', async () => {
    await expect(
      cloudWorkloadService.create({
        name: 'Bad Init Container',
        workloadKind: 'CONTAINER',
        containerKey: 'bad-init-container',
        containerImage: 'registry.example.com/worker:latest',
        initScript: 'echo bad',
      }),
    ).rejects.toThrow('container workload cannot have scripts');
    await expect(
      cloudWorkloadService.create({
        name: 'Bad Post Container',
        workloadKind: 'CONTAINER',
        containerKey: 'bad-post-container',
        containerImage: 'registry.example.com/worker:latest',
        postScript: 'echo bad',
      }),
    ).rejects.toThrow('container workload cannot have scripts');
    expect(await CloudWorkload.countDocuments({})).toBe(0);

    const created = await cloudWorkloadService.create({
      name: 'Blank Script Container',
      workloadKind: 'CONTAINER',
      containerKey: 'blank-script-container',
      containerImage: 'registry.example.com/worker:latest',
      initScript: '   \n\t',
      postScript: '  ',
    });
    expect(created.initScript).toBeNull();
    expect(created.postScript).toBeNull();

    await expect(
      cloudWorkloadService.update(created.id, { initScript: 'echo bad' }),
    ).rejects.toThrow('container workload cannot have scripts');
    await expect(
      cloudWorkloadService.update(created.id, { postScript: 'echo bad' }),
    ).rejects.toThrow('container workload cannot have scripts');
    const afterRejected = await CloudWorkload.findById(created.id).lean();
    expect(afterRejected?.initScript).toBeNull();
    expect(afterRejected?.postScript).toBeNull();

    const updated = await cloudWorkloadService.update(created.id, {
      containerImage: 'registry.example.com/worker:v2',
      displayName: 'Updated Container',
    });
    expect(updated?.containerImage).toBe('registry.example.com/worker:v2');
    expect(updated?.displayName).toBe('Updated Container');
    expect(updated?.initScript).toBeNull();
  });

  it('T-ADM-C4b: historical dirty CONTAINER with legacy script must clear scripts before saving other fields', async () => {
    const doc = await CloudWorkload.create({
      name: 'Legacy Dirty Container',
      displayName: 'Legacy Dirty Container',
      workloadKind: 'container',
      containerKey: 'legacy-dirty-container',
      containerImage: 'registry.example.com/worker:legacy',
      initScript: 'echo legacy-script',
      postScript: null,
    });
    const id = String(doc._id);

    await expect(
      cloudWorkloadService.update(id, { displayName: 'Edited Container' }),
    ).rejects.toThrow('container workload cannot have scripts');
    const unchanged = await CloudWorkload.findById(id).lean();
    expect(unchanged?.displayName).toBe('Legacy Dirty Container');
    expect(unchanged?.initScript).toBe('echo legacy-script');

    const cleared = await cloudWorkloadService.update(id, {
      displayName: 'Edited Container',
      initScript: null,
    });
    expect(cleared?.displayName).toBe('Edited Container');
    expect(cleared?.initScript).toBeNull();

    const whitespaceDoc = await CloudWorkload.create({
      name: 'Legacy Dirty Container Two',
      displayName: 'Legacy Dirty Container Two',
      workloadKind: 'container',
      containerKey: 'legacy-dirty-container-two',
      containerImage: 'registry.example.com/worker:legacy2',
      initScript: 'echo legacy-script',
    });
    const whitespaceCleared = await cloudWorkloadService.update(String(whitespaceDoc._id), {
      initScript: '   ',
    });
    expect(whitespaceCleared?.initScript).toBeNull();
  });

  it('T-ADM-C5: rejects updating a workload when reverse-reachable upstream would depend on multiple containers', async () => {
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
    const a = await cloudWorkloadService.create({
      name: 'A',
      workloadKind: 'STANDARD',
      initScript: 'echo A',
    });
    const b = await cloudWorkloadService.create({
      name: 'B',
      workloadKind: 'STANDARD',
      initScript: 'echo B',
      dependsOnWorkloadIds: [a.id, ubuntu.id],
    });
    const c = await cloudWorkloadService.create({
      name: 'C',
      workloadKind: 'STANDARD',
      initScript: 'echo C',
      dependsOnWorkloadIds: [b.id],
    });
    expect(b.dependsOnWorkloadIds).toEqual([a.id, ubuntu.id]);
    expect(c.dependsOnWorkloadIds).toEqual([b.id]);

    await expect(
      cloudWorkloadService.update(a.id, { dependsOnWorkloadIds: [nixos.id] }),
    ).rejects.toThrow('workload cannot depend on multiple containers');

    const aAfter = await CloudWorkload.findById(a.id).lean();
    const bAfter = await CloudWorkload.findById(b.id).lean();
    const cAfter = await CloudWorkload.findById(c.id).lean();
    expect(aAfter?.dependsOnWorkloadIds.map(String)).toEqual([]);
    expect(aAfter?.initScript).toBe('echo A');
    expect(bAfter?.dependsOnWorkloadIds.map(String)).toEqual([a.id, ubuntu.id]);
    expect(cAfter?.dependsOnWorkloadIds.map(String)).toEqual([b.id]);
  });

  it('T-ADM-C6: allows same-image multi-path dependencies, clearing dependencies, and unrelated dirty nodes', async () => {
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
    // 直写历史脏节点：两个容器依赖（绕过服务层校验）
    const dirty = await CloudWorkload.create({
      name: 'Dirty Multi Container',
      workloadKind: 'standard',
      initScript: 'echo dirty',
      dependsOnWorkloadIds: [ubuntu.id, nixos.id],
    });

    const same1 = await cloudWorkloadService.create({
      name: 'Same1',
      workloadKind: 'STANDARD',
      initScript: 'echo same1',
      dependsOnWorkloadIds: [ubuntu.id],
    });
    const same2 = await cloudWorkloadService.create({
      name: 'Same2',
      workloadKind: 'STANDARD',
      initScript: 'echo same2',
      dependsOnWorkloadIds: [same1.id, ubuntu.id],
    });
    expect(same2.dependsOnWorkloadIds).toEqual([same1.id, ubuntu.id]);

    const converged = await cloudWorkloadService.update(same2.id, {
      dependsOnWorkloadIds: [same1.id],
    });
    expect(converged?.dependsOnWorkloadIds).toEqual([same1.id]);

    // 无关历史脏节点不阻塞其他工作负载编辑（含清空依赖）
    const clean = await cloudWorkloadService.create({
      name: 'Clean',
      workloadKind: 'STANDARD',
      initScript: 'echo clean',
    });
    const withUbuntu = await cloudWorkloadService.update(clean.id, {
      dependsOnWorkloadIds: [ubuntu.id],
    });
    expect(withUbuntu?.dependsOnWorkloadIds).toEqual([ubuntu.id]);
    const cleared = await cloudWorkloadService.update(clean.id, { dependsOnWorkloadIds: [] });
    expect(cleared?.dependsOnWorkloadIds).toEqual([]);
    const dirtyAfter = await CloudWorkload.findById(dirty._id).lean();
    expect(dirtyAfter?.dependsOnWorkloadIds.map(String)).toEqual([ubuntu.id, nixos.id]);

    // 编辑脏节点自身且保留冲突依赖仍被拒绝
    await expect(
      cloudWorkloadService.update(String(dirty._id), {
        dependsOnWorkloadIds: [ubuntu.id, nixos.id],
      }),
    ).rejects.toThrow('workload cannot depend on multiple containers');
    // 修复脏节点依赖后可保存
    const repaired = await cloudWorkloadService.update(String(dirty._id), {
      dependsOnWorkloadIds: [ubuntu.id],
    });
    expect(repaired?.dependsOnWorkloadIds).toEqual([ubuntu.id]);
  });
});
