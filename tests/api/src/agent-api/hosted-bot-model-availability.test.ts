import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  API_URL,
  HAS_MONGO,
  LOCAL_MODEL_BASE,
  gql,
  gqlRaw,
  gqlError,
  getDb,
  oid,
  waitFor,
  createFrontUser,
  createTeamWorkspaceFixture,
  addTeamMember,
  startBotModelMock,
  type BotModelMock,
  GET_BOT_MODEL_CANDIDATES,
  CREATE_BOT,
  UPDATE_BOT,
  GET_BOT,
  OPEN_BOT_SESSION,
  SEND_SESSION_MESSAGE,
  GET_SESSION,
  GET_SESSIONS,
  GET_SESSION_MESSAGES,
  CANCEL_GENERATION,
  seedCallableModel,
  seedGlobalModel,
  setModelCallableState,
  setProviderEnabled,
  setModelPricing,
  deleteModelFixture,
  cleanupModelFixtures,
  cleanupBotFixture,
  personalTenantAndGlobalWorkspace,
  createExtraTeamWorkspace,
  extractMessageText,
  readMessages,
  waitForIdle,
  waitForAssistantText,
  waitForErrorCode,
  sendAndWaitForError,
  sendAndWaitForReply,
  createBotFixture,
  openBotSession,
  sendMessage,
  makeSlug,
  type CallableModelRecord,
} from './hosted-bot-model-availability-support.js';

let modelMock: BotModelMock | null = null;

beforeAll(async () => {
  if (LOCAL_MODEL_BASE) {
    modelMock = await startBotModelMock();
  }
});

afterAll(async () => {
  if (modelMock) await modelMock.close();
});

type BotCandidate = {
  id: string;
  providerId: string | null;
  provider: { id: string; name: string; type: string; isEnabled: boolean } | null;
  name: string;
  isEnabled: boolean;
  sortOrder: number;
  scope: string;
  workspaceId: string | null;
  pricing: {
    inputPerMillion: number;
    cachedInputPerMillion: number;
    outputPerMillion: number;
    isBillable: boolean;
  } | null;
};

async function getCandidates(token?: string, headers?: Record<string, string>) {
  const data = await gql<{ botModelCandidates: BotCandidate[] }>(
    GET_BOT_MODEL_CANDIDATES,
    {},
    token,
    headers,
  );
  return data.botModelCandidates;
}

async function activeBillingKeys(sessionId: string): Promise<number> {
  const db = await getDb();
  return db
    .collection('billingapikeys')
    .countDocuments({ sessionId: oid(sessionId), status: 'active' });
}

/**
 * 共享测试库中是否已存在“平台 global 可调用模型”。
 * BOTM7 的空候选断言要求环境中不存在这类模型；若存在则显式 skip 并说明原因。
 */
async function hasPlatformGlobalCallableModels(): Promise<boolean> {
  const db = await getDb();
  const models = await db
    .collection('models')
    .find({ scope: 'global', isEnabled: true })
    .toArray();
  if (models.length === 0) return false;
  const providerIds = models.map((m) => m.providerId).filter(Boolean);
  const providers = await db
    .collection('providers')
    .find({ _id: { $in: providerIds } })
    .toArray();
  const providerById = new Map(providers.map((p) => [String(p._id), p]));
  return models.some((m) => {
    const provider = providerById.get(String(m.providerId));
    if (!provider || provider.isEnabled === false) return false;
    const pricing = m.pricing as Record<string, unknown> | null | undefined;
    if (!pricing || typeof pricing !== 'object') return false;
    if (pricing.isBillable === false) return true;
    return (
      Number(pricing.inputPerMillion ?? 0) > 0 ||
      Number(pricing.cachedInputPerMillion ?? 0) > 0 ||
      Number(pricing.outputPerMillion ?? 0) > 0
    );
  });
}

async function createBotAndSession(
  token: string,
  options: { slug: string; defaultModelId: string | null; headers?: Record<string, string> },
) {
  const bot = await createBotFixture(token, {
    slug: options.slug,
    defaultModelId: options.defaultModelId,
    extraHeaders: options.headers,
  });
  const sessionId = await openBotSession(token, bot.id, options.headers);
  return { bot, sessionId };
}

