import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createPtyCliHarnessWorkload, createIdleAcpSession, createPtyCliSession,
  trackNativeTuiFakeController, cleanupNativeTui, waitFor, agentApiBaseUrl, redis,
  openPtySocket, trackPtySocket, trackCleanup, readRedisJson, assertRedisKeyMissing,
  createTeamWorkspace, setTenantMemberRole, openSessionStream, mongoDb,
  configureHarnessTuiAttachCommand,
} from './native-tui-support.js';

let adminToken = '';
let harnessKey = '';
let tuiHarnessKey = '';
let cleanupHarness: (() => Promise<void>) | null = null;
let cleanupTuiHarness: (() => Promise<void>) | null = null;
beforeAll(async () => {
  adminToken = await ensureAdminLogin();
  const wl = await createPtyCliHarnessWorkload(adminToken);
  harnessKey = wl.harnessKey;
  cleanupHarness = wl.cleanup;
  const acpKey = `qa_tui_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 32);
  const acpRes = await adminGql<any>(`mutation($input: CreateCloudWorkloadInput!) { adminCreateCloudWorkload(input: $input) { id harnessKey } }`, { input: { name: `QA TUI ${acpKey}`, initScript: 'echo ok', workloadKind: 'HARNESS', harnessKey: acpKey, acpCommand: 'qa-acp', acpArgs: [], visibility: 'PUBLIC' } }, adminToken);
  if (acpRes.errors?.length) throw new Error(acpRes.errors[0]!.message);
  tuiHarnessKey = acpRes.data.adminCreateCloudWorkload.harnessKey;
  const acpId = acpRes.data.adminCreateCloudWorkload.id;
  cleanupTuiHarness = async () => { await adminGql(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id: acpId }, adminToken); };
  await configureHarnessTuiAttachCommand(adminToken, tuiHarnessKey, ['claude-agent-acp', '--resume={{acpSessionId}}', '--cwd={{cwd}}']);
});
afterAll(async () => {
  if (cleanupHarness) await cleanupHarness().catch(() => undefined);
  if (cleanupTuiHarness) await cleanupTuiHarness().catch(() => undefined);
  await cleanupNativeTui();
});

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function beginSessionAs(token: string, sessionId: string, headers?: Record<string, string>) {
  return gql<any>(`mutation($id: ID!) { beginSessionTerminalTakeover(sessionId: $id) { session { id status protocolMode terminalTakeoverActive } ptyToken { token ptyId launchMode attach } } }`, { id: sessionId }, token, headers);
}
async function endSessionAs(token: string, sessionId: string, headers?: Record<string, string>) {
  return gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error session{ id terminalTakeoverActive } } }`, { id: sessionId }, token, headers);
}

