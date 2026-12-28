import {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  HAS_REDIS,
  addTeamMember,
  archiveWorkflowInstance,
  assertRequiredEnv,
  callAdminTool,
  callWorkflowTool,
  closeSession,
  completeHumanNode,
  continueWorkflowInstance,
  createFrontUser,
  createTeamWorkspaceFixture,
  createUser,
  createWorkspace,
  deleteWorkflowInstance,
  failNode,
  getDb,
  getRedis,
  gql,
  gqlError,
  gqlRaw,
  homeWorkflowInstances,
  instantiateWorkflow,
  listWorkflowInstances,
  mcpCall,
  oid,
  queryController,
  queryControllers,
  querySession,
  queryWorkflowInstance,
  readControllerDoc,
  readSessionDoc,
  readWorkflowDoc,
  registerFakeController,
  rejectNode,
  renameWorkflowInstance,
  restartNode,
  setControllerStatus,
  setSessionStatus,
  setWorkflowFields,
  setupActiveWorkflow,
  simpleWorkflowNodes,
  sleep,
  waitFor,
  waitSessionIdling,
  workflowInstantiateInput,
  type FakeController,
  type FakeControllerOptions,
} from './workflow-resource-scope-support.js';
import {
  aiNode,
  cleanupFixtures as baseCleanupFixtures,
  createWorkflowWithNodes,
  humanNode,
  queryWorkflowNode,
  queryControllerConcurrency,
  setControllerMaxConcurrentWorkflows,
  waitControllerConcurrency,
  waitWorkflowNodeStatus,
  QUEUE_NODE_FIELDS,
} from './workflow-concurrency-queue-support.js';
import type Redis from 'ioredis';

export {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  HAS_REDIS,
  addTeamMember,
  aiNode,
  archiveWorkflowInstance,
  assertRequiredEnv,
  callAdminTool,
  callWorkflowTool,
  closeSession,
  completeHumanNode,
  continueWorkflowInstance,
  createFrontUser,
  createTeamWorkspaceFixture,
  createUser,
  createWorkspace,
  createWorkflowWithNodes,
  deleteWorkflowInstance,
  failNode,
  getDb,
  getRedis,
  gql,
  gqlError,
  gqlRaw,
  homeWorkflowInstances,
  humanNode,
  instantiateWorkflow,
  listWorkflowInstances,
  mcpCall,
  oid,
  queryController,
  queryControllerConcurrency,
  queryControllers,
  querySession,
  queryWorkflowInstance,
  queryWorkflowNode,
  readControllerDoc,
  readSessionDoc,
  readWorkflowDoc,
  registerFakeController,
  rejectNode,
  renameWorkflowInstance,
  restartNode,
  setControllerMaxConcurrentWorkflows,
  setControllerStatus,
  setSessionStatus,
  setWorkflowFields,
  setupActiveWorkflow,
  simpleWorkflowNodes,
  sleep,
  waitControllerConcurrency,
  waitFor,
  waitSessionIdling,
  waitWorkflowNodeStatus,
  workflowInstantiateInput,
  type FakeController,
  type FakeControllerOptions,
};

/** 与 workflow-resource-scope-support 的 FakeController 同体，但 autoAckAcp=false 手动控制回执 */
export type RaceFakeController = FakeController;

export async function registerRaceFakeController(
  token: string,
  tag: string,
  opts: FakeControllerOptions = {},
): Promise<RaceFakeController> {
  const fake = await registerFakeController(token, tag, {
    autoAckAcp: false,
    isGitRepo: true,
    ...opts,
  });
  await setControllerMaxConcurrentWorkflows(
    token,
    fake.controllerId,
    100,
    opts.workspaceIdHeader ? { 'x-workspace-id': opts.workspaceIdHeader } : undefined,
  );
  return fake;
}

function resolveRequest<T extends { requestId: string; sessionId: string }>(
  list: T[],
  requestOrId: string | T,
): T {
  if (typeof requestOrId === 'string') {
    const found = [...list].reverse().find((item) => item.requestId === requestOrId);
    if (!found) throw new Error(`no acp request with requestId ${requestOrId}`);
    return found;
  }
  return requestOrId;
}

