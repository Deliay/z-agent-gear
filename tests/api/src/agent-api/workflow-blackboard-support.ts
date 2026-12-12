/**
 * 黑板 updatedAt 投影 API 测试支撑（API-WFUX1~8）。
 *
 * 设计口径见 `docs/engineering/plan/20261211-feat-workflow-instance-ux-polish-api-spec.md`：
 * - 真实写入走引擎路径（`completeHumanNode`），直写 Mongo 仅用于「缺失/历史/重写时间」变体；
 * - 每个夹具使用独立用户与 fake controller，避免实例/映射互相污染；
 * - Mongo 直写一律整表 `$set blackboardUpdatedAt`，禁止点路径（键可能含 `.`）。
 */

import mongoose from 'mongoose';
import { Redis } from 'ioredis';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { createFrontUser } from '../support/front-users.js';

export const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
export const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:35273';
export const MONGODB_URI = process.env.MONGODB_URI ?? '';
export const HAS_MONGO = Boolean(MONGODB_URI);

const WORKFLOW_COLLECTION = 'workflowinstances';

export function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string): Promise<Response> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
}

export async function gqlData<T>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
): Promise<T> {
  const res = await gqlRequest(query, variables, token);
  const body = await res.json();
  if (body.errors) {
    throw new Error(`GraphQL errors: ${JSON.stringify(body.errors)}`);
  }
  return body.data as T;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor<T>(
  fn: () => Promise<T | undefined>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value !== undefined) return value;
    await sleep(300);
  }
  throw new Error(`Timeout waiting for ${label}`);
}

// ---------------------------------------------------------------------------
// GraphQL 文档
// ---------------------------------------------------------------------------

const CREATE_KEY = `
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) {
      key { id name }
      rawKey
    }
  }
`;

const CREATE_WORKSPACE = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) { id controllerId path }
  }
`;

const CREATE_WORKFLOW_TEMPLATE = `
  mutation CreateWorkflowTemplate($input: WorkflowTemplateInput!) {
    createWorkflowTemplate(input: $input) { id name }
  }
`;

const CONFIGURE_WORKFLOW = `
  mutation ConfigureWorkflow($templateId: ID!, $input: ConfigureWorkflowInput!) {
    configureWorkflow(templateId: $templateId, input: $input) { id }
  }
`;

const INSTANTIATE_WORKFLOW = `
  mutation InstantiateWorkflow($input: InstantiateWorkflowInput!) {
    instantiateWorkflow(input: $input) {
      id
      nodes { id type name status }
    }
  }
`;

const COMPLETE_HUMAN_NODE = `
  mutation CompleteHumanNode($instanceId: ID!, $nodeId: ID!, $input: String) {
    completeHumanNode(instanceId: $instanceId, nodeId: $nodeId, input: $input) {
      id nodeKey name status
    }
  }
`;

const REFRESH_ACP_CAPABILITIES = `
  mutation RefreshAcpCapabilities($controllerId: ID!) {
    refreshAcpCapabilities(controllerId: $controllerId) {
      type available
    }
  }
`;

export const BLACKBOARD_INSTANCE_QUERY = `
  query WorkflowInstanceBlackboard($id: ID!) {
    workflowInstance(id: $id) {
      id
      nodes { id type status }
      blackboard { key value updatedAt }
      blackboardTrash { key value updatedAt }
    }
  }
`;

export const BLACKBOARD_INSTANCES_QUERY = `
  query WorkflowInstancesBlackboard($workspaceId: ID!) {
    workflowInstances(workspaceId: $workspaceId) {
      items {
        id
        blackboard { key value updatedAt }
        blackboardTrash { key value updatedAt }
      }
      nextCursor
      hasNextPage
    }
  }
`;

export const HOME_WORKFLOW_INSTANCES_QUERY = `
  query HomeWorkflowInstances {
    homeOverview {
      workflowInstances {
        id
        lastNodeStatus
        unavailableReason
        nodes { id type status }
        blackboard { key value updatedAt }
      }
    }
  }
`;

export const HOME_WORKFLOW_INSTANCE_IDS_QUERY = `
  query HomeWorkflowInstanceIds {
    homeOverview {
      workflowInstances { id }
    }
  }
