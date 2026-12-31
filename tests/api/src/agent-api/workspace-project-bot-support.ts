import crypto from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { expect } from 'vitest';
import {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  gql,
  gqlRaw,
  gqlError,
  getDb,
  oid,
  waitFor,
  sleep,
  createTeamWorkspaceFixture,
  addTeamMember,
  assertRequiredEnv,
  registerFakeController,
  createWorkspace,
  seedCloudHost,
} from './workflow-resource-scope-support.js';
import { createFrontUser } from '../support/front-users.js';

export {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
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
  registerFakeController,
  createWorkspace,
  seedCloudHost,
};

export const LOCAL_MODEL_BASE = (() => {
  const raw = process.env.CLOUD_HOST_MODEL_BASE_URL ?? '';
  if (!raw) return '';
  try {
    const u = new URL(raw);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' ? raw : '';
  } catch {
    return '';
  }
})();

export const BOT_FIELDS = `
  id
  workspaceId
  scope
  slug
  name
  description
  avatar
  soulMarkdown
  runtimeMode
  controllerId
  workingDirectoryId
  controllerName
  workingDirectoryName
  controllerOnline
  soulSyncedAt
  memorySyncedAt
  defaultHarnessKey
  defaultModelId
  defaultModeId
  enabledToolGroups
  autoDistillMemory
  autoWakeCloudHost
  createdAt
  updatedAt
`;

export const GET_BOTS = `
  query GetBots($scope: BotScope, $workingDirectoryId: ID) {
    bots(scope: $scope, workingDirectoryId: $workingDirectoryId) {
      ${BOT_FIELDS}
    }
  }
`;

export const GET_BOT = `
  query GetBot($id: ID!) {
    bot(id: $id) {
      ${BOT_FIELDS}
    }
  }
`;

export const GET_BOT_TOOL_GROUPS = `
  query GetBotToolGroups {
    botToolGroups {
      key
      label
      description
      defaultEnabled
      reserved
    }
  }
`;

export const CREATE_BOT = `
  mutation CreateBot($input: CreateBotInput!) {
    createBot(input: $input) {
      ${BOT_FIELDS}
    }
  }
`;

export const UPDATE_BOT = `
  mutation UpdateBot($id: ID!, $input: UpdateBotInput!) {
    updateBot(id: $id, input: $input) {
      ${BOT_FIELDS}
    }
  }
`;

export const DELETE_BOT = `
  mutation DeleteBot($id: ID!) {
    deleteBot(id: $id)
  }
`;

export const OPEN_BOT_SESSION = `
  mutation OpenBotSession($botId: ID!, $forceNew: Boolean) {
    openBotSession(botId: $botId, forceNew: $forceNew) {
      reused
      errorCode
      errorMessage
      session {
        id
        userId
        runtimeKind
        botId
        controllerId
        controllerName
        acpServerType
        status
        systemPrompt
        readOnlyReason
        ptyAvailable
        archived
        title
      }
    }
  }
`;

export const GET_WORKSPACE_BOT_MEMORY = `
  query GetWorkspaceBotMemory($botId: ID!) {
    workspaceBotMemory(botId: $botId) {
      botId
      contentMarkdown
      version
      updatedAt
    }
  }
`;

export const GET_WORKSPACE_BOT_MEMORY_EVENTS = `
  query GetWorkspaceBotMemoryEvents($botId: ID!, $limit: Int, $before: ID) {
    workspaceBotMemoryEvents(botId: $botId, limit: $limit, before: $before) {
      id
      botId
      version
      action
      contentMarkdown
      actorName
      summary
      sourceSessionId
      createdAt
    }
  }
`;

export const UPDATE_WORKSPACE_BOT_MEMORY = `
  mutation UpdateWorkspaceBotMemory(
    $botId: ID!
    $contentMarkdown: String!
    $summary: String
    $expectedVersion: Int
  ) {
    updateWorkspaceBotMemory(
      botId: $botId
      contentMarkdown: $contentMarkdown
      summary: $summary
      expectedVersion: $expectedVersion
    ) {
      botId
      contentMarkdown
      version
      updatedAt
    }
  }
`;

