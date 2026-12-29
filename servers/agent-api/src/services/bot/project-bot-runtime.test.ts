import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';

const h = vi.hoisted(() => ({
  botFindById: vi.fn(),
  botUpdateOne: vi.fn(async () => ({ modifiedCount: 1 })),
  controllerFindById: vi.fn(),
  wdFindById: vi.fn(),
  wdFindOne: vi.fn(),
  cloudHostFindOne: vi.fn(),
  sessionFindOne: vi.fn(),
  workspaceMemoryFindOne: vi.fn(),
  readBotFile: vi.fn(),
  writeBotFile: vi.fn(),
  wakeAndWait: vi.fn(),
  createHosted: vi.fn(),
  createSession: vi.fn(),
  deleteSession: vi.fn(async () => true),
  mapSession: vi.fn((doc: Record<string, unknown>) => ({ id: String(doc._id) })),
  enqueue: vi.fn(async () => ({ id: 'qp-1' })),
  waitForStartResult: vi.fn(),
  ctx: { id: 'ws-1', tenantId: 't-1', readOnly: false, role: 'OWNER' } as {
    id: string;
    tenantId: string;
    readOnly: boolean;
    role: string;
  } | null,
}));

const leanWrap = (val: unknown) => ({ lean: async () => val, sort: () => ({ lean: async () => val }) });

vi.mock('../../models/bot.js', () => ({
  BOT_FILE_MAX_BYTES: 64 * 1024,
  BOT_MEMORY_MAX: 32_000,
  Bot: { findById: (...a: unknown[]) => leanWrap(h.botFindById(...a)), updateOne: h.botUpdateOne },
}));
vi.mock('../../models/controller.js', () => ({
  Controller: { findById: (...a: unknown[]) => leanWrap(h.controllerFindById(...a)) },
}));
vi.mock('../../models/working-directory.js', () => ({
  WorkingDirectory: {
    findById: (...a: unknown[]) => leanWrap(h.wdFindById(...a)),
    findOne: (...a: unknown[]) => leanWrap(h.wdFindOne(...a)),
  },
}));
vi.mock('../../models/cloud-host.js', () => ({
  CloudHost: { findOne: (...a: unknown[]) => leanWrap(h.cloudHostFindOne(...a)) },
}));
vi.mock('../../models/session.js', () => ({
  Session: { findOne: (...a: unknown[]) => leanWrap(h.sessionFindOne(...a)) },
}));
vi.mock('../../models/workspace-bot-memory.js', () => ({
  WorkspaceBotMemory: { findOne: (...a: unknown[]) => leanWrap(h.workspaceMemoryFindOne(...a)) },
}));
vi.mock('./bot-memory-command-client.js', () => ({
  botMemoryCommandClient: { readBotFile: h.readBotFile, writeBotFile: h.writeBotFile },
}));
vi.mock('../cloud-host-wake-service.js', () => ({
  cloudHostWakeService: { wakeAndWait: h.wakeAndWait },
}));
vi.mock('../session.js', () => ({
  sessionService: {
    createHosted: h.createHosted,
    create: h.createSession,
    delete: h.deleteSession,
    mapSession: h.mapSession,
  },
}));
vi.mock('../session-queue.js', () => ({
  sessionQueueService: { enqueue: h.enqueue },
}));
vi.mock('../session-start-result.js', () => ({
  waitForStartResult: h.waitForStartResult,
}));
vi.mock('../cloud-workload-reader.js', () => ({
  cloudWorkloadReader: { listHarnessWorkloads: vi.fn(async () => [{ harnessKey: 'opencode' }]) },
}));
vi.mock('../workspace-context.js', () => ({
  getWorkspaceContext: () => h.ctx,
  assertWorkspaceWritable: (ctx: { readOnly?: boolean } | null) => {
    if (ctx?.readOnly) throw new Error('workspace is read-only');
  },
}));

import { ProjectBotRuntime } from './project-bot-runtime.js';
import { BOT_ERRORS } from './bot-errors.js';

const BOT_ID = new mongoose.Types.ObjectId().toHexString();
const CTRL_ID = new mongoose.Types.ObjectId().toHexString();
const WD_ID = new mongoose.Types.ObjectId().toHexString();
const HOST_ID = new mongoose.Types.ObjectId().toHexString();

