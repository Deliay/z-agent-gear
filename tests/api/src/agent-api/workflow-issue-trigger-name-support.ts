import { createHmac } from 'node:crypto';
import mongoose from 'mongoose';
import type { FrontUser } from '../support/front-users.js';
import {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  MONGODB_URI,
  addTeamMember,
  createTeamWorkspaceFixture,
  createUser,
  createWorkspace,
  deleteWorkflowInstance,
  gql,
  gqlError,
  gqlRaw,
  getDb,
  homeWorkflowInstances,
  instantiateWorkflow,
  listWorkflowInstances,
  oid,
  queryWorkflowInstance,
  readWorkflowDoc,
  registerFakeController,
  renameWorkflowInstance,
  sleep,
  waitFor,
  workflowInstantiateInput,
  WORKFLOW_FIELDS,
  WORKFLOW_INSTANCE_QUERY,
  RENAME_WORKFLOW_INSTANCE,
  type FakeController,
} from './workflow-resource-scope-support.js';
import {
  cleanupRaceFixtures,
  queryWorkflowInstanceRequest,
} from './workflow-retry-restart-race-support.js';

export {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  MONGODB_URI,
  addTeamMember,
  cleanupRaceFixtures,
  createTeamWorkspaceFixture,
  createUser,
  createWorkspace,
  deleteWorkflowInstance,
  getDb,
  gql,
  gqlError,
  gqlRaw,
  homeWorkflowInstances,
  instantiateWorkflow,
  listWorkflowInstances,
  oid,
  queryWorkflowInstance,
  queryWorkflowInstanceRequest,
  readWorkflowDoc,
  registerFakeController,
  renameWorkflowInstance,
  sleep,
  waitFor,
  workflowInstantiateInput,
  WORKFLOW_FIELDS,
  WORKFLOW_INSTANCE_QUERY,
  RENAME_WORKFLOW_INSTANCE,
  type FakeController,
  type FrontUser,
};

/**
 * GitHub Issue 联动工作流命名 API 集成套件薄夹具/helper。
 *
 * 复用 `workflow-resource-scope-support.ts` / `workflow-retry-restart-race-support.ts`，
 * 仅补充单 HUMAN 节点已配置工作流、触发快照直写、等待完成、观测与清理。
 */

export function assertIssueTriggerEnv(): void {
  const missing: string[] = [];
  if (!process.env.API_URL) missing.push('API_URL');
  if (!process.env.CONTROLLER_API_URL) missing.push('CONTROLLER_API_URL');
  if (!process.env.INTERNAL_API_TOKEN) missing.push('INTERNAL_API_TOKEN');
  if (!process.env.MONGODB_URI) missing.push('MONGODB_URI');
  if (missing.length > 0) {
    throw new Error(
      `workflow-issue-trigger-name API suite requires env: ${missing.join(', ')} ` +
        '(aspire start + aspire wait agent-api controller-api)',
    );
  }
}

// ---------------------------------------------------------------------------
// GraphQL documents（仅本套件新增的详情/配置/模板操作）
// ---------------------------------------------------------------------------

export const CREATE_ISSUE_TRIGGER_TEMPLATE = `
  mutation CreateIssueTriggerTemplate($input: WorkflowTemplateInput!) {
    createWorkflowTemplate(input: $input) { id }
  }
`;

export const CONFIGURE_ISSUE_TRIGGER_WORKFLOW = `
  mutation ConfigureIssueTriggerWorkflow($templateId: ID!, $input: ConfigureWorkflowInput!) {
    configureWorkflow(templateId: $templateId, input: $input) { id }
  }
`;

export const WORKFLOW_INSTANCE_DETAIL_QUERY = `
  query WorkflowInstanceDetail($id: ID!) {
    workflowInstance(id: $id) {
      ${WORKFLOW_FIELDS}
      blackboard { key value updatedAt }
    }
  }
`;

export interface IssueTriggerWorkflowSetup {
  templateId: string;
  configuredWorkflowId: string;
}

