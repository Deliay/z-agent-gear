import { WebhookEndpoint } from '../../models/webhook-endpoint.js';
import type { WebhookScope } from '../../models/webhook-endpoint.js';
import mongoose from 'mongoose';
import { config } from '../../config/index.js';
import { NOTIFICATION_CATEGORIES } from '../../models/notification-preferences.js';
import type { NotificationCategory } from '../../models/notification-preferences.js';
import { assertWorkspaceWritable, getWorkspaceContext, userOwnedFilter } from '../workspace-context.js';
import { encrypt } from '../crypto.js';
import { logger as rootLogger } from '../../observability/logger.js';
import {
  badUserInput,
  webhookEndpointNotFound,
  webhookUrlForbidden,
  webhookWriteForbidden,
} from './errors.js';
import { assertSafeWebhookUrl, isWebhookUrlForbiddenError } from './webhook-security.js';
import { webhookChannelAdapter } from './webhook-adapter.js';
import type { NotificationEventEnvelope } from './types.js';

const log = rootLogger.child({ component: 'notification-webhook' });

const SECRET_MIN_LENGTH = 6;
const SECRET_MAX_LENGTH = 128;

export interface WebhookEndpointView {
  id: string;
  scope: WebhookScope;
  name: string;
  url: string;
  eventCategories: NotificationCategory[];
  enabled: boolean;
  createdAt: string;
  lastDeliveryAt: string | null;
  lastDeliveryStatus: string | null;
  secretSet: boolean;
}

export interface WebhookTestResultView {
  success: boolean;
  statusCode: number | null;
  error: string | null;
  durationMs: number;
}

export interface CreateWebhookEndpointInput {
  scope: WebhookScope;
  name: string;
  url: string;
  secret: string;
  eventCategories: NotificationCategory[];
}

export interface UpdateWebhookEndpointInput {
  name?: string | null;
  url?: string | null;
  secret?: string | null;
  eventCategories?: NotificationCategory[] | null;
  enabled?: boolean | null;
}

function toIso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function mapEndpoint(doc: Record<string, unknown>): WebhookEndpointView {
  return {
    id: String(doc._id),
    scope: doc.scope as WebhookScope,
    name: String(doc.name ?? ''),
    url: String(doc.url ?? ''),
    eventCategories: Array.isArray(doc.eventCategories)
      ? (doc.eventCategories as NotificationCategory[])
      : [],
    enabled: doc.enabled !== false,
    createdAt: toIso(doc.createdAt) ?? new Date(0).toISOString(),
    lastDeliveryAt: toIso(doc.lastDeliveryAt),
    lastDeliveryStatus: typeof doc.lastDeliveryStatus === 'string' ? doc.lastDeliveryStatus : null,
    secretSet: Boolean(doc.secretEncrypted),
  };
}

function validateCategories(categories: NotificationCategory[] | null | undefined): NotificationCategory[] {
  if (!Array.isArray(categories) || categories.length === 0) {
    throw badUserInput('eventCategories must not be empty');
  }
  const seen = new Set<string>();
  for (const category of categories) {
    if (!(NOTIFICATION_CATEGORIES as readonly string[]).includes(category)) {
      throw badUserInput('eventCategories contains an unknown notification category');
    }
    seen.add(category);
  }
  return NOTIFICATION_CATEGORIES.filter((category) => seen.has(category));
}

function validateSecret(secret: string | null | undefined): string {
  if (typeof secret !== 'string' || secret.length < SECRET_MIN_LENGTH || secret.length > SECRET_MAX_LENGTH) {
    throw badUserInput(`secret must be between ${SECRET_MIN_LENGTH} and ${SECRET_MAX_LENGTH} characters`);
  }
  return secret;
}

async function validateUrl(url: string): Promise<string> {
  try {
    await assertSafeWebhookUrl(url);
    return url;
  } catch (err) {
    if (isWebhookUrlForbiddenError(err)) throw webhookUrlForbidden();
    throw err;
  }
}

function assertWritableContext(): void {
  try {
    assertWorkspaceWritable(getWorkspaceContext());
  } catch {
    throw webhookWriteForbidden();
  }
}

/**
 * 通用 Webhook 服务（用户级 / 工作区级）。
 *
 * 可见性：`scope=USER` 按 `userOwnedFilter(userId)`；`scope=WORKSPACE` 按当前工作区可见集
 * （无工作区上下文视为不可见）。不命中统一 `WEBHOOK_ENDPOINT_NOT_FOUND`（不泄露存在性）。
 */
export class WebhookEndpointService {
  private resolveTenantId(userId: string): string {
    return getWorkspaceContext()?.tenantId ?? userId;
  }

