import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createPtyCliHarnessWorkload, createPtyCliSession, trackNativeTuiFakeController,
  cleanupNativeTui, mongoDb, waitFor, createIdleAcpSession, openSessionStream,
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

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('API-NTUI26~29 Hook 状态边沿、待办与通知', () => {
  it('API-NTUI26 Hook running/idle/needs_attention 边沿与 GraphQL 投影', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const ptyId = await activePty(sessionId);
    const db = await mongoDb();
    const initialSeq = (await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) }))?.statusSeq ?? 0;
    const statusStream = await openSessionStream(user.token, sessionId);
    try {
      await statusStream.next((e) => e.type === 'status', 3000);
      fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
      const runningEvent = await statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId && e.data?.status === 'running', 5000);
      expect(runningEvent.data).toMatchObject({ sessionId, status: 'running' });
      const running = await waitFor(async () => {
        const r = await gql<any>(`query($id: ID!){ session(id:$id) { status statusSeq cliAttentionActive cliAttentionMessage protocolMode } }`, { id: sessionId }, user.token);
        return r.data?.session?.status === 'running' ? r.data.session : null;
      }, 5000, 'running');
      expect(running).toMatchObject({ status: 'running', cliAttentionActive: false, cliAttentionMessage: null, protocolMode: 'PTY_CLI' });
      expect(running.statusSeq).toBeGreaterThan(initialSeq);
      const seqRunning = running.statusSeq;
      // 同态重复同 seq（stale）不发布
      fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
      await sleep(200);
      await expect(statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId, 250)).rejects.toThrow('Timeout waiting for session SSE event');
      expect((await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) }))?.statusSeq).toBe(seqRunning);
      fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: '请确认是否继续', seq: 2 });
      const attnEvent = await statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId && e.data?.requiresAction === true, 5000);
      expect(attnEvent.data).toMatchObject({ sessionId, status: 'running' });
      const attn = await waitFor(async () => {
        const r = await gql<any>(`query($id: ID!){ session(id:$id) { status statusSeq cliAttentionActive cliAttentionMessage cliAttentionSeq protocolMode } }`, { id: sessionId }, user.token);
        return r.data?.session?.cliAttentionActive === true ? r.data.session : null;
      }, 5000, 'needs_attention projection');
      expect(attn).toMatchObject({ status: 'running', cliAttentionActive: true, cliAttentionMessage: '请确认是否继续', cliAttentionSeq: 2, protocolMode: 'PTY_CLI' });
      expect(attn.statusSeq).toBeGreaterThan(seqRunning);
      const seqAttn = attn.statusSeq;
      const todo2 = await waitFor(async () => await db!.collection('todoitems').findOne({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId), 'cliAttentionData.attentionSeq': 2 }), 8000, 'attention seq2 todo');
      expect(todo2).toBeTruthy();
      const outbox2 = await waitFor(async () => await db!.collection('notificationoutbox').findOne({ category: 'CLI_ATTENTION_REQUEST', 'payload.data.todoId': String((todo2 as any)._id) }), 8000, 'attention seq2 outbox');
      expect(outbox2).toBeTruthy();
      expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) })).toBe(1);
      // 同态重复（新 seq3 同 status/同关注态/同 message，duplicate_noop）：仅推进 cliAttentionSeq，不推进 statusSeq、SSE 零发布
      fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: '请确认是否继续', seq: 3 });
      await sleep(220);
      await expect(statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId, 250)).rejects.toThrow('Timeout waiting for session SSE event');
      expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(sessionId) })).toBe(1);
      const afterDuplicate = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
      expect(afterDuplicate?.cliAttentionSeq).toBe(3);
      expect(afterDuplicate?.statusSeq).toBe(seqAttn);
      fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 4 });
      const idleEvent = await statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId && e.data?.status === 'idling', 5000);
      expect(idleEvent.data).toMatchObject({ sessionId, status: 'idling' });
      const left = await waitFor(async () => {
        const r = await gql<any>(`query($id: ID!){ session(id:$id) { status statusSeq cliAttentionActive cliAttentionMessage } }`, { id: sessionId }, user.token);
        return r.data?.session?.cliAttentionActive === false ? r.data.session : null;
      }, 5000, 'left attention');
      expect(left).toMatchObject({ status: 'idling', cliAttentionActive: false, cliAttentionMessage: null });
      expect(left.statusSeq).toBeGreaterThan(seqAttn);
      const resolved2 = await waitFor(async () => {
        const row = await db!.collection('todoitems').findOne({ _id: (todo2 as any)._id });
        return row?.resolution === 'accepted' ? row : null;
      }, 8000, 'attention seq2 resolved');
      expect((resolved2 as any)?.resolvedAt).toBeTruthy();
      expect(await db!.collection('notificationoutbox').countDocuments({ category: 'CLI_ATTENTION_REQUEST', 'payload.data.sessionId': sessionId })).toBe(1);
    } finally { statusStream.close(); }
  });

  it('API-NTUI27 非法/乱序/重复/旧 ptyId/缺能力位/非字符串 message/控制字符/ended 矩阵拒绝且零副作用', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    const fx2 = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx); trackNativeTuiFakeController(fx2);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const ptyId = await activePty(sessionId);
    const acp = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: 'opencode' });
    const db = await mongoDb();
    const sessionObjectId = new mongoose.Types.ObjectId(sessionId);
    const statusStream = await openSessionStream(user.token, sessionId);
    try {
    await statusStream.next((e) => e.type === 'status', 3000);
    const before = await db!.collection('sessions').findOne({ _id: sessionObjectId });
    expect(before?.status).toBe('idling');
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': sessionObjectId })).toBe(0);
    expect(await db!.collection('notificationoutbox').countDocuments({ 'payload.data.sessionId': { $in: [sessionId, sessionObjectId] } })).toBe(0);

    // 非法集合：错误控制器/缺能力/非法 status（含空/对象）/非法 seq（负/小数/0/NaN/Infinity）/旧 ptyId/ACP 会话
    fx2.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'busy', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: '', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: { bad: true }, seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: -1 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1.5 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 0 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: Number.NaN });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: Number.POSITIVE_INFINITY });
    fx.emitHookStatus({ sessionId, ptyId: `${sessionId}:00000000-0000-4000-8000-000000000000`, status: 'running', seq: 1 });
    fx.emitHookStatus({ sessionId: acp.sessionId, ptyId: `${acp.sessionId}:00000000-0000-4000-8000-000000000000`, status: 'running', seq: 1 });
    await sleep(300);
    await expect(statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId, 250)).rejects.toThrow('Timeout waiting for session SSE event');
    const afterInvalid = await db!.collection('sessions').findOne({ _id: sessionObjectId });
    expect(afterInvalid?.statusSeq).toBe(before?.statusSeq);
    expect(afterInvalid?.status).toBe('idling');
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': sessionObjectId })).toBe(0);
    expect(await db!.collection('notificationoutbox').countDocuments({ 'payload.data.sessionId': { $in: [sessionId, sessionObjectId] } })).toBe(0);

    // 同一归属控制器 fx 上报但 ptyCliHook=false（真正覆盖 capability_missing 分支）
    fx.setPtyFeatures({ tuiAttach: true, ptyCliHook: false });
    await waitFor(async () => {
      const r = await gql<any>(`query { controllers { id ptyFeatures { tuiAttach ptyCliHook } } }`, undefined, user.token);
      return r.data?.controllers?.find((c: any) => c.id === fx.controllerId)?.ptyFeatures?.ptyCliHook === false ? true : null;
    }, 8000, 'controller ptyCliHook false');
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
    await sleep(250);
    await expect(statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId, 250)).rejects.toThrow('Timeout waiting for session SSE event');
    const afterCapMissing = await db!.collection('sessions').findOne({ _id: sessionObjectId });
    expect(afterCapMissing?.statusSeq).toBe(before?.statusSeq);
    expect(afterCapMissing?.cliAttentionSeq ?? 0).toBe(0);
    fx.setPtyFeatures({ tuiAttach: true, ptyCliHook: true });
    await waitFor(async () => {
      const r = await gql<any>(`query { controllers { id ptyFeatures { tuiAttach ptyCliHook } } }`, undefined, user.token);
      return r.data?.controllers?.find((c: any) => c.id === fx.controllerId)?.ptyFeatures?.ptyCliHook === true ? true : null;
    }, 8000, 'controller ptyCliHook true');

    // 合法 seq2 running
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 2 });
    await waitFor(async () => (await db!.collection('sessions').findOne({ _id: sessionObjectId }))?.status === 'running', 5000, 'valid seq2 running');
    const seq2Event = await statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId && e.data?.status === 'running', 3000);
    expect(seq2Event.data).toMatchObject({ sessionId, status: 'running' });
    const afterSeq2 = await db!.collection('sessions').findOne({ _id: sessionObjectId });
    const seq2 = afterSeq2?.statusSeq;
    expect(seq2).toBeGreaterThan(before?.statusSeq ?? 0);
    // 乱序旧 seq 0/1 与重复同 seq 2 丢弃
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 1 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 0 });
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 2 });
    await sleep(220);
    await expect(statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId, 250)).rejects.toThrow('Timeout waiting for session SSE event');
    expect((await db!.collection('sessions').findOne({ _id: sessionObjectId }))?.statusSeq).toBe(seq2);
    expect((await db!.collection('sessions').findOne({ _id: sessionObjectId }))?.status).toBe('running');
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': sessionObjectId })).toBe(0);
    expect(await db!.collection('notificationoutbox').countDocuments({ 'payload.data.sessionId': { $in: [sessionId, sessionObjectId] } })).toBe(0);

    // 非字符串 message：新 seq3 状态被接受且 cliAttentionMessage 归一 null
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: { bad: true }, seq: 3 });
    const nonStringMsg = await waitFor(async () => {
      const row = await db!.collection('sessions').findOne({ _id: sessionObjectId });
      return row?.cliAttentionActive === true && row?.cliAttentionSeq === 3 ? row : null;
    }, 5000, 'non-string message accepted');
    expect(nonStringMsg?.cliAttentionMessage ?? null).toBeNull();
    const attentionEvent3 = await statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId, 3000);
    expect(attentionEvent3.data).toMatchObject({ sessionId, status: 'running' });
    const todo3 = await waitFor(async () => await db!.collection('todoitems').findOne({ type: 'cli_attention_request', 'cliAttentionData.sessionId': sessionObjectId, 'cliAttentionData.attentionSeq': 3 }), 8000, 'todo seq3');
    expect(todo3).toBeTruthy();
    const outbox3 = await waitFor(async () => await db!.collection('notificationoutbox').findOne({ category: 'CLI_ATTENTION_REQUEST', 'payload.data.todoId': String((todo3 as any)._id) }), 8000, 'outbox seq3');
    expect(outbox3).toBeTruthy();
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': sessionObjectId })).toBe(1);

    // 离开关注后新周期：控制字符清洗/超长截断（seq5）
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 4 });
    await waitFor(async () => (await db!.collection('sessions').findOne({ _id: sessionObjectId }))?.cliAttentionActive === false, 5000, 'leave attention');
    const idleEvent4 = await statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId && e.data?.status === 'idling', 3000);
    expect(idleEvent4.data).toMatchObject({ sessionId, status: 'idling' });
    await waitFor(async () => (await db!.collection('todoitems').findOne({ _id: (todo3 as any)._id }))?.resolution === 'accepted', 8000, 'todo3 resolved');
    fx.emitHookStatus({ sessionId, ptyId, status: 'needs_attention', message: 'x'.repeat(800) + '\u0007\u001b[31m', seq: 5 });
    const cleaned = await waitFor(async () => {
      const row = await db!.collection('sessions').findOne({ _id: sessionObjectId });
      return row?.cliAttentionActive === true && row?.cliAttentionSeq === 5 ? row : null;
    }, 5000, 'cleaned attention');
    expect(cleaned?.cliAttentionMessage?.length ?? 0).toBeLessThanOrEqual(500);
    expect(cleaned?.cliAttentionMessage ?? '').not.toContain('\u0007');
    expect(cleaned?.cliAttentionMessage ?? '').not.toContain('\u001b');
    const attentionEvent5 = await statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId, 3000);
    expect(attentionEvent5.data).toMatchObject({ sessionId, status: 'running' });
    expect(JSON.stringify(attentionEvent5)).not.toContain('\u0007');
    expect(JSON.stringify(attentionEvent5)).not.toContain('\u001b');
    const todo5 = await waitFor(async () => await db!.collection('todoitems').findOne({ type: 'cli_attention_request', 'cliAttentionData.sessionId': sessionObjectId, 'cliAttentionData.attentionSeq': 5 }), 8000, 'todo seq5');
    expect(todo5).toBeTruthy();
    expect(String((todo5 as any).cliAttentionData?.message ?? '').length).toBeLessThanOrEqual(500);
    expect(JSON.stringify(todo5)).not.toContain('\u0007');
    expect(JSON.stringify(todo5)).not.toContain('\u001b');
    const outbox5 = await waitFor(async () => await db!.collection('notificationoutbox').findOne({ category: 'CLI_ATTENTION_REQUEST', 'payload.data.todoId': String((todo5 as any)._id) }), 8000, 'outbox seq5');
    expect(outbox5).toBeTruthy();
    expect(JSON.stringify(outbox5)).not.toContain('\u0007');
    expect(JSON.stringify(outbox5)).not.toContain('\u001b');
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': sessionObjectId })).toBe(2);
    expect(await db!.collection('notificationoutbox').countDocuments({ 'payload.data.sessionId': { $in: [sessionId, sessionObjectId] } })).toBe(2);

    // 已接受高 seq5 后快速乱序低 seq4：拒绝且状态/seq/SSE 不倒退
    fx.emitHookStatus({ sessionId, ptyId, status: 'idle', seq: 4 });
    await sleep(220);
    await expect(statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId, 250)).rejects.toThrow('Timeout waiting for session SSE event');
    const afterOutOfOrder = await db!.collection('sessions').findOne({ _id: sessionObjectId });
    expect(afterOutOfOrder?.cliAttentionSeq).toBe(5);
    expect(afterOutOfOrder?.status).toBe('running');
    expect(afterOutOfOrder?.cliAttentionActive).toBe(true);

    // 真实结束路径（closeSession -> cli:stop -> cli:stopped ended），非测试直写 Mongo
    const closeRes = await gql<any>(`mutation($id: ID!){ closeSession(id:$id) }`, { id: sessionId }, user.token);
    expect(closeRes.errors).toBeUndefined();
    expect(closeRes.data.closeSession).toBe(true);
    await waitFor(async () => (await db!.collection('sessions').findOne({ _id: sessionObjectId }))?.status === 'ended', 8000, 'close session ended');
    expect((await db!.collection('sessions').findOne({ _id: sessionObjectId }))?.activePtyId ?? null).toBeNull();
    const endedEvent = await statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId && e.data?.status === 'ended', 5000);
    expect(endedEvent.data).toMatchObject({ sessionId, status: 'ended' });
    const endedBefore = await db!.collection('sessions').findOne({ _id: sessionObjectId });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 9 });
    await sleep(220);
    await expect(statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId, 250)).rejects.toThrow('Timeout waiting for session SSE event');
    const endedAfter = await db!.collection('sessions').findOne({ _id: sessionObjectId });
    expect(endedAfter?.statusSeq).toBe(endedBefore?.statusSeq);
    expect(endedAfter?.status).toBe('ended');
    expect(await db!.collection('todoitems').countDocuments({ type: 'cli_attention_request', 'cliAttentionData.sessionId': sessionObjectId })).toBe(2);
    expect(await db!.collection('notificationoutbox').countDocuments({ 'payload.data.sessionId': { $in: [sessionId, sessionObjectId] } })).toBe(2);

    // resume 全流程：真实 resumeSession -> 新 pty/activePtyId 清空旧值 -> 旧 pty Hook 拒绝 -> 新 pty seq1 端到端
    const resume = await gql<any>(`mutation($id: ID!){ resumeSession(id:$id) { success status error } }`, { id: sessionId }, user.token);
    expect(resume.errors).toBeUndefined();
    expect(resume.data.resumeSession).toMatchObject({ success: true, status: 'connecting' });
    const resumedDoc = await waitFor(async () => {
      const row = await db!.collection('sessions').findOne({ _id: sessionObjectId });
      return row?.status === 'idling' && typeof row?.activePtyId === 'string' && row.activePtyId !== ptyId ? row : null;
    }, 10000, 'resume new activePtyId');
    expect(resumedDoc.cliAttentionSeq).toBe(0);
    expect(resumedDoc.cliAttentionActive).toBe(false);
    await statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId && e.data?.status === 'idling', 5000);
    const resumedPty = String(resumedDoc.activePtyId);
    const beforeOldPty = await db!.collection('sessions').findOne({ _id: sessionObjectId });
    fx.emitHookStatus({ sessionId, ptyId, status: 'running', seq: 1 });
    await sleep(220);
    await expect(statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId, 250)).rejects.toThrow('Timeout waiting for session SSE event');
    const afterOldPty = await db!.collection('sessions').findOne({ _id: sessionObjectId });
    expect(afterOldPty?.statusSeq).toBe(beforeOldPty?.statusSeq);
    expect(afterOldPty?.status).toBe('idling');
    expect(afterOldPty?.cliAttentionSeq).toBe(0);
    fx.emitHookStatus({ sessionId, ptyId: resumedPty, status: 'running', seq: 1 });
    const resumedHookEvent = await statusStream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId && e.data?.status === 'running', 5000);
    expect(resumedHookEvent.data).toMatchObject({ sessionId, status: 'running' });
    const afterNewPty = await db!.collection('sessions').findOne({ _id: sessionObjectId });
    expect(afterNewPty?.status).toBe('running');
    expect(afterNewPty?.cliAttentionSeq).toBe(1);

    // resume 失败终态：ended + session:status error
    const failFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { cliStartError: 'HOOK_UNAVAILABLE' });
    trackNativeTuiFakeController(failFx);
    const failSession = await createPtyCliSession({ token: user.token, controllerId: failFx.controllerId, workspaceId: failFx.workspaceId, harnessKey, waitIdling: false });
    await waitFor(async () => (await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(failSession.sessionId) }))?.status === 'ended', 8000, 'fail session initial ended');
    const failObjectId = new mongoose.Types.ObjectId(failSession.sessionId);
    const failStream = await openSessionStream(user.token, failSession.sessionId);
    try {
      await failStream.next((e) => e.type === 'status', 3000);
      const failResume = await gql<any>(`mutation($id: ID!){ resumeSession(id:$id) { success status error } }`, { id: failSession.sessionId }, user.token);
      expect(failResume.errors).toBeUndefined();
      expect(failResume.data.resumeSession).toMatchObject({ success: true, status: 'connecting' });
      const failEndedEvent = await failStream.next((e) => e.type === 'status' && e.data?.sessionId === failSession.sessionId && e.data?.status === 'ended', 8000);
      expect(failEndedEvent.data).toMatchObject({ sessionId: failSession.sessionId, status: 'ended', error: 'HOOK_UNAVAILABLE' });
      const failDoc = await db!.collection('sessions').findOne({ _id: failObjectId });
      expect(failDoc?.status).toBe('ended');
      expect(failDoc?.activePtyId ?? null).toBeNull();
    } finally { failStream.close(); }
    } finally { statusStream.close(); }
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
    // 正常强类型 cliAttentionData 文档查询完整字段
    await db!.collection('todoitems').insertOne({
      userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId),
      type: 'cli_attention_request', priority: 'urgent', title: 'typed', isRead: false,
      cliAttentionData: { sessionId: new mongoose.Types.ObjectId(), attentionSeq: 4, message: 'typed msg' },
      createdAt: new Date(), updatedAt: new Date(),
    });
    await db!.collection('todoitems').insertOne({
      userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId),
      type: 'permission_request', priority: 'high', title: 'permission', isRead: false,
      data: { requestId: 'perm-req-1', sessionId: new mongoose.Types.ObjectId(), toolCallId: 'tc-1', options: [] },
      createdAt: new Date(), updatedAt: new Date(),
    });
    const list = await gql<any>(`query { getTodoList { id type cliAttentionData { sessionId attentionSeq message } data { requestId } } }`, undefined, user.token);
    expect(list.errors).toBeUndefined();
    const empty = list.data.getTodoList.find((t: any) => t.title === 'empty');
    expect(empty.cliAttentionData).toBeNull();
    const typed = list.data.getTodoList.find((t: any) => t.title === 'typed');
    expect(typed.cliAttentionData).toMatchObject({ attentionSeq: 4, message: 'typed msg' });
    expect(typed.cliAttentionData.sessionId).toEqual(expect.any(String));
    const permissionTodo = list.data.getTodoList.find((t: any) => t.title === 'permission');
    expect(permissionTodo).toMatchObject({ type: 'permission_request', data: { requestId: 'perm-req-1' } });
    // 存量旧 10 类偏好（缺 CLI_ATTENTION_REQUEST）读侧归一为 11 类且新类 enabled=true，原有关闭值保持
    const legacyCategories = [
      'PERMISSION_REQUEST', 'ELICITATION_REQUEST', 'HARNESS_LOGIN_REQUEST', 'WORKFLOW_INTERVENTION',
      'WORKGROUP_INTERVENTION', 'SESSION_COMPLETED', 'SESSION_FAILED', 'SESSION_DISCONNECTED',
      'SESSION_REVIEW_REQUESTED', 'AUTOMATION_FAILED',
    ].map((category) => ({ category, enabled: category !== 'PERMISSION_REQUEST' }));
    await db!.collection('notificationpreferences').insertOne({
      userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId),
      categories: legacyCategories, quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' },
      webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 }, createdAt: new Date(), updatedAt: new Date(),
    });
    const settings = await gql<any>(`query { notificationSettings { preferences { categories { category enabled } } } }`, undefined, user.token);
    const cats = settings.data.notificationSettings.preferences.categories;
    expect(cats).toHaveLength(11);
    expect(cats.find((c: any) => c.category === 'CLI_ATTENTION_REQUEST')?.enabled).toBe(true);
    expect(cats.find((c: any) => c.category === 'PERMISSION_REQUEST')?.enabled).toBe(false);
    expect(new Set(cats.map((c: any) => c.category)).size).toBe(11);
    const qh = { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' };
    const ten = cats.filter((c: any) => c.category !== 'CLI_ATTENTION_REQUEST');
    const env = { quietHours: qh, webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 } };
    const prefsBeforeReject = await db!.collection('notificationpreferences').findOne({ userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId) });
    const badTen = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category } } }`, { input: { categories: ten, ...env } }, user.token);
    expect(badTen.errors?.[0]?.message).toBe('categories must cover all 11 notification categories without duplicates');
    const duplicateTwelve = [...cats, cats[0]];
    const badDup = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category } } }`, { input: { categories: duplicateTwelve, ...env } }, user.token);
    expect(badDup.errors?.[0]?.message).toBe('categories must cover all 11 notification categories without duplicates');
    const unknown = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category } } }`, { input: { categories: [{ category: 'UNKNOWN_CATEGORY', enabled: true }, ...ten], ...env } }, user.token);
    expect(unknown.errors?.length ?? 0).toBeGreaterThan(0);
    const unknownMessage = unknown.errors?.[0]?.message ?? '';
    const enumValidationMessage = 'Value "UNKNOWN_CATEGORY" does not exist in "NotificationCategory" enum';
    expect(
      unknownMessage === 'categories contains an unknown notification category' ||
      unknownMessage.includes(enumValidationMessage),
    ).toBe(true);
    expect(unknownMessage).not.toContain('categories must cover all 11 notification categories without duplicates');
    expect(await db!.collection('notificationpreferences').countDocuments({ userId: new mongoose.Types.ObjectId(user.userId), 'categories.category': 'UNKNOWN_CATEGORY' })).toBe(0);
    const prefsAfterReject = await db!.collection('notificationpreferences').findOne({ userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId) });
    expect(prefsAfterReject?.categories).toEqual(prefsBeforeReject?.categories);
    const ok = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category enabled } } }`, { input: { categories: cats, ...env } }, user.token);
    expect(ok.errors).toBeUndefined();
    // 旧 workflow_intervention TodoType 兼容查询
    await db!.collection('todoitems').insertOne({ userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId), type: 'workflow_intervention', priority: 'high', title: 'intervention', isRead: false, createdAt: new Date(), updatedAt: new Date() });
    const list2 = await gql<any>(`query { getTodoList { id type title } }`, undefined, user.token);
    expect(list2.errors).toBeUndefined();
    expect(list2.data.getTodoList.some((t: any) => t.type === 'workflow_intervention')).toBe(true);
  });
});