`;

// ---------------------------------------------------------------------------
// fake controller
// ---------------------------------------------------------------------------

export interface FakeController {
  client: ClientSocket;
  controllerId: string;
  disconnect: () => void;
}

const FAKE_CONTROLLER_HOME = '/home/fake';

async function registerFakeController(token: string, tag: string): Promise<FakeController> {
  const keyBody = await gqlData<{ createControllerKey: { rawKey: string } }>(
    CREATE_KEY,
    { input: { name: `wfux-${tag}-${Date.now()}`, type: 'local' } },
    token,
  );
  const rawKey = keyBody.createControllerKey.rawKey;

  const client = SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
  // 真实控制器每 30s 心跳续期（TTL 90s），单 fake 跑满套件须保活
  const heartbeat = setInterval(() => {
    if (client.connected) client.emit('heartbeat');
  }, 30_000);
  client.on('disconnect', () => clearInterval(heartbeat));

  client.on('acp:check', (data: { requestId: string }) => {
    client.emit('acp:check:result', {
      requestId: data.requestId,
      servers: [{ type: 'opencode', available: true, version: '1.0.0' }],
    });
  });
  client.on('git:check', (data: { requestId: string }) => {
    client.emit('git:check:result', { requestId: data.requestId, isGitRepo: false });
  });
  // 下游 AI 节点自动拉起：ack 成功后节点进入 RUNNING，避免实例卡在启动中
  client.on('acp:start', (data: { requestId: string; sessionId: string }) => {
    client.emit('acp:start:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      externalSessionId: `ext_wfux_${Date.now()}`,
    });
  });
  client.on('acp:stop', (data: { sessionId: string }) => {
    client.emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_close' });
  });

  const registered = new Promise<{ controllerId: string }>((resolve, reject) => {
    const timer = setTimeout(() => {
      client.disconnect();
      reject(new Error('Timeout registering fake controller'));
    }, 10_000);
    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      resolve(data);
    });
    client.once('error', (data: { message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Register failed: ${data.message}`));
    });
  });
  client.emit('register', {
    key: rawKey,
    hostname: `wfux-${tag}-host`,
    version: '2.0.0',
    homeDir: FAKE_CONTROLLER_HOME,
    platform: 'linux',
  });
  const regData = await registered;
  return {
    client,
    controllerId: regData.controllerId,
    disconnect: () => {
      clearInterval(heartbeat);
      client.disconnect();
    },
  };
}

let redis: Redis | null = null;

/** 清理能力缓存（新 controllerId 通常无缓存；REDIS_URL 缺省时跳过） */
async function flushCapabilityCache(controllerId: string): Promise<void> {
  if (!process.env.REDIS_URL) return;
  try {
    redis ??= new Redis(process.env.REDIS_URL, {
      enableOfflineQueue: false,
      retryStrategy: () => null,
      lazyConnect: true,
    });
    if (redis.status === 'wait') await redis.connect();
    await redis.del(`acp:capability:${controllerId}`);
  } catch {
    // 缓存不可用不影响「无缓存 → 现场探测」路径
  }
}

export function closeRedis(): void {
  redis?.disconnect();
  redis = null;
}

// ---------------------------------------------------------------------------
// fixture
// ---------------------------------------------------------------------------

interface SimpleInstance {
  id: string;
  nodes: Array<{ id: string; type: string; name: string; status: string }>;
}

export interface BlackboardFixture {
  token: string;
  controller: FakeController;
  workspaceId: string;
  instanceId: string;
  inputNodeId: string;
  /** 引擎真实写入的产物键：`${inputNodeId}-需求输入-产物-输入` */
  artifactKey: string;
  artifactValue: string;
  dispose: () => void;
}

export interface FixtureOptions {
  /** 是否完成人类节点（false 时保留 HUMAN READY / AI INITIALIZING，供索引分桶用例） */
  completeHuman?: boolean;
}

const ARTIFACT_VALUE = '做一个计算器';

