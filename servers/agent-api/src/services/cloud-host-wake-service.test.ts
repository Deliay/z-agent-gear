import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { CloudHost } from '../models/cloud-host.js';
import { CloudStorage } from '../models/cloud-storage.js';
import { Controller } from '../models/controller.js';
import { CloudHostWakeService } from './cloud-host-wake-service.js';
import { billingClient } from './billing-client.js';
import type { StartHarnessInput } from './cloud-controller-client.js';

let server: MongoMemoryServer;
const tenantId = new mongoose.Types.ObjectId();
const workspaceId = new mongoose.Types.ObjectId();
const userId = new mongoose.Types.ObjectId();

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-cloud-host-wake-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  const cols = await mongoose.connection.db!.collections();
  await Promise.all(cols.map((c) => c.deleteMany({})));
});

const passthroughMutex = {
  runExclusive: <T>(_key: string, fn: () => Promise<T>) => fn(),
};

describe('CloudHostWakeService', () => {
  it('reuses the same CloudHost row, rotates key, increments wakeCount, never charges create fee, and fails on missing snapshot', async () => {
    const ctrl = await Controller.create({
      userId,
      tenantId,
      keyId: new mongoose.Types.ObjectId(),
      name: 'cloud-1',
      hostname: 'cloud-host-1',
      version: '2.20.0',
      type: 'cloud',
      status: 'offline',
    });
    const host = await CloudHost.create({
      userId,
      tenantId,
      name: 'host-1',
      controllerId: ctrl._id,
      keyId: ctrl.keyId,
      status: 'STOPPED',
      everReady: true,
      wakeCount: 0,
      harnessKeys: [],
      specCpu: null,
      specMemoryGi: null,
    });

    const chargeSpy = vi.spyOn(billingClient, 'createCharge');
    const wakeService = new CloudHostWakeService({ timeoutMs: () => 200, hostMutex: passthroughMutex });

    await expect(
      wakeService.wakeAndWait({ cloudHostId: String(host._id), userId: String(userId) }),
    ).rejects.toThrow('CLOUD_HOST_WAKE_FAILED');

    expect(chargeSpy).not.toHaveBeenCalled();
    const after = await CloudHost.findById(host._id).lean();
    expect(after?.wakeCount).toBe(1);
    expect(after?.everReady).toBe(true);
    expect(after?.status).toBe('FAILED');
    expect(after?.wakeStartedAt).toBeNull();
  });

  it('builds full StartHarnessInput contract, persists started.id, records container, and waits for RUNNING', async () => {
    const ctrl = await Controller.create({
      userId,
      tenantId,
      keyId: new mongoose.Types.ObjectId(),
      name: 'cloud-ok',
      hostname: 'cloud-host-ok',
      version: '2.20.0',
      type: 'cloud',
      status: 'offline',
    });
    const storage = await CloudStorage.create({
      createdBy: userId,
      tenantId,
      resourceWorkspaceId: workspaceId,
      name: 'vol-1',
      nameKey: 'vol-1',
      pvcName: 'pvc-vol-1',
      sizeGi: 20,
      status: 'ARCHIVED',
      billingRate: 'HALF',
      storageClass: 'fast-ssd',
      currentArchive: {
        archiveId: 'arch-1',
        fileName: 'vol-1.tar.zst',
        path: 's3://bucket/vol-1.tar.zst',
        status: 'SUCCEEDED',
        createdAt: new Date(),
      },
    });
    const host = await CloudHost.create({
      userId,
      tenantId,
      resourceWorkspaceId: workspaceId,
      name: 'host-ok',
      controllerId: ctrl._id,
      keyId: ctrl.keyId,
      storageId: storage._id,
      status: 'STOPPED',
      everReady: true,
      wakeCount: 0,
      harnessKeys: ['opencode'],
      specId: 'spec-m',
      specName: 'Medium',
      specCpu: 2,
      specMemoryGi: 4,
      specEphemeralStorageGi: 20,
    });

    let capturedInput: StartHarnessInput | null = null;
    const recordContainer = vi.fn().mockResolvedValue(undefined);
    const markAttached = vi.fn().mockResolvedValue(null);
    const attachStorage = vi.fn().mockResolvedValue({
      storage: storage.toObject(),
      fromStatus: 'ARCHIVED' as const,
    });
    const startHarness = vi.fn(async (input: StartHarnessInput) => {
      capturedInput = input;
      // 模拟回调在容器启动后将云电脑推到 RUNNING + controller online
      await CloudHost.updateOne({ _id: host._id }, { $set: { status: 'RUNNING', everReady: true } });
      await Controller.updateOne({ _id: ctrl._id }, { $set: { status: 'online' } });
      return { id: 'ctr-woken-1', status: 'creating' };
    });
    const createCharge = vi.fn();

    const wakeService = new CloudHostWakeService({
      hostMutex: passthroughMutex,
      ttlSeconds: 3600,
      timeoutMs: () => 5000,
      workloadReader: {
        findHarnessWorkload: vi.fn().mockResolvedValue({
          id: 'wl-opencode',
          harnessKey: 'opencode',
          displayName: 'OpenCode',
          acpCommand: 'opencode',
          acpArgs: ['acp'],
          probeCommand: null,
          paramSchema: [],
          initScript: '',
          postScript: null,
        }),
      } as never,
      catalog: {
        listStandardAll: vi.fn().mockResolvedValue([]),
      } as never,
      keyService: {
        rotateForCloudHostWake: vi.fn().mockResolvedValue({
          key: { id: String(ctrl.keyId) },
          rawKey: 'zag_k_2_rawkey',
        }),
      } as never,
      billing: {
        createCharge,
        getOrCreateAccount: vi.fn().mockResolvedValue({ id: 'acc-1' }),
        createCloudHostApiKey: vi.fn().mockResolvedValue({
          apiKey: { id: 'mkey-1' },
          secret: 'sk-wake',
        }),
        revokeApiKeyById: vi.fn().mockResolvedValue(undefined),
      } as never,
      storageService: {
        attachStorage,
        recordContainer,
        markAttached,
        releaseStorage: vi.fn().mockResolvedValue(null),
        detachToIdle: vi.fn().mockResolvedValue(null),
      } as never,
      buildSecrets: vi.fn().mockResolvedValue({
        hostEndpoint: 'http://controller-api:3002',
        hostKey: 'zag_k_2_rawkey',
        modelApiKey: 'sk-wake',
        modelBaseUrl: 'http://gateway/v1',
        modelIds: '["m1"]',
        modelContextLengths: '{}',
        modelProviders: '{"providers":[]}',
        defaultWorkspace: '/workspace',
      }),
      controllerClient: { startHarness } as never,
    });

    const res = await wakeService.wakeAndWait({
      cloudHostId: String(host._id),
      userId: String(userId),
    });

    expect(res).toEqual({
      cloudHostId: String(host._id),
      controllerId: String(ctrl._id),
      status: 'RUNNING',
    });
    expect(createCharge).not.toHaveBeenCalled();
    expect(capturedInput).not.toBeNull();
    expect(capturedInput!.expiresAt).toBeInstanceOf(Date);
    expect(capturedInput!.controllerId).toBe(String(ctrl._id));
    expect(capturedInput!.controllerKeyId).toBe(String(ctrl.keyId));
    expect(capturedInput!.containerApiKeyId).toBe('mkey-1');
    expect(capturedInput!.harnessTypes).toEqual(['opencode']);
    expect(capturedInput!.harnessSpecs).toHaveLength(1);
    expect(capturedInput!.billingAccountId).toBe('acc-1');
    expect(capturedInput!.spec).toEqual({
      id: 'spec-m',
      name: 'Medium',
      cpu: 2,
      memoryGi: 4,
      ephemeralStorageGi: 20,
    });
    expect(capturedInput!.storage).toMatchObject({
      id: String(storage._id),
      pvcName: 'pvc-vol-1',
      sizeGi: 20,
      workspaceId: String(workspaceId),
      storageClass: 'fast-ssd',
      restore: { archivePath: 's3://bucket/vol-1.tar.zst' },
    });
    expect(capturedInput!.secrets.hostKey).toBe('zag_k_2_rawkey');
    expect(recordContainer).toHaveBeenCalledWith(String(storage._id), String(host._id), 'ctr-woken-1');
    expect(markAttached).toHaveBeenCalledWith(String(storage._id), String(host._id));

    const after = await CloudHost.findById(host._id).lean();
    expect(after?.containerId).toBe('ctr-woken-1');
    expect(after?.wakeCount).toBe(1);
  });

  it('revokes modelKey and rolls back ARCHIVED storage when startHarness fails', async () => {
    const ctrl = await Controller.create({
      userId,
      tenantId,
      keyId: new mongoose.Types.ObjectId(),
      name: 'cloud-fail',
      hostname: 'cloud-host-fail',
      version: '2.20.0',
      type: 'cloud',
      status: 'offline',
    });
    const storage = await CloudStorage.create({
      createdBy: userId,
      tenantId,
      resourceWorkspaceId: workspaceId,
      name: 'vol-fail',
      nameKey: 'vol-fail',
      pvcName: 'pvc-vol-fail',
      sizeGi: 10,
      status: 'ARCHIVED',
      billingRate: 'HALF',
      attachFromStatus: 'ARCHIVED',
      attachedCloudHostId: null,
    });
    const host = await CloudHost.create({
      userId,
      tenantId,
      resourceWorkspaceId: workspaceId,
      name: 'host-fail',
      controllerId: ctrl._id,
      keyId: ctrl.keyId,
      storageId: storage._id,
      status: 'STOPPED',
      everReady: true,
      harnessKeys: ['opencode'],
      specCpu: 1,
      specMemoryGi: 2,
    });

    const revokeApiKeyById = vi.fn().mockResolvedValue(undefined);
    const releaseStorage = vi.fn().mockResolvedValue(storage.toObject());
    const wakeService = new CloudHostWakeService({
      hostMutex: passthroughMutex,
      workloadReader: {
        findHarnessWorkload: vi.fn().mockResolvedValue({
          id: 'wl-opencode',
          harnessKey: 'opencode',
          displayName: 'OpenCode',
          acpCommand: 'opencode',
          acpArgs: ['acp'],
          probeCommand: null,
          paramSchema: [],
          initScript: '',
          postScript: null,
        }),
      } as never,
      catalog: { listStandardAll: vi.fn().mockResolvedValue([]) } as never,
      keyService: {
        rotateForCloudHostWake: vi.fn().mockResolvedValue({
          key: { id: String(ctrl.keyId) },
          rawKey: 'raw',
        }),
      } as never,
      billing: {
        getOrCreateAccount: vi.fn().mockResolvedValue({ id: 'acc-1' }),
        createCloudHostApiKey: vi.fn().mockResolvedValue({
          apiKey: { id: 'mkey-fail' },
          secret: 'sk-fail',
        }),
        revokeApiKeyById,
      } as never,
      storageService: {
        attachStorage: vi.fn().mockResolvedValue({
          storage: storage.toObject(),
          fromStatus: 'ARCHIVED' as const,
        }),
        releaseStorage,
        detachToIdle: vi.fn().mockResolvedValue(null),
      } as never,
      buildSecrets: vi.fn().mockResolvedValue({
        hostEndpoint: 'http://controller-api:3002',
        hostKey: 'raw',
        modelApiKey: 'sk-fail',
        modelBaseUrl: 'http://gateway/v1',
        modelIds: '[]',
        modelContextLengths: '{}',
        modelProviders: '{"providers":[]}',
        defaultWorkspace: '/workspace',
      }),
      controllerClient: {
        startHarness: vi.fn().mockRejectedValue(new Error('k8s error')),
      } as never,
    });

    await expect(
      wakeService.wakeAndWait({ cloudHostId: String(host._id), userId: String(userId) }),
    ).rejects.toThrow('CLOUD_HOST_WAKE_FAILED');

    expect(revokeApiKeyById).toHaveBeenCalledWith('mkey-fail');
    expect(releaseStorage).toHaveBeenCalledWith(String(storage._id), String(host._id));
    const after = await CloudHost.findById(host._id).lean();
    expect(after?.status).toBe('FAILED');
    expect(after?.wakeStorageFrom).toBeNull();
  });
});
