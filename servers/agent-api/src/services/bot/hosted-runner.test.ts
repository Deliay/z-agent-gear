import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Bot } from '../../models/bot.js';
import { Session } from '../../models/session.js';
import { Model } from '../../models/model.js';
import { Provider } from '../../models/provider.js';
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

let sharedProviderId: mongoose.Types.ObjectId | null = null;

async function createCallableGlobalModel(name: string): Promise<void> {
  if (!sharedProviderId) {
    const existing = await Provider.findOne({ scope: 'global', isEnabled: true }).select('_id').lean();
    if (existing) {
      sharedProviderId = existing._id as mongoose.Types.ObjectId;
    } else {
      const provider = await Provider.create({
        name: `test-provider-${Date.now()}`,
        type: 'OpenAI',
        endpoint: 'http://127.0.0.1:9999/v1',
        encryptedCredential: { iv: 'iv', ciphertext: 'ciphertext', tag: 'tag' },
        isEnabled: true,
        scope: 'global',
      });
      sharedProviderId = provider._id;
    }
  }
  await Model.create({
    providerId: sharedProviderId,
    name,
    scope: 'global',
    isEnabled: true,
    pricing: {
      inputPerMillion: 100,
      cachedInputPerMillion: 0,
      outputPerMillion: 100,
      isBillable: true,
    },
  });
}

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
  sharedProviderId = null;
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
    await createCallableGlobalModel('mock-stream');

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
    await createCallableGlobalModel('mock-perm');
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
    await createCallableGlobalModel('mock-401');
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
    await createCallableGlobalModel('mock-perm-outcomes');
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
    await createCallableGlobalModel('mock-perm-poll');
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

