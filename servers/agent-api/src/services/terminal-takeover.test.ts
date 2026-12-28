import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mongoose from 'mongoose';
const fixture = JSON.parse(
  readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'),
) as {
  sessionTakeover: {
    ptyStarted: Record<string, unknown>;
    ptyExit: Record<string, unknown>;
    ptyError: Record<string, unknown>;
  };
};

const h = vi.hoisted(() => ({
  session: { findOne: vi.fn(), findById: vi.fn(), findOneAndUpdate: vi.fn(), updateOne: vi.fn(), find: vi.fn() },
  controller: { findOne: vi.fn(), findById: vi.fn() },
  workingDirectory: { exists: vi.fn(), find: vi.fn() },
  cloudHost: { findOne: vi.fn() },
  workgroup: { findOne: vi.fn() },
  workgroupMember: { findOne: vi.fn() },
  legacyFindOneWorkingDirectory: vi.fn(),
  redis: { set: vi.fn(), get: vi.fn(), del: vi.fn(), ttl: vi.fn() },
  publish: vi.fn(),
  getTui: vi.fn(),
  resolveWorkspace: vi.fn(async () => undefined),
  warn: vi.fn(),
  issuePtyToken: vi.fn(),
}));
vi.mock('../observability/logger.js', () => ({ logger: { child: () => ({ info: vi.fn(), warn: h.warn, error: vi.fn(), debug: vi.fn() }) } }));
vi.mock('../models/session.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../models/session.js')>()), Session: h.session }));
vi.mock('../models/controller.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../models/controller.js')>()), Controller: h.controller }));
vi.mock('../models/working-directory.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../models/working-directory.js')>()), WorkingDirectory: h.workingDirectory }));
vi.mock('../models/cloud-host.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../models/cloud-host.js')>()), CloudHost: h.cloudHost }));
vi.mock('../models/workgroup.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../models/workgroup.js')>()), Workgroup: h.workgroup }));
vi.mock('../models/workgroup-member.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('../models/workgroup-member.js')>()), WorkgroupMember: h.workgroupMember }));
vi.mock('./working-directory-compat.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./working-directory-compat.js')>()), legacyFindOneWorkingDirectory: h.legacyFindOneWorkingDirectory }));
vi.mock('../middleware/redis.js', () => ({ getRedisClient: () => h.redis }));
vi.mock('../middleware/publish.js', () => ({ publish: h.publish }));
vi.mock('./harness-runtime.js', () => ({ getTuiAttachCommand: h.getTui, getHarnessRuntimeDefinition: vi.fn(async () => null) }));
vi.mock('./resource-scope/session-gate.js', () => ({ resolveSessionScopeForPty: vi.fn(async () => ({})) }));
vi.mock('./session-workspace.js', () => ({ resolveSessionWorkspaceByDoc: h.resolveWorkspace }));
vi.mock('./pty-token.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./pty-token.js')>()), issuePtyToken: h.issuePtyToken }));

import { terminalTakeoverService, TerminalTakeoverService, TAKEOVER_CLEANUP_TIMEOUT_ERROR, TAKEOVER_ACTIVE_ERROR } from './terminal-takeover.js';
import { config } from '../config/index.js';
import { getWorkspaceContext, runWithWorkspace } from './workspace-context.js';
import { sessionService } from './session.js';

const SESSION = {
  _id: 'sess-1',
  userId: 'u1',
  protocolMode: 'ACP',
  status: 'idling',
  terminalTakeoverActive: false,
  acpServerType: 'opencode',
  externalSessionId: 'ext-1',
  cwd: '/repo',
  controllerId: 'c1',
  tenantId: 't1',
  workspaceId: 'w1',
};

function lean(v: unknown) {
  const result = { lean: vi.fn(async () => v), select: vi.fn(() => ({ lean: vi.fn(async () => v) })) };
  return result;
}

function selectDoc(v: unknown) {
  return { select: vi.fn(() => ({ lean: vi.fn(async () => v) })) };
}

