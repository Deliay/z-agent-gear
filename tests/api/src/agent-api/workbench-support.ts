/**
 * 工作台多窗格分屏 / 全局快速跳转 / Needs You API 集成测试公共夹具（Issue #894）。
 * 仅经 Aspire 编排运行；所有直写夹具显式带租户/工作区/状态语义。
 */
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';
import {
  AGENT_API_BASE,
  API_URL,
  CONTROLLER_API_URL,
  REDIS_URL,
  gql,
  gqlError,
  gqlRaw,
  getDb,
  oid,
  waitFor as waitForLabeled,
  registerFakeController,
  createWorkspace,
  instantiateWorkflow,
  workflowInstantiateInput,
  simpleWorkflowNodes,
  queryWorkflowInstance,
  completeHumanNode,
  rejectNode,
  createWorkgroup,
  queryWorkgroup,
  archiveWorkgroup,
  setControllerStatus,
  setWorkflowFields,
  setSessionStatus,
  setWorkgroupFields,
  querySession,
  type FakeController,
} from './workflow-resource-scope-support.js';
import {
  MONGODB_URI,
  connectDb,
  startPushReceiver,
  startWebhookReceiver,
  verifySignature,
  makePushSubscription,
  seedOutbox,
  findOutbox,
  countOutbox,
  setDue,
  wakeWorker,
  listIndexes,
  seedPreferences,
  seedSubscription,
  seedWebhook,
  findPreferences,
  seedTodo,
  type PushReceiver,
  type WebhookReceiver,
} from './notification-support.js';

export {
  AGENT_API_BASE,
  API_URL,
  CONTROLLER_API_URL,
  REDIS_URL,
  MONGODB_URI,
  gql,
  gqlError,
  gqlRaw,
  getDb,
  oid,
  registerFakeController,
  createWorkspace,
  instantiateWorkflow,
  workflowInstantiateInput,
  simpleWorkflowNodes,
  queryWorkflowInstance,
  completeHumanNode,
  rejectNode,
  createWorkgroup,
  queryWorkgroup,
  archiveWorkgroup,
  setControllerStatus,
  setWorkflowFields,
  setSessionStatus,
  setWorkgroupFields,
  querySession,
  connectDb,
  startPushReceiver,
  startWebhookReceiver,
  verifySignature,
  makePushSubscription,
  seedOutbox,
  findOutbox,
  countOutbox,
  setDue,
  wakeWorker,
  listIndexes,
  seedPreferences,
  seedSubscription,
  seedWebhook,
  findPreferences,
  seedTodo,
  createFrontUser,
  type FakeController,
  type FrontUser,
  type PushReceiver,
  type WebhookReceiver,
};

export function waitFor<T>(
  fn: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  timeoutMs: number,
  label = 'condition',
  intervalMs = 150,
): Promise<T> {
  return waitForLabeled(fn, timeoutMs, label, intervalMs);
}

export const HAS_WORKBENCH_ENV = Boolean(
  process.env.API_URL &&
    process.env.INTERNAL_API_TOKEN &&
    process.env.CONTROLLER_API_URL &&
    process.env.MONGODB_URI &&
    process.env.REDIS_URL,
);

export function assertWorkbenchEnv(): void {
  const missing: string[] = [];
  for (const key of ['API_URL', 'INTERNAL_API_TOKEN', 'CONTROLLER_API_URL', 'MONGODB_URI', 'REDIS_URL']) {
    if (!process.env[key]) missing.push(key);
  }
  if (missing.length > 0) {
    throw new Error(
      `workbench API suite requires env: ${missing.join(', ')} (start Aspire and inject service endpoints)`,
    );
  }
}

export interface WorkbenchTeamFixture {
  tenantId: string;
  globalWorkspaceId: string;
  workspaceId: string;
  workspace2Id: string;
  admin: FrontUser;
  developer: FrontUser;
  admin2: FrontUser;
  gqlAs<T = any>(
    query: string,
    variables: Record<string, unknown> | undefined,
    user: FrontUser,
    workspaceId?: string,
  ): Promise<T>;
}

