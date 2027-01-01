import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { config } from '../../config/index.js';
import { getRedisClient } from '../../middleware/redis.js';
import { publish } from '../../middleware/publish.js';
import { logger as rootLogger } from '../../observability/logger.js';
import { Session } from '../../models/session.js';
import { Bot } from '../../models/bot.js';
import { AcpMessage } from '../../models/acp-message.js';
import { WorkspaceBotMemory } from '../../models/workspace-bot-memory.js';
import { SessionInteraction } from '../../models/session-interaction.js';
import { billingClient } from '../billing-client.js';
import { llmApiService, type StreamChatMessage } from '../llm-api.js';
import { resolveWorkspaceContext } from '../../middleware/auth.js';
import { User } from '../../models/user.js';
import { runWithRequestAuth, runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';
import { sessionSSEService } from '../session-sse.js';
import { assembleBotContext } from './bot-context.js';
import { resolveBotModel } from './bot-model-resolver.js';
import { classifyModelError } from './model-error-classifier.js';
import { botToolRegistry, type BotRegisteredTool } from './bot-tool-registry.js';
import { runWithSessionStoreContext } from './session-store-context.js';
import { sessionInteractionService, PERMISSION_TIMEOUT_MS } from '../session-interaction-service.js';

const log = rootLogger.child({ component: 'bot-hosted-runner' });

export const HOSTED_MAX_TOOL_STEPS = 16;
export const HOSTED_TOOL_TIMEOUT_MS = 60_000;
export const HOSTED_TURN_TIMEOUT_MS = 5 * 60 * 1000;
export const HOSTED_TOOL_OUTPUT_MAX_BYTES = 64 * 1024;
export const HOSTED_CANCEL_CHANNEL = 'session:hosted:cancel';
const PERMISSION_RESPONSE_CHANNEL = 'permission:response';
const LOCK_KEY_PREFIX = 'agent-api:lock:hosted-turn:';
const HISTORY_LIMIT = 60;

export interface HostedRunnerDeps {
  autoDistill?: (params: { userId: string; sessionId: string; botId: string }) => Promise<unknown>;
  llm?: typeof llmApiService;
  billing?: typeof billingClient;
  registry?: typeof botToolRegistry;
  baseUrl?: () => string;
  workspaceResolver?: (userId: string, workspaceId: string) => Promise<WorkspaceContext>;
  permissionTimeoutMs?: () => number;
  permissionPollIntervalMs?: () => number;
  toolTimeoutMs?: () => number;
  /** 可选注入结构化日志（测试断言白名单字段）；缺省使用模块级 pino child logger。 */
  logger?: Pick<typeof log, 'info' | 'warn' | 'error'>;
}

export function truncateRawOutput(value: unknown, maxBytes = HOSTED_TOOL_OUTPUT_MAX_BYTES): {
  value: unknown;
  truncated: boolean;
  textForModel: string;
} {
  let serialized: string;
  try {
    serialized = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  } catch {
    serialized = String(value);
  }
  const bytes = Buffer.byteLength(serialized, 'utf-8');
  if (bytes <= maxBytes) {
    return { value, truncated: false, textForModel: serialized };
  }
  const sliced = Buffer.from(serialized, 'utf-8').subarray(0, maxBytes).toString('utf-8');
  return {
    value: { truncated: true, originalBytes: bytes, preview: sliced },
    truncated: true,
    textForModel: `${sliced}\n...[truncated: ${bytes} bytes total]`,
  };
}

export function parsePermissionResponsePayload(payload: Record<string, unknown>): {
  requestId: string;
  outcome: string;
  optionId?: string;
} {
  const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
  // 真实 resolvers/todo.ts 载荷为 { requestId, outcome: { outcome: 'selected', optionId } }；
  // 同时兼容扁平形态 { requestId, outcome: 'selected', optionId }。
  if (payload.outcome && typeof payload.outcome === 'object') {
    const nested = payload.outcome as Record<string, unknown>;
    return {
      requestId,
      outcome: typeof nested.outcome === 'string' ? nested.outcome : 'cancelled',
      optionId: typeof nested.optionId === 'string' ? nested.optionId : undefined,
    };
  }
  return {
    requestId,
    outcome: typeof payload.outcome === 'string' ? payload.outcome : 'cancelled',
    optionId: typeof payload.optionId === 'string' ? payload.optionId : undefined,
  };
}

export function isApprovedPermissionOutcome(
  outcome: unknown,
  optionId: unknown,
): boolean {
  return typeof outcome === 'string' && outcome === 'selected' &&
    typeof optionId === 'string' && optionId.startsWith('allow');
}

export function resolvePermissionDecision(
  status: unknown,
  response?: { outcome?: unknown; optionId?: unknown } | null,
): 'APPROVED' | 'DENIED' | 'TIMEOUT' | 'CANCELLED' {
  if (status === 'ACCEPTED') {
    return isApprovedPermissionOutcome(response?.outcome, response?.optionId)
      ? 'APPROVED'
      : 'DENIED';
  }
  if (status === 'DECLINED') return 'DENIED';
  if (status === 'EXPIRED') return 'TIMEOUT';
  return 'CANCELLED';
}

function isUnauthorizedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const status = (err as { status?: unknown; statusCode?: unknown }).status ?? (err as { statusCode?: unknown }).statusCode;
  if (status === 401) return true;
  const msg = err instanceof Error ? err.message : '';
  return /\b401\b/.test(msg);
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!content || typeof content !== 'object') return '';
  const rec = content as Record<string, unknown>;
  if (typeof rec.text === 'string') return rec.text;
  if (rec.content && typeof rec.content === 'object') {
    const inner = rec.content as Record<string, unknown>;
    if (typeof inner.text === 'string') return inner.text;
  }
  return '';
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'AbortError' || name === 'APIUserAbortError';
}