describe('ProjectBotRuntime', () => {
  const runtime = new ProjectBotRuntime();

  beforeEach(() => {
    vi.clearAllMocks();
    h.ctx = { id: 'ws-1', tenantId: 't-1', readOnly: false, role: 'OWNER' };
  });

  it('readProjectMemory returns offline snapshot when controller is offline', async () => {
    h.botFindById.mockReturnValue({
      _id: BOT_ID,
      scope: 'PROJECT',
      slug: 'rev',
      controllerId: CTRL_ID,
      workingDirectoryId: WD_ID,
      memoryMarkdownCache: '# cached',
      memorySyncedAt: new Date('2026-12-24T00:00:00Z'),
    });
    h.controllerFindById.mockReturnValue({ _id: CTRL_ID, status: 'offline' });
    h.wdFindById.mockReturnValue({ _id: WD_ID, path: '/repo' });

    const view = await runtime.readProjectMemory('u1', BOT_ID);
    expect(view.isOfflineSnapshot).toBe(true);
    expect(view.contentMarkdown).toBe('# cached');
    expect(h.readBotFile).not.toHaveBeenCalled();
  });

  it('writeProjectMemory writes to controller and returns PROJECT_MEMORY_NOTICE', async () => {
    h.botFindById.mockReturnValue({
      _id: BOT_ID,
      scope: 'PROJECT',
      slug: 'rev',
      controllerId: CTRL_ID,
      workingDirectoryId: WD_ID,
    });
    h.controllerFindById.mockReturnValue({ _id: CTRL_ID, status: 'online' });
    h.wdFindById.mockReturnValue({ _id: WD_ID, path: '/repo' });
    h.writeBotFile.mockResolvedValue({ sha256: 'new-sha', path: '.zag/bots/rev/MEMORY.md' });

    const view = await runtime.writeProjectMemory('u1', BOT_ID, '# fresh', 'old-sha');
    expect(view.sha256).toBe('new-sha');
    expect(view.notice).toContain('.zag/bots/rev/MEMORY.md');
    expect(h.botUpdateOne).toHaveBeenCalledTimes(1);
  });

  it('ensureControllerReady wakes STOPPED cloud host only when PROJECT + autoWakeCloudHost=true', async () => {
    h.botFindById.mockReturnValue({
      _id: BOT_ID,
      scope: 'PROJECT',
      autoWakeCloudHost: true,
      controllerId: CTRL_ID,
    });
    h.controllerFindById.mockReturnValue({ _id: CTRL_ID, type: 'cloud', status: 'offline' });
    h.cloudHostFindOne.mockReturnValue({ _id: HOST_ID, status: 'STOPPED' });
    h.wakeAndWait.mockResolvedValue(undefined);

    await runtime.ensureControllerReady(BOT_ID, 'u1');
    expect(h.wakeAndWait).toHaveBeenCalledWith({ cloudHostId: HOST_ID, userId: 'u1' });

    h.wakeAndWait.mockClear();
    h.botFindById.mockReturnValue({
      _id: BOT_ID,
      scope: 'PROJECT',
      autoWakeCloudHost: false,
      controllerId: CTRL_ID,
    });
    await expect(runtime.ensureControllerReady(BOT_ID, 'u1')).rejects.toThrow(
      BOT_ERRORS.controllerOffline,
    );
    expect(h.wakeAndWait).not.toHaveBeenCalled();
  });

  it('openBotSession reuses existing personal session and falls back to enqueue when contextDelivery=failed', async () => {
    const existingId = new mongoose.Types.ObjectId();
    h.botFindById.mockReturnValue({ _id: BOT_ID, scope: 'WORKSPACE', runtimeMode: 'HOSTED', name: 'Bot' });
    h.sessionFindOne.mockReturnValue({ _id: existingId });

    const reused = await runtime.openBotSession('u1', BOT_ID, false);
    expect(reused).toMatchObject({ reused: true, session: { id: String(existingId) }, errorCode: null });

    h.sessionFindOne.mockReturnValue(null);
    h.botFindById.mockReturnValue({
      _id: BOT_ID,
      scope: 'WORKSPACE',
      runtimeMode: 'CONTROLLER',
      slug: 'wb',
      name: 'WB',
      description: 'desc',
      soulMarkdown: 'soul',
      controllerId: CTRL_ID,
      workingDirectoryId: WD_ID,
      enabledToolGroups: ['memory'],
    });
    h.controllerFindById.mockReturnValue({ _id: CTRL_ID, type: 'local', status: 'online' });
    h.wdFindOne.mockReturnValue({ _id: WD_ID, path: '/repo' });
    h.workspaceMemoryFindOne.mockReturnValue({ contentMarkdown: 'mem' });
    h.createSession.mockResolvedValue({ id: 'sess-new' });
    h.waitForStartResult.mockResolvedValue({ kind: 'success', contextDelivery: 'failed' });

    const created = await runtime.openBotSession('u1', BOT_ID, true);
    expect(created).toMatchObject({ reused: false, session: { id: 'sess-new' }, errorCode: null });
    expect(h.enqueue).toHaveBeenCalledWith('sess-new', 'u1', { content: expect.stringContaining('soul') });
  });

  it('readProjectMemory skips Bot.updateOne in readOnly workspace context', async () => {
    h.ctx = { id: 'ws-global', tenantId: 't-1', readOnly: true, role: 'developer' };
    h.botFindById.mockReturnValue({
      _id: BOT_ID,
      scope: 'PROJECT',
      slug: 'rev',
      controllerId: CTRL_ID,
      workingDirectoryId: WD_ID,
      memoryMarkdownCache: '# old',
    });
    h.controllerFindById.mockReturnValue({ _id: CTRL_ID, status: 'online' });
    h.wdFindById.mockReturnValue({ _id: WD_ID, path: '/repo' });
    h.readBotFile.mockResolvedValue({ content: '# fresh', sha256: 's1', path: '.zag/bots/rev/MEMORY.md' });

    const view = await runtime.readProjectMemory('u1', BOT_ID);
    expect(view.contentMarkdown).toBe('# fresh');
    expect(view.isOfflineSnapshot).toBe(false);
    expect(h.botUpdateOne).not.toHaveBeenCalled();
  });

  it('openBotSession rejects readOnly or offline controller before reusing an existing project bot session', async () => {
    const existingId = new mongoose.Types.ObjectId();
    h.sessionFindOne.mockReturnValue({ _id: existingId });
    h.botFindById.mockReturnValue({
      _id: BOT_ID,
      scope: 'PROJECT',
      runtimeMode: 'CONTROLLER',
      controllerId: CTRL_ID,
      workingDirectoryId: WD_ID,
      name: 'Proj',
    });

    h.ctx = { id: 'ws-global', tenantId: 't-1', readOnly: true, role: 'developer' };
    const ro = await runtime.openBotSession('u1', BOT_ID, false);
    expect(ro).toMatchObject({ session: null, reused: false, errorCode: 'WORKSPACE_READ_ONLY' });

    h.ctx = { id: 'ws-1', tenantId: 't-1', readOnly: false, role: 'admin' };
    h.controllerFindById.mockReturnValue({ _id: CTRL_ID, type: 'local', status: 'offline' });
    h.wdFindOne.mockReturnValue({ _id: WD_ID, path: '/repo', isEnabled: true });
    const offline = await runtime.openBotSession('u1', BOT_ID, false);
    expect(offline).toMatchObject({ session: null, reused: false, errorCode: 'CONTROLLER_OFFLINE' });

    h.controllerFindById.mockReturnValue({ _id: CTRL_ID, type: 'local', status: 'online' });
    h.wdFindOne.mockReturnValue({ _id: WD_ID, path: '/repo', isEnabled: false });
    const disabledWd = await runtime.openBotSession('u1', BOT_ID, false);
    expect(disabledWd).toMatchObject({ session: null, reused: false, errorCode: 'WORKING_DIRECTORY_NOT_FOUND' });
  });

  it('ensureControllerReady waits on STARTING cloud host when PROJECT + autoWakeCloudHost=true', async () => {
    h.botFindById.mockReturnValue({
      _id: BOT_ID,
      scope: 'PROJECT',
      autoWakeCloudHost: true,
      controllerId: CTRL_ID,
    });
    h.controllerFindById.mockReturnValue({ _id: CTRL_ID, type: 'cloud', status: 'offline' });
    h.cloudHostFindOne.mockReturnValue({ _id: HOST_ID, status: 'STARTING' });
    h.wakeAndWait.mockResolvedValue(undefined);

    await runtime.ensureControllerReady(BOT_ID, 'u1');
    expect(h.wakeAndWait).toHaveBeenCalledWith({ cloudHostId: HOST_ID, userId: 'u1' });
  });
});