export function ackAcpStart(
  fake: RaceFakeController,
  requestOrId: string | { requestId: string; sessionId: string },
): void {
  const request = resolveRequest(fake.starts, requestOrId);
  fake.client.emit('acp:start:result', {
    requestId: request.requestId,
    sessionId: request.sessionId,
    success: true,
    externalSessionId: `ext_${fake.tag}_${request.sessionId}`,
    modes: [],
    configOptions: [],
    capabilities: { protocolVersion: 2, agentInfo: { name: 'fake', version: '2.30.0' } },
  });
}

export function ackAcpResume(
  fake: RaceFakeController,
  requestOrId: string | { requestId: string; sessionId: string },
): void {
  const request = resolveRequest(fake.resumes, requestOrId);
  fake.client.emit('acp:resume:result', {
    requestId: request.requestId,
    sessionId: request.sessionId,
    success: true,
    modes: [],
    configOptions: [],
  });
}

export function failAcpResume(
  fake: RaceFakeController,
  requestOrId: string | { requestId: string; sessionId: string },
  error = 'ACP_RESUME_FAILED',
): void {
  const request = resolveRequest(fake.resumes, requestOrId);
  fake.client.emit('acp:resume:result', {
    requestId: request.requestId,
    sessionId: request.sessionId,
    success: false,
    error,
  });
}

export function ackAcpStop(fake: RaceFakeController, data: { sessionId: string; reason?: string }): void {
  fake.client.emit('acp:stopped', { sessionId: data.sessionId, reason: data.reason ?? 'user_close' });
}

export function setFailWorktreeAdd(fake: RaceFakeController, enabled: boolean): void {
  fake.flags.failWorktreeAdd = enabled;
}

export async function publishSessionStatus(
  redis: Redis,
  sessionId: string,
  status: string,
  error?: string,
): Promise<void> {
  await redis.publish(
    'session:status',
    JSON.stringify({ sessionId, status, ...(error ? { error } : {}) }),
  );
}

export async function patchWorkflowNode(
  instanceId: string,
  nodeId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const db = await getDb();
  const set: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) set[`nodes.$[n].${key}`] = value;
  await db.collection('workflowinstances').updateOne(
    { _id: oid(instanceId) },
    { $set: set },
    { arrayFilters: [{ 'n.nodeId': nodeId }] },
  );
}

export async function unsetWorkflowNodeField(
  instanceId: string,
  nodeId: string,
  field: string,
): Promise<void> {
  const db = await getDb();
  await db.collection('workflowinstances').updateOne(
    { _id: oid(instanceId) },
    { $unset: { [`nodes.$[n].${field}`]: '' } },
    { arrayFilters: [{ 'n.nodeId': nodeId }] },
  );
}

export async function readWorkflowNodeDb(
  instanceId: string,
  nodeId: string,
): Promise<any | null> {
  const doc = await readWorkflowDoc(instanceId);
  return (doc?.nodes ?? []).find((node: any) => node.nodeId === nodeId) ?? null;
}

export async function getWorkflowNode(
  token: string,
  instanceId: string,
  nodeId: string,
): Promise<any | null> {
  return queryWorkflowNode(token, instanceId, nodeId);
}

export async function waitWorkflowNode(
  token: string,
  instanceId: string,
  nodeId: string,
  predicate: (node: any) => boolean,
  timeoutMs = 30_000,
  label?: string,
  headers?: Record<string, string>,
): Promise<any> {
  return waitFor(
    async () => {
      const node = await queryWorkflowNode(token, instanceId, nodeId, headers);
      return node && predicate(node) ? node : undefined;
    },
    timeoutMs,
    label ?? `workflow node ${nodeId} predicate`,
  );
}

export const SESSION_MESSAGES_QUERY = `
  query SessionMessages($sessionId: ID!, $limit: Int) {
    sessionMessages(sessionId: $sessionId, limit: $limit) {
      id direction type content metadata createdAt
    }
  }
`;