export class HostedRunner {
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly permissionWaiters = new Map<
    string,
    (outcome: { outcome: string; optionId?: string }) => void
  >();
  private cancelSubStarted = false;
  private statusSeq = 0;
  private deps: HostedRunnerDeps;

  constructor(deps: HostedRunnerDeps = {}) {
    this.deps = deps;
  }

  configure(deps: Partial<HostedRunnerDeps>): void {
    this.deps = { ...this.deps, ...deps };
  }

  setAutoDistillHandler(
    handler: (params: { userId: string; sessionId: string; botId: string }) => Promise<unknown>,
  ): void {
    this.deps.autoDistill = handler;
  }

  private nextStatusSeq(): number {
    this.statusSeq += 1;
    return this.statusSeq;
  }

  ensureSubscriptions(): void {
    if (this.cancelSubStarted) return;
    this.cancelSubStarted = true;
    try {
      const sub = getRedisClient().duplicate();
      sub.subscribe(HOSTED_CANCEL_CHANNEL, PERMISSION_RESPONSE_CHANNEL).catch((err: unknown) => {
        log.warn({ err }, 'hosted runner subscribe failed');
      });
      sub.on('message', (channel: string, raw: string) => {
        try {
          const payload = JSON.parse(raw) as Record<string, unknown>;
          if (channel === HOSTED_CANCEL_CHANNEL) {
            const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : '';
            if (sessionId) {
              this.abortLocalTurn(sessionId);
            }
          } else if (channel === PERMISSION_RESPONSE_CHANNEL) {
            this.handlePermissionResponsePayload(payload);
          }
        } catch {
          // ignore malformed pubsub messages
        }
      });
    } catch (err) {
      log.warn({ err }, 'hosted runner subscriber init failed');
    }
  }

  handlePermissionResponsePayload(payload: Record<string, unknown>): boolean {
    const parsed = parsePermissionResponsePayload(payload);
    if (!parsed.requestId || !this.permissionWaiters.has(parsed.requestId)) {
      return false;
    }
    const resolver = this.permissionWaiters.get(parsed.requestId)!;
    this.permissionWaiters.delete(parsed.requestId);
    resolver({
      outcome: parsed.outcome,
      optionId: parsed.optionId,
    });
    return true;
  }

