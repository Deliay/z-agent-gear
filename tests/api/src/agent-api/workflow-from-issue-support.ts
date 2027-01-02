/**
 * 从 GitHub Issue 直接创建工作流 API 集成测试薄夹具/helper（API-CWF1~11）。
 *
 * 复用 github-tracker-support（setupTrackerHarness / defaultTrackerResult /
 * TRACKER_PROTOCOL_FIXTURE / TRACKER_PROTOCOL_FIXTURE）与
 * workflow-resource-scope-support / workflow-issue-trigger-name-support /
 * workflow-retry-restart-race-support 的既有 GraphQL/Mongo/fake controller 能力。
 */
import mongoose from 'mongoose';
import { expect } from 'vitest';
import {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  HAS_REDIS,
  MONGODB_URI,
  REDIS_URL,
  TRACKER_PROTOCOL_FIXTURE,
  addTeamMember,
  cleanupTrackerResources,
  closeMongo,
  closeRedis,
  createTeamWorkspaceFixture as createTeamWorkspaceFixtureBase,
  createWorkspace,
  defaultTrackerResult,
  deleteRedisKey,
  getDb,
  getRedis,
  gql,
  gqlError,
  gqlRaw,
  oid,
  setupTrackerHarness,
  sleep,
  waitFor,
  type FakeController,
  type FrontUser,
  type TrackerHarness,
  type TrackerResponder,
} from './github-tracker-support.js';
import {
  WORKFLOW_FIELDS,
  createUser,
  deleteWorkflowInstance,
  readWorkflowDoc,
  registerFakeController,
  seedCloudHost,
  setControllerStatus,
} from './workflow-resource-scope-support.js';
import {
  buildIssueInputExpectation,
  cleanupIssueTriggerFixtures,
} from './workflow-issue-trigger-name-support.js';

export {
  API_URL,
  CONTROLLER_API_URL,
  HAS_MONGO,
  HAS_REDIS,
  MONGODB_URI,
  REDIS_URL,
  TRACKER_PROTOCOL_FIXTURE,
  addTeamMember,
  cleanupTrackerResources,
  closeMongo,
  closeRedis,
  createUser,
  createWorkspace,
  defaultTrackerResult,
  deleteRedisKey,
  deleteWorkflowInstance,
  getDb,
  getRedis,
  gql,
  gqlError,
  gqlRaw,
  oid,
  readWorkflowDoc,
  registerFakeController,
  setControllerStatus,
  seedCloudHost,
  setupTrackerHarness,
  sleep,
  waitFor,
  WORKFLOW_FIELDS,
  type FakeController,
  type FrontUser,
  type TrackerHarness,
  type TrackerResponder,
};

export function assertWorkflowFromIssueEnv(): void {
  const missing: string[] = [];
  if (!process.env.API_URL) missing.push('API_URL');
  if (!process.env.CONTROLLER_API_URL) missing.push('CONTROLLER_API_URL');
  if (!process.env.INTERNAL_API_TOKEN) missing.push('INTERNAL_API_TOKEN');
  if (!process.env.MONGODB_URI) missing.push('MONGODB_URI');
  if (!process.env.REDIS_URL) missing.push('REDIS_URL');
  if (missing.length > 0) {
    throw new Error(
      `workflow-from-issue API suite requires env: ${missing.join(', ')} ` +
        '(aspire start + aspire wait agent-api controller-api)',
    );
  }
}

// ---------------------------------------------------------------------------
// GraphQL documents
// ---------------------------------------------------------------------------

export const CREATE_WORKFLOW_FROM_ISSUE = `
  mutation CreateWorkflowFromIssue($input: CreateWorkflowFromIssueInput!) {
    createWorkflowFromIssue(input: $input) {
      id name configuredWorkflowId controllerId workingDirectoryId resourceWorkspaceId isolationMode
      currentNodeNames lastNodeName lastNodeStatus
      workflowWorktreePath workflowWorktreeBranch createdAt updatedAt
      nodes { id nodeKey type name status dependsOn prefilledInput }
      blackboard { key value updatedAt }
      blackboardTrash { key value updatedAt }
    }
  }
`;

export const CREATE_WORKFLOW_FROM_ISSUE_RAW = `
  mutation CreateWorkflowFromIssueRaw($input: CreateWorkflowFromIssueInput!) {
    createWorkflowFromIssue(input: $input) {
      id name
    }
  }
`;

