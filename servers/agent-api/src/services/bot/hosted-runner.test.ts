import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Bot } from '../../models/bot.js';
import { Session } from '../../models/session.js';
import { Model } from '../../models/model.js';
import { AcpMessage } from '../../models/acp-message.js';
import { workspaceBotMemoryService } from './workspace-bot-memory-service.js';
import { HostedRunner, HOSTED_MAX_TOOL_STEPS, truncateRawOutput } from './hosted-runner.js';
import { workspaceService } from '../workspace-service.js';
import { runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';

vi.mock('../../middleware/publish.js', () => ({
  publish: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../middleware/redis.js', () => ({
  getRedisClient: () => ({
    set: vi.fn().mockResolvedValue('OK'),
    eval: vi.fn().mockResolvedValue(1),
    del: vi.fn().mockResolvedValue(1),
  }),
  createSubscriber: () => ({
    subscribe: vi.fn().mockResolvedValue(undefined),
    on: vi.fn(),
  }),
}));

let server: MongoMemoryServer;
const tenantId = new mongoose.Types.ObjectId();
const wsId = new mongoose.Types.ObjectId();
const userId = new mongoose.Types.ObjectId();

const adminCtx: WorkspaceContext = {
  id: String(wsId),
  tenantId: String(tenantId),
  type: 'normal',
  role: 'admin',
  readOnly: false,
  globalWorkspaceId: String(wsId),
};

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-hosted-runner-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.restoreAllMocks();
  const cols = await mongoose.connection.db!.collections();
  await Promise.all(cols.map((c) => c.deleteMany({})));
});

describe('HostedRunner', () => {
  it('truncates oversized tool output at 64 KiB', () => {
    const res = truncateRawOutput('A'.repeat(70 * 1024));
    expect(res.truncated).toBe(true);
    expect((res.value as { truncated: boolean }).truncated).toBe(true);
  });

  it('runs a streaming tool loop, revokes billing key in finally, and enforces 16-step limit', async () => {
    vi.spyOn(workspaceService, 'systemWorkspaceContext').mockResolvedValue(adminCtx);
    await Model.create({
      providerId: new mongoose.Types.ObjectId(),
      name: 'mock-stream',
      scope: 'global',
      isEnabled: true,
    });

    const { bot, session } = await runWithWorkspace(adminCtx, async () => {
      const b = await Bot.create({
        userId,
        tenantId,
        workspaceId: wsId,
        scope: 'WORKSPACE',
        slug: 'hosted-bot',
        name: 'Hosted Bot',
        runtimeMode: 'HOSTED',
        autoDistillMemory: true,
      });
      await workspaceBotMemoryService.ensureInitialMemory(b, { id: String(userId), name: 'Alice' });
      const s = await Session.create({
        userId,
        tenantId,
        workspaceId: wsId,
        runtimeKind: 'HOSTED_TOOL_LOOP',
        botId: b._id,
        status: 'idling',
      });
      await AcpMessage.create({ sessionId: s._id, direction: 'input', type: 'text', content: 'hi' });
      return { bot: b, session: s };
    });

    const revokeSpy = vi.fn().mockResolvedValue(undefined);
    const autoDistillSpy = vi.fn().mockResolvedValue(true);
    let stepCalls = 0;

    const runner = new HostedRunner({
      baseUrl: () => 'http://127.0.0.1:9999/v1',
      autoDistill: autoDistillSpy,
      billing: {
        getOrCreateAccount: vi.fn().mockResolvedValue({ id: 'acc-1' }),
        createSessionApiKey: vi.fn().mockResolvedValue({
          apiKey: { id: 'key-1' },
          secret: 'sk-test',
        }),
        revokeApiKeyById: revokeSpy,
      } as never,
      registry: {
        resolveToolsForBot: vi.fn().mockResolvedValue([
          {
            name: 'ping',
            group: 'test',
            description: 'ping',
            inputSchema: { type: 'object', properties: {} },
            write: false,
            approval: 'never',
            execute: vi.fn().mockResolvedValue({ pong: true }),
          },
        ]),
        toOpenAITools: vi.fn().mockReturnValue([]),
        executeTool: vi.fn().mockResolvedValue({ isError: false, output: { pong: true } }),
      } as never,
      llm: {
        async *streamChatCompletion() {
          stepCalls += 1;
          yield {
            type: 'done' as const,
            content: '',
            toolCalls: [
              {
                id: `tc-${stepCalls}`,
                type: 'function' as const,
                function: { name: 'ping', arguments: '{}' },
              },
            ],
            finishReason: 'tool_calls',
            model: 'mock-stream',
            usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
          };
        },
      } as never,
    });

    await runner.enqueueTurn(String(session._id), 'msg-1', { initiatorUserId: String(userId) });

    expect(stepCalls).toBe(HOSTED_MAX_TOOL_STEPS);
    expect(revokeSpy).toHaveBeenCalledWith('key-1');
    expect(autoDistillSpy).not.toHaveBeenCalled();

    const updated = await Session.findById(session._id).lean();
    expect(updated?.status).toBe('idling');

    const notices = await AcpMessage.find({ sessionId: session._id, type: 'notice' }).lean();
    expect(notices.length).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(notices[0].content)).toContain(String(HOSTED_MAX_TOOL_STEPS));
  });
});