export const REVERT_WORKSPACE_BOT_MEMORY = `
  mutation RevertWorkspaceBotMemory($botId: ID!, $targetVersion: Int!) {
    revertWorkspaceBotMemory(botId: $botId, targetVersion: $targetVersion) {
      botId
      contentMarkdown
      version
      updatedAt
    }
  }
`;

export const GET_PROJECT_BOT_MEMORY = `
  query GetProjectBotMemory($botId: ID!) {
    projectBotMemory(botId: $botId) {
      botId
      contentMarkdown
      sha256
      syncedAt
      isOfflineSnapshot
      notice
    }
  }
`;

export const UPDATE_PROJECT_BOT_MEMORY = `
  mutation UpdateProjectBotMemory(
    $botId: ID!
    $contentMarkdown: String!
    $expectedSha256: String
  ) {
    updateProjectBotMemory(
      botId: $botId
      contentMarkdown: $contentMarkdown
      expectedSha256: $expectedSha256
    ) {
      botId
      contentMarkdown
      sha256
      syncedAt
      isOfflineSnapshot
      notice
    }
  }
`;

export const DISTILL_BOT_MEMORY = `
  mutation DistillBotMemory(
    $sessionId: ID!
    $botId: ID!
    $previewOnly: Boolean
    $proposalId: ID
    $summary: String
  ) {
    distillBotMemory(
      sessionId: $sessionId
      botId: $botId
      previewOnly: $previewOnly
      proposalId: $proposalId
      summary: $summary
    ) {
      previewOnly
      applied
      proposalId
      target
      baseVersion
      proposedContentMarkdown
      diff
      notice
    }
  }
`;

export const SEND_SESSION_MESSAGE = `
  mutation SendSessionMessage($sessionId: ID!, $content: String!) {
    sendSessionMessage(sessionId: $sessionId, content: $content) {
      id
      direction
      type
      content
    }
  }
`;

export const CANCEL_GENERATION = `
  mutation CancelGeneration($sessionId: ID!) {
    cancelGeneration(sessionId: $sessionId)
  }
`;

export const GET_SESSION = `
  query GetSession($id: ID!) {
    session(id: $id) {
      id
      userId
      runtimeKind
      botId
      controllerId
      controllerName
      acpServerType
      status
      systemPrompt
      readOnlyReason
      ptyAvailable
      archived
      title
      queuedPrompts {
        id
        content
        status
        mode
      }
    }
  }
`;

export const GET_SESSIONS = `
  query GetSessions($controllerId: ID, $archived: Boolean) {
    sessions(controllerId: $controllerId, archived: $archived) {
      id
      userId
      runtimeKind
      botId
      controllerId
      status
      archived
      title
    }
  }
`;

export const GET_SESSION_MESSAGES = `
  query GetSessionMessages($sessionId: ID!) {
    sessionMessages(sessionId: $sessionId) {
      id
      direction
      type
      content
    }
  }
`;

export const CLOSE_SESSION = `
  mutation CloseSession($id: ID!) {
    closeSession(id: $id)
  }
`;

export const DELETE_SESSION = `
  mutation DeleteSession($id: ID!) {
    deleteSession(id: $id)
  }
`;

export const ARCHIVE_SESSION = `
  mutation ArchiveSession($id: ID!, $archived: Boolean!) {
    archiveSession(id: $id, archived: $archived)
  }
`;

export const UPDATE_SESSION_TITLE = `
  mutation UpdateSessionTitle($input: UpdateSessionTitleInput!) {
    updateSessionTitle(input: $input) {
      session {
        id
        title
      }
      syncedToAgent
    }
  }
`;