export async function setupIssueTriggerWorkflow(
  token: string,
  controllerId: string,
  opts: { tag?: string; headers?: Record<string, string> } = {},
): Promise<IssueTriggerWorkflowSetup> {
  const tag =
    opts.tag ??
    `itn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const templateNodes = [
    {
      nodeKey: 'input',
      type: 'HUMAN',
      name: '需求输入',
      stage: '默认阶段',
      dependsOn: [],
      requiresWorktree: false,
    },
  ];
  const templateData = await gql<{ createWorkflowTemplate: { id: string } }>(
    CREATE_ISSUE_TRIGGER_TEMPLATE,
    {
      input: {
        name: `${tag}-tpl-${Date.now().toString(36)}`,
        description: 'GitHub Issue 触发命名集成测试模板',
        nodes: templateNodes,
      },
    },
    token,
    opts.headers,
  );
  const configuredData = await gql<{ configureWorkflow: { id: string } }>(
    CONFIGURE_ISSUE_TRIGGER_WORKFLOW,
    {
      templateId: templateData.createWorkflowTemplate.id,
      input: {
        name: `${tag}-cfg-${Date.now().toString(36)}`,
        controllerId,
        preferredIsolationMode: 'SHARED',
        nodes: templateNodes.map((node) => ({
          ...node,
          linkUpstreamPullRequest: false,
          agentConfig: null,
        })),
      },
    },
    token,
    opts.headers,
  );
  return {
    templateId: templateData.createWorkflowTemplate.id,
    configuredWorkflowId: configuredData.configureWorkflow.id,
  };
}

// ---------------------------------------------------------------------------
// 直写触发夹具（白名单：仅 linkage + issue_workflow_triggers 快照）
// ---------------------------------------------------------------------------

export interface IssueTriggerFixture {
  userId: string;
  tenantId: string;
  controllerId: string;
  /** GraphQL createWorkspace 返回的工作目录 id（workingdirectories._id） */
  workspaceId: string;
  configuredWorkflowId: string;
  configuredWorkflowName?: string;
}

export interface IssueTriggerOverrides {
  repoFullName?: string;
  labelName?: string;
  issueId?: string;
  issueNumber?: number;
  /** 原样落库（允许空串/纯空白模拟异常/历史触发记录） */
  issueTitle: string;
  issueUrl?: string | null;
  issueAuthor?: string | null;
  issueBody?: string | null;
  /** 复用既有联动配置（仅插入触发记录，用于验证幂等唯一索引） */
  linkageId?: string;
  skipLinkage?: boolean;
}

export interface SeededIssueTrigger {
  triggerId: string;
  linkageId: string;
  labelName: string;
  labelNameLower: string;
  repoFullName: string;
  issueId: string;
  issueNumber: number;
  issueTitle: string;
}

let seedSeq = 0;

function nextUniqueLabel(): string {
  seedSeq += 1;
  return `itn-${Date.now().toString(36)}-${seedSeq.toString(36)}`.slice(0, 50);
}

export async function seedIssueLinkage(
  fixture: IssueTriggerFixture,
  opts: { repoFullName?: string; labelName?: string } = {},
): Promise<{ linkageId: string; labelName: string; labelNameLower: string; repoFullName: string }> {
  const db = await getDb();
  const now = new Date();
  const repoFullName = opts.repoFullName ?? 'acme/demo';
  const labelName = (opts.labelName ?? nextUniqueLabel()).trim().slice(0, 50);
  const labelNameLower = labelName.toLowerCase();
  const linkageId = oid();
  await db.collection('cloud_host_issues_linkages').insertOne({
    _id: linkageId,
    userId: oid(fixture.userId),
    tenantId: oid(fixture.tenantId),
    controllerId: oid(fixture.controllerId),
    workingDirectoryId: oid(fixture.workspaceId),
    controllerWorkspaceId: oid(fixture.workspaceId),
    configuredWorkflowId: oid(fixture.configuredWorkflowId),
    configuredWorkflowName: fixture.configuredWorkflowName ?? 'issue-trigger-test-workflow',
    labelName,
    labelNameLower,
    repoFullNames: [repoFullName],
    createdAt: now,
    updatedAt: now,
  });
  return { linkageId: linkageId.toString(), labelName, labelNameLower, repoFullName };
}

export async function seedIssueTrigger(
  fixture: IssueTriggerFixture,
  overrides: IssueTriggerOverrides,
): Promise<SeededIssueTrigger> {
  const db = await getDb();
  const now = new Date();
  const repoFullName = overrides.repoFullName ?? 'acme/demo';
  const issueId = overrides.issueId ?? `${Date.now()}${++seedSeq}`;
  const issueNumber = overrides.issueNumber ?? 42;

  let linkageId = overrides.linkageId ?? '';
  let labelName = overrides.labelName ?? '';
  let labelNameLower = labelName.toLowerCase();
  if (!overrides.skipLinkage) {
    const linkage = await seedIssueLinkage(fixture, {
      repoFullName,
      labelName: overrides.labelName,
    });
    linkageId = linkage.linkageId;
    labelName = linkage.labelName;
    labelNameLower = linkage.labelNameLower;
  } else {
    if (!linkageId) throw new Error('skipLinkage requires linkageId');
    if (!labelName) {
      const existing = await db
        .collection('cloud_host_issues_linkages')
        .findOne({ _id: oid(linkageId) });
      if (!existing) throw new Error(`linkage not found: ${linkageId}`);
      labelName = String(existing.labelName);
      labelNameLower = String(existing.labelNameLower ?? labelName.toLowerCase());
    }
  }

  const triggerId = oid();
  const issueUrl =
    overrides.issueUrl === undefined
      ? `https://github.com/${repoFullName}/issues/${issueNumber}`
      : overrides.issueUrl;
  await db.collection('issue_workflow_triggers').insertOne({
    _id: triggerId,
    userId: oid(fixture.userId),
    tenantId: oid(fixture.tenantId),
    controllerId: oid(fixture.controllerId),
    linkageId: oid(linkageId),
    configuredWorkflowId: oid(fixture.configuredWorkflowId),
    labelName,
    repoFullName,
    issueId,
    issueNumber,
    issueTitle: overrides.issueTitle,
    issueUrl,
    issueAuthor: overrides.issueAuthor ?? null,
    triggerSenderId: null,
    triggerSenderLogin: null,
    triggerUserId: null,
    issueBody: overrides.issueBody ?? null,
    status: 'PENDING_WORKSPACE',
    workingDirectoryId: oid(fixture.workspaceId),
    workspaceId: oid(fixture.workspaceId),
    setupOperationId: null,
    workflowInstanceId: null,
    humanNodeId: null,
    completedNodeId: null,
    commentId: null,
    commentAttempts: 0,
    commentError: null,
    failureReason: null,
    createdAt: now,
    updatedAt: now,
  });

  return {
    triggerId: triggerId.toString(),
    linkageId,
    labelName,
    labelNameLower,
    repoFullName,
    issueId,
    issueNumber,
    issueTitle: overrides.issueTitle,
  };
}

