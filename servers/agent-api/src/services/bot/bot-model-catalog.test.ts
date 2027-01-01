import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from '../../models/model.js';
import { Provider } from '../../models/provider.js';
import { runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';
import { botModelCatalog } from './bot-model-catalog.js';
import { ModelResolutionError } from './model-resolution-error.js';

let server: MongoMemoryServer;
const tenantId = new mongoose.Types.ObjectId();
const otherTenantId = new mongoose.Types.ObjectId();
const globalWsId = new mongoose.Types.ObjectId();
const ws1Id = new mongoose.Types.ObjectId();
const ws2Id = new mongoose.Types.ObjectId();

const ctx: WorkspaceContext = {
  id: String(ws1Id),
  tenantId: String(tenantId),
  type: 'normal',
  role: 'admin',
  readOnly: false,
  globalWorkspaceId: String(globalWsId),
};

const userProviderBase = {
  type: 'OpenAI' as const,
  endpoint: 'http://127.0.0.1:1/v1',
  encryptedCredential: { iv: 'iv', ciphertext: 'ciphertext', tag: 'tag' },
  isEnabled: true,
  scope: 'user' as const,
};

async function createProvider(overrides: Record<string, unknown> = {}) {
  return Provider.create({
    name: `p-${Math.random().toString(36).slice(2)}`,
    ...userProviderBase,
    tenantId,
    workspaceId: ws1Id,
    ...overrides,
  });
}

async function createGlobalModel(input: {
  name: string;
  provider: mongoose.Types.ObjectId;
  pricing?: Record<string, unknown> | null;
  isEnabled?: boolean;
  sortOrder?: number;
  createdAt?: Date;
}) {
  return Model.create({
    providerId: input.provider,
    name: input.name,
    scope: 'global',
    isEnabled: input.isEnabled ?? true,
    sortOrder: input.sortOrder ?? 0,
    pricing:
      input.pricing === undefined
        ? { inputPerMillion: 100, cachedInputPerMillion: 0, outputPerMillion: 100, isBillable: true }
        : input.pricing,
    ...(input.createdAt ? { createdAt: input.createdAt } : {}),
  });
}

async function createUserModel(input: {
  name: string;
  provider: mongoose.Types.ObjectId;
  tenantId?: mongoose.Types.ObjectId;
  workspaceId?: mongoose.Types.ObjectId;
  isEnabled?: boolean;
  sortOrder?: number;
  createdAt?: Date;
}) {
  return Model.create({
    providerId: input.provider,
    name: input.name,
    scope: 'user',
    isCustom: true,
    isEnabled: input.isEnabled ?? true,
    sortOrder: input.sortOrder ?? 0,
    tenantId: input.tenantId ?? tenantId,
    workspaceId: input.workspaceId ?? ws1Id,
    pricing: null,
    ...(input.createdAt ? { createdAt: input.createdAt } : {}),
  });
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-bot-model-catalog-test'));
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

describe('BotModelCatalogService', () => {
  it('throws workspace not found without workspace context', async () => {
    await expect(botModelCatalog.listCandidates()).rejects.toThrow('workspace not found');
  });

  it('lists only callable winners in gateway order with mapped pricing and preassembled provider', async () => {
    const globalProvider = await createProvider({
      name: 'global-provider',
      scope: 'global',
      tenantId: null,
      workspaceId: null,
    });
    const userProvider = await createProvider({ name: 'user-provider' });
    const disabledProvider = await createProvider({ name: 'off', isEnabled: false });
    await createGlobalModel({ name: 'g-free', provider: globalProvider._id, pricing: { isBillable: false, inputPerMillion: 0, cachedInputPerMillion: 0, outputPerMillion: 0 }, sortOrder: 0 });
    await createGlobalModel({ name: 'g-priced', provider: globalProvider._id, sortOrder: 5 });
    await createGlobalModel({ name: 'g-unpriced', provider: globalProvider._id, pricing: null });
    await createGlobalModel({ name: 'g-bad-provider', provider: disabledProvider._id });
    await createGlobalModel({ name: 'g-disabled', provider: globalProvider._id, isEnabled: false });
    await createUserModel({ name: 'u-visible', provider: userProvider._id, sortOrder: 0 });
    await createUserModel({ name: 'u-disabled', provider: userProvider._id, isEnabled: false });
    await createUserModel({ name: 'u-other-ws', provider: userProvider._id, workspaceId: ws2Id });

    await runWithWorkspace(ctx, async () => {
      const candidates = await botModelCatalog.listCandidates();
      expect(candidates.map((c) => c.name)).toEqual(['g-free', 'g-priced', 'u-visible']);
      const priced = candidates.find((c) => c.name === 'g-priced')!;
      expect(priced.pricing).toEqual({
        inputPerMillion: 1,
        cachedInputPerMillion: 0,
        outputPerMillion: 1,
        isBillable: true,
      });
      const global = candidates.find((c) => c.name === 'g-free')!;
      expect(global.provider).toBeNull();
      expect(global.scope).toBe('global');
      const user = candidates.find((c) => c.name === 'u-visible')!;
      expect(user.provider).toMatchObject({ id: String(userProvider._id), name: 'user-provider', isEnabled: true, scope: 'user' });
      expect(user.scope).toBe('user');
      expect(user.workspaceId).toBe(String(ws1Id));
    });
  });

  it('returns empty catalog without errors and makes no individual provider queries', async () => {
    await runWithWorkspace(ctx, async () => {
      await expect(botModelCatalog.listCandidates()).resolves.toEqual([]);
    });
    const providerFind = vi.spyOn(Provider, 'find');
    const providerFindOne = vi.spyOn(Provider, 'findOne');
    const globalProvider = await createProvider({ scope: 'global', tenantId: null, workspaceId: null });
    const userProvider = await createProvider({});
    await createGlobalModel({ name: 'g1', provider: globalProvider._id });
    await createUserModel({ name: 'u1', provider: userProvider._id });
    await runWithWorkspace(ctx, async () => {
      await botModelCatalog.listCandidates();
    });
    expect(providerFindOne).not.toHaveBeenCalled();
    expect(providerFind).toHaveBeenCalledTimes(1);
  });

  it('distinguishes invisible vs visible-unavailable on save validation and runtime winnerId codes', async () => {
    const globalProvider = await createProvider({ scope: 'global', tenantId: null, workspaceId: null });
    const userProvider = await createProvider({});
    const disabledProvider = await createProvider({ isEnabled: false });
    const unpricedGlobal = await createGlobalModel({ name: 'unpriced-global', provider: globalProvider._id, pricing: null });
    const shadowedUser = await createUserModel({ name: 'unpriced-global', provider: userProvider._id });
    const disabledModel = await createUserModel({ name: 'disabled-model', provider: userProvider._id, isEnabled: false });
    const badProviderModel = await createUserModel({ name: 'bad-provider', provider: disabledProvider._id });
    const otherWsModel = await createUserModel({ name: 'other-ws', provider: userProvider._id, workspaceId: ws2Id });
    const otherTenantProvider = await createProvider({ tenantId: otherTenantId });
    const otherTenantModel = await createUserModel({ name: 'other-tenant', provider: otherTenantProvider._id, tenantId: otherTenantId });

    await runWithWorkspace(ctx, async () => {
      await expect(botModelCatalog.validateDefaultModel('not-an-objectid')).rejects.toThrow('model not found');
      await expect(botModelCatalog.validateDefaultModel(String(otherWsModel._id))).rejects.toThrow('model not found');
      await expect(botModelCatalog.validateDefaultModel(String(otherTenantModel._id))).rejects.toThrow('model not found');
      await expect(botModelCatalog.validateDefaultModel(String(disabledModel._id))).rejects.toMatchObject({ message: 'MODEL_UNAVAILABLE', extensions: { code: 'MODEL_UNAVAILABLE' } });
      await expect(botModelCatalog.validateDefaultModel(String(badProviderModel._id))).rejects.toThrow('MODEL_UNAVAILABLE');
      await expect(botModelCatalog.validateDefaultModel(String(unpricedGlobal._id))).rejects.toThrow('MODEL_UNAVAILABLE');
      await expect(botModelCatalog.validateDefaultModel(String(shadowedUser._id))).rejects.toThrow('MODEL_UNAVAILABLE');

      await expect(botModelCatalog.resolveRuntimeModel(String(disabledModel._id))).rejects.toMatchObject({ code: 'MODEL_NOT_FOUND' });
      await expect(botModelCatalog.resolveRuntimeModel(String(otherWsModel._id))).rejects.toMatchObject({ code: 'MODEL_NOT_FOUND' });
      await expect(botModelCatalog.resolveRuntimeModel(String(unpricedGlobal._id))).rejects.toMatchObject({ code: 'MODEL_NOT_PRICED' });
      await expect(botModelCatalog.resolveRuntimeModel(String(shadowedUser._id))).rejects.toMatchObject({ code: 'MODEL_NOT_FOUND' });
      await expect(botModelCatalog.resolveRuntimeModel(null)).rejects.toBeInstanceOf(ModelResolutionError);
      await expect(botModelCatalog.resolveRuntimeModel(null)).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    });
  });

  it('resolves explicit callable model and first candidate when no default model', async () => {
    const provider = await createProvider({});
    const callable = await createUserModel({ name: 'u-callable', provider: provider._id });
    await runWithWorkspace(ctx, async () => {
      await expect(botModelCatalog.resolveRuntimeModel(String(callable._id))).resolves.toMatchObject({
        id: String(callable._id),
        name: 'u-callable',
      });
      await expect(botModelCatalog.resolveRuntimeModel(null)).resolves.toMatchObject({ name: 'u-callable' });
    });
  });
});