  async list(userId: string): Promise<WebhookEndpointView[]> {
    const userScoped = await WebhookEndpoint.find({
      scope: 'USER',
      ...userOwnedFilter(userId),
    }).lean();
    const context = getWorkspaceContext();
    let workspaceScoped: Record<string, unknown>[] = [];
    if (context) {
      workspaceScoped = (await WebhookEndpoint.find({
        scope: 'WORKSPACE',
        workspaceId: context.id,
        tenantId: context.tenantId,
      }).lean()) as Record<string, unknown>[];
    }
    return [...(userScoped as Record<string, unknown>[]), ...workspaceScoped]
      .map(mapEndpoint)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  async create(userId: string, input: CreateWebhookEndpointInput): Promise<WebhookEndpointView> {
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    if (!name) throw badUserInput('name is required');
    if (input.scope !== 'USER' && input.scope !== 'WORKSPACE') {
      throw badUserInput('scope must be USER or WORKSPACE');
    }
    const url = await validateUrl(input.url);
    const secret = validateSecret(input.secret);
    const eventCategories = validateCategories(input.eventCategories);

    const context = getWorkspaceContext();
    if (input.scope === 'WORKSPACE') {
      if (!context) throw webhookWriteForbidden();
      assertWritableContext();
    }

    const doc = await WebhookEndpoint.create({
      scope: input.scope,
      userId,
      workspaceId: input.scope === 'WORKSPACE' ? context!.id : null,
      tenantId: this.resolveTenantId(userId),
      name,
      url,
      secretEncrypted: encrypt(secret),
      eventCategories,
      enabled: true,
    });
    return mapEndpoint(doc.toObject() as Record<string, unknown>);
  }

  async update(
    userId: string,
    id: string,
    input: UpdateWebhookEndpointInput,
  ): Promise<WebhookEndpointView> {
    const existing = await this.findVisible(userId, id);
    if (!existing) throw webhookEndpointNotFound();
    if (existing.scope === 'WORKSPACE') assertWritableContext();

    const update: Record<string, unknown> = {};
    if (input.name !== undefined && input.name !== null) {
      const name = input.name.trim();
      if (!name) throw badUserInput('name is required');
      update.name = name;
    }
    if (input.url !== undefined && input.url !== null) {
      update.url = await validateUrl(input.url);
    }
    if (input.secret !== undefined && input.secret !== null) {
      update.secretEncrypted = encrypt(validateSecret(input.secret));
    }
    if (input.eventCategories !== undefined && input.eventCategories !== null) {
      update.eventCategories = validateCategories(input.eventCategories);
    }
    if (input.enabled !== undefined && input.enabled !== null) {
      update.enabled = input.enabled;
    }

    const doc = await WebhookEndpoint.findOneAndUpdate(
      { _id: id as never },
      { $set: update },
      { new: true },
    ).lean();
    if (!doc) throw webhookEndpointNotFound();
    return mapEndpoint(doc as Record<string, unknown>);
  }

  async delete(userId: string, id: string): Promise<boolean> {
    const existing = await this.findVisible(userId, id);
    if (!existing) throw webhookEndpointNotFound();
    if (existing.scope === 'WORKSPACE') assertWritableContext();
    const result = await WebhookEndpoint.deleteOne({ _id: id as never });
    return (result.deletedCount ?? 0) > 0;
  }

  async test(userId: string, id: string): Promise<WebhookTestResultView> {
    const existing = await this.findVisible(userId, id);
    if (!existing) throw webhookEndpointNotFound();

    const now = new Date();
    const event: NotificationEventEnvelope = {
      eventId: `test:${String(existing._id)}:${now.getTime()}`,
      eventType: 'todo.created',
      category: 'PERMISSION_REQUEST',
      occurredAt: now.toISOString(),
      tenantId: this.resolveTenantId(userId),
      workspaceId: existing.workspaceId ? String(existing.workspaceId) : null,
      userId,
      title: 'Webhook 测试事件',
      summary: '这是一条来自 ZeroAsh Agent Gear 的 Webhook 测试事件',
      deepLink: `${config.frontendUrl.replace(/\/+$/, '')}/settings`,
      data: { sessionId: null, todoId: null, interactionId: null, reviewId: null },
    };
    const outcome = await webhookChannelAdapter.send(event, {
      _id: existing._id,
      url: existing.url as string,
      secretEncrypted: existing.secretEncrypted as never,
    });
    return {
      success: outcome.status === 'DELIVERED',
      statusCode: outcome.statusCode ?? null,
      error:
        outcome.status === 'FAILED'
          ? outcome.error
          : outcome.status === 'SKIPPED'
            ? outcome.reason
            : null,
      durationMs: outcome.durationMs ?? 0,
    };
  }

  private async findVisible(userId: string, id: string): Promise<Record<string, unknown> | null> {
    if (!mongoose.isValidObjectId(id)) return null;
    const context = getWorkspaceContext();
    const filter: Record<string, unknown> = {
      _id: id,
      $or: [
        { scope: 'USER', ...userOwnedFilter(userId) },
        ...(context
          ? [{ scope: 'WORKSPACE', workspaceId: context.id, tenantId: context.tenantId }]
          : []),
      ],
    };
    const doc = await WebhookEndpoint.findOne(filter).lean();
    return (doc as Record<string, unknown> | null) ?? null;
  }
}

export const webhookEndpointService = new WebhookEndpointService();
export { log as webhookServiceLogger };