export const COMPLETE_HUMAN_NODE_WITH_PREFILL = `
  mutation CompleteHumanNodeWithPrefill($instanceId: ID!, $nodeId: ID!, $input: String) {
    completeHumanNode(instanceId: $instanceId, nodeId: $nodeId, input: $input) {
      id nodeKey name status prefilledInput
    }
  }
`;

export async function createWorkflowFromIssueRaw(
  token: string | undefined,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
) {
  return gqlRaw<{ createWorkflowFromIssue: any }>(
    CREATE_WORKFLOW_FROM_ISSUE,
    { input },
    token,
    headers,
  );
}

export async function createWorkflowFromIssue(
  token: string,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ createWorkflowFromIssue: any }>(
    CREATE_WORKFLOW_FROM_ISSUE,
    { input },
    token,
    headers,
  );
  return data.createWorkflowFromIssue;
}

// ---------------------------------------------------------------------------
// Fixtures & helpers
// ---------------------------------------------------------------------------

export interface IssueWorkflowFixture {
  templateId: string;
  configuredWorkflowId: string;
  nodes: any[];
}

export async function setupIssueWorkflowFixture(
  token: string,
  controllerId: string,
  opts: {
    tag?: string;
    withAi?: boolean;
    headers?: Record<string, string>;
    preferredIsolationMode?: 'SHARED' | 'SUB_WORKER_PREFERRED';
  } = {},
): Promise<IssueWorkflowFixture> {
  const tag =
    opts.tag ?? `cwf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const humanNode = {
    nodeKey: 'input',
    type: 'HUMAN' as const,
    name: '需求输入',
    stage: '默认阶段',
    dependsOn: [] as string[],
    requiresWorktree: false,
  };
  const templateNodes = opts.withAi
    ? [
        humanNode,
        {
          nodeKey: 'exec',
          type: 'AI' as const,
          name: '执行',
          stage: '默认阶段',
          prompts: ['执行'],
          dependsOn: ['input'],
          requiresWorktree: false,
        },
      ]
    : [humanNode];

  const templateData = await gql<{ createWorkflowTemplate: { id: string } }>(
    `mutation CreateCwfTemplate($input: WorkflowTemplateInput!) {
      createWorkflowTemplate(input: $input) { id }
    }`,
    {
      input: {
        name: `${tag}-tpl-${Date.now().toString(36)}`,
        description: '从 Issue 创建工作流 API 集成测试模板',
        nodes: templateNodes,
      },
    },
    token,
    opts.headers,
  );
  const templateId = templateData.createWorkflowTemplate.id;

  const configuredNodes = templateNodes.map((node) => ({
    ...node,
    linkUpstreamPullRequest: false,
    agentConfig:
      node.type === 'AI'
        ? { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false }
        : null,
  }));

  const configuredData = await gql<{ configureWorkflow: { id: string } }>(
    `mutation ConfigureCwfWorkflow($templateId: ID!, $input: ConfigureWorkflowInput!) {
      configureWorkflow(templateId: $templateId, input: $input) { id }
    }`,
    {
      templateId,
      input: {
        name: `${tag}-cfg-${Date.now().toString(36)}`,
        controllerId,
        preferredIsolationMode: opts.preferredIsolationMode ?? 'SHARED',
        nodes: configuredNodes,
      },
    },
    token,
    opts.headers,
  );

  return {
    templateId,
    configuredWorkflowId: configuredData.configureWorkflow.id,
    nodes: configuredNodes,
  };
}

export function issueWorkflowInput(
  fixture: {
    configuredWorkflowId?: string | null;
    templateId?: string | null;
    controllerId: string;
    workingDirectoryId: string;
    nodes: any[];
  },
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    repoFullName: 'owner/repo',
    issueNumber: 123,
    source: 'CONFIGURED',
    configuredWorkflowId: fixture.configuredWorkflowId ?? null,
    templateId: fixture.templateId ?? null,
    controllerId: fixture.controllerId,
    workingDirectoryId: fixture.workingDirectoryId,
    name: undefined,
    nodes: fixture.nodes,
    createWorkflowWorktree: false,
    ...overrides,
  };
}

export function expectedIssuePrefill(source: {
  repoFullName: string;
  issueNumber: number;
  issueTitle: string;
  issueUrl?: string | null;
  issueAuthor?: string | null;
  issueBody?: string | null;
}): string {
  const rawBody = source.issueBody ?? '';
  const marker = '…（Issue 正文已截断）';
  let body = rawBody;
  if (Buffer.byteLength(rawBody, 'utf8') > 64_000) {
    const buffer = Buffer.from(rawBody, 'utf8');
    let end = 64_000 - Buffer.byteLength(marker, 'utf8');
    while (end > 0 && (buffer[end] & 0xc0) === 0x80) end -= 1;
    body = `${buffer.subarray(0, end).toString('utf8')}${marker}`;
  }
  return buildIssueInputExpectation({ ...source, issueBody: body });
}

export interface IssueDetailOverride {
  repoFullName?: string;
  issueNumber?: number;
  title?: string;
  state?: 'OPEN' | 'CLOSED';
  authorLogin?: string | null;
  url?: string | null;
  body?: string;
  issueId?: string;
}

export function buildIssueDetailData(override: IssueDetailOverride = {}): Record<string, any> {
  const base = (TRACKER_PROTOCOL_FIXTURE.results as Record<string, any>).issue_detail.data;
  const repoFullName = override.repoFullName ?? base.repoFullName;
  const issueNumber = override.issueNumber ?? base.issue.number;
  const url =
    override.url !== undefined
      ? override.url
      : `https://github.com/${repoFullName}/issues/${issueNumber}`;
  return {
    repoFullName,
    issue: {
      ...base.issue,
      id: override.issueId ?? base.issue.id,
      repoFullName,
      number: issueNumber,
      title: override.title !== undefined ? override.title : base.issue.title,
      state: override.state ?? base.issue.state,
      authorLogin: override.authorLogin !== undefined ? override.authorLogin : base.issue.authorLogin,
      authorAvatarUrl: null,
      labels: [],
      commentCount: 0,
      url: url ?? '',
    },
    body: override.body !== undefined ? override.body : base.body,
    comments: [],
    commentsTruncated: false,
  };
}