export const FORK_SESSION = `
  mutation ForkSession($input: ForkSessionInput!) {
    forkSession(input: $input) {
      session {
        id
      }
    }
  }
`;

export const ENQUEUE_SESSION_PROMPT = `
  mutation EnqueueSessionPrompt($sessionId: ID!, $content: String!) {
    enqueueSessionPrompt(sessionId: $sessionId, content: $content) {
      id
      content
      status
      mode
    }
  }
`;

export const STEER_SESSION = `
  mutation SteerSession($sessionId: ID!, $content: String!) {
    steerSession(sessionId: $sessionId, content: $content) {
      id
      content
      status
      mode
    }
  }
`;

export const REPO_KNOWLEDGE_BASES = `
  query RepoKnowledgeBases($workingDirectoryId: ID!, $refresh: Boolean) {
    repoKnowledgeBases(workingDirectoryId: $workingDirectoryId, refresh: $refresh) {
      id
      source
      folder
      name
      description
      valid
      documentCount
      workingDirectoryId
      controllerId
      controllerName
    }
  }
`;

export const REPO_KB_CHILDREN = `
  query RepoKBChildren($id: ID!) {
    repoKnowledgeBaseDocumentChildren(id: $id) {
      kind
      name
      path
      error
    }
  }
`;

export const REPO_KB_DOCUMENT = `
  query RepoKBDocument($id: ID!, $path: String!) {
    repoKnowledgeBaseDocument(id: $id, path: $path) {
      path
      title
      content
    }
  }
`;

export function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

const CREATE_BOT_MODEL_PROVIDER = `
  mutation CreateBotModelProvider($input: ProviderInput!) {
    createProvider(input: $input) {
      id
      name
      models { id name isEnabled }
    }
  }
`;

/**
 * 为当前测试用户创建指向本地 mock 模型网关的供应商并同步模型，
 * 使 Bot 默认模型解析与提炼链路可确定性运行（需在启动服务前注入 CLOUD_HOST_MODEL_BASE_URL）。
 */
