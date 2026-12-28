import { describe, it, expect, vi, beforeEach } from 'vitest';
const h = vi.hoisted(() => ({
  redis: { set: vi.fn(), get: vi.fn(), del: vi.fn() },
  publish: vi.fn(),
  controller: { findById: vi.fn() },
  session: { findById: vi.fn() },
  sessionService: { getSocketId: vi.fn() },
  hook: { onCliStartSuccess: vi.fn(), onCliStartFailed: vi.fn(), onCliStopped: vi.fn(), onPtyTerminated: vi.fn(), onControllerOffline: vi.fn() },
  detector: { invalidateCache: vi.fn() },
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
vi.mock('../observability/logger.js', () => ({ logger: { child: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) } }));
import { SessionCommandService } from './session-command.js';

const svc = new SessionCommandService();
const lean = (v: unknown) => ({ lean: async () => v, select: () => ({ lean: async () => v }) });

describe('session-command 原生 TUI pending 校验', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.hook.onCliStartSuccess.mockResolvedValue(undefined);
    h.hook.onCliStartFailed.mockResolvedValue(undefined);
    h.hook.onCliStopped.mockResolvedValue(undefined);
    h.hook.onPtyTerminated.mockResolvedValue(undefined);
    h.hook.onControllerOffline.mockResolvedValue(0);
    h.detector.invalidateCache.mockResolvedValue(undefined);
    (svc as any).pendingAcpSuspend.clear();
    (svc as any).pendingCliStart.clear();
    (svc as any).pendingCliStop.clear();
    (svc as any).pendingHarnessSpecs.clear();
    h.redis.set.mockResolvedValue('OK');
  });
  it('acp:suspend/cli:start 结果校验 controllerId/sessionId/TTL 过期', async () => {
    (svc as any).pendingAcpSuspend.set('r1', { sessionId: 's1', controllerId: 'c1', at: Date.now() });
    await svc.handleAcpSuspendResult('c2', { requestId: 'r1', sessionId: 's1', success: true });
    expect(h.redis.set).not.toHaveBeenCalled();
    await svc.handleAcpSuspendResult('c1', { requestId: 'r1', sessionId: 's1', success: true });
    expect(h.redis.set).toHaveBeenCalledWith('acp:suspend:r1', expect.stringContaining('"success":true'), 'EX', 60);

    (svc as any).pendingAcpSuspend.set('r2', { sessionId: 's1', controllerId: 'c1', at: Date.now() - 100_000 });
    await svc.handleAcpSuspendResult('c1', { requestId: 'r2', sessionId: 's1', success: true });
    expect(h.redis.set).toHaveBeenCalledTimes(1);
  });
  it('cli:start:result 跨控制器与 TTL 过期拒绝；harness:specs:result 跨控制器/TTL 拒绝', async () => {
    (svc as any).pendingCliStart.set('r1', { sessionId: 's1', controllerId: 'c1', at: Date.now() });
    await svc.handleCliStartResult('c2', { requestId: 'r1', sessionId: 's1', success: true, ptyId: 's1:11111111-1111-4111-8111-111111111111' });
    expect(h.redis.set).not.toHaveBeenCalled();
    (svc as any).pendingCliStart.set('r2', { sessionId: 's1', controllerId: 'c1', at: Date.now() - 100_000 });
    await svc.handleCliStartResult('c1', { requestId: 'r2', sessionId: 's1', success: true, ptyId: 's1:11111111-1111-4111-8111-111111111111' });
    expect(h.redis.set).not.toHaveBeenCalled();

    (svc as any).pendingHarnessSpecs.set('h1', { controllerId: 'c1', at: Date.now() });
    await svc.handleHarnessSpecsResult('c2', { requestId: 'h1', applied: true, count: 1 });
    expect(h.redis.set).not.toHaveBeenCalled();
    (svc as any).pendingHarnessSpecs.set('h2', { controllerId: 'c1', at: Date.now() - 100_000 });
    await svc.handleHarnessSpecsResult('c1', { requestId: 'h2', applied: true, count: 1 });
    expect(h.redis.set).not.toHaveBeenCalled();
    (svc as any).pendingHarnessSpecs.set('h3', { controllerId: 'c1', at: Date.now() });
    await svc.handleHarnessSpecsResult('c1', { requestId: 'h3', applied: true, count: 2 });
    expect(h.redis.set).toHaveBeenCalledWith('harness:specs:h3', expect.stringContaining('"success":true'), 'EX', 60);
    expect(h.detector.invalidateCache).toHaveBeenCalledWith('c1');
  });

  it('cli:start:result 严格校验 {sessionId}:{uuid}，畸形按失败收敛且不伪造 ptyId', async () => {
    (svc as any).pendingCliStart.set('r1', { sessionId: 's1', controllerId: 'c1', at: Date.now() });
    await svc.handleCliStartResult('c1', { requestId: 'r1', sessionId: 's1', success: true, ptyId: 's1:' });
    expect(h.hook.onCliStartFailed).toHaveBeenCalled();
    expect(h.hook.onCliStartSuccess).not.toHaveBeenCalled();
    const payload = JSON.parse(h.redis.set.mock.calls[0]![1] as string);
    expect(payload).toMatchObject({ success: false, error: 'invalid ptyId' });
    expect(payload.ptyId).toBeUndefined();
  });
  it('cli:start:result 成功路径清理 pending 并写完整结果键/触发收敛', async () => {
    (svc as any).pendingCliStart.set('r-ok', { sessionId: 's1', controllerId: 'c1', at: Date.now() });
    await svc.handleCliStartResult('c1', { requestId: 'r-ok', sessionId: 's1', success: true, ptyId: 's1:11111111-1111-4111-8111-111111111111', cwd: '/repo' });
    expect((svc as any).pendingCliStart.has('r-ok')).toBe(false);
    const payload = JSON.parse(h.redis.set.mock.calls[0]![1] as string);
    expect(payload).toEqual({ requestId: 'r-ok', sessionId: 's1', success: true, ptyId: 's1:11111111-1111-4111-8111-111111111111', cwd: '/repo' });
    expect(h.hook.onCliStartSuccess).toHaveBeenCalledWith({ sessionId: 's1', ptyId: 's1:11111111-1111-4111-8111-111111111111', cwd: '/repo' });
  });

  it('并发 cli:stop 覆盖 pending 后迟到旧 requestId 被拒，新 requestId 成功并清理', async () => {
    const fakeSocket = { emit: vi.fn(), id: 'sock-1' };
    (svc as any).io = { sockets: { sockets: new Map([['sock-1', fakeSocket]]) } };
    h.controller.findById.mockReturnValue({ lean: async () => ({ keyId: 'key-1', type: 'local' }) });
    h.sessionService.getSocketId.mockResolvedValue('sock-1');
    h.session.findById.mockReturnValue({ select: () => ({ lean: async () => ({ controllerId: 'c1', protocolMode: 'PTY_CLI', activePtyId: 'p1' }) }) });
    await (svc as any).handleCliStop({ sessionId: 's1', controllerId: 'c1' });
    await (svc as any).handleCliStop({ sessionId: 's1', controllerId: 'c1' });
    const req1 = (fakeSocket.emit.mock.calls[0]![1] as any).requestId;
    const req2 = (fakeSocket.emit.mock.calls[1]![1] as any).requestId;
    expect(req1).not.toBe(req2);
    h.session.findById.mockReturnValue(lean({ controllerId: 'c1', protocolMode: 'PTY_CLI', activePtyId: 'p1' }));
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: req1, ptyId: 'p1' });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: req2, ptyId: 'p1' });
    expect(h.hook.onCliStopped).toHaveBeenCalledWith(expect.objectContaining({ expectedPtyId: 'p1' }));
    expect((svc as any).pendingCliStop.has('s1')).toBe(false);
  });

  it('cli:stopped 强制匹配 requestId/ptyId 且迟到旧结果被拒', async () => {
    h.session.findById.mockReturnValue(lean({ controllerId: 'c1', protocolMode: 'PTY_CLI', activePtyId: 'p1' }));
    (svc as any).pendingCliStop.set('s1', { controllerId: 'c1', ptyId: 'p1', requestId: 'req-new', at: Date.now() });
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: 'req-old', ptyId: 'p1' });
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: 'req-new', ptyId: 'p2' });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: 'req-new', ptyId: 'p1' });
    expect(h.hook.onCliStopped).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', expectedPtyId: 'p1' }));
  });
  it('handleCliStop 真实入口下发 requestId/ptyId 并记录 pending，成功消费后清理', async () => {
    const fakeSocket = { emit: vi.fn(), id: 'sock-1' };
    (svc as any).io = { sockets: { sockets: new Map([['sock-1', fakeSocket]]) } };
    h.controller.findById.mockReturnValue({ lean: async () => ({ keyId: 'key-1', type: 'local' }) });
    h.sessionService.getSocketId.mockResolvedValue('sock-1');
    h.session.findById.mockReturnValue({ select: () => ({ lean: async () => ({ controllerId: 'c1', protocolMode: 'PTY_CLI', activePtyId: 'p1' }) }) });
    await (svc as any).handleCliStop({ sessionId: 's1', controllerId: 'c1', ackRequired: true, reason: 'close' });
    expect(fakeSocket.emit).toHaveBeenCalledWith('cli:stop', expect.objectContaining({ sessionId: 's1', ptyId: 'p1', requestId: expect.any(String) }));
    const sent = fakeSocket.emit.mock.calls[0]![1] as { requestId: string; ptyId: string };
    expect((svc as any).pendingCliStop.get('s1')).toMatchObject({ requestId: sent.requestId, ptyId: 'p1', controllerId: 'c1' });
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: sent.requestId, ptyId: 'p1' });
    expect(h.hook.onCliStopped).toHaveBeenCalledTimes(1);
    expect((svc as any).pendingCliStop.has('s1')).toBe(false);
  });

  it('activePtyId=null 时 cli:stopped 缺失/伪造 ptyId 被拒绝，且跨控制器拒绝', async () => {
    h.session.findById.mockReturnValue(lean({ controllerId: 'c1', protocolMode: 'PTY_CLI', activePtyId: null }));
    (svc as any).pendingCliStop.set('s1', { controllerId: 'c1', ptyId: null, requestId: 'req', at: Date.now() });
    await svc.handleCliStopped('c2', { sessionId: 's1', requestId: 'req', ptyId: null });
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: 'req', ptyId: 'p1' });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: 'req', ptyId: null });
    expect(h.hook.onCliStopped).toHaveBeenCalledTimes(1);
  });

  it('过期 pendingCliStop 结果被拒绝', async () => {
    h.session.findById.mockReturnValue(lean({ controllerId: 'c1', protocolMode: 'PTY_CLI', activePtyId: 'p1' }));
    (svc as any).pendingCliStop.set('s1', { controllerId: 'c1', ptyId: 'p1', requestId: 'req', at: Date.now() - 100_000 });
    await svc.handleCliStopped('c1', { sessionId: 's1', requestId: 'req', ptyId: 'p1' });
    expect(h.hook.onCliStopped).not.toHaveBeenCalled();
  });
});
