import type { Response } from 'express';
import { getRedisClient } from '../middleware/redis.js';
import { extractTraceparent, withSpan } from '../observability/trace.js';
import { sessionService } from './session.js';
import { presenceService } from './notification/presence-service.js';

interface SSEConnection {
  res: Response;
  sessionId: string;
  userId: string;
  heartbeat: NodeJS.Timeout;
}

interface UserSSEConnection {
  res: Response;
  userId: string;
  heartbeat: NodeJS.Timeout;
}

const connections = new Map<string, SSEConnection>();
// 用户级 SSE（不绑定会话）：GET /api/user/stream，用于登录引导等全局事件即时下发
const userConnections = new Map<string, Set<UserSSEConnection>>();
let globalStatusSubscriber: ReturnType<ReturnType<typeof getRedisClient>['duplicate']> | null = null;

export class SessionSSEService {
  async addConnection(sessionId: string, userId: string, res: Response): Promise<void> {
    // Verify session exists and belongs to user
    const session = await sessionService.findById(sessionId, userId);
    if (!session) {
      res.status(404).json({ error: 'Session not found' });
      return;
    }

    // Set SSE headers
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    // Create connection before history/status snapshot：避免「广播已发出但尚未注册」的窗口丢事件
    const connectionId = `${sessionId}:${userId}`;
    const heartbeat = setInterval(() => {
      res.write(`data: ${JSON.stringify({ type: 'heartbeat' })}\n\n`);
    }, 30000);

    let subscriber: ReturnType<ReturnType<typeof getRedisClient>['duplicate']> | null = null;
    let cleanedUp = false;
    // SSE terminal:output 100ms 合并窗口（per-connection per-terminalId，保 seq/chunks 原样）。
    const terminalOutputBuffers = new Map<string, {
      batches: Array<{ seq: number; chunks: string[]; droppedBytes?: number }>;
      timer: NodeJS.Timeout | null;
    }>();
    const flushTerminalOutput = (terminalId: string): void => {
      const pending = terminalOutputBuffers.get(terminalId);
      if (!pending) return;
      terminalOutputBuffers.delete(terminalId);
      if (pending.timer) clearTimeout(pending.timer);
      for (const batch of pending.batches) {
        res.write(`data: ${JSON.stringify({
          type: 'terminal:output',
          data: {
            sessionId,
            terminalId,
            seq: batch.seq,
            chunks: batch.chunks,
            ...(batch.droppedBytes ? { droppedBytes: batch.droppedBytes } : {}),
          },
        })}\n\n`);
      }
    };
    const cleanup = (): void => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearInterval(heartbeat);
      for (const pending of terminalOutputBuffers.values()) {
        if (pending.timer) clearTimeout(pending.timer);
      }
      terminalOutputBuffers.clear();
      // 身份校验：同 key 可能已被新连接接管，只有仍指向本 res 时才删除
      if (connections.get(connectionId)?.res === res) {
        connections.delete(connectionId);
      }
      if (subscriber) {
        try {
          void Promise.resolve(subscriber.unsubscribe()).catch(() => undefined);
        } catch {
          // 订阅可能已断开：忽略
        }
        subscriber.quit();
        subscriber = null;
      }
    };

    // 同 key 重连：先回收旧连接的 heartbeat/映射（旧响应仍打开但不再接收广播）
    const previous = connections.get(connectionId);
    if (previous && previous.res !== res) {
      clearInterval(previous.heartbeat);
      connections.delete(connectionId);
      try {
        previous.res.end();
      } catch {
        // 旧连接可能已关闭：忽略
      }
    }

    connections.set(connectionId, {
      res,
      sessionId,
      userId,
      heartbeat,
    });
    // 注册即挂 cleanup：后续任一 await 抛错也不会遗留 heartbeat / connections 条目
    res.on('close', cleanup);

    // 快照与订阅之间的「事件丢失窗口」：先订阅并把窗口期内的事件入缓冲，
    // 待 history→status→subagents 三段快照写出后按到达顺序回放（保持首屏顺序契约）。
    const pendingEvents: Array<{ channel: string; message: string }> = [];
    let subscriberReady = false;