export async function createBotMockModelProvider(
  token: string,
  extraHeaders?: Record<string, string>,
): Promise<{ providerId: string; modelId: string; modelName: string }> {
  if (!LOCAL_MODEL_BASE) throw new Error('CLOUD_HOST_MODEL_BASE_URL must point at a local mock gateway');
  const data = await gql<{
    createProvider: {
      id: string;
      models: Array<{ id: string; name: string; isEnabled: boolean }>;
    };
  }>(
    CREATE_BOT_MODEL_PROVIDER,
    {
      input: {
        name: `bot-mock-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        type: 'OpenAI',
        endpoint: LOCAL_MODEL_BASE,
        credentialType: 'api_key',
        credentialValue: 'sk-test-bot-mock',
      },
    },
    token,
    extraHeaders,
  );
  const model = data.createProvider.models.find((m) => m.isEnabled) ?? data.createProvider.models[0];
  if (!model) throw new Error('mock provider returned no models');
  return {
    providerId: data.createProvider.id,
    modelId: model.id,
    modelName: model.name,
  };
}

const DELETE_BOT_MODEL_PROVIDER = `
  mutation DeleteBotModelProvider($id: ID!) {
    deleteProvider(id: $id)
  }
`;

/**
 * 清理 createBotMockModelProvider 创建的 provider/model，并可选清理用例额外插入的模型 ids。
 * 优先走 GraphQL deleteProvider（含 model 级联与审计），DB 兜底按 _id 幂等删除。
 */
export async function cleanupBotMockModelProvider(
  provider: { providerId: string; modelId?: string } | null | undefined,
  opts?: {
    token?: string;
    extraHeaders?: Record<string, string>;
    modelIds?: string[];
  },
): Promise<void> {
  const providerId = provider?.providerId;
  if (opts?.token && providerId) {
    try {
      await gql(DELETE_BOT_MODEL_PROVIDER, { id: providerId }, opts.token, opts.extraHeaders);
    } catch {
      // 清理失败不掩盖主断言失败；下方 DB 兜底仍会尝试
    }
  }
  if (!HAS_MONGO) return;
  try {
    const db = await getDb();
    const extraIds = (opts?.modelIds ?? []).map((id) => oid(id));
    if (extraIds.length > 0) {
      await db.collection('models').deleteMany({ _id: { $in: extraIds } });
    }
    if (providerId) {
      const providerObjectId = oid(providerId);
      await db.collection('models').deleteMany({
        providerId: providerObjectId,
        scope: { $ne: 'global' },
      });
      await db.collection('providers').deleteOne({ _id: providerObjectId });
    }
  } catch {
    // best-effort cleanup
  }
}

export function assertExactError(
  errors: Array<{ message: string; extensions?: { code?: string } }> | undefined,
  expected: string,
): void {
  expect(errors && errors.length > 0).toBe(true);
  expect(errors![0].message).toBe(expected);
}

export async function readIndexes(collectionName: string) {
  const db = await getDb();
  return db.collection(collectionName).indexes();
}

export async function cleanupBotById(botId: string): Promise<void> {
  if (!HAS_MONGO) return;
  try {
    const db = await getDb();
    const id = oid(botId);
    await Promise.allSettled([
      db.collection('workspacebotmemoryevents').deleteMany({ botId: id }),
      db.collection('workspacebotmemories').deleteMany({ botId: id }),
      db.collection('sessions').deleteMany({ botId: id }),
      db.collection('bots').deleteOne({ _id: id }),
    ]);
  } catch {
    // ignore cleanup error
  }
}

export interface FakeBotController {
  base: Awaited<ReturnType<typeof registerFakeController>>;
  files: Map<string, string>;
  memoryEvents: Array<{ type: 'read' | 'write'; slug: string; file: string; expectedSha256?: string }>;
  startPayloads: Array<Record<string, any>>;
  flags: {
    contextDelivery: 'system_prompt' | 'first_message' | 'failed';
    startSuccess: boolean;
    failWriteError: string | null;
    failScanError: string | null;
    scanBots: Array<{ folder: string; schema: string; documents: Array<{ path: string; content: string; error?: string; truncated?: boolean }> }>;
  };
  disconnect: () => void;
}

export async function createFakeBotController(
  token: string,
  tag: string,
  opts: { workspaceIdHeader?: string; type?: 'local' | 'cloud' } = {},
): Promise<FakeBotController> {
  const base = await registerFakeController(token, tag, {
    type: opts.type ?? 'local',
    workspaceIdHeader: opts.workspaceIdHeader,
    // Bot 控制器需由下方自定义 handler 决定 acp:start 成功/失败与 contextDelivery 回执，
    // 关闭 registerFakeController 默认的自动成功回执，避免重复回执竞态。
    autoAckAcp: false,
  });
  const files = new Map<string, string>();
  const memoryEvents: FakeBotController['memoryEvents'] = [];
  const startPayloads: Array<Record<string, any>> = [];
  const flags: FakeBotController['flags'] = {
    contextDelivery: 'system_prompt',
    startSuccess: true,
    failWriteError: null,
    failScanError: null,
    scanBots: [],
  };

  base.client.on('bot:memory:read', (payload: any) => {
    const key = `.zag/bots/${payload.slug}/${payload.file}`;
    memoryEvents.push({ type: 'read', slug: payload.slug, file: payload.file });
    if (!files.has(key)) {
      base.client.emit('bot:memory:read:result', {
        requestId: payload.requestId,
        success: false,
        path: key,
        error: 'not found',
      });
      return;
    }
    const content = files.get(key)!;
    base.client.emit('bot:memory:read:result', {
      requestId: payload.requestId,
      success: true,
      path: key,
      content,
      sha256: sha256Hex(content),
    });
  });

  base.client.on('bot:memory:write', (payload: any) => {
    const key = `.zag/bots/${payload.slug}/${payload.file}`;
    memoryEvents.push({
      type: 'write',
      slug: payload.slug,
      file: payload.file,
      expectedSha256: payload.expectedSha256,
    });
    if (flags.failWriteError) {
      base.client.emit('bot:memory:write:result', {
        requestId: payload.requestId,
        success: false,
        path: key,
        error: flags.failWriteError,
      });
      return;
    }
    if (payload.expectedSha256 && files.has(key) && sha256Hex(files.get(key)!) !== payload.expectedSha256) {
      base.client.emit('bot:memory:write:result', {
        requestId: payload.requestId,
        success: false,
        path: key,
        error: 'sha256_mismatch',
      });
      return;
    }
    const content = String(payload.content ?? '');
    files.set(key, content);
    base.client.emit('bot:memory:write:result', {
      requestId: payload.requestId,
      success: true,
      path: key,
      sha256: sha256Hex(content),
    });
  });

  base.client.on('acp:start', (payload: any) => {
    startPayloads.push(payload);
    if (payload.requestId) {
      base.client.emit('acp:start:result', {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        success: flags.startSuccess,
        contextDelivery: flags.startSuccess ? flags.contextDelivery : null,
        error: flags.startSuccess ? undefined : 'HARNESS_NOT_AVAILABLE',
      });
    }
  });

  base.client.on('knowledge-bases:scan', (payload: any) => {
    if (flags.failScanError) {
      base.client.emit('knowledge-bases:scan:result', {
        requestId: payload.requestId,
        success: false,
        error: flags.failScanError,
      });
      return;
    }
    base.client.emit('knowledge-bases:scan:result', {
      requestId: payload.requestId,
      success: true,
      sources: [
        { source: 'zag', knowledgeBases: [], truncated: false },
        { source: 'docs', knowledgeBases: [], truncated: false },
        { source: 'docs-root', knowledgeBases: [], truncated: false },
        { source: 'zag-bots', knowledgeBases: flags.scanBots, truncated: false },
      ],
      truncated: false,
    });
  });

  return {
    base,
    files,
    memoryEvents,
    startPayloads,
    flags,
    disconnect: () => base.disconnect(),
  };
}

export interface BotModelMockHttpError {
  status: number;
  code?: string;
  type?: string;
  message?: string;
  /** 返回次数；缺省 1，-1 表示持续生效直到 clear/setHttpError(null)。 */
  times?: number;
}

export interface BotModelMock {
  close: () => Promise<void>;
  setMode: (
    mode:
      | 'text'
      | '402'
      | '500'
      | 'slow'
      | 'alwaysToolCall'
      | 'scripted'
      | '404_not_found'
      | '400_not_priced'
      | '429',
  ) => void;
  setHttpError: (error: BotModelMockHttpError | null) => void;
  /** 登记可调用模型名集合；非 null 时未登记模型的 /chat/completions 返回 404 model_not_found（真实口径自检）。 */
  setCallableModels: (names: string[] | null) => void;
  setReply: (text: string) => void;
  setToolScript: (steps: Array<{ name: string; args: Record<string, unknown> }>) => void;
  requests: Array<Record<string, unknown>>;
  reset: () => void;
}

export async function startBotModelMock(): Promise<BotModelMock | null> {
  if (!LOCAL_MODEL_BASE) return null;
  const port = Number(new URL(LOCAL_MODEL_BASE).port || 80);
  let mode:
    | 'text'
    | '402'
    | '500'
    | 'slow'
    | 'alwaysToolCall'
    | 'scripted'
    | '404_not_found'
    | '400_not_priced'
    | '429' = 'text';
  let replyText = 'mock assistant reply';
  let toolScript: Array<{ name: string; args: Record<string, unknown> }> = [];
  let scriptIndex = 0;
  let pendingHttpError: BotModelMockHttpError | null = null;
  let pendingHttpErrorRemaining = 0;
  let callableModels: Set<string> | null = null;
  const requests: Array<Record<string, unknown>> = [];

  const server: Server = createServer((req, res) => {
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-bot-model', object: 'model' }] }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        // ignore parse failure
      }
      requests.push(body);
      if (pendingHttpError && (pendingHttpErrorRemaining !== 0)) {
        const err = pendingHttpError;
        if (pendingHttpErrorRemaining > 0) {
          pendingHttpErrorRemaining -= 1;
          if (pendingHttpErrorRemaining === 0) pendingHttpError = null;
        }
        res.writeHead(err.status, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              type: err.type ?? 'invalid_request_error',
              code: err.code ?? 'mock_error',
              message: err.message ?? 'mock gateway error',
            },
          }),
        );
        return;
      }
      if (callableModels && typeof body.model === 'string' && !callableModels.has(body.model)) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              type: 'invalid_request_error',
              code: 'model_not_found',
              message: 'mock gateway: model not registered as callable',
            },
          }),
        );
        return;
      }
      if (mode === '402') {
        res.writeHead(402, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'insufficient balance' } }));
        return;
      }
      if (mode === '500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'gateway error' } }));
        return;
      }
      if (mode === '404_not_found') {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { type: 'invalid_request_error', code: 'model_not_found', message: '模型不存在' },
          }),
        );
        return;
      }
      if (mode === '400_not_priced') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { type: 'invalid_request_error', code: 'model_not_priced', message: '模型未定价' },
          }),
        );
        return;
      }
      if (mode === '429') {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { type: 'rate_limit_error', code: 'rate_limit_exceeded', message: '限流' },
          }),
        );
        return;
      }
      const isStream = body.stream === true;
      if (mode === 'slow') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write('data: {"choices":[{"delta":{"content":"thinking..."}}]}\n\n');
        const t = setTimeout(() => {
          res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        }, 15_000);
        req.on('close', () => clearTimeout(t));
        return;
      }
      if (mode === 'alwaysToolCall') {
        res.writeHead(200, { 'Content-Type': isStream ? 'text/event-stream' : 'application/json' });
        const tc = { index: 0, id: `tc-${requests.length}`, type: 'function', function: { name: 'list_workspaces', arguments: '{}' } };
        if (isStream) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [tc] } }] })}\n\n`);
          res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
        } else {
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', tool_calls: [tc] }, finish_reason: 'tool_calls' }] }));
        }
        return;
      }
      if (mode === 'scripted' && scriptIndex < toolScript.length) {
        const step = toolScript[scriptIndex++];
        const tc = {
          index: 0,
          id: `tc-script-${scriptIndex}`,
          type: 'function',
          function: { name: step.name, arguments: JSON.stringify(step.args) },
        };
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [tc] } }] })}\n\n`);
        res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      if (isStream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: replyText } }] })}\n\n`);
        res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } })}\n\ndata: [DONE]\n\n`);
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'cmpl-bot',
            object: 'chat.completion',
            created: 0,
            model: 'mock-bot-model',
            choices: [{ index: 0, message: { role: 'assistant', content: replyText }, finish_reason: 'stop' }],
          }),
        );
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });

  return {
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    setMode: (m) => { mode = m; },
    setHttpError: (error) => {
      pendingHttpError = error;
      pendingHttpErrorRemaining = error ? (error.times ?? 1) : 0;
    },
    setCallableModels: (names) => {
      callableModels = names ? new Set(names) : null;
    },
    setReply: (t) => { replyText = t; },
    setToolScript: (s) => { toolScript = s; scriptIndex = 0; },
    requests,
    reset: () => {
      mode = 'text';
      replyText = 'mock assistant reply';
      toolScript = [];
      scriptIndex = 0;
      pendingHttpError = null;
      pendingHttpErrorRemaining = 0;
      callableModels = null;
      requests.length = 0;
    },
  };
}
