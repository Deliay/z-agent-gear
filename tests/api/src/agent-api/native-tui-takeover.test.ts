import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createIdleAcpSession, configureHarnessTuiAttachCommand, trackNativeTuiFakeController,
  cleanupNativeTui, openPtySocket, trackPtySocket, mongoDb, waitFor,
  assertNoticeMessages, assertRedisKeyMissing, readRedisJson, createPtyCliHarnessWorkload,
  createPtyCliSession, redis, trackCleanup, createTeamWorkspace, setTenantMemberRole,
} from './native-tui-support.js';

let adminToken = '';
let harnessKey = '';
let cliHarnessKey = '';
let cleanupHarness: (() => Promise<void>) | null = null;
let cleanupCliHarness: (() => Promise<void>) | null = null;

beforeAll(async () => {
  adminToken = await ensureAdminLogin();
  const key = `qa_acp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 32);
  const res = await adminGql<any>(`mutation($input: CreateCloudWorkloadInput!) { adminCreateCloudWorkload(input: $input) { id harnessKey } }`, { input: { name: `QA ACP ${key}`, initScript: 'echo ok', workloadKind: 'HARNESS', harnessKey: key, acpCommand: 'qa-acp', acpArgs: [], visibility: 'PUBLIC' } }, adminToken);
  if (res.errors?.length) throw new Error(res.errors[0]!.message);
  harnessKey = res.data.adminCreateCloudWorkload.harnessKey;
  const id = res.data.adminCreateCloudWorkload.id;
  cleanupHarness = async () => { await adminGql(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id }, adminToken); };
  await configureHarnessTuiAttachCommand(adminToken, harnessKey, ['claude-agent-acp', '--resume={{acpSessionId}}', '--cwd={{cwd}}']);
  const cli = await createPtyCliHarnessWorkload(adminToken, { visibility: 'PUBLIC' });
  cliHarnessKey = cli.harnessKey;
  cleanupCliHarness = cli.cleanup;
});
afterAll(async () => {
  if (cleanupHarness) await cleanupHarness().catch(() => undefined);
  if (cleanupCliHarness) await cleanupCliHarness().catch(() => undefined);
  await cleanupNativeTui();
});

async function beginSession(token: string, sessionId: string, headers?: Record<string, string>) {
  return gql<any>(`mutation($id: ID!) { beginSessionTerminalTakeover(sessionId: $id) { session { id status protocolMode terminalTakeoverActive tuiAttachAvailable } ptyToken { token endpoint ptyId sessionId controllerId cwd expiresAt launchMode attach } } }`, { id: sessionId }, token, headers);
}
async function sessionDoc(id: string) {
  const db = await mongoDb();
  return db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(id) });
}

async function expectHookBeginRejected(
  begin: (token: string, sessionId: string, headers?: Record<string, string>) => Promise<any>,
  token: string,
  sessionId: string,
  reason: string,
): Promise<void> {
  const res = await begin(token, sessionId);
  expect(res.errors?.[0]?.message, reason).toBe('session is ended');
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('API-NTUI7~17 轨道 A 接管与互斥（独立编号）', () => {
  it('API-NTUI7 黄金路径：租约/CAS/suspend 顺序/令牌 claims/命令不外泄', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const res = await beginSession(user.token, sessionId);
    expect(res.errors).toBeUndefined();
    const tp = res.data.beginSessionTerminalTakeover;
    expect(tp.session).toMatchObject({ status: 'idling', protocolMode: 'ACP', terminalTakeoverActive: true, tuiAttachAvailable: false });
    expect(tp.ptyToken).toMatchObject({ launchMode: 'TUI_ATTACH', attach: false, sessionId, controllerId: fx.controllerId, cwd: fx.cwd });
    expect(tp.ptyToken.ptyId).toMatch(new RegExp(`^${sessionId}:[0-9a-f-]{36}$`));
    expect(Date.parse(tp.ptyToken.expiresAt)).toBeGreaterThan(Date.now());
    expect(JSON.stringify(res)).not.toContain('claude-agent-acp');
    const lease = await readRedisJson(`session:takeover:${sessionId}`);
    expect(lease).toMatchObject({ userId: user.userId, tenantId: user.tenantId, ptyId: tp.ptyToken.ptyId });
    expect(lease.startedAt).toBeTruthy(); expect(lease.lastActivityAt).toBeTruthy(); expect(lease.expiresAt).toBeTruthy();
    const sessionWorkspaceId = String((await sessionDoc(sessionId))?.workspaceId ?? '');
    expect(sessionWorkspaceId).toBeTruthy();
    const claims = await readRedisJson(`pty:token:${tp.ptyToken.token}`);
    expect(claims).toMatchObject({ launchMode: 'TUI_ATTACH', takeoverPtyId: tp.ptyToken.ptyId, ptyId: tp.ptyToken.ptyId, sessionId, controllerId: fx.controllerId, userId: user.userId, workspaceId: sessionWorkspaceId, cwd: fx.cwd });
    expect(claims.command[0]).toBe('claude-agent-acp');
    expect(claims.command.join(' ')).not.toContain('{{');
    expect(claims.command.join(' ')).toContain(fx.cwd);
    const doc = await sessionDoc(sessionId);
    expect(doc).toMatchObject({ terminalTakeoverActive: true, terminalTakeoverPtyId: tp.ptyToken.ptyId, status: 'idling' });
    expect(doc?.terminalTakeoverStartedAt).toBeTruthy(); expect(doc?.terminalTakeoverLeaseExpiresAt).toBeTruthy();
    expect(fx.received['acp:start']?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(fx.received['acp:stop']?.length ?? 0).toBe(0);
    expect(fx.received['acp:suspend']?.at(-1)).toMatchObject({ sessionId });
    expect(fx.received['acp:suspend']?.at(-1)).not.toHaveProperty('command');
    const db = await mongoDb();
    expect(await db!.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId), type: 'notice' })).toBe(0);
  });

  it('API-NTUI8 准入拒绝矩阵（状态/Hosted/PTY_CLI/能力/归属/无命令）逐项零副作用', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const db = await mongoDb();
    const sessionObjectId = new mongoose.Types.ObjectId(sessionId);
    const baselineSuspend = fx.received['acp:suspend']?.length ?? 0;
    const ptyTokensBaseline = (await redis().keys('pty:token:*')).sort();
    const assertNoSideEffects = async (expectedStatus: string, expectedActive: boolean, expectedPtyId: unknown) => {
      const doc = await sessionDoc(sessionId);
      expect(doc?.status).toBe(expectedStatus);
      expect(doc?.terminalTakeoverActive ?? false).toBe(expectedActive);
      expect(doc?.terminalTakeoverPtyId ?? null).toBe(expectedPtyId);
      expect(doc?.terminalTakeoverStartedAt ?? null).toBeNull();
      expect(doc?.terminalTakeoverLeaseExpiresAt ?? null).toBeNull();
      await assertRedisKeyMissing(`session:takeover:${sessionId}`);
      expect((await redis().keys('pty:token:*')).sort()).toEqual(ptyTokensBaseline);
      expect(fx.received['acp:suspend']?.length ?? 0).toBe(baselineSuspend);
      expect(fx.received['acp:stop']?.length ?? 0).toBe(0);
      expect(fx.received['pty:open']?.length ?? 0).toBe(0);
    };

    const outsider = await createFreshUser();
    const outsiderRes = await beginSession(outsider.token, sessionId);
    expect(outsiderRes.errors?.[0]?.message).toBe('Session not found');
    await assertNoSideEffects('idling', false, null);

    for (const [status, message] of [
      ['running', 'session takeover is not available'],
      ['connecting', 'session takeover is not available'],
      ['disconnected', 'session takeover is not available'],
      ['ended', 'session is ended'],
    ] as const) {
      await db!.collection('sessions').updateOne({ _id: sessionObjectId }, { $set: { status } });
      const res = await beginSession(user.token, sessionId);
      expect(res.errors?.[0]?.message).toBe(message);
      await assertNoSideEffects(status, false, null);
    }
    await db!.collection('sessions').updateOne({ _id: sessionObjectId }, { $set: { status: 'idling', runtimeKind: 'HOSTED_TOOL_LOOP' } });
    const hosted = await beginSession(user.token, sessionId);
    expect(hosted.errors?.[0]?.message).toBe('session takeover is not available');
    await assertNoSideEffects('idling', false, null);
    await db!.collection('sessions').updateOne({ _id: sessionObjectId }, { $set: { runtimeKind: 'ACP_CONTROLLER', status: 'idling' } });

    // 无 tuiAttachCommand：使用未配置 TUI 命令的内置 opencode
    const noTui = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: 'opencode' });
    const noTuiRes = await beginSession(user.token, noTui.sessionId);
    expect(noTuiRes.errors?.[0]?.message).toBe('session takeover is not available');
    expect((await sessionDoc(noTui.sessionId))?.terminalTakeoverActive ?? false).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${noTui.sessionId}`);

    // PTY_CLI 会话
    const cli = await createPtyCliSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey: cliHarnessKey });
    const cliRes = await beginSession(user.token, cli.sessionId);
    expect(cliRes.errors?.[0]?.message).toBe('session takeover is not available');
    expect((await sessionDoc(cli.sessionId))?.protocolMode).toBe('PTY_CLI');
    expect((await sessionDoc(cli.sessionId))?.terminalTakeoverActive ?? false).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${cli.sessionId}`);

    // 控制器能力 tuiAttach=false
    fx.setPtyFeatures({ tuiAttach: false, ptyCliHook: true });
    await waitFor(async () => {
      const r = await gql<any>(`query { controllers { id ptyFeatures { tuiAttach } } }`, undefined, user.token);
      return r.data?.controllers?.find((c: any) => c.id === fx.controllerId)?.ptyFeatures?.tuiAttach === false ? true : null;
    }, 8000, 'controller tuiAttach false');
    const capRes = await beginSession(user.token, sessionId);
    expect(capRes.errors?.[0]?.message).toBe('session takeover is not available');
    await assertNoSideEffects('idling', false, null);
    fx.setPtyFeatures({ tuiAttach: true, ptyCliHook: true });
    await waitFor(async () => {
      const r = await gql<any>(`query { controllers { id ptyFeatures { tuiAttach } } }`, undefined, user.token);
      return r.data?.controllers?.find((c: any) => c.id === fx.controllerId)?.ptyFeatures?.tuiAttach === true ? true : null;
    }, 8000, 'controller tuiAttach true');

    // ptyAvailable=false
    await db!.collection('controllers').updateOne({ _id: new mongoose.Types.ObjectId(fx.controllerId) }, { $set: { ptyAvailable: false } });
    await waitFor(async () => {
      const r = await gql<any>(`query { controllers { id ptyAvailable } }`, undefined, user.token);
      return r.data?.controllers?.find((c: any) => c.id === fx.controllerId)?.ptyAvailable === false ? true : null;
    }, 8000, 'controller ptyAvailable false');
    const ptyUnavailable = await beginSession(user.token, sessionId);
    expect(ptyUnavailable.errors?.[0]?.message).toBe('session takeover is not available');
    await assertNoSideEffects('idling', false, null);
    await db!.collection('controllers').updateOne({ _id: new mongoose.Types.ObjectId(fx.controllerId) }, { $set: { ptyAvailable: true } });

    // 控制器离线（status != online）
    await db!.collection('controllers').updateOne({ _id: new mongoose.Types.ObjectId(fx.controllerId) }, { $set: { status: 'offline' } });
    const offline = await beginSession(user.token, sessionId);
    expect(offline.errors?.[0]?.message).toBe('session takeover is not available');
    await assertNoSideEffects('idling', false, null);
    await db!.collection('controllers').updateOne({ _id: new mongoose.Types.ObjectId(fx.controllerId) }, { $set: { status: 'online' } });
  }, 60000);

  it('API-NTUI8 只读六场景与全局只读工作区 developer 真实分支：begin 拒绝、逐场景零副作用', async () => {
    const user = await createFreshUser();
    const db = await mongoDb();
    const scenarios: Array<{ label: string; reason: string; prepare: (fx: any, sessionId: string, workspaceId: string, cleanup: Array<() => Promise<void>>) => Promise<void> | void }> = [
      {
        label: '工作目录缺失',
        reason: 'WORKSPACE_MISSING',
        prepare: (_fx, _sessionId, workspaceId) => {},
      },
      {
        label: '控制器缺失',
        reason: 'CONTROLLER_MISSING',
        prepare: (fx) => {},
      },
      {
        label: '云容器终态',
        reason: 'CLOUD_HOST_DESTROYED',
        prepare: (fx, _sessionId, _workspaceId, cleanup) => {},
      },
      {
        label: '工作组成员会话销毁',
        reason: 'WORKGROUP_MEMBER_DESTROYED',
        prepare: (fx, sessionId, _workspaceId, cleanup) => {},
      },
      {
        label: '工作组成员 FAILED',
        reason: 'WORKGROUP_MEMBER_FAILED',
        prepare: (fx, sessionId, _workspaceId, cleanup) => {},
      },
      {
        label: '工作组归档',
        reason: 'WORKGROUP_ARCHIVED',
        prepare: (fx, sessionId, _workspaceId, cleanup) => {},
      },
    ];
    // 明确逐场景真实构造（每场景独立控制器/目录/会话，互不污染）
    for (const scenario of scenarios) {
      const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
      trackNativeTuiFakeController(fx);
      const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
      const sessionObjectId = new mongoose.Types.ObjectId(sessionId);
      const sessionDocBefore = await db!.collection('sessions').findOne({ _id: sessionObjectId });
      const ptyTokensBefore = (await redis().keys('pty:token:*')).sort();
      const baselineSuspend = fx.received['acp:suspend']?.length ?? 0;
      const extraCleanup: Array<() => Promise<void>> = [];
      if (scenario.reason === 'WORKSPACE_MISSING') {
        await db!.collection('workingdirectories').deleteMany({ _id: new mongoose.Types.ObjectId(fx.workspaceId) });
        await db!.collection('controllerworkspaces').deleteMany({ _id: new mongoose.Types.ObjectId(fx.workspaceId) });
      } else if (scenario.reason === 'CONTROLLER_MISSING') {
        await db!.collection('controllers').deleteOne({ _id: new mongoose.Types.ObjectId(fx.controllerId) });
      } else if (scenario.reason === 'CLOUD_HOST_DESTROYED') {
        await db!.collection('controllers').updateOne({ _id: new mongoose.Types.ObjectId(fx.controllerId) }, { $set: { type: 'cloud' } });
        const hostId = new mongoose.Types.ObjectId();
        await db!.collection('cloudhosts').insertOne({
          _id: hostId, userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId),
          workspaceId: sessionDocBefore?.workspaceId,
          controllerId: new mongoose.Types.ObjectId(fx.controllerId), status: 'STOPPED', deletedAt: null,
          name: `ro-host-${hostId}`, harnessTypes: ['OPENCODE'], createdAt: new Date(), updatedAt: new Date(),
        });
        // 同时保留清理兜底
        extraCleanup.push(async () => { await db!.collection('cloudhosts').deleteMany({ controllerId: new mongoose.Types.ObjectId(fx.controllerId) }); });
      } else {
        const groupId = new mongoose.Types.ObjectId();
        const memberId = new mongoose.Types.ObjectId();
        await db!.collection('sessions').updateOne(
          { _id: sessionObjectId },
          { $set: { workgroupInstanceId: groupId, workgroupMemberId: memberId } },
        );
        await db!.collection('workgroups').insertOne({
          _id: groupId, userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId),
          workspaceId: sessionDocBefore?.workspaceId,
          name: `ro-wg-${groupId}`, goal: 'test', controllerId: new mongoose.Types.ObjectId(fx.controllerId),
          workingDirectoryId: new mongoose.Types.ObjectId(fx.workspaceId), controllerWorkspaceId: new mongoose.Types.ObjectId(fx.workspaceId),
          agentConfig: { acpServerType: 'opencode', initNewWorktree: false },
          status: scenario.reason === 'WORKGROUP_ARCHIVED' ? 'ARCHIVED' : 'ACTIVE',
          archivedAt: scenario.reason === 'WORKGROUP_ARCHIVED' ? new Date() : null,
          deletedAt: null, createdAt: new Date(), updatedAt: new Date(),
        });
        await db!.collection('workgroupmembers').insertOne({
          _id: memberId, userId: new mongoose.Types.ObjectId(user.userId), tenantId: new mongoose.Types.ObjectId(user.tenantId),
          workgroupId: groupId, slug: 'm1', kind: 'MEMBER', subject: 'm1',
          state: scenario.reason === 'WORKGROUP_MEMBER_FAILED' ? 'FAILED' : scenario.reason === 'WORKGROUP_MEMBER_DESTROYED' ? 'DESTROYED' : 'ACTIVE',
          sessionId: sessionObjectId, createdAt: new Date(), updatedAt: new Date(),
        });
        extraCleanup.push(async () => {
          await db!.collection('workgroups').deleteOne({ _id: groupId });
          await db!.collection('workgroupmembers').deleteOne({ _id: memberId });
        });
      }
      try {
        await expectHookBeginRejected(beginSession, user.token, sessionId, scenario.reason);
        const reasonRes = await gql<any>(`query($id: ID!){ session(id:$id) { readOnlyReason } }`, { id: sessionId }, user.token);
        expect(reasonRes.errors, scenario.label).toBeUndefined();
        expect(reasonRes.data.session.readOnlyReason, scenario.label).toBe(scenario.reason);
        const afterDoc = await db!.collection('sessions').findOne({ _id: sessionObjectId });
        expect(afterDoc?.status, scenario.label).toBe('idling');
        expect(afterDoc?.terminalTakeoverActive ?? false, scenario.label).toBe(false);
        expect(afterDoc?.terminalTakeoverPtyId ?? null, scenario.label).toBeNull();
        expect(afterDoc?.terminalTakeoverStartedAt ?? null, scenario.label).toBeNull();
        expect(afterDoc?.terminalTakeoverLeaseExpiresAt ?? null, scenario.label).toBeNull();
        await assertRedisKeyMissing(`session:takeover:${sessionId}`);
        expect((await redis().keys('pty:token:*')).sort(), scenario.label).toEqual(ptyTokensBefore);
        expect(fx.received['acp:suspend']?.length ?? 0, scenario.label).toBe(baselineSuspend);
        expect(fx.received['acp:stop']?.length ?? 0, scenario.label).toBe(0);
        expect(fx.received['pty:open']?.length ?? 0, scenario.label).toBe(0);
      } finally {
        for (const fn of extraCleanup) await fn().catch(() => undefined);
      }
    }

    // 全局只读工作区 developer：真实团队租户；管理员阶段造控制器/目录/会话后降级 developer
    const member = await createFreshUser();
    const team = await createTeamWorkspace(member.token, member.username, 'admin');
    const globalHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const teamFx = await createNativeTuiFakeControllerWithWorkspace(member.token, { headers: globalHeaders });
    trackNativeTuiFakeController(teamFx);
    const teamSession = await createIdleAcpSession({ token: member.token, controllerId: teamFx.controllerId, workspaceId: teamFx.workspaceId, harnessKey, headers: globalHeaders });
    await setTenantMemberRole(team.tenantId, member.userId, 'developer');
    const ptyTokensBefore = (await redis().keys('pty:token:*')).sort();
    const baselineSuspend = teamFx.received['acp:suspend']?.length ?? 0;
    const readOnlyBegin = await beginSession(member.token, teamSession.sessionId, globalHeaders);
    expect(readOnlyBegin.errors?.[0]?.message).toBe('global workspace is read-only');
    const doc = await sessionDoc(teamSession.sessionId);
    expect(doc?.terminalTakeoverActive ?? false).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${teamSession.sessionId}`);
    expect((await redis().keys('pty:token:*')).sort()).toEqual(ptyTokensBefore);
    expect(teamFx.received['acp:suspend']?.length ?? 0).toBe(baselineSuspend);
    expect(teamFx.received['pty:open']?.length ?? 0).toBe(0);
  }, 120000);

  it('API-NTUI9 并发 begin 单赢家（SET NX+CAS）且仅一次 suspend/一组字段', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const results = await Promise.all([beginSession(user.token, sessionId), beginSession(user.token, sessionId), beginSession(user.token, sessionId)]);
    const successes = results.filter((r) => r.data?.beginSessionTerminalTakeover);
    expect(successes).toHaveLength(1);
    expect(results.filter((r) => r.errors?.[0]?.message === 'session takeover is active')).toHaveLength(2);
    expect(fx.received['acp:suspend']?.length).toBe(1);
    expect(fx.received['acp:stop']?.length ?? 0).toBe(0);
    const lease = await readRedisJson(`session:takeover:${sessionId}`);
    expect(lease).toMatchObject({ userId: user.userId, ptyId: successes[0]!.data.beginSessionTerminalTakeover.ptyToken.ptyId });
    const doc = await sessionDoc(sessionId);
    expect(doc).toMatchObject({ terminalTakeoverActive: true, status: 'idling', terminalTakeoverPtyId: lease.ptyId });
    const survivors = await mongoDb();
    expect(await survivors!.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId), type: 'notice' })).toBe(0);
  });

  it('API-NTUI10 acp:suspend 语义验证与挂起失败原子回滚', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { neverAckSuspend: false });
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const ok = await beginSession(user.token, sessionId);
    expect(ok.errors).toBeUndefined();
    const suspend = fx.received['acp:suspend']!.at(-1)!;
    expect(Object.keys(suspend).filter((k) => !k.startsWith('_')).sort()).toEqual(['requestId', 'sessionId']);
    const db = await mongoDb();
    expect(await db!.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(sessionId) })).toMatchObject({ status: 'idling', terminalTakeoverActive: true });
    expect(await db!.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId), type: 'notice' })).toBe(0);

    const failFx = await createNativeTuiFakeControllerWithWorkspace(user.token, { failSuspend: true });
    trackNativeTuiFakeController(failFx);
    const s2 = await createIdleAcpSession({ token: user.token, controllerId: failFx.controllerId, workspaceId: failFx.workspaceId, harnessKey });
    const failed = await beginSession(user.token, s2.sessionId);
    expect(failed.errors?.[0]?.message).toBe('session takeover is not available');
    const doc = await sessionDoc(s2.sessionId);
    expect(doc?.terminalTakeoverActive).toBe(false);
    expect(doc?.terminalTakeoverPtyId ?? null).toBeNull();
    expect(doc?.terminalTakeoverStartedAt ?? null).toBeNull();
    expect(doc?.terminalTakeoverLeaseExpiresAt ?? null).toBeNull();
    expect(doc?.status).toBe('idling');
    expect(doc?.externalSessionId).toBeTruthy();
    await assertRedisKeyMissing(`session:takeover:${s2.sessionId}`);
    expect(failFx.received['pty:open']?.length ?? 0).toBe(0);
    expect(failFx.received['acp:stop']?.length ?? 0).toBe(0);
  });

  it('API-NTUI11 接管期全量写路径锁定（聊天/队列/回滚/模式模型/配置/fork/handoff/cancelGeneration/SHELL 令牌）且只读查询放行', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const begun = await beginSession(user.token, sessionId);
    expect(begun.errors).toBeUndefined();
    const db = await mongoDb();
    const beforeMsgs = await db!.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) });
    const beforeQueue = await db!.collection('sessionqueuedprompts').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) });
    const beforeSessions = await db!.collection('sessions').countDocuments({ userId: new mongoose.Types.ObjectId(user.userId) });
    const mutations: Array<[string, string, Record<string, unknown>]> = [
      ['sendSessionMessage', `mutation($id: ID!,$c: String!){ sendSessionMessage(sessionId:$id, content:$c) { id } }`, { id: sessionId, c: 'hi' }],
      ['enqueueSessionPrompt', `mutation($id: ID!,$c: String!){ enqueueSessionPrompt(sessionId:$id, content:$c) { id } }`, { id: sessionId, c: 'hi' }],
      ['steerSession', `mutation($id: ID!,$c: String!){ steerSession(sessionId:$id, content:$c) { id } }`, { id: sessionId, c: 'hi' }],
      ['setSessionMode', `mutation($id: ID!){ setSessionMode(sessionId:$id, modeId:"plan") }`, { id: sessionId }],
      ['setSessionModel', `mutation($id: ID!){ setSessionModel(sessionId:$id, modelId:"m1") }`, { id: sessionId }],
      ['setSessionConfigOption', `mutation($id: ID!){ setSessionConfigOption(sessionId:$id, configId:"c1", value:"true") }`, { id: sessionId }],
      ['forkSession', `mutation($id: ID!){ forkSession(input:{sessionId:$id}) { session { id } } }`, { id: sessionId }],
      ['handoffSession', `mutation($id: ID!){ handoffSession(input:{sourceSessionId:$id, targetAcpServerType:"opencode"}) { session { id } } }`, { id: sessionId }],
      ['cancelGeneration', `mutation($id: ID!){ cancelGeneration(sessionId:$id) }`, { id: sessionId }],
      ['createSessionPtyToken', `mutation($id: ID!){ createSessionPtyToken(sessionId:$id) { token } }`, { id: sessionId }],
      ['updateQueuedPrompt', `mutation($id: ID!){ updateQueuedPrompt(sessionId:$id, queuedPromptId:"000000000000000000000000", content:"x") { id } }`, { id: sessionId }],
      ['removeQueuedPrompt', `mutation($id: ID!){ removeQueuedPrompt(sessionId:$id, queuedPromptId:"000000000000000000000000") }`, { id: sessionId }],
      ['dispatchQueuedPrompt', `mutation($id: ID!){ dispatchQueuedPrompt(sessionId:$id) { id } }`, { id: sessionId }],
      ['revertSessionToCheckpoint', `mutation($id: ID!){ revertSessionToCheckpoint(sessionId:$id, checkpointId:"000000000000000000000000", mode:CODE_ONLY) { preRevertCheckpointId } }`, { id: sessionId }],
      ['undoCheckpointRevert', `mutation($id: ID!){ undoCheckpointRevert(sessionId:$id, preRevertCheckpointId:"000000000000000000000000") }`, { id: sessionId }],
    ];
    for (const [name, query, variables] of mutations) {
      const res = await gql<any>(query, variables, user.token);
      expect(res.errors?.[0]?.message, `${name} should be locked`).toBe('session takeover is active');
      expect(res.errors?.[0]?.extensions?.code ?? 'BAD_USER_INPUT', `${name} not internal`).not.toBe('INTERNAL_SERVER_ERROR');
    }
    expect(await db!.collection('sessions').countDocuments({ userId: new mongoose.Types.ObjectId(user.userId) })).toBe(beforeSessions);
    expect(await db!.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) })).toBe(beforeMsgs);
    expect(await db!.collection('sessionqueuedprompts').countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId) })).toBe(beforeQueue);
    expect(fx.events.filter((e) => ['acp:start', 'acp:resume', 'acp:set-mode', 'acp:set-model', 'acp:prompt'].includes(e.name)).length).toBe(1); // only initial acp:start
    expect(fx.received['pty:open']?.length ?? 0).toBe(0);
    // 只读查询放行
    const detail = await gql<any>(`query($id: ID!){ session(id:$id){ id status terminalTakeoverActive } }`, { id: sessionId }, user.token);
    expect(detail.errors).toBeUndefined();
    expect(detail.data.session.terminalTakeoverActive).toBe(true);
    const todos = await gql<any>(`query { getTodoList { id } }`, undefined, user.token);
    expect(todos.errors).toBeUndefined();
  });

  it('API-NTUI12 手动 end：pty:close→pty_exit→CAS 释放→acp:resume 顺序、Notice 恰好一条与幂等', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { cliExitDelayMs: 200 });
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const begun = await beginSession(user.token, sessionId);
    const ptyToken = begun.data.beginSessionTerminalTakeover.ptyToken;
    const pty = await openPtySocket(ptyToken.token); trackPtySocket(pty);
    pty.open(ptyToken.ptyId); await pty.waitEvent('pty:started');
    const end = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error session{ id terminalTakeoverActive tuiAttachAvailable } } }`, { id: sessionId }, user.token);
    expect(end.errors).toBeUndefined();
    expect(end.data.endSessionTerminalTakeover).toMatchObject({ success: true, resumed: true, error: null });
    expect(end.data.endSessionTerminalTakeover.session).toMatchObject({ terminalTakeoverActive: false });
    await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!){ session(id:$id) { status terminalTakeoverActive tuiAttachAvailable } }`, { id: sessionId }, user.token);
      return r.data?.session?.status === 'idling' && r.data.session.terminalTakeoverActive === false && r.data.session.tuiAttachAvailable === true ? r.data.session : null;
    }, 8000, 'ended takeover session returns idling + tuiAttachAvailable');
    const closeIndex = fx.events.findIndex((e) => e.name === 'pty:close');
    const resumeIndex = fx.events.findIndex((e) => e.name === 'acp:resume');
    expect(closeIndex).toBeGreaterThanOrEqual(0);
    expect(resumeIndex).toBeGreaterThan(closeIndex);
    expect(fx.received['pty:close']!.at(-1)).toMatchObject({ ptyId: ptyToken.ptyId, launchMode: 'TUI_ATTACH', ackIfMissing: true });
    const doc = await sessionDoc(sessionId);
    expect(doc).toMatchObject({ terminalTakeoverActive: false, terminalTakeoverPtyId: null, terminalTakeoverStartedAt: null, terminalTakeoverLeaseExpiresAt: null });
    await assertRedisKeyMissing(`session:takeover:${sessionId}`);
    await waitFor(async () => (await redis().get(`pty:bind:${ptyToken.ptyId}`)) === null, 5000, 'pty bind cleaned');
    const notices = await assertNoticeMessages(sessionId, { count: 1, title: '已结束终端接管', source: 'terminal_takeover', resumed: true });
    const content = notices[0]!.content as any;
    const meta = typeof notices[0]!.metadata === 'string' ? JSON.parse(notices[0]!.metadata) : notices[0]!.metadata;
    expect(notices[0]).toMatchObject({ direction: 'output', type: 'notice', subagentId: null });
    expect(content.description).toContain('终端接管已结束');
    expect(content.description).toContain('user_close');
    expect(content.description).toContain('对话已恢复');
    expect(content.body ?? '').not.toContain('pty');
    expect(meta).toMatchObject({ source: 'terminal_takeover', ptyId: ptyToken.ptyId, exitReason: 'user_close', resumed: true });
    const end2 = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error } }`, { id: sessionId }, user.token);
    expect(end2.data.endSessionTerminalTakeover).toMatchObject({ success: false, resumed: false, error: null });
    expect(fx.events.filter((e) => e.name === 'acp:resume')).toHaveLength(1);
    await assertNoticeMessages(sessionId, { count: 1 });
  });

  it('API-NTUI13 TAKEOVER_CLEANUP_TIMEOUT：超时保持 active/租约/零 resume/无 Notice，补发 pty_exit 仅 resume 一次/Notice 一条', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token, { neverAckCliExit: true });
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const begun = await beginSession(user.token, sessionId);
    const ptyToken = begun.data.beginSessionTerminalTakeover.ptyToken;
    const pty = await openPtySocket(ptyToken.token); trackPtySocket(pty);
    pty.open(ptyToken.ptyId); await pty.waitEvent('pty:started');
    const expectedTimeoutMs = Number(process.env.TAKEOVER_CLEANUP_TIMEOUT_MS || 8000);
    const startedAt = Date.now();
    const res = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error } }`, { id: sessionId }, user.token);
    const elapsed = Date.now() - startedAt;
    expect(elapsed).toBeGreaterThanOrEqual(Math.max(500, expectedTimeoutMs - 1500));
    expect(elapsed).toBeLessThan(expectedTimeoutMs + 5000);
    expect(res.data.endSessionTerminalTakeover).toMatchObject({ success: false, resumed: false, error: 'TAKEOVER_CLEANUP_TIMEOUT' });
    const lease = await readRedisJson(`session:takeover:${sessionId}`);
    expect(lease).not.toBeNull();
    const doc = await sessionDoc(sessionId);
    expect(doc).toMatchObject({ terminalTakeoverActive: true, terminalTakeoverPtyId: ptyToken.ptyId });
    expect(doc?.terminalTakeoverStartedAt).toBeTruthy(); expect(doc?.terminalTakeoverLeaseExpiresAt).toBeTruthy();
    expect(fx.events.filter((e) => e.name === 'acp:resume')).toHaveLength(0);
    await assertNoticeMessages(sessionId, { count: 0 });
    fx.emitPtyExit(ptyToken.ptyId);
    await waitFor(async () => (await readRedisJson(`session:takeover:${sessionId}`)) === null, 8000, 'event release');
    await waitFor(() => fx.events.filter((e) => e.name === 'acp:resume').length === 1, 5000, 'resume once');
    await assertNoticeMessages(sessionId, { count: 1, title: '已结束终端接管', source: 'terminal_takeover', resumed: true });
    await waitFor(async () => (await redis().get(`pty:bind:${ptyToken.ptyId}`)) === null, 5000, 'pty bind cleaned');
    const retry = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error } }`, { id: sessionId }, user.token);
    expect(retry.data.endSessionTerminalTakeover).toMatchObject({ success: false, resumed: false, error: null });
    expect(fx.events.filter((e) => e.name === 'acp:resume')).toHaveLength(1);
    await assertNoticeMessages(sessionId, { count: 1 });
  });

  it('API-NTUI14 自动兜底：pty_exit/pty_error/浏览器断开均释放恢复至多一条 Notice，旧事件幂等', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    for (const scenario of ['pty_exit', 'pty_error', 'disconnect'] as const) {
      const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
      const begun = await beginSession(user.token, sessionId);
      const ptyToken = begun.data.beginSessionTerminalTakeover.ptyToken;
      const pty = await openPtySocket(ptyToken.token); trackPtySocket(pty);
      pty.open(ptyToken.ptyId); await pty.waitEvent('pty:started');
      const beforeResume = fx.events.filter((e) => e.name === 'acp:resume').length;
      if (scenario === 'pty_exit') fx.emitPtyExit(ptyToken.ptyId, { reason: 'cli_exit' });
      else if (scenario === 'pty_error') fx.client.emit('pty:error', { ptyId: ptyToken.ptyId, code: 'COMMAND_INVALID', message: 'COMMAND_INVALID' });
      else pty.close();
      await waitFor(async () => (await readRedisJson(`session:takeover:${sessionId}`)) === null, 8000, `${scenario} release`);
      await waitFor(() => fx.events.filter((e) => e.name === 'acp:resume').length === beforeResume + 1, 5000, `${scenario} resume once`);
      await waitFor(async () => {
        try { await assertNoticeMessages(sessionId, { count: 1, title: '已结束终端接管', source: 'terminal_takeover', resumed: true }); return true; } catch { return false; }
      }, 8000, `${scenario} notice`);
      await waitFor(async () => (await redis().get(`pty:bind:${ptyToken.ptyId}`)) === null, 5000, 'pty bind cleaned');
      if (scenario === 'disconnect') expect(fx.received['pty:close']?.length ?? 0).toBeGreaterThan(0);
      fx.emitPtyExit(ptyToken.ptyId, { reason: 'cli_exit' });
      await sleep(250);
      expect(fx.events.filter((e) => e.name === 'acp:resume').length).toBe(beforeResume + 1);
      await assertNoticeMessages(sessionId, { count: 1 });
    }
  });

  it('API-NTUI15 关闭/删除/只读变化/控制器离线释放只清理不恢复、不写 Notice', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    // close
    const s1 = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    await beginSession(user.token, s1.sessionId);
    const resumeBefore = fx.events.filter((e) => e.name === 'acp:resume').length;
    const close = await gql<any>(`mutation($id: ID!){ closeSession(id:$id) }`, { id: s1.sessionId }, user.token);
    expect(close.data.closeSession).toBe(true);
    expect(fx.events.filter((e) => e.name === 'acp:resume').length).toBe(resumeBefore);
    expect((await sessionDoc(s1.sessionId))?.terminalTakeoverActive).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${s1.sessionId}`);
    await assertNoticeMessages(s1.sessionId, { count: 0 });
    // delete
    const s2 = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    await beginSession(user.token, s2.sessionId);
    const del = await gql<any>(`mutation($id: ID!){ deleteSession(id:$id) }`, { id: s2.sessionId }, user.token);
    expect(del.data.deleteSession).toBe(true);
    expect((await sessionDoc(s2.sessionId))?.terminalTakeoverActive ?? false).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${s2.sessionId}`);
    await assertNoticeMessages(s2.sessionId, { count: 0 });
    // controller offline（真实断开 controller socket）=> 只清理不恢复、不写 Notice
    const s3 = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    await beginSession(user.token, s3.sessionId);
    const offlineResume = fx.events.filter((e) => e.name === 'acp:resume').length;
    fx.stop();
    await waitFor(async () => (await readRedisJson(`session:takeover:${s3.sessionId}`)) === null, 8000, 'offline cleanup');
    await sleep(200);
    expect(fx.events.filter((e) => e.name === 'acp:resume').length).toBe(offlineResume);
    expect((await sessionDoc(s3.sessionId))?.terminalTakeoverActive ?? false).toBe(false);
    await assertNoticeMessages(s3.sessionId, { count: 0 });
  }, 60000);

  it('API-NTUI16 ACTIVE_PENDING 无 pty:open 释放走 ackIfMissing 立即确认、旧令牌/迟到事件被拒', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const begun = await beginSession(user.token, sessionId);
    const ptyToken = begun.data.beginSessionTerminalTakeover.ptyToken;
    const startedAt = Date.now();
    const end = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error } }`, { id: sessionId }, user.token);
    expect(Date.now() - startedAt).toBeLessThan(5000);
    expect(end.data.endSessionTerminalTakeover).toMatchObject({ success: true, resumed: true, error: null });
    expect(fx.received['pty:close']?.at(-1)).toMatchObject({ ptyId: ptyToken.ptyId, launchMode: 'TUI_ATTACH', ackIfMissing: true });
    expect(fx.received['pty:open']?.length ?? 0).toBe(0);
    await assertNoticeMessages(sessionId, { count: 1 });
    const old = await openPtySocket(ptyToken.token, { waitConnect: false }); trackPtySocket(old);
    await waitFor(async () => old.connectError !== null || old.socket.connected, 3000, 'old token rejected');
    expect(old.connectError).toBeTruthy();
    await waitFor(async () => (await redis().get(`pty:bind:${ptyToken.ptyId}`)) === null, 5000, 'pty bind cleaned');
    const resumeCount = fx.events.filter((e) => e.name === 'acp:resume').length;
    fx.emitPtyExit(ptyToken.ptyId);
    await sleep(250);
    expect(fx.events.filter((e) => e.name === 'acp:resume').length).toBe(resumeCount);
    await assertNoticeMessages(sessionId, { count: 1 });
  });

  it('API-NTUI17 权限、团队 normalWs/globalWs 只读、跨工作区隔离与管理员接口拒绝矩阵', async () => {
    const user = await createFreshUser();
    const other = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const { sessionId } = await createIdleAcpSession({ token: user.token, controllerId: fx.controllerId, workspaceId: fx.workspaceId, harnessKey });
    const otherEnd = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id) { success } }`, { id: sessionId }, other.token);
    expect(otherEnd.errors?.[0]?.message).toBe('Session not found');
    const otherBegin = await gql<any>(`mutation($id: ID!){ beginSessionTerminalTakeover(sessionId:$id) { session { id } } }`, { id: sessionId }, other.token);
    expect(otherBegin.errors?.[0]?.message).toBe('Session not found');
    expect((await sessionDoc(sessionId))?.terminalTakeoverActive ?? false).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${sessionId}`);
    const adminAnon = await adminGql(`query { adminHarnessConfigs { harnessKey } }`);
    expect(adminAnon.errors?.[0]?.message).toBe('Not authenticated');
    const userAdmin = await adminGql(`query { adminHarnessConfigs { harnessKey } }`, undefined, user.token);
    expect(userAdmin.errors?.[0]?.message).toBe('Not authenticated');
    const upsert = await adminGql(`mutation { upsertHarnessConfig(harnessKey: "opencode", compactCommand: "/x") { harnessKey } }`, undefined, user.token);
    expect(upsert.errors?.[0]?.message).toBe('Not authenticated');

    // 团队租户：管理员阶段造 normalWs/globalWs 夹具，随后降级 developer 验证读权限边界
    const member = await createFreshUser();
    const team = await createTeamWorkspace(member.token, member.username, 'admin');
    const normalHeaders = { 'x-workspace-id': team.workspaceId };
    const globalHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const normalFx = await createNativeTuiFakeControllerWithWorkspace(member.token, { headers: normalHeaders });
    trackNativeTuiFakeController(normalFx);
    const normalSession = await createIdleAcpSession({
      token: member.token, controllerId: normalFx.controllerId, workspaceId: normalFx.workspaceId, harnessKey, headers: normalHeaders,
    });
    const secondWsRes = await gql<any>(
      `mutation CreateTenantWorkspace($name: String!) { createTenantWorkspace(name: $name) { id } }`,
      { name: `ntui-ws2-${Date.now().toString(36)}` },
      member.token,
      globalHeaders,
    );
    expect(secondWsRes.errors).toBeUndefined();
    const secondWsId = secondWsRes.data.createTenantWorkspace.id as string;
    const globalFx = await createNativeTuiFakeControllerWithWorkspace(member.token, { headers: globalHeaders });
    trackNativeTuiFakeController(globalFx);
    const globalActiveSession = await createIdleAcpSession({
      token: member.token, controllerId: globalFx.controllerId, workspaceId: globalFx.workspaceId, harnessKey, headers: globalHeaders,
    });
    const globalFx2 = await createNativeTuiFakeControllerWithWorkspace(member.token, { headers: globalHeaders });
    trackNativeTuiFakeController(globalFx2);
    const globalBeginDeniedSession = await createIdleAcpSession({
      token: member.token, controllerId: globalFx2.controllerId, workspaceId: globalFx2.workspaceId, harnessKey, headers: globalHeaders,
    });
    // 管理员先对 globalActiveSession 发起 active 接管，用于验证 developer 归属者只读 end 清理
    const adminGlobalBegin = await beginSession(member.token, globalActiveSession.sessionId, globalHeaders);
    expect(adminGlobalBegin.errors).toBeUndefined();
    expect(adminGlobalBegin.data.beginSessionTerminalTakeover.session.terminalTakeoverActive).toBe(true);
    // 降级 developer + 补齐 normalWs/W2 workspacemembers 可访问性
    await setTenantMemberRole(team.tenantId, member.userId, 'developer');
    const db = await mongoDb();
    const now = new Date();
    await db!.collection('workspacemembers').insertMany([
      { workspaceId: new mongoose.Types.ObjectId(team.workspaceId), tenantId: new mongoose.Types.ObjectId(team.tenantId), userId: new mongoose.Types.ObjectId(member.userId), createdAt: now, updatedAt: now },
      { workspaceId: new mongoose.Types.ObjectId(secondWsId), tenantId: new mongoose.Types.ObjectId(team.tenantId), userId: new mongoose.Types.ObjectId(member.userId), createdAt: now, updatedAt: now },
    ]);
    trackCleanup(async () => {
      await db!.collection('workspacemembers').deleteMany({ userId: new mongoose.Types.ObjectId(member.userId), workspaceId: { $in: [new mongoose.Types.ObjectId(team.workspaceId), new mongoose.Types.ObjectId(secondWsId)] } });
      await db!.collection('workspaces').deleteOne({ _id: new mongoose.Types.ObjectId(secondWsId) });
    });

    // devMember normalWs：可 begin/end 团队会话
    const memberBegin = await beginSession(member.token, normalSession.sessionId, normalHeaders);
    expect(memberBegin.errors).toBeUndefined();
    expect(memberBegin.data.beginSessionTerminalTakeover.session).toMatchObject({ id: normalSession.sessionId, terminalTakeoverActive: true });
    const memberEnd = await gql<any>(
      `mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error session{ id terminalTakeoverActive } } }`,
      { id: normalSession.sessionId },
      member.token,
      normalHeaders,
    );
    expect(memberEnd.errors).toBeUndefined();
    expect(memberEnd.data.endSessionTerminalTakeover).toMatchObject({ success: true, resumed: true, error: null, session: { terminalTakeoverActive: false } });
    await assertRedisKeyMissing(`session:takeover:${normalSession.sessionId}`);
    await assertNoticeMessages(normalSession.sessionId, { count: 1, title: '已结束终端接管', source: 'terminal_takeover', resumed: true });
    const normalSessionDoc = await sessionDoc(normalSession.sessionId);
    expect(String(normalSessionDoc?.tenantId ?? '')).toBe(team.tenantId);
    expect(String(normalSessionDoc?.workspaceId ?? '')).toBe(team.workspaceId);

    // devNonMember：未加入 team 的用户即使带团队 x-workspace-id 也不可见且零副作用
    const nonMember = await createFreshUser();
    const normalSuspendedBefore = normalFx.received['acp:suspend']?.length ?? 0;
    const nmTokensBefore = (await redis().keys('pty:token:*')).sort();
    const nmBegin = await beginSession(nonMember.token, normalSession.sessionId, normalHeaders);
    expect(nmBegin.errors?.[0]?.message).toBe('workspace not found');
    const nmEnd = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success } }`, { id: normalSession.sessionId }, nonMember.token, normalHeaders);
    expect(nmEnd.errors?.[0]?.message).toBe('workspace not found');
    expect((await sessionDoc(normalSession.sessionId))?.terminalTakeoverActive ?? false).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${normalSession.sessionId}`);
    expect((await redis().keys('pty:token:*')).sort()).toEqual(nmTokensBefore);
    expect(normalFx.received['acp:suspend']?.length ?? 0).toBe(normalSuspendedBefore);

    // 跨工作区隔离：W1 会话在 W2 上下文不可见（developer 为 W2 成员）
    const secondHeaders = { 'x-workspace-id': secondWsId };
    const crossBegin = await beginSession(member.token, normalSession.sessionId, secondHeaders);
    expect(crossBegin.errors?.[0]?.message).toBe('Session not found');
    const crossEnd = await gql<any>(`mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success } }`, { id: normalSession.sessionId }, member.token, secondHeaders);
    expect(crossEnd.errors?.[0]?.message).toBe('Session not found');
    expect((await sessionDoc(normalSession.sessionId))?.terminalTakeoverActive ?? false).toBe(false);

    // 全局工作区 developer：已 active 归属者 end 允许清理、不恢复/不写 Notice
    const activeResumeBefore = globalFx.received['acp:resume']?.length ?? 0;
    const globalEnd = await gql<any>(
      `mutation($id: ID!){ endSessionTerminalTakeover(sessionId:$id){ success resumed error session{ id terminalTakeoverActive } } }`,
      { id: globalActiveSession.sessionId },
      member.token,
      globalHeaders,
    );
    expect(globalEnd.errors).toBeUndefined();
    expect(globalEnd.data.endSessionTerminalTakeover).toMatchObject({ success: true, resumed: false, error: null, session: { id: globalActiveSession.sessionId, terminalTakeoverActive: false } });
    expect((await sessionDoc(globalActiveSession.sessionId))?.terminalTakeoverActive).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${globalActiveSession.sessionId}`);
    expect(globalFx.received['acp:resume']?.length ?? 0).toBe(activeResumeBefore);
    await assertNoticeMessages(globalActiveSession.sessionId, { count: 0 });

    // 全局工作区 developer：新 begin 拒绝 global workspace is read-only 且零副作用
    const globalTokensBefore = (await redis().keys('pty:token:*')).sort();
    const globalSuspendBefore = globalFx2.received['acp:suspend']?.length ?? 0;
    const globalBeginDenied = await beginSession(member.token, globalBeginDeniedSession.sessionId, globalHeaders);
    expect(globalBeginDenied.errors?.[0]?.message).toBe('global workspace is read-only');
    expect((await sessionDoc(globalBeginDeniedSession.sessionId))?.terminalTakeoverActive ?? false).toBe(false);
    await assertRedisKeyMissing(`session:takeover:${globalBeginDeniedSession.sessionId}`);
    expect((await redis().keys('pty:token:*')).sort()).toEqual(globalTokensBefore);
    expect(globalFx2.received['acp:suspend']?.length ?? 0).toBe(globalSuspendBefore);
    expect(globalFx2.received['pty:open']?.length ?? 0).toBe(0);
  }, 120000);
});