export async function createWorkbenchTeamFixture(): Promise<WorkbenchTeamFixture> {
  assertWorkbenchEnv();
  const admin = await createFrontUser();
  const developer = await createFrontUser();
  const admin2 = await createFrontUser();
  const db = await getDb();
  const tenantId = new mongoose.Types.ObjectId();
  const globalWorkspaceId = new mongoose.Types.ObjectId();
  const workspaceId = new mongoose.Types.ObjectId();
  const workspace2Id = new mongoose.Types.ObjectId();
  const now = new Date();
  await db.collection('tenants').insertOne({
    _id: tenantId,
    name: `wb-team-${tenantId}`,
    type: 'team',
    createdAt: now,
    updatedAt: now,
  } as never);
  await db.collection('workspaces').insertMany([
    {
      _id: globalWorkspaceId,
      tenantId,
      name: `wb-global-${globalWorkspaceId}`,
      type: 'global',
      createdBy: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: workspaceId,
      tenantId,
      name: `wb-w1-${workspaceId}`,
      type: 'normal',
      createdBy: oid(admin.userId),
      createdAt: now,
      updatedAt: now,
    },
    {
      _id: workspace2Id,
      tenantId,
      name: `wb-w2-${workspace2Id}`,
      type: 'normal',
      createdBy: oid(admin.userId),
      createdAt: now,
      updatedAt: now,
    },
  ] as never);
  await db.collection('tenantmembers').insertMany([
    { tenantId, userId: oid(admin.userId), role: 'admin', createdBy: 'test', createdAt: now, updatedAt: now },
    { tenantId, userId: oid(developer.userId), role: 'developer', createdBy: 'test', createdAt: now, updatedAt: now },
    { tenantId, userId: oid(admin2.userId), role: 'admin', createdBy: 'test', createdAt: now, updatedAt: now },
  ] as never);
  const workspaceMembers = [admin, developer, admin2].flatMap((user) =>
    [workspaceId, workspace2Id, globalWorkspaceId].map((wsId) => ({
      workspaceId: wsId,
      tenantId,
      userId: oid(user.userId),
      createdAt: now,
      updatedAt: now,
    })),
  );
  await db.collection('workspacemembers').insertMany(workspaceMembers as never);

  const fixture = {
    tenantId: tenantId.toString(),
    globalWorkspaceId: globalWorkspaceId.toString(),
    workspaceId: workspaceId.toString(),
    workspace2Id: workspace2Id.toString(),
    admin,
    developer,
    admin2,
  };
  return {
    ...fixture,
    gqlAs<T = any>(
      query: string,
      variables: Record<string, unknown> | undefined,
      user: FrontUser,
      wsId?: string,
    ): Promise<T> {
      return gql<T>(query, variables, user.token, wsId ? { 'x-workspace-id': wsId } : undefined);
    },
  };
}

export async function createFreshController(
  user: FrontUser,
  options: { workspaceId?: string; tag?: string; opts?: Parameters<typeof registerFakeController>[2] } = {},
): Promise<FakeController> {
  return registerFakeController(user.token, options.tag ?? 'wb', {
    type: 'local',
    ...(options.workspaceId ? { workspaceIdHeader: options.workspaceId } : {}),
    ...(options.opts ?? {}),
  });
}

export async function createOfflineController(
  user: FrontUser,
  workspaceOrOptions?: string | { workspaceId?: string; tag?: string },
): Promise<string> {
  const options =
    typeof workspaceOrOptions === 'string'
      ? { workspaceId: workspaceOrOptions }
      : (workspaceOrOptions ?? {});
  const fake = await registerFakeController(user.token, options.tag ?? 'wb-off', {
    type: 'local',
    ...(options.workspaceId ? { workspaceIdHeader: options.workspaceId } : {}),
  });
  const controllerId = fake.controllerId;
  fake.disconnect();
  await setControllerStatus(controllerId, 'offline');
  return controllerId;
}