export function seedIssueDetailResponder(
  harness: Pick<TrackerHarness, 'setResponder'> | { setResponder(fn: TrackerResponder | null): void },
  detailOverride: IssueDetailOverride = {},
  opts: { error?: Record<string, any> } = {},
): void {
  harness.setResponder((command) => {
    if (command.action !== 'issue_detail') return defaultTrackerResult(String(command.action));
    if (opts.error) return opts.error;
    return { success: true, data: buildIssueDetailData(detailOverride) };
  });
}

export async function readWorkflowDocToken(token: string, id: string): Promise<any | null> {
  void token;
  return readWorkflowDoc(id);
}

export async function queryWorkflowInstanceSelection(
  token: string,
  id: string,
  nodeSelection: string,
  headers?: Record<string, string>,
) {
  const body = await gqlRaw<any>(
    `query WorkflowInstanceSelection($id: ID!) {
      workflowInstance(id: $id) {
        id name nodes { ${nodeSelection} }
      }
    }`,
    { id },
    token,
    headers,
  );
  return body;
}

export async function queryWorkflowInstanceDetail(
  token: string,
  id: string,
  opts: { selectPrefill?: boolean; headers?: Record<string, string> } = {},
): Promise<{ body: any; instance: any | null }> {
  const selection = opts.selectPrefill === false
    ? 'id nodeKey type name status'
    : 'id nodeKey type name status prefilledInput';
  const body = await queryWorkflowInstanceSelection(token, id, selection, opts.headers);
  return { body, instance: body.data?.workflowInstance ?? null };
}

export async function listWorkflowInstancesPrefill(
  token: string,
  variables: Record<string, unknown> = {},
  selectPrefill = false,
  headers?: Record<string, string>,
) {
  const nodeSelection = selectPrefill
    ? 'id nodeKey type status prefilledInput'
    : 'id nodeKey type status';
  const body = await gqlRaw<any>(
    `query ListWorkflowInstancesPrefill(
      $workingDirectoryId: ID, $controllerId: ID, $archived: Boolean, $first: Int, $after: String
    ) {
      workflowInstances(
        workingDirectoryId: $workingDirectoryId, controllerId: $controllerId,
        archived: $archived, first: $first, after: $after
      ) {
        items { id name nodes { ${nodeSelection} } }
        nextCursor hasNextPage
      }
    }`,
    variables,
    token,
    headers,
  );
  return body;
}

