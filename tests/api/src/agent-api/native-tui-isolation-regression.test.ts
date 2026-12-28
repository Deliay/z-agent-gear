import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createPtyCliHarnessWorkload, createIdleAcpSession, createPtyCliSession,
  trackNativeTuiFakeController, cleanupNativeTui, waitFor, agentApiBaseUrl, redis,
} from './native-tui-support.js';

let adminToken = '';
let harnessKey = '';
let cleanupHarness: (() => Promise<void>) | null = null;
beforeAll(async () => {
  adminToken = await ensureAdminLogin();
  const wl = await createPtyCliHarnessWorkload(adminToken);
  harnessKey = wl.harnessKey;
  cleanupHarness = wl.cleanup;
});
afterAll(async () => {
  if (cleanupHarness) await cleanupHarness().catch(() => undefined);
  await cleanupNativeTui();
});

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('API-NTUI30~32 隔离、降级与配置兼容回归', () => {
  it('API-NTUI30 多租户/归属隔离、管理员守卫与内部端点鉴权', async () => {
    const userA = await createFreshUser();
    const userB = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(userA.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: userA.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId });
    const ptyB = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: sessionId }, userB.token);
    expect(ptyB.errors?.[0]?.message).toBe('Session not found');
    const beginB = await gql<any>(`mutation($id: ID!){ beginSessionTerminalTakeover(sessionId:$id) { session { id } } }`, { id: sessionId }, userB.token);
    expect(beginB.errors?.[0]?.message).toBe('Session not found');
    const adminByUser = await adminGql(`mutation { upsertHarnessConfig(harnessKey: "opencode", compactCommand: "/x") { harnessKey } }`, undefined, userA.token);
    expect(adminByUser.errors?.[0]?.message).toBe('Not authenticated');
    const detail = await gql<any>(`query($id: ID!){ session(id:$id) { id } }`, { id: sessionId }, userA.token);
    expect(detail.data.session.id).toBe(sessionId);
    const support = await import('./native-tui-support.js');
    const db = await support.mongoDb();
    await db!.collection('todoitems').insertOne({ userId: new mongoose.Types.ObjectId(userA.userId), tenantId: new mongoose.Types.ObjectId(userA.tenantId), type: 'workflow_intervention', priority: 'high', title: 'secret-todo', isRead: false, createdAt: new Date(), updatedAt: new Date() });
    const otherTodos = await gql<any>(`query { getTodoList { id title } }`, undefined, userB.token);
    expect(otherTodos.errors).toBeUndefined();
    expect(otherTodos.data.getTodoList.some((t: any) => t.title === 'secret-todo')).toBe(false);
    const base = agentApiBaseUrl();
    expect((await fetch(`${base}/internal/harness-registry/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(401);
    expect((await fetch(`${base}/internal/harness-registry/cache-invalidate`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong' }, body: '{}' })).status).toBe(401);
    const forged = await (await import('./native-tui-support.js')).openPtySocket('forged-token', { waitConnect: false });
    (await import('./native-tui-support.js')).trackPtySocket(forged);
    await waitFor(async () => forged.connectError !== null, 3000, 'forged token rejected');
    expect(forged.connectError).toBeTruthy();
  });

  it('API-NTUI31 旧版控制器降级与既有 ACP/SHELL 零回归', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { omitPtyFeatures: true });
    trackNativeTuiFakeController(fx);
    const ctrls = await gql<any>(`query { controllers { id ptyAvailable ptyFeatures { tuiAttach ptyCliHook } } }`, undefined, user.token);
    const ctrl = ctrls.data.controllers.find((c: any) => c.id === fx.controllerId);
    expect(ctrl.ptyFeatures).toEqual({ tuiAttach: false, ptyCliHook: false });
    const caps = await gql<any>(`query($id: ID!){ acpCapabilities(controllerId:$id) { type tuiAttachAvailable } }`, { id: fx.controllerId }, user.token);
    expect(caps.data.acpCapabilities.every((c: any) => c.tuiAttachAvailable === false)).toBe(true);
    const beforeLease = await redis().keys(`session:takeover:*`);
    const beginRes = await gql<any>(`mutation($id: ID!){ beginSessionTerminalTakeover(sessionId:$id) { session { id } } }`, { id: (await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId })).sessionId }, user.token);
    expect(beginRes.errors?.[0]?.message).toBe('session takeover is not available');
    expect((await redis().keys(`session:takeover:*`)).sort()).toEqual(beforeLease.sort());
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId });
    const shell = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token launchMode attach ptyId } }`, { id: sessionId }, user.token);
    expect(shell.data.createSessionPtyToken).toMatchObject({ launchMode: 'SHELL', attach: false });
    const badPty = await gql<any>(`mutation($input: CreateSessionInput!){ createSession(input:$input) { session { id } } }`, { input: { controllerId: fx.controllerId, acpServerType: harnessKey, workingDirectoryId: fx.workspaceId } }, user.token);
    expect(badPty.errors?.[0]?.message).toMatch(/pty cli hook is not supported by controller|pty is not available on controller/);
  });

  it('API-NTUI32 管理端未认证/非法配置与旧调用兼容、通知偏好旧数据兼容', async () => {
    const anon = await adminGql(`mutation { adminCreateCloudWorkload(input: { name: "x", initScript: "y" }) { id } }`);
    expect(anon.errors?.[0]?.message).toBe('Not authenticated');
    for (const mutation of [
      `mutation { upsertHarnessConfig(harnessKey: "opencode", compactCommand: "/x") { harnessKey } }`,
      `mutation { adminUpdateCloudWorkload(id: "000000000000000000000000", input: { name: "x" }) { id } }`,
      `mutation { adminDeleteCloudWorkload(id: "000000000000000000000000") }`,
    ]) {
      const res = await adminGql(mutation);
      expect(res.errors?.[0]?.message).toBe('Not authenticated');
    }
    const invalidCompact = await adminGql(`mutation { upsertHarnessConfig(harnessKey: "opencode", compactCommand: "bad\ncmd") { harnessKey } }`, undefined, adminToken);
    expect(invalidCompact.errors?.[0]?.message).toMatch(/invalid compact command|invalid/);
    const oldUpsert = await adminGql<any>(`mutation { upsertHarnessConfig(harnessKey: "opencode", compactCommand: "/compact") { harnessKey compactCommand protocolMode tuiAttachCommand } }`, undefined, adminToken);
    expect(oldUpsert.errors).toBeUndefined();
    expect(oldUpsert.data.upsertHarnessConfig).toMatchObject({ harnessKey: 'opencode', compactCommand: '/compact', protocolMode: 'ACP' });
    const invalid = await adminGql(`mutation { upsertHarnessConfig(harnessKey: "not-exist", compactCommand: "/compact") { harnessKey } }`, undefined, adminToken);
    expect(invalid.errors?.[0]?.message).toBe('invalid harness key');
    const user = await createFreshUser();
    const settings = await gql<any>(`query { notificationSettings { preferences { categories { category enabled } } } }`, undefined, user.token);
    expect(settings.data.notificationSettings.preferences.categories).toHaveLength(11);
  });
});
