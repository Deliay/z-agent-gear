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
    const db = await mongoDb();
    const initialSeq = (await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) }))?.statusSeq ?? 0;
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
    const running = await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!){ session(id:$id) { status statusSeq cliAttentionActive cliAttentionMessage protocolMode } }`, { id: sessionId }, user.token);
      return r.data?.session?.status === 'running' ? r.data.session : null;
    }, 5000, 'running');
    expect(running).toMatchObject({ status: 'running', cliAttentionActive: false, cliAttentionMessage: null, protocolMode: 'PTY_CLI' });
    expect(running.statusSeq).toBeGreaterThan(initialSeq);
    const seqRunning = running.statusSeq;
    // 重复同态同 seq 幂等：不写库/不推进 statusSeq
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
    await waitFor(async () => true, 200, 'repeat settle');
    expect((await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) }))?.statusSeq).toBe(seqRunning);
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: '请确认是否继续', seq: 2 });
    const attn = await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!){ session(id:$id) { status statusSeq cliAttentionActive cliAttentionMessage cliAttentionSeq protocolMode } }`, { id: sessionId }, user.token);
      return r.data?.session?.cliAttentionActive === true ? r.data.session : null;
    }, 5000, 'needs_attention projection');
    expect(attn).toMatchObject({ status: 'running', cliAttentionActive: true, cliAttentionMessage: '请确认是否继续', cliAttentionSeq: 2, protocolMode: 'PTY_CLI' });
    expect(attn.statusSeq).toBeGreaterThan(seqRunning);
    const seqAttn = attn.statusSeq;
    const todoCount = await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) });
    expect(todoCount).toBe(1);
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: '请确认是否继续', seq: 2 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: '请确认是否继续', seq: 3 });
    await waitFor(async () => true, 200, 'repeat attention settle');
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) })).toBe(1);
    expect((await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) }))?.statusSeq).toBe(seqAttn);
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 4 });
    const left = await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!){ session(id:$id) { status statusSeq cliAttentionActive cliAttentionMessage } }`, { id: sessionId }, user.token);
      return r.data?.session?.cliAttentionActive === false ? r.data.session : null;
    }, 5000, 'left attention');
    expect(left).toMatchObject({ status: 'idling', cliAttentionActive: false, cliAttentionMessage: null });
    expect(left.statusSeq).toBeGreaterThan(seqAttn);
  });

  it('API-NTUI27 非法/乱序/重复/旧 ptyId/缺能力位/ended/控制字符截断矩阵拒绝且零副作用', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    const fx2 = await createNativeTuiFakeControllerWithWorkspace(user.token);
    const fxNoHook = await createNativeTuiFakeControllerWithWorkspace(user.token, { ptyFeatures: { tuiAttach: true, ptyCliHook: false } });
    trackNativeTuiFakeController(fx); trackNativeTuiFakeController(fx2); trackNativeTuiFakeController(fxNoHook);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const ptyId = await activePty(sessionId);
    const db = await mongoDb();
    const before = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    const initialTodos = await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) });
    const initialOutbox = await db!.collection('notificationoutbox').countDocuments({ 'payload.data.sessionId': { $in: [sessionId, new mongoose.Types.ObjectId(sessionId)] } });
    expect(initialTodos).toBe(0);
    expect(initialOutbox).toBe(0);
    // 非法/错误控制器/缺能力位/非法状态/非法 seq/旧 ptyId 全套：零状态、零待办、零 outbox
    fx2.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
    fxNoHook.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'busy', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: '', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: { bad: true }, seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: -1 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1.5 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId: `${sessionId}:00000000-0000-4000-8000-000000000000`, status: 'running', seq: 2 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', message: { bad: true }, seq: 1 });
    await waitFor(async () => true, 250, 'invalid matrix settle');
    const afterInvalid = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    expect(afterInvalid?.statusSeq).toBe(before?.statusSeq);
    expect(afterInvalid?.status).toBe(before?.status);
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) })).toBe(0);
    expect(await db!.collection('notificationoutbox').countDocuments({ 'payload.data.sessionId': { $in: [sessionId, new mongoose.Types.ObjectId(sessionId)] } })).toBe(0);

    // 合法 seq2 running
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 2 });
    await waitFor(async () => true, 250, 'valid seq2');
    const afterSeq2 = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    expect(afterSeq2?.status).toBe('running');
    const seq2 = afterSeq2?.statusSeq;
    // 乱序旧 seq 1 与重复同 seq 2 丢弃：statusSeq 不推进、不产生待办/outbox
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 2 });
    await waitFor(async () => true, 250, 'stale/repeat settle');
    expect((await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) }))?.statusSeq).toBe(seq2);
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) })).toBe(0);
    expect(await db!.collection('notificationoutbox').countDocuments({ 'payload.data.sessionId': { $in: [sessionId, new mongoose.Types.ObjectId(sessionId)] } })).toBe(0);

    // 合法 seq3 needs_attention：清洗控制字符/截断并仅产生 1 条待办+outbox
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: 'x'.repeat(800) + '\u0007\u001b[31m', seq: 3 });
    const cleaned = await waitFor(async () => {
      const row = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
      return row?.cliAttentionActive === true ? row : null;
    }, 5000, 'cleaned attention');
    expect(cleaned?.cliAttentionMessage?.length ?? 0).toBeLessThanOrEqual(500);
    expect(cleaned?.cliAttentionMessage ?? '').not.toContain('\u0007');
    expect(cleaned?.cliAttentionMessage ?? '').not.toContain('\u001b');
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) })).toBe(1);
    expect(await db!.collection('notificationoutbox').countDocuments({ 'payload.data.sessionId': { $in: [sessionId, new mongoose.Types.ObjectId(sessionId)] } })).toBe(1);

    // ended 后拒绝：状态/seq 不再变化
    await db!.collection('sessions').updateOne({ _id: new mongoose.Types.ObjectId(sessionId) }, { $set: { status: 'ended', cliAttentionActive: false } });
    const endedBefore = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 9 });
    await waitFor(async () => true, 250, 'ended settle');
    const endedAfter = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    expect(endedAfter?.statusSeq).toBe(endedBefore?.statusSeq);
    expect(endedAfter?.status).toBe('ended');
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
    const todoRow = todo as any;
    const sessionRow = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    expect(String(todoRow.userId)).toBe(user.userId);
    expect(String(todoRow.tenantId)).toBe(String(sessionRow?.tenantId));
    const outbox = await waitFor(async () => db!.collection('notificationoutbox').findOne({ category: 'CLI_ATTENTION_REQUEST', 'payload.data.todoId': String(todoRow._id) }), 8000, 'outbox');
    const ob = outbox as any;
    expect(ob).toBeTruthy();
    const outboxData = ob.payload?.data ?? {};
    expect(outboxData).toMatchObject({ sessionId, todoId: String(todoRow._id) });
    expect(Object.entries(outboxData).filter(([, v]) => v !== null && v !== undefined).map(([k]) => k).sort()).toEqual(['sessionId', 'todoId']);
    for (const unusedKey of ['interactionId', 'reviewId', 'workgroupId', 'memberSlug', 'automationTriggerId', 'automationRunId']) {
      expect(outboxData[unusedKey] ?? null).toBeNull();
    }
    expect(ob.payload?.title).toBe('终端 CLI 需要关注');
    expect(String(ob.payload?.summary ?? '').length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(ob)).not.toContain('pty');
    expect(ob.payload?.deepLink ?? ob.deepLink).toContain(`/sessions/${sessionId}`);
    expect(ob.category).toBe('CLI_ATTENTION_REQUEST');
    expect(ob.eventType).toBe('todo.created');
    expect(ob.eventId).toBe(`todo:${String(todoRow._id)}`);
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 4 });
    const resolved = await waitFor(async () => {
      const row = await db!.collection('todoitems').findOne({ _id: (todo as any)._id });
      return row?.resolution === 'accepted' ? row : null;
    }, 8000, 'todo resolved');
    expect((resolved as any)?.resolvedAt).toBeTruthy();
    const outboxAfterRepeat = await db!.collection('notificationoutbox').countDocuments({ category: 'CLI_ATTENTION_REQUEST', 'payload.data.sessionId': sessionId });
    expect(outboxAfterRepeat).toBe(1);
    // 新关注周期新待办/新 outbox eventId
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: '第二次关注', seq: 5 });
    const todo2 = await waitFor(async () => db!.collection('todoitems').findOne({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId), 'cliAttentionData.attentionSeq': 5 }), 8000, 'second attention todo');
    expect(String((todo2 as any)._id)).not.toBe(String(todoRow._id));
    const outbox2 = await waitFor(async () => db!.collection('notificationoutbox').findOne({ category: 'CLI_ATTENTION_REQUEST', 'payload.data.todoId': String((todo2 as any)._id) }), 8000, 'second outbox');
    expect((outbox2 as any)?.eventId).toBe(`todo:${String((todo2 as any)._id)}`);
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
    const env = { quietHours: qh, webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 } };
    const badTen = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category } } }`, { input: { categories: ten, ...env } }, user.token);
    expect(badTen.errors?.[0]?.message).toBe('categories must cover all 11 notification categories without duplicates');
    const duplicateTwelve = [...cats, cats[0]];
    const badDup = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category } } }`, { input: { categories: duplicateTwelve, ...env } }, user.token);
    expect(badDup.errors?.[0]?.message).toBe('categories must cover all 11 notification categories without duplicates');
    const unknown = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category } } }`, { input: { categories: [{ category: 'UNKNOWN_CATEGORY', enabled: true }, ...ten], ...env } }, user.token);
    expect(unknown.errors?.[0]?.message ?? '').toMatch(/UNKNOWN_CATEGORY|unknown notification category|categories contains an unknown notification category|Variable/);
    expect(await db!.collection('notificationpreferences').countDocuments({ userId: new mongoose.Types.ObjectId(user.userId), 'categories.category': 'UNKNOWN_CATEGORY' })).toBe(0);
    const ok = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category enabled } } }`, { input: { categories: cats, ...env } }, user.token);
    expect(ok.errors).toBeUndefined();
    // 旧 workflow_intervention TodoType 兼容查询
    await db!.collection('todoitems').insertOne({ userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId), type: 'workflow_intervention', priority: 'high', title: 'intervention', isRead: false, createdAt: new Date(), updatedAt: new Date() });
    const list2 = await gql<any>(`query { getTodoList { id type title } }`, undefined, user.token);
    expect(list2.errors).toBeUndefined();
    expect(list2.data.getTodoList.some((t: any) => t.type === 'workflow_intervention')).toBe(true);
  });
});