// ---------------------------------------------------------------------------
// 观测与等待
// ---------------------------------------------------------------------------

export async function readTriggerDoc(triggerId: string): Promise<any | null> {
  const db = await getDb();
  return db.collection('issue_workflow_triggers').findOne({ _id: oid(triggerId) });
}

export async function readInstanceByTrigger(trigger: {
  workflowInstanceId?: unknown;
}): Promise<any | null> {
  if (!trigger?.workflowInstanceId) return null;
  return readWorkflowDoc(String(trigger.workflowInstanceId));
}

export async function readArtifactInput(
  instanceId: string,
  nodeKey = 'input',
): Promise<string | null> {
  const doc = await readWorkflowDoc(instanceId);
  if (!doc) throw new Error(`workflow instance not found: ${instanceId}`);
  const node = (doc.nodes ?? []).find((item: any) => item.nodeKey === nodeKey);
  if (!node) throw new Error(`workflow node not found: ${nodeKey} (instance ${instanceId})`);
  const key = `${String(node.nodeId)}-${String(node.name)}-产物-输入`;
  const value = doc.blackboard?.[key];
  return typeof value === 'string' ? value : null;
}

export async function waitTriggerCompleted(triggerId: string, timeoutMs = 30_000): Promise<any> {
  let trigger: any;
  try {
    trigger = await waitFor(
      async () => {
        const current = await readTriggerDoc(triggerId);
        if (!current) return undefined;
        if (current.status === 'FAILED') return current;
        if (current.status === 'COMPLETED' && current.workflowInstanceId) return current;
        return undefined;
      },
      timeoutMs,
      `issue trigger ${triggerId} completed`,
      500,
    );
  } catch (err) {
    const current = await readTriggerDoc(triggerId).catch(() => null);
    const instance = current?.workflowInstanceId
      ? await readWorkflowDoc(String(current.workflowInstanceId)).catch(() => null)
      : null;
    throw new Error(
      `Timeout waiting issue trigger ${triggerId} completed: ` +
        `status=${String(current?.status)} failureReason=${String(current?.failureReason ?? '')} ` +
        `workflowInstanceId=${String(current?.workflowInstanceId ?? '')} instanceName=${String(instance?.name ?? '')} ` +
        `(${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (trigger.status === 'FAILED') {
    const instance = trigger.workflowInstanceId
      ? await readWorkflowDoc(String(trigger.workflowInstanceId)).catch(() => null)
      : null;
    throw new Error(
      `Issue trigger ${triggerId} FAILED: failureReason=${String(trigger.failureReason ?? '')} ` +
        `workflowInstanceId=${String(trigger.workflowInstanceId ?? '')} instanceName=${String(instance?.name ?? '')}`,
    );
  }
  return trigger;
}

export async function queryWorkflowInstanceDetail(
  token: string,
  id: string,
  headers?: Record<string, string>,
): Promise<any | null> {
  const data = await gql<{ workflowInstance: any | null }>(
    WORKFLOW_INSTANCE_DETAIL_QUERY,
    { id },
    token,
    headers,
  );
  return data.workflowInstance;
}

export function buildIssueInputExpectation(source: {
  repoFullName: string;
  issueNumber: number;
  issueTitle: string;
  issueUrl?: string | null;
  issueAuthor?: string | null;
  issueBody?: string | null;
}): string {
  const author = source.issueAuthor?.trim() || '未知';
  const body = source.issueBody ?? '';
  return [
    `来源：GitHub Issue ${source.repoFullName}#${source.issueNumber}`,
    `标题：${source.issueTitle}`,
    `链接：${source.issueUrl ?? ''}`,
    `提交人：${author}`,
    '',
    body,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// 可选 Webhook 组 helper
// ---------------------------------------------------------------------------

export function githubWebhookUrl(): string {
  return `${API_URL.replace(/\/graphql\/?$/, '')}/api/events/github/webhook`;
}

export async function postSignedIssueWebhook(
  payload: Record<string, unknown>,
  secret: string,
): Promise<Response> {
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
  return fetch(githubWebhookUrl(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-GitHub-Event': 'issues',
      'X-Hub-Signature-256': signature,
    },
    body,
  });
}

// ---------------------------------------------------------------------------
// 清理（仅本用例数据；顺序：触发器 → 联动/配置/模板 → 实例 → 控制器/工作区/租户）
// ---------------------------------------------------------------------------

export interface IssueTriggerCleanupInput {
  token?: string;
  fakes?: FakeController[];
  triggerIds?: string[];
  linkageIds?: string[];
  templateIds?: string[];
  configuredWorkflowIds?: string[];
  instanceIds?: string[];
  controllerIds?: string[];
  /** 租户工作区（workspaces）id，如团队工作区 */
  workspaceIds?: string[];
  tenantIds?: string[];
}

export async function cleanupIssueTriggerFixtures(
  input: IssueTriggerCleanupInput,
): Promise<void> {
  const db = HAS_MONGO ? await getDb().catch(() => null) : null;
  const instanceIds = new Set<string>((input.instanceIds ?? []).map(String));
  const controllerObjectIds = (input.controllerIds ?? []).filter((id) => mongoose.isValidObjectId(id)).map((id) => oid(id));
  try {
    if (db) {
      // ① 删除本用例触发记录（避免 runner 继续扫描），并收集其创建出的实例 id
      const triggerFilters: Record<string, unknown>[] = [];
      const triggerObjectIds = (input.triggerIds ?? []).filter((id) => mongoose.isValidObjectId(id)).map((id) => oid(id));
      if (triggerObjectIds.length > 0) triggerFilters.push({ _id: { $in: triggerObjectIds } });
      if (controllerObjectIds.length > 0) triggerFilters.push({ controllerId: { $in: controllerObjectIds } });
      if (triggerFilters.length > 0) {
        const filter = { $or: triggerFilters };
        const rows = await db
          .collection('issue_workflow_triggers')
          .find(filter)
          .project({ workflowInstanceId: 1 })
          .toArray();
        for (const row of rows) {
          if (row.workflowInstanceId) instanceIds.add(String(row.workflowInstanceId));
        }
        await db.collection('issue_workflow_triggers').deleteMany(filter);
      }

      // ② 删除本用例联动配置、已配置工作流、模板
      const linkageFilters: Record<string, unknown>[] = [];
      const linkageObjectIds = (input.linkageIds ?? []).filter((id) => mongoose.isValidObjectId(id)).map((id) => oid(id));
      if (linkageObjectIds.length > 0) linkageFilters.push({ _id: { $in: linkageObjectIds } });
      if (controllerObjectIds.length > 0) linkageFilters.push({ controllerId: { $in: controllerObjectIds } });
      if (linkageFilters.length > 0) {
        await db.collection('cloud_host_issues_linkages').deleteMany({ $or: linkageFilters });
      }

      const configuredFilters: Record<string, unknown>[] = [];
      const configuredObjectIds = (input.configuredWorkflowIds ?? [])
        .filter((id) => mongoose.isValidObjectId(id))
        .map((id) => oid(id));
      if (configuredObjectIds.length > 0) configuredFilters.push({ _id: { $in: configuredObjectIds } });
      if (controllerObjectIds.length > 0) configuredFilters.push({ controllerId: { $in: controllerObjectIds } });
      if (configuredFilters.length > 0) {
        await db.collection('configuredworkflows').deleteMany({ $or: configuredFilters });
      }

      const templateObjectIds = (input.templateIds ?? [])
        .filter((id) => mongoose.isValidObjectId(id))
        .map((id) => oid(id));
      if (templateObjectIds.length > 0) {
        await db.collection('workflowtemplates').deleteMany({ _id: { $in: templateObjectIds } });
      }

      // 收集该控制器实例（防御性清理本用例专属控制器下实例）
      if (controllerObjectIds.length > 0) {
        const rows = await db
          .collection('workflowinstances')
          .find({ controllerId: { $in: controllerObjectIds } })
          .project({ _id: 1 })
          .toArray();
        for (const row of rows) instanceIds.add(String(row._id));
      }

      // 先软删（best-effort；失败由后续 DB 清理兜底）
      if (input.token) {
        for (const instanceId of instanceIds) {
          await deleteWorkflowInstance(input.token, instanceId).catch(() => undefined);
        }
      }

      // 实例根资源域（若有）
      if (instanceIds.size > 0) {
        const instanceObjectIds = [...instanceIds]
          .filter((id) => mongoose.isValidObjectId(id))
          .map((id) => oid(id));
        if (instanceObjectIds.length > 0) {
          await db.collection('resourcescopes').deleteMany({
            rootKind: 'WORKFLOW',
            rootId: { $in: instanceObjectIds },
          });
        }
      }
    }
  } catch {
    // 清理 best-effort；不掩盖主断言失败
  }

  // ③ 断开 fake controller
  for (const fake of input.fakes ?? []) {
    try {
      fake.disconnect();
    } catch {
      // ignore
    }
  }

  // ④ 复用既有清理：实例/会话/控制器/Key/工作目录/租户
  try {
    await cleanupRaceFixtures({
      fakes: input.fakes,
      instanceIds: [...instanceIds],
      controllerIds: input.controllerIds,
      workspaceIds: input.workspaceIds,
      tenantIds: input.tenantIds,
    });
  } catch {
    // 清理 best-effort
  }
}

// ---------------------------------------------------------------------------
// 可选 Webhook 触发记录按 issueId/controllerId 查询
// ---------------------------------------------------------------------------

export async function findTriggerByIssue(
  controllerId: string,
  issueId: string,
): Promise<any | null> {
  const db = await getDb();
  return db.collection('issue_workflow_triggers').findOne({
    controllerId: oid(controllerId),
    issueId,
  });
}

export async function countTriggersByIssue(
  controllerId: string,
  issueId: string,
): Promise<number> {
  const db = await getDb();
  return db.collection('issue_workflow_triggers').countDocuments({
    controllerId: oid(controllerId),
    issueId,
  });
}

export async function countInstancesByController(controllerId: string): Promise<number> {
  const db = await getDb();
  return db.collection('workflowinstances').countDocuments({ controllerId: oid(controllerId) });
}
