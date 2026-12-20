import mongoose from 'mongoose';
import { expect } from 'vitest';
import type { FrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';
import {
  getDb,
  gql,
  gqlError,
  oid,
  readControllerDoc,
  sleep,
  waitFor,
  type FakeController,
} from './workflow-resource-scope-support.js';

export {
  HAS_MONGO,
  assertRequiredEnv,
  connectMongoIfNeeded,
  closeMongo,
  closeRedis,
  createUser,
  registerFakeController,
  createWorkspace,
  seedCloudHost,
  createTeamWorkspaceFixture,
  simpleWorkflowNodes,
  workflowInstantiateInput,
  instantiateWorkflow,
  queryWorkflowInstance,
  listWorkflowInstances,
  homeWorkflowInstances,
  deleteWorkflowInstance,
  completeHumanNode,
  setupActiveWorkflow,
  callAdminTool,
  waitSessionIdling,
  waitFor,
  sleep,
  gql,
  gqlRaw,
  gqlError,
  getDb,
  oid,
  readScopeByRoot,
  countScopesForRoot,
  readScopeDoc,
  readWorkflowDoc,
  readControllerDoc,
  setControllerStatus,
  type FakeController,
} from './workflow-resource-scope-support.js';

export { createPat, futureIso, McpTestClient, personalWorkspaceId } from '../support/control-plane.js';
export type { FrontUser } from '../support/front-users.js';

export const CONFIGURED_WORKFLOW_FIELDS = `
  id name controllerId
  preferredIsolationMode
  sourceTemplateId sourceTemplateVersion
  sourceKind sourceRepoPath
  sourceWorkingDirectoryId sourceWorkspaceId
  resourceWorkspaceId
  nodes {
    nodeKey type name description stage prompts artifactTitles dependsOn requiresWorktree
    linkUpstreamPullRequest sortOrder
    reworkSessionBehavior reworkCompactOriginalContext resumeSessionBehavior resumeCompactOriginalContext
    agentConfig { acpServerType modeId modelId initNewWorktree }
  }
  createdBy createdAt updatedAt
`;

const CREATE_WORKFLOW_TEMPLATE = `
  mutation CreateWorkflowTemplate($input: WorkflowTemplateInput!) {
    createWorkflowTemplate(input: $input) {
      id name version
      nodes {
        nodeKey type name description stage prompts artifactTitles dependsOn requiresWorktree
        linkUpstreamPullRequest sortOrder
        reworkSessionBehavior reworkCompactOriginalContext resumeSessionBehavior resumeCompactOriginalContext
      }
    }
  }
`;

const CONFIGURE_WORKFLOW = `
  mutation ConfigureWorkflow($templateId: ID!, $input: ConfigureWorkflowInput!) {
    configureWorkflow(templateId: $templateId, input: $input) { ${CONFIGURED_WORKFLOW_FIELDS} }
  }
`;

const CONFIGURE_REPO_WORKFLOW = `
  mutation ConfigureRepoWorkflow($input: ConfigureRepoWorkflowInput!) {
    configureRepoWorkflow(input: $input) { ${CONFIGURED_WORKFLOW_FIELDS} }
  }
`;

const UPDATE_CONFIGURED_WORKFLOW = `
  mutation UpdateConfiguredWorkflow($id: ID!, $input: ConfigureWorkflowInput!) {
    updateConfiguredWorkflow(id: $id, input: $input) { ${CONFIGURED_WORKFLOW_FIELDS} }
  }
`;

const DELETE_CONFIGURED_WORKFLOW = `
  mutation DeleteConfiguredWorkflow($id: ID!) {
    deleteConfiguredWorkflow(id: $id)
  }
`;

const GET_CONFIGURED_WORKFLOW = `
  query ConfiguredWorkflow($id: ID!) {
    configuredWorkflow(id: $id) { ${CONFIGURED_WORKFLOW_FIELDS} }
  }
`;

const GET_CONFIGURED_WORKFLOWS = `
  query ConfiguredWorkflows($controllerId: ID) {
    configuredWorkflows(controllerId: $controllerId) { ${CONFIGURED_WORKFLOW_FIELDS} }
  }
`;

const HOME_CONFIGURED_WORKFLOWS = `
  query HomeConfiguredWorkflows {
    homeOverview {
      configuredWorkflows { ${CONFIGURED_WORKFLOW_FIELDS} }
    }
  }
`;

const REFRESH_ACP_CAPABILITIES = `
  mutation RefreshAcpCapabilities($controllerId: ID!) {
    refreshAcpCapabilities(controllerId: $controllerId) { type available version checkedAt }
  }
`;

/** 最小合法模板节点图：HUMAN(input) → AI(exec)，模板节点不含 agentConfig */
export function templateWorkflowNodes(): any[] {
  return [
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
    },
  ];
}

