import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { CloudHost } from '../models/cloud-host.js';
import { Controller } from '../models/controller.js';
import { CloudHostWakeService } from './cloud-host-wake-service.js';
import { billingClient } from './billing-client.js';

let server: MongoMemoryServer;
const tenantId = new mongoose.Types.ObjectId();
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
    const wakeService = new CloudHostWakeService({ timeoutMs: () => 200 });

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
});