    try {
      // Subscribe 必须先于快照读取：否则「快照写出 → 订阅建立」之间发布的
      // session:message / session:subagent 等事件会永久丢失（首屏后首个增量消息缺失）。
      const redis = getRedisClient();
      subscriber = redis.duplicate();
      await subscriber.subscribe('session:message', 'session:subagent');
      await subscriber.subscribe('session:plan');
      await subscriber.subscribe('session:terminal');
      // 待发队列事件（agent-api → agent-api 回环；全量快照/独立错误事件）
      await subscriber.subscribe('session:queue');
      // 轮次快照与回滚结果（仅 agent-api 发布；created 仅转发已落库信封）
      await subscriber.subscribe('session:checkpoint');
      subscriber.on('message', (channel, message) => {
        if (!subscriberReady) {
          pendingEvents.push({ channel, message });
          return;
        }
        handleMessage(channel, message);
      });

      // 读取快照（history + 最新 session）后再连续写出：两次 write 之间不得有 await，
      // 否则被拆成多个 TCP chunk，客户端首次 read 可能只拿到 history（API 契约/用例依赖）。
      const history = await sessionService.getMessages(sessionId, userId, { limit: 25 });
      const subagents = await sessionService.getSubagents(sessionId, userId);
      // 注册后重新读取一次，快照包含最新 title，覆盖「事件早于订阅」场景
      const latest = (await sessionService.findById(sessionId, userId)) ?? session;
      const statusPayload: Record<string, unknown> = { sessionId, status: latest.status };
      if (typeof latest.title === 'string' && latest.title) statusPayload.title = latest.title;
      if (Array.isArray(latest.modes) && latest.modes.length) statusPayload.modes = latest.modes;
      if (latest.currentModeId) statusPayload.currentModeId = latest.currentModeId;
      if (latest.currentModel) statusPayload.currentModel = latest.currentModel;
      if (Array.isArray(latest.availableModels) && latest.availableModels.length) statusPayload.availableModels = latest.availableModels;
      if (latest.currentModelId) statusPayload.currentModelId = latest.currentModelId;
      if (typeof latest.modelAccessMode === 'string' && latest.modelAccessMode) {
        statusPayload.providerAccessMode = latest.modelAccessMode;
      }

      res.write(`data: ${JSON.stringify({ type: 'history', data: history })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'status', data: statusPayload })}\n\n`);
      // 子会话树初态快照：恒发（空数组 = 无原生子会话，前端据此降级启发式卡片）
      res.write(`data: ${JSON.stringify({ type: 'subagents', data: subagents })}\n\n`);

      // 收口「快照重读与事件广播交错」：若 status 写出后 DB 中 title 已更新，补发一次 title 事件，
      // 保证晚订阅客户端最终拿到最新标题（不依赖前端比较时间）。
      const afterStatus = await sessionService.findById(sessionId, userId);
      const afterTitle = (afterStatus as { title?: unknown } | null)?.title;
      if (typeof afterTitle === 'string' && afterTitle && afterTitle !== statusPayload.title) {
        this.broadcastTitleChanged(sessionId, afterTitle);
      }

      // 快照已写出：回放订阅窗口期内积压的事件，随后进入直通模式。
      subscriberReady = true;
      for (const event of pendingEvents.splice(0)) {
        handleMessage(event.channel, event.message);
      }

      /** 事件分发（快照窗口期先入缓冲，就绪后直通） */
      function handleMessage(channel: string, message: string): void {
        try {
          if (channel === 'session:message') {
            const data = JSON.parse(message) as { sessionId: string; message: Record<string, unknown> };
            if (data.sessionId === sessionId) {
              res.write(`data: ${JSON.stringify({ type: 'message', data: data.message })}\n\n`);
            }
          } else if (channel === 'session:subagent') {
            const data = JSON.parse(message) as { sessionId: string; subagent: Record<string, unknown> };
            if (data.sessionId === sessionId) {
              res.write(`data: ${JSON.stringify({ type: 'subagent', data: data.subagent })}\n\n`);
            }
          } else if (channel === 'session:plan') {
            const data = JSON.parse(message) as {
              type?: string;
              sessionId?: string;
              plan?: Record<string, unknown>;
              planId?: string;
            };
            if (data.sessionId !== sessionId) return;
            if (data.type === 'plan:upsert' && data.plan) {
              res.write(
                `data: ${JSON.stringify({ type: 'plan:changed', data: { sessionId, plan: data.plan } })}\n\n`,
              );
            } else if (data.type === 'plan:remove' && typeof data.planId === 'string') {
              res.write(
                `data: ${JSON.stringify({ type: 'plan:removed', data: { sessionId, planId: data.planId } })}\n\n`,
              );
            }
          } else if (channel === 'session:terminal') {
            const data = JSON.parse(message) as {
              sessionId?: string;
              type?: string;
              terminalId?: string;
              terminal?: Record<string, unknown>;
              seq?: number;
              chunks?: string[];
              droppedBytes?: number;
            };
            if (data.sessionId !== sessionId) return;
            if (data.type === 'update' && data.terminal) {
              // 首连不推历史 update；仅订阅建立后的新事件（历史走 sessionTerminals 查询）。
              res.write(`data: ${JSON.stringify({ type: 'terminal:update', data: { sessionId, terminal: data.terminal } })}\n\n`);
              return;
            }
            if (data.type === 'output' && typeof data.terminalId === 'string') {
              const terminalId = data.terminalId;
              let pending = terminalOutputBuffers.get(terminalId);
              if (!pending) {
                pending = { batches: [], timer: null };
                terminalOutputBuffers.set(terminalId, pending);
              }
              pending.batches.push({
                seq: Number(data.seq ?? 0),
                chunks: Array.isArray(data.chunks) ? data.chunks : [],
                ...(typeof data.droppedBytes === 'number' && data.droppedBytes > 0
                  ? { droppedBytes: data.droppedBytes }
                  : {}),
              });
              if (!pending.timer) {
                pending.timer = setTimeout(() => flushTerminalOutput(terminalId), 100);
                pending.timer.unref?.();
              }
            }
            // cancel-result 与 update 同语义：controller-api 已同步发布 update，无需重复下发。
          } else if (channel === 'session:queue') {
            const data = JSON.parse(message) as {
              sessionId?: string;
              event?: string;
              queuedPrompts?: Array<Record<string, unknown>>;
              error?: { queuedPromptId?: string | null; kind?: string; message?: string };
            };
            if (data.sessionId !== sessionId) return;
            if (data.event === 'changed') {
              // 全量快照语义：前端整体覆盖本地队列（摘要投影，无 base64 data）
              res.write(`data: ${JSON.stringify({
                type: 'queue:changed',
                data: { sessionId, queuedPrompts: Array.isArray(data.queuedPrompts) ? data.queuedPrompts : [] },
              })}\n\n`);
            } else if (data.event === 'error' && data.error) {
              res.write(`data: ${JSON.stringify({
                type: 'queue:error',
                data: {
                  sessionId,
                  queuedPromptId: data.error.queuedPromptId ?? null,
                  kind: data.error.kind,
                  message: data.error.message ?? '',
                },
              })}\n\n`);
            }
          } else if (channel === 'session:checkpoint') {
            const data = JSON.parse(message) as {
              sessionId?: string;
              event?: string;
              checkpoint?: Record<string, unknown>;
              preRevertCheckpointId?: string | null;
              revertedMessageIds?: string[];
              error?: string;
            };
            if (data.sessionId !== sessionId) return;
            if (data.event === 'created') {
              // 仅转发含 checkpoint.id 的已落库信封；原始 ingest 事件不透传前端
              if (!data.checkpoint || !data.checkpoint.id) return;
              res.write(`data: ${JSON.stringify({
                type: 'checkpoint:changed',
                data: { sessionId, event: 'created', checkpoint: data.checkpoint },
              })}\n\n`);
              return;
            }
            if (data.event === 'reverted') {
              res.write(`data: ${JSON.stringify({
                type: 'checkpoint:changed',
                data: {
                  sessionId,
                  event: 'reverted',
                  preRevertCheckpointId: data.preRevertCheckpointId ?? null,
                  revertedMessageIds: Array.isArray(data.revertedMessageIds) ? data.revertedMessageIds : [],
                },
              })}\n\n`);
              return;
            }
            if (data.event === 'undone') {
              res.write(`data: ${JSON.stringify({
                type: 'checkpoint:changed',
                data: {
                  sessionId,
                  event: 'undone',
                  preRevertCheckpointId: data.preRevertCheckpointId ?? null,
                },
              })}\n\n`);
              return;
            }
            if (data.event === 'rebuild-failed') {
              res.write(`data: ${JSON.stringify({
                type: 'checkpoint:changed',
                data: {
                  sessionId,
                  event: 'rebuild-failed',
                  preRevertCheckpointId: data.preRevertCheckpointId ?? null,
                  error: data.error ?? '',
                },
              })}\n\n`);
            }
          }
        } catch {
          // ignore parse errors
        }
      }

      // Ensure global status subscriber is running
      this.ensureGlobalStatusSubscriber();
    } catch (err) {
      cleanup();
      throw err;
    }
  }

  /**
   * 用户级 SSE 连接（main layout 全局订阅）：不依赖任何会话存在。
   * 建立后立即推 `ready`，每 30s 心跳保活；连接关闭时清理。
   */
  addUserConnection(userId: string, res: Response): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    res.write(`data: ${JSON.stringify({ type: 'ready' })}\n\n`);

    const connection: UserSSEConnection = {
      res,
      userId,
      heartbeat: setInterval(() => {
        res.write(`data: ${JSON.stringify({ type: 'heartbeat' })}\n\n`);
        // 心跳续约 SSE 活跃键（多副本抑制判定输入）
        void presenceService.renewSse(userId);
      }, 30000),
    };

    let set = userConnections.get(userId);
    if (!set) {
      set = new Set();
      userConnections.set(userId, set);
    }
    set.add(connection);
    void presenceService.markSseActive(userId);

    res.on('close', () => {
      clearInterval(connection.heartbeat);
      const current = userConnections.get(userId);
      if (!current) return;
      current.delete(connection);
      if (current.size === 0) {
        userConnections.delete(userId);
        void presenceService.clearSse(userId);
      }
    });
  }

  private ensureGlobalStatusSubscriber(): void {
    if (globalStatusSubscriber) return;

    const redis = getRedisClient();
    globalStatusSubscriber = redis.duplicate();
    globalStatusSubscriber.subscribe('session:status');
    globalStatusSubscriber.on('message', (_channel, message) => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(message) as Record<string, unknown>;
      } catch {
        return;
      }
      // session:status 为状态迁移（非 session:message 高频流）：开一个 handle span；
      // session:message 的 SSE 扇出不逐条开 span（F11/D8）。
      const parent = extractTraceparent(parsed._meta);
      void withSpan(
        'session:status handle',
        {
          'messaging.destination.name': 'session:status',
          sessionId: String((parsed as { sessionId?: unknown }).sessionId ?? ''),
          status: String((parsed as { status?: unknown }).status ?? ''),
        },
        () => {
          const { sessionId, status, error } = parsed as { sessionId: string; status: string; error?: string };
          if (status) {
            const extra: Record<string, unknown> = {};
            if (Array.isArray(parsed.modes) && parsed.modes.length) extra.modes = parsed.modes;
            if (parsed.currentModeId) extra.currentModeId = parsed.currentModeId;
            if (parsed.currentModel) extra.currentModel = parsed.currentModel;
            if (Array.isArray(parsed.availableModels) && parsed.availableModels.length) extra.availableModels = parsed.availableModels;
            if (parsed.currentModelId) extra.currentModelId = parsed.currentModelId;
            if (Array.isArray(parsed.configOptions) && parsed.configOptions.length) extra.configOptions = parsed.configOptions;
            if (parsed.initialConfigError) extra.initialConfigError = parsed.initialConfigError;
            if (typeof parsed.title === 'string' && parsed.title) extra.title = parsed.title;
            if (parsed.configOptionError) extra.configOptionError = parsed.configOptionError;
            if (typeof parsed.requiresAction === 'boolean') extra.requiresAction = parsed.requiresAction;
            if (typeof parsed.providerAccessMode === 'string' && parsed.providerAccessMode) extra.providerAccessMode = parsed.providerAccessMode;
            if (typeof parsed.protocolMode === 'string' && parsed.protocolMode) extra.protocolMode = parsed.protocolMode;
            if ('cliAttention' in parsed) extra.cliAttention = parsed.cliAttention;
            if (typeof parsed.cliAttentionEdge === 'string' && parsed.cliAttentionEdge) extra.cliAttentionEdge = parsed.cliAttentionEdge;
            if (typeof parsed.promptStarted === 'boolean') extra.promptStarted = parsed.promptStarted;
            if (typeof parsed.promptCompleted === 'boolean') extra.promptCompleted = parsed.promptCompleted;
            this.dispatchStatus(sessionId, status, error, extra);
          }
          this.broadcastModeChanged(sessionId, parsed);
          this.broadcastModelChanged(sessionId, parsed);
          if (typeof parsed.title === 'string' && parsed.title) {
            this.broadcastTitleChanged(sessionId, parsed.title);
          }
          if (parsed.configOptionError && typeof parsed.configOptionError === 'object') {
            const configOptionError = parsed.configOptionError as { configId?: unknown; error?: unknown };
            if (typeof configOptionError.configId === 'string') {
              this.broadcastSessionError(sessionId, {
                configId: configOptionError.configId,
                error: typeof configOptionError.error === 'string' ? configOptionError.error : '',
              });
            }
          }
          if (parsed.protocolVersionMismatch) {
            const mismatch = parsed.protocolVersionMismatch as { expectedVersion?: number; agentVersion?: number };
            if (typeof mismatch.expectedVersion === 'number' && typeof mismatch.agentVersion === 'number') {
              this.broadcastProtocolVersionMismatch(sessionId, mismatch.expectedVersion, mismatch.agentVersion);
            }
          }
        },
        { parent },
      );
    });
  }

  private dispatchStatus(sessionId: string, status: string, error?: string, extra?: Record<string, unknown>): void {
    if (status === 'removed') {
      this.removeConnections(sessionId);
      return;
    }
    this.broadcastStatus(sessionId, status, error, extra);
  }

  broadcastMessage(sessionId: string, message: Record<string, unknown>): void {
    const data = JSON.stringify({ type: 'message', data: message });
    for (const [key, connection] of connections) {
      if (connection.sessionId === sessionId) {
        connection.res.write(`data: ${data}\n\n`);
      }
    }
  }

  /** 子会话节点快照增量 upsert（SSE `subagent`） */
  broadcastStatus(sessionId: string, status: string, error?: string, extra?: Record<string, unknown>): void {
    const payload: Record<string, unknown> = { sessionId, status };
    if (error) payload.error = error;
    if (extra) {
      if (Array.isArray(extra.modes) && extra.modes.length) payload.modes = extra.modes;
      if (extra.currentModeId) payload.currentModeId = extra.currentModeId;
      if (extra.currentModel) payload.currentModel = extra.currentModel;
      if (Array.isArray(extra.availableModels) && extra.availableModels.length) payload.availableModels = extra.availableModels;
      if (extra.currentModelId) payload.currentModelId = extra.currentModelId;
      if (Array.isArray(extra.configOptions) && extra.configOptions.length) payload.configOptions = extra.configOptions;
      if (extra.initialConfigError) payload.initialConfigError = extra.initialConfigError;
      if (typeof extra.title === 'string' && extra.title) payload.title = extra.title;
      if (extra.configOptionError) payload.configOptionError = extra.configOptionError;
      if (typeof extra.requiresAction === 'boolean') payload.requiresAction = extra.requiresAction;
      if (typeof extra.providerAccessMode === 'string' && extra.providerAccessMode) payload.providerAccessMode = extra.providerAccessMode;
      if (typeof extra.protocolMode === 'string' && extra.protocolMode) payload.protocolMode = extra.protocolMode;
      if ('cliAttention' in extra) payload.cliAttention = extra.cliAttention;
      if (typeof extra.cliAttentionEdge === 'string' && extra.cliAttentionEdge) payload.cliAttentionEdge = extra.cliAttentionEdge;
      if (typeof extra.promptStarted === 'boolean') payload.promptStarted = extra.promptStarted;
      if (typeof extra.promptCompleted === 'boolean') payload.promptCompleted = extra.promptCompleted;
    }
    const data = JSON.stringify({ type: 'status', data: payload });
    for (const [key, connection] of connections) {
      if (connection.sessionId === sessionId) {
        connection.res.write(`data: ${data}\n\n`);
      }
    }
  }

  broadcastModeChanged(sessionId: string, payload: Record<string, unknown>): void {
    if (!payload.currentModeId) return;
    const data = JSON.stringify({ type: 'mode:changed', data: { sessionId, modeId: payload.currentModeId } });
    for (const [key, connection] of connections) {
      if (connection.sessionId === sessionId) {
        connection.res.write(`data: ${data}\n\n`);
      }
    }
  }

  broadcastModelChanged(sessionId: string, payload: Record<string, unknown>): void {
    if (!payload.currentModelId) return;
    const data = JSON.stringify({ type: 'model:changed', data: { sessionId, modelId: payload.currentModelId } });
    for (const [key, connection] of connections) {
      if (connection.sessionId === sessionId) {
        connection.res.write(`data: ${data}\n\n`);
      }
    }
  }

  broadcastAuthRequired(sessionId: string, authMethods: Array<Record<string, unknown>>): void {
    const data = JSON.stringify({ type: 'auth:required', data: { sessionId, authMethods } });
    for (const [key, connection] of connections) {
      if (connection.sessionId === sessionId) {
        connection.res.write(`data: ${data}\n\n`);
      }
    }
  }

  /** 实时 session_info_update → 会话标题变更（顶栏/列表实时刷新，不进入消息流）。 */
  broadcastTitleChanged(sessionId: string, title: string): void {
    const data = JSON.stringify({ type: 'title:changed', data: { sessionId, title } });
    for (const [key, connection] of connections) {
      if (connection.sessionId === sessionId) {
        connection.res.write(`data: ${data}\n\n`);
      }
    }
  }

  broadcastAuthChanged(sessionId: string, authRequired: boolean, error?: string): void {
    const payload: Record<string, unknown> = { sessionId, authRequired };
    if (error) payload.error = error;
    const data = JSON.stringify({ type: 'auth:changed', data: payload });
    for (const [key, connection] of connections) {
      if (connection.sessionId === sessionId) {
        connection.res.write(`data: ${data}\n\n`);
      }
    }
  }

  /** 配置项设置失败（acp:set-config-option:result 失败/超时）：携带 configId 与文案。 */
  broadcastSessionError(sessionId: string, detail: { configId: string; error: string }): void {
    const data = JSON.stringify({
      type: 'session_error',
      data: { sessionId, configId: detail.configId, error: detail.error },
    });
    for (const [key, connection] of connections) {
      if (connection.sessionId === sessionId) {
        connection.res.write(`data: ${data}\n\n`);
      }
    }
  }

  broadcastProtocolVersionMismatch(sessionId: string, expectedVersion: number, agentVersion: number): void {
    const data = JSON.stringify({
      type: 'protocol-version-mismatch',
      data: { sessionId, expectedVersion, agentVersion },
    });
    for (const [key, connection] of connections) {
      if (connection.sessionId === sessionId) {
        connection.res.write(`data: ${data}\n\n`);
      }
    }
  }

  removeConnections(sessionId: string): void {
    for (const [key, connection] of connections) {
      if (connection.sessionId === sessionId) {
        clearInterval(connection.heartbeat);
        // Notify client before closing
        connection.res.write(`data: ${JSON.stringify({ type: 'status', data: { sessionId, status: 'removed' } })}\n\n`);
        connection.res.end();
        connections.delete(key);
      }
    }
  }

  pushToUser(userId: string, data: Record<string, unknown>): void {
    const message = JSON.stringify(data);
    for (const [key, connection] of connections) {
      if (connection.userId === userId) {
        connection.res.write(`data: ${message}\n\n`);
      }
    }
    // 同一条用户事件同时下发用户级 SSE（未打开会话页时也能即时收到）
    const userSet = userConnections.get(userId);
    if (userSet) {
      for (const connection of userSet) {
        connection.res.write(`data: ${message}\n\n`);
      }
    }
  }
}

export const sessionSSEService = new SessionSSEService();