describe('HostedRunner 模型错误分类与收敛', () => {
  async function setupBot(defaultModelId?: string | null) {
    const { bot } = await runWithWorkspace(adminCtx, async () => {
      const b = await Bot.create({
        userId,
        tenantId,
        workspaceId: wsId,
        scope: 'WORKSPACE',
        slug: `err-bot-${Math.random().toString(36).slice(2, 8)}`,
        name: 'Err Bot',
        runtimeMode: 'HOSTED',
        defaultModelId: defaultModelId ?? null,
      });
      await workspaceBotMemoryService.ensureInitialMemory(b, { id: String(userId), name: 'Alice' });
      return { bot: b };
    });
    return bot;
  }

  async function createSession(botId: mongoose.Types.ObjectId, content = 'hi') {
    return runWithWorkspace(adminCtx, async () => {
      const s = await Session.create({
        userId,
        tenantId,
        workspaceId: wsId,
        runtimeKind: 'HOSTED_TOOL_LOOP',
        botId,
        status: 'idling',
      });
      await AcpMessage.create({ sessionId: s._id, direction: 'input', type: 'text', content });
      return s;
    });
  }

  function createCapturingLogger() {
    const records: Array<{ level: 'info' | 'warn' | 'error'; fields: Record<string, unknown>; msg: unknown }> = [];
    const capture =
      (level: 'info' | 'warn' | 'error') =>
      (fields: unknown, msg: unknown) => {
        records.push({ level, fields: fields as Record<string, unknown>, msg });
      };
    return {
      records,
      logger: { info: capture('info'), warn: capture('warn'), error: capture('error') } as never,
    };
  }

  function buildRunner(
    streamImpl: () => AsyncGenerator<unknown>,
    opts?: { baseUrl?: string; logger?: unknown; secret?: string },
  ) {
    return new HostedRunner({
      baseUrl: () => opts?.baseUrl ?? 'http://127.0.0.1:9999/v1',
      workspaceResolver: vi.fn().mockResolvedValue(adminCtx),
      ...(opts?.logger ? { logger: opts.logger as never } : {}),
      billing: {
        getOrCreateAccount: vi.fn().mockResolvedValue({ id: 'acc-1' }),
        createSessionApiKey: vi.fn().mockResolvedValue({
          apiKey: { id: 'key-err' },
          secret: opts?.secret ?? 'sk-err',
        }),
        revokeApiKeyById: vi.fn().mockResolvedValue(undefined),
      } as never,
      registry: {
        resolveToolsForBot: vi.fn().mockResolvedValue([]),
        toOpenAITools: vi.fn().mockReturnValue([]),
        executeTool: vi.fn(),
      } as never,
      llm: { streamChatCompletion: streamImpl } as never,
    });
  }

  async function runWithError(err: unknown): Promise<Array<Record<string, unknown>>> {
    const bot = await setupBot(null);
    const session = await createSession(bot._id);
    const runner = buildRunner(async function* () {
      throw err;
    });
    await runner.enqueueTurn(String(session._id), 'msg-err', { initiatorUserId: String(userId) });
    const updated = await Session.findById(session._id).lean();
    expect(updated?.status).toBe('idling');
    const msgs = await AcpMessage.find({ sessionId: session._id, type: 'error' }).lean();
    return msgs as unknown as Array<Record<string, unknown>>;
  }

  it('maps gateway status/code, 402, and ModelResolutionError to session error text', async () => {
    await createCallableGlobalModel('mock-errors');
    const cases: Array<{ err: unknown; expected: string }> = [
      { err: Object.assign(new Error('404'), { status: 404, code: 'model_not_found' }), expected: 'MODEL_NOT_FOUND' },
      { err: Object.assign(new Error('400'), { status: 400, error: { code: 'model_not_priced' } }), expected: 'MODEL_NOT_PRICED' },
      { err: Object.assign(new Error('402'), { status: 402 }), expected: 'INSUFFICIENT_BALANCE' },
      { err: Object.assign(new Error('429'), { status: 429, code: 'rate_limit_exceeded' }), expected: 'MODEL_UNAVAILABLE' },
      { err: Object.assign(new Error('500'), { status: 500, code: 'upstream_error' }), expected: 'MODEL_UNAVAILABLE' },
    ];
    for (const testCase of cases) {
      const msgs = await runWithError(testCase.err);
      expect(msgs).toHaveLength(1);
      expect((msgs[0].content as { text?: string }).text).toBe(testCase.expected);
    }
  });

  it('maps empty callable catalog to MODEL_UNAVAILABLE without calling gateway', async () => {
    const bot = await setupBot(null);
    const session = await createSession(bot._id);
    let called = false;
    const runner = buildRunner(async function* () {
      called = true;
      yield { type: 'done', content: '', toolCalls: [], finishReason: 'stop', model: 'x', usage: null };
    });
    await runner.enqueueTurn(String(session._id), 'msg-empty', { initiatorUserId: String(userId) });
    expect(called).toBe(false);
    const updated = await Session.findById(session._id).lean();
    expect(updated?.status).toBe('idling');
    const msgs = await AcpMessage.find({ sessionId: session._id, type: 'error' }).lean();
    expect(msgs).toHaveLength(1);
    expect((msgs[0].content as { text?: string }).text).toBe('MODEL_UNAVAILABLE');
  });

  it('keeps abort as cancelled notice rather than model error', async () => {
    await createCallableGlobalModel('mock-abort');
    const bot = await setupBot(null);
    const session = await createSession(bot._id);
    const runner = buildRunner(async function* () {
      const err = new Error('aborted');
      err.name = 'APIUserAbortError';
      throw err;
    });
    await runner.enqueueTurn(String(session._id), 'msg-abort', { initiatorUserId: String(userId) });
    const notices = await AcpMessage.find({ sessionId: session._id, type: 'notice' }).lean();
    expect(notices.some((m) => (m.content as { text?: string }).text === '已停止生成')).toBe(true);
    const errors = await AcpMessage.find({ sessionId: session._id, type: 'error' }).lean();
    expect(errors).toHaveLength(0);
  });

  it('treats stream ending cleanly after abort as cancelled notice and not model error', async () => {
    await createCallableGlobalModel('mock-abort-clean');
    const bot = await setupBot(null);
    const session = await createSession(bot._id, 'slow prompt');
    const capture = createCapturingLogger();
    let runner!: HostedRunner;
    runner = buildRunner(
      async function* () {
        yield { type: 'text_delta', delta: 'partial' };
        runner.abortLocalTurn(String(session._id));
        // 不抛错，模拟 SDK 流在 abort 后静默正常结束
      },
      { logger: capture.logger },
    );
    await runner.enqueueTurn(String(session._id), 'msg-abort-clean', {
      initiatorUserId: String(userId),
    });
    const notices = await AcpMessage.find({ sessionId: session._id, type: 'notice' }).lean();
    expect(notices.some((m) => (m.content as { text?: string }).text === '已停止生成')).toBe(true);
    const errors = await AcpMessage.find({ sessionId: session._id, type: 'error' }).lean();
    expect(errors).toHaveLength(0);
    expect(capture.records.some((r) => r.msg === 'hosted.turn.cancelled')).toBe(true);
    expect(capture.records.some((r) => r.msg === 'hosted.turn.model_error')).toBe(false);
  });

  it('logs whitelisted model_error fields for missing baseUrl without leaking secrets or prompt', async () => {
    await createCallableGlobalModel('mock-no-base');
    const bot = await setupBot(null);
    const prompt = 'PROMPT-CONTENT-LEAK-CHECK Authorization: Bearer sk-prompt-secret';
    const session = await createSession(bot._id, prompt);
    const capture = createCapturingLogger();
    const runner = buildRunner(
      async function* () {
        yield { type: 'done', content: '', toolCalls: [], finishReason: 'stop', model: 'x', usage: null };
      },
      { baseUrl: '', logger: capture.logger, secret: 'sk-sensitive-key' },
    );
    await runner.enqueueTurn(String(session._id), 'msg-no-base', { initiatorUserId: String(userId) });

    const record = capture.records.find((r) => r.msg === 'hosted.turn.model_error');
    expect(record).toBeTruthy();
    expect(record!.level).toBe('warn');
    expect(record!.fields).toEqual({
      sessionId: String(session._id),
      botId: String(bot._id),
      turnId: expect.any(String),
      code: 'MODEL_UNAVAILABLE',
      httpStatus: null,
      gatewayCode: null,
    });
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain('sk-');
    expect(serialized).not.toContain('Authorization');
    expect(serialized).not.toContain('PROMPT-CONTENT-LEAK-CHECK');
    expect(serialized).not.toContain('Bearer');
    const errors = await AcpMessage.find({ sessionId: session._id, type: 'error' }).lean();
    expect(errors).toHaveLength(1);
    expect((errors[0].content as { text?: string }).text).toBe('MODEL_UNAVAILABLE');
  });

  it('logs whitelisted model_error fields for gateway errors without leaking secrets or prompt', async () => {
    await createCallableGlobalModel('mock-gw-log');
    const bot = await setupBot(null);
    const prompt = 'PROMPT-CONTENT-LEAK-CHECK Authorization: Bearer sk-prompt-secret';
    const session = await createSession(bot._id, prompt);
    const capture = createCapturingLogger();
    const runner = buildRunner(
      async function* () {
        throw Object.assign(
          new Error('gateway failed sk-error-message Authorization: Bearer sk-message-secret'),
          {
            status: 404,
            code: 'model_not_found',
            headers: { authorization: 'Bearer sk-header-secret' },
            config: { headers: { Authorization: 'Bearer sk-config-secret' } },
          },
        );
      },
      { logger: capture.logger, secret: 'sk-sensitive-key' },
    );
    await runner.enqueueTurn(String(session._id), 'msg-gw-log', { initiatorUserId: String(userId) });

    const record = capture.records.find((r) => r.msg === 'hosted.turn.model_error');
    expect(record).toBeTruthy();
    expect(record!.level).toBe('warn');
    expect(record!.fields).toEqual({
      sessionId: String(session._id),
      botId: String(bot._id),
      turnId: expect.any(String),
      code: 'MODEL_NOT_FOUND',
      httpStatus: 404,
      gatewayCode: 'model_not_found',
    });
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain('sk-');
    expect(serialized).not.toContain('Authorization');
    expect(serialized).not.toContain('PROMPT-CONTENT-LEAK-CHECK');
    expect(serialized).not.toContain('Bearer');
    const errors = await AcpMessage.find({ sessionId: session._id, type: 'error' }).lean();
    expect(errors).toHaveLength(1);
    expect((errors[0].content as { text?: string }).text).toBe('MODEL_NOT_FOUND');
  });
});
