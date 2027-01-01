import { expect } from 'vitest';
import {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  HAS_REDIS,
  addTeamMember,
  assertRequiredEnv,
  callWorkflowTool,
  closeSession,
  createGraphqlSession,
  createTeamWorkspaceFixture,
  createUser,
  createWorkspace,
  deleteWorkflowInstance,
  getDb,
  getRedis,
  gql,
  gqlError,
  gqlRaw,
  instantiateWorkflow,
  oid,
  publishChannel,
  queryController,
  querySession,
  readControllerDoc,
  readSessionDoc,
  readWorkflowDoc,
  registerFakeController,
  setSessionStatus,
  sleep,
  waitFor,
  watchRedis,
  workflowInstantiateInput,
  type FakeController,
  type FakeControllerOptions,
  type RedisWatcher,
} from './workflow-resource-scope-support.js';
import {
  ackAcpResume,
  ackAcpStart,
  ackAcpStop,
  aiNode,
  cleanupRaceFixtures,
  countNodePromptMessages,
  createWorkflowWithNodes,
  failAcpResume,
  failNodeRequest,
  humanNode,
  listWorkflowInterventionTodos,
  messageText,
  patchWorkflowNode,
  publishSessionStatus,
  querySessionMessages,
  queryWorkflowInstanceRequest,
  queryWorkflowNode,
  readWorkflowNodeDb,
  refreshAcpCapabilities,
  registerRaceFakeController,
  restartNodeRequest,
  waitSessionIdling,
  waitWorkflowNode,
  type RaceFakeController,
} from './workflow-retry-restart-race-support.js';

export {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  HAS_REDIS,
  ackAcpResume,
  ackAcpStart,
  ackAcpStop,
  addTeamMember,
  aiNode,
  assertRequiredEnv,
  callWorkflowTool,
  cleanupRaceFixtures,
  closeSession,
  countNodePromptMessages,
  createGraphqlSession,
  createTeamWorkspaceFixture,
  createUser,
  createWorkspace,
  createWorkflowWithNodes,
  deleteWorkflowInstance,
  failAcpResume,
  failNodeRequest,
  getDb,
  getRedis,
  gql,
  gqlError,
  gqlRaw,
  humanNode,
  instantiateWorkflow,
  listWorkflowInterventionTodos,
  messageText,
  oid,
  patchWorkflowNode,
  publishChannel,
  publishSessionStatus,
  queryController,
  querySession,
  querySessionMessages,
  queryWorkflowInstanceRequest,
  queryWorkflowNode,
  readControllerDoc,
  readSessionDoc,
  readWorkflowDoc,
  readWorkflowNodeDb,
  refreshAcpCapabilities,
  registerFakeController,
  registerRaceFakeController,
  restartNodeRequest,
  setSessionStatus,
  sleep,
  waitFor,
  watchRedis,
  waitSessionIdling,
  waitWorkflowNode,
  workflowInstantiateInput,
  type FakeController,
  type FakeControllerOptions,
  type RaceFakeController,
  type RedisWatcher,
};

export interface CompactBehavior {
  reworkSessionBehavior?: 'NEW_SESSION' | 'ORIGINAL_SESSION';
  reworkCompactOriginalContext?: boolean;
  resumeSessionBehavior?: 'NEW_SESSION' | 'ORIGINAL_SESSION';
  resumeCompactOriginalContext?: boolean;
}

export interface CompactWorkflow {
  instanceId: string;
  instance: any;
  inputNodeId: string;
  execNodeId: string;
  reviewNodeId: string | null;
  headers?: Record<string, string>;
}

export interface CompactCase {
  user: Awaited<ReturnType<typeof createUser>>;
  fake: RaceFakeController;
  workspaceId: string;
  wf: CompactWorkflow;
  cleanup: {
    fakes?: RaceFakeController[];
    instanceIds?: string[];
    controllerIds?: string[];
    workspaceIds?: string[];
    tenantIds?: string[];
  };
  headers?: Record<string, string>;
}

