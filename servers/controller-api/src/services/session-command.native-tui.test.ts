import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => ({
  redis: { set: vi.fn(), get: vi.fn(), del: vi.fn() },
  publish: vi.fn(),
  controller: { findById: vi.fn() },
  session: { findById: vi.fn() },
  sessionService: { getSocketId: vi.fn() },
  hook: { onCliStartSuccess: vi.fn(), onCliStartFailed: vi.fn(), onCliStopped: vi.fn(), onPtyTerminated: vi.fn(), onControllerOffline: vi.fn() },
  detector: { invalidateCache: vi.fn() },
  warn: vi.fn(),
}));
vi.mock('../middleware/redis.js', () => ({ getRedisClient: () => h.redis }));
vi.mock('../middleware/publish.js', () => ({ publish: h.publish }));
vi.mock('../models/controller.js', () => ({ Controller: h.controller }));
vi.mock('../models/session.js', () => ({ Session: h.session }));
vi.mock('./session.js', () => ({ sessionService: h.sessionService }));
vi.mock('./cli-hook-status-service.js', () => ({ cliHookStatusService: h.hook }));
vi.mock('./pty-relay.js', () => ({ ptyRelayService: { handleServerClose: vi.fn() } }));
vi.mock('./acp-capability-detector.js', () => ({ acpCapabilityDetector: h.detector }));
vi.mock('./resource-scope-relay.js', () => ({ resourceScopeRelayService: { handleCommand: vi.fn() } }));
vi.mock('./acp-session-manager.js', () => ({ acpSessionManager: { setMode: vi.fn(), setModel: vi.fn(), startSession: vi.fn(), resumeSession: vi.fn(), forkSession: vi.fn(), rebuildSession: vi.fn(), setSessionTitle: vi.fn(), cancelGeneration: vi.fn(), stopSession: vi.fn(), setConfigOption: vi.fn(), forwardToController: vi.fn(), syncProviders: vi.fn(), markProvidersFallback: vi.fn(), cancelSessionTerminal: vi.fn() } }));
vi.mock('./acp-session-sync.js', () => ({ acpSessionSyncService: { listSessions: vi.fn(), cacheListResult: vi.fn(), loadSession: vi.fn(), cacheLoadResult: vi.fn(), deleteHistorySession: vi.fn(), cacheDeleteResult: vi.fn() } }));
vi.mock('./acp-options-prober.js', () => ({ acpOptionsProber: { handleProbeResult: vi.fn() } }));
vi.mock('./folder-browser.js', () => ({ folderBrowserService: { browse: vi.fn(), getHomeDirectory: vi.fn() } }));
vi.mock('./git-browser.js', () => ({ gitBrowserService: { check: vi.fn(), init: vi.fn() } }));
vi.mock('./worktree-service.js', () => ({ worktreeService: {} }));
vi.mock('./github-tracker-service.js', () => ({ githubTrackerRelayService: {} }));
vi.mock('./fs-mkdir-service.js', () => ({ fsMkdirService: {} }));
vi.mock('./fs-read-file-service.js', () => ({ fsReadFileService: {} }));
vi.mock('./bot-memory-service.js', () => ({ botMemoryService: {} }));
vi.mock('./workflow-templates-service.js', () => ({ workflowTemplatesService: {} }));
vi.mock('./knowledge-bases-service.js', () => ({ knowledgeBasesService: {} }));
vi.mock('./acp-auth-service.js', () => ({ acpAuthService: {} }));
vi.mock('./terminal-payload.js', () => ({ isValidTerminalCancelCommand: () => false }));
vi.mock('../observability/logger.js', () => ({ logger: { child: () => ({ info: vi.fn(), warn: h.warn, error: vi.fn() }) } }));
import { SessionCommandService } from './session-command.js';

const fixture = JSON.parse(readFileSync(resolve(process.cwd(), '../../contracts/fixtures/native-tui-protocol.json'), 'utf8'));
const lean = (v: unknown) => ({ lean: async () => v, select: () => ({ lean: async () => v }) });
const UUID_PTY = 's1:11111111-1111-4111-8111-111111111111';
let svc: SessionCommandService;