describe('terminal-takeover 服务（轨道 A）', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    h.resolveWorkspace.mockResolvedValue(undefined);
    vi.spyOn(sessionService, 'assertSessionWritable').mockResolvedValue(undefined);
    vi.spyOn(sessionService, 'resumeForTakeover').mockResolvedValue({ success: true, status: 'connecting' });
    vi.spyOn(sessionService, 'addMessage').mockResolvedValue({} as never);
    vi.spyOn(sessionService, 'mapSession').mockImplementation((s: Record<string, unknown>) => ({ id: 'sess-1', ...s }));
    vi.spyOn(sessionService, 'resolveSessionReadOnlyReason').mockResolvedValue(null);
    h.publish.mockResolvedValue(1);
    h.issuePtyToken.mockResolvedValue({ token: 'issued-token', ptyId: 'sess-1:issued', expiresAt: new Date(Date.now() + 60_000).toISOString() });
    h.redis.set.mockResolvedValue('OK');
    h.redis.del.mockResolvedValue(1);
    h.redis.get.mockResolvedValue(null);
    h.session.findOne.mockReturnValue(lean(SESSION));
    h.session.findById.mockReturnValue(lean(SESSION));
    h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'local', status: 'online', ptyAvailable: true, ptyFeatures: { tuiAttach: true } }));
    h.getTui.mockResolvedValue(['claude-agent-acp', '--resume={{acpSessionId}}', '--cwd={{cwd}}']);
  });

  it('前置校验失败零副作用（无 tui 命令/非 idling/PTY_CLI）', async () => {
    h.getTui.mockResolvedValueOnce([]);
    await expect(terminalTakeoverService.begin('sess-1', 'u1')).rejects.toThrow('session takeover is not available');
    expect(h.redis.set).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
    // 前置校验在加锁前：重新初始化后确认无 publish/CAS
    vi.clearAllMocks();
    h.publish.mockResolvedValue(1);
    h.issuePtyToken.mockResolvedValue({ token: 'issued-token', ptyId: 'sess-1:issued', expiresAt: new Date(Date.now() + 60_000).toISOString() });
    h.redis.set.mockResolvedValue('OK');
    h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'running' }));
    await expect(terminalTakeoverService.begin('sess-1', 'u1')).rejects.toThrow('session takeover is not available');
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.session.findOneAndUpdate).not.toHaveBeenCalled();
    h.session.findOne.mockReturnValue(lean({ ...SESSION, protocolMode: 'PTY_CLI' }));
    await expect(terminalTakeoverService.begin('sess-1', 'u1')).rejects.toThrow('session takeover is not available');
  });

  it('并发 begin：租约 SET NX 失败返回 session takeover is active', async () => {
    h.redis.set.mockResolvedValueOnce(null);
    await expect(terminalTakeoverService.begin('sess-1', 'u1')).rejects.toThrow(TAKEOVER_ACTIVE_ERROR);
    expect(h.redis.set).toHaveBeenCalled();
  });

  it('end 幂等（未接管）且超时保持 active 返回 TAKEOVER_CLEANUP_TIMEOUT', async () => {
    const idle = await terminalTakeoverService.end('sess-1', 'u1');
    expect(idle).toMatchObject({ success: false, resumed: false, error: null });

    h.session.findOne.mockReturnValue(lean({ ...SESSION, terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:pty' }));
    h.session.findOneAndUpdate.mockReturnValue({ lean: vi.fn(async () => null) });
    h.session.findById.mockReturnValue(lean({ ...SESSION, terminalTakeoverActive: true }));
    // 缩短超时仅通过直接调用 release/sweep 测试路径；此处验证 timeout 常量导出
    expect(TAKEOVER_CLEANUP_TIMEOUT_ERROR).toBe('TAKEOVER_CLEANUP_TIMEOUT');
  });

  it('sweep：活跃续租仅延后 Mongo 租约、不释放', async () => {
    h.session.find.mockReturnValue({
      limit: vi.fn().mockReturnValue({
        lean: vi.fn(async () => [{ ...SESSION, terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p', terminalTakeoverLeaseExpiresAt: new Date(Date.now() - 1000), terminalTakeoverStartedAt: new Date(Date.now() - 1800_000) }]),
      }),
    });
    h.redis.get.mockResolvedValue(JSON.stringify({ ptyId: 'sess-1:p', expiresAt: new Date(Date.now() + 600_000).toISOString(), ptyStartedAt: new Date().toISOString() }));
    h.session.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const processed = await terminalTakeoverService.sweepExpiredTakeovers(10);
    expect(processed).toBe(0);
    expect(h.session.updateOne).toHaveBeenCalledWith(
      { _id: expect.anything(), terminalTakeoverActive: true },
      { $set: { terminalTakeoverLeaseExpiresAt: expect.any(Date) } },
    );
    expect(h.session.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('session:takeover 事件按 ptyId 匹配，迟到/错 ptyId 幂等忽略', async () => {
    h.session.findById.mockReturnValue(lean({ ...SESSION, terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
    await terminalTakeoverService.handleTakeoverEvent({ sessionId: 'sess-1', ptyId: 'wrong', event: 'pty_exit' });
    expect(h.session.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('并发 begin 仅一个赢家（SET NX），失败者 session takeover is active', async () => {
    let leaseAcquired = false;
    h.redis.set.mockImplementation(async (_key: string, _val: string, ...args: unknown[]) => {
      if (args.includes('NX')) {
        if (leaseAcquired) return null;
        leaseAcquired = true;
      }
      return 'OK';
    });
    const originalEndpoint = config.controllerApiPublicEndpoint;
    config.controllerApiPublicEndpoint = 'http://pty.local';
    h.redis.get.mockImplementation(async () => JSON.stringify({ success: true }));
    h.session.findOneAndUpdate.mockReturnValue({ lean: async () => ({ ...SESSION, terminalTakeoverActive: true }) });
    h.session.findById.mockReturnValue(lean({ ...SESSION, terminalTakeoverActive: true }));
    const results = await Promise.allSettled([
      terminalTakeoverService.begin('sess-1', 'u1'),
      terminalTakeoverService.begin('sess-1', 'u1'),
    ]);
    const ok = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0]!.reason?.message)).toBe(TAKEOVER_ACTIVE_ERROR);
    expect(h.session.findOneAndUpdate).toHaveBeenCalledTimes(1);
    config.controllerApiPublicEndpoint = originalEndpoint;
  });

  it('Promise.all 真实并发 release：CAS 单赢家、租约删除先于恢复/Notice 且 Notice 恰好一条含完整内容', async () => {
    const { sessionService } = await import('./session.js');
    const doc = { ...SESSION, terminalTakeoverActive: false, toObject: () => ({ ...SESSION, terminalTakeoverActive: false }) };
    const order: string[] = [];
    let casCall = 0;
    h.session.findOneAndUpdate.mockImplementation(async () => {
      casCall += 1;
      order.push(`cas:${casCall}`);
      if (casCall === 1) {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return doc;
      }
      return null;
    });
    h.redis.del.mockImplementation(async () => {
      order.push('lease-del');
      return 1;
    });
    vi.mocked(sessionService.resumeForTakeover).mockImplementation(async () => {
      order.push('resume');
      return { success: true, status: 'connecting' };
    });
    vi.mocked(sessionService.addMessage).mockImplementation(async () => {
      order.push('notice');
      return {} as never;
    });
    const serviceA = new TerminalTakeoverService();
    const serviceB = new TerminalTakeoverService();
    const [first, second] = await Promise.all([
      serviceA.release('sess-1', { ptyId: 'sess-1:p', exitReason: 'cli_exit', resume: true, writeNotice: true }),
      serviceB.release('sess-1', { ptyId: 'sess-1:p', exitReason: 'cli_exit', resume: true, writeNotice: true }),
    ]);
    expect([first.released, second.released].sort()).toEqual([false, true]);
    expect(sessionService.resumeForTakeover).toHaveBeenCalledTimes(1);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    expect(order).toEqual(['cas:1', 'cas:2', 'lease-del', 'resume', 'notice']);
    const noticeCall = vi.mocked(sessionService.addMessage).mock.calls[0]!;
    expect(noticeCall[0]).toBe('sess-1');
    expect(noticeCall[1]).toMatchObject({
      direction: 'output',
      type: 'notice',
      content: {
        sessionUpdate: 'notice',
        severity: 'info',
        title: '已结束终端接管',
        description: '终端接管已结束（退出方式：cli_exit），对话已恢复',
      },
    });
    expect(JSON.parse(String((noticeCall[1] as { metadata: string }).metadata))).toEqual({
      source: 'terminal_takeover',
      ptyId: 'sess-1:p',
      exitReason: 'cli_exit',
      resumed: true,
    });
  });

  it('release face: 无 preDoc 不触碰 CAS/租约/恢复/Notice', async () => {
    h.session.findById.mockReturnValue(lean(null));
    const result = await terminalTakeoverService.release('sess-1', { ptyId: 'sess-1:p', exitReason: 'cli_exit', resume: true, writeNotice: true });
    expect(result).toMatchObject({ released: false, resumed: false, success: false });
    expect(h.session.findOneAndUpdate).not.toHaveBeenCalled();
    expect(h.redis.del).not.toHaveBeenCalled();
    expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('begin 写序 lease→CAS，CAS 失败补偿删除租约且零副作用', async () => {
    const order: string[] = [];
    h.redis.set.mockImplementation(async () => { order.push('lease'); return 'OK'; });
    h.session.findOneAndUpdate.mockImplementation(async () => { order.push('cas'); return null; });
    h.redis.del.mockImplementation(async () => { order.push('lease-del'); return 1; });
    await expect(terminalTakeoverService.begin('sess-1', 'u1')).rejects.toThrow(TAKEOVER_ACTIVE_ERROR);
    expect(order).toEqual(['lease', 'cas', 'lease-del']);
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.issuePtyToken).not.toHaveBeenCalled();
    expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('pty_started 更新 Redis 租约 ptyStartedAt', async () => {
    h.session.findById.mockReturnValue(lean({ ...SESSION, terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
    h.redis.get.mockResolvedValue(JSON.stringify({ ptyId: 'sess-1:p', expiresAt: new Date(Date.now() + 1000).toISOString() }));
    h.redis.ttl = vi.fn().mockResolvedValue(1800);
    await terminalTakeoverService.handleTakeoverEvent({ sessionId: 'sess-1', ptyId: 'sess-1:p', event: 'pty_started' });
    expect(h.redis.set).toHaveBeenCalledWith('session:takeover:sess-1', expect.stringContaining('ptyStartedAt'), 'EX', 1800);
  });

  it('ACTIVE_PENDING 超 120s 扫描发 pty:close(ackIfMissing) 且未确认前不释放', async () => {
    const original = config.takeoverPendingStartedTimeoutMs;
    const originalCleanup = config.takeoverCleanupTimeoutMs;
    config.takeoverPendingStartedTimeoutMs = 1;
    config.takeoverCleanupTimeoutMs = 15;
    try {
      h.session.find.mockReturnValue({ limit: () => ({ lean: async () => [{ ...SESSION, terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p', terminalTakeoverLeaseExpiresAt: new Date(Date.now() + 60_000), terminalTakeoverStartedAt: new Date(Date.now() - 5000) }] }) });
      h.redis.get.mockResolvedValue(JSON.stringify({ ptyId: 'sess-1:p', expiresAt: new Date(Date.now() + 60_000).toISOString() }));
      h.controller.findById.mockReturnValue(lean({ _id: 'c1', status: 'online' }));
      await terminalTakeoverService.sweepExpiredTakeovers(10);
      expect(h.publish).toHaveBeenCalledWith('session:command', expect.objectContaining({ type: 'pty:close', ptyId: 'sess-1:p', launchMode: 'TUI_ATTACH', ackIfMissing: true }));
      expect(h.session.findOneAndUpdate).not.toHaveBeenCalled();
    } finally {
      config.takeoverPendingStartedTimeoutMs = original;
      config.takeoverCleanupTimeoutMs = originalCleanup;
    }
  });

  it.each([
    ['无 tuiAttachCommand', () => { h.getTui.mockResolvedValue([]); }, 'session takeover is not available', false],
    ['protocolMode=PTY_CLI', () => { h.session.findOne.mockReturnValue(lean({ ...SESSION, protocolMode: 'PTY_CLI' })); }, 'session takeover is not available', false],
    ['status=running', () => { h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'running' })); }, 'session takeover is not available', false],
    ['status=connecting', () => { h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'connecting' })); }, 'session takeover is not available', false],
    ['status=disconnected', () => { h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'disconnected' })); }, 'session takeover is not available', false],
    ['status=ended', () => { h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'ended' })); }, 'session is ended', false],
    ['Hosted 会话', () => { h.session.findOne.mockReturnValue(lean({ ...SESSION, runtimeKind: 'HOSTED_TOOL_LOOP' })); }, 'session takeover is not available', false],
    ['controller 离线', () => { h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'local', status: 'offline', ptyAvailable: true, ptyFeatures: { tuiAttach: true } })); }, 'session takeover is not available', false],
    ['controller 能力 tuiAttach=false', () => { h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'local', status: 'online', ptyAvailable: true, ptyFeatures: { tuiAttach: false } })); }, 'session takeover is not available', false],
    ['controller ptyAvailable=false', () => { h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'local', status: 'online', ptyAvailable: false, ptyFeatures: { tuiAttach: true } })); }, 'session takeover is not available', false],
    ['controller 缺失', () => { h.controller.findOne.mockReturnValue(lean(null)); }, 'session is ended', false],
    ['云容器离线', () => { h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'cloud', status: 'offline', ptyAvailable: true, ptyFeatures: { tuiAttach: true } })); }, 'session takeover is not available', false],
    ['非归属用户', () => { h.session.findOne.mockReturnValue(lean(null)); }, 'Session not found', false],
    ['全局只读工作区上下文', () => {}, 'global workspace is read-only', true],
    ['tuiAttachCommand 元字符', () => { h.getTui.mockResolvedValue(['node', 'x;y']); }, 'command contains shell metacharacters', false],
    ['tuiAttachCommand 解释器', () => { h.getTui.mockResolvedValue(['bash', '-c', 'echo hi']); }, 'shell interpreter invocation is not allowed', false],
    ['tuiAttachCommand 未知占位符', () => { h.getTui.mockResolvedValue(['node', '{{shell}}']); }, 'invalid placeholder in tui attach command', false],
    ['tuiAttachCommand 畸形占位符', () => { h.getTui.mockResolvedValue(['node', '{{acpSessionId']); }, 'invalid placeholder in tui attach command', false],
    ['cwd 为空', () => { h.session.findOne.mockReturnValue(lean({ ...SESSION, cwd: '', worktreePath: '' })); }, 'session takeover is not available', false],
    ['externalSessionId 非法', () => { h.session.findOne.mockReturnValue(lean({ ...SESSION, externalSessionId: 'badid' })); }, 'session takeover is not available', false],
  ])('准入拒绝矩阵：%s 零副作用', async (_name, setup, expected, readOnlyContext) => {
    setup();
    const attempt = () => terminalTakeoverService.begin('sess-1', 'u1');
    const run = readOnlyContext
      ? () => runWithWorkspace({ id: 'global', tenantId: 't1', type: 'global', role: 'developer', readOnly: true, globalWorkspaceId: 'global' }, attempt)
      : attempt;
    await expect(run()).rejects.toThrow(expected);
    expect(h.redis.set).not.toHaveBeenCalled();
    expect(h.redis.del).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.session.findOneAndUpdate).not.toHaveBeenCalled();
    expect(h.issuePtyToken).not.toHaveBeenCalled();
    expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['工作目录缺失', 'WORKSPACE_MISSING', () => {
      h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'idling', controllerWorkspaceId: 'wd-missing', workingDirectoryId: 'wd-missing' }));
      h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'local', status: 'online', ptyAvailable: true, ptyFeatures: { tuiAttach: true } }));
      h.workingDirectory.exists.mockResolvedValue(null);
      h.legacyFindOneWorkingDirectory.mockResolvedValue(null);
    }],
    ['控制器缺失', 'CONTROLLER_MISSING', () => {
      h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'idling' }));
      h.controller.findOne.mockReturnValue(lean(null));
    }],
    ['云容器终态', 'CLOUD_HOST_DESTROYED', () => {
      h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'idling' }));
      h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'cloud', status: 'online', ptyAvailable: true, ptyFeatures: { tuiAttach: true } }));
      h.cloudHost.findOne.mockReturnValue(lean({ status: 'STOPPED', deletedAt: null }));
    }],
    ['工作组成员会话销毁', 'WORKGROUP_MEMBER_DESTROYED', () => {
      h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'idling', workgroupInstanceId: 'wg-1', workgroupMemberId: 'member-1' }));
      h.workgroup.findOne.mockReturnValue(selectDoc({ status: 'ACTIVE', deletedAt: null }));
      h.workgroupMember.findOne.mockReturnValue(selectDoc({ state: 'DESTROYED', sessionId: 'sess-1' }));
      h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'local', status: 'online', ptyAvailable: true, ptyFeatures: { tuiAttach: true } }));
      h.workingDirectory.exists.mockResolvedValue({ _id: 'wd-1' });
    }],
    ['工作组成员 FAILED', 'WORKGROUP_MEMBER_FAILED', () => {
      h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'idling', workgroupInstanceId: 'wg-1', workgroupMemberId: 'member-1' }));
      h.workgroup.findOne.mockReturnValue(selectDoc({ status: 'ACTIVE', deletedAt: null }));
      h.workgroupMember.findOne.mockReturnValue(selectDoc({ state: 'FAILED', sessionId: 'sess-1' }));
      h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'local', status: 'online', ptyAvailable: true, ptyFeatures: { tuiAttach: true } }));
      h.workingDirectory.exists.mockResolvedValue({ _id: 'wd-1' });
    }],
    ['工作组归档', 'WORKGROUP_ARCHIVED', () => {
      h.session.findOne.mockReturnValue(lean({ ...SESSION, status: 'idling', workgroupInstanceId: 'wg-1', workgroupMemberId: 'member-1' }));
      h.workgroup.findOne.mockReturnValue(selectDoc({ status: 'ARCHIVED', deletedAt: new Date() }));
      h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'local', status: 'online', ptyAvailable: true, ptyFeatures: { tuiAttach: true } }));
    }],
  ])('真实只读六场景：%s 分别经 resolveSessionReadOnlyReason + assertSessionWritable + begin 拒绝且零副作用', async (_name, expectedReason, setup) => {
    vi.mocked(sessionService.assertSessionWritable).mockRestore();
    vi.mocked(sessionService.resolveSessionReadOnlyReason).mockRestore();
    setup();
    await expect(
      sessionService.resolveSessionReadOnlyReason(
        {
          ...SESSION,
          _id: 'sess-1',
          status: 'idling',
          controllerWorkspaceId: 'wd-1',
          workingDirectoryId: 'wd-1',
          ...(expectedReason.startsWith('WORKGROUP_')
            ? { workgroupInstanceId: 'wg-1', workgroupMemberId: 'member-1' }
            : {}),
        },
        'u1',
      ),
    ).resolves.toBe(expectedReason);
    await expect(sessionService.assertSessionWritable('sess-1', 'u1')).rejects.toThrow('session is ended');
    await expect(terminalTakeoverService.begin('sess-1', 'u1')).rejects.toThrow('session is ended');
    expect(h.redis.set).not.toHaveBeenCalled();
    expect(h.redis.del).not.toHaveBeenCalled();
    expect(h.publish).not.toHaveBeenCalled();
    expect(h.session.findOneAndUpdate).not.toHaveBeenCalled();
    expect(h.session.updateOne).not.toHaveBeenCalled();
    expect(h.issuePtyToken).not.toHaveBeenCalled();
    expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('共享 fixture sessionTakeover ptyExit/ptyError 合法消费与错 ptyId 非法向量零副作用', async () => {
    const activeDoc = {
      ...SESSION,
      status: 'idling',
      terminalTakeoverActive: true,
      terminalTakeoverPtyId: fixture.sessionTakeover.ptyExit.ptyId,
    };
    h.session.findById.mockReturnValue(lean(activeDoc));
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...activeDoc, terminalTakeoverActive: false, terminalTakeoverPtyId: null }));
    await terminalTakeoverService.handleTakeoverEvent(fixture.sessionTakeover.ptyExit as never);
    expect(h.session.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(h.redis.del).toHaveBeenCalledWith(`session:takeover:${String(fixture.sessionTakeover.ptyExit.sessionId)}`);
    expect(sessionService.resumeForTakeover).toHaveBeenCalledTimes(1);
    expect(sessionService.addMessage).toHaveBeenCalledTimes(1);
    // 非法：错 ptyId（由 fixture 派生）不得释放/恢复/Notice
    vi.clearAllMocks();
    h.session.findById.mockReturnValue(lean(activeDoc));
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...activeDoc, terminalTakeoverActive: false }));
    await terminalTakeoverService.handleTakeoverEvent({
      ...fixture.sessionTakeover.ptyError,
      ptyId: `${String(fixture.sessionTakeover.ptyExit.ptyId)}:wrong`,
    } as never);
    expect(h.session.findOneAndUpdate).not.toHaveBeenCalled();
    expect(h.redis.del).not.toHaveBeenCalled();
    expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('真实只读端 active 接管 end 清理允许（readOnly 工作区上下文下 CAS 不被全局只读拦截）且不恢复/不写 Notice', async () => {
    const takeoverDoc = { ...SESSION, status: 'idling', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' };
    h.session.findOne.mockReturnValue(lean(takeoverDoc));
    h.session.findById.mockReturnValue(lean(takeoverDoc));
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...takeoverDoc, terminalTakeoverActive: false, terminalTakeoverPtyId: null }));
    h.controller.findOne.mockReturnValue(lean(null));
    h.resolveWorkspace.mockResolvedValue({ id: 'w1', tenantId: 't1', type: 'global', role: 'developer', readOnly: true, globalWorkspaceId: 'w1' } as never);
    await expect(
      runWithWorkspace({ id: 'w1', tenantId: 't1', type: 'global', role: 'developer', readOnly: true, globalWorkspaceId: 'w1' }, () =>
        terminalTakeoverService.release('sess-1', { ptyId: 'sess-1:p', exitReason: 'read_only', resume: true, writeNotice: true }),
      ),
    ).resolves.toMatchObject({ released: true, resumed: false, error: null });
    expect(h.session.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(h.redis.del).toHaveBeenCalledWith('session:takeover:sess-1');
    expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('end 超时保持 active 并返回 TAKEOVER_CLEANUP_TIMEOUT、不触发 resume', async () => {
    const original = config.takeoverCleanupTimeoutMs;
    config.takeoverCleanupTimeoutMs = 25;
    try {
      h.session.findOne.mockReturnValue(lean({ ...SESSION, terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
      h.controller.findOne.mockReturnValue(lean({ _id: 'c1', type: 'local', status: 'online', ptyAvailable: true, ptyFeatures: { tuiAttach: true } }));
      h.session.findById.mockReturnValue(lean({ ...SESSION, terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
      const res = await terminalTakeoverService.end('sess-1', 'u1');
      expect(res).toMatchObject({ success: false, resumed: false, error: TAKEOVER_CLEANUP_TIMEOUT_ERROR });
      expect(res.session).toMatchObject({ terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' });
      expect(h.session.findOneAndUpdate).not.toHaveBeenCalled();
      expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
      expect(h.redis.del).not.toHaveBeenCalledWith('session:takeover:sess-1');
      expect(h.session.findById).toHaveBeenCalled();
      expect(h.publish).toHaveBeenCalledWith('session:command', expect.objectContaining({ type: 'pty:close', launchMode: 'TUI_ATTACH', ackIfMissing: true }));
      // 补发 pty:exit 后重试 end 收敛：只恢复一次
      h.publish.mockClear();
      h.session.findOneAndUpdate.mockResolvedValue(lean({ ...SESSION, terminalTakeoverActive: false, terminalTakeoverPtyId: null }));
      const pendingRetry = terminalTakeoverService.end('sess-1', 'u1');
      await new Promise((r) => setTimeout(r, 5));
      await terminalTakeoverService.handleTakeoverEvent({ sessionId: 'sess-1', ptyId: 'sess-1:p', event: 'pty_exit', reason: 'takeover_cancelled' });
      await pendingRetry;
      expect(sessionService.resumeForTakeover).toHaveBeenCalledTimes(1);
      expect(h.session.findOneAndUpdate).toHaveBeenCalledTimes(1);
    } finally {
      config.takeoverCleanupTimeoutMs = original;
    }
  });

  it('handleTakeoverEvent 经 runWithWorkspace 还原团队工作区上下文后恢复/写 Notice', async () => {
    h.resolveWorkspace.mockResolvedValue({ id: 'w1', tenantId: 'teamT', type: 'normal', role: 'developer', readOnly: false, globalWorkspaceId: 'g1' } as never);
    const seen: Array<string | undefined> = [];
    vi.mocked(sessionService.resumeForTakeover).mockImplementation(async () => {
      seen.push(getWorkspaceContext()?.tenantId);
      return { success: true, status: 'connecting' };
    });
    h.session.findById.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', tenantId: 'teamT', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', tenantId: 'teamT', terminalTakeoverActive: false, terminalTakeoverPtyId: null }));
    await terminalTakeoverService.handleTakeoverEvent({ sessionId: 'sess-1', ptyId: 'sess-1:p', event: 'pty_exit', reason: 'cli_exit' });
    expect(seen).toEqual(['teamT']);
  });

  it('workspace=null（团队工作区不可访问）fail-closed：原子收敛仅清理，不恢复/不写 Notice', async () => {
    h.resolveWorkspace.mockResolvedValue(null as never);
    h.session.findById.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: false, terminalTakeoverPtyId: null }));
    await terminalTakeoverService.handleTakeoverEvent({ sessionId: 'sess-1', ptyId: 'sess-1:p', event: 'pty_exit', reason: 'cli_exit' });
    expect(h.session.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(h.redis.del).toHaveBeenCalledWith('session:takeover:sess-1');
    expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['releaseForSessionEnd', () => terminalTakeoverService.releaseForSessionEnd('sess-1', 'session_ended')],
    ['releaseForDelete', () => terminalTakeoverService.releaseForDelete('sess-1')],
    ['releaseForControllerOffline', () => terminalTakeoverService.releaseForControllerOffline('sess-1')],
  ])('%s 在 workspace=null 时独立原子清理，publish pty:close 且不恢复/不写 Notice', async (_name, fn) => {
    h.resolveWorkspace.mockResolvedValue(null as never);
    h.session.findById.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
    h.session.findOneAndUpdate.mockResolvedValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: false, terminalTakeoverPtyId: null }));
    await fn();
    expect(h.session.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(h.redis.del).toHaveBeenCalledWith('session:takeover:sess-1');
    expect(h.publish).toHaveBeenCalledWith('session:command', expect.objectContaining({ type: 'pty:close', ptyId: 'sess-1:p', launchMode: 'TUI_ATTACH', ackIfMissing: true }));
    expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
    expect(sessionService.addMessage).not.toHaveBeenCalled();
  });

  it('sweep 命中 workspace=null 的过期接管执行 cleanup-only，不恢复/不写 Notice', async () => {
    const original = config.takeoverPendingStartedTimeoutMs;
    config.takeoverPendingStartedTimeoutMs = 1;
    try {
      h.resolveWorkspace.mockResolvedValue(null as never);
      h.session.find.mockReturnValue({ limit: () => ({ lean: async () => [{ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p', terminalTakeoverLeaseExpiresAt: new Date(Date.now() - 1000), terminalTakeoverStartedAt: new Date(Date.now() - 5000) }] }) });
      h.session.findById.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
      h.session.findOneAndUpdate.mockResolvedValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: false, terminalTakeoverPtyId: null }));
      const processed = await terminalTakeoverService.sweepExpiredTakeovers(10);
      expect(processed).toBe(1);
      expect(h.session.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(h.redis.del).toHaveBeenCalledWith('session:takeover:sess-1');
      expect(h.publish).not.toHaveBeenCalled();
      expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
      expect(sessionService.addMessage).not.toHaveBeenCalled();
    } finally {
      config.takeoverPendingStartedTimeoutMs = original;
    }
  });

  it('sweep workspace=null release 失败时不计入 processed 且记录告警不抛错', async () => {
    const original = config.takeoverPendingStartedTimeoutMs;
    config.takeoverPendingStartedTimeoutMs = 1;
    try {
      h.resolveWorkspace.mockResolvedValue(null as never);
      h.session.find.mockReturnValue({ limit: () => ({ lean: async () => [{ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p', terminalTakeoverLeaseExpiresAt: new Date(Date.now() - 1000), terminalTakeoverStartedAt: new Date(Date.now() - 5000) }] }) });
      h.session.findById.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
      h.session.findOneAndUpdate.mockResolvedValue(undefined);
      const processed = await terminalTakeoverService.sweepExpiredTakeovers(10);
      expect(processed).toBe(0);
      expect(h.publish).not.toHaveBeenCalled();
    } finally {
      config.takeoverPendingStartedTimeoutMs = original;
    }
  });

  it('sweep workspace=null release 抛错时记录 warn 且 processed 不增', async () => {
    const original = config.takeoverPendingStartedTimeoutMs;
    config.takeoverPendingStartedTimeoutMs = 1;
    try {
      h.resolveWorkspace.mockResolvedValue(null as never);
      h.session.find.mockReturnValue({ limit: () => ({ lean: async () => [{ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p', terminalTakeoverLeaseExpiresAt: new Date(Date.now() - 1000), terminalTakeoverStartedAt: new Date(Date.now() - 5000) }] }) });
      h.session.findById.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
      h.session.findOneAndUpdate.mockRejectedValue(new Error('mongo down'));
      const processed = await terminalTakeoverService.sweepExpiredTakeovers(10);
      expect(processed).toBe(0);
      expect(h.warn).toHaveBeenCalledWith(
        expect.objectContaining({ component: 'terminal-takeover', sessionId: 'sess-1' }),
        'sweep workspace-inaccessible release failed',
      );
      expect(h.publish).not.toHaveBeenCalled();
    } finally {
      config.takeoverPendingStartedTimeoutMs = original;
    }
  });

  it('sweep 命中控制器离线直接 cleanup（不 publish pty:close、不恢复、不写 Notice）', async () => {
    const original = config.takeoverPendingStartedTimeoutMs;
    config.takeoverPendingStartedTimeoutMs = 1;
    try {
      h.resolveWorkspace.mockResolvedValue(undefined);
      h.session.find.mockReturnValue({ limit: () => ({ lean: async () => [{ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p', terminalTakeoverLeaseExpiresAt: new Date(Date.now() - 1000), terminalTakeoverStartedAt: new Date(Date.now() - 5000) }] }) });
      h.redis.get.mockResolvedValue(null);
      h.controller.findById.mockReturnValue(lean({ _id: 'c1', status: 'offline' }));
      h.session.findById.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
      h.session.findOneAndUpdate.mockResolvedValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: false, terminalTakeoverPtyId: null }));
      const processed = await terminalTakeoverService.sweepExpiredTakeovers(10);
      expect(processed).toBe(1);
      expect(h.publish).not.toHaveBeenCalled();
      expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
      expect(sessionService.addMessage).not.toHaveBeenCalled();
      expect(h.session.findOneAndUpdate).toHaveBeenCalledTimes(1);
    } finally {
      config.takeoverPendingStartedTimeoutMs = original;
    }
  });

  it('sweep 离线分支 CAS 已被抢占（released=false）时不递增 processed', async () => {
    const original = config.takeoverPendingStartedTimeoutMs;
    config.takeoverPendingStartedTimeoutMs = 1;
    try {
      h.resolveWorkspace.mockResolvedValue(undefined);
      h.session.find.mockReturnValue({ limit: () => ({ lean: async () => [{ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p', terminalTakeoverLeaseExpiresAt: new Date(Date.now() - 1000), terminalTakeoverStartedAt: new Date(Date.now() - 5000) }] }) });
      h.redis.get.mockResolvedValue(null);
      h.controller.findById.mockReturnValue(lean({ _id: 'c1', status: 'offline' }));
      h.session.findById.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
      h.session.findOneAndUpdate.mockResolvedValue(null);
      const processed = await terminalTakeoverService.sweepExpiredTakeovers(10);
      expect(processed).toBe(0);
      expect(h.publish).not.toHaveBeenCalled();
    } finally {
      config.takeoverPendingStartedTimeoutMs = original;
    }
  });

  it('sweep 确认释放分支 CAS 已被抢占（released=false）时不递增 processed 且不恢复/不写 Notice', async () => {
    const original = config.takeoverPendingStartedTimeoutMs;
    const originalCleanup = config.takeoverCleanupTimeoutMs;
    config.takeoverPendingStartedTimeoutMs = 1;
    config.takeoverCleanupTimeoutMs = 100;
    try {
      h.resolveWorkspace.mockResolvedValue(undefined);
      h.session.find.mockReturnValue({ limit: () => ({ lean: async () => [{ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p', terminalTakeoverLeaseExpiresAt: new Date(Date.now() - 1000), terminalTakeoverStartedAt: new Date(Date.now() - 5000) }] }) });
      h.redis.get.mockResolvedValue(null);
      h.controller.findById.mockReturnValue(lean({ _id: 'c1', status: 'online' }));
      h.session.findById.mockReturnValue(lean({ ...SESSION, workspaceId: 'w1', terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
      h.session.findOneAndUpdate.mockResolvedValue(null);
      h.publish.mockImplementation(async () => {
        void terminalTakeoverService.handleTakeoverEvent({
          sessionId: 'sess-1', ptyId: 'sess-1:p', event: 'pty_exit', reason: 'cli_exit',
        });
        return 1;
      });
      const processed = await terminalTakeoverService.sweepExpiredTakeovers(10);
      await new Promise((r) => setTimeout(r, 10));
      expect(processed).toBe(0);
      expect(h.publish).toHaveBeenCalledWith('session:command', expect.objectContaining({ type: 'pty:close', ptyId: 'sess-1:p' }));
      expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
      expect(sessionService.addMessage).not.toHaveBeenCalled();
    } finally {
      config.takeoverPendingStartedTimeoutMs = original;
      config.takeoverCleanupTimeoutMs = originalCleanup;
    }
  });

  it('controller offline 事件只清理不恢复、不写 Notice', async () => {
    h.session.findById.mockReturnValue(lean({ ...SESSION, terminalTakeoverActive: true, terminalTakeoverPtyId: 'sess-1:p' }));
    h.session.findOneAndUpdate.mockReturnValue(lean({ ...SESSION, terminalTakeoverActive: false, terminalTakeoverPtyId: null }));
    await terminalTakeoverService.handleTakeoverEvent({
      sessionId: 'sess-1', ptyId: 'sess-1:p', event: 'pty_error', code: 'CONTROLLER_OFFLINE',
    });
    const { sessionService } = await import('./session.js');
    expect(sessionService.resumeForTakeover).not.toHaveBeenCalled();
    expect(h.redis.del).toHaveBeenCalledWith('session:takeover:sess-1');
  });
});