export async function querySessionMessages(token: string, sessionId: string): Promise<any[]> {
  const data = await gql<{ sessionMessages: any[] }>(
    SESSION_MESSAGES_QUERY,
    { sessionId, limit: 100 },
    token,
  );
  return data.sessionMessages ?? [];
}

export function messageText(message: any): string {
  if (typeof message?.content === 'string') return message.content;
  try {
    return JSON.stringify(message?.content ?? '');
  } catch {
    return '';
  }
}

export function countFallbackPrompt(messages: any[]): number {
  return messages.filter((m) => {
    const text = messageText(m);
    return text.includes('系统检测到会话已结束') || text.includes('completeCurrentNode');
  }).length;
}

export function countIdleNudgePrompt(messages: any[]): number {
  return messages.filter((m) => messageText(m).includes('本轮执行已停止')).length;
}

export async function querySessionMessagesText(
  token: string,
  sessionId: string,
): Promise<string[]> {
  return (await querySessionMessages(token, sessionId)).map(messageText);
}

export async function countNodePromptMessages(
  sessionId: string,
  contentPattern: string,
): Promise<number> {
  const db = await getDb();
  const rows = await db
    .collection('acpmessages')
    .find({ sessionId: oid(sessionId) })
    .toArray();
  return rows.filter((row: any) => JSON.stringify(row.content ?? '').includes(contentPattern)).length;
}

export const TODO_LIST_QUERY = `
  query TodoList {
    getTodoList { id type priority title description isRead createdAt }
  }
`;

export async function listWorkflowInterventionTodos(
  token: string,
  filter?: { instanceName?: string; nodeName?: string },
): Promise<any[]> {
  const data = await gql<{ getTodoList: any[] }>(TODO_LIST_QUERY, undefined, token);
  return (data.getTodoList ?? [])
    .filter((todo) => todo.type === 'workflow_intervention')
    .filter((todo) => {
      if (filter?.instanceName && !String(todo.description ?? '').includes(filter.instanceName)) {
        return false;
      }
      if (filter?.nodeName && !String(todo.title ?? '').includes(filter.nodeName)) {
        return false;
      }
      return true;
    });
}

export async function countTodos(token: string): Promise<number> {
  const data = await gql<{ getTodoList: any[] }>(TODO_LIST_QUERY, undefined, token);
  return data.getTodoList?.length ?? 0;
}

export const RESUME_SESSION_MUTATION = `
  mutation ResumeSession($id: ID!) {
    resumeSession(id: $id) { success status error }
  }
`;

export const SEND_SESSION_MESSAGE_MUTATION = `
  mutation SendSessionMessage($sessionId: ID!, $content: String!, $type: AcpMessageType = text) {
    sendSessionMessage(sessionId: $sessionId, content: $content, type: $type) { id direction type }
  }
`;

export async function resumeSession(
  token: string,
  sessionId: string,
): Promise<{ success: boolean; status: string; error?: string | null }> {
  const data = await gql<{ resumeSession: any }>(RESUME_SESSION_MUTATION, { id: sessionId }, token);
  return data.resumeSession;
}

export async function sendSessionMessage(
  token: string,
  sessionId: string,
  content: string,
): Promise<any> {
  const data = await gql<{ sendSessionMessage: any }>(
    SEND_SESSION_MESSAGE_MUTATION,
    { sessionId, content, type: 'text' },
    token,
  );
  return data.sendSessionMessage;
}

export async function waitSessionIdlingWithHeaders(
  token: string,
  sessionId: string,
  headers: Record<string, string>,
  timeoutMs = 20_000,
): Promise<void> {
  await waitFor(
    async () => {
      const data = await gql<{ session: any | null }>(
        `query SessionWithWorkspace($id: ID!) { session(id: $id) { id status } }`,
        { id: sessionId },
        token,
        headers,
      );
      return data.session?.status === 'idling' ? true : undefined;
    },
    timeoutMs,
    `session ${sessionId} idling (workspace scoped)`,
  );
}