function setupIoSocket(id = 'sock-1') {
  const fakeSocket = { emit: vi.fn(), id };
  (svc as any).io = { sockets: { sockets: new Map([[id, fakeSocket]]) } };
  return fakeSocket;
}
function setupController(keyId = 'key-1') {
  h.controller.findById.mockReturnValue(lean({ keyId, type: 'local' }));
  h.sessionService.getSocketId.mockResolvedValue('sock-1');
}
function setupSession(overrides: Record<string, unknown> = {}) {
  h.session.findById.mockReturnValue(lean({ controllerId: 'c1', protocolMode: 'PTY_CLI', activePtyId: 's1:p1', status: 'idling', ...overrides }));
}
async function seedCliStart(requestId: string, sessionId = 's1', controllerId = 'c1') {
  await svc.handleCommand({
    type: 'cli:start', requestId, sessionId, controllerId, cwd: '/repo', command: fixture.cliStart.command.command,
    hookEnvName: fixture.cliStart.command.hookEnvName, cols: 120, rows: 30,
  });
}
async function seedAcpSuspend(requestId: string, sessionId = 's1') {
  await svc.handleCommand({ type: 'acp:suspend', requestId, sessionId });
}
async function seedHarnessSpecs(requestId: string, controllerId = 'c1') {
  await svc.handleCommand({ type: 'harness:specs:sync', requestId, controllerId, specs: [fixture.harnessSpecs.acpSpec, fixture.harnessSpecs.ptyCliSpec] });
}

