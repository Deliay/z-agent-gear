import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import mongoose from 'mongoose';
import { Workspace } from '../models/workspace.js';
import { connectTestDb, clearTestDb, disconnectTestDb } from './billing/testing/mongo.js';
import { GatewayModelScopeResolver } from './gateway-model-scope.js';

const logger = {
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};
const resolver = new GatewayModelScopeResolver({ logger });

describe('GatewayModelScopeResolver', () => {
  beforeEach(async () => {
    await connectTestDb();
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await disconnectTestDb();
  });

  it('normal workspace + tenant global workspace => [workspace, global]', async () => {
    const tenantId = new mongoose.Types.ObjectId();
    const globalWs = await Workspace.create({ tenantId, name: '全局工作区', type: 'global' });
    const normalWs = await Workspace.create({ tenantId, name: 'w1', type: 'normal' });
    const result = await resolver.resolve({
      keyScope: 'session',
      tenantId: String(tenantId),
      workspaceId: String(normalWs._id),
      billingKeyId: 'key-id',
    });
    expect(result).toEqual({
      keyScope: 'session',
      tenantId: String(tenantId),
      workspaceId: String(normalWs._id),
      visibleWorkspaceIds: [String(normalWs._id), String(globalWs._id)],
    });
  });

  it('global workspace itself => only itself', async () => {
    const tenantId = new mongoose.Types.ObjectId();
    const globalWs = await Workspace.create({ tenantId, name: '全局工作区', type: 'global' });
    await Workspace.create({ tenantId, name: 'w1', type: 'normal' });
    const result = await resolver.resolve({
      keyScope: 'cloud_host',
      tenantId: String(tenantId),
      workspaceId: String(globalWs._id),
    });
    expect(result.visibleWorkspaceIds).toEqual([String(globalWs._id)]);
  });

  it('missing global workspace => [workspace] and warns', async () => {
    const tenantId = new mongoose.Types.ObjectId();
    const normalWs = await Workspace.create({ tenantId, name: 'w1', type: 'normal' });
    const result = await resolver.resolve({
      keyScope: 'session',
      tenantId: String(tenantId),
      workspaceId: String(normalWs._id),
    });
    expect(result.visibleWorkspaceIds).toEqual([String(normalWs._id)]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'global_workspace_not_found', scope: 'session' }),
      'gateway.model_scope_unresolved',
    );
  });

  it('missing/invalid tenant or workspace => fail-closed [] and warns', async () => {
    for (const input of [
      { tenantId: null, workspaceId: null, reason: 'missing_tenant' },
      { tenantId: 'not-an-object-id', workspaceId: 'also-bad', reason: 'invalid_tenant' },
      { tenantId: String(new mongoose.Types.ObjectId()), workspaceId: null, reason: 'missing_workspace' },
      { tenantId: String(new mongoose.Types.ObjectId()), workspaceId: 'bad', reason: 'invalid_workspace' },
    ]) {
      const result = await resolver.resolve({
        keyScope: 'cloud_host',
        tenantId: input.tenantId,
        workspaceId: input.workspaceId,
        billingKeyId: 'key-id',
      });
      expect(result.visibleWorkspaceIds).toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ reason: input.reason }),
        'gateway.model_scope_unresolved',
      );
    }
  });

  it('does not cross tenants and rejects non-existent workspace', async () => {
    const tenantA = new mongoose.Types.ObjectId();
    const tenantB = new mongoose.Types.ObjectId();
    await Workspace.create({ tenantId: tenantA, name: '全局工作区', type: 'global' });
    const wsB = await Workspace.create({ tenantId: tenantB, name: 'w-b', type: 'normal' });
    const result = await resolver.resolve({
      keyScope: 'session',
      tenantId: String(tenantA),
      workspaceId: String(wsB._id),
    });
    expect(result.visibleWorkspaceIds).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'workspace_not_found' }),
      'gateway.model_scope_unresolved',
    );
    const missing = await resolver.resolve({
      keyScope: 'session',
      tenantId: String(tenantA),
      workspaceId: String(new mongoose.Types.ObjectId()),
    });
    expect(missing.visibleWorkspaceIds).toEqual([]);
  });

  it('never logs key plaintext', async () => {
    await resolver.resolve({
      keyScope: 'session',
      tenantId: null,
      workspaceId: null,
      billingKeyId: 'key-id-1',
    });
    const logged = JSON.stringify(logger.warn.mock.calls);
    expect(logged).not.toContain('zag_sk_');
    expect(logged).toContain('key-id-1');
  });
});