export async function homeWorkflowInstancesPrefill(
  token: string,
  selectPrefill = false,
  headers?: Record<string, string>,
) {
  const nodeSelection = selectPrefill
    ? 'id nodeKey type status prefilledInput'
    : 'id nodeKey type status';
  const body = await gqlRaw<any>(
    `query HomeWorkflowInstancesPrefill {
      homeOverview {
        workflowInstances { id name nodes { ${nodeSelection} } }
      }
    }`,
    undefined,
    token,
    headers,
  );
  return body;
}

export async function completeHumanNodeInput(
  token: string,
  instanceId: string,
  nodeId: string,
  input: string | null,
): Promise<any> {
  const data = await gql<{ completeHumanNode: any }>(
    COMPLETE_HUMAN_NODE_WITH_PREFILL,
    { instanceId, nodeId, input },
    token,
  );
  return data.completeHumanNode;
}

export async function setWorkingDirectoryEnabled(
  workspaceId: string,
  enabled: boolean,
): Promise<void> {
  const db = await getDb();
  await db.collection('workingdirectories').updateOne(
    { _id: oid(workspaceId) },
    { $set: { isEnabled: enabled, updatedAt: new Date() } },
  );
  // 兼容旧集合镜像（历史/兼容读取）
  await db.collection('controllerworkspaces').updateOne(
    { _id: oid(workspaceId) },
    { $set: { isEnabled: enabled, updatedAt: new Date() } },
  );
}

export interface CloudHostFixtureResult {
  hostId: string;
  update(patch: Record<string, unknown>): Promise<void>;
}

export async function seedCloudHostFixture(
  user: FrontUser,
  controllerId: string,
  opts: { workspaceId?: string; status?: string; deletedAt?: Date | null; resourceWorkspaceId?: string } = {},
): Promise<CloudHostFixtureResult> {
  const hostId = await seedCloudHost(user, controllerId, opts.workspaceId);
  if (opts.resourceWorkspaceId && mongoose.isValidObjectId(opts.resourceWorkspaceId)) {
    const db = await getDb();
    await db.collection('cloudhosts').updateOne(
      { _id: oid(hostId) },
      { $set: { resourceWorkspaceId: oid(opts.resourceWorkspaceId) } },
    );
  }
  const update = async (patch: Record<string, unknown>) => {
    const db = await getDb();
    await db.collection('cloudhosts').updateOne({ _id: oid(hostId) }, { $set: patch });
  };
  if (opts.status || opts.deletedAt !== undefined) {
    await update({
      ...(opts.status ? { status: opts.status } : {}),
      ...(opts.deletedAt !== undefined ? { deletedAt: opts.deletedAt } : {}),
    });
  }
  return { hostId, update };
}

export async function seedCapabilityCache(
  controllerId: string,
  types: string[] = ['opencode'],
): Promise<string> {
  const key = `acp:capability:${controllerId}`;
  await getRedis().set(
    key,
    JSON.stringify({
      servers: types.map((type) => ({ type, available: true })),
      checkedAt: new Date().toISOString(),
    }),
    'EX',
    300,
  );
  return key;
}

export interface FakeTrackerRecorder {
  trackerCommands: Record<string, any>[];
  gitStatusCommands: Record<string, any>[];
  setResponder(responder: TrackerResponder | null): void;
  setDefaultOrigin(originUrl: string): void;
}

