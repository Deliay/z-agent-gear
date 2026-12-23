import {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  addTeamMember,
  archiveWorkflowInstance,
  assertRequiredEnv,
  callAdminTool,
  callWorkflowTool,
  completeHumanNode,
  continueWorkflowInstance,
  createTeamWorkspaceFixture,
  createUser,
  createWorkspace,
  deleteWorkflowInstance,
  failNode,
  getDb,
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
  queryWorkflowInstance,
  readControllerDoc,
  readWorkflowDoc,
  registerFakeController,
  setupActiveWorkflow,
  rejectNode,
  renameWorkflowInstance,
  restartNode,
  setControllerStatus,
  setWorkflowFields,
  simpleWorkflowNodes,
  sleep,
  waitFor,
  waitSessionIdling,
  workflowInstantiateInput,
  type FakeController,
  type FakeControllerOptions,
} from './workflow-resource-scope-support.js';

export {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  addTeamMember,
  archiveWorkflowInstance,
  assertRequiredEnv,
  callAdminTool,
  callWorkflowTool,
  completeHumanNode,
  continueWorkflowInstance,
  createTeamWorkspaceFixture,
  createUser,
  createWorkspace,
  deleteWorkflowInstance,
  failNode,
  getDb,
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
  queryWorkflowInstance,
  readControllerDoc,
  readWorkflowDoc,
  registerFakeController,
  setupActiveWorkflow,
  rejectNode,
  renameWorkflowInstance,
  restartNode,
  setControllerStatus,
  setWorkflowFields,
  simpleWorkflowNodes,
  sleep,
  waitFor,
  waitSessionIdling,
  workflowInstantiateInput,
  type FakeController,
  type FakeControllerOptions,
};

const CONCURRENCY_FIELDS = `
  maxConcurrentWorkflows
  workflowConcurrency {
    maxConcurrentWorkflows
    activeWorkflowCount
    queuedWorkflowCount
    slotsAvailable
    queue { workflowInstanceId workflowInstanceName queuedAt position }
  }
`;

export async function queryControllerConcurrency(
  token: string,
  controllerId: string,
  headers?: Record<string, string>,
): Promise<any | null> {
  const data = await gql<{ controller: any | null }>(
    `query ControllerConcurrency($id: ID!) { controller(id: $id) { id name status ${CONCURRENCY_FIELDS} } }`,
    { id: controllerId },
    token,
    headers,
  );
  return data.controller;
}

export async function setControllerMaxConcurrentWorkflows(
  token: string,
  controllerId: string,
  maxConcurrentWorkflows: number,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ setControllerMaxConcurrentWorkflows: any }>(
    `mutation SetControllerMaxConcurrentWorkflows($controllerId: ID!, $maxConcurrentWorkflows: Int!) {
      setControllerMaxConcurrentWorkflows(controllerId: $controllerId, maxConcurrentWorkflows: $maxConcurrentWorkflows) {
        id ${CONCURRENCY_FIELDS}
      }
    }`,
    { controllerId, maxConcurrentWorkflows },
    token,
    headers,
  );
  return data.setControllerMaxConcurrentWorkflows;
}

export const QUEUE_NODE_FIELDS = `
  id nodeKey type name status stage sessionId dependsOn
  queuedAt queuePosition startedAt reworkedAt reworkCount retryCount nextRetryAt
  rejectInfo { reason fromNodeId at }
  failInfo { reason source at }
  agentConfig { acpServerType modeId modelId initNewWorktree }
`;

export async function queryWorkflowNode(
  token: string,
  instanceId: string,
  nodeId: string,
  headers?: Record<string, string>,
): Promise<any | null> {
  const data = await gql<{ workflowInstance: any | null }>(
    `query WorkflowNodeQuery($id: ID!) {
      workflowInstance(id: $id) {
        id name controllerId currentNodeNames lastNodeName lastNodeStatus archived
        nodes { ${QUEUE_NODE_FIELDS} }
      }
    }`,
    { id: instanceId },
    token,
    headers,
  );
  return data.workflowInstance?.nodes.find((node: any) => node.id === nodeId) ?? null;
}

export async function waitWorkflowNodeStatus(
  token: string,
  instanceId: string,
  nodeId: string,
  statuses: string[],
  timeoutMs = 30_000,
  label?: string,
): Promise<any> {
  return waitFor(
    async () => {
      const node = await queryWorkflowNode(token, instanceId, nodeId);
      return node && statuses.includes(node.status) ? node : undefined;
    },
    timeoutMs,
    label ?? `node ${nodeId} status in [${statuses.join(',')}]`,
  );
}

export async function waitWorkflowNodeStatuses(
  token: string,
  instanceId: string,
  nodeId: string,
  statuses: string[],
  timeoutMs = 30_000,
): Promise<any> {
  return waitWorkflowNodeStatus(token, instanceId, nodeId, statuses, timeoutMs);
}

