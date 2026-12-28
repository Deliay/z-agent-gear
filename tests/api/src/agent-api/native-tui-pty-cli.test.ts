import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createPtyCliHarnessWorkload, createPtyCliSession, createIdleAcpSession, trackNativeTuiFakeController,
  cleanupNativeTui, openPtySocket, trackPtySocket, mongoDb, waitFor, readRedisJson,
  assertRedisKeyMissing, agentApiBaseUrl, trackSession, trackCleanup, openSessionStream,
} from './native-tui-support.js';

let adminToken = '';
let harnessKey = '';
let cleanupHarness: (() => Promise<void>) | null = null;

beforeAll(async () => {
  adminToken = await ensureAdminLogin();
  const wl = await createPtyCliHarnessWorkload(adminToken, { visibility: 'PUBLIC' });
  harnessKey = wl.harnessKey;
  cleanupHarness = wl.cleanup;
});
afterAll(async () => {
  if (cleanupHarness) await cleanupHarness().catch(() => undefined);
  await cleanupNativeTui();
});

async function sessionDoc(id: string) {
  const db = await mongoDb();
  return db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(id) });
}
async function activePty(sessionId: string): Promise<string> {
  return String((await sessionDoc(sessionId))!.activePtyId);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('API-NTUI18~25 轨道 B PTY_CLI 托管与附着（独立编号）', () => {
  it('API-NTUI18 createSession PTY_CLI 准入/快照/cli:start 完整载荷与非法分支零副作用', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey, waitIdling: false });
    await waitFor(async () => (fx.received['cli:start']?.length ?? 0) === 1, 8000, 'cli:start dispatched');
    const started = fx.received['cli:start']![0];
    expect(started).toMatchObject({
      sessionId, cwd: fx.cwd, hookEnvName: 'MY_CLI_HOOK', command: ['fake-cli', '--cwd=' + fx.cwd],
    });
    expect(started.requestId).toBeTruthy();
    expect(started.command.join(' ')).not.toContain('{{');
    expect(fx.received['acp:start']?.length ?? 0).toBe(0);
    await waitFor(async () => (await sessionDoc(sessionId))?.status === 'idling', 10000, 'pty cli idling');
    const doc = await sessionDoc(sessionId);
    expect(doc).toMatchObject({ protocolMode: 'PTY_CLI', status: 'idling', acpServerType: harnessKey });
    expect(doc?.activePtyId).toMatch(new RegExp(`^${sessionId}:[0-9a-f-]{36}$`));
    await assertRedisKeyMissing(`session:takeover:${sessionId}`);

    const before = (await mongoDb())!.collection('sessions');
    const countBefore = await before.countDocuments({ userId: new mongoose.Types.ObjectId(user.userId) });
    const badFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { ptyFeatures: { tuiAttach: true, ptyCliHook: false } });
    trackNativeTuiFakeController(badFx);
    const rejected = await gql<any>(`mutation($input: CreateSessionInput!){ createSession(input:$input) { session { id } } }`, { input: { controllerId: badFx.controllerId, acpServerType: harnessKey, workingDirectoryId: badFx.workspaceId } }, user.token);
    expect(rejected.errors?.[0]?.message).toBe('pty cli hook is not supported by controller');
    const missing = await gql<any>(`mutation($input: CreateSessionInput!){ createSession(input:$input) { session { id } } }`, { input: { controllerId: fx.controllerId, acpServerType: 'no_such_harness', workingDirectoryId: fx.workspaceId } }, user.token);
    expect(missing.errors?.[0]?.message).toMatch(/unsupported harness type|harness is not available/);
    expect(badFx.received['cli:start']?.length ?? 0).toBe(0);
    expect(await before.countDocuments({ userId: new mongoose.Types.ObjectId(user.userId) })).toBe(countBefore);
    const noPtyFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { ptyAvailable: false });
    trackNativeTuiFakeController(noPtyFx);
    const noPty = await gql<any>(`mutation($input: CreateSessionInput!){ createSession(input:$input) { session { id } } }`, { input: { controllerId: noPtyFx.controllerId, acpServerType: harnessKey, workingDirectoryId: noPtyFx.workspaceId } }, user.token);
    expect(noPty.errors?.[0]?.message).toBe('pty is not available on controller');
    const legacyFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { omitPtyFeatures: true });
    trackNativeTuiFakeController(legacyFx);
    const legacyCreate = await gql<any>(`mutation($input: CreateSessionInput!){ createSession(input:$input) { session { id } } }`, { input: { controllerId: legacyFx.controllerId, acpServerType: harnessKey, workingDirectoryId: legacyFx.workspaceId } }, user.token);
    expect(legacyCreate.errors?.[0]?.message).toBe('pty cli hook is not supported by controller');
    expect(legacyFx.received['cli:start']?.length ?? 0).toBe(0);
    const hidden = await createPtyCliHarnessWorkload(adminToken, { visibility: 'HIDDEN', visibleTenantIds: [] });
    trackCleanup(hidden.cleanup);
    const hiddenCreate = await gql<any>(`mutation($input: CreateSessionInput!){ createSession(input:$input) { session { id } } }`, { input: { controllerId: fx.controllerId, acpServerType: hidden.harnessKey, workingDirectoryId: fx.workspaceId } }, user.token);
    expect(hiddenCreate.errors?.[0]?.message).toMatch(/unsupported harness type|harness is not available/);
    expect(await before.countDocuments({ userId: new mongoose.Types.ObjectId(user.userId) })).toBe(countBefore);
  });

  it('API-NTUI19 cli:start:result 成功原子收敛、statusSeq/SSE/GraphQL 投影、令牌 claims 全字段且无 acpmessages', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { cliStartDelayMs: 150 });
    trackNativeTuiFakeController(fx);
    const created = await gql<any>(`mutation($input: CreateSessionInput!){ createSession(input:$input) { session { id status protocolMode } } }`, { input: { controllerId: fx.controllerId, acpServerType: harnessKey, workingDirectoryId: fx.workspaceId } }, user.token);
    expect(created.errors).toBeUndefined();
    const sessionId = created.data.createSession.session.id as string;
    trackSession(sessionId);
    expect(created.data.createSession.session).toMatchObject({ protocolMode: 'PTY_CLI', status: 'connecting' });
    const stream = await openSessionStream(user.token, sessionId);
    try {
      await waitFor(async () => (fx.received['cli:start']?.length ?? 0) === 1, 8000, 'cli start sent');
      const requestId = fx.received['cli:start']![0].requestId as string;
      const connectingDoc = await sessionDoc(sessionId);
      await waitFor(async () => (await sessionDoc(sessionId))?.status === 'idling', 10000, 'idling result');
      const doc = await sessionDoc(sessionId);
      expect(doc?.statusSeq).toBeGreaterThan(connectingDoc?.statusSeq ?? -1);
      expect(doc).toMatchObject({ status: 'idling', protocolMode: 'PTY_CLI', activePtyId: doc?.activePtyId });
      const resultKey = await readRedisJson(`cli:start:${requestId}`);
      expect(resultKey).toMatchObject({ requestId, sessionId, success: true, ptyId: doc!.activePtyId, cwd: fx.cwd });
      const sse = await stream.next((e) => e.type === 'status' && e.data?.sessionId === sessionId && e.data?.status === 'idling', 8000);
      expect(sse).toMatchObject({ type: 'status', data: { sessionId, status: 'idling' } });
      const sess = await gql<any>(`query($id: ID!){ session(id:$id) { id protocolMode status terminalTakeoverActive tuiAttachAvailable cliAttentionActive cliAttentionMessage } }`, { id: sessionId }, user.token);
      expect(sess.data.session).toMatchObject({ protocolMode: 'PTY_CLI', status: 'idling', terminalTakeoverActive: false, tuiAttachAvailable: false, cliAttentionActive: false, cliAttentionMessage: null });
      const tok1 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId sessionId controllerId cwd endpoint expiresAt launchMode attach } }`, { id: sessionId }, user.token);
      const tok2 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId launchMode attach } }`, { id: sessionId }, user.token);
      expect(tok1.errors).toBeUndefined();
      expect(tok1.data.createSessionPtyToken).toMatchObject({ launchMode: 'PTY_CLI', attach: true, ptyId: doc!.activePtyId, sessionId, controllerId: fx.controllerId, cwd: fx.cwd });
      expect(Date.parse(tok1.data.createSessionPtyToken.expiresAt)).toBeGreaterThan(Date.now());
      expect(tok2.data.createSessionPtyToken.token).not.toBe(tok1.data.createSessionPtyToken.token);
      expect(tok2.data.createSessionPtyToken.ptyId).toBe(doc!.activePtyId);
      const claims = await readRedisJson(`pty:token:${tok1.data.createSessionPtyToken.token}`);
      expect(claims).toMatchObject({
        launchMode: 'PTY_CLI', ptyId: doc!.activePtyId, sessionId, controllerId: fx.controllerId,
        userId: user.userId, tenantId: user.tenantId, workspaceId: String(doc?.workspaceId ?? ''), cwd: fx.cwd,
      });
      expect(claims.command).toBeUndefined();
      const db = await mongoDb();
      expect(await db!.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) })).toBe(0);
    } finally { stream.close(); }
  });

  it('API-NTUI20 cli:start 失败（HOOK_UNAVAILABLE/pty limit exceeded）清理无 connecting 幽灵且幂等语义', async () => {
    const user = await createFreshUser();
    for (const error of ['HOOK_UNAVAILABLE', 'pty limit exceeded'] as const) {
      const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { cliStartError: error });
      trackNativeTuiFakeController(fx);
      const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey, waitIdling: false });
      await waitFor(async () => (await sessionDoc(sessionId))?.status === 'ended', 10000, `cli start failure ${error}`);
      const doc = await sessionDoc(sessionId);
      expect(doc).toMatchObject({ status: 'ended', activePtyId: null });
      expect(fx.received['cli:start']?.length).toBe(1);
      expect(fx.received['acp:start']?.length ?? 0).toBe(0);
      await assertRedisKeyMissing(`session:takeover:${sessionId}`);
    }
    // 幂等：重复 resume/启动不产生并行双进程；activePtyId 始终单一
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const pty = await activePty(sessionId);
    const started = fx.received['cli:start']!.length;
    const resumeIdle = await gql<any>(`mutation($id: ID!){ resumeSession(id:$id) { success status error } }`, { id: sessionId }, user.token);
    expect(resumeIdle.errors).toBeUndefined();
    expect(resumeIdle.data.resumeSession).toMatchObject({ success: false, status: 'idling', error: 'Session is not ended' });
    expect(await activePty(sessionId)).toBe(pty);
    expect(fx.received['cli:start']!.length).toBe(started);
  });

  it('API-NTUI21 PTY_CLI Chat/队列/回滚/模式模型/fork/handoff/cancelGeneration 写路径拒绝且零副作用', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const db = await mongoDb();
    const beforeMsgs = await db!.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) });
    const calls: Array<[string, string, Record<string, unknown>]> = [
      ['send', `mutation($id: ID!,$c: String!){ sendSessionMessage(sessionId:$id, content:$c) { id } }`, { id: sessionId, c: 'hi' }],
      ['enqueue', `mutation($id: ID!,$c: String!){ enqueueSessionPrompt(sessionId:$id, content:$c) { id } }`, { id: sessionId, c: 'hi' }],
      ['steer', `mutation($id: ID!,$c: String!){ steerSession(sessionId:$id, content:$c) { id } }`, { id: sessionId, c: 'hi' }],
      ['mode', `mutation($id: ID!){ setSessionMode(sessionId:$id, modeId:"plan") }`, { id: sessionId }],
      ['model', `mutation($id: ID!){ setSessionModel(sessionId:$id, modelId:"m1") }`, { id: sessionId }],
      ['config', `mutation($id: ID!){ setSessionConfigOption(sessionId:$id, configId:"c1", value:"true") }`, { id: sessionId }],
      ['fork', `mutation($id: ID!){ forkSession(input:{sessionId:$id}) { session { id } } }`, { id: sessionId }],
      ['handoff', `mutation($id: ID!){ handoffSession(input:{sourceSessionId:$id, targetAcpServerType:"opencode"}) { session { id } } }`, { id: sessionId }],
      ['cancel', `mutation($id: ID!){ cancelGeneration(sessionId:$id) }`, { id: sessionId }],
    ];
    for (const [name, query, variables] of calls) {
      const res = await gql<any>(query, variables, user.token);
      expect(res.errors?.[0]?.message, name).toBe('terminal cli session does not support chat input');
      expect(res.errors?.[0]?.extensions?.code ?? 'BAD_USER_INPUT', name).not.toBe('INTERNAL_SERVER_ERROR');
    }
    expect(await db!.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) })).toBe(beforeMsgs);
    expect(await db!.collection('sessionqueuedprompts').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) })).toBe(0);
    expect(fx.received['acp:resume']?.length ?? 0).toBe(0);
    expect(fx.received['acp:set-mode']?.length ?? 0).toBe(0);
    expect(fx.received['acp:start']?.length ?? 0).toBe(0);
    const checkpoints = await gql<any>(`query($id: ID!){ sessionCheckpoints(sessionId:$id) { id } }`, { id: sessionId }, user.token);
    expect(checkpoints.errors).toBeUndefined();
    expect(checkpoints.data.sessionCheckpoints).toEqual([]);
  });

  it('API-NTUI22 持久附着：先回放后实时流、双向 base64/resize、浏览器断开不杀进程、重连附着', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const db = await mongoDb();
    const ptyId = await activePty(sessionId);
    const tok1 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId } }`, { id: sessionId }, user.token);
    const c1 = await openPtySocket(tok1.data.createSessionPtyToken.token); trackPtySocket(c1);
    c1.open(ptyId);
    const started = await c1.waitEvent('pty:started');
    expect(started).toMatchObject({ ptyId, launchMode: 'PTY_CLI', attached: true });
    const replay = await c1.waitEvent('pty:data');
    expect(Buffer.from(replay.data, 'base64').toString()).toContain('replay');
    expect(fx.received['pty:open']!.at(-1)).toMatchObject({ ptyId, launchMode: 'PTY_CLI', attach: true });
    expect(fx.received['pty:open']!.at(-1)).not.toHaveProperty('command');
    const bind = await readRedisJson(`pty:bind:${ptyId}`);
    expect(bind).toMatchObject({ sessionId, controllerId: fx.controllerId, launchMode: 'PTY_CLI', attach: true, socketId: c1.socket.id, userId: user.userId, tenantId: user.tenantId });
    c1.socket.emit('pty:data', { ptyId, data: Buffer.from('hello').toString('base64') });
    await waitFor(async () => (fx.received['pty:data'] ?? []).some((p: any) => Buffer.from(p.data, 'base64').toString().includes('hello')), 5000, 'data forwarded');
    fx.client.emit('pty:data', { ptyId, data: Buffer.from('live!').toString('base64') });
    const live = await c1.waitEvent('pty:data', (p: any) => Buffer.from(p.data, 'base64').toString().includes('live!'));
    expect(Buffer.from(live.data, 'base64').toString()).toContain('live!');
    c1.socket.emit('pty:resize', { ptyId, cols: 9999, rows: 0 });
    await waitFor(async () => (fx.events.some((e) => e.name === 'pty:resize-forwarded')), 5000, 'resize forwarded');
    const closeBefore = fx.received['pty:close']?.length ?? 0;
    c1.close();
    await waitFor(async () => (await readRedisJson(`pty:bind:${ptyId}`)) === null, 5000, 'bind detached');
    expect(fx.received['pty:close']?.length ?? 0).toBe(closeBefore);
    expect((await sessionDoc(sessionId))?.status).toBe('idling');
    expect(await activePty(sessionId)).toBe(ptyId);
    const reuse = await openPtySocket(tok1.data.createSessionPtyToken.token, { waitConnect: false }); trackPtySocket(reuse);
    await waitFor(async () => reuse.connectError !== null || reuse.socket.connected, 3000, 'old token rejected');
    expect(reuse.connectError).toBeTruthy();
    const tok2 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId launchMode attach } }`, { id: sessionId }, user.token);
    expect(tok2.data.createSessionPtyToken).toMatchObject({ ptyId, launchMode: 'PTY_CLI', attach: true });
    expect(tok2.data.createSessionPtyToken.token).not.toBe(tok1.data.createSessionPtyToken.token);
    const c2 = await openPtySocket(tok2.data.createSessionPtyToken.token); trackPtySocket(c2);
    c2.open(ptyId);
    expect(await c2.waitEvent('pty:started')).toMatchObject({ ptyId, attached: true, launchMode: 'PTY_CLI' });
    expect(fx.received['cli:start']?.length).toBe(1);
  });

  it('API-NTUI23 多标签最新赢家 ATTACH_REPLACED + socketId 守卫，旧断开不杀进程/不删新绑定', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const ptyId = await activePty(sessionId);
    const t1 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: sessionId }, user.token);
    const c1 = await openPtySocket(t1.data.createSessionPtyToken.token); trackPtySocket(c1);
    c1.open(ptyId); await c1.waitEvent('pty:started');
    expect((await readRedisJson(`pty:bind:${ptyId}`))?.socketId).toBe(c1.socket.id);
    const t2 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: sessionId }, user.token);
    const c2 = await openPtySocket(t2.data.createSessionPtyToken.token); trackPtySocket(c2);
    const replaced = c1.waitEvent('pty:error');
    c2.open(ptyId);
    expect((await replaced).code).toBe('ATTACH_REPLACED');
    await waitFor(async () => (await readRedisJson(`pty:bind:${ptyId}`))?.socketId === c2.socket.id, 5000, 'bind winner c2');
    expect(fx.received['cli:start']?.length).toBe(1);
    expect(fx.received['pty:close']?.length ?? 0).toBe(0);
    c2.socket.emit('pty:data', { ptyId, data: Buffer.from('winner').toString('base64') });
    await waitFor(async () => (fx.received['pty:data'] ?? []).some((p: any) => Buffer.from(p.data, 'base64').toString().includes('winner')), 5000, 'winner data forwarded');
    await sleep(150);
    expect((await readRedisJson(`pty:bind:${ptyId}`))?.socketId).toBe(c2.socket.id);
    expect((await sessionDoc(sessionId))?.status).toBe('idling');
    c2.close();
    await waitFor(async () => (await readRedisJson(`pty:bind:${ptyId}`)) === null, 5000, 'bind cleaned');
    expect(await activePty(sessionId)).toBe(ptyId);
    expect((await sessionDoc(sessionId))?.status).toBe('idling');
  });

  it('API-NTUI24 /pty launchMode/令牌错误矩阵：SESSION_MISMATCH/TOKEN_INVALID/重复消费/CLI_SESSION_NOT_RUNNING/SHELL 兼容并清理 bind', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const slowFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { cliStartDelayMs: 300 });
    trackNativeTuiFakeController(slowFx);
    const connecting = await createPtyCliSession({ token: user.token, controllerId: slowFx.controllerId, workspaceId: slowFx.workspaceId, harnessKey, waitIdling: false });
    const notRunning = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: connecting.sessionId }, user.token);
    expect(notRunning.errors?.[0]?.message).toBe('cli session is not running');
    await waitFor(async () => (await sessionDoc(connecting.sessionId))?.status === 'idling', 10000, 'slow session idling');

    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const ptyId = await activePty(sessionId);
    const bad = await openPtySocket('not-a-token', { waitConnect: false }); trackPtySocket(bad);
    await waitFor(async () => bad.connectError !== null, 3000, 'invalid token rejected');
    expect(bad.connectError?.message ?? '').not.toBe('');
    expect(bad.connectError?.message ?? '').toContain('TOKEN_INVALID');

    const tok = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId } }`, { id: sessionId }, user.token);
    const conn = await openPtySocket(tok.data.createSessionPtyToken.token); trackPtySocket(conn);
    const mismatch = conn.waitEvent('pty:error');
    conn.open(`${sessionId}:00000000-0000-4000-8000-000000000000`);
    expect((await mismatch).code).toBe('SESSION_MISMATCH');
    await assertRedisKeyMissing(`pty:bind:${tok.data.createSessionPtyToken.ptyId}`);

    const tok2 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId } }`, { id: sessionId }, user.token);
    const c2 = await openPtySocket(tok2.data.createSessionPtyToken.token); trackPtySocket(c2);
    c2.open(ptyId);
    // session still valid; first open should proceed, then early pty:error cleanup
    await c2.waitEvent('pty:started');
    fx.client.emit('pty:error', { ptyId, code: 'SPAWN_FAILED', message: 'SPAWN_FAILED' });
    await waitFor(async () => (await readRedisJson(`pty:bind:${ptyId}`)) === null, 5000, 'bind cleaned on pty:error');
    await waitFor(async () => (await sessionDoc(sessionId))?.status === 'ended', 8000, 'pty error ends session');
    fx.client.emit('pty:exit', { ptyId, launchMode: 'PTY_CLI', exitCode: 0, reason: 'cli_exit' });
    await sleep(200);
    // 已结束会话不能签发令牌
    const endedTok = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: sessionId }, user.token);
    expect(endedTok.errors?.[0]?.message).toMatch(/cli session is not running|session is ended/);

    // 旧 ACP 未接管 SHELL 正常
    const acp = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: 'opencode' });
    const shell = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId launchMode attach } }`, { id: acp.sessionId }, user.token);
    expect(shell.data.createSessionPtyToken).toMatchObject({ launchMode: 'SHELL', attach: false });
    const sh = await openPtySocket(shell.data.createSessionPtyToken.token); trackPtySocket(sh);
    sh.open(shell.data.createSessionPtyToken.ptyId);
    expect((await sh.waitEvent('pty:started')).ptyId).toBe(shell.data.createSessionPtyToken.ptyId);
  });

  it('API-NTUI25 PTY_CLI 正常/异常退出、close/delete、resume 新 ptyId/令牌/旧令牌失效/失败终态/待办收敛', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    // 正常退出 + 待办收敛
    const s1 = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const p1 = await activePty(s1.sessionId);
    fx.emitHookStatus({ sessionId: s1.sessionId, ptyId: p1, status: 'needs_attention', message: '需要确认', seq: 2 });
    const db = await mongoDb();
    const todo = await waitFor(async () => db!.collection('todoitems').findOne({ type: 'cli_attention_request', 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(s1.sessionId) }), 8000, 'attention todo');
    await waitFor(async () => (await sessionDoc(s1.sessionId))?.cliAttentionSeq === 2, 5000, 'attention seq2 persisted');
    const oldTokenRes = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId } }`, { id: s1.sessionId }, user.token);
    const oldPtyToken = oldTokenRes.data.createSessionPtyToken.token as string;
    fx.emitPtyExit(p1, { exitCode: 0, reason: 'cli_exit' });
    await waitFor(async () => (await sessionDoc(s1.sessionId))?.status === 'ended', 8000, 'normal exit ended');
    const d1 = await sessionDoc(s1.sessionId);
    expect(d1).toMatchObject({ status: 'ended', activePtyId: null, cliAttentionActive: false, cliAttentionMessage: null });
    expect(d1?.error ?? null).toBeNull();
    await waitFor(async () => (await db!.collection('todoitems').findOne({ _id: (todo as any)._id }))?.resolution === 'accepted', 5000, 'todo converged');
    await assertRedisKeyMissing(`pty:bind:${p1}`);
    const oldTok = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: s1.sessionId }, user.token);
    expect(oldTok.errors?.[0]?.message).toBe('cli session is not running');

    // 异常退出：error 的观察面为 session:status SSE 事件（Session 无 error 持久字段）
    const s2 = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const p2 = await activePty(s2.sessionId);
    const errorStream = await openSessionStream(user.token, s2.sessionId);
    try {
      fx.emitPtyExit(p2, { exitCode: 1, reason: 'cli_exit' });
      const errorEvent = await errorStream.next((e) => e.type === 'status' && e.data?.sessionId === s2.sessionId && e.data?.status === 'ended', 8000);
      expect(errorEvent).toMatchObject({ type: 'status', data: { sessionId: s2.sessionId, status: 'ended', error: 'exit code 1' } });
      await waitFor(async () => (await sessionDoc(s2.sessionId))?.status === 'ended', 8000, 'abnormal exit ended');
    } finally { errorStream.close(); }
    expect((await sessionDoc(s2.sessionId))?.activePtyId).toBeNull();
    expect((await sessionDoc(s2.sessionId))?.error ?? null).toBeNull();

    // close/delete 触发 cli:stop 并清理
    const s3 = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const p3 = await activePty(s3.sessionId);
    const stopBefore = fx.received['cli:stop']?.length ?? 0;
    const close = await gql<any>(`mutation($id: ID!){ closeSession(id:$id) }`, { id: s3.sessionId }, user.token);
    expect(close.data.closeSession).toBe(true);
    await waitFor(async () => (fx.received['cli:stop']?.length ?? 0) > stopBefore, 5000, 'cli stop sent');
    expect(fx.received['cli:stop']!.at(-1)).toMatchObject({ sessionId: s3.sessionId, ptyId: p3 });
    await waitFor(async () => (await sessionDoc(s3.sessionId))?.status === 'ended', 5000, 'close ended');
    await assertRedisKeyMissing(`pty:bind:${p3}`);
    const s4 = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const p4 = await activePty(s4.sessionId);
    const del = await gql<any>(`mutation($id: ID!){ deleteSession(id:$id) }`, { id: s4.sessionId }, user.token);
    expect(del.data.deleteSession).toBe(true);
    await waitFor(async () => (await sessionDoc(s4.sessionId)) === null, 5000, 'deleted');
    await assertRedisKeyMissing(`pty:bind:${p4}`);

    // resume ended PTY_CLI -> 新 ptyId/新令牌/旧令牌失效
    expect((await sessionDoc(s1.sessionId))?.cliAttentionSeq).toBe(2);
    const resume = await gql<any>(`mutation($id: ID!){ resumeSession(id:$id) { success status error } }`, { id: s1.sessionId }, user.token);
    expect(resume.errors).toBeUndefined();
    expect(resume.data.resumeSession).toMatchObject({ success: true, status: 'connecting' });
    await waitFor(async () => {
      const doc = await sessionDoc(s1.sessionId);
      return doc?.status === 'idling' && typeof doc?.activePtyId === 'string' && doc.activePtyId !== p1 ? doc : null;
    }, 10000, 'resume new ptyId');
    const newPty = await activePty(s1.sessionId);
    expect(newPty).not.toBe(p1);
    // resume 后 seq 严格重置为 0；新 pty 的 seq1 Hook 必须被接受
    expect((await sessionDoc(s1.sessionId))?.cliAttentionSeq).toBe(0);
    // 旧 token 在 resume 后必须被拒（TOKEN_INVALID）且无状态副作用
    const staleConnect = await openPtySocket(oldPtyToken, { waitConnect: false }); trackPtySocket(staleConnect);
    await waitFor(async () => staleConnect.connectError !== null || staleConnect.socket.connected, 3000, 'stale token rejected after resume');
    expect(staleConnect.connectError?.message ?? '').toContain('TOKEN_INVALID');
    expect((await sessionDoc(s1.sessionId))?.activePtyId).toBe(newPty);
    fx.emitHookStatus({ sessionId: s1.sessionId, ptyId: newPty, status: 'running', seq: 1 });
    const resumedHook = await waitFor(async () => {
      const doc = await sessionDoc(s1.sessionId);
      return doc?.status === 'running' && doc?.cliAttentionSeq === 1 ? doc : null;
    }, 8000, 'resume seq1 hook accepted');
    expect(resumedHook?.status).toBe('running');
    // 旧 ptyId 在 resume 后上报被拒；随后合法新 pty 事件作为栅栏证明未产生副作用
    const seqBeforeOld = (await sessionDoc(s1.sessionId))?.statusSeq;
    fx.emitHookStatus({ sessionId: s1.sessionId, ptyId: p1, status: 'idle', seq: 2 });
    fx.emitHookStatus({ sessionId: s1.sessionId, ptyId: newPty, status: 'idle', seq: 2 });
    await waitFor(async () => (await sessionDoc(s1.sessionId))?.status === 'idling' && (await sessionDoc(s1.sessionId))?.cliAttentionSeq === 2, 5000, 'new pty idle barrier');
    expect((await sessionDoc(s1.sessionId))?.statusSeq).toBe((seqBeforeOld ?? 0) + 1);
    const oldAgain = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId launchMode attach } }`, { id: s1.sessionId }, user.token);
    expect(oldAgain.errors).toBeUndefined();
    expect(oldAgain.data.createSessionPtyToken).toMatchObject({ ptyId: newPty, launchMode: 'PTY_CLI', attach: true });
    expect(fx.received['cli:start']!.length).toBeGreaterThanOrEqual(4);

    // resume 失败终态 ended + error
    await waitFor(async () => (await sessionDoc(s1.sessionId))?.status === 'idling', 5000, 'resumed idle');
    const failFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { cliStartError: 'HOOK_UNAVAILABLE' });
    trackNativeTuiFakeController(failFx);
    const sf = await createPtyCliSession({ token: user.token, controllerId: failFx.controllerId, workspaceId: failFx.workspaceId, harnessKey, waitIdling: false });
    await waitFor(async () => (await sessionDoc(sf.sessionId))?.status === 'ended', 8000, 'initial failed session ended');
    const failStream = await openSessionStream(user.token, sf.sessionId);
    try {
      await failStream.next((e) => e.type === 'status', 3000);
      const failResume = await gql<any>(`mutation($id: ID!){ resumeSession(id:$id) { success status error } }`, { id: sf.sessionId }, user.token);
      expect(failResume.errors).toBeUndefined();
      expect(failResume.data.resumeSession).toMatchObject({ success: true, status: 'connecting' });
      const failedEnded = await failStream.next((e) => e.type === 'status' && e.data?.sessionId === sf.sessionId && e.data?.status === 'ended', 8000);
      expect(failedEnded.data).toMatchObject({ sessionId: sf.sessionId, status: 'ended', error: 'HOOK_UNAVAILABLE' });
      expect((await sessionDoc(sf.sessionId))?.status).toBe('ended');
      expect((await sessionDoc(sf.sessionId))?.activePtyId).toBeNull();
    } finally { failStream.close(); }
  });
});
