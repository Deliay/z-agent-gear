import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createPtyCliHarnessWorkload, createIdleAcpSession, createPtyCliSession,
  trackNativeTuiFakeController, cleanupNativeTui, openPtySocket, trackPtySocket,
  redis, mongoDb, waitFor, readRedisJson, assertRedisKeyMissing, assertNoticeMessages,
} from './native-tui-support.js';

let adminToken = '';
let acpHarnessKey = '';
let acpCleanup: (() => Promise<void>) | null = null;
let cliHarnessKey = '';
let cliCleanup: (() => Promise<void>) | null = null;

beforeAll(async () => {
  adminToken = await ensureAdminLogin();
  const key = `qa_acp_ind_${Date.now().toString(36)}`.slice(0, 32);
  const acp = await adminGql<any>(`mutation($input: CreateCloudWorkloadInput!) { adminCreateCloudWorkload(input:$input){ id harnessKey } }`, { input: { name: `QA ACP IND ${key}`, initScript: 'echo ok', workloadKind: 'HARNESS', harnessKey: key, acpCommand: 'qa-acp', acpArgs: [], visibility: 'PUBLIC' } }, adminToken);
  acpHarnessKey = acp.data.adminCreateCloudWorkload.harnessKey;
  const acpId = acp.data.adminCreateCloudWorkload.id;
  acpCleanup = async () => { await adminGql(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id: acpId }, adminToken); };
  await adminGql(`mutation { upsertHarnessConfig(harnessKey: "${acpHarnessKey}", compactCommand: "/compact", runtime: { tuiAttachCommand: ["claude-agent-acp", "--resume={{acpSessionId}}", "--cwd={{cwd}}"] }) { harnessKey } }`, undefined, adminToken);
  const cli = await createPtyCliHarnessWorkload(adminToken);
  cliHarnessKey = cli.harnessKey; cliCleanup = cli.cleanup;
});
afterAll(async () => {
  if (acpCleanup) await acpCleanup().catch(() => undefined);
  if (cliCleanup) await cliCleanup().catch(() => undefined);
  await cleanupNativeTui();
});

const begin = (token: string, id: string) => gql<any>(`mutation($id: ID!){ beginSessionTerminalTakeover(sessionId:$id){ session{ id status terminalTakeoverActive } ptyToken{ token ptyId launchMode attach } } }`, { id }, token);