export interface AcpMessageRow {
  _id: unknown;
  id: string;
  sessionId: unknown;
  direction: 'input' | 'output';
  type: string;
  content: unknown;
  subagentId: string | null;
  createdAt: Date;
  text: string;
}

const COMPLETE_HUMAN_NODE_WITH_HEADERS = `
  mutation CompleteHumanNode($instanceId: ID!, $nodeId: ID!, $input: String) {
    completeHumanNode(instanceId: $instanceId, nodeId: $nodeId, input: $input) {
      id nodeKey name status
    }
  }
`;

const REJECT_NODE_WITH_HEADERS = `
  mutation RejectNode($instanceId: ID!, $nodeId: ID!, $reason: String!) {
    rejectNode(instanceId: $instanceId, nodeId: $nodeId, reason: $reason) {
      id nodeKey name status
    }
  }
`;

const RESTART_NODE_WITH_HEADERS = `
  mutation RestartNode($instanceId: ID!, $nodeId: ID!, $agentConfig: AgentNodeConfigInput) {
    restartNode(instanceId: $instanceId, nodeId: $nodeId, agentConfig: $agentConfig) {
      id nodeKey name status sessionId queuedAt queuePosition
      failInfo { reason source }
    }
  }
`;

const FAIL_NODE_WITH_HEADERS = `
  mutation FailNode($instanceId: ID!, $nodeId: ID!, $reason: String) {
    failNode(instanceId: $instanceId, nodeId: $nodeId, reason: $reason) {
      id nodeKey name status sessionId retryCount nextRetryAt failInfo { reason source }
    }
  }
`;

const DELETE_WORKFLOW_INSTANCE_WITH_HEADERS = `
  mutation DeleteWorkflowInstance($id: ID!) { deleteWorkflowInstance(id: $id) }
`;

const SESSION_STATUS_WITH_HEADERS = `
  query SessionStatus($id: ID!) { session(id: $id) { id status title } }
`;

export const COMPACT_REWORK_OPTIONS: CompactBehavior = {
  reworkSessionBehavior: 'ORIGINAL_SESSION',
  reworkCompactOriginalContext: true,
};

export const COMPACT_RESUME_OPTIONS: CompactBehavior = {
  resumeSessionBehavior: 'ORIGINAL_SESSION',
  resumeCompactOriginalContext: true,
};

export function compactWorkflowNodes(behavior: CompactBehavior = {}, includeReview = true): any[] {
  const nodes: any[] = [
    {
      nodeKey: 'input',
      type: 'HUMAN',
      name: '需求输入',
      stage: '阶段一',
      dependsOn: [],
      requiresWorktree: false,
    },
    {
      nodeKey: 'exec',
      type: 'AI',
      name: 'AI执行',
      stage: '阶段一',
      prompts: ['阅读上游产物并完成执行'],
      artifactTitles: ['执行结果'],
      dependsOn: ['input'],
      requiresWorktree: false,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
      ...behavior,
    },
  ];
  if (includeReview) {
    nodes.push({
      nodeKey: 'review',
      type: 'HUMAN',
      name: '评审',
      stage: '阶段二',
      dependsOn: ['exec'],
      requiresWorktree: false,
    });
  }
  return nodes;
}

/**
 * 注册手动回执 fake 控制器；默认自动 ack `acp:resume`（压缩流程意图测时序时传 autoResume:false）。
 */
export async function registerCompactFakeController(
  token: string,
  tag: string,
  opts: FakeControllerOptions & { autoResume?: boolean } = {},
): Promise<RaceFakeController> {
  const { autoResume = true, ...fakeOpts } = opts;
  const fake = await registerRaceFakeController(token, tag, {
    isGitRepo: false,
    ...fakeOpts,
  });
  if (autoResume) {
    fake.client.on('acp:resume', (data: Record<string, any>) => {
      try {
        ackAcpResume(fake, data as { requestId: string; sessionId: string });
      } catch {
        // 已被其他路径 ack 时忽略
      }
    });
  }
  return fake;
}

