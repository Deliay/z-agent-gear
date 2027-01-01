import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { expect } from 'vitest';
import {
  BOT_FIELDS,
  CREATE_BOT,
  UPDATE_BOT,
  GET_BOT,
  OPEN_BOT_SESSION,
  SEND_SESSION_MESSAGE,
  GET_SESSION,
  GET_SESSIONS,
  GET_SESSION_MESSAGES,
  CANCEL_GENERATION,
  assertExactError,
  cleanupBotById,
  createBotMockModelProvider,
  cleanupBotMockModelProvider,
  startBotModelMock,
  type BotModelMock,
} from './workspace-project-bot-support.js';
import {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  LOCAL_MODEL_BASE,
  gql,
  gqlRaw,
  gqlError,
  getDb,
  oid,
  waitFor,
  sleep,
  createFrontUser,
  createTeamWorkspaceFixture,
  addTeamMember,
  assertRequiredEnv,
  createWorkspace,
  seedCloudHost,
} from './workspace-project-bot-support.js';

export {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  LOCAL_MODEL_BASE,
  BOT_FIELDS,
  CREATE_BOT,
  UPDATE_BOT,
  GET_BOT,
  OPEN_BOT_SESSION,
  SEND_SESSION_MESSAGE,
  GET_SESSION,
  GET_SESSIONS,
  GET_SESSION_MESSAGES,
  CANCEL_GENERATION,
  gql,
  gqlRaw,
  gqlError,
  getDb,
  oid,
  waitFor,
  sleep,
  createFrontUser,
  createTeamWorkspaceFixture,
  addTeamMember,
  assertRequiredEnv,
  createWorkspace,
  seedCloudHost,
  assertExactError,
  createBotMockModelProvider,
  cleanupBotMockModelProvider,
  startBotModelMock,
  type BotModelMock,
};

export const GET_BOT_MODEL_CANDIDATES = `
  query GetBotModelCandidates {
    botModelCandidates {
      id
      providerId
      provider {
        id
        name
        type
        isEnabled
        scope
      }
      name
      isCustom
      isEnabled
      sortOrder
      contextLength
      scope
      workspaceId
      pricing {
        inputPerMillion
        cachedInputPerMillion
        outputPerMillion
        isBillable
      }
      createdAt
      updatedAt
    }
  }
`;

export const GET_SESSIONS_ALL = `
  query GetSessionsForBot {
    sessions {
      id
      status
      runtimeKind
      botId
    }
  }
`;

export interface CallableModelRecord {
  modelId: string;
  providerId: string;
  name: string;
  scope: 'user' | 'global';
}

export interface SeedCallableModelOptions {
  name?: string;
  scope?: 'user' | 'global';
  tenantId: string;
  workspaceId: string;
  providerEnabled?: boolean;
  omitProviderEnabled?: boolean;
  providerScope?: 'user' | 'global' | null;
  pricing?:
    | 'complete'
    | 'free'
    | 'incomplete'
    | 'missing'
    | null
    | Record<string, unknown>;
  isEnabled?: boolean;
  sortOrder?: number;
  createdAt?: Date;
  modelId?: string;
  isCustom?: boolean;
  contextLength?: number | null;
  providerId?: string;
  providerName?: string;
  endpoint?: string;
}

function resolvePricing(
  input: SeedCallableModelOptions['pricing'],
  scope: 'user' | 'global',
): Record<string, unknown> | null {
  if (input === undefined) {
    return scope === 'global'
      ? {
          inputPerMillion: 100,
          cachedInputPerMillion: 0,
          outputPerMillion: 100,
          isBillable: true,
        }
      : null;
  }
  if (input === null || input === 'missing') return null;
  if (typeof input === 'object') return input;
  if (input === 'free') {
    return {
      inputPerMillion: 0,
      cachedInputPerMillion: 0,
      outputPerMillion: 0,
      isBillable: false,
    };
  }
  if (input === 'incomplete') {
    return {
      inputPerMillion: 0,
      cachedInputPerMillion: 0,
      outputPerMillion: 0,
      isBillable: true,
    };
  }
  return {
    inputPerMillion: 100,
    cachedInputPerMillion: 0,
    outputPerMillion: 100,
    isBillable: true,
  };
}