describe('API-NTUI30~32 隔离、降级与配置兼容回归', () => {
  it('API-NTUI30 多租户/归属隔离、团队 normalWs/globalWs、ptyToken 跨会话租户复用拒绝与内部端点鉴权', async () => {
    const userA = await createFreshUser();
    const userB = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(userA.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: userA.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId });
    const { sessionId: secondSessionId } = await createIdleAcpSession({ token: userA.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId });

    // 跨租户/非归属用户：读/写/令牌/关闭/删除全部拒绝且零副作用
    const ptyB = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: sessionId }, userB.token);
    expect(ptyB.errors?.[0]?.message).toBe('Session not found');
    const beginB = await beginSessionAs(userB.token, sessionId);
    expect(beginB.errors?.[0]?.message).toBe('Session not found');
    const endB = await endSessionAs(userB.token, sessionId);
    expect(endB.errors?.[0]?.message).toBe('Session not found');
    const closeB = await gql<any>(`mutation($id: ID!){ closeSession(id:$id) }`, { id: sessionId }, userB.token);
    expect(closeB.errors).toBeUndefined();
    expect(closeB.data.closeSession).toBe(false);
    const deleteB = await gql<any>(`mutation($id: ID!){ deleteSession(id:$id) }`, { id: sessionId }, userB.token);
    expect(deleteB.errors).toBeUndefined();
    expect(deleteB.data.deleteSession).toBe(false);
    const detail = await gql<any>(`query($id: ID!){ session(id:$id) { id status } }`, { id: sessionId }, userA.token);
    expect(detail.data.session).toMatchObject({ id: sessionId, status: 'idling' });
    expect(await (await mongoDb())!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) })).toMatchObject({ status: 'idling' });
    await assertRedisKeyMissing(`session:takeover:${sessionId}`);

    // todo 隔离
    const db = await mongoDb();
    await db!.collection('todoitems').insertOne({ userId: new mongoose.Types.ObjectId(userA.userId), tenantId: new mongoose.Types.ObjectId(userA.tenantId), type: 'workflow_intervention', priority: 'high', title: 'secret-todo', isRead: false, createdAt: new Date(), updatedAt: new Date() });
    const otherTodos = await gql<any>(`query { getTodoList { id title } }`, undefined, userB.token);
    expect(otherTodos.errors).toBeUndefined();
    expect(otherTodos.data.getTodoList.some((t: any) => t.title === 'secret-todo')).toBe(false);

    // ptyToken 跨会话/跨租户复用拒绝：A token 不能打开 B ptyId，B token 不能打开 A ptyId；跨租户同理
    const tokA = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId launchMode attach } }`, { id: sessionId }, userA.token);
    const tokA2 = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId launchMode attach } }`, { id: secondSessionId }, userA.token);
    expect(tokA.errors).toBeUndefined();
    expect(tokA.data.createSessionPtyToken).toMatchObject({ launchMode: 'SHELL', attach: false });
    expect(tokA2.errors).toBeUndefined();
    const ptyOpenBefore = fx.received['pty:open']?.length ?? 0;
    const crossSession = await openPtySocket(tokA.data.createSessionPtyToken.token);
    trackPtySocket(crossSession);
    const crossErr = crossSession.waitEvent('pty:error');
    crossSession.open(tokA2.data.createSessionPtyToken.ptyId);
    expect((await crossErr).code).toBe('SESSION_MISMATCH');
    expect(fx.received['pty:open']?.length ?? 0).toBe(ptyOpenBefore);
    const crossTenantFx = await createNativeTuiFakeControllerWithWorkspace(userB.token);
    trackNativeTuiFakeController(crossTenantFx);
    const { sessionId: tenantBSessionId } = await createIdleAcpSession({ token: userB.token, controllerId: crossTenantFx.controllerId, workspaceId: crossTenantFx.workspaceId });
    const tokB = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId } }`, { id: tenantBSessionId }, userB.token);
    const crossTenant = await openPtySocket(tokA2.data.createSessionPtyToken.token);
    trackPtySocket(crossTenant);
    const tenantErr = crossTenant.waitEvent('pty:error');
    crossTenant.open(tokB.data.createSessionPtyToken.ptyId);
    expect((await tenantErr).code).toBe('SESSION_MISMATCH');
    expect(crossTenantFx.received['pty:open']?.length ?? 0).toBe(0);

    // 管理员接口拒绝前台用户
    const adminByUser = await adminGql(`mutation { upsertHarnessConfig(harnessKey: "opencode", compactCommand: "/x") { harnessKey } }`, undefined, userA.token);
    expect(adminByUser.errors?.[0]?.message).toBe('Not authenticated');

    // 内部端点 401
    const base = agentApiBaseUrl();
    expect((await fetch(`${base}/internal/harness-registry/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(401);
    expect((await fetch(`${base}/internal/harness-registry/cache-invalidate`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong' }, body: '{}' })).status).toBe(401);
    // 伪造 token 握手拒绝
    const forged = await openPtySocket('forged-token', { waitConnect: false });
    trackPtySocket(forged);
    await waitFor(async () => forged.connectError !== null, 3000, 'forged token rejected');
    expect(forged.connectError?.message ?? '').toContain('TOKEN_INVALID');

    // 团队租户：devMember normalWs 正常、globalWs 只读；devNonMember 不可见
    const member = await createFreshUser();
    const team = await createTeamWorkspace(member.token, member.username, 'admin');
    const normalHeaders = { 'x-workspace-id': team.workspaceId };
    const globalHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const normalFx = await createNativeTuiFakeControllerWithWorkspace(member.token, { headers: normalHeaders });
    trackNativeTuiFakeController(normalFx);
    const normalSession = await createIdleAcpSession({ token: member.token, controllerId: normalFx.controllerId, workspaceId: normalFx.workspaceId, harnessKey: tuiHarnessKey, headers: normalHeaders });
    const globalFx = await createNativeTuiFakeControllerWithWorkspace(member.token, { headers: globalHeaders });
    trackNativeTuiFakeController(globalFx);
    const globalSession = await createIdleAcpSession({ token: member.token, controllerId: globalFx.controllerId, workspaceId: globalFx.workspaceId, harnessKey: tuiHarnessKey, headers: globalHeaders });
    await setTenantMemberRole(team.tenantId, member.userId, 'developer');
    const now = new Date();
    await db!.collection('workspacemembers').insertOne({
      workspaceId: new mongoose.Types.ObjectId(team.workspaceId), tenantId: new mongoose.Types.ObjectId(team.tenantId),
      userId: new mongoose.Types.ObjectId(member.userId), createdAt: now, updatedAt: now,
    });
    trackCleanup(async () => {
      await db!.collection('workspacemembers').deleteMany({ userId: new mongoose.Types.ObjectId(member.userId), workspaceId: new mongoose.Types.ObjectId(team.workspaceId) });
    });
    // normalWs developer 可读、可签发 SHELL token、可 begin/end
    const normalDetail = await gql<any>(`query($id: ID!){ session(id:$id) { id status } }`, { id: normalSession.sessionId }, member.token, normalHeaders);
    expect(normalDetail.errors).toBeUndefined();
    expect(normalDetail.data.session.id).toBe(normalSession.sessionId);
    const normalTok = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token ptyId launchMode attach } }`, { id: normalSession.sessionId }, member.token, normalHeaders);
    expect(normalTok.errors).toBeUndefined();
    expect(normalTok.data.createSessionPtyToken).toMatchObject({ launchMode: 'SHELL', attach: false });
    const normalBegin = await beginSessionAs(member.token, normalSession.sessionId, normalHeaders);
    expect(normalBegin.errors).toBeUndefined();
    expect(normalBegin.data.beginSessionTerminalTakeover.session.terminalTakeoverActive).toBe(true);
    const normalEnd = await endSessionAs(member.token, normalSession.sessionId, normalHeaders);
    expect(normalEnd.errors).toBeUndefined();
    expect(normalEnd.data.endSessionTerminalTakeover).toMatchObject({ success: true, resumed: true, error: null });
    await assertRedisKeyMissing(`session:takeover:${normalSession.sessionId}`);
    // globalWs developer 读放行、写拒绝（令牌/接管均拒绝且零 token/lease 副作用）
    const globalDetail = await gql<any>(`query($id: ID!){ session(id:$id) { id status } }`, { id: globalSession.sessionId }, member.token, globalHeaders);
    expect(globalDetail.errors).toBeUndefined();
    expect(globalDetail.data.session.id).toBe(globalSession.sessionId);
    const tokensBeforeGlobal = (await redis().keys('pty:token:*')).sort();
    const readOnlyTok = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: globalSession.sessionId }, member.token, globalHeaders);
    expect(readOnlyTok.errors?.[0]?.message).toBe('session is ended');
    const readOnlyBegin = await beginSessionAs(member.token, globalSession.sessionId, globalHeaders);
    expect(readOnlyBegin.errors?.[0]?.message).toBe('global workspace is read-only');
    expect((await redis().keys('pty:token:*')).sort()).toEqual(tokensBeforeGlobal);
    await assertRedisKeyMissing(`session:takeover:${globalSession.sessionId}`);
    // devNonMember：带团队工作区头 workspace not found；不带租户头 Session not found
    const nonMember = await createFreshUser();
    const nmTokensBefore = (await redis().keys('pty:token:*')).sort();
    const nmTok = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: normalSession.sessionId }, nonMember.token, normalHeaders);
    expect(nmTok.errors?.[0]?.message).toBe('workspace not found');
    const nmBegin = await beginSessionAs(nonMember.token, normalSession.sessionId, normalHeaders);
    expect(nmBegin.errors?.[0]?.message).toBe('workspace not found');
    const nmEnd = await endSessionAs(nonMember.token, normalSession.sessionId, normalHeaders);
    expect(nmEnd.errors?.[0]?.message).toBe('workspace not found');
    const nmPlain = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: normalSession.sessionId }, nonMember.token);
    expect(nmPlain.errors?.[0]?.message).toBe('Session not found');
    expect((await redis().keys('pty:token:*')).sort()).toEqual(nmTokensBefore);
    expect((await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(normalSession.sessionId) }))?.terminalTakeoverActive ?? false).toBe(false);
  }, 120000);

  it('API-NTUI31 旧版控制器/ptyAvailable=false 降级与既有 ACP/SHELL/PTY_CLI 启动失败零回归', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { omitPtyFeatures: true });
    trackNativeTuiFakeController(fx);
    const ctrls = await gql<any>(`query { controllers { id ptyAvailable ptyFeatures { tuiAttach ptyCliHook } } }`, undefined, user.token);
    const ctrl = ctrls.data.controllers.find((c: any) => c.id === fx.controllerId);
    expect(ctrl.ptyFeatures).toEqual({ tuiAttach: false, ptyCliHook: false });
    const caps = await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!){ acpCapabilities(controllerId:$id) { type tuiAttachAvailable } }`, { id: fx.controllerId }, user.token);
      const rows = r.data?.acpCapabilities;
      return Array.isArray(rows) && rows.length > 0 ? rows : null;
    }, 12000, 'legacy acp capabilities');
    expect(caps.every((c: any) => c.tuiAttachAvailable === false)).toBe(true);
    const beforeLease = await redis().keys(`session:takeover:*`);
    const rejectedSession = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId });
    const beginRes = await beginSessionAs(user.token, rejectedSession.sessionId);
    expect(beginRes.errors?.[0]?.message).toBe('session takeover is not available');
    expect((await redis().keys(`session:takeover:*`)).sort()).toEqual(beforeLease.sort());

    // 旧版控制器仍支持既有 SHELL 令牌与终端附着
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId });
    const shell = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token launchMode attach ptyId } }`, { id: sessionId }, user.token);
    expect(shell.errors).toBeUndefined();
    expect(shell.data.createSessionPtyToken).toMatchObject({ launchMode: 'SHELL', attach: false });
    const sh = await openPtySocket(shell.data.createSessionPtyToken.token);
    trackPtySocket(sh);
    sh.open(shell.data.createSessionPtyToken.ptyId, 90, 30);
    const started = await sh.waitEvent('pty:started');
    expect(started.ptyId).toBe(shell.data.createSessionPtyToken.ptyId);
    sh.socket.emit('pty:data', { ptyId: shell.data.createSessionPtyToken.ptyId, data: Buffer.from('shell-regression').toString('base64') });
    await waitFor(async () => (fx.received['pty:data'] ?? []).some((p: any) => Buffer.from(String(p.data ?? ''), 'base64').toString().includes('shell-regression')), 5000, 'legacy shell data forwarded');
    sh.close();
    await waitFor(async () => (await redis().get(`pty:bind:${shell.data.createSessionPtyToken.ptyId}`)) === null, 5000, 'legacy shell bind cleanup');

    // ptyAvailable=false：既有 SHELL 令牌签发拒绝不变且零新增令牌/零会话
    const noPtyFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { ptyAvailable: false });
    trackNativeTuiFakeController(noPtyFx);
    const noPtySession = await createIdleAcpSession({ token: user.token, controllerId: noPtyFx.controllerId, workspaceId: noPtyFx.workspaceId });
    const noPtyTokensBefore = (await redis().keys('pty:token:*')).sort();
    const noPtyToken = await gql<any>(`mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: noPtySession.sessionId }, user.token);
    expect(noPtyToken.errors?.[0]?.message).toBe('pty is not available');
    expect((await redis().keys('pty:token:*')).sort()).toEqual(noPtyTokensBefore);
    const sessionsBefore = await (await mongoDb())!.collection('sessions').countDocuments({ userId: new mongoose.Types.ObjectId(user.userId) });
    const noPtyCli = await gql<any>(`mutation($input: CreateSessionInput!){ createSession(input:$input) { session { id } } }`, { input: { controllerId: noPtyFx.controllerId, acpServerType: harnessKey, workingDirectoryId: noPtyFx.workspaceId } }, user.token);
    expect(noPtyCli.errors?.[0]?.message).toBe('pty is not available on controller');
    expect(await (await mongoDb())!.collection('sessions').countDocuments({ userId: new mongoose.Types.ObjectId(user.userId) })).toBe(sessionsBefore);
    const badPty = await gql<any>(`mutation($input: CreateSessionInput!){ createSession(input:$input) { session { id } } }`, { input: { controllerId: fx.controllerId, acpServerType: harnessKey, workingDirectoryId: fx.workspaceId } }, user.token);
    expect(badPty.errors?.[0]?.message).toMatch(/pty cli hook is not supported by controller|pty is not available on controller/);

    // 既有 ACP 消息发送/队列入队派发/Checkpoint/关闭零回归（真实跨服务链路）
    const db = await mongoDb();
    const sessionObjectId = new mongoose.Types.ObjectId(sessionId);
    const messagesBefore = await db!.collection('acpmessages').countDocuments({ sessionId: sessionObjectId });
    const sent = await gql<any>(`mutation($id: ID!,$c: String!){ sendSessionMessage(sessionId:$id, content:$c) { id direction type } }`, { id: sessionId, c: 'ACP 回归消息' }, user.token);
    expect(sent.errors).toBeUndefined();
    expect(sent.data.sendSessionMessage).toMatchObject({ direction: 'input', type: 'text' });
    expect(await db!.collection('acpmessages').countDocuments({ sessionId: sessionObjectId })).toBe(messagesBefore + 1);
    const queued = await gql<any>(`mutation($id: ID!,$c: String!){ enqueueSessionPrompt(sessionId:$id, content:$c) { id status content } }`, { id: sessionId, c: '队列回归消息' }, user.token);
    expect(queued.errors).toBeUndefined();
    await waitFor(async () => (await db!.collection('acpmessages').countDocuments({ sessionId: sessionObjectId })) >= messagesBefore + 2, 8000, 'queued prompt dispatched message persisted');
    fx.client.emit('git:checkpoint:created', {
      sessionId, path: fx.cwd, turnSeq: 1, commitSha: 'reg-commit-1', treeSha: 'reg-tree-1',
      baseHeadSha: 'reg-base', changedFilesCount: 1, partial: false,
    });
    const checkpoint = await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!){ sessionCheckpoints(sessionId:$id) { id turnSeq commitSha treeSha } }`, { id: sessionId }, user.token);
      return r.data?.sessionCheckpoints?.find((item: any) => item.turnSeq === 1) ?? null;
    }, 8000, 'ACP checkpoint regression');
    expect(checkpoint).toMatchObject({ turnSeq: 1, commitSha: 'reg-commit-1', treeSha: 'reg-tree-1' });
    const stopBefore = fx.received['acp:stop']?.length ?? 0;
    const close = await gql<any>(`mutation($id: ID!){ closeSession(id:$id) }`, { id: sessionId }, user.token);
    expect(close.errors).toBeUndefined();
    expect(close.data.closeSession).toBe(true);
    await waitFor(async () => (await db!.collection('sessions').findOne({ _id: sessionObjectId }))?.status === 'ended', 8000, 'ACP close ended');
    await waitFor(async () => (fx.received['acp:stop']?.length ?? 0) > stopBefore, 5000, 'ACP stop command forwarded');

    // PTY_CLI 启动失败可读错误（SSE ended error，无 connecting 幽灵）
    const failFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { cliStartError: 'HOOK_UNAVAILABLE', cliStartDelayMs: 300 });
    trackNativeTuiFakeController(failFx);
    const failSession = await createPtyCliSession({ token: user.token, controllerId: failFx.controllerId, workspaceId: failFx.workspaceId, harnessKey, waitIdling: false });
    const failStream = await openSessionStream(user.token, failSession.sessionId);
    try {
      const ended = await failStream.next((e) => e.type === 'status' && e.data?.sessionId === failSession.sessionId && e.data?.status === 'ended', 8000);
      expect(ended.data).toMatchObject({ sessionId: failSession.sessionId, status: 'ended', error: 'HOOK_UNAVAILABLE' });
      await waitFor(async () => (await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(failSession.sessionId) }))?.status === 'ended', 5000, 'failed pty cli ended');
      expect((await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(failSession.sessionId) }))?.activePtyId ?? null).toBeNull();
    } finally { failStream.close(); }
  }, 120000);

  it('API-NTUI32 管理端未认证/非法配置/旧调用/STANDARD CRUD、旧 10 类偏好与 workflow_intervention 回归', async () => {
    for (const query of [
      `query { adminHarnessConfigs { harnessKey } }`,
      `query { adminCloudWorkloads { id } }`,
      `mutation { adminCreateCloudWorkload(input: { name: "x", initScript: "y" }) { id } }`,
      `mutation { upsertHarnessConfig(harnessKey: "opencode", compactCommand: "/x") { harnessKey } }`,
      `mutation { adminUpdateCloudWorkload(id: "000000000000000000000000", input: { name: "x" }) { id } }`,
      `mutation { adminDeleteCloudWorkload(id: "000000000000000000000000") }`,
    ]) {
      const res = await adminGql(query);
      expect(res.errors?.[0]?.message).toBe('Not authenticated');
    }
    const invalidCompact = await adminGql(`mutation { upsertHarnessConfig(harnessKey: "opencode", compactCommand: "bad\\ncmd") { harnessKey } }`, undefined, adminToken);
    expect(invalidCompact.errors?.[0]?.message).toBe('invalid compact command');
    const oldUpsert = await adminGql<any>(`mutation { upsertHarnessConfig(harnessKey: "opencode", compactCommand: "/compact") { harnessKey compactCommand protocolMode tuiAttachCommand } }`, undefined, adminToken);
    expect(oldUpsert.errors).toBeUndefined();
    expect(oldUpsert.data.upsertHarnessConfig).toMatchObject({ harnessKey: 'opencode', compactCommand: '/compact', protocolMode: 'ACP' });
    const invalid = await adminGql(`mutation { upsertHarnessConfig(harnessKey: "not-exist", compactCommand: "/compact") { harnessKey } }`, undefined, adminToken);
    expect(invalid.errors?.[0]?.message).toBe('invalid harness key');

    // 旧 adminCreateCloudWorkload ACP Harness 调用（无新字段）默认 ACP
    const legacyKey = `qa_old_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 32);
    const legacyCreate = await adminGql<any>(`mutation($input: CreateCloudWorkloadInput!){ adminCreateCloudWorkload(input:$input){ id name workloadKind harnessKey protocolMode ptyCliCommand hookEnvName acpCommand } }`, {
      input: { name: `Legacy ${legacyKey}`, initScript: 'echo ok', workloadKind: 'HARNESS', harnessKey: legacyKey, acpCommand: 'qa-acp' },
    }, adminToken);
    expect(legacyCreate.errors).toBeUndefined();
    expect(legacyCreate.data.adminCreateCloudWorkload).toMatchObject({ workloadKind: 'HARNESS', harnessKey: legacyKey, protocolMode: 'ACP', ptyCliCommand: [], hookEnvName: null, acpCommand: 'qa-acp' });
    const legacyId = legacyCreate.data.adminCreateCloudWorkload.id as string;
    trackCleanup(async () => { await adminGql(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id: legacyId }, adminToken); });

    // STANDARD 工作负载 CRUD 回归
    const stdName = `std-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const stdCreate = await adminGql<any>(`mutation($input: CreateCloudWorkloadInput!){ adminCreateCloudWorkload(input:$input){ id name initScript postScript workloadKind protocolMode ptyCliCommand hookEnvName } }`, {
      input: { name: stdName, initScript: 'echo std', workloadKind: 'STANDARD' },
    }, adminToken);
    expect(stdCreate.errors).toBeUndefined();
    expect(stdCreate.data.adminCreateCloudWorkload).toMatchObject({ name: stdName, initScript: 'echo std', postScript: null, workloadKind: 'STANDARD', protocolMode: 'ACP' });
    const stdId = stdCreate.data.adminCreateCloudWorkload.id as string;
    const stdUpdate = await adminGql<any>(`mutation($id: ID!, $input: UpdateCloudWorkloadInput!){ adminUpdateCloudWorkload(id:$id, input:$input){ id name initScript postScript workloadKind } }`, { id: stdId, input: { name: `${stdName}-v2`, initScript: 'echo std2' } }, adminToken);
    expect(stdUpdate.errors).toBeUndefined();
    expect(stdUpdate.data.adminUpdateCloudWorkload).toMatchObject({ id: stdId, name: `${stdName}-v2`, initScript: 'echo std2', workloadKind: 'STANDARD' });
    const list = await adminGql<any>(`query { adminCloudWorkloads { id name workloadKind } }`, undefined, adminToken);
    expect(list.errors).toBeUndefined();
    expect(list.data.adminCloudWorkloads.some((w: any) => w.id === stdId && w.name === `${stdName}-v2`)).toBe(true);
    const stdDelete = await adminGql<any>(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id: stdId }, adminToken);
    expect(stdDelete.errors).toBeUndefined();
    expect(stdDelete.data.adminDeleteCloudWorkload).toBe(true);
    const listAfter = await adminGql<any>(`query { adminCloudWorkloads { id } }`, undefined, adminToken);
    expect(listAfter.data.adminCloudWorkloads.some((w: any) => w.id === stdId)).toBe(false);

    // 旧 10 类偏好：存量读归一 11 类（新类 enabled=true），10 类写入精确报错且偏好未变
    const user = await createFreshUser();
    const db = await mongoDb();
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
    expect(new Set(cats.map((c: any) => c.category)).size).toBe(11);
    expect(cats.find((c: any) => c.category === 'CLI_ATTENTION_REQUEST')?.enabled).toBe(true);
    expect(cats.find((c: any) => c.category === 'PERMISSION_REQUEST')?.enabled).toBe(false);
    expect(cats.find((c: any) => c.category === 'WORKFLOW_INTERVENTION')?.enabled).toBe(true);
    const prefsBefore = await db!.collection('notificationpreferences').findOne({ userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId) });
    const ten = cats.filter((c: any) => c.category !== 'CLI_ATTENTION_REQUEST');
    const badLegacyWrite = await gql<any>(`mutation($input: NotificationPreferencesInput!){ updateNotificationPreferences(input:$input){ categories { category } } }`, {
      input: { categories: ten, quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' }, webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 } },
    }, user.token);
    expect(badLegacyWrite.errors?.[0]?.message).toBe('categories must cover all 11 notification categories without duplicates');
    const prefsAfter = await db!.collection('notificationpreferences').findOne({ userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId) });
    expect(prefsAfter?.categories).toEqual(prefsBefore?.categories);

    // workflow_intervention 待办在 11 类偏好下创建/查询/已读/收敛回归
    const workflowTodo = await db!.collection('todoitems').insertOne({
      userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId),
      type: 'workflow_intervention', priority: 'immediate', title: '工作流节点「节点A」需要人工介入',
      description: '实例「实例A」：节点停滞', isRead: false, resolution: null, resolvedAt: null,
      createdAt: new Date(), updatedAt: new Date(),
    });
    const todoList = await gql<any>(`query { getTodoList { id type priority title description isRead resolution resolvedAt } }`, undefined, user.token);
    expect(todoList.errors).toBeUndefined();
    const row = todoList.data.getTodoList.find((t: any) => t.id === String(workflowTodo.insertedId));
    expect(row).toMatchObject({ type: 'workflow_intervention', priority: 'immediate', isRead: false, resolution: null });
    const marked = await gql<any>(`mutation($id: ID!){ markTodoRead(todoId:$id) }`, { id: String(workflowTodo.insertedId) }, user.token);
    expect(marked.errors).toBeUndefined();
    expect(marked.data.markTodoRead).toBe(true);
    expect((await db!.collection('todoitems').findOne({ _id: workflowTodo.insertedId }))?.isRead).toBe(true);
    await db!.collection('todoitems').updateOne({ _id: workflowTodo.insertedId }, { $set: { resolution: 'accepted', resolvedAt: new Date(), updatedAt: new Date() } });
    const converged = await gql<any>(`query { getTodoList { id resolution resolvedAt } }`, undefined, user.token);
    const convergedRow = converged.data.getTodoList.find((t: any) => t.id === String(workflowTodo.insertedId));
    expect(convergedRow?.resolution).toBe('accepted');
    expect(convergedRow?.resolvedAt).toBeTruthy();
    // 通知偏好仍保持 11 类且 WORKFLOW_INTERVENTION 映射类别可读
    const settingsAfter = await gql<any>(`query { notificationSettings { preferences { categories { category enabled } } } }`, undefined, user.token);
    expect(settingsAfter.data.notificationSettings.preferences.categories).toHaveLength(11);
    expect(settingsAfter.data.notificationSettings.preferences.categories.find((c: any) => c.category === 'WORKFLOW_INTERVENTION')?.enabled).toBe(true);
  }, 120000);
});