describe('API-NTUI 单项用例（独立编号）', () => {
  it('API-NTUI9 并发 begin 单赢家', async () => {
    const user = await createFreshUser(); const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { suspendDelayMs: 100 }); trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: acpHarnessKey });
    const results = await Promise.all([begin(user.token, sessionId), begin(user.token, sessionId), begin(user.token, sessionId)]);
    expect(results.filter((r) => r.data?.beginSessionTerminalTakeover).length).toBe(1);
    expect(results.filter((r) => r.errors?.[0]?.message === 'session takeover is active').length).toBe(2);
  });

  it('API-NTUI10 acp:suspend 失败回滚且零副作用', async () => {
    const user = await createFreshUser(); const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { failSuspend: true }); trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: acpHarnessKey });
    const res = await begin(user.token, sessionId);
    expect(res.errors?.[0]?.message).toBe('session takeover is not available');
    const db = await mongoDb();
    const doc = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    expect(doc?.externalSessionId).toBeTruthy();
    expect(doc?.terminalTakeoverActive).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${sessionId}`);
  });

  it('API-NTUI12 手动 end：确认退出后恢复、Notice 至多一条且幂等', async () => {
    const user = await createFreshUser(); const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { cliExitDelayMs: 120 }); trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: acpHarnessKey });
    const b = await begin(user.token, sessionId);
    const token = b.data.beginSessionTerminalTakeover.ptyToken;
    const pty = await openPtySocket(token.token); trackPtySocket(pty); pty.open(token.ptyId); await pty.waitEvent('pty:started');
    const end = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error session{ id terminalTakeoverActive } } }`, { id: sessionId }, user.token);
    expect(end.data.endSessionTerminalTakeover).toMatchObject({ success: true, resumed: true, error: null });
    expect(fx.events.findIndex((e) => e.name === 'pty:close')).toBeLessThan(fx.events.findIndex((e) => e.name === 'acp:resume'));
    await assertNoticeMessages(sessionId, { count: 1, title: '已结束终端接管', source: 'terminal_takeover', resumed: true });
    const end2 = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error } }`, { id: sessionId }, user.token);
    expect(end2.data.endSessionTerminalTakeover).toMatchObject({ success: false, resumed: false, error: null });
    await assertNoticeMessages(sessionId, { count: 1 });
  });

  it('API-NTUI14 自动兜底 pty_exit 释放恢复，迟到事件幂等', async () => {
    const user = await createFreshUser(); const fx = await createNativeTuiFakeControllerWithWorkspace(user.token); trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: acpHarnessKey });
    const b = await begin(user.token, sessionId);
    const token = b.data.beginSessionTerminalTakeover.ptyToken;
    const pty = await openPtySocket(token.token); trackPtySocket(pty); pty.open(token.ptyId); await pty.waitEvent('pty:started');
    fx.emitPtyExit(token.ptyId, { reason: 'cli_exit' });
    await waitFor(async () => (await readRedisJson(`session:takeover:${sessionId}`)) === null, 8000, 'auto release');
    const resumeCount = fx.events.filter((e) => e.name === 'acp:resume').length;
    fx.emitPtyExit(token.ptyId, { reason: 'cli_exit' });
    await waitFor(async () => true, 300, 'settle');
    expect(fx.events.filter((e) => e.name === 'acp:resume').length).toBe(resumeCount);
    await assertNoticeMessages(sessionId, { count: 1 });
  });

  it('API-NTUI15 关闭/删除接管会话只清理不恢复、不写 Notice', async () => {
    const user = await createFreshUser(); const fx = await createNativeTuiFakeControllerWithWorkspace(user.token); trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: acpHarnessKey });
    await begin(user.token, sessionId);
    const close = await gql<any>(`mutation($id: ID!){ closeSession(id:$id) }`, { id: sessionId }, user.token);
    expect(close.data.closeSession).toBe(true);
    expect(fx.events.filter((e) => e.name === 'acp:resume').length).toBe(0);
    await assertNoticeMessages(sessionId, { count: 0 });
  });

  it('API-NTUI16 ACTIVE_PENDING 无 pty:open 结束走 ackIfMissing 立即确认不超时、旧令牌被拒', async () => {
    const user = await createFreshUser(); const fx = await createNativeTuiFakeControllerWithWorkspace(user.token); trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: acpHarnessKey });
    const b = await begin(user.token, sessionId);
    const token = b.data.beginSessionTerminalTakeover.ptyToken;
    const startedAt = Date.now();
    const end = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error } }`, { id: sessionId }, user.token);
    expect(end.data.endSessionTerminalTakeover).toMatchObject({ success: true, resumed: true, error: null });
    expect(Date.now() - startedAt).toBeLessThan(5000);
    expect(fx.received['pty:close']?.at(-1)).toMatchObject({ ptyId: token.ptyId, launchMode: 'TUI_ATTACH', ackIfMissing: true });
    const old = await openPtySocket(token.token, { waitConnect: false }); trackPtySocket(old);
    await waitFor(async () => old.connectError !== null || old.socket.connected, 3000, 'old token rejected');
    expect(old.connectError).toBeTruthy();
  });

  it('API-NTUI19 cli:start:result 成功原子收敛并发布状态', async () => {
    const user = await createFreshUser(); const fx = await createNativeTuiFakeControllerWithWorkspace(user.token); trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: cliHarnessKey });
    const db = await mongoDb();
    const doc = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) });
    expect(doc).toMatchObject({ status: 'idling', protocolMode: 'PTY_CLI' });
    expect(typeof doc?.activePtyId).toBe('string');
    const tok = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id){ launchMode attach ptyId } }`, { id: sessionId }, user.token);
    expect(tok.data.createSessionPtyToken).toMatchObject({ launchMode: 'PTY_CLI', attach: true, ptyId: doc!.activePtyId });
  });

  it('API-NTUI23 多标签最新赢家 ATTACH_REPLACED 与 socketId 守卫不误杀新绑定', async () => {
    const user = await createFreshUser(); const fx = await createNativeTuiFakeControllerWithWorkspace(user.token); trackNativeTuiFakeController(fx);
    const { sessionId } = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: cliHarnessKey });
    const db = await mongoDb();
    const ptyId = String((await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) }))!.activePtyId);
    const t = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id){ token } }`, { id: sessionId }, user.token);
    const c1 = await openPtySocket(t.data.createSessionPtyToken.token); trackPtySocket(c1); c1.open(ptyId); await c1.waitEvent('pty:started');
    const t2 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id){ token } }`, { id: sessionId }, user.token);
    const c2 = await openPtySocket(t2.data.createSessionPtyToken.token); trackPtySocket(c2);
    const replaced = c1.waitEvent('pty:error'); c2.open(ptyId); expect((await replaced).code).toBe('ATTACH_REPLACED');
    await waitFor(async () => (await readRedisJson(`pty:bind:${ptyId}`))?.socketId === c2.socket.id, 5000, 'bind winner c2');
    const closeCountBefore = fx.received['pty:close']?.length ?? 0;
    await waitFor(async () => (await readRedisJson(`pty:bind:${ptyId}`))?.socketId === c2.socket.id, 3000, 'bind stable');
    expect(fx.received['pty:close']?.length ?? 0).toBe(closeCountBefore);
  });

  it('API-NTUI24 /pty 错误令牌/模式矩阵与旧 SHELL 兼容', async () => {
    const user = await createFreshUser(); const fx = await createNativeTuiFakeControllerWithWorkspace(user.token); trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: acpHarnessKey });
    const shell = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id){ token ptyId launchMode attach } }`, { id: sessionId }, user.token);
    expect(shell.data.createSessionPtyToken).toMatchObject({ launchMode: 'SHELL', attach: false });
    const bad = await openPtySocket('not-a-token', { waitConnect: false }); trackPtySocket(bad);
    await waitFor(async () => bad.connectError !== null, 3000, 'invalid token rejected');
    expect(bad.connectError).toBeTruthy();
    const ok = await openPtySocket(shell.data.createSessionPtyToken.token); trackPtySocket(ok);
    ok.open(shell.data.createSessionPtyToken.ptyId);
    expect((await ok.waitEvent('pty:started')).ptyId).toBe(shell.data.createSessionPtyToken.ptyId);
  });
});