/** 最小合法已配置/实例化节点图：含 AI 节点 agentConfig（opencode） */
export function configuredWorkflowInputNodes(
  overrides: { execPrompts?: string[]; execName?: string; humanName?: string } = {},
): any[] {
  return [
    {
      nodeKey: 'input',
      type: 'HUMAN',
      name: overrides.humanName ?? '需求输入',
      stage: '阶段一',
      dependsOn: [],
      requiresWorktree: false,
    },
    {
      nodeKey: 'exec',
      type: 'AI',
      name: overrides.execName ?? 'AI执行',
      stage: '阶段一',
      prompts: overrides.execPrompts ?? ['阅读上游产物并完成执行'],
      artifactTitles: ['执行结果'],
      dependsOn: ['input'],
      requiresWorktree: false,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
    },
  ];
}

export function repoWorkflowNodes(
  overrides: { execPrompts?: string[]; execName?: string; humanName?: string } = {},
): any[] {
  return configuredWorkflowInputNodes(overrides);
}

export async function createWorkflowTemplate(
  token: string,
  opts: { name?: string; description?: string; nodes?: any[] } = {},
  headers?: Record<string, string>,
): Promise<string> {
  const data = await gql<{ createWorkflowTemplate: { id: string } }>(
    CREATE_WORKFLOW_TEMPLATE,
    {
      input: {
        name: opts.name ?? `wcip-tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        description: opts.description ?? 'wcip api test template',
        nodes: opts.nodes ?? templateWorkflowNodes(),
      },
    },
    token,
    headers,
  );
  return data.createWorkflowTemplate.id;
}

export async function configureWorkflow(
  token: string,
  templateId: string,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ configureWorkflow: any }>(
    CONFIGURE_WORKFLOW,
    { templateId, input },
    token,
    headers,
  );
  return data.configureWorkflow;
}

export async function configureRepoWorkflow(
  token: string,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ configureRepoWorkflow: any }>(
    CONFIGURE_REPO_WORKFLOW,
    { input },
    token,
    headers,
  );
  return data.configureRepoWorkflow;
}

export async function updateConfiguredWorkflow(
  token: string,
  id: string,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ updateConfiguredWorkflow: any }>(
    UPDATE_CONFIGURED_WORKFLOW,
    { id, input },
    token,
    headers,
  );
  return data.updateConfiguredWorkflow;
}

export async function deleteConfiguredWorkflow(token: string, id: string): Promise<boolean> {
  const data = await gql<{ deleteConfiguredWorkflow: boolean }>(
    DELETE_CONFIGURED_WORKFLOW,
    { id },
    token,
  );
  return data.deleteConfiguredWorkflow;
}

export async function queryConfiguredWorkflow(
  token: string,
  id: string,
  headers?: Record<string, string>,
): Promise<any | null> {
  const data = await gql<{ configuredWorkflow: any | null }>(
    GET_CONFIGURED_WORKFLOW,
    { id },
    token,
    headers,
  );
  return data.configuredWorkflow;
}

export async function queryConfiguredWorkflows(
  token: string,
  controllerId?: string,
  headers?: Record<string, string>,
): Promise<any[]> {
  const data = await gql<{ configuredWorkflows: any[] }>(
    GET_CONFIGURED_WORKFLOWS,
    controllerId ? { controllerId } : {},
    token,
    headers,
  );
  return data.configuredWorkflows;
}

export async function homeConfiguredWorkflows(
  token: string,
  headers?: Record<string, string>,
): Promise<any[]> {
  const data = await gql<{ homeOverview: { configuredWorkflows: any[] } }>(
    HOME_CONFIGURED_WORKFLOWS,
    undefined,
    token,
    headers,
  );
  return data.homeOverview.configuredWorkflows;
}

export async function readConfiguredWorkflowDoc(id: string): Promise<any | null> {
  const db = await getDb();
  return db.collection('configuredworkflows').findOne({ _id: oid(id) });
}

export async function updateDbDoc(
  collectionName: string,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const db = await getDb();
  await db.collection(collectionName).updateOne({ _id: oid(id) }, { $set: patch });
}

/**
 * 白名单历史夹具：直插缺少 preferredIsolationMode 字段或显式 null 的存量配置文档。
 * 其余字段与真实模型一致（PLATFORM 来源、合法节点图、归属当前用户个人工作区）。
 */
export async function insertLegacyConfiguredWorkflow(
  user: FrontUser,
  opts: {
    controllerId: string;
    nodes?: any[];
    name?: string;
    sourceKind?: 'PLATFORM' | 'REPO';
    preferredIsolationMode?: string | null;
    /** false = 文档完全缺少 preferredIsolationMode 字段；true = 写入给定值（可为 null） */
    includePreference?: boolean;
  },
): Promise<string> {
  const db = await getDb();
  const id = oid();
  const now = new Date();
  const resourceWorkspaceId = await personalGlobalWorkspaceId(db, user.userId);
  const doc: Record<string, unknown> = {
    _id: id,
    userId: oid(user.userId),
    tenantId: oid(user.tenantId),
    controllerId: oid(opts.controllerId),
    resourceWorkspaceId,
    name: opts.name ?? `legacy-cfg-${id.toString().slice(-6)}`,
    sourceTemplateId: null,
    sourceTemplateVersion: null,
    sourceKind: opts.sourceKind ?? 'PLATFORM',
    sourceRepoPath: null,
    sourceWorkingDirectoryId: null,
    sourceWorkspaceId: null,
    nodes: opts.nodes ?? configuredWorkflowInputNodes(),
    createdBy: 'HUMAN',
    createdBySessionId: null,
    createdAt: now,
    updatedAt: now,
  };
  if (opts.includePreference) {
    doc.preferredIsolationMode = opts.preferredIsolationMode ?? null;
  }
  await db.collection('configuredworkflows').insertOne(doc as never);
  return id.toString();
}

/** 能力缓存失效：复用既有 GraphQL mutation（离线时探测失败/超时可忽略，缓存已删除） */
export async function refreshAcpCapabilities(token: string, controllerId: string): Promise<void> {
  await gqlError(REFRESH_ACP_CAPABILITIES, { controllerId }, token).catch(() => undefined);
}

export interface FakeControllerRef {
  controllerId: string;
  rawKey: string;
  tag: string;
  client: any;
  opts: Record<string, any>;
  events: string[];
  starts: any[];
  scopeEvents: any[];
  disconnect: () => void;
  reconnect: (opts?: { adoptedScopes?: 'empty' | Array<Record<string, unknown>> }) => Promise<void>;
  sessionToken: (sessionId: string) => string;
}

/**
 * 扩展 fake controller：挂接 workflow-templates:scan 事件监听并记录扫描计数，
 * 用于断言编辑已配置工作流不会触发仓库模板扫描。
 */
export function attachWorkflowTemplateScanCounter(fake: FakeController): Array<{ requestId: string; path?: string }> {
  const scans: Array<{ requestId: string; path?: string }> = [];
  fake.client.on('workflow-templates:scan', (data: { requestId: string; path?: string }) => {
    scans.push(data);
    fake.client.emit('workflow-templates:scan:result', {
      requestId: data.requestId,
      success: true,
      templates: [],
      truncated: false,
    });
  });
  return scans;
}

/**
 * 受控能力重报（真实 register 协议）：先断开旧 Socket 并等待控制器离线，
 * 再以新 capabilities 重新注册并等待 DB 能力字段落地（避免旧连接晚到断连事件干扰）。
 */
export async function setFakeCapabilities(
  fake: FakeController,
  capabilities: Record<string, unknown> | undefined,
): Promise<void> {
  fake.opts.omitCapabilities = capabilities === undefined;
  fake.opts.capabilities = capabilities;
  fake.disconnect();
  await waitFor(
    async () => {
      const doc = await readControllerDoc(fake.controllerId);
      return doc && doc.status !== 'online' ? true : undefined;
    },
    10_000,
    `controller ${fake.tag} offline before capability re-register`,
  );
  await fake.reconnect();
  await waitFor(
    async () => {
      const doc = await readControllerDoc(fake.controllerId);
      if (!doc || doc.status !== 'online') return undefined;
      if (capabilities === undefined) {
        return doc.resourceScopeCapabilities == null ? true : undefined;
      }
      const expected = Boolean((capabilities as { supported?: boolean }).supported === true);
      return Boolean(doc.resourceScopeCapabilities?.supported) === expected ? true : undefined;
    },
    10_000,
    `controller ${fake.tag} online with updated capabilities`,
  );
}

export function expectNoGraphqlErrors(result: { errors?: Array<{ message: string }> }): void {
  expect(result.errors, result.errors ? JSON.stringify(result.errors) : undefined).toBeUndefined();
}

export { mongoose };
