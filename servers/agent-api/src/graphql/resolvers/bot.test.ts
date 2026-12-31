import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  ensureBotRuntimeWired: vi.fn(),
  botList: vi.fn(),
  botFindById: vi.fn(),
  botCreate: vi.fn(),
  botUpdate: vi.fn(),
  botDelete: vi.fn(),
  getMemory: vi.fn(),
  getEvents: vi.fn(),
  updateMemory: vi.fn(),
  revertMemory: vi.fn(),
  readProjectMemory: vi.fn(),
  writeProjectMemory: vi.fn(),
  openBotSession: vi.fn(),
  distill: vi.fn(),
  listCandidates: vi.fn(),
}));

vi.mock('../../services/bot/bootstrap.js', () => ({
  ensureBotRuntimeWired: mocks.ensureBotRuntimeWired,
}));
vi.mock('../../services/bot/bot-service.js', () => ({
  botService: {
    list: mocks.botList,
    findById: mocks.botFindById,
    create: mocks.botCreate,
    update: mocks.botUpdate,
    delete: mocks.botDelete,
  },
}));
vi.mock('../../services/bot/workspace-bot-memory-service.js', () => ({
  workspaceBotMemoryService: {
    getMemory: mocks.getMemory,
    getEvents: mocks.getEvents,
    update: mocks.updateMemory,
    revert: mocks.revertMemory,
  },
}));
vi.mock('../../services/bot/project-bot-runtime.js', () => ({
  projectBotRuntime: {
    readProjectMemory: mocks.readProjectMemory,
    writeProjectMemory: mocks.writeProjectMemory,
    openBotSession: mocks.openBotSession,
  },
}));
vi.mock('../../services/bot/bot-distill-service.js', () => ({
  botDistillService: { distill: mocks.distill },
}));
vi.mock('../../services/bot/bot-model-catalog.js', () => ({
  botModelCatalog: { listCandidates: mocks.listCandidates },
}));

import { botResolvers } from './bot.js';
import { BOT_ERRORS } from '../../services/bot/bot-errors.js';

describe('botResolvers', () => {
  const ctx = { currentUser: { id: 'u1', name: 'Alice' } };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unauthenticated requests across queries and mutations', async () => {
    await expect(botResolvers.Query.bots({}, {}, { currentUser: null })).rejects.toThrow(
      BOT_ERRORS.notAuthenticated,
    );
    await expect(botResolvers.Mutation.openBotSession({}, { botId: 'b1' }, {})).rejects.toThrow(
      BOT_ERRORS.notAuthenticated,
    );
  });

  it('delegates openBotSession and distillBotMemory after wiring runtime', async () => {
    mocks.openBotSession.mockResolvedValue({ session: { id: 's1' }, reused: false, errorCode: null });
    mocks.distill.mockResolvedValue({ proposalId: 'p1', applied: false });

    const opened = await botResolvers.Mutation.openBotSession({}, { botId: 'b1', forceNew: true }, ctx);
    expect(opened).toMatchObject({ session: { id: 's1' }, reused: false });
    expect(mocks.ensureBotRuntimeWired).toHaveBeenCalledTimes(1);
    expect(mocks.openBotSession).toHaveBeenCalledWith('u1', 'b1', true);

    const distilled = await botResolvers.Mutation.distillBotMemory(
      {},
      { sessionId: 's1', botId: 'b1', previewOnly: true },
      ctx,
    );
    expect(distilled).toMatchObject({ proposalId: 'p1' });
    expect(mocks.distill).toHaveBeenCalledWith({
      userId: 'u1',
      sessionId: 's1',
      botId: 'b1',
      previewOnly: true,
      proposalId: null,
      summary: null,
    });
  });

  it('delegates botModelCandidates after auth and sanitizes errors', async () => {
    mocks.listCandidates.mockResolvedValue([{ id: 'm1', name: 'x' }]);
    const result = await botResolvers.Query.botModelCandidates({}, {}, ctx);
    expect(result).toEqual([{ id: 'm1', name: 'x' }]);
    expect(mocks.listCandidates).toHaveBeenCalledTimes(1);

    await expect(
      botResolvers.Query.botModelCandidates({}, {}, { currentUser: null }),
    ).rejects.toThrow(BOT_ERRORS.notAuthenticated);

    mocks.listCandidates.mockRejectedValue(new Error('workspace not found'));
    await expect(
      botResolvers.Query.botModelCandidates({}, {}, ctx),
    ).rejects.toThrow('workspace not found');

    mocks.listCandidates.mockRejectedValue(new Error('unexpected stack'));
    await expect(
      botResolvers.Query.botModelCandidates({}, {}, ctx),
    ).rejects.toThrow('internal error');
  });

  it('sanitizes unexpected errors via toBotGraphQLError', async () => {
    mocks.botList.mockRejectedValue(new Error('mongodb internal stack'));
    await expect(botResolvers.Query.bots({}, {}, ctx)).rejects.toThrow('internal error');
  });
});