export async function setupWorkflowWithBehavior(
  token: string,
  controllerId: string,
  workspaceId: string,
  opts: {
    behavior?: CompactBehavior;
    includeReview?: boolean;
    name?: string;
    headers?: Record<string, string>;
    nodes?: any[];
  } = {},
): Promise<CompactWorkflow> {
  const headers = opts.headers;
  const instance = await instantiateWorkflow(
    token,
    workflowInstantiateInput({
      controllerId,
      workspaceId,
      name: opts.name ?? `compact-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      nodes: opts.nodes ?? compactWorkflowNodes(opts.behavior ?? {}, opts.includeReview !== false),
      createWorkflowWorktree: false,
      isolationMode: 'SHARED',
    }),
    headers,
  );
  const input = instance.nodes.find((n: any) => n.nodeKey === 'input');
  const exec = instance.nodes.find((n: any) => n.nodeKey === 'exec');
  const review = instance.nodes.find((n: any) => n.nodeKey === 'review');
  return {
    instanceId: instance.id,
    instance,
    inputNodeId: input.id,
    execNodeId: exec.id,
    reviewNodeId: review?.id ?? null,
    headers,
  };
}

export async function setupCompactCase(
  tag: string,
  behavior: CompactBehavior,
  opts: {
    includeReview?: boolean;
    autoResume?: boolean;
    workspaceIdHeader?: string;
    headers?: Record<string, string>;
    fakeOpts?: FakeControllerOptions;
  } = {},
): Promise<CompactCase> {
  const user = await createUser();
  const fake = await registerCompactFakeController(user.token, tag, {
    ...(opts.fakeOpts ?? {}),
    ...(opts.workspaceIdHeader ? { workspaceIdHeader: opts.workspaceIdHeader } : {}),
    ...(opts.autoResume !== undefined ? { autoResume: opts.autoResume } : {}),
  });
  const workspaceId = await createWorkspace(user.token, fake.controllerId, {
    ...(opts.workspaceIdHeader ? { workspaceIdHeader: opts.workspaceIdHeader } : {}),
  });
  await refreshAcpCapabilities(
    user.token,
    fake.controllerId,
    opts.headers ?? (opts.workspaceIdHeader ? { 'x-workspace-id': opts.workspaceIdHeader } : undefined),
  );
  const wf = await setupWorkflowWithBehavior(user.token, fake.controllerId, workspaceId, {
    behavior,
    includeReview: opts.includeReview,
    headers: opts.headers,
  });
  const cleanup = {
    fakes: [fake],
    instanceIds: [wf.instanceId],
    controllerIds: [fake.controllerId],
    workspaceIds: [workspaceId],
    tenantIds: [] as string[],
  };
  return { user, fake, workspaceId, wf, cleanup, headers: opts.headers };
}

export async function completeHumanNodeWithHeaders(
  token: string,
  instanceId: string,
  nodeId: string,
  input: string,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ completeHumanNode: any }>(
    COMPLETE_HUMAN_NODE_WITH_HEADERS,
    { instanceId, nodeId, input },
    token,
    headers,
  );
  return data.completeHumanNode;
}

export async function rejectNodeWithHeaders(
  token: string,
  instanceId: string,
  nodeId: string,
  reason: string,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ rejectNode: any }>(
    REJECT_NODE_WITH_HEADERS,
    { instanceId, nodeId, reason },
    token,
    headers,
  );
  return data.rejectNode;
}

export async function restartNodeWithHeaders(
  token: string,
  instanceId: string,
  nodeId: string,
  agentConfig?: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ restartNode: any }>(
    RESTART_NODE_WITH_HEADERS,
    { instanceId, nodeId, ...(agentConfig ? { agentConfig } : {}) },
    token,
    headers,
  );
  return data.restartNode;
}

export async function failNodeWithHeaders(
  token: string,
  instanceId: string,
  nodeId: string,
  reason: string,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ failNode: any }>(
    FAIL_NODE_WITH_HEADERS,
    { instanceId, nodeId, reason },
    token,
    headers,
  );
  return data.failNode;
}

export async function deleteWorkflowInstanceWithHeaders(
  token: string,
  instanceId: string,
  headers?: Record<string, string>,
): Promise<boolean> {
  const data = await gql<{ deleteWorkflowInstance: boolean }>(
    DELETE_WORKFLOW_INSTANCE_WITH_HEADERS,
    { id: instanceId },
    token,
    headers,
  );
  return data.deleteWorkflowInstance;
}

export async function querySessionStatusWithHeaders(
  token: string,
  sessionId: string,
  headers?: Record<string, string>,
): Promise<string | null> {
  const data = await gql<{ session: { status: string } | null }>(
    SESSION_STATUS_WITH_HEADERS,
    { id: sessionId },
    token,
    headers,
  );
  return data.session?.status ?? null;
}

export async function waitSessionStatusWithHeaders(
  token: string,
  sessionId: string,
  statuses: string[],
  timeoutMs = 20_000,
  headers?: Record<string, string>,
): Promise<string> {
  return waitFor(
    async () => {
      const status = await querySessionStatusWithHeaders(token, sessionId, headers);
      return status && statuses.includes(status) ? status : undefined;
    },
    timeoutMs,
    `session ${sessionId} status in [${statuses.join(',')}]`,
  );
}

export async function waitNodeWithHeaders(
  token: string,
  instanceId: string,
  nodeId: string,
  predicate: (node: any) => boolean,
  timeoutMs = 20_000,
  label?: string,
  headers?: Record<string, string>,
): Promise<any> {
  return waitFor(
    async () => {
      const node = await queryWorkflowNode(token, instanceId, nodeId, headers);
      return node && predicate(node) ? node : undefined;
    },
    timeoutMs,
    label ?? `node ${nodeId} predicate`,
  );
}

export async function startWorkflowToAi(
  token: string,
  fake: RaceFakeController,
  wf: CompactWorkflow,
): Promise<{
  execSessionId: string;
  execSessionToken: string;
  execNodeId: string;
  inputNodeId: string;
}> {
  const headers = wf.headers;
  const startBaseline = fake.starts.length;
  await completeHumanNodeWithHeaders(token, wf.instanceId, wf.inputNodeId, '开始执行', headers);
  const start = await waitFor(
    () => (fake.starts.slice(startBaseline).find((entry) => entry.sessionId) as any) ?? undefined,
    20_000,
    `acp:start for workflow ${wf.instanceId}`,
  );
  ackAcpStart(fake, start);
  const execSessionId = String(start.sessionId);
  await waitNodeWithHeaders(
    token,
    wf.instanceId,
    wf.execNodeId,
    (node) => node.status === 'RUNNING' && String(node.sessionId) === execSessionId,
    20_000,
    'exec RUNNING',
    headers,
  );
  await waitSessionStatusWithHeaders(token, execSessionId, ['idling'], 20_000, headers).catch(() => undefined);
  const execSessionToken = start.mcpEndpoint?.token ?? latestSessionToken(fake, execSessionId);
  return { execSessionId, execSessionToken, execNodeId: wf.execNodeId, inputNodeId: wf.inputNodeId };
}

export async function startWorkflowToReview(
  token: string,
  fake: RaceFakeController,
  wf: CompactWorkflow,
): Promise<{
  execSessionId: string;
  execSessionToken: string;
  execNodeId: string;
  inputNodeId: string;
  reviewNodeId: string;
}> {
  if (!wf.reviewNodeId) throw new Error('workflow has no review node');
  const activated = await startWorkflowToAi(token, fake, wf);
  const result = await callWorkflowTool(
    fake,
    activated.execSessionToken,
    activated.execSessionId,
    'completeCurrentNode',
    { artifacts: [{ title: '执行结果', value: '初版结果' }] },
  );
  if (result.isError) {
    throw new Error(`completeCurrentNode failed: ${result.text}`);
  }
  await waitNodeWithHeaders(
    token,
    wf.instanceId,
    wf.reviewNodeId,
    (node) => node.status === 'RUNNING',
    20_000,
    'review RUNNING',
    wf.headers,
  );
  return { ...activated, reviewNodeId: wf.reviewNodeId };
}

export function latestSessionToken(fake: RaceFakeController, sessionId: string): string {
  const fromResume = [...fake.resumes]
    .reverse()
    .find((entry) => String(entry.sessionId) === sessionId && entry.mcpEndpoint?.token);
  if (fromResume?.mcpEndpoint?.token) return String(fromResume.mcpEndpoint.token);
  const fromStart = [...fake.starts]
    .reverse()
    .find((entry) => String(entry.sessionId) === sessionId && entry.mcpEndpoint?.token);
  if (fromStart?.mcpEndpoint?.token) return String(fromStart.mcpEndpoint.token);
  return fake.sessionToken(sessionId);
}

export function emitPromptStart(fake: RaceFakeController, sessionId: string): void {
  fake.emitPromptStart(sessionId);
}

export function emitPromptComplete(
  fake: RaceFakeController,
  sessionId: string,
  stopReason = 'end_turn',
): void {
  fake.emitPromptComplete(sessionId, stopReason);
}

export function emitSessionState(
  fake: RaceFakeController,
  sessionId: string,
  state: 'idle' | 'running' | 'requires_action',
  protocolVersion: 1 | 2 = 2,
): void {
  fake.client.emit('acp:session:state', {
    sessionId,
    state,
    ...(state === 'idle' ? { stopReason: 'end_turn' } : {}),
    protocolVersion,
  });
}

export interface EmitAssistantOutputPayload {
  kind?: 'text' | 'notice' | 'compaction' | 'subagent_text';
  text?: string;
  title?: string;
  description?: string;
  compactionId?: string;
  scopeSessionId?: string;
}

/** 经 fake 控制器 `acp:message` 驱动 controller-api 真实落库输出消息（仅覆盖可落库类型）。 */
export function emitAssistantOutput(
  fake: RaceFakeController,
  sessionId: string,
  payload: EmitAssistantOutputPayload = {},
): Record<string, unknown> {
  const kind = payload.kind ?? 'text';
  let message: Record<string, unknown>;
  let scopeSessionId: string | undefined;
  if (kind === 'notice') {
    message = {
      sessionUpdate: 'notice',
      severity: 'info',
      title: payload.title ?? '测试通知',
      description: payload.description ?? '测试通知描述',
    };
  } else if (kind === 'compaction') {
    message = {
      sessionUpdate: 'compaction_update',
      compactionId: payload.compactionId ?? `cmp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      status: 'in_progress',
      summary: [],
    };
  } else if (kind === 'subagent_text') {
    scopeSessionId = payload.scopeSessionId ?? `sub-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    message = {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: payload.text ?? '子会话输出' },
    };
  } else {
    message = {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: payload.text ?? '主会话输出' },
    };
  }
  const envelope: Record<string, unknown> = { sessionId, message };
  if (scopeSessionId) envelope.scopeSessionId = scopeSessionId;
  fake.client.emit('acp:message', envelope);
  return envelope;
}

export function acpMessageText(row: { content?: unknown }): string {
  const content = row?.content as any;
  if (typeof content === 'string') {
    try {
      const parsed = JSON.parse(content);
      if (typeof parsed?.content?.text === 'string') return parsed.content.text;
      if (Array.isArray(parsed?.content)) {
        return parsed.content.map((b: any) => (typeof b?.text === 'string' ? b.text : '')).join('');
      }
      return content;
    } catch {
      return content;
    }
  }
  if (typeof content?.content?.text === 'string') return content.content.text;
  if (Array.isArray(content?.content)) {
    return content.content.map((b: any) => (typeof b?.text === 'string' ? b.text : '')).join('');
  }
  try {
    return JSON.stringify(content ?? '');
  } catch {
    return '';
  }
}

export async function readAcpMessages(sessionId: string): Promise<AcpMessageRow[]> {
  const db = await getDb();
  const rows = await db
    .collection('acpmessages')
    .find({ sessionId: oid(sessionId) })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();
  return rows.map((row: any) => ({
    _id: row._id,
    id: String(row._id),
    sessionId: row.sessionId,
    direction: row.direction,
    type: row.type,
    content: row.content,
    subagentId: row.subagentId ?? null,
    createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(row.createdAt),
    text: acpMessageText(row),
  }));
}

export function inputMessages(messages: AcpMessageRow[]): AcpMessageRow[] {
  return messages.filter((m) => m.direction === 'input');
}

export function findInputMatching(
  messages: AcpMessageRow[],
  matcher: string | ((text: string) => boolean),
): AcpMessageRow[] {
  const matches = typeof matcher === 'string'
    ? (text: string) => text.includes(matcher)
    : matcher;
  return inputMessages(messages).filter((m) => matches(m.text));
}

export async function countInputContaining(
  sessionId: string,
  matcher: string | ((text: string) => boolean),
): Promise<number> {
  return findInputMatching(await readAcpMessages(sessionId), matcher).length;
}

export async function waitForPromptInput(
  sessionId: string,
  matcher: string | ((text: string) => boolean),
  timeoutMs = 15_000,
  label = 'prompt input',
): Promise<AcpMessageRow> {
  return waitFor(
    async () => {
      const messages = await readAcpMessages(sessionId);
      const found = findInputMatching(messages, matcher)[0];
      return found ?? undefined;
    },
    timeoutMs,
    label,
  );
}

export async function waitForInputCount(
  sessionId: string,
  predicate: (messages: AcpMessageRow[]) => boolean,
  timeoutMs = 15_000,
  label = 'input messages',
): Promise<AcpMessageRow[]> {
  return waitFor(
    async () => {
      const messages = await readAcpMessages(sessionId);
      return predicate(messages) ? messages : undefined;
    },
    timeoutMs,
    label,
  );
}

export async function getExpectedCompactCommand(): Promise<string> {
  if (!HAS_MONGO) return '/compact';
  try {
    const db = await getDb();
    const doc = await db.collection('harnessconfigs').findOne({ harnessKey: 'opencode' });
    const command = typeof doc?.compactCommand === 'string' ? doc.compactCommand.trim() : '';
    return command || '/compact';
  } catch {
    return '/compact';
  }
}

export function isCompactCommandText(text: string, compactCommand: string): boolean {
  return text.trim() === compactCommand.trim();
}

export async function readNodeDb(instanceId: string, nodeId: string): Promise<any | null> {
  return readWorkflowNodeDb(instanceId, nodeId);
}

// ---------------------------------------------------------------------------
// 结构不变的轻量断言基线（API Spec §2.3 assertNoNewSchemaFields）
// 仅作为「新增字段/信封键」守卫：响应/信封/内省字段必须全部落在既有允许键集合内。
// ---------------------------------------------------------------------------

export const BASELINE_WORKFLOW_NODE_FIELDS = [
  'id',
  'nodeKey',
  'type',
  'name',
  'description',
  'status',
  'stage',
  'sessionId',
  'prompts',
  'artifactTitles',
  'agentConfig',
  'requiresWorktree',
  'dependsOn',
  'linkUpstreamPullRequest',
  'reworkSessionBehavior',
  'reworkCompactOriginalContext',
  'resumeSessionBehavior',
  'resumeCompactOriginalContext',
  'sortOrder',
  'createdAt',
  'startedAt',
  'reworkedAt',
  'reworkCount',
  'retryCount',
  'nextRetryAt',
  'rejectInfo',
  'failInfo',
  'tokenUsage',
  'queuedAt',
  'queuePosition',
] as const;

export const BASELINE_WORKFLOW_INSTANCE_FIELDS = [
  'resourceScope',
  'resourceScopeRelation',
  'isolationMode',
  'resourceUnreleased',
  'id',
  'configuredWorkflowId',
  'controllerId',
  'workingDirectoryId',
  'workspaceId',
  'resourceWorkspaceId',
  'name',
  'currentNodeNames',
  'lastNodeName',
  'lastNodeStatus',
  'archived',
  'workflowWorktreePath',
  'workflowWorktreeBranch',
  'nodes',
  'blackboard',
  'blackboardTrash',
  'additionalPrompts',
  'pullRequestLinks',
  'pendingInteractionSessionIds',
  'unavailableReason',
  'continuationHistory',
  'workingDirectory',
  'workspace',
  'controller',
  'createdAt',
  'updatedAt',
] as const;

export const BASELINE_ACP_MESSAGE_FIELDS = [
  'id',
  'sessionId',
  'direction',
  'type',
  'content',
  'metadata',
  'messageId',
  'subagentId',
  'subagentPath',
  'checkpointId',
  'reverted',
  'createdAt',
] as const;

export const BASELINE_SESSION_STATUS_KEYS = [
  'sessionId',
  'status',
  'error',
  'statusSeq',
  'modes',
  'currentModeId',
  'currentModel',
  'availableModels',
  'currentModelId',
  'configOptions',
  'promptCompleted',
  'promptStarted',
  'requiresAction',
  'initialConfigError',
  'title',
  'configOptionError',
  'providerAccessMode',
  'reason',
  'protocolMode',
  'activePtyId',
  'cliAttention',
  'cliAttentionEdge',
  'cliAttentionSeq',
  'cliAttentionActive',
  'cliAttentionMessage',
  'protocolVersionMismatch',
  '_meta',
] as const;

export const BASELINE_SESSION_STATUS_VALUES = [
  'creating',
  'connecting',
  'idling',
  'running',
  'disconnected',
  'ended',
  'removed',
] as const;

/** 响应/信封字段必须全部落在既有允许键集合内（发现任何新键即失败并给出字段名）。 */
export function assertNoNewSchemaFields(
  actual: Record<string, unknown> | null | undefined,
  allowedKeys: readonly string[],
  label: string,
): void {
  expect(actual, `${label} should be an object`).toBeTruthy();
  const actualKeys = Object.keys(actual ?? {});
  const extraKeys = actualKeys.filter((key) => !allowedKeys.includes(key));
  expect(extraKeys, `${label} has unexpected new fields: ${extraKeys.join(', ')}`).toEqual([]);
}

/** GraphQL 内省字段列表与既有允许字段对比（新增字段即失败）。 */
export function assertAllowedFieldList(
  actualFields: readonly string[],
  allowedKeys: readonly string[],
  label: string,
): void {
  const extraFields = actualFields.filter((field) => !allowedKeys.includes(field));
  expect(extraFields, `${label} schema has unexpected new fields: ${extraFields.join(', ')}`).toEqual([]);
}

/** session:status 信封：不得出现新键/新状态值/新事件名（如 compact*）。 */
export function assertSessionStatusEnvelope(
  payload: Record<string, unknown>,
  label = 'session:status envelope',
): void {
  assertNoNewSchemaFields(payload, BASELINE_SESSION_STATUS_KEYS, label);
  expect(BASELINE_SESSION_STATUS_VALUES).toContain(payload.status as (typeof BASELINE_SESSION_STATUS_VALUES)[number]);
  const newEventishKeys = Object.keys(payload).filter((key) => /compact|watchdog|activityWatch|flowId|^event$/i.test(key));
  expect(newEventishKeys, `${label} has unexpected event fields: ${newEventishKeys.join(', ')}`).toEqual([]);
}