describe('hosted Bot model availability API (API-BOTM1~12)', () => {
  it.skipIf(!HAS_MONGO)('API-BOTM1: botModelCandidates 可调用过滤、排序、鉴权与空候选 (需 MONGODB_URI)', async () => {
    const user = await createFrontUser();
    const { tenantId, globalWorkspaceId } = await personalTenantAndGlobalWorkspace(user);
    const records: Array<CallableModelRecord | null> = [];
    try {
      // 独立无任何模型的新用户：先于本用例 global 夹具创建，确保目录为空
      const emptyUser = await createFrontUser();
      expect(await getCandidates(emptyUser.token)).toEqual([]);

      const base = { tenantId, workspaceId: globalWorkspaceId };
      const gComplete = await seedGlobalModel({
        ...base,
        name: `g-complete-${Date.now().toString(36)}`,
        pricing: 'complete',
        sortOrder: 0,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
      const gFree = await seedGlobalModel({
        ...base,
        name: `g-free-${Date.now().toString(36)}`,
        pricing: 'free',
        sortOrder: 1,
        createdAt: new Date('2026-01-02T00:00:00Z'),
      });
      const gUnpriced = await seedGlobalModel({
        ...base,
        name: `g-unpriced-${Date.now().toString(36)}`,
        pricing: null,
      });
      const gIncomplete = await seedGlobalModel({
        ...base,
        name: `g-incomplete-${Date.now().toString(36)}`,
        pricing: 'incomplete',
      });
      const gBadProvider = await seedGlobalModel({
        ...base,
        name: `g-bad-provider-${Date.now().toString(36)}`,
        providerEnabled: false,
      });
      const gDisabled = await seedGlobalModel({
        ...base,
        name: `g-disabled-${Date.now().toString(36)}`,
        isEnabled: false,
      });
      const uCallable = await seedCallableModel({
        ...base,
        name: `u-callable-${Date.now().toString(36)}`,
        pricing: null,
        sortOrder: 0,
        createdAt: new Date('2026-01-02T00:00:00Z'),
      });
      const uPriced = await seedCallableModel({
        ...base,
        name: `u-priced-${Date.now().toString(36)}`,
        pricing: 'complete',
        sortOrder: 0,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
      const uBadProvider = await seedCallableModel({
        ...base,
        name: `u-bad-provider-${Date.now().toString(36)}`,
        providerEnabled: false,
      });
      const uDisabled = await seedCallableModel({
        ...base,
        name: `u-disabled-${Date.now().toString(36)}`,
        isEnabled: false,
      });
      records.push(gComplete, gFree, gUnpriced, gIncomplete, gBadProvider, gDisabled, uCallable, uPriced, uBadProvider, uDisabled);

      const list = await getCandidates(user.token);
      expect(list.map((m) => m.id)).toEqual([
        gComplete.modelId,
        gFree.modelId,
        uPriced.modelId,
        uCallable.modelId,
      ]);
      const names = list.map((m) => m.name);
      for (const excluded of [gUnpriced, gIncomplete, gBadProvider, gDisabled, uBadProvider, uDisabled]) {
        expect(names).not.toContain(excluded.name);
      }
      const completeEntry = list.find((m) => m.id === gComplete.modelId)!;
      expect(completeEntry.pricing).toEqual({
        inputPerMillion: 1,
        cachedInputPerMillion: 0,
        outputPerMillion: 1,
        isBillable: true,
      });
      expect(completeEntry.provider).toBeNull();
      const userEntry = list.find((m) => m.id === uCallable.modelId)!;
      expect(userEntry.provider).toMatchObject({ scope: 'user', isEnabled: true });
      expect(userEntry.provider).not.toHaveProperty('endpoint');
      expect(userEntry.provider).not.toHaveProperty('encryptedCredential');
      expect(JSON.stringify(list)).not.toContain('encryptedCredential');
      expect(JSON.stringify(list)).not.toContain('sk-test');

      const unauth = await gqlRaw(GET_BOT_MODEL_CANDIDATES, {}, undefined);
      expect(unauth.errors?.[0]?.message).toBe('Not authenticated');

      const badWs = await gqlError(
        GET_BOT_MODEL_CANDIDATES,
        {},
        user.token,
        { 'x-workspace-id': new mongoose.Types.ObjectId().toString() },
      );
      expect(badWs.message).toBe('workspace not found');
    } finally {
      await cleanupModelFixtures(records);
    }
  });

  it.skipIf(!HAS_MONGO)('API-BOTM2: 同名解析 global 优先且不可调用不回退；禁用 global 不遮蔽 user (需 MONGODB_URI)', async () => {
    const user = await createFrontUser();
    const { tenantId, globalWorkspaceId } = await personalTenantAndGlobalWorkspace(user);
    const records: Array<CallableModelRecord | null> = [];
    const base = { tenantId, workspaceId: globalWorkspaceId };
    try {
      const sharedGlobal = await seedGlobalModel({ ...base, name: 'shared-x', providerEnabled: false });
      const sharedUser = await seedCallableModel({ ...base, name: 'shared-x' });
      const freeGlobal = await seedGlobalModel({ ...base, name: 'free-x', pricing: 'free' });
      const freeUser = await seedCallableModel({ ...base, name: 'free-x' });
      const offGlobal = await seedGlobalModel({ ...base, name: 'off-x', isEnabled: false });
      const offUser = await seedCallableModel({ ...base, name: 'off-x' });
      const multiYBad = await seedCallableModel({
        ...base,
        name: 'multi-y',
        sortOrder: 0,
        providerEnabled: false,
      });
      const multiYGood = await seedCallableModel({ ...base, name: 'multi-y', sortOrder: 1 });
      const multiZFirst = await seedCallableModel({
        ...base,
        name: 'multi-z',
        sortOrder: 0,
        createdAt: new Date('2025-01-01T00:00:00Z'),
      });
      const multiZSecond = await seedCallableModel({
        ...base,
        name: 'multi-z',
        sortOrder: 0,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
      records.push(
        sharedGlobal, sharedUser, freeGlobal, freeUser, offGlobal, offUser,
        multiYBad, multiYGood, multiZFirst, multiZSecond,
      );

      const list = await getCandidates(user.token);
      const names = list.map((m) => m.name);
      expect(new Set(names).size).toBe(names.length);
      expect(names).not.toContain('shared-x');
      expect(names).not.toContain('multi-y');
      const free = list.find((m) => m.name === 'free-x');
      expect(free?.id).toBe(freeGlobal.modelId);
      expect(free?.scope).toBe('global');
      expect(list.find((m) => m.name === 'off-x')?.id).toBe(offUser.modelId);
      expect(list.find((m) => m.name === 'multi-z')?.id).toBe(multiZFirst.modelId);
    } finally {
      await cleanupModelFixtures(records);
    }
  });

  it.skipIf(!HAS_MONGO)('API-BOTM3: 跨工作区/跨租户可见性与租户全局工作区共享 (需 MONGODB_URI)', async () => {
    const admin = await createFrontUser();
    const dev = await createFrontUser();
    const other = await createFrontUser();
    const fixture = await createTeamWorkspaceFixture(admin.token, admin.username, 'admin');
    await addTeamMember(fixture.tenantId, dev.username, 'developer');
    const globalHdr = { 'x-workspace-id': fixture.globalWorkspaceId };
    const w1Hdr = { 'x-workspace-id': fixture.workspaceId };
    const w2 = await createExtraTeamWorkspace(admin.token, fixture.globalWorkspaceId, `w2-${Date.now().toString(36)}`);
    const w2Hdr = { 'x-workspace-id': w2 };
    const records: Array<CallableModelRecord | null> = [];
    try {
      const gModel = await seedCallableModel({
        tenantId: fixture.tenantId,
        workspaceId: fixture.globalWorkspaceId,
        name: `g-model-${Date.now().toString(36)}`,
      });
      const w1Model = await seedCallableModel({
        tenantId: fixture.tenantId,
        workspaceId: fixture.workspaceId,
        name: `w1-model-${Date.now().toString(36)}`,
      });
      const w2Model = await seedCallableModel({
        tenantId: fixture.tenantId,
        workspaceId: w2,
        name: `w2-model-${Date.now().toString(36)}`,
      });
      const otherTenant = await personalTenantAndGlobalWorkspace(other);
      const otherModel = await seedCallableModel({
        tenantId: otherTenant.tenantId,
        workspaceId: otherTenant.globalWorkspaceId,
        name: `b-model-${Date.now().toString(36)}`,
      });
      const globalModel = await seedGlobalModel({
        tenantId: fixture.tenantId,
        workspaceId: fixture.globalWorkspaceId,
        name: `global-visible-${Date.now().toString(36)}`,
      });
      records.push(gModel, w1Model, w2Model, otherModel, globalModel);

      const w1Ids = (await getCandidates(admin.token, w1Hdr)).map((m) => m.id);
      expect(w1Ids).toContain(gModel.modelId);
      expect(w1Ids).toContain(w1Model.modelId);
      expect(w1Ids).toContain(globalModel.modelId);
      expect(w1Ids).not.toContain(w2Model.modelId);
      expect(w1Ids).not.toContain(otherModel.modelId);

      const w2Ids = (await getCandidates(admin.token, w2Hdr)).map((m) => m.id);
      expect(w2Ids).toContain(gModel.modelId);
      expect(w2Ids).toContain(w2Model.modelId);
      expect(w2Ids).not.toContain(w1Model.modelId);
      expect(w2Ids).not.toContain(otherModel.modelId);

      const gIds = (await getCandidates(admin.token, globalHdr)).map((m) => m.id);
      expect(gIds).toContain(gModel.modelId);
      expect(gIds).not.toContain(w1Model.modelId);
      expect(gIds).not.toContain(w2Model.modelId);

      const devIds = (await getCandidates(dev.token, globalHdr)).map((m) => m.id);
      expect(devIds).toContain(gModel.modelId);

      const otherIds = (await getCandidates(other.token)).map((m) => m.id);
      expect(otherIds).toContain(otherModel.modelId);
      expect(otherIds).not.toContain(gModel.modelId);
      expect(otherIds).not.toContain(w1Model.modelId);
    } finally {
      await cleanupModelFixtures(records);
    }
  });

  it.skipIf(!HAS_MONGO)('API-BOTM4: 保存校验区分 model not found / MODEL_UNAVAILABLE 且零写入 (需 MONGODB_URI)', async () => {
    const user = await createFrontUser();
    const other = await createFrontUser();
    const { tenantId, globalWorkspaceId } = await personalTenantAndGlobalWorkspace(user);
    const otherTenant = await personalTenantAndGlobalWorkspace(other);
    const base = { tenantId, workspaceId: globalWorkspaceId };
    const records: Array<CallableModelRecord | null> = [];
    const botIds: string[] = [];
    try {
      const ok = await seedCallableModel({ ...base, name: `ok-${Date.now().toString(36)}` });
      const disabled = await seedCallableModel({ ...base, name: `disabled-${Date.now().toString(36)}`, isEnabled: false });
      const badProvider = await seedCallableModel({ ...base, name: `bad-provider-${Date.now().toString(36)}`, providerEnabled: false });
      const unpricedGlobal = await seedGlobalModel({ ...base, name: `unpriced-global-${Date.now().toString(36)}`, pricing: null });
      const incompleteGlobal = await seedGlobalModel({ ...base, name: `incomplete-global-${Date.now().toString(36)}`, pricing: 'incomplete' });
      const shadowName = `shadowed-${Date.now().toString(36)}`;
      const shadowGlobal = await seedGlobalModel({ ...base, name: shadowName, pricing: null });
      const shadowUser = await seedCallableModel({ ...base, name: shadowName });
      const otherWsModel = await seedCallableModel({
        tenantId: otherTenant.tenantId,
        workspaceId: otherTenant.globalWorkspaceId,
        name: `other-ws-${Date.now().toString(36)}`,
      });
      records.push(ok, disabled, badProvider, unpricedGlobal, incompleteGlobal, shadowGlobal, shadowUser, otherWsModel);

      const db = await getDb();
      const countBots = () => db.collection('bots').countDocuments({ userId: oid(user.userId) });
      const countMem = () => db.collection('workspacebotmemories').countDocuments({ workspaceId: oid(globalWorkspaceId) });
      const beforeBots = await countBots();
      const beforeMem = await countMem();

      const expectCreateError = async (
        input: { defaultModelId: string },
        expectedMessage: string,
        expectedCode?: string,
      ) => {
        const res = await gqlRaw(
          CREATE_BOT,
          { input: { scope: 'WORKSPACE', slug: makeSlug('bad-model'), name: 'Bad Model', ...input } },
          user.token,
        );
        expect(res.errors?.[0]?.message).toBe(expectedMessage);
        if (expectedCode) expect(res.errors?.[0]?.extensions?.code).toBe(expectedCode);
        else expect(res.errors?.[0]?.extensions?.code).toBeUndefined();
      };

      for (const id of [
        'not-an-objectid',
        new mongoose.Types.ObjectId().toString(),
        otherWsModel.modelId,
      ]) {
        await expectCreateError({ defaultModelId: id }, 'model not found');
      }
      for (const id of [
        disabled.modelId,
        badProvider.modelId,
        unpricedGlobal.modelId,
        incompleteGlobal.modelId,
        shadowUser.modelId,
      ]) {
        await expectCreateError({ defaultModelId: id }, 'MODEL_UNAVAILABLE', 'MODEL_UNAVAILABLE');
      }
      expect(await countBots()).toBe(beforeBots);
      expect(await countMem()).toBe(beforeMem);

      const okBot = await createBotFixture(user.token, {
        slug: makeSlug('ok-bot'),
        defaultModelId: ok.modelId,
      });
      botIds.push(okBot.id);
      expect(okBot.defaultModelId).toBe(ok.modelId);

      const nullBot = await createBotFixture(user.token, {
        slug: makeSlug('null-bot'),
        defaultModelId: null,
      });
      botIds.push(nullBot.id);
      expect(nullBot.defaultModelId).toBeNull();
      expect(await countBots()).toBe(beforeBots + 2);

      const updateCountBots = await countBots();
      const updateCountMem = await countMem();
      const expectUpdateError = async (
        modelId: string,
        expectedMessage: string,
        expectedCode?: string,
      ) => {
        const beforeDoc = await db.collection('bots').findOne({ _id: oid(okBot.id) });
        expect(String(beforeDoc?.defaultModelId)).toBe(String(ok.modelId));
        const res = await gqlRaw(
          UPDATE_BOT,
          { id: okBot.id, input: { defaultModelId: modelId } },
          user.token,
        );
        expect(res.errors?.[0]?.message).toBe(expectedMessage);
        if (expectedCode) expect(res.errors?.[0]?.extensions?.code).toBe(expectedCode);
        else expect(res.errors?.[0]?.extensions?.code).toBeUndefined();
        const afterDoc = await db.collection('bots').findOne({ _id: oid(okBot.id) });
        expect(String(afterDoc?.defaultModelId)).toBe(String(ok.modelId));
        expect(afterDoc?.name).toBe(beforeDoc?.name);
        expect(afterDoc?.updatedAt).toEqual(beforeDoc?.updatedAt);
        expect(await countBots()).toBe(updateCountBots);
        expect(await countMem()).toBe(updateCountMem);
      };

      for (const id of [
        'not-an-objectid',
        new mongoose.Types.ObjectId().toString(),
        otherWsModel.modelId,
      ]) {
        await expectUpdateError(id, 'model not found');
      }
      for (const id of [
        disabled.modelId,
        badProvider.modelId,
        unpricedGlobal.modelId,
        incompleteGlobal.modelId,
        shadowUser.modelId,
      ]) {
        await expectUpdateError(id, 'MODEL_UNAVAILABLE', 'MODEL_UNAVAILABLE');
      }

      const beforeUnauthDoc = await db.collection('bots').findOne({ _id: oid(okBot.id) });
      const unauthUpdate = await gqlRaw(
        UPDATE_BOT,
        { id: okBot.id, input: { defaultModelId: ok.modelId } },
        undefined,
      );
      expect(unauthUpdate.errors?.[0]?.message).toBe('Not authenticated');
      const afterUnauthDoc = await db.collection('bots').findOne({ _id: oid(okBot.id) });
      expect(String(afterUnauthDoc?.defaultModelId)).toBe(String(beforeUnauthDoc?.defaultModelId));
      expect(afterUnauthDoc?.updatedAt).toEqual(beforeUnauthDoc?.updatedAt);
      expect(await countBots()).toBe(updateCountBots);

      const unchanged = await gql<{ bot: { defaultModelId: string | null } }>(
        GET_BOT,
        { id: okBot.id },
        user.token,
      );
      expect(unchanged.bot.defaultModelId).toBe(ok.modelId);

      const cleared = await gql<{ updateBot: { defaultModelId: string | null } }>(
        UPDATE_BOT,
        { id: okBot.id, input: { defaultModelId: null } },
        user.token,
      );
      expect(cleared.updateBot.defaultModelId).toBeNull();

      // 全局工作区 developer 只读 + 未认证
      const teamAdmin = await createFrontUser();
      const teamDev = await createFrontUser();
      const fixture = await createTeamWorkspaceFixture(teamAdmin.token, teamAdmin.username, 'admin');
      await addTeamMember(fixture.tenantId, teamDev.username, 'developer');
      const globalHdr = { 'x-workspace-id': fixture.globalWorkspaceId };
      const roCreate = await gqlRaw(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: makeSlug('ro-bot'), name: 'RO' } },
        teamDev.token,
        globalHdr,
      );
      expect(roCreate.errors?.[0]?.message).toBe('global workspace is read-only');
      const adminBot = await createBotFixture(teamAdmin.token, {
        slug: makeSlug('admin-ro-bot'),
        defaultModelId: null,
        extraHeaders: globalHdr,
      });
      botIds.push(adminBot.id);
      const roUpdate = await gqlRaw(
        UPDATE_BOT,
        { id: adminBot.id, input: { name: 'hack' } },
        teamDev.token,
        globalHdr,
      );
      expect(roUpdate.errors?.[0]?.message).toBe('global workspace is read-only');

      // 同租户跨工作区模型 id：对全局工作区 Bot 仍不可见 → updateBot 返回 model not found 且零写入
      const teamW2 = await createExtraTeamWorkspace(
        teamAdmin.token,
        fixture.globalWorkspaceId,
        makeSlug('bot4-w2'),
      );
      const crossWorkspaceModel = await seedCallableModel({
        tenantId: fixture.tenantId,
        workspaceId: teamW2,
        name: makeSlug('cross-ws-model'),
      });
      records.push(crossWorkspaceModel);
      const adminBotBefore = await getDb().then((d) =>
        d.collection('bots').findOne({ _id: oid(adminBot.id) }),
      );
      const crossWorkspaceUpdate = await gqlRaw(
        UPDATE_BOT,
        { id: adminBot.id, input: { defaultModelId: crossWorkspaceModel.modelId } },
        teamAdmin.token,
        globalHdr,
      );
      expect(crossWorkspaceUpdate.errors?.[0]?.message).toBe('model not found');
      expect(crossWorkspaceUpdate.errors?.[0]?.extensions?.code).toBeUndefined();
      const adminBotAfterCross = await getDb().then((d) =>
        d.collection('bots').findOne({ _id: oid(adminBot.id) }),
      );
      expect(String(adminBotAfterCross?.defaultModelId)).toBe(String(adminBotBefore?.defaultModelId));
      expect(adminBotAfterCross?.updatedAt).toEqual(adminBotBefore?.updatedAt);
      const unauth = await gqlRaw(
        CREATE_BOT,
        { input: { scope: 'WORKSPACE', slug: makeSlug('unauth'), name: 'Unauth' } },
        undefined,
      );
      expect(unauth.errors?.[0]?.message).toBe('Not authenticated');
    } finally {
      for (const id of botIds) await cleanupBotFixture(id);
      await cleanupModelFixtures(records);
    }
  });

  it.skipIf(!HAS_MONGO || !LOCAL_MODEL_BASE)(
    'API-BOTM5: 旧 Bot 不可用默认模型读取/编辑归一提交 (需 CLOUD_HOST_MODEL_BASE_URL 与 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const { tenantId, globalWorkspaceId } = await personalTenantAndGlobalWorkspace(user);
      const base = { tenantId, workspaceId: globalWorkspaceId };
      const records: Array<CallableModelRecord | null> = [];
      const botIds: string[] = [];
      try {
        const newModel = await seedGlobalModel({
          ...base,
          name: `new-${Date.now().toString(36)}`,
          pricing: 'complete',
          sortOrder: 0,
        });
        records.push(newModel);

        const assertBlockedWithoutClearing = async (
          botId: string,
          oldModel: CallableModelRecord,
          label: string,
        ) => {
          const read = await gql<{ bot: { defaultModelId: string | null } }>(
            GET_BOT,
            { id: botId },
            user.token,
          );
          expect(read.bot.defaultModelId, label).toBe(oldModel.modelId);

          const before = await getDb().then((d) =>
            d.collection('bots').findOne({ _id: oid(botId) }),
          );
          const explicitOld = await gqlRaw(
            UPDATE_BOT,
            { id: botId, input: { defaultModelId: oldModel.modelId } },
            user.token,
          );
          expect(explicitOld.errors?.[0]?.message, label).toBe('MODEL_UNAVAILABLE');
          expect(explicitOld.errors?.[0]?.extensions?.code, label).toBe('MODEL_UNAVAILABLE');
          const afterFail = await getDb().then((d) =>
            d.collection('bots').findOne({ _id: oid(botId) }),
          );
          expect(String(afterFail?.defaultModelId), label).toBe(String(before?.defaultModelId));
          expect(afterFail?.name, label).toBe(before?.name);
          expect(afterFail?.updatedAt, label).toEqual(before?.updatedAt);

          const renameOnly = await gql<{
            updateBot: { name: string; defaultModelId: string | null };
          }>(
            UPDATE_BOT,
            { id: botId, input: { name: `Renamed ${label}` } },
            user.token,
          );
          expect(renameOnly.updateBot.name).toBe(`Renamed ${label}`);
          expect(renameOnly.updateBot.defaultModelId, label).toBe(oldModel.modelId);

          const candidates = await getCandidates(user.token);
          expect(candidates.map((m) => m.id), label).not.toContain(oldModel.modelId);
        };

        const assertClearAndAutoSelect = async (botId: string, label: string) => {
          const cleared = await gql<{ updateBot: { defaultModelId: string | null } }>(
            UPDATE_BOT,
            { id: botId, input: { defaultModelId: null } },
            user.token,
          );
          expect(cleared.updateBot.defaultModelId, label).toBeNull();

          modelMock?.reset();
          modelMock?.setCallableModels([newModel.name]);
          modelMock?.setReply(`legacy normalized ok ${label}`);
          const sessionId = await openBotSession(user.token, botId);
          const reply = await sendAndWaitForReply(user.token, sessionId, 'hi', 20_000);
          expect(reply, label).toContain(`legacy normalized ok ${label}`);
          expect(modelMock?.requests[0]?.model, label).toBe(newModel.name);
        };

        // 场景 ①：user 模型被禁用
        {
          const oldDisabled = await seedCallableModel({
            ...base,
            name: `old-disabled-${Date.now().toString(36)}`,
          });
          records.push(oldDisabled);
          const bot = await createBotFixture(user.token, {
            slug: makeSlug('legacy-disabled'),
            defaultModelId: oldDisabled.modelId,
          });
          botIds.push(bot.id);
          await setModelCallableState({
            modelId: oldDisabled.modelId,
            isEnabled: false,
            scope: 'user',
          });
          await assertBlockedWithoutClearing(bot.id, oldDisabled, 'disabled');
          await assertClearAndAutoSelect(bot.id, 'disabled');
        }

        // 场景 ②：global 模型取消定价（pricing:null 与计费不完整）
        {
          const oldGlobal = await seedGlobalModel({
            ...base,
            name: `old-global-${Date.now().toString(36)}`,
            pricing: 'complete',
          });
          records.push(oldGlobal);
          const bot = await createBotFixture(user.token, {
            slug: makeSlug('legacy-unpriced'),
            defaultModelId: oldGlobal.modelId,
          });
          botIds.push(bot.id);
          await setModelPricing(oldGlobal.modelId, null, 'global');
          await assertBlockedWithoutClearing(bot.id, oldGlobal, 'pricing-null');
          await setModelPricing(oldGlobal.modelId, 'incomplete', 'global');
          await assertBlockedWithoutClearing(bot.id, oldGlobal, 'pricing-incomplete');
          await assertClearAndAutoSelect(bot.id, 'pricing');
        }

        // 场景 ③：user 模型供应商被禁用
        {
          const oldProviderOff = await seedCallableModel({
            ...base,
            name: `old-provider-off-${Date.now().toString(36)}`,
          });
          records.push(oldProviderOff);
          const bot = await createBotFixture(user.token, {
            slug: makeSlug('legacy-provider-off'),
            defaultModelId: oldProviderOff.modelId,
          });
          botIds.push(bot.id);
          await setProviderEnabled(oldProviderOff.providerId, false);
          await assertBlockedWithoutClearing(bot.id, oldProviderOff, 'provider-off');
          await assertClearAndAutoSelect(bot.id, 'provider-off');
        }
      } finally {
        for (const id of botIds) await cleanupBotFixture(id);
        await cleanupModelFixtures(records);
        modelMock?.reset();
      }
    },
  );

  it.skipIf(!HAS_MONGO || !LOCAL_MODEL_BASE)(
    'API-BOTM6: 未指定默认模型自动选型=候选第一项且跳过不可调用 global (需 CLOUD_HOST_MODEL_BASE_URL 与 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const { tenantId, globalWorkspaceId } = await personalTenantAndGlobalWorkspace(user);
      const base = { tenantId, workspaceId: globalWorkspaceId };
      const other = await createFrontUser();
      const otherTenant = await personalTenantAndGlobalWorkspace(other);
      const records: Array<CallableModelRecord | null> = [];
      const botIds: string[] = [];
      try {
        const unpriced = await seedGlobalModel({
          ...base,
          name: `g-unpriced-${Date.now().toString(36)}`,
          pricing: null,
          sortOrder: 0,
        });
        const badProv = await seedGlobalModel({
          ...base,
          name: `g-badprov-${Date.now().toString(36)}`,
          providerEnabled: false,
          sortOrder: 1,
        });
        const userCallable = await seedCallableModel({
          ...base,
          name: `u-callable-${Date.now().toString(36)}`,
          sortOrder: 0,
        });
        const globalCallable = await seedGlobalModel({
          ...base,
          name: `g-callable-${Date.now().toString(36)}`,
          sortOrder: 5,
        });
        records.push(unpriced, badProv, userCallable, globalCallable);

        const candidates = await getCandidates(user.token);
        expect(candidates[0]?.id).toBe(globalCallable.modelId);

        modelMock?.reset();
        modelMock?.setCallableModels([globalCallable.name]);
        modelMock?.setReply('global selected');
        const bot = await createBotFixture(user.token, { slug: makeSlug('auto-global'), defaultModelId: null });
        botIds.push(bot.id);
        const sessionId = await openBotSession(user.token, bot.id);
        await sendAndWaitForReply(user.token, sessionId, 'hi', 20_000);
        expect(modelMock?.requests[0]?.model).toBe(globalCallable.name);
        expect((await gql<{ bot: { defaultModelId: string | null } }>(GET_BOT, { id: bot.id }, user.token)).bot.defaultModelId).toBeNull();

        // 清理第一批夹具，确保独立用户环境无 global 可调用模型
        await cleanupModelFixtures([unpriced, badProv, userCallable, globalCallable]);

        // 独立用户仅一个可调用 user 模型
        const onlyUser = await seedCallableModel({
          tenantId: otherTenant.tenantId,
          workspaceId: otherTenant.globalWorkspaceId,
          name: `u-only-${Date.now().toString(36)}`,
          sortOrder: 0,
        });
        records.push(onlyUser);
        modelMock?.reset();
        modelMock?.setCallableModels([onlyUser.name]);
        modelMock?.setReply('user selected');
        const otherBot = await createBotFixture(other.token, { slug: makeSlug('auto-user'), defaultModelId: null });
        botIds.push(otherBot.id);
        const otherSession = await openBotSession(other.token, otherBot.id);
        await sendAndWaitForReply(other.token, otherSession, 'hi', 20_000);
        expect(modelMock?.requests[0]?.model).toBe(onlyUser.name);
      } finally {
        for (const id of botIds) await cleanupBotFixture(id);
        await cleanupModelFixtures(records);
        modelMock?.reset();
      }
    },
  );

  it.skipIf(!HAS_MONGO || !LOCAL_MODEL_BASE)(
    'API-BOTM7: 无任何可调用模型 -> MODEL_UNAVAILABLE、不请求网关、收敛 idling、历史保留 (需 CLOUD_HOST_MODEL_BASE_URL 与 MONGODB_URI)',
    async (ctx) => {
      const user = await createFrontUser();
      const { tenantId, globalWorkspaceId } = await personalTenantAndGlobalWorkspace(user);
      const base = { tenantId, workspaceId: globalWorkspaceId };
      const records: Array<CallableModelRecord | null> = [];
      const botIds: string[] = [];
      try {
        if (await hasPlatformGlobalCallableModels()) {
          ctx.skip(
            '共享测试库存在其他平台 global 可调用模型，跳过空候选断言（需隔离数据库或清理平台模型后重跑）',
          );
          return;
        }
        const unpriced = await seedGlobalModel({ ...base, name: `g-unpriced-${Date.now().toString(36)}`, pricing: null });
        const badProv = await seedGlobalModel({ ...base, name: `g-badprov-${Date.now().toString(36)}`, providerEnabled: false });
        const disabled = await seedCallableModel({ ...base, name: `u-disabled-${Date.now().toString(36)}`, isEnabled: false });
        records.push(unpriced, badProv, disabled);
        expect(await getCandidates(user.token)).toEqual([]);

        modelMock?.reset();
        modelMock?.setCallableModels([]);
        const bot = await createBotFixture(user.token, { slug: makeSlug('empty-bot'), defaultModelId: null });
        botIds.push(bot.id);
        const sessionId = await openBotSession(user.token, bot.id);
        await sendMessage(user.token, sessionId, 'hi');
        const code = await waitForErrorCode(user.token, sessionId);
        expect(code).toBe('MODEL_UNAVAILABLE');
        await waitForIdle(user.token, sessionId);
        expect(modelMock?.requests.length ?? 0).toBe(0);

        const db = await getDb();
        const sessionErrors = await db
          .collection('acpmessages')
          .find({ sessionId: oid(sessionId), type: 'error' })
          .toArray();
        expect(sessionErrors).toHaveLength(1);
        expect(sessionErrors[0].content).toEqual({ text: 'MODEL_UNAVAILABLE' });
        const sessionDoc = await db.collection('sessions').findOne({ _id: oid(sessionId) });
        expect(sessionDoc?.status).toBe('idling');
        const botDoc = await db.collection('bots').findOne({ _id: oid(bot.id) });
        expect(botDoc?.defaultModelId).toBeNull();
        const inputs = await db
          .collection('acpmessages')
          .find({ sessionId: oid(sessionId), direction: 'input', type: 'text' })
          .toArray();
        expect(inputs.length).toBeGreaterThanOrEqual(1);

        await sendAndWaitForError(user.token, sessionId, 'again', 'MODEL_UNAVAILABLE');
        expect(modelMock?.requests.length ?? 0).toBe(0);
        expect((await readMessages(user.token, sessionId)).filter((m) => m.type === 'error').length).toBeGreaterThanOrEqual(2);
      } finally {
        for (const id of botIds) await cleanupBotFixture(id);
        await cleanupModelFixtures(records);
        modelMock?.reset();
      }
    },
  );

  it.skipIf(!HAS_MONGO || !LOCAL_MODEL_BASE)(
    'API-BOTM8: 后台变更导致显式默认模型不可用/未定价的运行时分类 (需 CLOUD_HOST_MODEL_BASE_URL 与 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const { tenantId, globalWorkspaceId } = await personalTenantAndGlobalWorkspace(user);
      const base = { tenantId, workspaceId: globalWorkspaceId };
      const records: Array<CallableModelRecord | null> = [];
      const botIds: string[] = [];
      try {
        const mDisable = await seedCallableModel({ ...base, name: `m-disable-${Date.now().toString(36)}` });
        const mDelete = await seedCallableModel({ ...base, name: `m-delete-${Date.now().toString(36)}` });
        const mProvider = await seedCallableModel({ ...base, name: `m-provider-${Date.now().toString(36)}` });
        const mUnpriced = await seedGlobalModel({ ...base, name: `m-unpriced-${Date.now().toString(36)}`, pricing: 'complete' });
        const mShadow = await seedCallableModel({ ...base, name: `m-shadow-${Date.now().toString(36)}` });
        const mFree = await seedGlobalModel({ ...base, name: `m-free-${Date.now().toString(36)}`, pricing: 'free' });
        records.push(mDisable, mDelete, mProvider, mUnpriced, mShadow, mFree);

        const botDisable = await createBotFixture(user.token, { slug: makeSlug('d-disable'), defaultModelId: mDisable.modelId });
        const botDelete = await createBotFixture(user.token, { slug: makeSlug('d-delete'), defaultModelId: mDelete.modelId });
        const botProvider = await createBotFixture(user.token, { slug: makeSlug('d-provider'), defaultModelId: mProvider.modelId });
        const botUnpriced = await createBotFixture(user.token, { slug: makeSlug('d-unpriced'), defaultModelId: mUnpriced.modelId });
        const botShadow = await createBotFixture(user.token, { slug: makeSlug('d-shadow'), defaultModelId: mShadow.modelId });
        const botFree = await createBotFixture(user.token, { slug: makeSlug('d-free'), defaultModelId: mFree.modelId });
        botIds.push(botDisable.id, botDelete.id, botProvider.id, botUnpriced.id, botShadow.id, botFree.id);

        const expectFailure = async (botId: string, expected: string, mutate: () => Promise<void>) => {
          const sessionId = await openBotSession(user.token, botId);
          modelMock?.reset();
          modelMock?.setCallableModels([]);
          await mutate();
          const code = await sendAndWaitForError(user.token, sessionId, 'hi', expected);
          expect(code).toBe(expected);
          expect(modelMock?.requests.length ?? 0).toBe(0);
          return sessionId;
        };

        await expectFailure(botDisable.id, 'MODEL_NOT_FOUND', async () => {
          await setModelCallableState({ modelId: mDisable.modelId, isEnabled: false, scope: 'user' });
        });
        await expectFailure(botDelete.id, 'MODEL_NOT_FOUND', async () => {
          await deleteModelFixture(mDelete.modelId);
        });
        await expectFailure(botProvider.id, 'MODEL_NOT_FOUND', async () => {
          await setProviderEnabled(mProvider.providerId, false);
        });
        await expectFailure(botUnpriced.id, 'MODEL_NOT_PRICED', async () => {
          await setModelPricing(mUnpriced.modelId, null, 'global');
        });
        await setModelPricing(mUnpriced.modelId, 'incomplete', 'global');
        {
          const sessionId = await openBotSession(user.token, botUnpriced.id);
          await sendAndWaitForError(user.token, sessionId, 'again', 'MODEL_NOT_PRICED');
        }
        await expectFailure(botShadow.id, 'MODEL_NOT_FOUND', async () => {
          // 同名启用但未定价的 global 遮蔽已保存的可调用 user 模型
          const shadowGlobal = await seedGlobalModel({
            ...base,
            name: mShadow.name,
            pricing: null,
          });
          records.push(shadowGlobal);
        });

        // 非计费有 pricing 可成功
        {
          const sessionId = await openBotSession(user.token, botFree.id);
          modelMock?.reset();
          modelMock?.setCallableModels([mFree.name]);
          modelMock?.setReply('free model ok');
          expect(await sendAndWaitForReply(user.token, sessionId, 'hi')).toContain('free model ok');
          expect(modelMock?.requests[0]?.model).toBe(mFree.name);
        }

        // 恢复可调用状态后可继续对话
        await setModelCallableState({ modelId: mDisable.modelId, isEnabled: true, scope: 'user' });
        {
          const sessionId = await openBotSession(user.token, botDisable.id);
          modelMock?.reset();
          modelMock?.setCallableModels([mDisable.name]);
          modelMock?.setReply('restored ok');
          expect(await sendAndWaitForReply(user.token, sessionId, 'restore')).toContain('restored ok');
        }
      } finally {
        for (const id of botIds) await cleanupBotFixture(id);
        await cleanupModelFixtures(records);
        modelMock?.reset();
      }
    },
  );

  it.skipIf(!HAS_MONGO || !LOCAL_MODEL_BASE)(
    'API-BOTM9: 网关 404/400/402/429/5xx/未知错误的会话透传与收敛 (需 CLOUD_HOST_MODEL_BASE_URL 与 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const { tenantId, globalWorkspaceId } = await personalTenantAndGlobalWorkspace(user);
      const base = { tenantId, workspaceId: globalWorkspaceId };
      const records: Array<CallableModelRecord | null> = [];
      const botIds: string[] = [];
      try {
        const model = await seedGlobalModel({ ...base, name: `gw-model-${Date.now().toString(36)}`, pricing: 'complete' });
        records.push(model);
        modelMock?.reset();
        modelMock?.setCallableModels([model.name]);
        const bot = await createBotFixture(user.token, { slug: makeSlug('gw-errors'), defaultModelId: model.modelId });
        botIds.push(bot.id);
        const sessionId = await openBotSession(user.token, bot.id);

        const cases: Array<{
          label: string;
          error: { status: number; code: string; type?: string; message?: string };
          expected: string;
        }> = [
          { label: '404 model_not_found', error: { status: 404, code: 'model_not_found' }, expected: 'MODEL_NOT_FOUND' },
          { label: '400 model_not_priced', error: { status: 400, code: 'model_not_priced' }, expected: 'MODEL_NOT_PRICED' },
          { label: '402 insufficient_quota', error: { status: 402, code: 'insufficient_quota' }, expected: 'INSUFFICIENT_BALANCE' },
          { label: '429 rate_limit_exceeded', error: { status: 429, code: 'rate_limit_exceeded', type: 'rate_limit_error' }, expected: 'MODEL_UNAVAILABLE' },
          { label: '500 provider_credential_error', error: { status: 500, code: 'provider_credential_error', type: 'server_error' }, expected: 'MODEL_UNAVAILABLE' },
          { label: '400 invalid_request', error: { status: 400, code: 'invalid_request', type: 'invalid_request_error' }, expected: 'MODEL_UNAVAILABLE' },
        ];

        const db = await getDb();
        for (const testCase of cases) {
          modelMock?.setHttpError({ ...testCase.error, times: 1 });
          const code = await sendAndWaitForError(
            user.token,
            sessionId,
            testCase.label,
            testCase.expected,
          );
          expect(code, testCase.label).toBe(testCase.expected);
          const status = await gql<{ session: { status: string } }>(GET_SESSION, { id: sessionId }, user.token);
          expect(status.session.status).toBe('idling');

          const dbErrors = await db
            .collection('acpmessages')
            .find({ sessionId: oid(sessionId), type: 'error' })
            .sort({ createdAt: 1 })
            .toArray();
          expect(dbErrors.length).toBeGreaterThanOrEqual(1);
          const last = dbErrors[dbErrors.length - 1];
          expect(last.content).toEqual({ text: testCase.expected });
          expect(String(last.messageId ?? '')).toMatch(/^hosted:error:/);
          const serialized = JSON.stringify(dbErrors);
          expect(serialized).not.toContain('mock gateway');
          expect(serialized).not.toContain('sk-');
        }

        modelMock?.setHttpError(null);
        modelMock?.setMode('text');
        modelMock?.setReply('recovered after errors');
        expect(await sendAndWaitForReply(user.token, sessionId, 'final ok')).toContain('recovered after errors');
      } finally {
        for (const id of botIds) await cleanupBotFixture(id);
        await cleanupModelFixtures(records);
        modelMock?.reset();
      }
    },
  );

  it.skipIf(!HAS_MONGO || !LOCAL_MODEL_BASE)(
    'API-BOTM10: 错误轮次后继续对话、Key 无残留、取消仍为 notice (需 CLOUD_HOST_MODEL_BASE_URL 与 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const { tenantId, globalWorkspaceId } = await personalTenantAndGlobalWorkspace(user);
      const base = { tenantId, workspaceId: globalWorkspaceId };
      const records: Array<CallableModelRecord | null> = [];
      const botIds: string[] = [];
      try {
        const model = await seedGlobalModel({ ...base, name: `hold-${Date.now().toString(36)}`, pricing: 'complete' });
        records.push(model);
        modelMock?.reset();
        modelMock?.setCallableModels([model.name]);
        const bot = await createBotFixture(user.token, { slug: makeSlug('hold-bot'), defaultModelId: model.modelId });
        botIds.push(bot.id);
        const sessionId = await openBotSession(user.token, bot.id);

        modelMock?.setHttpError({ status: 404, code: 'model_not_found', times: 1 });
        expect(await sendAndWaitForError(user.token, sessionId, 'first', 'MODEL_NOT_FOUND')).toBe('MODEL_NOT_FOUND');
        expect(await activeBillingKeys(sessionId)).toBe(0);
        const sessions = await gql<{ sessions: Array<{ id: string; status: string }> }>(GET_SESSIONS, {}, user.token);
        expect(sessions.sessions.find((s) => s.id === sessionId)?.status).toBe('idling');

        modelMock?.setHttpError(null);
        modelMock?.setMode('text');
        modelMock?.setReply('continued after error');
        expect(await sendAndWaitForReply(user.token, sessionId, 'second')).toContain('continued after error');
        expect(await activeBillingKeys(sessionId)).toBe(0);

        const errorCountBeforeCancel = (await readMessages(user.token, sessionId)).filter((m) => m.type === 'error').length;
        // 取消仍写入既有「已停止生成」notice（非错误分类）
        modelMock?.setMode('slow');
        const beforeSlowOutputs = (await readMessages(user.token, sessionId)).filter(
          (m) => m.type === 'text' && m.direction === 'output',
        ).length;
        await sendMessage(user.token, sessionId, 'slow turn');
        await waitFor(
          async () =>
            (await readMessages(user.token, sessionId)).filter(
              (m) => m.type === 'text' && m.direction === 'output',
            ).length > beforeSlowOutputs,
          10_000,
          'slow turn started',
        );
        await gql(CANCEL_GENERATION, { sessionId }, user.token);
        await waitForIdle(user.token, sessionId);
        const msgs = await readMessages(user.token, sessionId);
        expect(
          msgs.some((m) => m.type === 'notice' && extractMessageText(m.content).includes('已停止生成')),
        ).toBe(true);
        expect(msgs.filter((m) => m.type === 'error').length).toBe(errorCountBeforeCancel);
        const db = await getDb();
        const notices = await db
          .collection('acpmessages')
          .find({ sessionId: oid(sessionId), type: 'notice' })
          .toArray();
        expect(notices.length).toBeGreaterThanOrEqual(1);
      } finally {
        for (const id of botIds) await cleanupBotFixture(id);
        await cleanupModelFixtures(records);
        modelMock?.reset();
      }
    },
  );

  it.skipIf(!HAS_MONGO || !LOCAL_MODEL_BASE)(
    'API-BOTM11: 跨租户/跨工作区同名用户模型的候选、保存与托管调用隔离 (需 CLOUD_HOST_MODEL_BASE_URL 与 MONGODB_URI)',
    async () => {
      const teamAdmin = await createFrontUser();
      const other = await createFrontUser();
      const fixture = await createTeamWorkspaceFixture(teamAdmin.token, teamAdmin.username, 'admin');
      const w2 = await createExtraTeamWorkspace(
        teamAdmin.token,
        fixture.globalWorkspaceId,
        `iso-w2-${Date.now().toString(36)}`,
      );
      const w1Hdr = { 'x-workspace-id': fixture.workspaceId };
      const w2Hdr = { 'x-workspace-id': w2 };
      const otherTenant = await personalTenantAndGlobalWorkspace(other);
      const records: Array<CallableModelRecord | null> = [];
      const botIds: string[] = [];
      try {
        const name = `same-model-${Date.now().toString(36)}`;
        const w1Model = await seedCallableModel({
          tenantId: fixture.tenantId,
          workspaceId: fixture.workspaceId,
          name,
        });
        const w2Model = await seedCallableModel({
          tenantId: fixture.tenantId,
          workspaceId: w2,
          name,
        });
        const bModel = await seedCallableModel({
          tenantId: otherTenant.tenantId,
          workspaceId: otherTenant.globalWorkspaceId,
          name,
        });
        // 当前工作区 user 模型绑定其他工作区/其他租户的 provider（provider 作用域安全回归）
        const w2ProviderCarrier = await seedCallableModel({
          tenantId: fixture.tenantId,
          workspaceId: w2,
          name: makeSlug('w2-provider-carrier'),
        });
        const crossWorkspaceProviderModel = await seedCallableModel({
          tenantId: fixture.tenantId,
          workspaceId: fixture.workspaceId,
          providerId: w2ProviderCarrier.providerId,
          name: makeSlug('cross-ws-provider-model'),
        });
        const otherProviderCarrier = await seedCallableModel({
          tenantId: otherTenant.tenantId,
          workspaceId: otherTenant.globalWorkspaceId,
          name: makeSlug('other-provider-carrier'),
        });
        const crossTenantProviderModel = await seedCallableModel({
          tenantId: fixture.tenantId,
          workspaceId: fixture.workspaceId,
          providerId: otherProviderCarrier.providerId,
          name: makeSlug('cross-tenant-provider-model'),
        });
        records.push(
          w1Model,
          w2Model,
          bModel,
          w2ProviderCarrier,
          crossWorkspaceProviderModel,
          otherProviderCarrier,
          crossTenantProviderModel,
        );

        const w1Candidates = await getCandidates(teamAdmin.token, w1Hdr);
        expect(w1Candidates.some((m) => m.id === w1Model.modelId)).toBe(true);
        expect(w1Candidates.some((m) => m.id === w2Model.modelId)).toBe(false);
        expect(w1Candidates.some((m) => m.id === bModel.modelId)).toBe(false);
        expect(w1Candidates.some((m) => m.id === crossWorkspaceProviderModel.modelId)).toBe(false);
        expect(w1Candidates.some((m) => m.id === crossTenantProviderModel.modelId)).toBe(false);
        const w2Candidates = await getCandidates(teamAdmin.token, w2Hdr);
        expect(w2Candidates.some((m) => m.id === w2Model.modelId)).toBe(true);
        expect(w2Candidates.some((m) => m.id === w1Model.modelId)).toBe(false);
        const bCandidates = await getCandidates(other.token);
        expect(bCandidates.some((m) => m.id === bModel.modelId)).toBe(true);
        expect(bCandidates.some((m) => m.id === w1Model.modelId)).toBe(false);

        for (const forbiddenId of [w2Model.modelId, bModel.modelId]) {
          const res = await gqlRaw(
            CREATE_BOT,
            { input: { scope: 'WORKSPACE', slug: makeSlug('iso-bad'), name: 'Iso Bad', defaultModelId: forbiddenId } },
            teamAdmin.token,
            w1Hdr,
          );
          expect(res.errors?.[0]?.message).toBe('model not found');
        }
        for (const crossProviderModel of [
          crossWorkspaceProviderModel,
          crossTenantProviderModel,
        ]) {
          const res = await gqlRaw(
            CREATE_BOT,
            {
              input: {
                scope: 'WORKSPACE',
                slug: makeSlug('iso-cross-provider'),
                name: 'Iso Cross Provider',
                defaultModelId: crossProviderModel.modelId,
              },
            },
            teamAdmin.token,
            w1Hdr,
          );
          expect(res.errors?.[0]?.message).toBe('MODEL_UNAVAILABLE');
          expect(res.errors?.[0]?.extensions?.code).toBe('MODEL_UNAVAILABLE');
        }

        modelMock?.reset();
        modelMock?.setCallableModels([name]);
        modelMock?.setReply('workspace scoped reply');
        const botW1 = await createBotFixture(teamAdmin.token, {
          slug: makeSlug('iso-w1'),
          defaultModelId: w1Model.modelId,
          extraHeaders: w1Hdr,
        });
        const botW2 = await createBotFixture(teamAdmin.token, {
          slug: makeSlug('iso-w2'),
          defaultModelId: w2Model.modelId,
          extraHeaders: w2Hdr,
        });
        const botB = await createBotFixture(other.token, {
          slug: makeSlug('iso-b'),
          defaultModelId: bModel.modelId,
        });
        botIds.push(botW1.id, botW2.id, botB.id);
        expect(botW1.defaultModelId).toBe(w1Model.modelId);
        expect(botW2.defaultModelId).toBe(w2Model.modelId);
        expect(botB.defaultModelId).toBe(bModel.modelId);

        const db = await getDb();
        const botW1BeforeCrossUpdate = await db
          .collection('bots')
          .findOne({ _id: oid(botW1.id) });
        for (const crossProviderModel of [
          crossWorkspaceProviderModel,
          crossTenantProviderModel,
        ]) {
          const updateRes = await gqlRaw(
            UPDATE_BOT,
            { id: botW1.id, input: { defaultModelId: crossProviderModel.modelId } },
            teamAdmin.token,
            w1Hdr,
          );
          expect(updateRes.errors?.[0]?.message).toBe('MODEL_UNAVAILABLE');
          expect(updateRes.errors?.[0]?.extensions?.code).toBe('MODEL_UNAVAILABLE');
        }
        const botW1AfterCrossUpdate = await db
          .collection('bots')
          .findOne({ _id: oid(botW1.id) });
        expect(String(botW1AfterCrossUpdate?.defaultModelId)).toBe(w1Model.modelId);
        expect(botW1AfterCrossUpdate?.updatedAt).toEqual(botW1BeforeCrossUpdate?.updatedAt);

        const s1 = await openBotSession(teamAdmin.token, botW1.id, w1Hdr);
        await sendAndWaitForReply(teamAdmin.token, s1, 'hi', 30_000, w1Hdr);
        expect(modelMock?.requests[0]?.model).toBe(name);
        const s2 = await openBotSession(teamAdmin.token, botW2.id, w2Hdr);
        await sendAndWaitForReply(teamAdmin.token, s2, 'hi', 30_000, w2Hdr);
        const sB = await openBotSession(other.token, botB.id);
        await sendAndWaitForReply(other.token, sB, 'hi');

        // 运行时：Bot 显式默认模型指向跨作用域 provider 的可见 user 模型 → MODEL_NOT_FOUND，且不请求网关
        for (const [label, crossProviderModel] of [
          ['workspace', crossWorkspaceProviderModel],
          ['tenant', crossTenantProviderModel],
        ] as const) {
          const botCross = await createBotFixture(teamAdmin.token, {
            slug: makeSlug(`iso-cross-${label}`),
            defaultModelId: null,
            extraHeaders: w1Hdr,
          });
          botIds.push(botCross.id);
          await db
            .collection('bots')
            .updateOne(
              { _id: oid(botCross.id) },
              { $set: { defaultModelId: oid(crossProviderModel.modelId) } },
            );
          modelMock?.reset();
          modelMock?.setCallableModels([name]);
          const crossSession = await openBotSession(teamAdmin.token, botCross.id, w1Hdr);
          const code = await sendAndWaitForError(
            teamAdmin.token,
            crossSession,
            'hi',
            'MODEL_NOT_FOUND',
            30_000,
            w1Hdr,
          );
          expect(code, label).toBe('MODEL_NOT_FOUND');
          expect(modelMock?.requests.length ?? 0, label).toBe(0);
        }
      } finally {
        for (const id of botIds) await cleanupBotFixture(id);
        await cleanupModelFixtures(records);
        modelMock?.reset();
      }
    },
  );

  it.skipIf(!HAS_MONGO || !LOCAL_MODEL_BASE)(
    'API-BOTM12: 真实口径 mock 回归——未定价 global 不被选中，可调用 global 被选中；mock 拒绝未登记模型 (需 CLOUD_HOST_MODEL_BASE_URL 与 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const { tenantId, globalWorkspaceId } = await personalTenantAndGlobalWorkspace(user);
      const base = { tenantId, workspaceId: globalWorkspaceId };
      const records: Array<CallableModelRecord | null> = [];
      const botIds: string[] = [];
      try {
        const lowUnpriced = await seedGlobalModel({
          ...base,
          name: `global-low-unpriced-${Date.now().toString(36)}`,
          pricing: null,
          sortOrder: 0,
        });
        const callable = await seedGlobalModel({
          ...base,
          name: `global-callable-${Date.now().toString(36)}`,
          pricing: 'complete',
          sortOrder: 5,
        });
        records.push(lowUnpriced, callable);

        const candidates = await getCandidates(user.token);
        expect(candidates[0]?.id).toBe(callable.modelId);
        expect(candidates.some((m) => m.id === lowUnpriced.modelId)).toBe(false);

        modelMock?.reset();
        modelMock?.setCallableModels([callable.name]);
        modelMock?.setReply('real integrity mock ok');

        // mock 自检：未登记模型必须返回 404 model_not_found，而非假成功
        const rejected = await fetch(`${LOCAL_MODEL_BASE}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test' },
          body: JSON.stringify({
            model: lowUnpriced.name,
            messages: [{ role: 'user', content: 'hi' }],
          }),
        });
        expect(rejected.status).toBe(404);
        expect(((await rejected.json()) as { error?: { code?: string } }).error?.code).toBe('model_not_found');
        modelMock?.reset();
        modelMock?.setCallableModels([callable.name]);
        modelMock?.setReply('real integrity mock ok');

        const bot = await createBotFixture(user.token, { slug: makeSlug('real-mock'), defaultModelId: null });
        botIds.push(bot.id);
        const sessionId = await openBotSession(user.token, bot.id);
        await sendAndWaitForReply(user.token, sessionId, 'hi', 20_000);
        expect(modelMock?.requests[0]?.model).toBe(callable.name);
      } finally {
        for (const id of botIds) await cleanupBotFixture(id);
        await cleanupModelFixtures(records);
        modelMock?.reset();
      }
    },
  );
});
