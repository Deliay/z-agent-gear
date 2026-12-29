import crypto from 'node:crypto';
import type { Redis } from 'ioredis';
import { getRedisClient } from '../../middleware/redis.js';
import { config } from '../../config/index.js';
import { ImAppConnection, type ImPlatform } from '../../models/im-app-connection.js';
import { ImUserBinding } from '../../models/im-user-binding.js';
import { decrypt } from '../crypto.js';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  imLeaseService,
  connectionLeaseKey,
  wechatLeaseKey,
  IM_LEASE_RENEW_INTERVAL_MS,
  ImLeaseService,
} from './im-lease-service.js';
import { imHealthService } from './im-health-service.js';
import { imInboundService } from './im-inbound-service.js';
import { normalizeImInboundEvent } from './im-event-normalizer.js';
import { imActionService } from './im-action-service.js';
import {
  decryptConnectionCredentials,
} from './im-app-connection-service.js';
import type { GatewayHandle } from './gateways/im-ws-gateway.js';
import { SlackSocketGateway } from './gateways/slack-socket-gateway.js';
import { FeishuLongConnectionGateway } from './gateways/feishu-long-connection-gateway.js';
import { QqWsGateway } from './gateways/qq-ws-gateway.js';
import { WecomWsGateway } from './gateways/wecom-ws-gateway.js';
import { WechatIlinkPoller } from './gateways/wechat-ilink-poller.js';

const log = rootLogger.child({ component: 'im-gateway' });

interface ConnectionRuntime {
  connectionId: string;
  platform: ImPlatform;
  token: string;
  leaseKey: string;
  handle: GatewayHandle;
  renewTimer: NodeJS.Timeout | null;
  revision: string;
}

interface WechatRuntime {
  bindingId: string;
  connectionId: string;
  token: string;
  leaseKey: string;
  poller: WechatIlinkPoller;
  renewTimer: NodeJS.Timeout | null;
  revision: string;
}

export interface ImGatewaySupervisorDeps {
  redis?: () => Redis;
  lease?: ImLeaseService;
  reconcileIntervalMs?: number;
}

function connectionGatewayMode(platform: ImPlatform, mode: string): boolean {
  return (
    (platform === 'SLACK' && mode === 'SOCKET_MODE') ||
    (platform === 'FEISHU' && mode === 'LONG_CONNECTION') ||
    (platform === 'QQ' && mode === 'WEBSOCKET') ||
    (platform === 'WECOM' && mode === 'WECOM_WS')
  );
}

function connectionRevision(connection: Record<string, unknown>): string {
  const material = JSON.stringify({
    platform: connection.platform,
    mode: connection.mode,
    enabled: connection.enabled,
    publicConfig: connection.publicConfig ?? {},
    credentialsEncrypted: connection.credentialsEncrypted ?? null,
    credentialsUpdatedAt:
      connection.credentialsUpdatedAt instanceof Date
        ? connection.credentialsUpdatedAt.toISOString()
        : (connection.credentialsUpdatedAt ?? null),
  });
  return crypto.createHash('sha256').update(material).digest('hex');
}

function wechatBindingRevision(binding: Record<string, unknown>, connection: Record<string, unknown>): string {
  const material = JSON.stringify({
    externalUserId: binding.externalUserId,
    wechatCredentialEncrypted: binding.wechatCredentialEncrypted ?? null,
    wechatCredentialUpdatedAt:
      binding.wechatCredentialUpdatedAt instanceof Date
        ? binding.wechatCredentialUpdatedAt.toISOString()
        : (binding.wechatCredentialUpdatedAt ?? null),
    connection: connectionRevision(connection),
  });
  return crypto.createHash('sha256').update(material).digest('hex');
}

function decryptWechatBindingCred(encrypted: unknown): Record<string, string> {
  if (!encrypted || typeof encrypted !== 'object') return {};
  try {
    const parsed = JSON.parse(decrypt(encrypted as never)) as Record<string, unknown>;
    const result: Record<string, string> = {};
    if (typeof parsed.bot_token === 'string') result.botToken = parsed.bot_token;
    if (typeof parsed.botToken === 'string') result.botToken = parsed.botToken;
    return result;
  } catch {
    return {};
  }
}

export class ImGatewaySupervisor {
  readonly instanceToken = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  private readonly lease: ImLeaseService;
  private readonly reconcileIntervalMs: number;
  private readonly connections = new Map<string, ConnectionRuntime>();
  private readonly wechat = new Map<string, WechatRuntime>();
  private started = false;
  private timer: NodeJS.Timeout | null = null;
  private reconciling = false;