export async function createBlackboardFixture(
  tag: string,
  options: FixtureOptions = {},
): Promise<BlackboardFixture> {
  const completeHuman = options.completeHuman ?? true;
  const { token } = await createFrontUser();

  const controller = await registerFakeController(token, tag);
  await flushCapabilityCache(controller.controllerId);

  const capability = await gqlData<{ refreshAcpCapabilities: Array<{ type: string; available: boolean }> }>(
    REFRESH_ACP_CAPABILITIES,
    { controllerId: controller.controllerId },
    token,
  );
  if (!capability.refreshAcpCapabilities.find((c) => c.type === 'opencode' && c.available)) {
    controller.disconnect();
    throw new Error('fake controller 未提供可用的 opencode 能力');
  }

  const templateInput = {
    name: `wfux-${tag}-${Date.now()}`,
    description: '黑板 updatedAt 投影 API 测试模板',
    nodes: [
      { nodeKey: 'input', type: 'HUMAN', name: '需求输入', stage: '阶段一', dependsOn: [], requiresWorktree: false },
      {
        nodeKey: 'exec',
        type: 'AI',
        name: 'AI执行',
        stage: '阶段一',
        prompts: ['阅读上游产物并完成执行'],
        artifactTitles: ['执行结果'],
        dependsOn: ['input'],
        requiresWorktree: false,
      },
    ],
  };

  const template = await gqlData<{ createWorkflowTemplate: { id: string } }>(
    CREATE_WORKFLOW_TEMPLATE,
    { input: templateInput },
    token,
  );

  const configured = await gqlData<{ configureWorkflow: { id: string } }>(
    CONFIGURE_WORKFLOW,
    {
      templateId: template.createWorkflowTemplate.id,
      input: {
        name: `wfux-${tag}-cfg-${Date.now()}`,
        controllerId: controller.controllerId,
        nodes: templateInput.nodes.map((node) => ({
          ...node,
          agentConfig:
            node.type === 'AI'
              ? { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false }
              : null,
        })),
      },
    },
    token,
  );

  const workspace = await gqlData<{ createWorkspace: { id: string } }>(
    CREATE_WORKSPACE,
    {
      input: {
        controllerId: controller.controllerId,
        path: `/tmp/wfux-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      },
    },
    token,
  );

  const instantiated = await gqlData<{ instantiateWorkflow: SimpleInstance }>(
    INSTANTIATE_WORKFLOW,
    {
      input: {
        source: 'CONFIGURED',
        configuredWorkflowId: configured.configureWorkflow.id,
        controllerId: controller.controllerId,
        workspaceId: workspace.createWorkspace.id,
        name: `wfux-${tag}-实例-${Date.now()}`,
        nodes: templateInput.nodes.map((node) => ({
          nodeKey: node.nodeKey,
          type: node.type,
          name: node.name,
          stage: node.stage,
          prompts: 'prompts' in node ? (node as { prompts?: string[] }).prompts : undefined,
          artifactTitles: 'artifactTitles' in node ? (node as { artifactTitles?: string[] }).artifactTitles : undefined,
          dependsOn: node.dependsOn,
          requiresWorktree: node.requiresWorktree,
          agentConfig:
            node.type === 'AI'
              ? { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false }
              : null,
        })),
      },
    },
    token,
  );

  const instance = instantiated.instantiateWorkflow;
  const inputNode = instance.nodes.find((node) => node.type === 'HUMAN');
  if (!inputNode) {
    controller.disconnect();
    throw new Error('实例化结果缺少 HUMAN 节点');
  }
  const artifactKey = `${inputNode.id}-需求输入-产物-输入`;

  if (completeHuman) {
    await gqlData(COMPLETE_HUMAN_NODE, { instanceId: instance.id, nodeId: inputNode.id, input: ARTIFACT_VALUE }, token);
    // 等待引擎真实写入黑板与 blackboardUpdatedAt
    await waitFor(
      async () => {
        const data = await gqlData<{ workflowInstance: { blackboard: Array<{ key: string }> } | null }>(
          BLACKBOARD_INSTANCE_QUERY,
          { id: instance.id },
          token,
        );
        return data.workflowInstance?.blackboard.some((entry) => entry.key === artifactKey) ? true : undefined;
      },
      20_000,
      '黑板上游产物写入',
    );
  }

  return {
    token,
    controller,
    workspaceId: workspace.createWorkspace.id,
    instanceId: instance.id,
    inputNodeId: inputNode.id,
    artifactKey,
    artifactValue: ARTIFACT_VALUE,
    dispose: () => controller.disconnect(),
  };
}

// ---------------------------------------------------------------------------
// Mongo 直连（投影事实源）
// ---------------------------------------------------------------------------

export async function connectMongo(): Promise<void> {
  if (!HAS_MONGO) return;
  if (mongoose.connection.readyState === 0) await mongoose.connect(MONGODB_URI);
}

export async function disconnectMongo(): Promise<void> {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect().catch(() => undefined);
}

function workflowInstances() {
  if (!mongoose.connection.db) throw new Error('MongoDB 未连接');
  return mongoose.connection.db.collection(WORKFLOW_COLLECTION);
}

function objectId(id: string) {
  return new mongoose.Types.ObjectId(id);
}

export interface InstanceDoc {
  _id: unknown;
  blackboard?: Record<string, string>;
  blackboardTrash?: Record<string, string>;
  blackboardUpdatedAt?: Record<string, Date>;
  updatedAt?: Date;
  createdAt?: Date;
}

export async function readInstanceDoc(id: string): Promise<InstanceDoc> {
  const doc = await workflowInstances().findOne({ _id: objectId(id) });
  if (!doc) throw new Error(`workflowinstances 文档不存在: ${id}`);
  return doc as InstanceDoc;
}

/** 整表写入 blackboardUpdatedAt[key]（键可能含 `.`，禁止点路径） */
export async function setBlackboardUpdatedAt(id: string, key: string, at: Date): Promise<void> {
  const doc = await readInstanceDoc(id);
  const next = { ...(doc.blackboardUpdatedAt ?? {}), [key]: at };
  await workflowInstances().updateOne({ _id: objectId(id) }, { $set: { blackboardUpdatedAt: next } });
}

export async function unsetBlackboardUpdatedAtKey(id: string, key: string): Promise<void> {
  const doc = await readInstanceDoc(id);
  const next = { ...(doc.blackboardUpdatedAt ?? {}) };
  delete next[key];
  await workflowInstances().updateOne({ _id: objectId(id) }, { $set: { blackboardUpdatedAt: next } });
}

export async function unsetBlackboardUpdatedAtMap(id: string): Promise<void> {
  await workflowInstances().updateOne({ _id: objectId(id) }, { $unset: { blackboardUpdatedAt: '' } });
}

/** 直写实例时间戳（绕过 Mongoose timestamps；`null` 表示 $unset） */
export async function freezeInstanceTimestamps(
  id: string,
  patch: { updatedAt?: Date | null; createdAt?: Date | null },
): Promise<void> {
  const set: Record<string, Date> = {};
  const unset: Record<string, ''> = {};
  for (const field of ['updatedAt', 'createdAt'] as const) {
    if (!(field in patch)) continue;
    const value = patch[field];
    if (value === null) unset[field] = '';
    else if (value instanceof Date) set[field] = value;
  }
  const update: Record<string, unknown> = {};
  if (Object.keys(set).length) update.$set = set;
  if (Object.keys(unset).length) update.$unset = unset;
  if (!Object.keys(update).length) return;
  await workflowInstances().updateOne({ _id: objectId(id) }, update);
}

/** 直写垃圾桶条目与其更新时间（模拟引擎打回/移除路径写入 blackboardTrash） */
export async function seedTrash(id: string, entry: { key: string; value: string; at: Date }): Promise<void> {
  const doc = await readInstanceDoc(id);
  const trash = { ...(doc.blackboardTrash ?? {}), [entry.key]: entry.value };
  const updatedAt = { ...(doc.blackboardUpdatedAt ?? {}), [entry.key]: entry.at };
  await workflowInstances().updateOne(
    { _id: objectId(id) },
    { $set: { blackboardTrash: trash, blackboardUpdatedAt: updatedAt } },
  );
}