/** 为非 setupTrackerHarness 注册的独立 fake controller 挂载只读 tracker/git 应答器与命令记录。 */
export function attachFakeTrackerSupport(
  fake: FakeController,
  opts: { defaultOrigin?: string; responder?: TrackerResponder | null } = {},
): FakeTrackerRecorder {
  const trackerCommands: Record<string, any>[] = [];
  const gitStatusCommands: Record<string, any>[] = [];
  let responder: TrackerResponder | null = opts.responder ?? null;
  let defaultOrigin = opts.defaultOrigin ?? 'git@github.com:owner/repo.git';

  fake.client.on('git:status', (data: Record<string, any>) => {
    gitStatusCommands.push(data);
    fake.client.emit('git:status:result', {
      requestId: data.requestId,
      success: true,
      isClean: true,
      isGitRepo: true,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      ahead: 0,
      behind: 0,
      originUrl: defaultOrigin,
      staged: [],
      unstaged: [],
      untracked: [],
    });
  });
  fake.client.on('github:tracker', (command: Record<string, any>) => {
    trackerCommands.push(command);
    const run = async () => {
      const result = responder
        ? await responder(command)
        : defaultTrackerResult(String(command.action));
      if (result === null || result === undefined) return;
      fake.client.emit('github:tracker:result', { requestId: command.requestId, ...result });
    };
    void run().catch(() => undefined);
  });

  return {
    trackerCommands,
    gitStatusCommands,
    setResponder(next) {
      responder = next;
    },
    setDefaultOrigin(next) {
      defaultOrigin = next;
    },
  };
}

/** 兼容 spec 命名：返回记录器（trackerCommands 等），不改变 fake 既有回执逻辑。 */
export function attachTrackerCommandRecorder(fake: FakeController): FakeTrackerRecorder {
  return attachFakeTrackerSupport(fake, {
    responder: (command) => defaultTrackerResult(String(command.action)),
  });
}

export interface TeamTrackerHarness {
  fake: FakeController;
  controllerId: string;
  workspaceId: string;
  recorder: FakeTrackerRecorder;
}

export async function setupTeamTrackerHarness(
  user: FrontUser,
  workspaceIdHeader: string,
  tag: string,
  opts: { defaultOrigin?: string; responder?: TrackerResponder | null } = {},
): Promise<TeamTrackerHarness> {
  const fake = await registerFakeController(user.token, tag, {
    type: 'local',
    isGitRepo: true,
    workspaceIdHeader,
  });
  const workspaceId = await createWorkspace(user.token, fake.controllerId, {
    path: '/home/fake/project',
    git: true,
    workspaceIdHeader,
  });
  const recorder = attachFakeTrackerSupport(fake, opts);
  return { fake, controllerId: fake.controllerId, workspaceId, recorder };
}

export interface SideEffectCounts {
  instances: number;
  scopes: number;
  triggers: number;
  linkages: number;
  trackerCommands: number;
  cloudTrackerCommands: number;
}

export async function countWorkflowSideEffects(input: {
  controllerId: string;
  userId?: string;
  trackerCommands?: unknown[];
  cloudTrackerCommands?: unknown[];
}): Promise<SideEffectCounts> {
  const db = await getDb();
  const controllerObjectId = oid(input.controllerId);
  const [instances, scopes, triggers, linkages] = await Promise.all([
    db.collection('workflowinstances').countDocuments({ controllerId: controllerObjectId }),
    db.collection('resourcescopes').countDocuments({ controllerId: controllerObjectId }),
    db.collection('issue_workflow_triggers').countDocuments({ controllerId: controllerObjectId }),
    db.collection('cloud_host_issues_linkages').countDocuments({ controllerId: controllerObjectId }),
  ]);
  return {
    instances,
    scopes,
    triggers,
    linkages,
    trackerCommands: input.trackerCommands?.length ?? 0,
    cloudTrackerCommands: input.cloudTrackerCommands?.length ?? 0,
  };
}

export async function assertNoWorkflowResidue(
  fixture: { controllerId: string; trackerCommands?: unknown[]; cloudTrackerCommands?: unknown[] },
  before: SideEffectCounts,
  opts: { ignoreTrackerCommands?: boolean; ignoreCloudTrackerCommands?: boolean } = {},
): Promise<void> {
  const after = await countWorkflowSideEffects(fixture);
  expect(after.instances, 'workflowinstances 无新增').toBe(before.instances);
  expect(after.scopes, 'resourcescopes 无新增').toBe(before.scopes);
  expect(after.triggers, 'issue_workflow_triggers 无新增').toBe(before.triggers);
  expect(after.linkages, 'cloud_host_issues_linkages 无新增').toBe(before.linkages);
  if (!opts.ignoreTrackerCommands) {
    expect(after.trackerCommands, 'trackerCommands 无新增').toBe(before.trackerCommands);
  }
  if (!opts.ignoreCloudTrackerCommands) {
    expect(after.cloudTrackerCommands, 'cloudTrackerCommands 无新增').toBe(before.cloudTrackerCommands);
  }
}