  constructor(deps: ImGatewaySupervisorDeps = {}) {
    this.lease = deps.lease ?? imLeaseService;
    this.reconcileIntervalMs = deps.reconcileIntervalMs ?? 5_000;
    if (deps.redis && !deps.lease) {
      this.lease = new ImLeaseService(deps.redis);
    }
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    await this.reconcile().catch((err) => log.warn({ err }, 'im gateway initial reconcile failed'));
    this.timer = setInterval(() => {
      void this.reconcile().catch((err) => log.warn({ err }, 'im gateway reconcile failed'));
    }, this.reconcileIntervalMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    this.started = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.stopAll();
  }

  async reconcile(): Promise<void> {
    if (this.reconciling) return;
    this.reconciling = true;
    try {
      const connections = await ImAppConnection.find({
        deletedAt: null,
        enabled: true,
        mode: { $in: ['SOCKET_MODE', 'LONG_CONNECTION', 'WEBSOCKET', 'WECOM_WS'] },
      }).lean();
      const eligibleIds = new Set(connections.map((c) => String(c._id)));

      const connectionById = new Map(
        connections.map((c) => [String(c._id), c as unknown as Record<string, unknown>]),
      );
      for (const [id, runtime] of [...this.connections.entries()]) {
        const current = connectionById.get(id);
        if (!eligibleIds.has(id) || !current) {
          await this.stopConnection(id);
        } else if (connectionRevision(current) !== runtime.revision) {
          // 凭据/模式/publicConfig 版本变化：立即停止并释放租约，随后用新版本重新竞选/启动
          log.info({ connectionId: id, platform: runtime.platform }, 'im gateway runtime revision changed; restarting');
          await this.stopConnection(id);
        } else {
          const renewed = await this.lease.renew(runtime.leaseKey, runtime.token);
          if (!renewed) {
            log.info({ connectionId: id, platform: runtime.platform }, 'im gateway lease lost; stopping connection');
            await this.stopConnection(id);
          }
        }
      }

      for (const connection of connections) {
        const id = String(connection._id);
        if (this.connections.has(id)) continue;
        const platform = connection.platform as ImPlatform;
        if (!connectionGatewayMode(platform, String(connection.mode))) continue;
        const token = `${this.instanceToken}:${id}`;
        const leaseKey = connectionLeaseKey(id);
        const acquired = await this.lease.acquire(leaseKey, token);
        if (!acquired) continue;
        try {
          await this.startConnectionGateway(connection as unknown as Record<string, unknown>, token, leaseKey);
        } catch (err) {
          log.warn({ err, connectionId: id, platform }, 'im gateway start failed');
          await this.lease.release(leaseKey, token);
          await imHealthService.set(id, { status: 'ERROR', lastErrorCode: 'IM_GATEWAY_OPEN_FAILED' });
        }
      }

      await this.reconcileWechat(eligibleIds);
    } finally {
      this.reconciling = false;
    }
  }

  private async startConnectionGateway(
    connection: Record<string, unknown>,
    token: string,
    leaseKey: string,
  ): Promise<void> {
    const id = String(connection._id);
    const platform = connection.platform as ImPlatform;
    const credentials = decryptConnectionCredentials(connection as never);
    const slackMessageText = (message: string, deepLink?: string | null) =>
      deepLink ? `${message}\n${deepLink}` : message;
    const handleEnvelope = async (
      frame: Record<string, unknown>,
    ): Promise<Record<string, unknown> | undefined> => {
      const payload = (frame.payload as Record<string, unknown>) ?? frame;
      const events = normalizeImInboundEvent({ platform, connectionId: id, payload });
      if (platform === 'SLACK') {
        const actionEvent = events.find((event) => event.eventKind === 'ACTION_CALLBACK');
        if (actionEvent) {
          // Socket Mode interactive envelope：同步执行 ActionService 并在 ACK payload 中返回原卡片更新/toast
          const result = await imActionService.executeFromActionPayload(
            actionEvent as unknown as Record<string, unknown>,
            connection,
          );
          await imInboundService
            .recordActionCallback(connection as never, actionEvent, result.result)
            .catch(() => undefined);
          const text = slackMessageText(result.message, result.deepLink);
          const blocks =
            (result.updatedCard?.blocks as unknown[] | undefined) ??
            [{ type: 'section', text: { type: 'mrkdwn', text } }];
          return {
            payload: {
              replace_original: true,
              text,
              blocks,
            },
          };
        }
      }
      for (const event of events) {
        if (event.eventKind === 'CHALLENGE') continue;
        // 不吞 accept 失败：持久化/sidecar 失败向上抛出，长连接不 ACK 并触发重连重投
        await imInboundService.accept(connection as never, event);
      }
      return undefined;
    };
    const handlers = {
      onConnected: () => {
        void imHealthService.set(id, { status: 'CONNECTED', lastEventAt: new Date().toISOString() });
      },
      onDisconnected: (errorCode?: string) => {
        void imHealthService.set(id, { status: 'DISCONNECTED', lastErrorCode: errorCode ?? null });
      },
      onEnvelope: handleEnvelope,
    };
    let handle: GatewayHandle;
    const voidHandlers = {
      ...handlers,
      onEnvelope: async (frame: Record<string, unknown>) => {
        await handleEnvelope(frame);
      },
    };
    if (platform === 'SLACK') {
      const gateway = new SlackSocketGateway(connection as never, credentials, handlers);
      handle = await gateway.start();
    } else if (platform === 'FEISHU') {
      const gateway = new FeishuLongConnectionGateway(connection as never, credentials, voidHandlers);
      handle = await gateway.start();
    } else if (platform === 'QQ') {
      const gateway = new QqWsGateway(connection as never, credentials, voidHandlers);
      handle = await gateway.start();
    } else {
      const gateway = new WecomWsGateway(connection as never, credentials, voidHandlers);
      handle = await gateway.start();
    }

    const runtime: ConnectionRuntime = {
      connectionId: id,
      platform,
      token,
      leaseKey,
      handle,
      renewTimer: null,
      revision: connectionRevision(connection),
    };
    runtime.renewTimer = setInterval(() => {
      void this.lease.renew(leaseKey, token).then((ok) => {
        if (!ok) void this.stopConnection(id);
      });
    }, IM_LEASE_RENEW_INTERVAL_MS);
    runtime.renewTimer.unref?.();
    this.connections.set(id, runtime);
    await imHealthService.set(id, { status: 'CONNECTING' });
  }

  private async reconcileWechat(eligibleConnectionIds: Set<string>): Promise<void> {
    const connections = await ImAppConnection.find({
      platform: 'WECHAT',
      deletedAt: null,
      enabled: true,
    }).lean();
    const enabledIds = new Set(connections.map((c) => String(c._id)));
    const bindings = await ImUserBinding.find({
      platform: 'WECHAT',
      status: 'ACTIVE',
      wechatCredentialEncrypted: { $ne: null },
    }).lean();

    const eligibleBindings = bindings.filter((b) => {
      const connectionId = String(b.appConnectionId);
      return enabledIds.has(connectionId) || eligibleConnectionIds.has(connectionId);
    });
    const eligibleBindingIds = new Set(eligibleBindings.map((b) => String(b._id)));

    const bindingById = new Map(
      eligibleBindings.map((b) => [String(b._id), b as unknown as Record<string, unknown>]),
    );
    const connectionById = new Map(
      connections.map((c) => [String(c._id), c as unknown as Record<string, unknown>]),
    );
    for (const [bindingId, runtime] of [...this.wechat.entries()]) {
      const bindingNow = bindingById.get(bindingId);
      const connectionNow = bindingNow
        ? connectionById.get(String(bindingNow.appConnectionId))
        : undefined;
      if (!eligibleBindingIds.has(bindingId) || !bindingNow || !connectionNow) {
        await this.stopWechatBinding(bindingId);
        continue;
      }
      if (wechatBindingRevision(bindingNow, connectionNow) !== runtime.revision) {
        // 同用户重扫/凭据轮换/连接配置变化：停止旧 poller 并释放租约，再用最新 botToken 重启
        log.info({ bindingId, connectionId: runtime.connectionId }, 'im wechat binding credential revision changed; restarting');
        await this.stopWechatBinding(bindingId);
        continue;
      }
      const renewed = await this.lease.renew(runtime.leaseKey, runtime.token);
      if (!renewed) {
        log.info({ bindingId }, 'im wechat lease lost; stopping poller');
        await this.stopWechatBinding(bindingId, false);
      }
    }

    for (const binding of eligibleBindings) {
      const bindingId = String(binding._id);
      if (this.wechat.has(bindingId)) continue;
      if (this.wechat.size >= config.imWechatMaxActivePollers) break;
      const connection = connections.find((c) => String(c._id) === String(binding.appConnectionId));
      if (!connection) continue;
      const token = `${this.instanceToken}:wechat:${bindingId}`;
      const leaseKey = wechatLeaseKey(bindingId);
      const acquired = await this.lease.acquire(leaseKey, token);
      if (!acquired) continue;
      const credentials = decryptWechatBindingCred(binding.wechatCredentialEncrypted);
      const poller = new WechatIlinkPoller(connection as never, credentials, {
        getCursor: async () => {
          const fresh = await ImUserBinding.findById(bindingId).select('wechatCursor').lean();
          return (fresh as { wechatCursor?: string | null } | null)?.wechatCursor ?? null;
        },
        saveCursor: async (cursor) => {
          await ImUserBinding.updateOne(
            { _id: bindingId },
            { $set: { wechatCursor: cursor } },
          ).catch(() => undefined);
        },
        onMessages: async (messages) => {
          // 任一条入箱失败即抛出：pollers 不推进 wechatCursor，避免跳过游标区间消息
          for (const msg of messages) {
            const events = normalizeImInboundEvent({
              platform: 'WECHAT',
              connectionId: String(connection._id),
              payload: msg,
            });
            for (const event of events) {
              await imInboundService.accept(connection as never, event, {
                imUserBindingId: bindingId,
                contextToken: event.contextToken ?? null,
              });
            }
          }
        },
        onConnected: () => {
          void imHealthService.setWechatBinding(bindingId, { status: 'CONNECTED' });
        },
        onDisconnected: (errorCode) => {
          void imHealthService.setWechatBinding(bindingId, {
            status: 'DISCONNECTED',
            lastErrorCode: errorCode ?? null,
          });
        },
      });
      poller.start();
      const runtime: WechatRuntime = {
        bindingId,
        connectionId: String(connection._id),
        token,
        leaseKey,
        poller,
        renewTimer: null,
        revision: wechatBindingRevision(
          binding as unknown as Record<string, unknown>,
          connection as unknown as Record<string, unknown>,
        ),
      };
      runtime.renewTimer = setInterval(() => {
        void this.lease.renew(leaseKey, token).then((ok) => {
          if (!ok) void this.stopWechatBinding(bindingId, false);
        });
      }, IM_LEASE_RENEW_INTERVAL_MS);
      runtime.renewTimer.unref?.();
      this.wechat.set(bindingId, runtime);
    }
  }

  async stopConnection(connectionId: string): Promise<void> {
    const runtime = this.connections.get(connectionId);
    if (!runtime) return;
    this.connections.delete(connectionId);
    if (runtime.renewTimer) clearInterval(runtime.renewTimer);
    try {
      await runtime.handle.stop();
    } catch {
      // ignore
    }
    await this.lease.release(runtime.leaseKey, runtime.token);
  }

  async stopWechatBinding(bindingId: string, releaseLease = true): Promise<void> {
    const runtime = this.wechat.get(bindingId);
    if (!runtime) {
      // 无本地 runtime（可能由其它副本持有）：禁止无条件 DEL 他人租约，等待 TTL 自然过期
      await imHealthService.clearWechatBinding(bindingId);
      return;
    }
    this.wechat.delete(bindingId);
    if (runtime.renewTimer) clearInterval(runtime.renewTimer);
    await runtime.poller.stop().catch(() => undefined);
    if (releaseLease) await this.lease.release(runtime.leaseKey, runtime.token);
    await imHealthService.clearWechatBinding(bindingId);
  }

  async stopWechatBindingsForConnection(connectionId: string): Promise<void> {
    for (const [bindingId, runtime] of [...this.wechat.entries()]) {
      if (runtime.connectionId === connectionId) {
        await this.stopWechatBinding(bindingId);
      }
    }
  }

  async startWechatBinding(bindingId: string): Promise<void> {
    await this.reconcile();
  }

  async stopAll(): Promise<void> {
    for (const id of [...this.connections.keys()]) await this.stopConnection(id);
    for (const id of [...this.wechat.keys()]) await this.stopWechatBinding(id);
  }

  /** 仅测试/诊断：当前持有的连接与微信绑定租约数。 */
  heldLeases(): { connections: string[]; wechat: string[] } {
    return {
      connections: [...this.connections.keys()],
      wechat: [...this.wechat.keys()],
    };
  }
}

export const imGatewaySupervisor = new ImGatewaySupervisor();