export async function createWorkingDirectory(
  user: FrontUser,
  controllerId: string,
  options: { workspaceId?: string; path?: string } = {},
): Promise<string> {
  return createWorkspace(user.token, controllerId, {
    path: options.path,
    workspaceIdHeader: options.workspaceId,
  });
}

export interface CreateSessionOptions {
  workspaceId?: string;
  tenantId?: string;
  controllerId?: string;
  workingDirectoryId?: string;
  title?: string;
  cwd?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  status?: string;
  botId?: string;
  workflowInstanceId?: string;
  workgroupInstanceId?: string;
  workgroupMemberId?: string;
  archivedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export async function createSessionOn(
  user: FrontUser,
  controllerId: string | null,
  workingDirectoryId: string | null,
  options: CreateSessionOptions = {},
): Promise<string> {
  const db = await getDb();
  const workspaceId =
    options.workspaceId ?? String(await personalGlobalWorkspaceId(db, user.userId));
  // 会话归属租户应跟随目标工作区（个人/团队工作区）；未显式指定时按工作区文档解析
  const workspaceDoc = await db.collection('workspaces').findOne({ _id: oid(workspaceId) });
  const tenantId =
    options.tenantId ??
    (workspaceDoc?.tenantId ? String(workspaceDoc.tenantId) : user.tenantId);
  const now = options.createdAt ?? new Date();
  const id = new mongoose.Types.ObjectId();
  await db.collection('sessions').insertOne({
    _id: id,
    userId: oid(user.userId),
    tenantId: oid(tenantId),
    workspaceId: oid(workspaceId),
    runtimeKind: 'ACP_CONTROLLER',
    controllerId: controllerId ? oid(controllerId) : null,
    controllerName: controllerId ? 'wb-fake-controller' : null,
    acpServerType: controllerId ? 'opencode' : null,
    status: options.status ?? 'idling',
    title: options.title ?? `wb-session-${id.toString().slice(-6)}`,
    cwd: options.cwd ?? '/tmp/wb-session',
    worktreePath: options.worktreePath ?? null,
    worktreeBranch: options.worktreeBranch ?? null,
    botId: options.botId ? oid(options.botId) : null,
    workflowInstanceId: options.workflowInstanceId ? oid(options.workflowInstanceId) : null,
    workgroupInstanceId: options.workgroupInstanceId ? oid(options.workgroupInstanceId) : null,
    workgroupMemberId: options.workgroupMemberId ? oid(options.workgroupMemberId) : null,
    archivedAt: options.archivedAt ?? null,
    workingDirectoryId: workingDirectoryId ? oid(workingDirectoryId) : null,
    controllerWorkspaceId: workingDirectoryId ? oid(workingDirectoryId) : null,
    createdAt: now,
    updatedAt: options.updatedAt ?? now,
  } as never);
  return id.toString();
}

export interface SeedInteractionOptions {
  userId?: string;
  tenantId?: string;
  sessionId: string;
  interactionId: string;
  kind?: 'PERMISSION' | 'ELICITATION';
  status?: string;
  mode?: string | null;
  message?: string | null;
  url?: string | null;
  requestedSchema?: unknown;
  toolCall?: unknown;
  options?: unknown;
  expiresAt?: Date;
  createdAt?: Date;
}

export async function seedSessionInteractionDoc(
  options: SeedInteractionOptions,
): Promise<Record<string, unknown>> {
  const db = await getDb();
  const doc: Record<string, unknown> = {
    _id: new mongoose.Types.ObjectId(),
    userId: oid(options.userId ?? ''),
    tenantId: oid(options.tenantId ?? ''),
    sessionId: oid(options.sessionId),
    interactionId: options.interactionId,
    kind: options.kind ?? 'PERMISSION',
    status: options.status ?? 'PENDING',
    createdAt: options.createdAt ?? new Date(),
    updatedAt: options.createdAt ?? new Date(),
    expiresAt: options.expiresAt ?? new Date(Date.now() + 10 * 60 * 1000),
  };
  if (options.mode !== undefined) doc.mode = options.mode;
  if (options.message !== undefined) doc.message = options.message;
  if (options.url !== undefined) doc.url = options.url;
  if (options.requestedSchema !== undefined) doc.requestedSchema = options.requestedSchema;
  if (options.toolCall !== undefined) doc.toolCall = options.toolCall;
  if (options.options !== undefined) doc.options = options.options;
  await db.collection('sessioninteractions').insertOne(doc as never);
  return doc;
}

export async function seedPermissionInteraction(input: {
  userId: string;
  tenantId: string;
  sessionId: string;
  interactionId: string;
  options?: unknown;
  expiresAt?: Date;
  createdAt?: Date;
  status?: string;
  toolCall?: unknown;
}): Promise<Record<string, unknown>> {
  return seedSessionInteractionDoc({
    ...input,
    kind: 'PERMISSION',
    toolCall:
      input.toolCall !== undefined
        ? input.toolCall
        : {
            toolCallId: 'tc-wb-1',
            title: 'Bash',
            kind: 'shell',
            rawInput: { command: 'echo ok' },
            locations: [],
          },
    options:
      input.options !== undefined
        ? input.options
        : [
            { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
            { optionId: 'allow_always', name: '始终允许', kind: 'allow_always' },
            { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' },
          ],
  });
}

export async function seedElicitationInteraction(input: {
  userId: string;
  tenantId: string;
  sessionId: string;
  interactionId: string;
  mode?: 'form' | 'url' | string;
  message?: string | null;
  url?: string | null;
  requestedSchema?: unknown;
  expiresAt?: Date;
  createdAt?: Date;
  status?: string;
}): Promise<Record<string, unknown>> {
  const mode = input.mode ?? 'form';
  return seedSessionInteractionDoc({
    ...input,
    kind: 'ELICITATION',
    mode,
    message: input.message !== undefined ? input.message : mode === 'form' ? '请输入信息' : null,
    url: input.url !== undefined ? input.url : mode === 'url' ? 'https://example.com/form' : null,
    requestedSchema:
      input.requestedSchema !== undefined
        ? input.requestedSchema
        : mode === 'form'
          ? { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
          : null,
  });
}

export interface SeedReviewOptions {
  userId: string;
  tenantId: string;
  sessionId: string;
  controllerId?: string;
  files?: Array<{ path: string; absPath: string } | string | number | null | Record<string, unknown>>;
  summary?: unknown;
  status?: string;
  createdAt?: Date;
}

export async function seedReviewDoc(options: SeedReviewOptions): Promise<Record<string, unknown>> {
  const db = await getDb();
  const doc = {
    _id: new mongoose.Types.ObjectId(),
    userId: oid(options.userId),
    tenantId: oid(options.tenantId),
    sessionId: oid(options.sessionId),
    controllerId: oid(options.controllerId ?? new mongoose.Types.ObjectId().toString()),
    files:
      options.files ??
      [
        { path: 'src/a.ts', absPath: '/w/src/a.ts' },
        { path: 'src/b.ts', absPath: '/w/src/b.ts' },
      ],
    summary: options.summary !== undefined ? options.summary : '请评审这些改动',
    status: options.status ?? 'PENDING',
    createdAt: options.createdAt ?? new Date(),
  };
  await db.collection('sessionreviews').insertOne(doc as never);
  return doc;
}

export async function createPendingReviews(
  userId: string,
  tenantId: string,
  sessionId: string,
  count: number,
  options: { createdAt?: Date; status?: string } = {},
): Promise<Array<Record<string, unknown>>> {
  const result: Array<Record<string, unknown>> = [];
  for (let index = 0; index < count; index += 1) {
    result.push(
      await seedReviewDoc({
        userId,
        tenantId,
        sessionId,
        status: options.status,
        createdAt: new Date((options.createdAt ?? new Date()).getTime() - index * 1000),
      }),
    );
  }
  return result;
}

export interface WorkflowHumanFixture {
  instanceId: string;
  nodes: Array<Record<string, any>>;
  humanNodeId: string;
}

export async function createWorkflowHumanInstance(
  user: FrontUser,
  controllerId: string,
  workingDirectoryId: string,
  options: {
    workspaceId?: string;
    name?: string;
    nodes?: any[];
    mutateAfterCreate?: (nodes: Array<Record<string, any>>) => Array<Record<string, any>>;
    instancePatch?: Record<string, unknown>;
  } = {},
): Promise<WorkflowHumanFixture> {
  const headers = options.workspaceId ? { 'x-workspace-id': options.workspaceId } : undefined;
  const instance = await instantiateWorkflow(
    user.token,
    workflowInstantiateInput({
      controllerId,
      workspaceId: workingDirectoryId,
      name: options.name ?? `wb-wf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      nodes: options.nodes ?? simpleWorkflowNodes(),
      isolationMode: 'SHARED',
      createWorkflowWorktree: false,
    }),
    headers,
  );
  const db = await getDb();
  const raw = await db.collection('workflowinstances').findOne({ _id: oid(instance.id) });
  let nodes = ((raw?.nodes as Array<Record<string, any>>) ?? []).map((node) => ({ ...node }));
  if (options.mutateAfterCreate) nodes = options.mutateAfterCreate(nodes);
  const patch: Record<string, unknown> = { nodes, ...(options.instancePatch ?? {}) };
  await db.collection('workflowinstances').updateOne({ _id: oid(instance.id) }, { $set: patch });
  const human = nodes.find((node) => node.type === 'HUMAN')!;
  return { instanceId: instance.id, nodes, humanNodeId: String(human.nodeId) };
}

export async function updateWorkflowNodes(
  instanceId: string,
  mutate: (nodes: Array<Record<string, any>>) => Array<Record<string, any>>,
): Promise<Array<Record<string, any>>> {
  const db = await getDb();
  const raw = await db.collection('workflowinstances').findOne({ _id: oid(instanceId) });
  const nodes = mutate(((raw?.nodes as Array<Record<string, any>>) ?? []).map((node) => ({ ...node })));
  await db.collection('workflowinstances').updateOne({ _id: oid(instanceId) }, { $set: { nodes } });
  return nodes;
}

export interface StalledWorkgroupFixture {
  groupId: string;
  groupName: string;
  memberId: string;
  memberSlug: string;
  memberSessionId: string;
  fake: FakeController;
  workspaceId: string;
}

export async function createStalledWorkgroup(
  user: FrontUser,
  fake: FakeController,
  workingDirectoryId: string,
  options: {
    workspaceId?: string;
    name?: string;
    goal?: string;
    setStalled?: boolean;
  } = {},
): Promise<StalledWorkgroupFixture> {
  const view = await createWorkgroup(
    user.token,
    {
      controllerId: fake.controllerId,
      controllerWorkspaceId: workingDirectoryId,
      name: options.name ?? `wb-wg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      goal: options.goal ?? 'WB 测试工作组目标',
      worktreeMode: 'NONE',
    },
    options.workspaceId ? { 'x-workspace-id': options.workspaceId } : undefined,
  );
  const orchestrator = (view.members as any[]).find((member) => member.slug === 'orchestrator');
  const db = await getDb();
  const memberId = String(orchestrator.id);
  const sessionId = orchestrator.sessionId ? String(orchestrator.sessionId) : '';
  if (sessionId) {
    await setSessionStatus(sessionId, 'idling');
  }
  const now = new Date();
  await db.collection('workgroupmembers').updateOne(
    { _id: oid(memberId) },
    {
      $set: {
        state: 'ACTIVE',
        idleActionCount: options.setStalled === false ? 0 : 2,
        idleActionAt: options.setStalled === false ? null : now,
        statusSubject: 'idling',
        statusDescription: '等待人工催促',
        updatedAt: now,
      },
    },
  );
  if (sessionId) {
    await db.collection('sessions').updateOne(
      { _id: oid(sessionId) },
      {
        $set: {
          status: 'idling',
          workgroupId: oid(view.id),
          workgroupInstanceId: oid(view.id),
          workgroupMemberId: oid(memberId),
        },
      },
    );
  }
  return {
    groupId: view.id,
    groupName: view.name,
    memberId,
    memberSlug: 'orchestrator',
    memberSessionId: sessionId,
    fake,
    workspaceId: options.workspaceId ?? '',
  };
}

export interface PlatformKnowledgeBaseFixture {
  visibleKbId: string;
  visibleDocPath: string;
  visibleDocTitle: string;
  hiddenKbId?: string;
  hiddenDocPath?: string;
  hiddenDocTitle?: string;
  globalKbId?: string;
  globalDocPath?: string;
  globalDocTitle?: string;
}

/** 与服务端 `getMcpReviewTimeoutMs` 同源同校验口径（tests/api 无法直接 import 服务端 TS 源码） */
export function getMcpReviewTimeoutMs(): number {
  const raw = process.env.MCP_REVIEW_TIMEOUT_MS;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1_800_000;
}

export async function createPlatformKnowledgeBases(
  user: FrontUser,
  workspaceId: string | undefined,
  options: {
    permissionMode?: 'NONE' | 'READ_ONLY';
    token?: string;
    globalWorkspaceId?: string;
    names?: { visible?: string; hidden?: string; global?: string };
  } = {},
): Promise<PlatformKnowledgeBaseFixture> {
  const headers = workspaceId ? { 'x-workspace-id': workspaceId } : undefined;
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const createKb = async (name: string, wsId?: string) => {
    const hdr = wsId ? { 'x-workspace-id': wsId } : headers;
    const data = await gql<any>(
      `mutation CreateKB($name: String!) { createKnowledgeBase(name: $name) { id name permissionMode } }`,
      { name },
      user.token,
      hdr,
    );
    return data.createKnowledgeBase;
  };
  const createDoc = async (
    kbId: string,
    path: string,
    title: string,
    description: string,
    tags: string[],
    wsId?: string,
  ) => {
    const hdr = wsId ? { 'x-workspace-id': wsId } : headers;
    await gql<any>(
      `mutation CreateDoc($kb: ID!, $path: String!, $input: KnowledgeBaseDocumentInput!) {
        createKnowledgeBaseDocument(knowledgeBaseId: $kb, path: $path, input: $input) { path title }
      }`,
      { kb: kbId, path, input: { title, tags, description, content: `WB_DOC_BODY_${suffix}` } },
      user.token,
      hdr,
    );
  };
  const updatePermission = async (kbId: string, mode: string, wsId?: string) => {
    const hdr = wsId ? { 'x-workspace-id': wsId } : headers;
    await gql<any>(
      `mutation UpdateKB($id: ID!, $mode: KnowledgeBasePermissionMode!) {
        updateKnowledgeBasePermission(id: $id, permissionMode: $mode) { id permissionMode }
      }`,
      { id: kbId, mode },
      user.token,
      hdr,
    );
  };

  const visible = await createKb(options.names?.visible ?? `WB-KB-${suffix}`);
  if (options.permissionMode && options.permissionMode !== 'NONE') {
    await updatePermission(visible.id, options.permissionMode);
  }
  const visibleDocPath = '/docs/中文 文档/wb-login.md';
  const visibleDocTitle = `WB-LOGIN-${suffix}`;
  await createDoc(
    visible.id,
    visibleDocPath,
    visibleDocTitle,
    `WB-DESC-${suffix}`,
    [`wb-tag-${suffix}`],
  );

  const hiddenName = options.names?.hidden ?? `WB-KB-HIDDEN-${suffix}`;
  const hidden = await createKb(hiddenName, options.globalWorkspaceId);
  await updatePermission(hidden.id, 'NONE', options.globalWorkspaceId);
  const hiddenDocPath = `/docs/hidden-${suffix}.md`;
  const hiddenDocTitle = `WB-HIDDEN-${suffix}`;
  await createDoc(
    hidden.id,
    hiddenDocPath,
    hiddenDocTitle,
    `WB-HIDDEN-DESC-${suffix}`,
    [`wb-hidden-tag-${suffix}`],
    options.globalWorkspaceId,
  );

  let globalKbId: string | undefined;
  let globalDocPath: string | undefined;
  let globalDocTitle: string | undefined;
  if (options.globalWorkspaceId) {
    const globalKb = await createKb(
      options.names?.global ?? `WB-KB-GLOBAL-${suffix}`,
      options.globalWorkspaceId,
    );
    globalKbId = globalKb.id;
    globalDocPath = `/docs/global-${suffix}.md`;
    globalDocTitle = `WB-GLOBAL-${suffix}`;
    await createDoc(
      globalKb.id,
      globalDocPath,
      globalDocTitle,
      `WB-GLOBAL-DESC-${suffix}`,
      [`wb-global-tag-${suffix}`],
      options.globalWorkspaceId,
    );
  }
  return {
    visibleKbId: visible.id,
    visibleDocPath,
    visibleDocTitle,
    hiddenKbId: hidden.id,
    hiddenDocPath,
    hiddenDocTitle,
    globalKbId,
    globalDocPath,
    globalDocTitle,
  };
}

export const QUICK_JUMP_SEARCH = `
  query QuickJumpSearch($query: String!, $limit: Int) {
    quickJumpSearch(query: $query, limit: $limit) {
      items { id kind title subtitle route workspaceId updatedAt }
      truncated
      partial
    }
  }
`;

export const NEEDS_YOU_INBOX = `
  query NeedsYouInbox($limit: Int) {
    needsYouInbox(limit: $limit) {
      items {
        key kind sourceId title subtitle route createdAt expiresAt sessionId
        permission {
          requestId
          toolCall { toolCallId title kind rawInput locations }
          options { optionId name kind }
        }
        elicitation { requestId mode message requestedSchema url }
        review { reviewId files summary }
        workflowHumanNode {
          instanceId nodeId instanceName nodeName nodeDescription nodeStatus canReject unavailableReason
        }
        workgroupStalled {
          workgroupId workgroupName memberId memberSlug memberSubject statusSubject statusDescription
          lastSessionActivityAt idleActionAt
        }
      }
      totalCount truncated partial
    }
  }
`;

export const HOME_NEEDS_YOU_COUNT = `
  query HomeNeedsYouCount {
    homeOverview {
      needsYouCount
      controllers { id name status }
      sessions { id title }
      sessionTotalCount
      unreadTodoCount
    }
  }
`;

export async function waitForInbox<T = Record<string, any>>(
  user: FrontUser,
  predicate: (inbox: T) => boolean,
  options: { workspaceId?: string; limit?: number; timeoutMs?: number } = {},
): Promise<T> {
  return waitFor(
    async () => {
      const data = await gql<{ needsYouInbox: T }>(
        NEEDS_YOU_INBOX,
        { limit: options.limit ?? 50 },
        user.token,
        options.workspaceId ? { 'x-workspace-id': options.workspaceId } : undefined,
      );
      return predicate(data.needsYouInbox) ? data.needsYouInbox : undefined;
    },
    options.timeoutMs ?? 15_000,
    'needsYouInbox predicate',
  );
}

export async function measureP95(
  fn: () => Promise<number>,
  iterations = 20,
): Promise<{ p95: number; durations: number[] }> {
  await fn();
  await fn();
  const durations: number[] = [];
  for (let index = 0; index < iterations; index += 1) {
    const started = Date.now();
    await fn();
    durations.push(Date.now() - started);
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil(0.95 * sorted.length) - 1);
  return { p95: sorted[index]!, durations };
}

export async function assertNoSideEffect<T>(
  fn: () => Promise<T>,
  counters: () => Promise<Record<string, number>>,
): Promise<{ result: T; before: Record<string, number>; after: Record<string, number> }> {
  const before = await counters();
  const result = await fn();
  const after = await counters();
  return { result, before, after };
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}