  abortLocalTurn(sessionId: string): boolean {
    const ctrl = this.activeControllers.get(sessionId);
    if (!ctrl) return false;
    ctrl.abort();
    return true;
  }

  async publishCancel(sessionId: string, reason = 'user_cancel'): Promise<void> {
    this.abortLocalTurn(sessionId);
    await publish(HOSTED_CANCEL_CHANNEL, { sessionId, reason }).catch(() => undefined);
  }

  private async upsertMessage(params: {
    sessionId: string;
    messageId: string;
    type: 'text' | 'tool_call' | 'error' | 'notice';
    content: unknown;
    direction?: 'input' | 'output';
  }): Promise<void> {
    const direction = params.direction ?? 'output';
    const doc = await AcpMessage.findOneAndUpdate(
      { sessionId: params.sessionId, messageId: params.messageId },
      {
        $set: {
          direction,
          type: params.type,
          content: params.content,
        },
        $setOnInsert: {
          sessionId: params.sessionId,
          messageId: params.messageId,
          reverted: false,
        },
      },
      { upsert: true, returnDocument: 'after', lean: true },
    );
    await publish('session:message', {
      sessionId: params.sessionId,
      message: {
        id: String((doc as { _id: unknown })._id),
        sessionId: params.sessionId,
        direction,
        type: params.type,
        content: params.content,
        messageId: params.messageId,
        reverted: false,
        createdAt:
          (doc as { createdAt?: Date }).createdAt instanceof Date
            ? (doc as { createdAt: Date }).createdAt.toISOString()
            : new Date().toISOString(),
      },
    }).catch(() => undefined);
  }

  private async acquireTurnLock(sessionId: string): Promise<string | null> {
    const token = crypto.randomUUID();
    try {
      const redis = getRedisClient();
      const ok = await redis.set(
        `${LOCK_KEY_PREFIX}${sessionId}`,
        token,
        'PX',
        HOSTED_TURN_TIMEOUT_MS,
        'NX',
      );
      return ok === 'OK' ? token : null;
    } catch (err) {
      log.warn({ err, sessionId }, 'hosted turn lock unavailable, proceeding locally');
      return token;
    }
  }

  private async releaseTurnLock(sessionId: string, token: string): Promise<void> {
    try {
      const redis = getRedisClient();
      await redis.eval(
        "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
        1,
        `${LOCK_KEY_PREFIX}${sessionId}`,
        token,
      );
    } catch {
      // ignore release failure
    }
  }

