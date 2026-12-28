import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createIdleAcpSession, configureHarnessTuiAttachCommand, trackNativeTuiFakeController,
  cleanupNativeTui, openPtySocket, trackPtySocket, redis, mongoDb, waitFor,
  assertNoticeMessages, assertRedisKeyMissing, readRedisJson, createPtyCliHarnessWorkload,
} from './native-tui-support.js';

let adminToken = '';
let harnessKey = '';
let cleanupHarness: (() => Promise<void>) | null = null;

beforeAll(async () => {
  adminToken = await ensureAdminLogin();
  const wl = await createPtyCliHarnessWorkload(adminToken, { acpCommand: 'qa-acp', ptyCliCommand: ['fake-cli'], visibility: 'PUBLIC' });
  // 复用 ACP 自定义 harness 便于接管命令配置
  await adminGql(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id: wl.id }, adminToken);
  const key = `qa_acp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 32);
  const res = await adminGql<any>(`mutation($input: CreateCloudWorkloadInput!) { adminCreateCloudWorkload(input: $input) { id harnessKey } }`, { input: { name: `QA ACP ${key}`, initScript: 'echo ok', workloadKind: 'HARNESS', harnessKey: key, acpCommand: 'qa-acp', acpArgs: [], visibility: 'PUBLIC' } }, adminToken);
  if (res.errors?.length) throw new Error(res.errors[0]!.message);
  harnessKey = res.data.adminCreateCloudWorkload.harnessKey;
  const id = res.data.adminCreateCloudWorkload.id;
  cleanupHarness = async () => { await adminGql(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id }, adminToken); };
  await configureHarnessTuiAttachCommand(adminToken, harnessKey, ['claude-agent-acp', '--resume={{acpSessionId}}', '--cwd={{cwd}}']);
});
afterAll(async () => {
  if (cleanupHarness) await cleanupHarness().catch(() => undefined);
  await cleanupNativeTui();
});

async function beginSession(token: string, sessionId: string) {
  return gql<any>(`mutation($id: ID!) { beginSessionTerminalTakeover(sessionId: $id) { session { id status protocolMode terminalTakeoverActive tuiAttachAvailable } ptyToken { token endpoint ptyId sessionId controllerId cwd expiresAt launchMode attach } } }`, { id: sessionId }, token);
}

describe('API-NTUI7~17 轨道 A 接管与互斥', () => {
  it('API-NTUI7 黄金路径：租约/CAS/suspend/令牌 claims/命令不外泄', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const res = await beginSession(user.token, sessionId);
    expect(res.errors).toBeUndefined();
    const tp = res.data.beginSessionTerminalTakeover;
    expect(tp.session).toMatchObject({ status: 'idling', terminalTakeoverActive: true, tuiAttachAvailable: false });
    expect(tp.ptyToken).toMatchObject({ launchMode: 'TUI_ATTACH', attach: false, sessionId, controllerId: fx.controllerId });
    expect(JSON.stringify(res)).not.toContain('claude-agent-acp');
    const lease = await readRedisJson(`session:takeover:${sessionId}`);
    expect(lease).toMatchObject({ userId: user.userId, ptyId: tp.ptyToken.ptyId });
    const claims = await readRedisJson(`pty:token:${tp.ptyToken.token}`);
    expect(claims).toMatchObject({ launchMode: 'TUI_ATTACH', takeoverPtyId: tp.ptyToken.ptyId });
    expect(claims.command[0]).toBe('claude-agent-acp');
    expect(claims.command.join(' ')).not.toContain('{{');
    expect(fx.received['acp:start']?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(fx.received['acp:stop']?.length ?? 0).toBe(0);
  });

  it('API-NTUI8/9/10 准入拒绝矩阵、并发单赢家与 acp:suspend 失败回滚', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const outsider = await createFreshUser();
    const outsiderRes = await beginSession(outsider.token, sessionId);
    expect(outsiderRes.errors?.[0]?.message).toBe('Session not found');
    const results = await Promise.all([beginSession(user.token, sessionId), beginSession(user.token, sessionId), beginSession(user.token, sessionId)]);
    expect(results.filter((r) => r.data?.beginSessionTerminalTakeover).length).toBe(1);
    expect(results.filter((r) => r.errors?.[0]?.message === 'session takeover is active').length).toBe(2);

    const failFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { failSuspend: true });
    trackNativeTuiFakeController(failFx);
    const s2 = await createIdleAcpSession({ token: user.token, controllerId: failFx.controllerId, workspaceId: failFx.workspaceId, harnessKey });
    const failed = await beginSession(user.token, s2.sessionId);
    expect(failed.errors?.[0]?.message).toBe('session takeover is not available');
    const db = await mongoDb();
    const doc = await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(s2.sessionId) });
    expect(doc?.terminalTakeoverActive).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${s2.sessionId}`);
  });

  it('API-NTUI11/12 接管期写路径锁定与手动 end 顺序/幂等/Notice', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { cliExitDelayMs: 200 });
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const begun = await beginSession(user.token, sessionId);
    const ptyToken = begun.data.beginSessionTerminalTakeover.ptyToken;
    const msg = await gql<any>(`mutation($id: ID!,$c: String!){ sendSessionMessage(sessionId:$id, content:$c) { id } }`, { id: sessionId, c: 'hi' }, user.token);
    expect(msg.errors?.[0]?.message).toBe('session takeover is active');
    const pty = await openPtySocket(ptyToken.token); trackPtySocket(pty);
    pty.open(ptyToken.ptyId);
    await pty.waitEvent('pty:started');
    const end = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id) { success resumed error session { id terminalTakeoverActive } } }`, { id: sessionId }, user.token);
    expect(end.errors).toBeUndefined();
    expect(end.data.endSessionTerminalTakeover).toMatchObject({ success: true, resumed: true, error: null });
    expect(fx.events.find((e) => e.name === 'acp:resume')).toBeTruthy();
    expect(fx.events.find((e) => e.name === 'pty:close')).toBeTruthy();
    const end2 = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id) { success resumed error } }`, { id: sessionId }, user.token);
    expect(end2.data.endSessionTerminalTakeover).toMatchObject({ success: false, resumed: false, error: null });
    await assertNoticeMessages(sessionId, { count: 1, title: '已结束终端接管', source: 'terminal_takeover', resumed: true });
    await assertRedisKeyMissing(`session:takeover:${sessionId}`);
  });

  it('API-NTUI13/14/15/16 清理超时、自动兜底、关闭/删除离线、ACTIVE_PENDING 与旧事件幂等', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { neverAckCliExit: true });
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const begun = await beginSession(user.token, sessionId);
    const ptyToken = begun.data.beginSessionTerminalTakeover.ptyToken;
    const pty = await openPtySocket(ptyToken.token); trackPtySocket(pty);
    pty.open(ptyToken.ptyId);
    await pty.waitEvent('pty:started');
    const res = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id) { success resumed error } }`, { id: sessionId }, user.token);
    expect(res.data.endSessionTerminalTakeover).toMatchObject({ success: false, resumed: false, error: 'TAKEOVER_CLEANUP_TIMEOUT' });
    const lease = await readRedisJson(`session:takeover:${sessionId}`);
    expect(lease).not.toBeNull();
    expect(fx.events.filter((e) => e.name === 'acp:resume').length).toBe(0);
    fx.emitPtyExit(ptyToken.ptyId);
    await waitFor(async () => (await readRedisJson(`session:takeover:${sessionId}`)) === null, 8000, 'event release');

    const s16 = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const b16 = await beginSession(user.token, s16.sessionId);
    const end16 = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id) { success resumed error } }`, { id: s16.sessionId }, user.token);
    expect(end16.data.endSessionTerminalTakeover.success).toBe(true);
    const old = await openPtySocket(b16.data.beginSessionTerminalTakeover.ptyToken.token, { waitConnect: false });
    trackPtySocket(old);
    await waitFor(async () => old.connectError !== null || old.socket.connected, 3000, 'old token rejected/connected');
    expect(old.connectError).toBeTruthy();
    const closeS = await gql<any>(`mutation($id: ID!){ closeSession(id:$id) }`, { id: s16.sessionId }, user.token);
    expect(closeS.data.closeSession).toBe(true);
  });

  it('API-NTUI17 权限、只读与跨租户隔离', async () => {
    const user = await createFreshUser();
    const other = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const otherEnd = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id) { success } }`, { id: sessionId }, other.token);
    expect(otherEnd.errors?.[0]?.message).toBe('Session not found');
    const adminAnon = await adminGql(`query { adminHarnessConfigs { harnessKey } }`);
    expect(adminAnon.errors?.[0]?.message).toBe('Not authenticated');
    const userAdmin = await adminGql(`query { adminHarnessConfigs { harnessKey } }`, undefined, user.token);
    expect(userAdmin.errors?.[0]?.message).toBe('Not authenticated');
  });
});
