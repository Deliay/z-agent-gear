import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createPtyCliHarnessWorkload, createPtyCliSession, trackNativeTuiFakeController,
  cleanupNativeTui, mongoDb, waitFor,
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

async function activePty(sessionId: string): Promise<string> {
  const db = await mongoDb();
  return String((await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) }))!.activePtyId);
}

describe('API-NTUI26~29 Hook 状态边沿、待办与通知', () => {
  it('API-NTUI26 Hook running/idle/needs_attention 边沿与 GraphQL 投影', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const ptyId = await activePty(sessionId);
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
    await waitFor(async () => (await gql<any>(`query($id: ID!){ session(id:$id) { status } }`, { id: sessionId }, user.token)).data?.session?.status === 'running', 5000, 'running');
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: '请确认是否继续', seq: 2 });
    const attn = await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!){ session(id:$id) { status cliAttentionActive cliAttentionMessage protocolMode } }`, { id: sessionId }, user.token);
      return r.data?.session?.cliAttentionActive === true ? r.data.session : null;
    }, 5000, 'needs_attention projection');
    expect(attn).toMatchObject({ status: 'running', cliAttentionActive: true, cliAttentionMessage: '请确认是否继续', protocolMode: 'PTY_CLI' });
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: '请确认是否继续', seq: 3 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 4 });
    await waitFor(async () => (await gql<any>(`query($id: ID!){ session(id:$id) { cliAttentionActive status } }`, { id: sessionId }, user.token)).data?.session?.cliAttentionActive === false, 5000, 'left attention');
  });

  it('API-NTUI27 非法/乱序/重复/错误控制器 Hook 拒绝且零副作用', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    const fx2 = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx); trackNativeTuiFakeController(fx2);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const ptyId = await activePty(sessionId);
    const db = await mongoDb();
    const before = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    fx2.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'busy', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: -1 });
    await waitFor(async () => true, 300, 'settle');
    const after = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    expect(after?.statusSeq).toBe(before?.statusSeq);
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) })).toBe(0);
  });

  it('API-NTUI28 cli_attention_request 待办/不设 expiresAt/幂等/收敛/通知出站', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const ptyId = await activePty(sessionId);
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: '请确认\u0007继续', seq: 2 });
    const db = await mongoDb();
    const todo = await waitFor(async () => db!.collection('todoitems').findOne({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) }), 8000, 'cli attention todo');
    expect(todo).toMatchObject({ type: 'cli_attention_request', priority: 'urgent', title: '终端 CLI 需要关注', isRead: false });
    expect((todo as any).expiresAt ?? null).toBeNull();
    expect((todo as any).cliAttentionData.message).toBe('请确认 继续');
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: '请确认 继续', seq: 3 });
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) })).toBe(1);
    const outbox = await waitFor(async () => db!.collection('notificationoutbox').findOne({ category: 'CLI_ATTENTION_REQUEST', 'payload.data.todoId': String((todo as any)._id) }), 8000, 'outbox');
    expect(outbox).toBeTruthy();
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 4 });
    await waitFor(async () => {
      const row = await db!.collection('todoitems').findOne({ _id: (todo as any)._id });
      return row?.resolution === 'accepted' ? row : null;
    }, 8000, 'todo resolved');
  });

  it('API-NTUI29 TodoItem.cliAttentionData 空对象归一、TodoType 补齐与 11 类偏好读写校验', async () => {
    const user = await createFreshUser();
    const db = await mongoDb();
    await db!.collection('todoitems').insertOne({
      userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId),
      type: 'cli_attention_request', priority: 'urgent', title: 'empty', cliAttentionData: {}, isRead: false,
      createdAt: new Date(), updatedAt: new Date(),
    });
    const list = await gql<any>(`query { getTodoList { id type cliAttentionData { sessionId attentionSeq message } data { requestId } } }`, undefined, user.token);
    expect(list.errors).toBeUndefined();
    const empty = list.data.getTodoList.find((t: any) => t.title === 'empty');
    expect(empty.cliAttentionData).toBeNull();
    const settings = await gql<any>(`query { notificationSettings { preferences { categories { category enabled } } } }`, undefined, user.token);
    const cats = settings.data.notificationSettings.preferences.categories;
    expect(cats).toHaveLength(11);
    expect(cats.find((c: any) => c.category === 'CLI_ATTENTION_REQUEST')?.enabled).toBe(true);
    const qh = { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' };
    const ten = cats.filter((c: any) => c.category !== 'CLI_ATTENTION_REQUEST');
    const bad = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category } } }`, { input: { categories: ten, quietHours: qh, webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 } } }, user.token);
    expect(bad.errors?.[0]?.message).toBe('categories must cover all 11 notification categories without duplicates');
    const ok = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category enabled } } }`, { input: { categories: cats, quietHours: qh, webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 } } }, user.token);
    expect(ok.errors).toBeUndefined();
  });
});