export async function waitWorkflowInstanceNodeBySessionId(
  token: string,
  instanceId: string,
  predicate: (node: any) => boolean,
  timeoutMs = 30_000,
  label?: string,
): Promise<any> {
  return waitFor(
    async () => {
      const instance = await queryWorkflowInstance(token, instanceId);
      const node = instance?.nodes?.find(predicate);
      return node && predicate(node) ? node : undefined;
    },
    timeoutMs,
    label ?? `workflow instance ${instanceId} node by session`,
  );
}

/**
 * 手动激活 H→AI 工作流到 AI RUNNING/idling（autoAckAcp=false 时由调用方显式 ack start）。
 */
export async function activateWorkflowWithManualAck(
  token: string,
  fake: RaceFakeController,
  workspaceId: string,
  opts: {
    name?: string;
    nodes?: any[];
    isolationMode?: 'SHARED' | 'SUB_WORKER';
    humanInput?: string;
    ackStart?: boolean;
    timeoutMs?: number;
    headers?: Record<string, string>;
  } = {},
): Promise<{ instanceId: string; humanNodeId: string; aiNodeId: string; sessionId: string; instanceName: string }> {
  const headers = opts.headers;
  const instance = await createWorkflowWithNodes(
    token,
    fake,
    workspaceId,
    opts.nodes ?? [humanNode(), aiNode({ dependsOn: ['human'] })],
    opts.name,
    headers,
  );
  const human = instance.nodes.find((n: any) => n.type === 'HUMAN');
  const ai = instance.nodes.find((n: any) => n.type === 'AI');
  const startBaseline = fake.starts.length;
  await gql(
    `mutation CompleteHumanRaw($instanceId: ID!, $nodeId: ID!, $input: String) {
      completeHumanNode(instanceId: $instanceId, nodeId: $nodeId, input: $input) { id status }
    }`,
    { instanceId: instance.id, nodeId: human.id, input: opts.humanInput ?? '开始执行' },
    token,
    headers,
  );
  const start = await waitFor(
    () => (fake.starts.slice(startBaseline).find((entry) => entry.sessionId) as any) ?? undefined,
    opts.timeoutMs ?? 20_000,
    `acp:start for workflow ${instance.id}`,
  );
  if (opts.ackStart !== false) {
    ackAcpStart(fake, start);
  }
  const node = await waitWorkflowNode(
    token,
    instance.id,
    ai.id,
    (n) => n.status === 'RUNNING' && String(n.sessionId) === String(start.sessionId),
    opts.timeoutMs ?? 20_000,
    `AI node RUNNING for workflow ${instance.id}`,
    headers,
  );
  await waitSessionIdling(token, String(node.sessionId), 20_000).catch(() => undefined);
  return {
    instanceId: instance.id,
    humanNodeId: human.id,
    aiNodeId: ai.id,
    sessionId: String(node.sessionId),
    instanceName: instance.name,
  };
}