export async function createWorkflowWithNodes(
  token: string,
  fake: FakeController,
  workspaceId: string,
  nodes: any[],
  name?: string,
  headers?: Record<string, string>,
): Promise<any> {
  return instantiateWorkflow(
    token,
    workflowInstantiateInput({
      controllerId: fake.controllerId,
      workspaceId,
      name: name ?? `wcq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      nodes,
      createWorkflowWorktree: false,
      isolationMode: 'SHARED',
    }),
    headers,
  );
}

export function aiNode(overrides: Record<string, unknown> = {}): any {
  return {
    nodeKey: 'ai',
    type: 'AI',
    name: 'AI执行',
    stage: '阶段一',
    prompts: ['执行'],
    artifactTitles: ['结果'],
    dependsOn: [],
    requiresWorktree: false,
    agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
    ...overrides,
  };
}

export function humanNode(overrides: Record<string, unknown> = {}): any {
  return {
    nodeKey: 'human',
    type: 'HUMAN',
    name: '人类输入',
    stage: '阶段一',
    dependsOn: [],
    requiresWorktree: false,
    ...overrides,
  };
}

export async function waitControllerConcurrency(
  token: string,
  controllerId: string,
  predicate: (view: any) => boolean,
  label: string,
  timeoutMs = 30_000,
  headers?: Record<string, string>,
): Promise<any> {
  return waitFor(
    async () => {
      const view = await queryControllerConcurrency(token, controllerId, headers);
      return view && predicate(view) ? view : undefined;
    },
    timeoutMs,
    label,
  );
}

export async function getWorkflowQueueDoc(instanceId: string): Promise<any | null> {
  return readWorkflowDoc(instanceId);
}

export async function getControllerQueueDoc(instanceId: string): Promise<any | null> {
  return readWorkflowDoc(instanceId);
}

export async function setNodeFields(
  instanceId: string,
  nodeId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const db = await getDb();
  const set: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    set[`nodes.$[n].${key}`] = value;
  }
  await db
    .collection('workflowinstances')
    .updateOne(
      { _id: oid(instanceId) },
      { $set: set },
      { arrayFilters: [{ 'n.nodeId': nodeId }] },
    );
}

export async function expireQueueClaim(
  instanceId: string,
  expiresAt: Date = new Date(Date.now() - 10_000),
): Promise<void> {
  const db = await getDb();
  await db.collection('workflowinstances').updateOne(
    { _id: oid(instanceId) },
    { $set: { queueClaimExpiresAt: expiresAt } },
  );
}

export async function listAdminTools(
  fake: FakeController,
  token: string,
  sessionId: string,
): Promise<any[]> {
  const requestId = `wcq_tools_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('MCP tools/list timeout')), 30_000);
    const onResponse = (payload: { requestId: string; status: number; body: any }) => {
      if (payload.requestId !== requestId) return;
      clearTimeout(timer);
      fake.client.off('mcp:response', onResponse);
      const tools = payload.body?.result?.tools;
      if (payload.status !== 200 || !Array.isArray(tools)) {
        reject(new Error(`MCP tools/list failed: ${JSON.stringify(payload.body)}`));
        return;
      }
      resolve(tools);
    };
    fake.client.on('mcp:response', onResponse);
    fake.client.emit('mcp:request', {
      requestId,
      sessionId,
      serverName: 'agent-workflow-admin-tools',
      token,
      body: {
        jsonrpc: '2.0',
        id: Date.now(),
        method: 'tools/list',
        params: {},
      },
    });
  });
}

export async function cleanupFixtures(input: {
  token?: string;
  instanceIds?: string[];
  controllerIds?: string[];
  controllerKeyIds?: string[];
  workspaceIds?: string[];
  tenantIds?: string[];
  fakes?: FakeController[];
}): Promise<void> {
  for (const fake of input.fakes ?? []) {
    try {
      fake.disconnect();
    } catch {
      // ignore
    }
  }
  if (!HAS_MONGO) return;
  try {
    const db = await getDb();
    const controllerObjectIds = (input.controllerIds ?? []).map((id) => oid(id));
    const keyIds = new Set(input.controllerKeyIds ?? []);
    if (controllerObjectIds.length > 0) {
      const controllers = await db
        .collection('controllers')
        .find({ _id: { $in: controllerObjectIds } })
        .project({ keyId: 1 })
        .toArray();
      for (const controller of controllers) {
        if (controller.keyId) keyIds.add(String(controller.keyId));
      }
    }
    if (input.instanceIds && input.instanceIds.length > 0) {
      await db.collection('workflowinstances').deleteMany({ _id: { $in: input.instanceIds.map((id) => oid(id)) } });
      await db.collection('sessions').deleteMany({ workflowInstanceId: { $in: input.instanceIds } });
    }
    if (controllerObjectIds.length > 0) {
      await db.collection('workflowconcurrencystates').deleteMany({ controllerId: { $in: controllerObjectIds } });
      await db.collection('workingdirectories').deleteMany({ controllerId: { $in: controllerObjectIds } });
      await db.collection('controllerkeys').deleteMany({
        $or: [
          ...(keyIds.size > 0 ? [{ _id: { $in: [...keyIds].map((id) => oid(id)) } }] : []),
          { controllerId: { $in: controllerObjectIds } },
        ],
      });
      await db.collection('controllers').deleteMany({ _id: { $in: controllerObjectIds } });
    }
    if (input.workspaceIds && input.workspaceIds.length > 0) {
      await db.collection('workspaces').deleteMany({ _id: { $in: input.workspaceIds.map((id) => oid(id)) } });
    }
    if (input.tenantIds && input.tenantIds.length > 0) {
      const tenantObjectIds = input.tenantIds.map((id) => oid(id));
      await db.collection('tenantmembers').deleteMany({ tenantId: { $in: tenantObjectIds } });
      await db.collection('workspaces').deleteMany({ tenantId: { $in: tenantObjectIds } });
      await db.collection('tenants').deleteMany({ _id: { $in: tenantObjectIds } });
    }
  } catch {
    // cleanup best-effort
  }
}