  private async waitForPermission(params: {
    sessionId: string;
    userId: string;
    tenantId: string;
    toolCallId: string;
    toolName: string;
    rawInput: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<'APPROVED' | 'DENIED' | 'TIMEOUT' | 'CANCELLED'> {
    const interactionId = `hosted_perm_${params.toolCallId}`;
    const permTimeoutMs = this.deps.permissionTimeoutMs ? this.deps.permissionTimeoutMs() : PERMISSION_TIMEOUT_MS;
    const pollIntervalMs = this.deps.permissionPollIntervalMs
      ? this.deps.permissionPollIntervalMs()
      : 1_000;
    await sessionInteractionService.createHostedPermissionInteraction({
      userId: params.userId,
      tenantId: params.tenantId,
      sessionId: params.sessionId,
      interactionId,
      toolCall: {
        toolCallId: params.toolCallId,
        title: params.toolName,
        kind: 'other',
        rawInput: params.rawInput,
      },
      timeoutMs: permTimeoutMs,
    });

    sessionSSEService.pushToUser(params.userId, {
      type: 'session_interaction',
      data: {
        sessionId: params.sessionId,
        interactionId,
        kind: 'PERMISSION',
        status: 'PENDING',
      },
    });

    return new Promise((resolve) => {
      let settled = false;
      const finish = async (result: 'APPROVED' | 'DENIED' | 'TIMEOUT' | 'CANCELLED') => {
        if (settled) return;
        settled = true;
        this.permissionWaiters.delete(interactionId);
        clearInterval(pollTimer);
        clearTimeout(timeoutTimer);
        params.signal.removeEventListener('abort', onAbort);
        if (result === 'CANCELLED' || result === 'TIMEOUT') {
          await sessionInteractionService
            .resolve({
              userId: params.userId,
              interactionId,
              resolution: result === 'CANCELLED' ? 'CANCELLED' : 'EXPIRED',
            })
            .catch(() => undefined);
        }
        resolve(result);
      };

      const onAbort = () => {
        void finish('CANCELLED');
      };
      params.signal.addEventListener('abort', onAbort, { once: true });

      this.permissionWaiters.set(interactionId, (resp) => {
        const accepted = isApprovedPermissionOutcome(resp.outcome, resp.optionId);
        void finish(accepted ? 'APPROVED' : 'DENIED');
      });

      const pollTimer = setInterval(async () => {
        try {
          const row = await SessionInteraction.findOne({ interactionId })
            .select('status response')
            .lean() as { status?: unknown; response?: { outcome?: unknown; optionId?: unknown } | null } | null;
          if (!row || row.status === 'PENDING') return;
          void finish(resolvePermissionDecision(row.status, row.response));
        } catch {
          // ignore poll error
        }
      }, pollIntervalMs);

      const timeoutTimer = setTimeout(() => {
        void finish('TIMEOUT');
      }, permTimeoutMs);
    });
  }

  private async runWithToolTimeout<T>(fn: () => Promise<T>, signal: AbortSignal): Promise<T> {
    const toolTimeoutMs = this.deps.toolTimeoutMs ? this.deps.toolTimeoutMs() : HOSTED_TOOL_TIMEOUT_MS;
    if (signal.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('tool execution timed out'));
      }, toolTimeoutMs);
      const onAbort = () => {
        clearTimeout(timer);
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      };
      signal.addEventListener('abort', onAbort, { once: true });
      fn().then(
        (res) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          resolve(res);
        },
        (err) => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          reject(err);
        },
      );
    });
  }

  enqueueTurn(
    sessionId: string,
    inputMessageId: string,
    opts?: { initiatorUserId?: string },
  ): Promise<void> {
    this.ensureSubscriptions();
    return this.executeTurn(sessionId, inputMessageId, opts?.initiatorUserId);
  }

  async executeTurn(
    sessionId: string,
    _inputMessageId: string,
    initiatorUserId?: string,
  ): Promise<void> {
    const llm = this.deps.llm ?? llmApiService;
    const billing = this.deps.billing ?? billingClient;
    const registry = this.deps.registry ?? botToolRegistry;
    const turnId = crypto.randomUUID();
    const startedAt = Date.now();
    const turnLog = this.deps.logger ?? log;

    const sessionMeta = await Session.findById(sessionId)
      .select('userId tenantId workspaceId botId runtimeKind status')
      .lean();
    if (!sessionMeta || sessionMeta.runtimeKind !== 'HOSTED_TOOL_LOOP' || !sessionMeta.botId) {
      return;
    }

    const effectiveUserId = initiatorUserId ?? String(sessionMeta.userId);
    if (String(sessionMeta.userId) !== String(effectiveUserId)) {
      turnLog.warn({ sessionId, botId: String(sessionMeta.botId) }, 'hosted turn initiator mismatch');
      return;
    }

    const workspaceId = String(sessionMeta.workspaceId ?? '');
    const tenantId = String(sessionMeta.tenantId ?? '');
    const botId = String(sessionMeta.botId);

    const lockToken = await this.acquireTurnLock(sessionId);
    if (!lockToken) {
      turnLog.info({ sessionId, botId }, 'hosted turn lock busy, skipping duplicate start');
      return;
    }

    const casSession = await runWithSessionStoreContext(workspaceId, async () =>
      await Session.findOneAndUpdate(
        { _id: sessionId, runtimeKind: 'HOSTED_TOOL_LOOP', status: 'idling' },
        { $set: { status: 'running' } },
        { returnDocument: 'after', lean: true },
      ),
    );
    if (!casSession) {
      await this.releaseTurnLock(sessionId, lockToken);
      return;
    }

    const abortController = new AbortController();
    this.activeControllers.set(sessionId, abortController);
    const turnTimer = setTimeout(() => {
      abortController.abort();
    }, HOSTED_TURN_TIMEOUT_MS);

    let billingApiKeyId: string | null = null;
    let shouldAutoDistill = false;
    let autoDistillEnabled = false;
    let authRetried = false;

    try {
      await publish('session:status', {
        sessionId,
        status: 'running',
        statusSeq: this.nextStatusSeq(),
      }).catch(() => undefined);

      turnLog.info({ sessionId, botId, turnId }, 'hosted.turn.start');

      const wsResolver =
        this.deps.workspaceResolver ??
        ((uid: string, wsId: string) =>
          resolveWorkspaceContext(
            { id: uid, email: '', name: '', role: 'user', tenantId } as never,
            wsId,
          ));
      const ws = await wsResolver(effectiveUserId, workspaceId);
      const userDoc = (await User.findById(effectiveUserId)
        .select('username displayName name email')
        .lean()
        .catch(() => null)) as { displayName?: string; name?: string; username?: string; email?: string } | null;
      const authUser = {
        id: effectiveUserId,
        tenantId: ws.tenantId,
        name: userDoc?.displayName || userDoc?.name || userDoc?.username || userDoc?.email || '用户',
      };

      const ctxLoaded = await runWithRequestAuth({ user: authUser, workspace: ws }, () =>
        runWithWorkspace(ws, async () => {
          const loadedBot = await Bot.findById(botId).lean();
          if (!loadedBot) return null;
          const loadedModel = await resolveBotModel(
            loadedBot.defaultModelId ? String(loadedBot.defaultModelId) : null,
          );
          const loadedMemory = await WorkspaceBotMemory.findOne({ botId: loadedBot._id }).lean();
          return { loadedBot, loadedModel, loadedMemory };
        }),
      );
      if (!ctxLoaded) {
        await this.upsertMessage({
          sessionId,
          messageId: `hosted:error:${turnId}`,
          type: 'error',
          content: { text: 'Bot not found' },
        });
        return;
      }
      const { loadedBot: bot, loadedModel: resolvedModel, loadedMemory: memoryDoc } = ctxLoaded;
      autoDistillEnabled = Boolean(bot.autoDistillMemory);

      const baseUrl = this.deps.baseUrl ? this.deps.baseUrl() : config.cloudHostModelBaseUrl;
      if (!baseUrl) {
        turnLog.warn(
          {
            sessionId,
            botId,
            turnId,
            code: 'MODEL_UNAVAILABLE',
            httpStatus: null,
            gatewayCode: null,
          },
          'hosted.turn.model_error',
        );
        await this.upsertMessage({
          sessionId,
          messageId: `hosted:error:${turnId}`,
          type: 'error',
          content: { text: 'MODEL_UNAVAILABLE' },
        });
        return;
      }

      const systemPrompt = assembleBotContext({
        name: bot.name,
        description: bot.description,
        soulMarkdown: bot.soulMarkdown,
        memoryMarkdown: memoryDoc?.contentMarkdown ?? '',
        scope: 'WORKSPACE',
      });

      const historyDocs = await AcpMessage.find({
        sessionId,
        reverted: { $ne: true },
        type: 'text',
      })
        .sort({ createdAt: -1 })
        .limit(HISTORY_LIMIT)
        .lean();
      historyDocs.reverse();

      const messages: StreamChatMessage[] = [{ role: 'system', content: systemPrompt }];
      for (const h of historyDocs) {
        const text = extractMessageText(h.content);
        if (!text) continue;
        // skip usage_update notices
        if (
          h.content &&
          typeof h.content === 'object' &&
          (h.content as { sessionUpdate?: unknown }).sessionUpdate === 'usage_update'
        ) {
          continue;
        }
        messages.push({
          role: h.direction === 'input' ? 'user' : 'assistant',
          content: text,
        });
      }

      const tools: BotRegisteredTool[] = await registry.resolveToolsForBot(
        bot.enabledToolGroups ?? [],
        {
          initiatorUserId: effectiveUserId,
          workspaceId,
          sessionId,
          botId,
          scope: 'WORKSPACE',
          runtimeMode: 'HOSTED',
          signal: abortController.signal,
        },
      );
      const openAiTools = registry.toOpenAITools(tools);

      const account = await billing.getOrCreateAccount('tenant', tenantId);
      const keyResult = await billing.createSessionApiKey({
        accountId: account.id,
        ownerType: 'tenant',
        ownerId: tenantId,
        name: `bot:${botId}:${sessionId}`.slice(0, 64),
        sessionId,
      });
      billingApiKeyId = keyResult.apiKey.id;
      let apiKeySecret = keyResult.secret;

      const assistantMsgId = `hosted:assistant:${turnId}`;
      let accumulatedText = '';
      let completedNormally = false;
      let step = 0;

      while (step < HOSTED_MAX_TOOL_STEPS) {
        if (abortController.signal.aborted) {
          throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        }

        let stepText = '';
        let doneEvent: {
          content: string;
          toolCalls: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
          finishReason: string | null;
          model: string;
          usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
        } | null = null;

        while (true) {
          try {
            for await (const evt of llm.streamChatCompletion({
              baseUrl,
              apiKey: apiKeySecret,
              model: resolvedModel.name,
              messages,
              tools: openAiTools,
              toolChoice: 'auto',
              signal: abortController.signal,
              timeoutMs: HOSTED_TURN_TIMEOUT_MS,
              maxRetries: 0,
            })) {
              if (evt.type === 'text_delta') {
                stepText += evt.delta;
                accumulatedText += evt.delta;
                await this.upsertMessage({
                  sessionId,
                  messageId: assistantMsgId,
                  type: 'text',
                  content: { type: 'text', text: accumulatedText },
                });
              } else if (evt.type === 'done') {
                doneEvent = evt;
              }
            }
            // 取消时 SDK 流可能静默结束而不抛 APIUserAbortError：仍按取消处理（写既有 notice）。
            if (abortController.signal.aborted) {
              throw Object.assign(new Error('aborted'), { name: 'AbortError' });
            }
            break;
          } catch (streamErr) {
            if (abortController.signal.aborted) {
              throw Object.assign(new Error('aborted'), { name: 'AbortError' });
            }
            if (!authRetried && !stepText && isUnauthorizedError(streamErr)) {
              authRetried = true;
              turnLog.warn({ sessionId, botId, turnId }, 'hosted.turn.key_401_remint');
              if (billingApiKeyId) {
                await billing.revokeApiKeyById(billingApiKeyId).catch(() => undefined);
                billingApiKeyId = null;
              }
              const freshKey = await billing.createSessionApiKey({
                accountId: account.id,
                ownerType: 'tenant',
                ownerId: tenantId,
                name: `bot:${botId}:${sessionId}`.slice(0, 64),
                sessionId,
              });
              billingApiKeyId = freshKey.apiKey.id;
              apiKeySecret = freshKey.secret;
              continue;
            }
            throw streamErr;
          }
        }

        if (doneEvent?.usage) {
          await this.upsertMessage({
            sessionId,
            messageId: `hosted:usage:${turnId}:${step}`,
            type: 'text',
            content: {
              sessionUpdate: 'usage_update',
              used: doneEvent.usage.totalTokens,
              size: 0,
            },
          });
        }

        const toolCalls = doneEvent?.toolCalls ?? [];
        if (toolCalls.length === 0) {
          if (!accumulatedText && doneEvent?.content) {
            accumulatedText = doneEvent.content;
            await this.upsertMessage({
              sessionId,
              messageId: assistantMsgId,
              type: 'text',
              content: { type: 'text', text: accumulatedText },
            });
          }
          completedNormally = true;
          break;
        }

        messages.push({
          role: 'assistant',
          content: stepText || doneEvent?.content || null,
          tool_calls: toolCalls,
        });

        for (const tc of toolCalls) {
          let parsedArgs: Record<string, unknown> = {};
          try {
            const raw = JSON.parse(tc.function.arguments || '{}');
            if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
              parsedArgs = raw as Record<string, unknown>;
            }
          } catch {
            parsedArgs = {};
          }

          const toolMsgId = `hosted:tool:${tc.id}`;
          await this.upsertMessage({
            sessionId,
            messageId: toolMsgId,
            type: 'tool_call',
            content: {
              sessionUpdate: 'tool_call',
              toolCallId: tc.id,
              title: tc.function.name,
              kind: 'other',
              status: 'pending',
              rawInput: parsedArgs,
            },
          });

          const matchedTool = tools.find((item) => item.name === tc.function.name);
          let toolResult: { isError: boolean; code?: string; message?: string; output?: unknown };

          if (matchedTool?.approval === 'required') {
            turnLog.info({ sessionId, botId, turnId, toolCallId: tc.id, toolName: tc.function.name }, 'hosted.tool.approval_requested');
            const approval = await this.waitForPermission({
              sessionId,
              userId: effectiveUserId,
              tenantId,
              toolCallId: tc.id,
              toolName: tc.function.name,
              rawInput: parsedArgs,
              signal: abortController.signal,
            });
            turnLog.info({ sessionId, botId, turnId, toolCallId: tc.id, status: approval }, 'hosted.tool.approval_resolved');
            if (approval !== 'APPROVED') {
              toolResult = {
                isError: true,
                code: approval,
                message: approval === 'TIMEOUT' ? 'approval timed out' : 'approval denied',
              };
            } else {
              try {
                toolResult = await this.runWithToolTimeout(
                  () =>
                    registry.executeTool(tools, tc.function.name, parsedArgs, {
                      initiatorUserId: effectiveUserId,
                      workspaceId,
                      sessionId,
                      botId,
                      scope: 'WORKSPACE',
                      runtimeMode: 'HOSTED',
                      signal: abortController.signal,
                    }),
                  abortController.signal,
                );
              } catch (err) {
                if (isAbortError(err)) throw err;
                toolResult = {
                  isError: true,
                  code: 'TOOL_TIMEOUT',
                  message: err instanceof Error ? err.message : 'tool execution failed',
                };
              }
            }
          } else {
            try {
              toolResult = await this.runWithToolTimeout(
                () =>
                  registry.executeTool(tools, tc.function.name, parsedArgs, {
                    initiatorUserId: effectiveUserId,
                    workspaceId,
                    sessionId,
                    botId,
                    scope: 'WORKSPACE',
                    runtimeMode: 'HOSTED',
                    signal: abortController.signal,
                  }),
                abortController.signal,
              );
            } catch (err) {
              if (isAbortError(err)) throw err;
              toolResult = {
                isError: true,
                code: 'TOOL_TIMEOUT',
                message: err instanceof Error ? err.message : 'tool execution failed',
              };
            }
          }

          const rawPayload = toolResult.isError
            ? { isError: true, code: toolResult.code ?? 'INTERNAL_ERROR', message: toolResult.message ?? 'tool failed' }
            : toolResult.output;
          const truncated = truncateRawOutput(rawPayload);

          await this.upsertMessage({
            sessionId,
            messageId: toolMsgId,
            type: 'tool_call',
            content: {
              sessionUpdate: 'tool_call_update',
              toolCallId: tc.id,
              title: tc.function.name,
              kind: 'other',
              status: toolResult.isError ? 'failed' : 'completed',
              rawOutput: truncated.value,
              ...(truncated.truncated ? { truncated: true } : {}),
            },
          });

          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: truncated.textForModel,
          });
        }

        step += 1;
      }

      if (!completedNormally && step >= HOSTED_MAX_TOOL_STEPS) {
        turnLog.warn({ sessionId, botId, turnId, step }, 'hosted.turn.step_limit');
        await this.upsertMessage({
          sessionId,
          messageId: `hosted:notice:${turnId}`,
          type: 'notice',
          content: { text: `已达到单轮最大工具调用步数上限（${HOSTED_MAX_TOOL_STEPS} 步），本轮已停止。` },
        });
      } else {
        shouldAutoDistill = completedNormally && autoDistillEnabled;
      }
    } catch (err) {
      if (isAbortError(err)) {
        turnLog.info({ sessionId, botId, turnId, durationMs: Date.now() - startedAt }, 'hosted.turn.cancelled');
        await this.upsertMessage({
          sessionId,
          messageId: `hosted:notice:${turnId}`,
          type: 'notice',
          content: { text: '已停止生成' },
        }).catch(() => undefined);
      } else {
        const classification = classifyModelError(err);
        // 仅记录白名单结构字段：不落 err/message/headers/请求体/提示词，避免泄漏 Key 或正文。
        const logFields = {
          sessionId,
          botId,
          turnId,
          code: classification.code,
          httpStatus: classification.httpStatus ?? null,
          gatewayCode: classification.gatewayCode ?? null,
        };
        if (classification.severity === 'warn') {
          turnLog.warn(logFields, 'hosted.turn.model_error');
        } else {
          turnLog.error(logFields, 'hosted.turn.model_error');
        }
        await this.upsertMessage({
          sessionId,
          messageId: `hosted:error:${turnId}`,
          type: 'error',
          content: { text: classification.code },
        }).catch(() => undefined);
      }
    } finally {
      clearTimeout(turnTimer);
      this.activeControllers.delete(sessionId);

      if (billingApiKeyId) {
        await billing.revokeApiKeyById(billingApiKeyId).catch(() => undefined);
      }

      const reverted = await runWithSessionStoreContext(workspaceId, async () =>
        await Session.updateOne(
          { _id: sessionId, runtimeKind: 'HOSTED_TOOL_LOOP', status: 'running' },
          { $set: { status: 'idling' } },
        ),
      ).catch(() => null);

      await this.releaseTurnLock(sessionId, lockToken);

      if (reverted && reverted.modifiedCount > 0) {
        await publish('session:status', {
          sessionId,
          status: 'idling',
          promptCompleted: true,
          statusSeq: this.nextStatusSeq(),
        }).catch(() => undefined);
      }

      turnLog.info({ sessionId, botId, turnId, durationMs: Date.now() - startedAt }, 'hosted.turn.end');

      if (shouldAutoDistill && this.deps.autoDistill) {
        this.deps
          .autoDistill({ userId: effectiveUserId, sessionId, botId })
          .catch((err) => {
            turnLog.warn({ err, sessionId, botId }, 'auto distill failed');
          });
      }
    }
  }

  /**
   * 启动对账：将崩溃遗留的超时 `running` 托管会话收敛回 `idling` 并清理锁。
   */
  async reconcileStaleHostedSessions(staleMs = HOSTED_TURN_TIMEOUT_MS): Promise<number> {
    const cutoff = new Date(Date.now() - staleMs);
    const stale = await Session.find({
      runtimeKind: 'HOSTED_TOOL_LOOP',
      status: 'running',
      updatedAt: { $lt: cutoff },
    })
      .select('_id workspaceId')
      .lean();

    let reconciled = 0;
    for (const s of stale) {
      const sid = String(s._id);
      const wsId = String(s.workspaceId ?? '');
      const res = wsId
        ? await runWithSessionStoreContext(wsId, async () =>
            await Session.updateOne(
              { _id: s._id, runtimeKind: 'HOSTED_TOOL_LOOP', status: 'running' },
              { $set: { status: 'idling' } },
            ),
          )
        : await Session.updateOne(
            { _id: s._id, runtimeKind: 'HOSTED_TOOL_LOOP', status: 'running' },
            { $set: { status: 'idling' } },
          );
      if (res.modifiedCount > 0) {
        reconciled += 1;
        await getRedisClient().del(`${LOCK_KEY_PREFIX}${sid}`).catch(() => undefined);
        await publish('session:status', {
          sessionId: sid,
          status: 'idling',
          promptCompleted: false,
          statusSeq: this.nextStatusSeq(),
        }).catch(() => undefined);
      }
    }

    if (reconciled > 0) {
      log.info({ count: reconciled }, 'hosted.turn.reconcile_stale');
    }
    return reconciled;
  }
}

export const hostedRunner = new HostedRunner();