export interface WorkflowFromIssueCleanupInput {
  token?: string;
  fakes?: FakeController[];
  harnesses?: TrackerHarness[];
  instanceIds?: string[];
  templateIds?: string[];
  configuredWorkflowIds?: string[];
  controllerIds?: string[];
  workspaceIds?: string[];
  tenantIds?: string[];
  cloudHostIds?: string[];
  redisKeys?: string[];
  redisSubstrings?: string[];
}

export async function cleanupWorkflowFromIssueFixtures(
  input: WorkflowFromIssueCleanupInput,
): Promise<void> {
  for (const harness of input.harnesses ?? []) {
    try {
      harness.dispose();
    } catch {
      // ignore
    }
  }
  try {
    await cleanupIssueTriggerFixtures({
      token: input.token,
      fakes: input.fakes,
      instanceIds: input.instanceIds,
      templateIds: input.templateIds,
      configuredWorkflowIds: input.configuredWorkflowIds,
      controllerIds: input.controllerIds,
      workspaceIds: input.workspaceIds,
      tenantIds: input.tenantIds,
    });
  } catch {
    // best-effort
  }
  if (HAS_MONGO) {
    try {
      const db = await getDb();
      const controllerObjectIds = (input.controllerIds ?? [])
        .filter((id) => mongoose.isValidObjectId(id))
        .map((id) => oid(id));
      if (input.cloudHostIds?.length) {
        await db.collection('cloudhosts').deleteMany({
          _id: { $in: input.cloudHostIds.filter((id) => mongoose.isValidObjectId(id)).map((id) => oid(id)) },
        });
      }
      if (controllerObjectIds.length > 0) {
        await db.collection('cloudhosts').deleteMany({ controllerId: { $in: controllerObjectIds } });
        await db.collection('resourcescopes').deleteMany({ controllerId: { $in: controllerObjectIds } });
        await db.collection('workingdirectories').deleteMany({ controllerId: { $in: controllerObjectIds } });
        await db.collection('controllerworkspaces').deleteMany({ controllerId: { $in: controllerObjectIds } });
      }
      if (input.workspaceIds?.length) {
        const objectIds = input.workspaceIds
          .filter((id) => mongoose.isValidObjectId(id))
          .map((id) => oid(id));
        await db.collection('workingdirectories').deleteMany({ _id: { $in: objectIds } });
        await db.collection('controllerworkspaces').deleteMany({ _id: { $in: objectIds } });
      }
      if (input.instanceIds?.length) {
        const objectIds = input.instanceIds
          .filter((id) => mongoose.isValidObjectId(id))
          .map((id) => oid(id));
        await db.collection('workflowinstances').deleteMany({ _id: { $in: objectIds } });
        await db.collection('resourcescopes').deleteMany({
          rootKind: 'WORKFLOW',
          rootId: { $in: objectIds },
        });
      }
    } catch {
      // best-effort
    }
  }
  if (HAS_REDIS) {
    try {
      const redis = getRedis();
      for (const key of input.redisKeys ?? []) {
        await redis.del(key).catch(() => undefined);
      }
      if (input.redisSubstrings?.length) {
        const keys = await redis.keys('github:tracker:*');
        for (const key of keys) {
          if (input.redisSubstrings.some((part) => key.includes(part))) {
            await redis.del(key).catch(() => undefined);
          }
        }
      }
    } catch {
      // best-effort
    }
  }
  await cleanupTrackerResources({
    harnesses: input.harnesses,
    controllerIds: input.controllerIds,
    workspaceIds: input.workspaceIds,
    redisSubstrings: input.redisSubstrings,
  });
}

export async function cleanupTeamFixtureTenant(tenantId: string): Promise<void> {
  if (!HAS_MONGO) return;
  try {
    const db = await getDb();
    const tenantObjectId = oid(tenantId);
    await db.collection('tenantmembers').deleteMany({ tenantId: tenantObjectId });
    await db.collection('workspaces').deleteMany({ tenantId: tenantObjectId });
    await db.collection('tenants').deleteMany({ _id: tenantObjectId });
  } catch {
    // best-effort
  }
}

export { createTeamWorkspaceFixtureBase as createTeamWorkspaceFixture };
