import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { CloudWorkload } from '../models/cloud-workload.js';
import {
  run,
  UBUNTU_CONTAINER_KEY,
  NIXOS_CONTAINER_KEY,
} from './028-container-workloads-and-nixos.js';
import { connectTestDb, clearTestDb, disconnectTestDb } from '../services/billing/testing/mongo.js';

describe('migration 028-container-workloads-and-nixos', () => {
  beforeAll(async () => {
    await connectTestDb();
  }, 60000);
  afterAll(async () => {
    await disconnectTestDb();
  });
  beforeEach(async () => {
    await clearTestDb();
  });

  it('T-ADM-C4: seeds ubuntu-container & nixos-container, cleans existing standard workloads, and seeds 7 NixOS presets idempotently', async () => {
    const existingDocker = await CloudWorkload.create({
      name: 'Docker',
      initScript: 'echo docker',
      presetKey: 'docker',
      isPreset: true,
      workloadKind: 'standard',
    });
    const existingCustom = await CloudWorkload.create({
      name: 'Custom Tool',
      initScript: 'echo custom',
      workloadKind: 'standard',
    });
    const existingHarness = await CloudWorkload.create({
      name: 'OpenCode（Harness）',
      initScript: 'echo opencode',
      presetKey: 'harness-opencode',
      isPreset: true,
      workloadKind: 'harness',
      harnessKey: 'opencode',
      acpCommand: 'opencode',
    });

    await run();

    const ubuntu = await CloudWorkload.findOne({ containerKey: UBUNTU_CONTAINER_KEY }).lean();
    const nixos = await CloudWorkload.findOne({ containerKey: NIXOS_CONTAINER_KEY }).lean();
    expect(ubuntu?.workloadKind).toBe('container');
    expect(ubuntu?.isPreset).toBe(true);
    expect(ubuntu?.containerImage).toBeTruthy();
    expect(nixos?.workloadKind).toBe('container');
    expect(nixos?.isPreset).toBe(true);
    expect(nixos?.containerImage).toBeTruthy();

    // Existing standard workloads cleaned to depend on ubuntu-container
    const updatedDocker = await CloudWorkload.findById(existingDocker._id).lean();
    const updatedCustom = await CloudWorkload.findById(existingCustom._id).lean();
    const updatedHarness = await CloudWorkload.findById(existingHarness._id).lean();
    expect(updatedDocker?.dependsOnWorkloadIds.map(String)).toContain(String(ubuntu!._id));
    expect(updatedCustom?.dependsOnWorkloadIds.map(String)).toContain(String(ubuntu!._id));
    // Harness remains container-agnostic (universal)
    expect(updatedHarness?.dependsOnWorkloadIds.map(String)).toEqual([]);

    // 7 NixOS standard presets seeded & depend on nixos-container
    const nixosPresets = await CloudWorkload.find({
      presetKey: {
        $in: [
          'docker-nixos',
          'nodejs-nixos',
          'dotnet-nixos',
          'aspire-nixos',
          'github-nixos',
          'playwright-nixos',
          'mongodb-nixos',
        ],
      },
    }).lean();
    expect(nixosPresets).toHaveLength(7);
    for (const preset of nixosPresets) {
      expect(preset.workloadKind).toBe('standard');
      expect(preset.isPreset).toBe(true);
      expect(preset.dependsOnWorkloadIds.map(String)).toContain(String(nixos!._id));
    }

    // Re-running is strictly idempotent and preserves admin edits
    await CloudWorkload.updateOne(
      { containerKey: NIXOS_CONTAINER_KEY },
      { $set: { containerImage: 'custom.registry/worker-nixos:v2' } },
    );
    const countBefore = await CloudWorkload.countDocuments();
    await run();
    expect(await CloudWorkload.countDocuments()).toBe(countBefore);
    const nixosAfter = await CloudWorkload.findOne({ containerKey: NIXOS_CONTAINER_KEY }).lean();
    expect(nixosAfter?.containerImage).toBe('custom.registry/worker-nixos:v2');
  });
});