export async function cleanupRaceFixtures(input: {
  fakes?: RaceFakeController[];
  instanceIds?: string[];
  controllerIds?: string[];
  controllerKeyIds?: string[];
  workspaceIds?: string[];
  tenantIds?: string[];
  sessionIds?: string[];
}): Promise<void> {
  const db = HAS_MONGO ? await getDb().catch(() => null) : null;
  try {
    if (db && (input.instanceIds?.length || input.sessionIds?.length)) {
      const dbInstanceIds = (input.instanceIds ?? []).map((id) => oid(id));
      const sessionIds = new Set((input.sessionIds ?? []).map(String));
      if (dbInstanceIds.length > 0) {
        const docs = await db
          .collection('workflowinstances')
          .find({ _id: { $in: dbInstanceIds } })
          .project({ userId: 1, nodes: 1 })
          .toArray();
        for (const doc of docs) {
          for (const node of doc.nodes ?? []) {
            if (node?.sessionId) sessionIds.add(String(node.sessionId));
          }
        }
        const sessions = await db
          .collection('sessions')
          .find({ workflowInstanceId: { $in: dbInstanceIds } })
          .project({ _id: 1 })
          .toArray();
        for (const session of sessions) sessionIds.add(String(session._id));
        for (const doc of docs) {
          if (!doc.userId) continue;
          await db.collection('todos').deleteMany({
            userId: doc.userId,
            type: 'workflow_intervention',
          });
        }
      }
      if (sessionIds.size > 0) {
        const objectIds = [...sessionIds].filter((id) => /^[a-fA-F0-9]{24}$/.test(id)).map((id) => oid(id));
        if (objectIds.length > 0) {
          await db.collection('acpmessages').deleteMany({ sessionId: { $in: objectIds } });
          await db.collection('sessions').deleteMany({
            $or: [
              { _id: { $in: objectIds } },
              ...(input.instanceIds?.length
                ? [{ workflowInstanceId: { $in: input.instanceIds.map((id) => oid(id)) } }]
                : []),
            ],
          });
        }
      }
    }
  } catch {
    // cleanup best-effort; baseCleanup handles primary fixtures
  }
  await baseCleanupFixtures({
    instanceIds: input.instanceIds,
    controllerIds: input.controllerIds,
    controllerKeyIds: input.controllerKeyIds,
    workspaceIds: input.workspaceIds,
    tenantIds: input.tenantIds,
    fakes: input.fakes,
  });
}

export const RESTART_NODE_REQUEST_MUTATION = `
  mutation RestartNodeRaw($instanceId: ID!, $nodeId: ID!, $agentConfig: AgentNodeConfigInput) {
    restartNode(instanceId: $instanceId, nodeId: $nodeId, agentConfig: $agentConfig) {
      ${QUEUE_NODE_FIELDS}
      sessionId
    }
  }
`;

export async function restartNodeRequest(
  token: string,
  instanceId: string,
  nodeId: string,
  agentConfig?: Record<string, unknown> | null,
  headers?: Record<string, string>,
): Promise<{ data: any | null; errors: Array<{ message: string }> }> {
  const body = await gqlRaw<{ restartNode: any }>(
    RESTART_NODE_REQUEST_MUTATION,
    { instanceId, nodeId, ...(agentConfig ? { agentConfig } : {}) },
    token,
    headers,
  );
  return {
    data: body.data?.restartNode ?? null,
    errors: body.errors ?? [],
  };
}

export async function refreshAcpCapabilities(
  token: string,
  controllerId: string,
  headers?: Record<string, string>,
): Promise<string[]> {
  const data = await gql<{ refreshAcpCapabilities: Array<{ type: string; available: boolean }> }>(
    `mutation RefreshAcpCapabilities($controllerId: ID!) {
      refreshAcpCapabilities(controllerId: $controllerId) { type available }
    }`,
    { controllerId },
    token,
    headers,
  );
  return (data.refreshAcpCapabilities ?? [])
    .filter((item) => item.available)
    .map((item) => item.type);
}

export async function queryWorkflowInstanceRequest(
  token: string,
  id: string,
  headers?: Record<string, string>,
): Promise<{ instance: any | null; errors: Array<{ message: string }> }> {
  const body = await gqlRaw<{ workflowInstance: any | null }>(
    `query WorkflowInstanceReq($id: ID!) {
      workflowInstance(id: $id) {
        id name currentNodeNames
        nodes { ${QUEUE_NODE_FIELDS} }
      }
    }`,
    { id },
    token,
    headers,
  );
  return { instance: body.data?.workflowInstance ?? null, errors: body.errors ?? [] };
}

export async function failNodeRequest(
  token: string,
  instanceId: string,
  nodeId: string,
  reason?: string,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ failNode: any }>(
    `mutation FailNodeRaw($instanceId: ID!, $nodeId: ID!, $reason: String) {
      failNode(instanceId: $instanceId, nodeId: $nodeId, reason: $reason) {
        ${QUEUE_NODE_FIELDS}
      }
    }`,
    { instanceId, nodeId, reason: reason ?? '人工失败' },
    token,
    headers,
  );
  return data.failNode;
}
