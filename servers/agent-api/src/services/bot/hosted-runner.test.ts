import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Bot } from '../../models/bot.js';
import { Session } from '../../models/session.js';
import { Model } from '../../models/model.js';
import { AcpMessage } from '../../models/acp-message.js';
import { workspaceBotMemoryService } from './workspace-bot-memory-service.js';
import { HostedRunner, HOSTED_MAX_TOOL_STEPS, parsePermissionResponsePayload, resolvePermissionDecision, truncateRawOutput } from './hosted-runner.js';
import { SessionInteraction } from '../../models/session-interaction.js';
import { sessionSSEService } from '../session-sse.js';
import { sessionInteractionService } from '../session-interaction-service.js';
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
      workspaceResolver: vi.fn().mockResolvedValue(adminCtx),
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

  it('parsePermissionResponsePayload supports nested resolvers/todo.ts format and flat format', () => {
    expect(
      parsePermissionResponsePayload({
        requestId: 'r1',
        outcome: { outcome: 'selected', optionId: 'allow_once' },
      }),
    ).toEqual({ requestId: 'r1', outcome: 'selected', optionId: 'allow_once' });

    expect(
      parsePermissionResponsePayload({
        requestId: 'r2',
        outcome: { outcome: 'selected', optionId: 'reject_once' },
      }),
    ).toEqual({ requestId: 'r2', outcome: 'selected', optionId: 'reject_once' });

    expect(
      parsePermissionResponsePayload({
        requestId: 'r3',
        outcome: 'selected',
        optionId: 'allow_always',
      }),
    ).toEqual({ requestId: 'r3', outcome: 'selected', optionId: 'allow_always' });

    expect(
      resolvePermissionDecision('ACCEPTED', { outcome: 'selected', optionId: 'allow_once' }),
    ).toBe('APPROVED');
    expect(
      resolvePermissionDecision('ACCEPTED', { outcome: 'selected', optionId: 'reject_once' }),
    ).toBe('DENIED');
    expect(resolvePermissionDecision('EXPIRED', null)).toBe('TIMEOUT');
    expect(resolvePermissionDecision('CANCELLED', null)).toBe('CANCELLED');
  });

  it('pushes SSE session_interaction, accepts nested APPROVED payload, and catches APPROVED tool timeout as TOOL_TIMEOUT', async () => {
    await Model.create({
      providerId: new mongoose.Types.ObjectId(),
      name: 'mock-perm',
      scope: 'global',
      isEnabled: true,
    });
    const { session } = await runWithWorkspace(adminCtx, async () => {
      const b = await Bot.create({
        userId,
        tenantId,
        workspaceId: wsId,
        scope: 'WORKSPACE',
        slug: 'perm-bot',
        name: 'Perm Bot',
        runtimeMode: 'HOSTED',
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
      await AcpMessage.create({ sessionId: s._id, direction: 'input', type: 'text', content: 'run' });
      return { bot: b, session: s };
    });

    vi.spyOn(sessionInteractionService, 'createHostedPermissionInteraction').mockResolvedValue({} as never);
    const sseSpy = vi.spyOn(sessionSSEService, 'pushToUser').mockImplementation(() => undefined);

    let llmCalls = 0;
    const runner = new HostedRunner({
      baseUrl: () => 'http://127.0.0.1:9999/v1',
      workspaceResolver: vi.fn().mockResolvedValue(adminCtx),
      toolTimeoutMs: () => 50,
      permissionTimeoutMs: () => 5_000,
      billing: {
        getOrCreateAccount: vi.fn().mockResolvedValue({ id: 'acc-1' }),
        createSessionApiKey: vi.fn().mockResolvedValue({ apiKey: { id: 'key-perm' }, secret: 'sk-1' }),
        revokeApiKeyById: vi.fn().mockResolvedValue(undefined),
      } as never,
      registry: {
        resolveToolsForBot: vi.fn().mockResolvedValue([
          {
            name: 'slow_write',
            group: 'ext',
            description: 'slow write',
            inputSchema: { type: 'object', properties: {} },
            write: true,
            approval: 'required',
            execute: () => new Promise((r) => setTimeout(() => r({ ok: true }), 200)),
          },
        ]),
        toOpenAITools: vi.fn().mockReturnValue([]),
        executeTool: () => new Promise((r) => setTimeout(() => r({ isError: false, output: { ok: true } }), 200)),
      } as never,
      llm: {
        async *streamChatCompletion() {
          llmCalls += 1;
          if (llmCalls === 1) {
            setTimeout(() => {
              runner.handlePermissionResponsePayload({
                requestId: 'hosted_perm_tc-perm-1',
                outcome: { outcome: 'selected', optionId: 'allow_once' },
              });
            }, 20);
            yield {
              type: 'done' as const,
              content: '',
              toolCalls: [
                {
                  id: 'tc-perm-1',
                  type: 'function' as const,
                  function: { name: 'slow_write', arguments: '{}' },
                },
              ],
              finishReason: 'tool_calls',
              model: 'mock-perm',
              usage: null,
            };
          } else {
            yield {
              type: 'done' as const,
              content: 'handled timeout gracefully',
              toolCalls: [],
              finishReason: 'stop',
              model: 'mock-perm',
              usage: null,
            };
          }
        },
      } as never,
    });

    await runner.enqueueTurn(String(session._id), 'msg-perm', { initiatorUserId: String(userId) });

    expect(sseSpy).toHaveBeenCalledWith(String(userId), {
      type: 'session_interaction',
      data: expect.objectContaining({
        sessionId: String(session._id),
        interactionId: 'hosted_perm_tc-perm-1',
        kind: 'PERMISSION',
        status: 'PENDING',
      }),
    });
    expect(llmCalls).toBe(2);
    const toolMsgs = await AcpMessage.find({ sessionId: session._id, type: 'tool_call' }).lean();
    expect(JSON.stringify(toolMsgs)).toContain('TOOL_TIMEOUT');
    const errs = await AcpMessage.find({ sessionId: session._id, type: 'error' }).lean();
    expect(errs).toHaveLength(0);
  });

  it('re-mints session API key once on 401 and succeeds', async () => {
    await Model.create({
      providerId: new mongoose.Types.ObjectId(),
      name: 'mock-401',
      scope: 'global',
      isEnabled: true,
    });
    const { session } = await runWithWorkspace(adminCtx, async () => {
      const b = await Bot.create({
        userId,
        tenantId,
        workspaceId: wsId,
        scope: 'WORKSPACE',
        slug: 'auth-bot',
        name: 'Auth Bot',
        runtimeMode: 'HOSTED',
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

    const createKey = vi
      .fn()
      .mockResolvedValueOnce({ apiKey: { id: 'key-old' }, secret: 'sk-old' })
      .mockResolvedValueOnce({ apiKey: { id: 'key-new' }, secret: 'sk-new' });
    const revokeKey = vi.fn().mockResolvedValue(undefined);
    let attempts = 0;

    const runner = new HostedRunner({
      baseUrl: () => 'http://127.0.0.1:9999/v1',
      workspaceResolver: vi.fn().mockResolvedValue(adminCtx),
      billing: {
        getOrCreateAccount: vi.fn().mockResolvedValue({ id: 'acc-1' }),
        createSessionApiKey: createKey,
        revokeApiKeyById: revokeKey,
      } as never,
      registry: {
        resolveToolsForBot: vi.fn().mockResolvedValue([]),
        toOpenAITools: vi.fn().mockReturnValue([]),
        executeTool: vi.fn(),
      } as never,
      llm: {
        async *streamChatCompletion(req: { apiKey: string }) {
          attempts += 1;
          if (attempts === 1) {
            expect(req.apiKey).toBe('sk-old');
            throw Object.assign(new Error('401 unauthorized'), { status: 401 });
          }
          expect(req.apiKey).toBe('sk-new');
          yield {
            type: 'done' as const,
            content: 'recovered after 401',
            toolCalls: [],
            finishReason: 'stop',
            model: 'mock-401',
            usage: null,
          };
        },
      } as never,
    });

    await runner.enqueueTurn(String(session._id), 'msg-401', { initiatorUserId: String(userId) });

    expect(attempts).toBe(2);
    expect(createKey).toHaveBeenCalledTimes(2);
    expect(revokeKey).toHaveBeenCalledWith('key-old');
    expect(revokeKey).toHaveBeenCalledWith('key-new');
    const texts = await AcpMessage.find({ sessionId: session._id, direction: 'output', type: 'text' }).lean();
    expect(JSON.stringify(texts)).toContain('recovered after 401');
  });

  it('maps approval DENIED / TIMEOUT / CANCELLED outcomes to failed tool cards without crashing the turn', async () => {
    await Model.create({
      providerId: new mongoose.Types.ObjectId(),
      name: 'mock-perm-outcomes',
      scope: 'global',
      isEnabled: true,
    });
    const bot = await runWithWorkspace(adminCtx, async () => {
      const b = await Bot.create({
        userId,
        tenantId,
        workspaceId: wsId,
        scope: 'WORKSPACE',
        slug: 'perm-outcomes',
        name: 'Perm Outcomes',
        runtimeMode: 'HOSTED',
      });
      await workspaceBotMemoryService.ensureInitialMemory(b, { id: String(userId), name: 'Alice' });
      return b;
    });
    vi.spyOn(sessionInteractionService, 'createHostedPermissionInteraction').mockResolvedValue({} as never);
    vi.spyOn(sessionInteractionService, 'resolve').mockResolvedValue({} as never);
    vi.spyOn(sessionSSEService, 'pushToUser').mockImplementation(() => undefined);

    const scenes: Array<{
      key: 'DENIED' | 'TIMEOUT' | 'CANCELLED';
      respond: (runner: HostedRunner, sessionId: string) => void;
    }> = [
      {
        key: 'DENIED',
        respond: (runner) =>
          runner.handlePermissionResponsePayload({
            requestId: 'hosted_perm_tc-perm-out',
            outcome: { outcome: 'selected', optionId: 'reject_once' },
          }),
      },
      { key: 'TIMEOUT', respond: () => undefined },
      {
        key: 'CANCELLED',
        respond: (runner, sessionId) => {
          runner.abortLocalTurn(sessionId);
        },
      },
    ];

    for (const scene of scenes) {
      const { session } = await runWithWorkspace(adminCtx, async () => {
        const s = await Session.create({
          userId,
          tenantId,
          workspaceId: wsId,
          runtimeKind: 'HOSTED_TOOL_LOOP',
          botId: bot._id,
          status: 'idling',
        });
        await AcpMessage.create({ sessionId: s._id, direction: 'input', type: 'text', content: scene.key });
        return { session: s };
      });
      let calls = 0;
      const runner: HostedRunner = new HostedRunner({
        baseUrl: () => 'http://127.0.0.1:9999/v1',
        workspaceResolver: vi.fn().mockResolvedValue(adminCtx),
        permissionTimeoutMs: () => (scene.key === 'TIMEOUT' ? 30 : 5_000),
        billing: {
          getOrCreateAccount: vi.fn().mockResolvedValue({ id: 'acc-1' }),
          createSessionApiKey: vi.fn().mockResolvedValue({ apiKey: { id: 'key-out' }, secret: 'sk-out' }),
          revokeApiKeyById: vi.fn().mockResolvedValue(undefined),
        } as never,
        registry: {
          resolveToolsForBot: vi.fn().mockResolvedValue([
            {
              name: 'write_out',
              group: 'ext',
              description: 'write',
              inputSchema: { type: 'object', properties: {} },
              write: true,
              approval: 'required',
              execute: vi.fn().mockResolvedValue({ ok: true }),
            },
          ]),
          toOpenAITools: vi.fn().mockReturnValue([]),
          executeTool: vi.fn().mockResolvedValue({ isError: false, output: { ok: true } }),
        } as never,
        llm: {
          async *streamChatCompletion() {
            calls += 1;
            if (calls === 1) {
              setTimeout(() => scene.respond(runner, String(session._id)), 10);
              yield {
                type: 'done' as const,
                content: '',
                toolCalls: [
                  {
                    id: 'tc-perm-out',
                    type: 'function' as const,
                    function: { name: 'write_out', arguments: '{}' },
                  },
                ],
                finishReason: 'tool_calls',
                model: 'mock-perm-outcomes',
                usage: null,
              };
            } else {
              yield {
                type: 'done' as const,
                content: `recovered ${scene.key}`,
                toolCalls: [],
                finishReason: 'stop',
                model: 'mock-perm-outcomes',
                usage: null,
              };
            }
          },
        } as never,
      });

      await runner.enqueueTurn(String(session._id), `msg-${scene.key}`, {
        initiatorUserId: String(userId),
      });

      const toolMsgs = await AcpMessage.find({ sessionId: session._id, type: 'tool_call' }).lean();
      expect(JSON.stringify(toolMsgs)).toContain(scene.key);
      const updated = await Session.findById(session._id).lean();
      expect(updated?.status).toBe('idling');
    }
  });

  it('poll fallback treats ACCEPTED reject_once as DENIED and never executes the tool when Pub/Sub response is lost', async () => {
    await Model.create({
      providerId: new mongoose.Types.ObjectId(),
      name: 'mock-perm-poll',
      scope: 'global',
      isEnabled: true,
    });
    const { bot, session } = await runWithWorkspace(adminCtx, async () => {
      const b = await Bot.create({
        userId,
        tenantId,
        workspaceId: wsId,
        scope: 'WORKSPACE',
        slug: 'perm-poll-bot',
        name: 'Perm Poll Bot',
        runtimeMode: 'HOSTED',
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
      await AcpMessage.create({ sessionId: s._id, direction: 'input', type: 'text', content: 'poll' });
      await SessionInteraction.create({
        userId,
        tenantId,
        sessionId: s._id,
        interactionId: 'hosted_perm_tc-perm-poll',
        kind: 'PERMISSION',
        status: 'ACCEPTED',
        toolCallId: 'tc-perm-poll',
        response: { outcome: 'selected', optionId: 'reject_once' },
      });
      return { bot: b, session: s };
    });
    vi.spyOn(sessionInteractionService, 'createHostedPermissionInteraction').mockResolvedValue({} as never);
    vi.spyOn(sessionSSEService, 'pushToUser').mockImplementation(() => undefined);
    const executeSpy = vi.fn().mockResolvedValue({ isError: false, output: { ok: true } });
    let calls = 0;
    const runner = new HostedRunner({
      baseUrl: () => 'http://127.0.0.1:9999/v1',
      workspaceResolver: vi.fn().mockResolvedValue(adminCtx),
      permissionTimeoutMs: () => 2_000,
      permissionPollIntervalMs: () => 10,
      billing: {
        getOrCreateAccount: vi.fn().mockResolvedValue({ id: 'acc-1' }),
        createSessionApiKey: vi.fn().mockResolvedValue({ apiKey: { id: 'key-poll' }, secret: 'sk-poll' }),
        revokeApiKeyById: vi.fn().mockResolvedValue(undefined),
      } as never,
      registry: {
        resolveToolsForBot: vi.fn().mockResolvedValue([
          {
            name: 'write_poll',
            group: 'ext',
            description: 'write',
            inputSchema: { type: 'object', properties: {} },
            write: true,
            approval: 'required',
            execute: executeSpy,
          },
        ]),
        toOpenAITools: vi.fn().mockReturnValue([]),
        executeTool: executeSpy,
      } as never,
      llm: {
        async *streamChatCompletion() {
          calls += 1;
          if (calls === 1) {
            yield {
              type: 'done' as const,
              content: '',
              toolCalls: [
                {
                  id: 'tc-perm-poll',
                  type: 'function' as const,
                  function: { name: 'write_poll', arguments: '{}' },
                },
              ],
              finishReason: 'tool_calls',
              model: 'mock-perm-poll',
              usage: null,
            };
          } else {
            yield {
              type: 'done' as const,
              content: 'denied but recovered',
              toolCalls: [],
              finishReason: 'stop',
              model: 'mock-perm-poll',
              usage: null,
            };
          }
        },
      } as never,
    });

    await runner.enqueueTurn(String(session._id), 'msg-poll', { initiatorUserId: String(userId) });

    expect(calls).toBe(2);
    expect(executeSpy).not.toHaveBeenCalled();
    const toolMsgs = await AcpMessage.find({ sessionId: session._id, type: 'tool_call' }).lean();
    expect(JSON.stringify(toolMsgs)).toContain('DENIED');
    expect(await Session.findById(session._id).lean()).toMatchObject({ status: 'idling' });
    expect(String(bot._id)).toBeTruthy();
  });
});