describe('session-command 原生 TUI pending 生命周期（公开入口与可观察结果）', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    svc = new SessionCommandService();
    h.hook.onCliStartSuccess.mockResolvedValue(undefined);
    h.hook.onCliStartFailed.mockResolvedValue(undefined);
    h.hook.onCliStopped.mockResolvedValue(undefined);
    h.hook.onPtyTerminated.mockResolvedValue(undefined);
    h.hook.onControllerOffline.mockResolvedValue(0);
    h.detector.invalidateCache.mockResolvedValue(undefined);
    h.redis.set.mockResolvedValue('OK');
    h.sessionService.getSocketId.mockResolvedValue(null);
    h.controller.findById.mockReturnValue(lean(null));
    h.session.findById.mockReturnValue(lean(null));
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('handleCommand 拒绝 malformed/null 与空 type，不产生任何 Redis/emit/收敛副作用', async () => {
    const socket = setupIoSocket(); setupController(); setupSession();
    for (const bad of [
      null, undefined, {}, { type: '' }, { type: '   ' }, 'cli:stop', 42,
      { type: 'cli:stop', sessionId: {} }, { type: 'cli:start', requestId: 123, secret: 'TOPSECRET' },
      { type: 'pty:close', ackIfMissing: 'true' }, { type: 'cli:start', command: ['ok', 1] },
      { type: 'cli:start', hookEnvName: 42 }, { type: 'cli:start', cols: 1.5 }, { type: 'cli:start', rows: -1 },
      { type: 'harness:specs:sync', specs: 'bad' }, { type: 'cli:start', resourceScopeId: {} },
      { type: 'cli:start', hookEnvName: 123, secret: 'TOPSECRET' },
      { type: 'harness:specs:sync', requestId: 'r', controllerId: 'c1', specs: [null] },
      { type: 'harness:specs:sync', requestId: 'r', controllerId: 'c1', specs: [1] },
      { type: 'harness:specs:sync', requestId: 'r', controllerId: 'c1', specs: [[]] },
      { type: 'harness:specs:sync', requestId: 'r', controllerId: 'c1' },
      { type: 'cli:start', requestId: 'r', sessionId: 's1', controllerId: 'c1', command: [] },
      { type: 'cli:start', requestId: 'r', sessionId: 's1', controllerId: 'c1', command: ['ok', ''] },
      { type: 'cli:stop', sessionId: 's1', cols: 10 },
      { type: 'pty:close', sessionId: 's1', controllerId: 'c1', ptyId: 'p1', launchMode: 'BAD' },
      { type: 'cli:start', requestId: 123, sessionId: 's1', controllerId: 'c1', command: ['fake-cli'], secret: 'TOPSECRET' },
      { type: 'cli:stop', requestId: 'r', ptyId: 'p1', controllerId: 'c1' },
      { type: 'pty:close', sessionId: 's1', controllerId: 'c1' },
      { type: 'harness:specs:sync', controllerId: 'c1', specs: [] },
    ] as unknown[]) {
      h.warn.mockClear();
      await expect(svc.handleCommand(bad as never)).resolves.toBeUndefined();
      expect(h.warn).toHaveBeenCalled();
      expect(JSON.stringify(h.warn.mock.calls)).not.toContain('TOPSECRET');
      expect(h.warn.mock.calls[0]![0]).toMatchObject({ reason: expect.any(String) });
      if (h.warn.mock.calls[0]![0].reason !== 'invalid_command') expect(h.warn.mock.calls[0]![0]).toHaveProperty('key');
    }
    expect(socket.emit).not.toHaveBeenCalled();
    expect(h.redis.set).not.toHaveBeenCalled();
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
    expect(h.hook.onCliStartSuccess).not.toHaveBeenCalled();
    // 合法载荷不被校验误拒（四命令正向）
    await svc.handleCommand({ type: 'cli:start', requestId: 'r1', sessionId: 's1', controllerId: 'c1', hookEnvName: null, cols: 120, rows: 30, resourceScopeId: 'scope', command: ['fake-cli'] });
    expect(socket.emit).toHaveBeenCalledWith('cli:start', expect.objectContaining({ requestId: 'r1', hookEnvName: null, cols: 120, rows: 30, resourceScopeId: 'scope' }));
    socket.emit.mockClear();
    setupSession({ activePtyId: fixture.cliStop.command.ptyId });
    await svc.handleCommand({ type: 'cli:stop', ...fixture.cliStop.command, controllerId: 'c1', reason: 'session_ended' });
    expect(socket.emit).toHaveBeenCalledWith('cli:stop', expect.objectContaining({ sessionId: fixture.cliStop.command.sessionId, requestId: fixture.cliStop.command.requestId, ptyId: fixture.cliStop.command.ptyId, ackRequired: true }));
    socket.emit.mockClear();
    const ptyCloseEmit = vi.fn();
    const { ptyRelayService } = await import('./pty-relay.js');
    vi.mocked(ptyRelayService.handleServerClose).mockClear();
    await svc.handleCommand({ type: 'pty:close', ...fixture.ptyClose.serverCloseCommand });
    expect(ptyRelayService.handleServerClose).toHaveBeenCalledWith(expect.objectContaining({ sessionId: fixture.ptyClose.serverCloseCommand.sessionId, controllerId: fixture.ptyClose.serverCloseCommand.controllerId, ptyId: fixture.ptyClose.serverCloseCommand.ptyId, launchMode: 'TUI_ATTACH', ackIfMissing: true }));
    socket.emit.mockClear();
    await svc.handleCommand({ type: 'harness:specs:sync', requestId: 'h9', controllerId: 'c1', specs: [fixture.harnessSpecs.acpSpec, fixture.harnessSpecs.ptyCliSpec] });
    expect(socket.emit).toHaveBeenCalledWith('harness:specs', expect.objectContaining({ requestId: 'h9', harnessTypes: [fixture.harnessSpecs.acpSpec.key, fixture.harnessSpecs.ptyCliSpec.key] }));
    void ptyCloseEmit;
  });

  it('共享 fixture acpSuspend command/result 经公开入口真实消费', async () => {
    const socket = setupIoSocket(); setupController(); setupSession();
    await svc.handleCommand({ type: 'acp:suspend', ...fixture.acpSuspend.command });
    expect(socket.emit).toHaveBeenCalledWith('acp:suspend', expect.objectContaining({ requestId: fixture.acpSuspend.command.requestId, sessionId: fixture.acpSuspend.command.sessionId }));
    expect(h.redis.set).not.toHaveBeenCalled();
    await svc.handleAcpSuspendResult('c1', fixture.acpSuspend.result);
    expect(h.redis.set).toHaveBeenCalledWith(`acp:suspend:${fixture.acpSuspend.result.requestId}`, JSON.stringify({ ...fixture.acpSuspend.result }), 'EX', 60);
  });

  it('acp:suspend 结果经公开入口：跨控制器/TTL 过期拒绝，匹配后写结果键并清理 pending', async () => {
    setupIoSocket(); setupController(); setupSession();
    await seedAcpSuspend('r1');
    expect(h.redis.set).not.toHaveBeenCalled();
    await svc.handleAcpSuspendResult('c2', { requestId: 'r1', sessionId: 's1', success: true });
    expect(h.redis.set).not.toHaveBeenCalled();
    await svc.handleAcpSuspendResult('c1', { requestId: 'r1', sessionId: 's1', success: true });
    expect(h.redis.set).toHaveBeenCalledWith('acp:suspend:r1', expect.stringContaining('"success":true'), 'EX', 60);
    await svc.handleAcpSuspendResult('c1', { requestId: 'r1', sessionId: 's1', success: true });
    expect(h.redis.set).toHaveBeenCalledTimes(1);

    h.redis.set.mockClear();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    await seedAcpSuspend('r2');
    now.mockReturnValue(1_100_000);
    await svc.handleAcpSuspendResult('c1', { requestId: 'r2', sessionId: 's1', success: true });
    expect(h.redis.set).not.toHaveBeenCalled();
  });

  it('cli:start 公开入口结果校验：跨控制器/TTL 拒绝，畸形 ptyId 按失败收敛且不伪造', async () => {
    setupIoSocket(); setupController(); setupSession();
    await seedCliStart('r1');
    expect(h.redis.set).not.toHaveBeenCalled();
    await svc.handleCliStartResult('c2', { requestId: 'r1', sessionId: 's1', success: true, ptyId: UUID_PTY });
    expect(h.redis.set).not.toHaveBeenCalled();
    await svc.handleCliStartResult('c1', { requestId: 'r1', sessionId: 's1', success: true, ptyId: UUID_PTY });
    expect(h.redis.set).toHaveBeenCalledTimes(1);
    expect(h.hook.onCliStartSuccess).toHaveBeenCalledWith({ sessionId: 's1', ptyId: UUID_PTY, cwd: undefined });
    await svc.handleCliStartResult('c1', { requestId: 'r1', sessionId: 's1', success: true, ptyId: UUID_PTY });
    expect(h.redis.set).toHaveBeenCalledTimes(1);

    h.redis.set.mockClear(); h.hook.onCliStartSuccess.mockClear(); h.hook.onCliStartFailed.mockClear();
    await seedCliStart('r-malformed');
    await svc.handleCliStartResult('c1', { requestId: 'r-malformed', sessionId: 's1', success: true, ptyId: 's1:' });
    expect(h.hook.onCliStartFailed).toHaveBeenCalledWith({ sessionId: 's1', error: 'invalid ptyId' });
    expect(h.hook.onCliStartSuccess).not.toHaveBeenCalled();
    const payload = JSON.parse(h.redis.set.mock.calls[0]![1] as string);
    expect(payload).toMatchObject({ success: false, error: 'invalid ptyId' });
    expect(payload.ptyId).toBeUndefined();

    h.redis.set.mockClear();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(2_000_000);
    await seedCliStart('r-exp');
    now.mockReturnValue(2_100_000);
    await svc.handleCliStartResult('c1', { requestId: 'r-exp', sessionId: 's1', success: true, ptyId: UUID_PTY });
    expect(h.redis.set).not.toHaveBeenCalled();
  });

  it('共享 fixture acpSuspend/cliStart 非法派生向量：错 session/错 ptyId 结果被拒且零结果键/零收敛', async () => {
    setupIoSocket(); setupController(); setupSession();
    await seedAcpSuspend(fixture.acpSuspend.command.requestId, fixture.acpSuspend.command.sessionId);
    h.redis.set.mockClear();
    await svc.handleAcpSuspendResult('c1', { ...fixture.acpSuspend.result, sessionId: 'other-session' });
    expect(h.redis.set).not.toHaveBeenCalled();
    h.redis.set.mockClear();
    await svc.handleAcpSuspendResult('c2', fixture.acpSuspend.result);
    expect(h.redis.set).not.toHaveBeenCalled();

    setupSession();
    await seedCliStart('r-fixture-invalid', fixture.cliStart.result.sessionId, 'c1');
    h.redis.set.mockClear(); h.hook.onCliStartFailed.mockClear(); h.hook.onCliStartSuccess.mockClear();
    await svc.handleCliStartResult('c1', { ...fixture.cliStart.result, requestId: 'r-fixture-invalid', ptyId: `${fixture.cliStart.result.sessionId}:not-a-uuid` });
    const payload = JSON.parse(h.redis.set.mock.calls[0]![1] as string);
    expect(payload).toMatchObject({ requestId: 'r-fixture-invalid', sessionId: fixture.cliStart.result.sessionId, success: false, error: 'invalid ptyId' });
    expect(h.hook.onCliStartFailed).toHaveBeenCalledWith({ sessionId: fixture.cliStart.result.sessionId, error: 'invalid ptyId' });
    expect(h.hook.onCliStartSuccess).not.toHaveBeenCalled();
  });

  it('cli:start:result 成功写完整结果键/触发收敛；失败分支透传 error 并触发 onCliStartFailed', async () => {
    setupIoSocket(); setupController(); setupSession();
    await seedCliStart('r-ok');
    await svc.handleCliStartResult('c1', { ...fixture.cliStart.result, sessionId: 's1', requestId: 'r-ok', ptyId: UUID_PTY });
    const okPayload = JSON.parse(h.redis.set.mock.calls[0]![1] as string);
    expect(okPayload).toEqual({ requestId: 'r-ok', sessionId: 's1', success: true, ptyId: UUID_PTY, cwd: fixture.cliStart.result.cwd });
    expect(h.redis.set).toHaveBeenCalledWith('cli:start:r-ok', expect.any(String), 'EX', 60);
    expect(h.hook.onCliStartSuccess).toHaveBeenCalledWith({ sessionId: 's1', ptyId: UUID_PTY, cwd: fixture.cliStart.result.cwd });

    h.redis.set.mockClear(); h.hook.onCliStartSuccess.mockClear(); h.hook.onCliStartFailed.mockClear();
    await seedCliStart('r-fail');
    await svc.handleCliStartResult('c1', { requestId: 'r-fail', sessionId: 's1', success: false, error: 'HOOK_UNAVAILABLE' });
    const failPayload = JSON.parse(h.redis.set.mock.calls[0]![1] as string);
    expect(failPayload).toEqual({ requestId: 'r-fail', sessionId: 's1', success: false, error: 'HOOK_UNAVAILABLE' });
    expect(h.redis.set).toHaveBeenCalledWith('cli:start:r-fail', expect.any(String), 'EX', 60);
    expect(h.hook.onCliStartFailed).toHaveBeenCalledWith({ sessionId: 's1', error: 'HOOK_UNAVAILABLE' });
    expect(h.hook.onCliStartSuccess).not.toHaveBeenCalled();

    h.redis.set.mockClear(); h.hook.onCliStartFailed.mockClear();
    await seedCliStart('r-fail-empty');
    await svc.handleCliStartResult('c1', { requestId: 'r-fail-empty', sessionId: 's1', success: false });
    expect(h.hook.onCliStartFailed).toHaveBeenCalledWith({ sessionId: 's1', error: 'PTY_CLI_START_FAILED' });
  });

  it('harness:specs 公开入口结果校验：跨控制器/TTL 拒绝，applied 写结果键并失效缓存', async () => {
    setupIoSocket(); setupController();
    const fixtureRequestId = fixture.harnessSpecs.result.requestId as string;
    await seedHarnessSpecs(fixtureRequestId);
    expect(h.redis.set).not.toHaveBeenCalled();
    await svc.handleHarnessSpecsResult('c2', fixture.harnessSpecs.result);
    expect(h.redis.set).not.toHaveBeenCalled();
    await svc.handleHarnessSpecsResult('c1', fixture.harnessSpecs.result);
    expect(h.redis.set).toHaveBeenCalledWith(
      `harness:specs:${fixtureRequestId}`,
      JSON.stringify(fixture.harnessSpecs.redisResult),
      'EX',
      60,
    );
    expect(h.detector.invalidateCache).toHaveBeenCalledWith('c1');

    // 非法派生：缺少布尔 applied（由 fixture.result 去掉 applied）不写结果键
    await seedHarnessSpecs('h-bad');
    h.redis.set.mockClear(); h.detector.invalidateCache.mockClear();
    const { applied: _applied, ...missingApplied } = fixture.harnessSpecs.result;
    await svc.handleHarnessSpecsResult('c1', { ...missingApplied, requestId: 'h-bad' });
    expect(h.redis.set).not.toHaveBeenCalled();
    expect(h.detector.invalidateCache).not.toHaveBeenCalled();

    h.redis.set.mockClear();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(3_000_000);
    await seedHarnessSpecs('h2');
    now.mockReturnValue(3_100_000);
    await svc.handleHarnessSpecsResult('c1', { requestId: 'h2', applied: true, count: 2 });
    expect(h.redis.set).not.toHaveBeenCalled();
  });

  it('handleCliStop 真实入口：下发 requestId/ptyId，ackRequired=true/false 载荷差异，成功消费后二次结果被拒', async () => {
    const socket = setupIoSocket(); setupController(); setupSession({ activePtyId: fixture.cliStop.command.ptyId });
    expect(fixture.cliStop.command).toMatchObject({ requestId: 'req_stop_1', sessionId: fixture.cliStop.command.sessionId, ptyId: fixture.cliStop.command.ptyId, ackRequired: true });
    expect(fixture.cliStop.result).toMatchObject({ requestId: fixture.cliStop.command.requestId, sessionId: fixture.cliStop.command.sessionId, ptyId: fixture.cliStop.command.ptyId, killed: true, signal: 'SIGTERM', exitCode: null, reason: 'session_ended' });
    await svc.handleCommand({ type: 'cli:stop', ...fixture.cliStop.command, controllerId: 'c1', reason: fixture.cliStop.result.reason, ackRequired: fixture.cliStop.command.ackRequired });
    expect(socket.emit).toHaveBeenCalledWith('cli:stop', expect.objectContaining({
      sessionId: fixture.cliStop.command.sessionId, requestId: fixture.cliStop.command.requestId,
      ptyId: fixture.cliStop.command.ptyId, ackRequired: fixture.cliStop.command.ackRequired, reason: fixture.cliStop.result.reason,
    }));
    const sent = socket.emit.mock.calls[0]![1] as any;
    await svc.handleCliStopped('c1', { ...fixture.cliStop.result, requestId: sent.requestId });
    expect(h.hook.onCliStopped).toHaveBeenCalledTimes(1);
    expect(h.hook.onCliStopped).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: fixture.cliStop.result.sessionId, expectedPtyId: fixture.cliStop.result.ptyId,
      signal: fixture.cliStop.result.signal, exitCode: fixture.cliStop.result.exitCode,
    }));
    await svc.handleCliStopped('c1', { ...fixture.cliStop.result, requestId: sent.requestId });
    expect(h.hook.onCliStopped).toHaveBeenCalledTimes(1);

    socket.emit.mockClear();
    await svc.handleCommand({ type: 'cli:stop', sessionId: fixture.cliStop.command.sessionId, controllerId: 'c1', ackRequired: false });
    const noAck = socket.emit.mock.calls[0]![1] as any;
    expect(noAck).not.toHaveProperty('ackRequired');
    expect(noAck).toMatchObject({ sessionId: fixture.cliStop.command.sessionId, ptyId: fixture.cliStop.command.ptyId });
  });

  it('Promise.all 真实并发 cli:stop：后完成 requestId 覆盖 pending，迟到旧 requestId 被拒，新 requestId 成功', async () => {
    const socket = setupIoSocket(); setupController(); setupSession();
    setupSession({ activePtyId: 's1:p1' });
    const p1 = svc.handleCommand({ type: 'cli:stop', sessionId: 's1', controllerId: 'c1' });
    const p2 = svc.handleCommand({ type: 'cli:stop', sessionId: 's1', controllerId: 'c1' });
    await Promise.all([p1, p2]);
    expect(socket.emit).toHaveBeenCalledTimes(2);
    const reqOld = (socket.emit.mock.calls[0]![1] as any).requestId;
    const reqLatest = (socket.emit.mock.calls[1]![1] as any).requestId;
    expect(reqOld).not.toBe(reqLatest);
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: reqOld, ptyId: 's1:p1' });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: reqLatest, ptyId: 's1:p1' });
    expect(h.hook.onCliStopped).toHaveBeenCalledTimes(1);
    expect(h.hook.onCliStopped).toHaveBeenCalledWith(expect.objectContaining({ expectedPtyId: 's1:p1' }));
  });

  it('handleCliStop 控制器无 socket/离线时不 emit、不建立可消费 pending', async () => {
    setupIoSocket(); setupSession();
    h.controller.findById.mockReturnValue(lean({ keyId: 'key-1', type: 'local' }));
    h.sessionService.getSocketId.mockResolvedValue(null);
    const socket = setupIoSocket();
    await svc.handleCommand({ type: 'cli:stop', sessionId: 's1', controllerId: 'c1', requestId: 'req-offline' });
    expect(socket.emit).not.toHaveBeenCalled();
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: 'req-offline', ptyId: 's1:p1' });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();

    h.controller.findById.mockReturnValue(lean(null));
    await svc.handleCommand({ type: 'cli:stop', sessionId: 's1', controllerId: 'c1' });
    expect(socket.emit).not.toHaveBeenCalled();
  });

  it('handleCliStopped 跨控制器覆盖旧 pending：旧控制器/旧 requestId 被清理拒绝，新控制器结果被接受', async () => {
    const socket = setupIoSocket(); setupController(); setupSession();
    await svc.handleCommand({ type: 'cli:stop', sessionId: 's1', controllerId: 'c1' });
    const oldSent = socket.emit.mock.calls[0]![1] as any;
    await svc.handleCommand({ type: 'cli:stop', sessionId: 's1', controllerId: 'c2' });
    const newSent = socket.emit.mock.calls[1]![1] as any;
    expect(newSent.requestId).not.toBe(oldSent.requestId);
    setupSession({ controllerId: 'c1' });
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: oldSent.requestId, ptyId: 's1:p1' });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
    setupSession({ controllerId: 'c2' });
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: newSent.requestId, ptyId: 's1:p1' });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
    await svc.handleCliStopped('c2', { sessionId: 's1', requestId: newSent.requestId, ptyId: 's1:p1' });
    expect(h.hook.onCliStopped).toHaveBeenCalledTimes(1);
  });

  it('cli:stopped requestId/ptyId 强制匹配；activePtyId=null 时 ptyId 必须为 null；过期 pending 被拒', async () => {
    const socket = setupIoSocket(); setupController(); setupSession();
    await svc.handleCommand({ type: 'cli:stop', sessionId: 's1', controllerId: 'c1' });
    const sent = socket.emit.mock.calls[0]![1] as any;
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: 'wrong', ptyId: 's1:p1' });
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: sent.requestId, ptyId: 'p2' });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: sent.requestId, ptyId: 's1:p1' });
    expect(h.hook.onCliStopped).toHaveBeenCalledTimes(1);

    h.hook.onCliStopped.mockClear();
    socket.emit.mockClear();
    setupSession({ activePtyId: null });
    await svc.handleCommand({ type: 'cli:stop', sessionId: 's1', controllerId: 'c1' });
    const sentNull = socket.emit.mock.calls[0]![1] as any;
    expect(sentNull.ptyId).toBeNull();
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: sentNull.requestId, ptyId: 's1:p1' });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: sentNull.requestId, ptyId: null });
    expect(h.hook.onCliStopped).toHaveBeenCalledWith(expect.objectContaining({ expectedPtyId: null }));

    h.hook.onCliStopped.mockClear(); socket.emit.mockClear();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(4_000_000);
    await svc.handleCommand({ type: 'cli:stop', sessionId: 's1', controllerId: 'c1' });
    const sentExp = socket.emit.mock.calls[0]![1] as any;
    now.mockReturnValue(4_100_000);
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: sentExp.requestId, ptyId: null });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
  });
});