/**
 * 受控 DB 白名单夹具（模拟后台/平台模型配置）：直接插入 provider + model，字段齐全，
 * 便于覆盖 global/user、作用域、定价、排序等无法全部经前台 GraphQL 构造的场景。
 */
export async function seedCallableModel(
  options: SeedCallableModelOptions,
): Promise<CallableModelRecord> {
  const db = await getDb();
  const scope = options.scope ?? 'user';
  const now = options.createdAt ?? new Date();
  const modelId = options.modelId ? oid(options.modelId) : new mongoose.Types.ObjectId();
  const providerId = options.providerId ? oid(options.providerId) : new mongoose.Types.ObjectId();
  const name = options.name ?? `model-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  if (!options.providerId) {
    const providerDoc: Record<string, unknown> = {
      _id: providerId,
      name: options.providerName ?? `provider-${name}-${Math.random().toString(36).slice(2, 6)}`,
      type: 'OpenAI',
      endpoint: options.endpoint ?? LOCAL_MODEL_BASE ?? 'http://127.0.0.1:1/v1',
      credentialType: 'api_key',
      encryptedCredential: { iv: 'iv', ciphertext: 'ciphertext', tag: 'tag' },
      scope: options.providerScope ?? (scope === 'global' ? 'global' : 'user'),
      tenantId:
        (options.providerScope ?? scope) === 'global' ? null : new mongoose.Types.ObjectId(options.tenantId),
      workspaceId:
        (options.providerScope ?? scope) === 'global'
          ? null
          : new mongoose.Types.ObjectId(options.workspaceId),
      createdAt: now,
      updatedAt: now,
    };
    if (!options.omitProviderEnabled) {
      providerDoc.isEnabled = options.providerEnabled ?? true;
    }
    await db.collection('providers').insertOne(providerDoc);
  }

  await db.collection('models').insertOne({
    _id: modelId,
    providerId,
    name,
    isCustom: options.isCustom ?? scope === 'user',
    isEnabled: options.isEnabled ?? true,
    sortOrder: options.sortOrder ?? 0,
    scope,
    contextLength: options.contextLength ?? null,
    pricing: resolvePricing(options.pricing, scope),
    tenantId: scope === 'global' ? null : new mongoose.Types.ObjectId(options.tenantId),
    workspaceId: scope === 'global' ? null : new mongoose.Types.ObjectId(options.workspaceId),
    createdAt: now,
    updatedAt: now,
  });

  return { modelId: modelId.toString(), providerId: providerId.toString(), name, scope };
}

export async function seedGlobalModel(
  options: Omit<SeedCallableModelOptions, 'scope' | 'workspaceId'>,
): Promise<CallableModelRecord> {
  return seedCallableModel({ ...options, scope: 'global' });
}

export async function setModelCallableState(input: {
  modelId: string;
  isEnabled?: boolean;
  pricing?: SeedCallableModelOptions['pricing'];
  scope?: 'user' | 'global';
  name?: string;
}): Promise<void> {
  const db = await getDb();
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (input.isEnabled !== undefined) set.isEnabled = input.isEnabled;
  if (input.name !== undefined) set.name = input.name;
  if (input.pricing !== undefined) {
    set.pricing = resolvePricing(input.pricing, input.scope ?? 'global');
  }
  await db.collection('models').updateOne({ _id: oid(input.modelId) }, { $set: set });
}

export async function setProviderEnabled(providerId: string, isEnabled: boolean): Promise<void> {
  const db = await getDb();
  await db
    .collection('providers')
    .updateOne({ _id: oid(providerId) }, { $set: { isEnabled, updatedAt: new Date() } });
}

export async function setModelPricing(
  modelId: string,
  pricing: SeedCallableModelOptions['pricing'],
  scope: 'user' | 'global' = 'global',
): Promise<void> {
  const db = await getDb();
  await db
    .collection('models')
    .updateOne(
      { _id: oid(modelId) },
      { $set: { pricing: resolvePricing(pricing, scope), updatedAt: new Date() } },
    );
}

export async function deleteModelFixture(modelId: string): Promise<void> {
  const db = await getDb();
  await db.collection('models').deleteOne({ _id: oid(modelId) });
}

export async function deleteProviderFixture(providerId: string): Promise<void> {
  const db = await getDb();
  await db.collection('providers').deleteOne({ _id: oid(providerId) });
}

export async function cleanupModelFixtures(
  records: Array<CallableModelRecord | null | undefined>,
): Promise<void> {
  if (!HAS_MONGO) return;
  const db = await getDb();
  const modelIds = records.filter(Boolean).map((r) => oid(r!.modelId));
  const providerIds = records.filter(Boolean).map((r) => oid(r!.providerId));
  if (modelIds.length > 0) {
    await db.collection('models').deleteMany({ _id: { $in: modelIds } });
  }
  if (providerIds.length > 0) {
    await db.collection('providers').deleteMany({ _id: { $in: providerIds } });
  }
}

export async function personalTenantAndGlobalWorkspace(user: {
  userId: string;
  tenantId: string;
}): Promise<{ tenantId: string; globalWorkspaceId: string }> {
  const db = await getDb();
  const tenantId = new mongoose.Types.ObjectId(user.tenantId);
  const ws = await db.collection('workspaces').findOne({ tenantId, type: 'global' });
  if (!ws) throw new Error(`personal global workspace not found for tenant ${user.tenantId}`);
  return { tenantId: user.tenantId, globalWorkspaceId: ws._id.toString() };
}

export async function createTeamWorkspace(
  adminToken: string,
  username: string,
): Promise<{ tenantId: string; globalWorkspaceId: string; workspaceId: string }> {
  return createTeamWorkspaceFixture(adminToken, username, 'admin');
}

export async function createExtraTeamWorkspace(
  adminToken: string,
  globalWorkspaceHeader: string,
  name: string,
): Promise<string> {
  const data = await gql<{ createTenantWorkspace: { id: string } }>(
    'mutation CreateTenantWorkspace($name: String!) { createTenantWorkspace(name: $name) { id } }',
    { name },
    adminToken,
    { 'x-workspace-id': globalWorkspaceHeader },
  );
  return data.createTenantWorkspace.id;
}

export function extractMessageText(content: unknown): string {
  if (typeof content === 'string') {
    try {
      const parsed = JSON.parse(content) as unknown;
      if (parsed && typeof parsed === 'object' && typeof (parsed as { text?: unknown }).text === 'string') {
        return (parsed as { text: string }).text;
      }
    } catch {
      // plain string
    }
    return content;
  }
  if (content && typeof content === 'object') {
    const text = (content as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return '';
}

export interface SessionMessageView {
  id?: string;
  direction?: string;
  type: string;
  content: unknown;
}

export async function readMessages(
  token: string,
  sessionId: string,
  headers?: Record<string, string>,
): Promise<SessionMessageView[]> {
  const data = await gql<{ sessionMessages: SessionMessageView[] }>(
    GET_SESSION_MESSAGES,
    { sessionId },
    token,
    headers,
  );
  return data.sessionMessages;
}

export async function readSessionStatus(
  token: string,
  sessionId: string,
  headers?: Record<string, string>,
): Promise<string> {
  const data = await gql<{ session: { status: string } }>(
    GET_SESSION,
    { id: sessionId },
    token,
    headers,
  );
  return data.session.status;
}

export async function waitForIdle(
  token: string,
  sessionId: string,
  timeoutMs = 30_000,
  headers?: Record<string, string>,
): Promise<void> {
  await waitFor(
    async () => (await readSessionStatus(token, sessionId, headers)) === 'idling',
    timeoutMs,
    `session ${sessionId} idle`,
    250,
  );
}

export async function waitForAssistantText(
  token: string,
  sessionId: string,
  timeoutMs = 30_000,
  headers?: Record<string, string>,
): Promise<string> {
  return waitFor(
    async () => {
      const msgs = await readMessages(token, sessionId, headers);
      const assistant = [...msgs]
        .reverse()
        .find((m) => m.type === 'text' && m.direction === 'output' && extractMessageText(m.content).length > 0);
      return assistant ? extractMessageText(assistant.content) : '';
    },
    timeoutMs,
    `session ${sessionId} assistant reply`,
    250,
  );
}

export async function sendAndWaitForError(
  token: string,
  sessionId: string,
  content: string,
  expected: string,
  timeoutMs = 30_000,
  headers?: Record<string, string>,
): Promise<string> {
  const before = (await readMessages(token, sessionId, headers)).filter((m) => m.type === 'error').length;
  await sendMessage(token, sessionId, content, headers);
  const code = await waitFor(
    async () => {
      const msgs = await readMessages(token, sessionId, headers);
      const errors = msgs.filter((m) => m.type === 'error');
      const last = errors[errors.length - 1];
      return errors.length > before && last && extractMessageText(last.content) === expected
        ? expected
        : '';
    },
    timeoutMs,
    `session ${sessionId} new error ${expected}`,
    250,
  );
  await waitForIdle(token, sessionId, timeoutMs, headers);
  return code;
}

export async function sendAndWaitForReply(
  token: string,
  sessionId: string,
  content: string,
  timeoutMs = 30_000,
  headers?: Record<string, string>,
): Promise<string> {
  const countOutputs = async () =>
    (await readMessages(token, sessionId, headers)).filter(
      (m) => m.type === 'text' && m.direction === 'output' && extractMessageText(m.content).length > 0,
    ).length;
  const before = await countOutputs();
  await sendMessage(token, sessionId, content, headers);
  await waitFor(
    async () => (await countOutputs()) > before,
    timeoutMs,
    `session ${sessionId} new assistant reply`,
    250,
  );
  const msgs = await readMessages(token, sessionId, headers);
  const outputs = msgs.filter(
    (m) => m.type === 'text' && m.direction === 'output' && extractMessageText(m.content).length > 0,
  );
  const reply = extractMessageText(outputs[outputs.length - 1].content);
  await waitForIdle(token, sessionId, timeoutMs, headers);
  return reply;
}

export async function waitForErrorCode(
  token: string,
  sessionId: string,
  timeoutMs = 30_000,
  headers?: Record<string, string>,
): Promise<string> {
  return waitFor(
    async () => {
      const msgs = await readMessages(token, sessionId, headers);
      const err = [...msgs].reverse().find((m) => m.type === 'error');
      return err ? extractMessageText(err.content) : '';
    },
    timeoutMs,
    `session ${sessionId} error message`,
    250,
  );
}

export async function cleanupBotFixture(botId: string): Promise<void> {
  if (!HAS_MONGO) return;
  try {
    const db = await getDb();
    const id = oid(botId);
    const sessions = await db
      .collection('sessions')
      .find({ botId: id }, { projection: { _id: 1 } })
      .toArray();
    const sessionIds = sessions.map((s) => s._id);
    if (sessionIds.length > 0) {
      await db.collection('acpmessages').deleteMany({ sessionId: { $in: sessionIds } });
      await db.collection('billingapikeys').deleteMany({ sessionId: { $in: sessionIds } });
    }
  } catch {
    // best effort
  }
  await cleanupBotById(botId);
}

export async function createBotFixture(
  token: string,
  input: {
    slug: string;
    name?: string;
    defaultModelId?: string | null;
    extraHeaders?: Record<string, string>;
  },
): Promise<{ id: string; defaultModelId: string | null; [key: string]: unknown }> {
  const data = await gql<{ createBot: Record<string, unknown> }>(
    CREATE_BOT,
    {
      input: {
        scope: 'WORKSPACE',
        slug: input.slug,
        name: input.name ?? input.slug,
        ...(input.defaultModelId !== undefined ? { defaultModelId: input.defaultModelId } : {}),
      },
    },
    token,
    input.extraHeaders,
  );
  return data.createBot as { id: string; defaultModelId: string | null };
}

export async function openBotSession(token: string, botId: string, extraHeaders?: Record<string, string>) {
  const data = await gql<{ openBotSession: { session: { id: string } } }>(
    OPEN_BOT_SESSION,
    { botId },
    token,
    extraHeaders,
  );
  return data.openBotSession.session.id;
}

export async function sendMessage(
  token: string,
  sessionId: string,
  content: string,
  extraHeaders?: Record<string, string>,
): Promise<void> {
  await gql(SEND_SESSION_MESSAGE, { sessionId, content }, token, extraHeaders);
}

export function makeSlug(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`;
}

export { expect };
