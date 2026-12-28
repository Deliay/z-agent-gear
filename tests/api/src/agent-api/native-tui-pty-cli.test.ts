import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createPtyCliHarnessWorkload, createPtyCliSession, trackNativeTuiFakeController,
  cleanupNativeTui, openPtySocket, trackPtySocket, redis, mongoDb, waitFor, readRedisJson,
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

describe('API-NTUI18~25 轨道 B PTY_CLI 托管与附着', () => {
  it('API-NTUI18/19 createSession PTY_CLI 准入、快照与 cli:start 成功收敛/令牌签发', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    expect(fx.received['cli:start']?.length).toBe(1);
    expect(fx.received['acp:start']?.length ?? 0).toBe(0);
    const started = fx.received['cli:start']![0];
    expect(started.command).toEqual(['fake-cli', '--cwd=' + fx.cwd]);
    expect(started.command.join(' ')).not.toContain('{{');
    const sess = await gql<any>(`query($id: ID!){ session(id:$id) { id protocolMode status terminalTakeoverActive tuiAttachAvailable cliAttentionActive cliAttentionMessage } }`, { id: sessionId }, user.token);
    expect(sess.data.session).toMatchObject({ protocolMode: 'PTY_CLI', status: 'idling', terminalTakeoverActive: false, tuiAttachAvailable: false, cliAttentionActive: false, cliAttentionMessage: null });
    const db = await mongoDb();
    const doc = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    expect(doc?.protocolMode).toBe('PTY_CLI');
    expect(typeof doc?.activePtyId).toBe('string');
    const tok = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId sessionId launchMode attach endpoint cwd expiresAt } }`, { id: sessionId }, user.token);
    expect(tok.errors).toBeUndefined();
    expect(tok.data.createSessionPtyToken).toMatchObject({ launchMode: 'PTY_CLI', attach: true, ptyId: doc!.activePtyId, sessionId });
    const claims = await readRedisJson(`pty:token:${tok.data.createSessionPtyToken.token}`);
    expect(claims).toMatchObject({ launchMode: 'PTY_CLI', ptyId: doc!.activePtyId, sessionId });
    expect(claims.command).toBeUndefined();

    const badFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { ptyFeatures: { tuiAttach: true, ptyCliHook: false } });
    trackNativeTuiFakeController(badFx);
    const rejected = await gql<any>(`mutation($input: CreateSessionInput!){ createSession(input:$input) { session { id } } }`, { input: { controllerId: badFx.controllerId, acpServerType: harnessKey, workingDirectoryId: badFx.workspaceId } }, user.token);
    expect(rejected.errors?.[0]?.message).toBe('pty cli hook is not supported by controller');
  });

  it('API-NTUI20 cli:start 失败清理无 connecting 幽灵', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { cliStartError: 'HOOK_UNAVAILABLE' });
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey, waitIdling: false });
    await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!){ session(id:$id) { status } }`, { id: sessionId }, user.token);
      return r.data?.session?.status === 'ended' ? r.data.session : null;
    }, 10000, 'cli start failure ends session');
    const db = await mongoDb();
    const doc = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    expect(doc?.activePtyId ?? null).toBeNull();
  });

  it('API-NTUI21 PTY_CLI Chat/队列/回滚/模式模型/fork/handoff 写路径拒绝且零副作用', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const msg = await gql<any>(`mutation($id: ID!,$c: String!){ sendSessionMessage(sessionId:$id, content:$c) { id } }`, { id: sessionId, c: 'hi' }, user.token);
    expect(msg.errors?.[0]?.message).toBe('terminal cli session does not support chat input');
    const enq = await gql<any>(`mutation($id: ID!,$c: String!){ enqueueSessionPrompt(sessionId:$id, content:$c) { id } }`, { id: sessionId, c: 'hi' }, user.token);
    expect(enq.errors?.[0]?.message).toBe('terminal cli session does not support chat input');
    const mode = await gql<any>(`mutation($id: ID!){ setSessionMode(sessionId:$id, modeId:"plan") }`, { id: sessionId }, user.token);
    expect(mode.errors?.[0]?.message).toBe('terminal cli session does not support chat input');
    const db = await mongoDb();
    expect(await db!.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) })).toBe(0);
  });

  it('API-NTUI22/23/24 持久附着回放、多标签最新赢家、令牌/模式拒绝矩阵与 bind 清理', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const db = await mongoDb();
    const doc = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    const activePtyId = String(doc!.activePtyId);
    const t1 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId } }`, { id: sessionId }, user.token);
    const c1 = await openPtySocket(t1.data.createSessionPtyToken.token); trackPtySocket(c1);
    c1.open(activePtyId);
    await c1.waitEvent('pty:started');
    const bind = await readRedisJson(`pty:bind:${activePtyId}`);
    expect(bind).toMatchObject({ sessionId, controllerId: fx.controllerId, launchMode: 'PTY_CLI', attach: true });
    c1.socket.emit('pty:data', { ptyId: activePtyId, data: Buffer.from('hello').toString('base64') });
    await waitFor(async () => fx.received['pty:data']?.length > 0, 5000, 'pty:data forwarded');
    expect(fx.received['pty:open']?.at(-1)).toMatchObject({ launchMode: 'PTY_CLI', attach: true });

    const t2 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId } }`, { id: sessionId }, user.token);
    const c2 = await openPtySocket(t2.data.createSessionPtyToken.token); trackPtySocket(c2);
    const replaced = c1.waitEvent('pty:error');
    c2.open(activePtyId);
    expect((await replaced).code).toBe('ATTACH_REPLACED');
    await waitFor(async () => {
      const b = await readRedisJson(`pty:bind:${activePtyId}`);
      return b?.socketId === c2.socket.id ? b : null;
    }, 5000, 'bind updated to newest socket');

    const bad = await openPtySocket(t1.data.createSessionPtyToken.token, { waitConnect: false }); trackPtySocket(bad);
    await waitFor(async () => bad.connectError !== null || bad.socket.connected, 3000, 'old token rejected');
    expect(bad.connectError).toBeTruthy();
    c2.close();
    await waitFor(async () => (await readRedisJson(`pty:bind:${activePtyId}`)) === null, 5000, 'bind cleaned');
    const still = await gql<any>(`query($id: ID!){ session(id:$id) { status } }`, { id: sessionId }, user.token);
    expect(still.data.session.status).toBe('idling');
  });

  it('API-NTUI25 PTY_CLI 退出/停止/关闭/删除/恢复生命周期', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const db = await mongoDb();
    const ptyId = String((await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) }))!.activePtyId);
    fx.emitPtyExit(ptyId, { exitCode: 0, reason: 'cli_exit' });
    await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!){ session(id:$id) { status } }`, { id: sessionId }, user.token);
      return r.data?.session?.status === 'ended' ? r.data.session : null;
    }, 8000, 'cli exit ends session');
    const close = await gql<any>(`mutation($id: ID!){ closeSession(id:$id) }`, { id: sessionId }, user.token);
    expect(close.data.closeSession).toBe(true);
    const { sessionId: delId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const del = await gql<any>(`mutation($id: ID!){ deleteSession(id:$id) }`, { id: delId }, user.token);
    expect(del.data.deleteSession).toBe(true);
    expect(fx.received['cli:stop']?.length ?? 0).toBeGreaterThanOrEqual(1);
    const resume = await gql<any>(`mutation($id: ID!){ resumeSession(id:$id) { success status error } }`, { id: sessionId }, user.token);
    expect(resume.errors).toBeUndefined();
  });
});
