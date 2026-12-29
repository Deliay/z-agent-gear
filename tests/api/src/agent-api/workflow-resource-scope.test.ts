import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import mongoose from 'mongoose';
import {
  HAS_MONGO,
  HAS_REDIS,
  assertRequiredEnv,
  connectMongoIfNeeded,
  closeMongo,
  closeRedis,
  createUser,
  registerFakeController,
  createWorkspace,
  seedCloudHost,
  createTeamWorkspaceFixture,
  addTeamMember,
  simpleWorkflowNodes,
  workflowInstantiateInput,
  instantiateWorkflow,
  queryWorkflowInstance,
  listWorkflowInstances,
  homeWorkflowInstances,
  deleteWorkflowInstance,
  archiveWorkflowInstance,
  renameWorkflowInstance,
  continueWorkflowInstance,
  completeHumanNode,
  failNode,
  restartNode,
  rejectNode,
  createWorkgroup,
  queryWorkgroup,
  queryWorkgroupSummaries,
  archiveWorkgroup,
  deleteWorkgroup,
  releaseResourceScope,
  retryReleaseResourceScope,
  queryControllers,
  queryController,
  createGraphqlSession,
  closeSession,
  querySession,
  createSessionPtyToken,
  connectPtyAndOpen,
  createGatewayViaMcp,
  createGraphqlGateway,
  queryGateways,
  GATEWAYS_QUERY,
  mcpCall,
  callWorkflowTool,
  callAdminTool,
  callWorkgroupTool,
  setupActiveWorkflow,
  createWorkgroupAndWait,
  waitSessionIdling,
  readScopeDoc,
  readScopeByRoot,
  countScopesForRoot,
  readWorkflowDoc,
  readWorkgroupDoc,
  readSessionDoc,
  readGatewayDoc,
  readControllerDoc,
  readMemberDoc,
  setScopeFields,
  setWorkflowFields,
  setWorkgroupFields,
  setSessionStatus,
  setControllerStatus,
  seedLegacyWorkflow,
  seedLegacyWorkgroup,
  seedStaleBinding,
  seedResourceScope,
  seedWorkflowRoot,
  seedWorkgroupRoot,
  seedSessionDoc,
  seedGatewayDoc,
  getDb,
  oid,
  watchRedis,
  publishChannel,
  readScopeResult,
  deleteRedisKey,
  gql,
  gqlError,
  waitFor,
  sleep,
  type FakeController,
} from './workflow-resource-scope-support.js';
import { createPat, futureIso, McpTestClient, personalWorkspaceId } from '../support/control-plane.js';

// spec §2.2：API_URL / CONTROLLER_API_URL / INTERNAL_API_TOKEN 缺失整套显式失败
assertRequiredEnv();

beforeAll(async () => {
  assertRequiredEnv();
  if (HAS_MONGO) await connectMongoIfNeeded();
}, 30_000);

afterAll(async () => {
  await closeMongo();
  await closeRedis();
});

const activeFakes: FakeController[] = [];
afterEach(() => {
  for (const fake of activeFakes.splice(0)) {
    try {
      fake.disconnect();
    } catch {
      // ignore
    }
  }
});

async function makeFake(
  token: string,
  tag: string,
  opts?: Parameters<typeof registerFakeController>[2],
): Promise<FakeController> {
  const fake = await registerFakeController(token, tag, opts);
  activeFakes.push(fake);
  return fake;
}

async function base(tag: string, fakeOpts?: Parameters<typeof registerFakeController>[2]) {
  const user = await createUser();
  const fake = await makeFake(user.token, tag, fakeOpts);
  const workspaceId = await createWorkspace(user.token, fake.controllerId);
  return { user, fake, workspaceId };
}

const CREATE_TEMPLATE = `
  mutation CreateWorkflowTemplate($input: WorkflowTemplateInput!) {
    createWorkflowTemplate(input: $input) { id name version }
  }
`;
const CONFIGURE_WORKFLOW = `
  mutation ConfigureWorkflow($templateId: ID!, $input: ConfigureWorkflowInput!) {
    configureWorkflow(templateId: $templateId, input: $input) { id name controllerId }
  }
`;

async function createConfiguredWorkflow(token: string, controllerId: string): Promise<string> {
  const nodes = simpleWorkflowNodes();
  const template = await gql<{ createWorkflowTemplate: { id: string } }>(
    CREATE_TEMPLATE,
    {
      input: {
        name: `wfrs-tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        description: 'wfrs api test template',
        nodes: nodes.map((n) => ({
          nodeKey: n.nodeKey,
          type: n.type,
          name: n.name,
          stage: n.stage,
          prompts: n.prompts,
          artifactTitles: n.artifactTitles,
          dependsOn: n.dependsOn,
          requiresWorktree: n.requiresWorktree === true,
        })),
      },
    },
    token,
  );
  const configured = await gql<{ configureWorkflow: { id: string } }>(
    CONFIGURE_WORKFLOW,
    {
      templateId: template.createWorkflowTemplate.id,
      input: {
        name: `wfrs-cfg-${Date.now().toString(36)}`,
        controllerId,
        nodes,
      },
    },
    token,
  );
  return configured.configureWorkflow.id;
}

function humanTailNodes(): any[] {
  return [
    ...simpleWorkflowNodes(),
    {
      nodeKey: 'review',
      type: 'HUMAN',
      name: '评审',
      stage: '阶段二',
      dependsOn: ['exec'],
      requiresWorktree: false,
    },
  ];
}

const SEND_SESSION_MESSAGE = `
  mutation SendMessage($sessionId: ID!, $content: String!) {
    sendSessionMessage(sessionId: $sessionId, content: $content) { id direction type }
  }
`;
const REVERT_CHECKPOINT = `
  mutation Revert($sessionId: ID!, $checkpointId: ID!, $mode: CheckpointRevertMode!) {
    revertSessionToCheckpoint(sessionId: $sessionId, checkpointId: $checkpointId, mode: $mode) {
      success preRevertCheckpointId restoredPromptText error
    }
  }
`;
const RESUME_SESSION = `
  mutation Resume($id: ID!) { resumeSession(id: $id) { success status error } }
`;
const FORK_SESSION = `
  mutation Fork($input: ForkSessionInput!) {
    forkSession(input: $input) { session { id status forkedFromSessionId } }
  }
`;

async function createCheckpointForSession(
  token: string,
  fake: FakeController,
  sessionId: string,
  turnSeq = 1,
): Promise<string> {
  const sent = await gql<{ sendSessionMessage: { id: string } }>(
    SEND_SESSION_MESSAGE,
    { sessionId, content: `checkpoint-turn-${turnSeq}-${Date.now()}` },
    token,
  );
  fake.client.emit('git:checkpoint:created', {
    sessionId,
    turnMessageId: sent.sendSessionMessage.id,
    path: '/home/fake/ws',
    turnSeq,
    commitSha: `commit-${turnSeq}`,
    treeSha: `tree-${turnSeq}`,
    baseHeadSha: 'base',
    changedFilesCount: 0,
    partial: false,
    skippedPaths: [],
  });
  const db = await getDb();
  const doc = await waitFor(
    async () =>
      db.collection('sessioncheckpoints').findOne({
        sessionId: oid(sessionId),
        turnSeq,
      }),
    10_000,
    `checkpoint ${turnSeq} persisted`,
  );
  return String(doc._id);
}

// ---------------------------------------------------------------------------
// 4.1 归属、继承与默认模式（API-WFRS1~10）
// ---------------------------------------------------------------------------
describe('WFRS 4.1 ownership/inheritance/default mode (API-WFRS1~10)', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WFRS1 云电脑 USER 默认创建 SUB_WORKER 根 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w1', { type: 'cloud' });
      const workspaceId = await createWorkspace(user.token, fake.controllerId);
      const inst = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          name: 'cloud-default-root',
        }),
      );
      expect(inst.isolationMode).toBe('SUB_WORKER');
      expect(inst.resourceScopeRelation).toBe('OWNED');
      expect(inst.resourceScope?.id).toBeTruthy();
      expect(inst.resourceScope?.status).toBe('NONE');
      expect(inst.resourceScope?.degradeReason).toBeNull();
      expect(inst.resourceScope?.runtime).toBeNull();
      expect(inst.resourceUnreleased).toBe(false);
      expect(inst.resourceScope?.canRelease).toBe(false);

      const scope = await readScopeByRoot('WORKFLOW', inst.id);
      expect(scope).toBeTruthy();
      expect(String(scope.rootKind)).toBe('WORKFLOW');
      expect(String(scope.rootId)).toBe(inst.id);
      expect(String(scope.status)).toBe('NONE');
      expect(String(scope.controllerId)).toBe(fake.controllerId);
      expect(String(scope.userId)).toBe(user.userId);
      expect(String(scope.tenantId)).toBe(user.tenantId);
      expect(String(scope.resourceWorkspaceId)).toBe(inst.resourceWorkspaceId);
      expect(String(scope.rootName)).toBe('cloud-default-root');
      expect(fake.scopeEvents).toHaveLength(0);
    },
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS2 显式 SHARED 不创建 ResourceScope 且无降级误报 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w2');
      const inst = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SHARED',
        }),
      );
      expect(inst.isolationMode).toBe('SHARED');
      expect(inst.resourceScopeRelation).toBeNull();
      expect(inst.resourceScope).toBeNull();
      expect(inst.resourceUnreleased).toBe(false);
      expect(await readScopeByRoot('WORKFLOW', inst.id)).toBeNull();
      expect(await countScopesForRoot(inst.id)).toBe(0);
      expect(fake.scopeEvents).toHaveLength(0);
      const detail = await queryWorkflowInstance(user.token, inst.id);
      expect(detail.resourceScope).toBeNull();
      expect(detail.resourceUnreleased).toBe(false);
    },
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS3 local 控制器默认 SHARED 且不建 scope 文档 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w3');
      const inst = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({ controllerId: fake.controllerId, workspaceId }),
      );
      expect(inst.isolationMode).toBe('SHARED');
      expect(inst.resourceScopeId ?? null).toBeNull();
      expect(inst.resourceScopeRelation).toBeNull();
      expect(inst.resourceScope).toBeNull();
      expect(await readScopeByRoot('WORKFLOW', inst.id)).toBeNull();

      const controllerDoc = await readControllerDoc(fake.controllerId);
      expect(controllerDoc?.type).toBe('local');
    },
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS4 MCP 会话内派生继承同一 scope 与模式 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w4');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId, {
        isolationMode: 'SUB_WORKER',
        name: 'root-w4',
      });
      const result = await callAdminTool(
        fake, root.aiSessionToken, 
        root.aiSessionId,
        'instantiateWorkflowFromContent',
        {
          controllerId: fake.controllerId,
          workspaceId,
          name: 'child-w4',
          nodes: simpleWorkflowNodes(),
        },
      );
      expect(result.isError, JSON.stringify(result.data)).toBe(false);
      const childId = String(result.data.id);
      const child = await queryWorkflowInstance(user.token, childId);
      expect(child.resourceScope?.id).toBe(root.scopeId);
      expect(child.resourceScopeRelation).toBe('INHERITED');
      expect(child.isolationMode).toBe('SUB_WORKER');
      expect(child.resourceScope?.rootId).toBe(root.instanceId);
      expect(child.resourceUnreleased).toBe(false);
      const childDoc = await readWorkflowDoc(childId);
      expect(String(childDoc?.resourceScopeId)).toBe(root.scopeId);
      expect(await countScopesForRoot(childId)).toBe(0);
      expect(await readScopeByRoot('WORKFLOW', root.instanceId)).toBeTruthy();
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS5 多层嵌套继承且 scope.children 含子/孙摘要 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w5');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId, { name: 'root-w5' });
      const childM = await callAdminTool(fake, root.aiSessionToken, root.aiSessionId, 'instantiateWorkflowFromContent', {
        controllerId: fake.controllerId,
        workspaceId,
        name: 'child-w5',
        nodes: simpleWorkflowNodes(),
      });
      expect(childM.isError).toBe(false);
      const childId = String(childM.data.id);
      const child = await queryWorkflowInstance(user.token, childId);
      const childHuman = child.nodes.find((n: any) => n.type === 'HUMAN');
      await completeHumanNode(user.token, childId, childHuman.id, 'child start');
      const childSession = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, childId);
          const ai = cur.nodes.find((n: any) => n.type === 'AI');
          return ai?.sessionId && ai.status === 'RUNNING' ? String(ai.sessionId) : undefined;
        },
        15_000,
        'child AI session start',
      );
      await waitSessionIdling(user.token, childSession, 15_000);
      const grandM = await callAdminTool(fake, fake.sessionToken(childSession), childSession, 'instantiateWorkflowFromContent', {
        controllerId: fake.controllerId,
        workspaceId,
        name: 'grand-w5',
        nodes: simpleWorkflowNodes(),
      });
      expect(grandM.isError).toBe(false);
      const grandId = String(grandM.data.id);
      const grand = await queryWorkflowInstance(user.token, grandId);
      expect(grand.resourceScope?.id).toBe(root.scopeId);
      expect(grand.resourceScopeRelation).toBe('INHERITED');
      expect(await countScopesForRoot(grandId)).toBe(0);
      const scope = await queryWorkflowInstance(user.token, root.instanceId);
      expect(scope.resourceScope.children).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'WORKFLOW', id: childId, name: 'child-w5' }),
          expect.objectContaining({ kind: 'WORKFLOW', id: grandId, name: 'grand-w5' }),
        ]),
      );
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS6 跨控制器派生显式拒绝 RESOURCE_SCOPE_CONTROLLER_MISMATCH (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w6');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const otherFake = await makeFake(user.token, 'w6b');
      const otherWs = await createWorkspace(user.token, otherFake.controllerId);
      const db = await getDb();
      const beforeInstances = await db.collection('workflowinstances').countDocuments({
        userId: oid(user.userId),
      });
      const beforeScopes = await db.collection('resourcescopes').countDocuments({
        userId: oid(user.userId),
      });
      const result = await callAdminTool(fake, root.aiSessionToken, root.aiSessionId, 'instantiateWorkflowFromContent', {
        controllerId: otherFake.controllerId,
        workspaceId: otherWs,
        name: 'mismatch-child',
        nodes: simpleWorkflowNodes(),
      });
      expect(result.isError).toBe(true);
      expect(result.data.code).toBe('RESOURCE_SCOPE_CONTROLLER_MISMATCH');
      expect(result.text).toContain('RESOURCE_SCOPE_CONTROLLER_MISMATCH');
      expect(
        await db.collection('workflowinstances').countDocuments({ userId: oid(user.userId) }),
      ).toBe(beforeInstances);
      expect(
        await db.collection('resourcescopes').countDocuments({ userId: oid(user.userId) }),
      ).toBe(beforeScopes);
      expect(otherFake.starts).toHaveLength(0);
      const fresh = await queryWorkflowInstance(user.token, root.instanceId);
      expect(fresh.resourceScope?.status).toBe('ACTIVE');
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS7 control-plane trigger_workflow 不建域 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w7', { type: 'cloud' });
      const projectWorkspaceId = await createWorkspace(user.token, fake.controllerId);
      const configuredWorkflowId = await createConfiguredWorkflow(user.token, fake.controllerId);
      const globalWorkspaceId = await personalWorkspaceId(user.token);
      const pat = await createPat(user.token, {
        name: `wfrs-pat-${Date.now()}`,
        workspaceIds: [globalWorkspaceId],
        scopes: ['WORKFLOWS_TRIGGER'],
        expiresAt: futureIso(30),
      });
      const client = new McpTestClient(pat.rawToken);
      await client.initialize();
      await client.notifyInitialized();
      const result = await client.callTool('trigger_workflow', {
        workspaceId: globalWorkspaceId,
        configuredWorkflowId,
        controllerId: fake.controllerId,
        projectWorkspaceId,
        name: 'automation-w7',
      });
      expect(result.isError, JSON.stringify(result)).toBe(false);
      expect(result.data.instanceId).toBeTruthy();
      const inst = await queryWorkflowInstance(user.token, result.data.instanceId);
      expect(inst.resourceScope).toBeNull();
      expect(inst.resourceScopeRelation).toBeNull();
      expect(inst.isolationMode === 'SHARED' || inst.isolationMode === null).toBe(true);
      expect(inst.resourceUnreleased).toBe(false);
      expect(await readScopeByRoot('WORKFLOW', inst.id)).toBeNull();
      expect(fake.scopeEvents).toHaveLength(0);
      await client.deleteSession();
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS8 用户建组云电脑默认子工作隔离并创建 WORKGROUP scope (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w8', { type: 'cloud' });
      const workspaceId = await createWorkspace(user.token, fake.controllerId);
      await seedCloudHost(user, fake.controllerId, workspaceId);
      const wg = await createWorkgroupAndWait(user.token, fake, {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workspaceId,
        name: 'cloud-group-w8',
        worktreeMode: 'NONE',
      });
      expect(wg.view.isolationMode).toBe('SUB_WORKER');
      expect(wg.view.resourceScopeRelation).toBe('OWNED');
      expect(wg.view.resourceScope?.id).toBeTruthy();
      await waitFor(
        async () => {
          const doc = await readScopeDoc(wg.view.resourceScope.id);
          return doc?.status === 'ACTIVE' ? true : undefined;
        },
        15_000,
        'cloud workgroup scope ACTIVE',
      );
      const scope = await readScopeByRoot('WORKGROUP', wg.view.id);
      expect(String(scope.rootKind)).toBe('WORKGROUP');
      expect(String(scope.resourceWorkspaceId)).toBe(wg.view.workspaceId);
      expect(String(scope.rootName)).toBe('cloud-group-w8');
      expect(String(scope.status)).toBe('ACTIVE');
      const orchStart = fake.starts.find((s) => s.sessionId === wg.orchestratorSessionId);
      expect(orchStart?.resourceScopeId).toBe(wg.view.resourceScope.id);
      const sessionDoc = await readSessionDoc(wg.orchestratorSessionId);
      expect(String(sessionDoc?.resourceScopeId)).toBe(wg.view.resourceScope.id);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS9 建组显式 SHARED / local 默认 / MCP 无父 scope 均不建域 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w9');
      const shared = await createWorkgroupAndWait(user.token, fake, {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workspaceId,
        isolationMode: 'SHARED',
        worktreeMode: 'NONE',
      });
      expect(shared.view.isolationMode).toBe('SHARED');
      expect(shared.view.resourceScope).toBeNull();
      expect(shared.view.resourceScopeRelation).toBeNull();
      expect(shared.view.resourceUnreleased).toBe(false);
      expect(await readScopeByRoot('WORKGROUP', shared.view.id)).toBeNull();
      expect(fake.scopeEvents).toHaveLength(0);

      const localDefault = await createWorkgroupAndWait(user.token, fake, {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workspaceId,
        worktreeMode: 'NONE',
      });
      expect(localDefault.view.isolationMode).toBe('SHARED');
      expect(localDefault.view.resourceScope).toBeNull();
      expect(localDefault.view.resourceUnreleased).toBe(false);
      expect(await readScopeByRoot('WORKGROUP', localDefault.view.id)).toBeNull();

      const session = await createGraphqlSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workspaceId,
      });
      await waitFor(
        () => fake.starts.find((s) => s.sessionId === session.id),
        15_000,
        'ordinary session start',
      );
      const sessionToken = fake.sessionToken(session.id);
      const created = await callWorkgroupTool(fake, sessionToken, session.id, 'workgroup_create', {
        name: 'mcp-noscope-w9',
        goal: 'no scope',
        worktree_mode: 'NONE',
      });
      expect(created.isError, JSON.stringify(created.data)).toBe(false);
      const group = await queryWorkgroup(user.token, created.data.workgroupId);
      expect(group.isolationMode).toBe('SHARED');
      expect(group.resourceScope).toBeNull();
      expect(group.resourceScopeRelation).toBeNull();
      expect(group.resourceUnreleased).toBe(false);
      expect(await readScopeByRoot('WORKGROUP', group.id)).toBeNull();
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS10 MCP workgroup_create 继承会话 scope 且成员会话同 scope (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w10');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId, { name: 'root-w10' });
      const created = await callWorkgroupTool(fake, root.aiSessionToken, root.aiSessionId, 'workgroup_create', {
        name: 'mcp-child-w10',
        goal: 'inherit scope',
        worktree_mode: 'NONE',
      });
      expect(created.isError, JSON.stringify(created.data)).toBe(false);
      const groupId = String(created.data.workgroupId);
      const group = await queryWorkgroup(user.token, groupId);
      expect(group.resourceScope?.id).toBe(root.scopeId);
      expect(group.resourceScopeRelation).toBe('INHERITED');
      expect(group.isolationMode).toBe('SUB_WORKER');
      expect(group.resourceUnreleased).toBe(false);
      expect(await countScopesForRoot(groupId)).toBe(0);
      const orchestrator = group.members.find((m: any) => m.slug === 'orchestrator');
      const sessionDoc = await readSessionDoc(orchestrator.sessionId);
      expect(String(sessionDoc?.resourceScopeId)).toBe(root.scopeId);
      const start = await waitFor(
        () => fake.starts.find((s) => s.sessionId === orchestrator.sessionId),
        15_000,
        'child workgroup orchestrator start',
      );
      expect(start.resourceScopeId).toBe(root.scopeId);
      const groupDoc = await readWorkgroupDoc(groupId);
      expect(String(groupDoc?.resourceScopeId)).toBe(root.scopeId);
    },
    90_000,
  );
});

// ---------------------------------------------------------------------------
// 4.2 控制器能力、协议与初始化（API-WFRS11~21；API-WFRS15 慢用例移至套件末尾）
// ---------------------------------------------------------------------------
describe('WFRS 4.2 controller capabilities/protocol/init (API-WFRS11~21)', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WFRS11 register 能力白名单归一化 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const valid = await makeFake(user.token, 'cap-valid', {
        capabilities: { supported: true, cgroupV2: true, dockerProxy: true, platform: 'linux' },
      });
      const coerced = await makeFake(user.token, 'cap-coerced', {
        capabilities: { supported: 'true', cgroupV2: 1, dockerProxy: 'yes', platform: 'linux', junk: 1 },
      });
      const malformed = await makeFake(user.token, 'cap-bad-platform', {
        capabilities: { supported: true, cgroupV2: true, dockerProxy: true, platform: 'evil-platform-too-long' },
      });
      const legacy = await makeFake(user.token, 'cap-legacy', { omitCapabilities: true });

      for (const [fake, expected] of [
        [valid, { supported: true, cgroupV2: true, dockerProxy: true, platform: 'linux' }],
        [coerced, { supported: false, cgroupV2: false, dockerProxy: false, platform: 'linux' }],
        [malformed, null],
        [legacy, null],
      ] as const) {
        const q = await queryController(user.token, fake.controllerId);
        expect(q.resourceScopeCapabilities, fake.tag).toEqual(expected);
        const doc = await readControllerDoc(fake.controllerId);
        if (expected === null) expect(doc?.resourceScopeCapabilities ?? null).toBeNull();
        else expect(doc?.resourceScopeCapabilities).toMatchObject(expected);
      }
      const list = await queryControllers(user.token);
      expect(list.find((c) => c.id === valid.controllerId)?.resourceScopeCapabilities).toEqual({
        supported: true,
        cgroupV2: true,
        dockerProxy: true,
        platform: 'linux',
      });
    },
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS12 旧版/不支持控制器自动 DEGRADED 且流程继续 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'legacy-degrade', { omitCapabilities: true });
      const workspaceId = await createWorkspace(user.token, fake.controllerId);
      const inst = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SUB_WORKER',
          name: 'degraded-w12',
        }),
      );
      const human = inst.nodes.find((n: any) => n.type === 'HUMAN');
      const ai = inst.nodes.find((n: any) => n.type === 'AI');
      await completeHumanNode(user.token, inst.id, human.id, 'start');
      const running = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, inst.id);
          const node = cur.nodes.find((n: any) => n.id === ai.id);
          return node?.status === 'RUNNING' && node.sessionId ? { cur, sessionId: String(node.sessionId) } : undefined;
        },
        20_000,
        'AI node running in degraded scope',
      );
      await waitSessionIdling(user.token, running.sessionId, 15_000);
      expect(fake.scopeInitEvents).toHaveLength(0);
      const start = fake.starts.find((s) => s.sessionId === running.sessionId);
      expect(start).toBeTruthy();
      expect(start?.resourceScopeId).toBeUndefined();
      const scope = await readScopeByRoot('WORKFLOW', inst.id);
      expect(String(scope?.status)).toBe('DEGRADED');
      expect(String(scope?.degradeReason ?? '')).not.toBe('');
      expect(scope?.runtime ?? null).toBeNull();
      const sessionDoc = await readSessionDoc(running.sessionId);
      expect(String(sessionDoc?.resourceScopeId)).toBe(String(scope?._id));
      expect(running.cur.resourceUnreleased).toBe(true);
      expect(running.cur.resourceScope?.degradeReason).toBeTruthy();
      expect(running.cur.resourceScope?.runtime).toBeNull();
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS13 scope:init 先于 acp:start 且 ACTIVE/generation/runtime 正确 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w13');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      expect(fake.scopeInitEvents).toHaveLength(1);
      const initEv = fake.scopeInitEvents[0];
      expect(initEv.payload.scopeId).toBe(root.scopeId);
      expect(initEv.payload.generation).toBe(1);
      expect(initEv.payload.requestId).toBeTruthy();
      const initIdx = fake.timeline.findIndex((t) => t.event === 'scope:init' && t.payload?.scopeId === root.scopeId);
      const startIdx = fake.timeline.findIndex((t) => t.event === 'acp:start' && t.payload?.sessionId === root.aiSessionId);
      expect(initIdx).toBeGreaterThanOrEqual(0);
      expect(startIdx).toBeGreaterThan(initIdx);
      const scopeDoc = await readScopeDoc(root.scopeId);
      expect(String(scopeDoc?.status)).toBe('ACTIVE');
      expect(Number(scopeDoc?.generation)).toBe(1);
      expect(scopeDoc?.runtime).toMatchObject({ cgroupV2: true, dockerProxy: true });
      const start = fake.starts.find((s) => s.sessionId === root.aiSessionId);
      expect(start?.resourceScopeId).toBe(root.scopeId);
      const sessionDoc = await readSessionDoc(root.aiSessionId);
      expect(String(sessionDoc?.resourceScopeId)).toBe(root.scopeId);
      expect(root.scope.runtime).toEqual({ cgroupV2: true, dockerProxy: true });
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS14 scope:init 返回 CGROUP_UNAVAILABLE 降级且不无限重试 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w14', { failInitCode: 'CGROUP_UNAVAILABLE' });
      const workspaceId = await createWorkspace(user.token, fake.controllerId);
      const inst = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SUB_WORKER',
          name: 'cgroup-fail-w14',
        }),
      );
      const human = inst.nodes.find((n: any) => n.type === 'HUMAN');
      const ai = inst.nodes.find((n: any) => n.type === 'AI');
      await completeHumanNode(user.token, inst.id, human.id, 'start');
      const running = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, inst.id);
          const node = cur.nodes.find((n: any) => n.id === ai.id);
          return node?.status === 'RUNNING' && node.sessionId ? { cur, sessionId: String(node.sessionId) } : undefined;
        },
        20_000,
        'AI node running after init failure',
      );
      await waitSessionIdling(user.token, running.sessionId, 15_000);
      expect(fake.scopeInitEvents).toHaveLength(1);
      const scope = await readScopeByRoot('WORKFLOW', inst.id);
      expect(String(scope?.status)).toBe('DEGRADED');
      expect(String(scope?.degradeReason)).toContain('CGROUP_UNAVAILABLE');
      const start = fake.starts.find((s) => s.sessionId === running.sessionId);
      expect(start?.resourceScopeId).toBeUndefined();
      const sessionDoc = await readSessionDoc(running.sessionId);
      expect(String(sessionDoc?.resourceScopeId)).toBe(String(scope?._id));
      expect(running.cur.resourceScope?.status).toBe('DEGRADED');
      expect(running.cur.resourceScope?.runtime).toBeNull();
      expect(running.cur.resourceUnreleased).toBe(true);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS16 init 成功 CAS 失败后强制补偿重发幂等 scope:release (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w16', { initDelayMs: 1200 });
      const workspaceId = await createWorkspace(user.token, fake.controllerId);
      const inst = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SUB_WORKER',
          name: 'cas-compensate-w16',
        }),
      );
      const human = inst.nodes.find((n: any) => n.type === 'HUMAN');
      const completePromise = completeHumanNode(user.token, inst.id, human.id, 'start');
      await waitFor(
        () => (fake.scopeInitEvents.length >= 1 ? fake.scopeInitEvents[0] : undefined),
        10_000,
        'scope:init delivered',
      );
      const scope = await readScopeByRoot('WORKFLOW', inst.id);
      expect(String(scope?.status)).toBe('PROVISIONING');
      await setScopeFields(String(scope._id), {
        status: 'RELEASED',
        releasedAt: new Date(),
        releaseReason: 'MANUAL',
      });
      await completePromise;
      await waitFor(
        () => (fake.scopeReleaseEvents.length >= 1 ? true : undefined),
        10_000,
        'compensation scope:release',
      );
      const fresh = await readScopeDoc(String(scope._id));
      expect(String(fresh?.status)).toBe('RELEASED');
      expect(fake.scopeReleaseEvents.some((ev) => ev.payload.generation === 1)).toBe(true);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS17 scope:release 幂等 / 重复调用 / SCOPE_NOT_FOUND 视同成功 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w17');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const released = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(released.status).toBe('RELEASED');
      expect(fake.scopeReleaseEvents).toHaveLength(1);
      expect(fake.scopeReleaseEvents[0].payload.scopeId).toBe(root.scopeId);
      expect(fake.scopeReleaseEvents[0].payload.controllerId).toBe(fake.controllerId);
      expect(fake.scopeReleaseEvents[0].payload.requestId).toBeTruthy();
      const scopeDoc = await readScopeDoc(root.scopeId);
      expect(String(scopeDoc?.releaseReason)).toBe('MANUAL');
      expect(scopeDoc?.releasedAt).toBeTruthy();

      const again = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(again.status).toBe('RELEASED');
      expect(fake.scopeReleaseEvents).toHaveLength(1);
      expect(again.canRelease).toBe(false);

      const user2 = await createUser();
      const fake2 = await makeFake(user2.token, 'w17b', { releaseNotFound: true });
      const ws2 = await createWorkspace(user2.token, fake2.controllerId);
      const root2 = await setupActiveWorkflow(user2.token, fake2, ws2);
      const notFoundRelease = await releaseResourceScope(user2.token, 'WORKFLOW', root2.instanceId);
      expect(notFoundRelease.status).toBe('RELEASED');
      expect(fake2.scopeReleaseEvents).toHaveLength(1);
    },
    60_000,
  );

  it.skipIf(!HAS_REDIS)(
    'API-WFRS18 非法 scopeId 拒绝且回错误结果与状态事件 (需 REDIS_URL)',
    async () => {
      const { fake } = await base('w18');
      const watcher = await watchRedis('scope:status', (ev) => ev.requestId === 'bad1');
      try {
        await publishChannel('session:command', {
          type: 'scope:init',
          requestId: 'bad1',
          controllerId: fake.controllerId,
          scopeId: '../../etc',
          generation: 1,
        });
        const result = await waitFor(
          async () => {
            const r = await readScopeResult('bad1');
            return r.parsed ? r : undefined;
          },
          10_000,
          'invalid scopeId result key',
        );
        expect(result.parsed.success).toBe(false);
        expect(String(result.parsed.error ?? '')).toContain('INVALID_SCOPE_ID');
        expect(result.ttl).toBeGreaterThan(0);
        expect(result.ttl).toBeLessThanOrEqual(60);
        const envelope = await watcher.waitFor((ev) => ev.requestId === 'bad1', 10_000);
        expect(envelope.success).toBe(false);
        expect(String(envelope.error ?? '')).toContain('INVALID_SCOPE_ID');
        expect(fake.scopeEvents).toHaveLength(0);
      } finally {
        await watcher.close();
        await deleteRedisKey('scope:result:bad1').catch(() => undefined);
      }
    },
    30_000,
  );

  it.skipIf(!HAS_REDIS)(
    'API-WFRS19 结果键 EX 60 与 scope:status 信封字段 (需 REDIS_URL)',
    async () => {
      const { fake } = await base('w19');
      const validScopeId = oid().toString();
      const requestId = `wfr19_${Date.now()}`;
      const watcher = await watchRedis('scope:status', (ev) => ev.requestId === requestId);
      try {
        await publishChannel('session:command', {
          type: 'scope:init',
          requestId,
          controllerId: fake.controllerId,
          scopeId: validScopeId,
          generation: 1,
          _meta: { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' },
        });
        const envelope = await watcher.waitFor((ev) => ev.requestId === requestId, 10_000);
        expect(envelope).toMatchObject({
          event: 'scope:init:result',
          type: 'scope:init:result',
          controllerId: fake.controllerId,
          scopeId: validScopeId,
          requestId,
          success: true,
        });
        expect(envelope.runtime).toMatchObject({ cgroupV2: true, dockerProxy: true });
        expect(typeof envelope._meta?.traceparent).toBe('string');
        const result = await readScopeResult(requestId);
        expect(result.parsed).toMatchObject({
          requestId,
          scopeId: validScopeId,
          success: true,
        });
        expect(result.ttl).toBeGreaterThan(0);
        expect(result.ttl).toBeLessThanOrEqual(60);

        const failReq = `${requestId}_fail`;
        const failWatch = await watchRedis('scope:status', (ev) => ev.requestId === failReq);
        try {
          fake.client.emit('scope:init:result', {
            requestId: failReq,
            scopeId: validScopeId,
            success: false,
            error: 'CGROUP_UNAVAILABLE',
          });
          const failEnv = await failWatch.waitFor((ev) => ev.requestId === failReq, 10_000);
          expect(failEnv.success).toBe(false);
          expect(failEnv.error).toBe('CGROUP_UNAVAILABLE');
          const failResult = await readScopeResult(failReq);
          expect(failResult.parsed.success).toBe(false);
          expect(failResult.ttl).toBeLessThanOrEqual(60);
        } finally {
          await failWatch.close();
          await deleteRedisKey(`scope:result:${failReq}`).catch(() => undefined);
        }
      } finally {
        await watcher.close();
        await deleteRedisKey(`scope:result:${requestId}`).catch(() => undefined);
      }
    },
    30_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_REDIS)(
    'API-WFRS20 离线控制器命令回失败结果且平台清理仍完成 (需 MONGODB_URI / REDIS_URL)',
    async () => {
      const { user, fake, workspaceId } = await base('w20');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'offline-gw-w20', 4210);
      fake.disconnect();
      await waitFor(
        async () => ((await readControllerDoc(fake.controllerId))?.status === 'offline' ? true : undefined),
        10_000,
        'controller offline',
      );
      const watcher = await watchRedis('scope:status', (ev) => ev.error === 'CONTROLLER_OFFLINE');
      try {
        const result = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
        expect(result.status).toBe('RELEASE_FAILED');
        expect(String(result.releaseError ?? '')).toContain('CONTROLLER_OFFLINE');
        expect(result.canRelease).toBe(false);
        expect(result.canRetryRelease).toBe(true);
        expect(result.resourceUnreleased).toBe(true);
        const sessionDoc = await readSessionDoc(root.aiSessionId);
        expect(sessionDoc?.status).toBe('ended');
        const db = await getDb();
        expect(await db.collection('gateways').countDocuments({ resourceScopeId: oid(root.scopeId) })).toBe(0);
        const statusEv = await watcher.waitFor((ev) => ev.success === false, 10_000);
        expect(statusEv.error).toBe('CONTROLLER_OFFLINE');
        const scopeDoc = await readScopeDoc(root.scopeId);
        expect(String(scopeDoc?.status)).toBe('RELEASE_FAILED');
        expect(String(scopeDoc?.releaseError ?? '')).not.toBe('');
        expect(Number(scopeDoc?.releaseAttempts)).toBeGreaterThanOrEqual(1);
      } finally {
        await watcher.close();
      }
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS21 控制器能力读模型与旧版兼容 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const supported = await makeFake(user.token, 'w21-sup', { ptyAvailable: true });
      const unsupported = await makeFake(user.token, 'w21-uns', {
        capabilities: { supported: false, cgroupV2: false, dockerProxy: false, platform: 'darwin' },
        ptyAvailable: false,
      });
      const legacy = await makeFake(user.token, 'w21-legacy', { omitCapabilities: true, ptyAvailable: true });

      const sup = await queryController(user.token, supported.controllerId);
      expect(sup.resourceScopeCapabilities).toEqual({
        supported: true,
        cgroupV2: true,
        dockerProxy: true,
        platform: 'linux',
      });
      expect(sup.ptyAvailable).toBe(true);

      const uns = await queryController(user.token, unsupported.controllerId);
      expect(uns.resourceScopeCapabilities).toEqual({
        supported: false,
        cgroupV2: false,
        dockerProxy: false,
        platform: 'darwin',
      });
      expect(uns.ptyAvailable).toBe(false);

      const leg = await queryController(user.token, legacy.controllerId);
      expect(leg.resourceScopeCapabilities).toBeNull();
      expect(leg.ptyAvailable).toBe(true);

      const list = await queryControllers(user.token);
      expect(list.find((c) => c.id === legacy.controllerId)?.resourceScopeCapabilities ?? null).toBeNull();
    },
  );
});

// ---------------------------------------------------------------------------
// 4.3 作用域下发与资源绑定（API-WFRS22~31）
// ---------------------------------------------------------------------------
describe('WFRS 4.3 scope dispatch and resource binding (API-WFRS22~31)', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WFRS22 单节点 DONE 不释放、会话关闭但 scope 保持 ACTIVE (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w22');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId, {
        nodes: humanTailNodes(),
      });
      const done = await callWorkflowTool(fake, root.aiSessionToken, root.aiSessionId, 'completeCurrentNode', {
        artifacts: [{ title: '执行结果', value: 'done' }],
      });
      expect(done.isError, JSON.stringify(done.data)).toBe(false);
      await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, root.instanceId);
          const exec = cur.nodes.find((n: any) => n.nodeKey === 'exec');
          return exec?.status === 'DONE' ? cur : undefined;
        },
        15_000,
        'exec DONE',
      );
      await waitFor(
        async () => ((await readSessionDoc(root.aiSessionId))?.status === 'ended' ? true : undefined),
        10_000,
        'node session ended',
      );
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      const scope = await readScopeDoc(root.scopeId);
      expect(String(scope?.status)).toBe('ACTIVE');
      const detail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(detail.resourceUnreleased).toBe(true);
      expect(detail.resourceScope?.status).toBe('ACTIVE');
      expect(fake.stops.some((s) => s.sessionId === root.aiSessionId)).toBe(true);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS23 跨节点复用同 scope（scope:init 仅 1 次、generation 不变）(需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w23');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId, {
        nodes: simpleWorkflowNodes({ extraAi: true }),
      });
      const done = await callWorkflowTool(fake, root.aiSessionToken, root.aiSessionId, 'completeCurrentNode', {
        artifacts: [{ title: '执行结果', value: 'stage1 done' }],
      });
      expect(done.isError, JSON.stringify(done.data)).toBe(false);
      const second = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, root.instanceId);
          const node = cur.nodes.find((n: any) => n.nodeKey === 'second');
          return node?.sessionId && node.status === 'RUNNING' ? String(node.sessionId) : undefined;
        },
        15_000,
        'second AI node session',
      );
      await waitSessionIdling(user.token, second, 15_000);
      const secondStart = fake.starts.find((s) => s.sessionId === second);
      expect(secondStart?.resourceScopeId).toBe(root.scopeId);
      expect(fake.scopeInitEvents).toHaveLength(1);
      const scope = await readScopeDoc(root.scopeId);
      expect(Number(scope?.generation)).toBe(1);
      expect(String(scope?.status)).toBe('ACTIVE');
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS24 acp:resume / acp:rebuild 双重门控（DEGRADED 省略字段但保留 Session.resourceScopeId）(需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w24');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);

      await setSessionStatus(root.aiSessionId, 'ended');
      const resumed = await gql<any>(RESUME_SESSION, { id: root.aiSessionId }, user.token);
      expect(resumed.resumeSession).toBeTruthy();
      const resumePayload = await waitFor(
        () => [...fake.resumes].reverse().find((r) => r.sessionId === root.aiSessionId),
        10_000,
        'acp:resume active',
      );
      expect(resumePayload.resourceScopeId).toBe(root.scopeId);
      await waitSessionIdling(user.token, root.aiSessionId, 15_000).catch(() => undefined);

      const cpId = await createCheckpointForSession(user.token, fake, root.aiSessionId, 1);
      const reverted = await gql<any>(
        REVERT_CHECKPOINT,
        { sessionId: root.aiSessionId, checkpointId: cpId, mode: 'CODE_AND_CONVERSATION' },
        user.token,
      );
      expect(reverted.revertSessionToCheckpoint.success, JSON.stringify(reverted)).toBe(true);
      const rebuildPayload = await waitFor(
        () => [...fake.rebuilds].reverse().find((r) => r.sessionId === root.aiSessionId),
        15_000,
        'acp:rebuild active',
      );
      expect(rebuildPayload.resourceScopeId).toBe(root.scopeId);

      await setScopeFields(root.scopeId, { status: 'DEGRADED', degradeReason: 'test-degrade', runtime: null });
      await setSessionStatus(root.aiSessionId, 'ended');
      await gql<any>(RESUME_SESSION, { id: root.aiSessionId }, user.token);
      const degradedResume = await waitFor(
        () => {
          const rows = fake.resumes.filter((r) => r.sessionId === root.aiSessionId);
          return rows.length >= 2 ? rows[rows.length - 1] : undefined;
        },
        10_000,
        'acp:resume degraded',
      );
      expect(degradedResume.resourceScopeId).toBeUndefined();
      const sessionDoc = await readSessionDoc(root.aiSessionId);
      expect(String(sessionDoc?.resourceScopeId)).toBe(root.scopeId);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS25 fork/普通会话不带域且不引用 scope (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w25');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const forked = await gql<{ forkSession: { session: { id: string } } }>(
        FORK_SESSION,
        { input: { sessionId: root.aiSessionId } },
        user.token,
      );
      const forkId = forked.forkSession.session.id;
      await waitFor(
        () => fake.forks.find((f) => f.sessionId === forkId),
        10_000,
        'acp:fork delivered',
      );
      await waitSessionIdling(user.token, forkId, 15_000).catch(() => undefined);
      const forkPayload = fake.forks.find((f) => f.sessionId === forkId);
      expect(forkPayload?.resourceScopeId).toBeUndefined();
      expect((await readSessionDoc(forkId))?.resourceScopeId ?? null).toBeNull();

      const normal = await createGraphqlSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workspaceId,
      });
      await waitFor(
        () => fake.starts.find((s) => s.sessionId === normal.id),
        15_000,
        'normal session acp:start',
      );
      await waitSessionIdling(user.token, normal.id, 15_000).catch(() => undefined);
      const normalStart = fake.starts.find((s) => s.sessionId === normal.id);
      expect(normalStart?.resourceScopeId).toBeUndefined();
      expect((await readSessionDoc(normal.id))?.resourceScopeId ?? null).toBeNull();
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS26 Gateway 从调用会话继承 scope，普通/GraphQL 创建为 null (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w26');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const created = await createGatewayViaMcp(
        fake,
        root.aiSessionToken,
        root.aiSessionId,
        'scope-gw-w26',
        4226,
      );
      expect(created.isError, JSON.stringify(created.data)).toBe(false);
      expect(created.data.endpoint).toBeTruthy();
      const db = await getDb();
      const gwDoc = await db.collection('gateways').findOne({
        controllerId: oid(fake.controllerId),
        name: 'scope-gw-w26',
      });
      expect(gwDoc).toBeTruthy();
      expect(String(gwDoc?.resourceScopeId)).toBe(root.scopeId);

      const normal = await createGraphqlSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workspaceId,
      });
      await waitFor(
        () => fake.starts.find((s) => s.sessionId === normal.id),
        15_000,
        'normal session start',
      );
      const normalToken = fake.sessionToken(normal.id);
      const normalGw = await createGatewayViaMcp(fake, normalToken, normal.id, 'normal-gw-w26', 4227);
      expect(normalGw.isError).toBe(false);
      const normalDoc = await db.collection('gateways').findOne({
        controllerId: oid(fake.controllerId),
        name: 'normal-gw-w26',
      });
      expect(normalDoc?.resourceScopeId ?? null).toBeNull();

      const graphqlGw = await createGraphqlGateway(user.token, fake.controllerId, 'graphql-gw-w26', 4228);
      expect(graphqlGw.resourceScopeId ?? null).toBeNull();
      expect(graphqlGw.endpoint).toBeTruthy();
      const list = await queryGateways(user.token, fake.controllerId);
      const scopeRow = list.gateways.find((g: any) => g.name === 'scope-gw-w26');
      expect(scopeRow.resourceScopeId).toBe(root.scopeId);
      expect(scopeRow.endpoint).toBe(created.data.endpoint);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS27 Gateway 归属按 scope 区分且列表仍按用户鉴权 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w27');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const gw1 = await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'root-gw-w27', 4229);
      expect(gw1.isError).toBe(false);
      const childM = await callAdminTool(fake, root.aiSessionToken, root.aiSessionId, 'instantiateWorkflowFromContent', {
        controllerId: fake.controllerId,
        workspaceId,
        name: 'child-gw-w27',
        nodes: simpleWorkflowNodes(),
      });
      expect(childM.isError).toBe(false);
      const childId = String(childM.data.id);
      const child = await queryWorkflowInstance(user.token, childId);
      const childHuman = child.nodes.find((n: any) => n.type === 'HUMAN');
      await completeHumanNode(user.token, childId, childHuman.id, 'start child');
      const childSession = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, childId);
          const ai = cur.nodes.find((n: any) => n.type === 'AI');
          return ai?.sessionId && ai.status === 'RUNNING' ? String(ai.sessionId) : undefined;
        },
        15_000,
        'child AI session',
      );
      await waitSessionIdling(user.token, childSession, 15_000).catch(() => undefined);
      const childToken = fake.sessionToken(childSession);
      const gw2 = await createGatewayViaMcp(fake, childToken, childSession, 'child-gw-w27', 4230);
      expect(gw2.isError).toBe(false);
      const normalGw = await createGraphqlGateway(user.token, fake.controllerId, 'plain-gw-w27', 4231);
      expect(normalGw.resourceScopeId).toBeNull();

      const db = await getDb();
      const rows = await db
        .collection('gateways')
        .find({ controllerId: oid(fake.controllerId) })
        .toArray();
      const byName = new Map(rows.map((r) => [r.name, r]));
      expect(String(byName.get('root-gw-w27')?.resourceScopeId)).toBe(root.scopeId);
      expect(String(byName.get('child-gw-w27')?.resourceScopeId)).toBe(root.scopeId);
      expect(byName.get('plain-gw-w27')?.resourceScopeId ?? null).toBeNull();
      const scopeDetail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(scopeDetail.resourceScope.gateways.map((g: any) => g.name).sort()).toEqual(
        ['child-gw-w27', 'root-gw-w27'],
      );

      const other = await createUser();
      const otherError = await gqlError(GATEWAYS_QUERY, { controllerId: fake.controllerId }, other.token);
      expect(otherError.message).toBe('Controller not found');
      expect(otherError.code).toBe('NOT_FOUND');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS28 PTY 令牌/pty:open 在 ACTIVE 匹配时携带 resourceScopeId (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w28');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const issued = await createSessionPtyToken(user.token, root.aiSessionId);
      expect(issued.token).toBeTruthy();
      const conn = await connectPtyAndOpen(user.token, issued.token, issued.ptyId);
      try {
        const open = await waitFor(
          () => fake.ptyOpens.find((p) => p.ptyId === issued.ptyId),
          10_000,
          'pty:open active',
        );
        expect(open.resourceScopeId).toBe(root.scopeId);
        expect(open.sessionId).toBe(root.aiSessionId);
        const sessionDoc = await readSessionDoc(root.aiSessionId);
        expect(String(sessionDoc?.resourceScopeId)).toBe(root.scopeId);
      } finally {
        conn.close();
      }
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS29 PTY 门控失败（DEGRADED/控制器失配）不携带 resourceScopeId 且仍可用 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w29');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await setScopeFields(root.scopeId, {
        status: 'DEGRADED',
        degradeReason: 'degraded-pty',
        runtime: null,
      });
      const issued1 = await createSessionPtyToken(user.token, root.aiSessionId);
      const conn1 = await connectPtyAndOpen(user.token, issued1.token, issued1.ptyId);
      try {
        const open1 = await waitFor(
          () => fake.ptyOpens.find((p) => p.ptyId === issued1.ptyId),
          10_000,
          'pty:open degraded',
        );
        expect(open1.resourceScopeId).toBeUndefined();
        expect(conn1.events.some((e) => e.event === 'pty:error')).toBe(false);
      } finally {
        conn1.close();
      }

      const otherControllerId = oid().toString();
      await setScopeFields(root.scopeId, {
        status: 'ACTIVE',
        degradeReason: null,
        controllerId: oid(otherControllerId),
      });
      const issued2 = await createSessionPtyToken(user.token, root.aiSessionId);
      const conn2 = await connectPtyAndOpen(user.token, issued2.token, issued2.ptyId);
      try {
        const open2 = await waitFor(
          () => fake.ptyOpens.find((p) => p.ptyId === issued2.ptyId),
          10_000,
          'pty:open mismatch',
        );
        expect(open2.resourceScopeId).toBeUndefined();
        expect(conn2.events.some((e) => e.event === 'pty:error')).toBe(false);
      } finally {
        conn2.close();
      }
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS30 单会话关闭不释放 scope；释放时递归关闭剩余会话并 acp:stop 不触发自动重试 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w30');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const normal = await createGraphqlSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workspaceId,
      });
      await waitFor(
        () => fake.starts.find((s) => s.sessionId === normal.id),
        15_000,
        'normal session start',
      );
      await waitSessionIdling(user.token, normal.id, 15_000).catch(() => undefined);
      await closeSession(user.token, normal.id);
      expect((await readSessionDoc(normal.id))?.status).toBe('ended');
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      expect((await readScopeDoc(root.scopeId))?.status).toBe('ACTIVE');

      const released = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(released.status).toBe('RELEASED');
      expect((await readSessionDoc(root.aiSessionId))?.status).toBe('ended');
      expect(fake.stops.some((s) => s.sessionId === root.aiSessionId)).toBe(true);
      const inst = await readWorkflowDoc(root.instanceId);
      const exec = (inst?.nodes ?? []).find((n: any) => n.nodeKey === 'exec');
      expect(exec?.retryCount ?? 0).toBe(0);
      expect(exec?.nextRetryAt ?? null).toBeNull();
      expect(fake.resumes.filter((r) => r.sessionId === root.aiSessionId)).toHaveLength(0);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS31 详情/列表/摘要读字段与 DB 一致且不泄露宿主路径 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w31');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const childM = await callAdminTool(fake, root.aiSessionToken, root.aiSessionId, 'instantiateWorkflowFromContent', {
        controllerId: fake.controllerId,
        workspaceId,
        name: 'child-w31',
        nodes: simpleWorkflowNodes(),
      });
      expect(childM.isError).toBe(false);
      const childWg = await callWorkgroupTool(fake, root.aiSessionToken, root.aiSessionId, 'workgroup_create', {
        name: 'group-w31',
        goal: 'child group',
        worktree_mode: 'NONE',
      });
      expect(childWg.isError).toBe(false);

      const detail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(detail.resourceScope.id).toBe(root.scopeId);
      expect(detail.resourceScope.rootKind).toBe('WORKFLOW');
      const serialized = JSON.stringify(detail.resourceScope);
      expect(serialized).not.toContain('cgroupPath');
      expect(serialized).not.toContain('tmpPath');
      expect(serialized).not.toContain('proxySocket');

      const list = await listWorkflowInstances(user.token, { workspaceId, first: 10 });
      const listItem = list.items.find((i: any) => i.id === root.instanceId);
      expect(listItem.resourceScopeRelation).toBe('OWNED');
      expect(listItem.isolationMode).toBe('SUB_WORKER');
      expect(listItem.resourceUnreleased).toBe(true);
      expect('resourceScope' in listItem).toBe(false);

      const summaries = await queryWorkgroupSummaries(user.token);
      const childGroupSummary = summaries.find((s: any) => s.name === 'group-w31');
      expect(childGroupSummary?.resourceUnreleased).toBe(false);
      const groupView = await queryWorkgroup(user.token, String(childWg.data.workgroupId));
      expect(groupView.resourceScope?.id).toBe(root.scopeId);
      expect(groupView.resourceScopeRelation).toBe('INHERITED');
      expect(groupView.resourceUnreleased).toBe(false);

      const wfDoc = await readWorkflowDoc(root.instanceId);
      expect(String(wfDoc?.resourceScopeId)).toBe(root.scopeId);
      expect(wfDoc?.resourceScopeRelation).toBe('OWNED');
      expect(wfDoc?.isolationMode).toBe('SUB_WORKER');
    },
    90_000,
  );
});

// ---------------------------------------------------------------------------
// 4.4 整体释放、状态机、失败与重试（API-WFRS32~48）
// ---------------------------------------------------------------------------
describe('WFRS 4.4 release state machine/failure/retry (API-WFRS32~48)', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WFRS32 根全部节点 DONE 自动释放并保留 Worktree (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w32', { isGitRepo: true });
      const workspaceId = await createWorkspace(user.token, fake.controllerId, { git: true });
      const root = await setupActiveWorkflow(user.token, fake, workspaceId, {
        createWorkflowWorktree: true,
      });
      expect(root.instance.workflowWorktreePath).toBeTruthy();
      const worktreePath = root.instance.workflowWorktreePath;
      const done = await callWorkflowTool(fake, root.aiSessionToken, root.aiSessionId, 'completeCurrentNode', {
        artifacts: [{ title: '执行结果', value: 'all done' }],
      });
      expect(done.isError, JSON.stringify(done.data)).toBe(false);
      const scope = await waitFor(
        async () => {
          const doc = await readScopeDoc(root.scopeId);
          return doc?.status === 'RELEASED' ? doc : undefined;
        },
        20_000,
        'scope auto released after workflow finished',
      );
      expect(scope.releaseReason).toBe('WORKFLOW_FINISHED');
      expect(Number(scope.releaseAttempts)).toBeGreaterThanOrEqual(1);
      expect(scope.releasedAt).toBeTruthy();
      expect(fake.scopeReleaseEvents.length).toBeGreaterThanOrEqual(1);
      const detail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(detail.resourceUnreleased).toBe(false);
      expect(detail.workflowWorktreePath).toBe(worktreePath);
      expect(fake.worktreeRemoves).toHaveLength(0);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS33 节点 FAILED/人工等待不自动释放 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w33');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const failed = await callWorkflowTool(fake, root.aiSessionToken, root.aiSessionId, 'failCurrentNode', {
        reason: '手动失败',
      });
      expect(failed.isError).toBe(false);
      expect(failed.data.status).toBe('FAILED');
      await sleep(500);
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      expect((await readScopeDoc(root.scopeId))?.status).toBe('ACTIVE');
      const detail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(detail.resourceUnreleased).toBe(true);

      const waiting = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SUB_WORKER',
          name: 'waiting-human-w33',
        }),
      );
      await sleep(400);
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      expect((await readScopeByRoot('WORKFLOW', waiting.id))?.status).toBe('NONE');
      const waitingDetail = await queryWorkflowInstance(user.token, waiting.id);
      expect(waitingDetail.resourceUnreleased).toBe(false);
      expect(waitingDetail.resourceScope?.canRelease).toBe(false);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS34 手动释放 ACTIVE 根返回最新状态并清理平台资源 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w34');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'manual-gw-w34', 4234);
      const result = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(result.status).toBe('RELEASED');
      expect(result.canRelease).toBe(false);
      expect(result.releaseError).toBeNull();
      const scopeDoc = await readScopeDoc(root.scopeId);
      expect(scopeDoc?.releaseReason).toBe('MANUAL');
      expect(Number(scopeDoc?.releaseAttempts)).toBe(1);
      expect(scopeDoc?.releasedAt).toBeTruthy();
      expect(fake.scopeReleaseEvents).toHaveLength(1);
      expect((await readSessionDoc(root.aiSessionId))?.status).toBe('ended');
      const db = await getDb();
      expect(await db.collection('gateways').countDocuments({ resourceScopeId: oid(root.scopeId) })).toBe(0);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS35 根释放递归收敛子流程/子工作组/会话/Gateway 且不删 Worktree (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w35');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const childM = await callAdminTool(fake, root.aiSessionToken, root.aiSessionId, 'instantiateWorkflowFromContent', {
        controllerId: fake.controllerId,
        workspaceId,
        name: 'child-w35',
        nodes: simpleWorkflowNodes(),
      });
      expect(childM.isError).toBe(false);
      const childId = String(childM.data.id);
      const child = await queryWorkflowInstance(user.token, childId);
      const childHuman = child.nodes.find((n: any) => n.type === 'HUMAN');
      await completeHumanNode(user.token, childId, childHuman.id, 'child start');
      const childSessionId = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, childId);
          const ai = cur.nodes.find((n: any) => n.type === 'AI');
          return ai?.sessionId && ai.status === 'RUNNING' ? String(ai.sessionId) : undefined;
        },
        15_000,
        'child AI session running',
      );
      await waitSessionIdling(user.token, childSessionId, 15_000).catch(() => undefined);

      const childWgM = await callWorkgroupTool(fake, root.aiSessionToken, root.aiSessionId, 'workgroup_create', {
        name: 'group-w35',
        goal: 'child group',
        worktree_mode: 'NONE',
      });
      expect(childWgM.isError).toBe(false);
      const childGroupId = String(childWgM.data.workgroupId);
      const childGroup = await waitFor(
        async () => {
          const g = await queryWorkgroup(user.token, childGroupId);
          const orch = g?.members?.find((m: any) => m.slug === 'orchestrator');
          return orch?.sessionId ? g : undefined;
        },
        15_000,
        'child group orchestrator session',
      );
      const orchestrator = childGroup.members.find((m: any) => m.slug === 'orchestrator');
      const human = childGroup.members.find((m: any) => m.slug === 'human');
      const orchSessionDoc = await readSessionDoc(orchestrator.sessionId);
      expect(String(orchSessionDoc?.resourceScopeId)).toBe(root.scopeId);

      const released = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(released.status).toBe('RELEASED');
      const childFresh = await queryWorkflowInstance(user.token, childId);
      const aiNode = childFresh.nodes.find((n: any) => n.type === 'AI');
      expect(aiNode.status).toBe('FAILED');
      expect(aiNode.failInfo?.source).toBe('RESOURCE_SCOPE_RELEASED');
      expect(aiNode.failInfo?.reason).toContain('根');
      expect(aiNode.nextRetryAt ?? null).toBeNull();
      const groupDoc = await readWorkgroupDoc(childGroupId);
      expect(groupDoc?.status).toBe('ARCHIVED');
      expect(groupDoc?.archivedAt).toBeTruthy();
      expect((await readMemberDoc(orchestrator.id))?.state).toBe('DESTROYED');
      expect((await readMemberDoc(human.id))?.state).toBe('ACTIVE');
      const db = await getDb();
      const activeSessions = await db
        .collection('sessions')
        .countDocuments({ resourceScopeId: oid(root.scopeId), status: { $ne: 'ended' } });
      expect(activeSessions).toBe(0);
      expect(fake.worktreeRemoves).toHaveLength(0);
      expect(fake.fsRemoveDirs).toHaveLength(0);
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_REDIS)(
    'API-WFRS36 释放删除全部关联 Gateway 并发送 tunnel:close，无关 Gateway 保留 (需 MONGODB_URI / REDIS_URL)',
    async () => {
      const { user, fake, workspaceId } = await base('w36');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'gw-a-w36', 4236);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'gw-b-w36', 4237);
      const unrelated = await createGraphqlGateway(user.token, fake.controllerId, 'gw-unrelated-w36', 4238);
      const watcher = await watchRedis('port-forward:command', (ev) => ev.type === 'tunnel:close');
      try {
        const released = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
        expect(released.status).toBe('RELEASED');
        await waitFor(
          () => (watcher.events.length >= 2 ? true : undefined),
          10_000,
          'two tunnel:close commands',
        );
        const ports = watcher.events.map((e) => e.port).sort((a, b) => a - b);
        expect(ports).toEqual([4236, 4237]);
        for (const ev of watcher.events) {
          expect(ev.controllerId).toBe(fake.controllerId);
        }
        const db = await getDb();
        expect(
          await db.collection('gateways').countDocuments({ resourceScopeId: oid(root.scopeId) }),
        ).toBe(0);
        expect(await readGatewayDoc(unrelated.id)).toBeTruthy();
        expect(released.gateways).toEqual([]);
      } finally {
        await watcher.close();
      }
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS37 释放失败状态化（控制器离线）且平台清理完成 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w37');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'gw-w37', 4239);
      fake.disconnect();
      await waitFor(
        async () => ((await readControllerDoc(fake.controllerId))?.status === 'offline' ? true : undefined),
        10_000,
        'controller offline',
      );
      const result = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(result.status).toBe('RELEASE_FAILED');
      expect(String(result.releaseError ?? '')).not.toBe('');
      expect(result.canRelease).toBe(false);
      expect(result.canRetryRelease).toBe(true);
      expect(result.resourceUnreleased).toBe(true);
      const scopeDoc = await readScopeDoc(root.scopeId);
      expect(scopeDoc?.status).toBe('RELEASE_FAILED');
      expect(Number(scopeDoc?.releaseAttempts)).toBeGreaterThanOrEqual(1);
      expect((await readSessionDoc(root.aiSessionId))?.status).toBe('ended');
      const db = await getDb();
      expect(await db.collection('gateways').countDocuments({ resourceScopeId: oid(root.scopeId) })).toBe(0);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS38 释放失败重试成功且平台清理幂等 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w38');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'gw-w38', 4240);
      fake.disconnect();
      await waitFor(
        async () => ((await readControllerDoc(fake.controllerId))?.status === 'offline' ? true : undefined),
        10_000,
        'controller offline',
      );
      const failed = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(failed.status).toBe('RELEASE_FAILED');
      const watches = await watchRedis('port-forward:command', (ev) => ev.type === 'tunnel:close');
      try {
        await fake.reconnect();
        await waitFor(
          async () => ((await readControllerDoc(fake.controllerId))?.status === 'online' ? true : undefined),
          10_000,
          'controller online after reconnect',
        );
        const retried = await retryReleaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
        expect(retried.status).toBe('RELEASED');
        expect(retried.releaseError).toBeNull();
        expect(retried.canRelease).toBe(false);
        expect(retried.canRetryRelease).toBe(false);
        const scopeDoc = await readScopeDoc(root.scopeId);
        expect(scopeDoc?.releaseReason).toBe('RETRY');
        expect(Number(scopeDoc?.releaseAttempts)).toBeGreaterThanOrEqual(2);
        expect(scopeDoc?.releasedAt).toBeTruthy();
        expect(scopeDoc?.releaseError ?? null).toBeNull();
        expect(fake.scopeReleaseEvents.length).toBeGreaterThanOrEqual(1);
        await sleep(300);
        expect(watches.events).toHaveLength(0);
      } finally {
        await watches.close();
      }
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS39 控制器部分清理失败保留状态化错误，重试补清后 RELEASED (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w39');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      fake.flags.failRelease = true;
      fake.flags.partialReleaseDetails = {
        cgroupKilled: true,
        containersRemoved: 1,
        networksRemoved: 0,
        volumesRemoved: 0,
        proxyStopped: false,
        tmpRemoved: false,
      };
      const failed = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(failed.status).toBe('RELEASE_FAILED');
      expect(String(failed.releaseError ?? '')).toContain('SCOPE_RELEASE_FAILED');
      expect(failed.canRetryRelease).toBe(true);
      expect((await readSessionDoc(root.aiSessionId))?.status).toBe('ended');

      fake.flags.failRelease = false;
      fake.flags.partialReleaseDetails = undefined;
      const retried = await retryReleaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(retried.status).toBe('RELEASED');
      expect(retried.releaseError).toBeNull();
      expect(fake.scopeReleaseEvents).toHaveLength(2);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS40 并发重复手动释放幂等且只执行一次有效 scope:release (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w40');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'gw-w40', 4241);
      const results = await Promise.all(
        Array.from({ length: 5 }, () => releaseResourceScope(user.token, 'WORKFLOW', root.instanceId)),
      );
      for (const r of results) {
        expect(['RELEASED', 'RELEASING', 'RELEASE_FAILED']).toContain(r.status);
      }
      const finalScope = await waitFor(
        async () => {
          const doc = await readScopeDoc(root.scopeId);
          return doc?.status === 'RELEASED' ? doc : undefined;
        },
        15_000,
        'concurrent release final RELEASED',
      );
      expect(fake.scopeReleaseEvents).toHaveLength(1);
      expect(Number(finalScope.releaseAttempts)).toBe(1);
      expect(fake.stops.filter((s) => s.sessionId === root.aiSessionId).length).toBeLessThanOrEqual(1);
      const db = await getDb();
      expect(await db.collection('gateways').countDocuments({ resourceScopeId: oid(root.scopeId) })).toBe(0);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS41 非 ACTIVE/DEGRADED 手动释放拒绝与幂等返回、非根 NOT_ROOT (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w41');
      const noneInst = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SUB_WORKER',
          name: 'none-w41',
        }),
      );
      const noneErr = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: noneInst.id },
        user.token,
      );
      expect(noneErr.code).toBe('INVALID_STATE');

      const scope = await readScopeByRoot('WORKFLOW', noneInst.id);
      await setScopeFields(String(scope._id), { status: 'PROVISIONING' });
      const provErr = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: noneInst.id },
        user.token,
      );
      expect(provErr.code).toBe('INVALID_STATE');

      await setScopeFields(String(scope._id), { status: 'RELEASING' });
      const releasing = await releaseResourceScope(user.token, 'WORKFLOW', noneInst.id);
      expect(releasing.status).toBe('RELEASING');
      await setScopeFields(String(scope._id), { status: 'RELEASED', releasedAt: new Date() });
      const releasedAgain = await releaseResourceScope(user.token, 'WORKFLOW', noneInst.id);
      expect(releasedAgain.status).toBe('RELEASED');
      expect(fake.scopeReleaseEvents).toHaveLength(0);

      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const childM = await callAdminTool(fake, root.aiSessionToken, root.aiSessionId, 'instantiateWorkflowFromContent', {
        controllerId: fake.controllerId,
        workspaceId,
        name: 'child-w41',
        nodes: simpleWorkflowNodes(),
      });
      expect(childM.isError).toBe(false);
      const childId = String(childM.data.id);
      const childErr = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: childId },
        user.token,
      );
      expect(childErr.code).toBe('RESOURCE_SCOPE_NOT_ROOT');
      const childRetryErr = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { retryReleaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: childId },
        user.token,
      );
      expect(childRetryErr.code).toBe('RESOURCE_SCOPE_NOT_ROOT');

      const shared = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SHARED',
          name: 'shared-w41',
        }),
      );
      const sharedErr = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: shared.id },
        user.token,
      );
      expect(sharedErr.code).toBe('RESOURCE_SCOPE_NOT_ROOT');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS42 RELEASED 重新激活新建域（create/restart/resume/rebuild + generation 递增）(需 MONGODB_URI)',
    async () => {
      {
        const { user, fake, workspaceId } = await base('w42a');
        const nodes = [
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
          },
          {
            nodeKey: 'review',
            type: 'HUMAN',
            name: '评审',
            stage: '阶段二',
            dependsOn: ['exec'],
            requiresWorktree: false,
          },
          {
            nodeKey: 'second',
            type: 'AI',
            name: '第二AI',
            stage: '阶段二',
            prompts: ['完成第二阶段'],
            artifactTitles: ['第二结果'],
            dependsOn: ['review'],
            requiresWorktree: false,
            agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
          },
        ];
        const root = await setupActiveWorkflow(user.token, fake, workspaceId, { nodes });
        const done = await callWorkflowTool(fake, root.aiSessionToken, root.aiSessionId, 'completeCurrentNode', {
          artifacts: [{ title: '执行结果', value: 'step1' }],
        });
        expect(done.isError, JSON.stringify(done.data)).toBe(false);
        const review = await waitFor(
          async () => {
            const cur = await queryWorkflowInstance(user.token, root.instanceId);
            const node = cur.nodes.find((n: any) => n.nodeKey === 'review');
            return node?.status === 'RUNNING' || node?.status === 'READY' ? node : undefined;
          },
          10_000,
          'review human node ready',
        );
        const released = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
        expect(released.status).toBe('RELEASED');
        expect((await readScopeDoc(root.scopeId))?.status).toBe('RELEASED');
        await completeHumanNode(user.token, root.instanceId, review.id, '继续第二阶段');
        const secondId = await waitFor(
          async () => {
            const cur = await queryWorkflowInstance(user.token, root.instanceId);
            const node = cur.nodes.find((n: any) => n.nodeKey === 'second');
            return node?.sessionId && node.status === 'RUNNING' ? String(node.sessionId) : undefined;
          },
          20_000,
          'second node session after reactivation',
        );
        await waitSessionIdling(user.token, secondId, 15_000).catch(() => undefined);
        const scope = await waitFor(
          async () => {
            const doc = await readScopeDoc(root.scopeId);
            return doc?.status === 'ACTIVE' ? doc : undefined;
          },
          15_000,
          'scope reactivated for second node',
        );
        expect(Number(scope?.generation)).toBe(2);
        expect(fake.scopeInitEvents.map((e) => e.payload.generation)).toContain(2);
        const secondStart = fake.starts.find((s) => s.sessionId === secondId);
        expect(secondStart?.resourceScopeId).toBe(root.scopeId);
        const secondToken = fake.sessionToken(secondId);
        const done2 = await callWorkflowTool(fake, secondToken, secondId, 'completeCurrentNode', {
          artifacts: [{ title: '第二结果', value: 'step2' }],
        });
        expect(done2.isError).toBe(false);
        const finalScope = await waitFor(
          async () => {
            const doc = await readScopeDoc(root.scopeId);
            return doc?.status === 'RELEASED' ? doc : undefined;
          },
          20_000,
          'final auto release after second node',
        );
        expect(finalScope.releasedAt).toBeTruthy();
        const wfDoc = await readWorkflowDoc(root.instanceId);
        expect(wfDoc?.finishedAt).toBeTruthy();
      }

      {
        const { user, fake, workspaceId } = await base('w42b');
        const root = await setupActiveWorkflow(user.token, fake, workspaceId);
        await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
        await restartNode(user.token, root.instanceId, root.aiNodeId, {
          acpServerType: 'opencode',
          initNewWorktree: false,
        });
        await waitFor(
          async () => {
            const cur = await queryWorkflowInstance(user.token, root.instanceId);
            const node = cur.nodes.find((n: any) => n.id === root.aiNodeId);
            return node?.sessionId && node.status === 'RUNNING'
              ? fake.starts.find((s) => s.sessionId === node.sessionId && s.resourceScopeId === root.scopeId)
              : undefined;
          },
          20_000,
          'restartNode reactivated scope',
        );
        const scope = await readScopeDoc(root.scopeId);
        expect(scope?.status).toBe('ACTIVE');
        expect(Number(scope?.generation)).toBe(2);
      }

      {
        const { user, fake, workspaceId } = await base('w42c');
        const root = await setupActiveWorkflow(user.token, fake, workspaceId);
        await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
        await setSessionStatus(root.aiSessionId, 'ended');
        const resumeRes = await gql<any>(RESUME_SESSION, { id: root.aiSessionId }, user.token);
        expect(resumeRes.resumeSession).toBeTruthy();
        await waitFor(
          async () => {
            const doc = await readScopeDoc(root.scopeId);
            return doc?.status === 'ACTIVE' ? doc : undefined;
          },
          20_000,
          'resume reactivated scope',
        );
        const scope = await readScopeDoc(root.scopeId);
        expect(Number(scope?.generation)).toBe(2);
        const resumePayload = await waitFor(
          () => [...fake.resumes].reverse().find((r) => r.sessionId === root.aiSessionId && r.resourceScopeId === root.scopeId),
          10_000,
          'acp:resume after reactivation',
        );
        expect(resumePayload.resourceScopeId).toBe(root.scopeId);
      }

      {
        const { user, fake, workspaceId } = await base('w42d');
        const root = await setupActiveWorkflow(user.token, fake, workspaceId);
        // 直写变体：scope 释放前先把 DB 状态置 ended，使平台清理跳过 acp:stop，
        // 保留 controller-api 侧活跃会话映射；释放后再置回 idling，构造
        // 「scope 已 RELEASED + 本地会话 idling」以覆盖 checkpoint acp:rebuild 重激活路径。
        await setSessionStatus(root.aiSessionId, 'ended');
        await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
        expect((await readScopeDoc(root.scopeId))?.status).toBe('RELEASED');
        await setSessionStatus(root.aiSessionId, 'idling');
        const cpId = await createCheckpointForSession(user.token, fake, root.aiSessionId, 1);
        const reverted = await gql<any>(
          REVERT_CHECKPOINT,
          { sessionId: root.aiSessionId, checkpointId: cpId, mode: 'CODE_AND_CONVERSATION' },
          user.token,
        );
        expect(reverted.revertSessionToCheckpoint.success, JSON.stringify(reverted)).toBe(true);
        await waitFor(
          async () => {
            const doc = await readScopeDoc(root.scopeId);
            return doc?.status === 'ACTIVE' ? doc : undefined;
          },
          20_000,
          'rebuild reactivated scope',
        );
        const scope = await readScopeDoc(root.scopeId);
        expect(Number(scope?.generation)).toBe(2);
        const rebuildPayload = await waitFor(
          () => [...fake.rebuilds].reverse().find((r) => r.sessionId === root.aiSessionId && r.resourceScopeId === root.scopeId),
          10_000,
          'acp:rebuild after reactivation',
        );
        expect(rebuildPayload.resourceScopeId).toBe(root.scopeId);
      }
    },
    150_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS43 DEGRADED 释放仅平台侧且不发 scope:release (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w43');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'gw-w43', 4243);
      await setScopeFields(root.scopeId, {
        status: 'DEGRADED',
        degradeReason: 'degraded-release',
        runtime: null,
      });
      const released = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(released.status).toBe('RELEASED');
      expect(released.resourceUnreleased).toBe(false);
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      expect((await readSessionDoc(root.aiSessionId))?.status).toBe('ended');
      const db = await getDb();
      expect(await db.collection('gateways').countDocuments({ resourceScopeId: oid(root.scopeId) })).toBe(0);
      const doc = await readScopeDoc(root.scopeId);
      expect(doc?.releaseReason).toBe('MANUAL');
      expect(doc?.releasedAt).toBeTruthy();
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS44 DEGRADED 带失败旧绑定不可直接 RELEASED，旧控制器在线补清后 RELEASED (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w44');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await setScopeFields(root.scopeId, {
        status: 'DEGRADED',
        degradeReason: 'degraded-stale',
        runtime: null,
      });
      await seedStaleBinding(root.scopeId, {
        controllerId: fake.controllerId,
        generation: 0,
        status: 'RELEASE_FAILED',
        error: 'old controller failed',
      });
      fake.disconnect();
      await waitFor(
        async () => ((await readControllerDoc(fake.controllerId))?.status === 'offline' ? true : undefined),
        10_000,
        'old controller offline',
      );
      const failed = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(failed.status).toBe('RELEASE_FAILED');
      expect(String(failed.releaseError ?? '')).not.toBe('');
      const failedDoc = await readScopeDoc(root.scopeId);
      expect(failedDoc?.status).toBe('RELEASE_FAILED');
      const bindingFailed = (failedDoc?.staleBindings ?? []).find(
        (b: any) => String(b.controllerId) === fake.controllerId,
      );
      expect(bindingFailed?.status).toBe('RELEASE_FAILED');

      await fake.reconnect();
      await waitFor(
        async () => ((await readControllerDoc(fake.controllerId))?.status === 'online' ? true : undefined),
        10_000,
        'old controller online',
      );
      const recovered = await retryReleaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(recovered.status).toBe('RELEASED');
      const finalDoc = await readScopeDoc(root.scopeId);
      expect(finalDoc?.status).toBe('RELEASED');
      const binding = (finalDoc?.staleBindings ?? []).find(
        (b: any) => String(b.controllerId) === fake.controllerId,
      );
      expect(binding?.status).toBe('RELEASED');
      expect(binding?.error ?? null).toBeNull();
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS45 ACTIVE 带失败旧绑定手动 retry 仅清旧绑定不销毁当前域 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w45');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const old = await makeFake(user.token, 'w45old');
      await seedStaleBinding(root.scopeId, {
        controllerId: old.controllerId,
        generation: 0,
        status: 'RELEASE_FAILED',
        error: 'old failed',
      });
      const beforeRuntime = (await readScopeDoc(root.scopeId))?.runtime;
      const retried = await retryReleaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(retried.status).toBe('ACTIVE');
      expect(retried.staleBindings).toHaveLength(1);
      expect(retried.staleBindings[0]).toMatchObject({
        controllerId: old.controllerId,
        status: 'RELEASED',
        error: null,
      });
      expect(retried.canRetryRelease).toBe(false);
      expect(retried.resourceUnreleased).toBe(true);
      expect(retried.runtime).toEqual({ cgroupV2: true, dockerProxy: true });
      expect(old.scopeReleaseEvents).toHaveLength(1);
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      const afterDoc = await readScopeDoc(root.scopeId);
      expect(afterDoc?.status).toBe('ACTIVE');
      expect(afterDoc?.runtime).toMatchObject({
        cgroupV2: beforeRuntime?.cgroupV2 ?? true,
        dockerProxy: beforeRuntime?.dockerProxy ?? true,
      });
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS46 并发点击重试旧绑定单飞且不丢其他条目 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w46');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const old = await makeFake(user.token, 'w46old', { releaseDelayMs: 400 });
      const another = await makeFake(user.token, 'w46other');
      await seedStaleBinding(root.scopeId, {
        controllerId: old.controllerId,
        generation: 0,
        status: 'RELEASE_FAILED',
        error: 'old failed',
      });
      await seedStaleBinding(root.scopeId, {
        controllerId: another.controllerId,
        generation: 0,
        status: 'RELEASED',
        error: null,
      });
      const results = await Promise.all(
        Array.from({ length: 3 }, () =>
          retryReleaseResourceScope(user.token, 'WORKFLOW', root.instanceId),
        ),
      );
      for (const r of results) {
        expect(r.status).toBe('ACTIVE');
      }
      expect(old.scopeReleaseEvents).toHaveLength(1);
      const doc = await readScopeDoc(root.scopeId);
      expect(doc?.staleBindings).toHaveLength(2);
      const oldBinding = doc.staleBindings.find((b: any) => String(b.controllerId) === old.controllerId);
      const otherBinding = doc.staleBindings.find((b: any) => String(b.controllerId) === another.controllerId);
      expect(oldBinding.status).toBe('RELEASED');
      expect(oldBinding.error ?? null).toBeNull();
      expect(otherBinding.status).toBe('RELEASED');
      expect(doc.staleBindings.some((b: any) => b.status === 'RELEASE_FAILED')).toBe(false);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS47 释放失败后 RELEASED 不变量（当前域 + 旧绑定失败保持 RELEASE_FAILED）(需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w47');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const old = await makeFake(user.token, 'w47old');
      old.disconnect();
      await setScopeFields(root.scopeId, {
        status: 'RELEASE_FAILED',
        releaseError: 'previous failure',
        releaseAttempts: 1,
      });
      await seedStaleBinding(root.scopeId, {
        controllerId: old.controllerId,
        generation: 0,
        status: 'RELEASE_FAILED',
        error: 'old binding failure',
      });
      fake.disconnect();
      await waitFor(
        async () => ((await readControllerDoc(fake.controllerId))?.status === 'offline' ? true : undefined),
        10_000,
        'current controller offline',
      );
      const result = await retryReleaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(result.status).toBe('RELEASE_FAILED');
      expect(result.resourceUnreleased).toBe(true);
      expect(result.canRetryRelease).toBe(true);
      expect(String(result.releaseError ?? '')).toContain('stale controller');
      expect(result.staleBindings[0]).toMatchObject({
        controllerId: old.controllerId,
        status: 'RELEASE_FAILED',
      });
      expect(String(result.staleBindings[0].error ?? '')).not.toBe('');
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS48 staleBindings 按 controllerId+generation 精确更新且全部 RELEASED 才收敛 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w48');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const oldA = await makeFake(user.token, 'w48a', { failRelease: true });
      const oldB = await makeFake(user.token, 'w48b');
      await setScopeFields(root.scopeId, {
        status: 'RELEASE_FAILED',
        releaseError: 'seed failure',
        releaseAttempts: 1,
      });
      await seedStaleBinding(root.scopeId, {
        controllerId: oldA.controllerId,
        generation: 0,
        status: 'RELEASE_FAILED',
        error: 'a0 old',
        recordedAt: '2026-01-01T00:00:01.000Z',
      });
      await seedStaleBinding(root.scopeId, {
        controllerId: oldB.controllerId,
        generation: 0,
        status: 'RELEASED',
        error: null,
        recordedAt: '2026-01-01T00:00:02.000Z',
      });
      await seedStaleBinding(root.scopeId, {
        controllerId: oldA.controllerId,
        generation: 1,
        status: 'RELEASE_FAILED',
        error: 'a1 old',
        recordedAt: '2026-01-01T00:00:03.000Z',
      });

      const failedRetry = await retryReleaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(failedRetry.status).toBe('RELEASE_FAILED');
      const midDoc = await readScopeDoc(root.scopeId);
      expect(midDoc?.status).toBe('RELEASE_FAILED');
      expect(Number(midDoc?.releaseAttempts)).toBe(2);
      expect(midDoc?.staleBindings.map((b: any) => `${String(b.controllerId)}:${b.generation}`)).toEqual([
        `${oldA.controllerId}:0`,
        `${oldB.controllerId}:0`,
        `${oldA.controllerId}:1`,
      ]);
      expect(midDoc.staleBindings[0]).toMatchObject({ status: 'RELEASE_FAILED' });
      expect(midDoc.staleBindings[1]).toMatchObject({ status: 'RELEASED', error: null });
      expect(midDoc.staleBindings[2]).toMatchObject({ status: 'RELEASE_FAILED' });
      expect(String(midDoc.staleBindings[0].error ?? '')).not.toBe('');

      oldA.flags.failRelease = false;
      const recovered = await retryReleaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(recovered.status).toBe('RELEASED');
      const finalDoc = await readScopeDoc(root.scopeId);
      expect(finalDoc?.status).toBe('RELEASED');
      expect(finalDoc?.staleBindings).toHaveLength(3);
      for (const binding of finalDoc.staleBindings) {
        expect(binding.status).toBe('RELEASED');
        expect(binding.error ?? null).toBeNull();
      }
      expect(finalDoc.staleBindings.map((b: any) => `${String(b.controllerId)}:${b.generation}`)).toEqual([
        `${oldA.controllerId}:0`,
        `${oldB.controllerId}:0`,
        `${oldA.controllerId}:1`,
      ]);
    },
    90_000,
  );
});

// ---------------------------------------------------------------------------
// 4.5 删除引用顺序、归档、接续与对账（API-WFRS49~61）
// ---------------------------------------------------------------------------
describe('WFRS 4.5 delete/archive/continuation/reconcile (API-WFRS49~61)', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WFRS49 删除根工作流先平台收尾→scope:release→Worktree 清理 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w49', { isGitRepo: true });
      const workspaceId = await createWorkspace(user.token, fake.controllerId, { git: true });
      const root = await setupActiveWorkflow(user.token, fake, workspaceId, {
        createWorkflowWorktree: true,
      });
      expect(root.instance.workflowWorktreePath).toBeTruthy();
      const deleted = await deleteWorkflowInstance(user.token, root.instanceId);
      expect(deleted).toBe(true);
      const scope = await readScopeDoc(root.scopeId);
      expect(scope?.status).toBe('RELEASED');
      expect(scope?.releaseReason).toBe('WORKFLOW_DELETED');
      const wfDoc = await readWorkflowDoc(root.instanceId);
      expect(wfDoc?.deletedAt).toBeTruthy();
      expect(fake.scopeReleaseEvents).toHaveLength(1);
      expect(fake.worktreeRemoves).toHaveLength(1);
      const stopIdx = fake.timeline.findIndex(
        (t) => t.event === 'acp:stop' && t.payload?.sessionId === root.aiSessionId,
      );
      const releaseIdx = fake.timeline.findIndex(
        (t) => t.event === 'scope:release' && t.payload?.scopeId === root.scopeId,
      );
      const removeIdx = fake.timeline.findIndex((t) => t.event === 'git:worktree:remove');
      expect(stopIdx).toBeGreaterThanOrEqual(0);
      expect(releaseIdx).toBeGreaterThan(stopIdx);
      expect(removeIdx).toBeGreaterThan(releaseIdx);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS50 删除根工作流控制器离线降级：软删成功、RELEASE_FAILED、worktreeCleanupFailed (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w50', { isGitRepo: true });
      const workspaceId = await createWorkspace(user.token, fake.controllerId, { git: true });
      const root = await setupActiveWorkflow(user.token, fake, workspaceId, {
        createWorkflowWorktree: true,
      });
      fake.disconnect();
      await waitFor(
        async () => ((await readControllerDoc(fake.controllerId))?.status === 'offline' ? true : undefined),
        10_000,
        'controller offline',
      );
      const deleted = await deleteWorkflowInstance(user.token, root.instanceId);
      expect(deleted).toBe(true);
      const wfDoc = await readWorkflowDoc(root.instanceId);
      expect(wfDoc?.deletedAt).toBeTruthy();
      expect(wfDoc?.worktreeCleanupFailed).toBe(true);
      const scope = await readScopeDoc(root.scopeId);
      expect(scope?.status).toBe('RELEASE_FAILED');
      expect(String(scope?.releaseError ?? '')).not.toBe('');
      // 删除根流程沿用既有语义删除节点会话行；若行仍在则必须已是 ended
      const deletedSession = await readSessionDoc(root.aiSessionId);
      expect(deletedSession === null || deletedSession?.status === 'ended').toBe(true);
    },
    45_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS51 子流程/子工作组删除不触发根释放 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w51');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'keep-gw-w51', 4251);
      const childM = await callAdminTool(fake, root.aiSessionToken, root.aiSessionId, 'instantiateWorkflowFromContent', {
        controllerId: fake.controllerId,
        workspaceId,
        name: 'child-w51',
        nodes: simpleWorkflowNodes(),
      });
      expect(childM.isError).toBe(false);
      const childId = String(childM.data.id);
      const childWg = await callWorkgroupTool(fake, root.aiSessionToken, root.aiSessionId, 'workgroup_create', {
        name: 'child-group-w51',
        goal: 'child',
        worktree_mode: 'NONE',
      });
      expect(childWg.isError).toBe(false);
      const childGroupId = String(childWg.data.workgroupId);

      await deleteWorkflowInstance(user.token, childId);
      await deleteWorkgroup(user.token, childGroupId, false);
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      const rootScope = await readScopeDoc(root.scopeId);
      expect(rootScope?.status).toBe('ACTIVE');
      expect((await readSessionDoc(root.aiSessionId))?.status).not.toBe('ended');
      const db = await getDb();
      expect(await db.collection('gateways').countDocuments({ resourceScopeId: oid(root.scopeId) })).toBe(1);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS52 删除根工作组顺序与 destroyWorktrees (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w52', { isGitRepo: true });
      const workspaceId = await createWorkspace(user.token, fake.controllerId, { git: true });
      const wg = await createWorkgroupAndWait(user.token, fake, {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workspaceId,
        isolationMode: 'SUB_WORKER',
        worktreeMode: 'PER_MEMBER',
      });
      await waitFor(
        async () => {
          const s = await readScopeByRoot('WORKGROUP', wg.view.id);
          return s?.status === 'ACTIVE' ? s : undefined;
        },
        15_000,
        'workgroup scope ACTIVE',
      );
      await deleteWorkgroup(user.token, wg.view.id, true);
      const groupDoc = await readWorkgroupDoc(wg.view.id);
      expect(groupDoc?.deletedAt).toBeTruthy();
      const scope = await readScopeByRoot('WORKGROUP', wg.view.id);
      expect(scope?.status).toBe('RELEASED');
      expect(scope?.releaseReason).toBe('WORKGROUP_DELETED');
      expect(fake.scopeReleaseEvents).toHaveLength(1);
      expect(fake.worktreeRemoves.length).toBeGreaterThanOrEqual(1);
      const stopIdx = fake.timeline.findIndex((t) => t.event === 'acp:stop');
      const releaseIdx = fake.timeline.findIndex(
        (t) => t.event === 'scope:release' && t.payload?.scopeId === String(scope?._id),
      );
      const removeIdx = fake.timeline.findIndex((t) => t.event === 'git:worktree:remove');
      expect(stopIdx).toBeGreaterThanOrEqual(0);
      expect(releaseIdx).toBeGreaterThan(stopIdx);
      expect(removeIdx).toBeGreaterThan(releaseIdx);

      const wg2 = await createWorkgroupAndWait(user.token, fake, {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workspaceId,
        isolationMode: 'SUB_WORKER',
        worktreeMode: 'NONE',
      });
      const removesBefore = fake.worktreeRemoves.length;
      await deleteWorkgroup(user.token, wg2.view.id, false);
      expect(fake.worktreeRemoves.length).toBe(removesBefore);
      const scope2 = await readScopeByRoot('WORKGROUP', wg2.view.id);
      expect(scope2?.status).toBe('RELEASED');
      expect(scope2?.releaseReason).toBe('WORKGROUP_DELETED');
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS53 归档不自动释放且 resourceUnreleased 仅 OWNED 根为 true (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w53');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const childM = await callAdminTool(fake, root.aiSessionToken, root.aiSessionId, 'instantiateWorkflowFromContent', {
        controllerId: fake.controllerId,
        workspaceId,
        name: 'archive-child-w53',
        nodes: simpleWorkflowNodes(),
      });
      expect(childM.isError).toBe(false);
      const childId = String(childM.data.id);
      await archiveWorkflowInstance(user.token, root.instanceId, true);
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      expect((await readScopeDoc(root.scopeId))?.status).toBe('ACTIVE');
      const rootDetail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(rootDetail.archived).toBe(true);
      expect(rootDetail.resourceUnreleased).toBe(true);
      expect(rootDetail.resourceScope?.status).toBe('ACTIVE');
      expect(rootDetail.resourceScope?.canRelease).toBe(true);
      const childDetail = await queryWorkflowInstance(user.token, childId);
      expect(childDetail.resourceScopeRelation).toBe('INHERITED');
      expect(childDetail.resourceUnreleased).toBe(false);

      const wg = await createWorkgroupAndWait(user.token, fake, {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workspaceId,
        isolationMode: 'SUB_WORKER',
        worktreeMode: 'NONE',
      });
      await waitFor(
        async () => {
          const s = await readScopeByRoot('WORKGROUP', wg.view.id);
          return s?.status === 'ACTIVE' ? s : undefined;
        },
        15_000,
        'root group scope ACTIVE',
      );
      const childGroupM = await callWorkgroupTool(
        fake,
        wg.orchestratorToken,
        wg.orchestratorSessionId,
        'workgroup_create',
        { name: 'archive-child-group-w53', goal: 'child', worktree_mode: 'NONE' },
      );
      expect(childGroupM.isError).toBe(false);
      const childGroupId = String(childGroupM.data.workgroupId);
      const archivedGroup = await archiveWorkgroup(user.token, wg.view.id, false);
      expect(archivedGroup.status).toBe('ARCHIVED');
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      const groupDetail = await queryWorkgroup(user.token, wg.view.id);
      expect(groupDetail.resourceUnreleased).toBe(true);
      expect(groupDetail.resourceScope?.status).toBe('ACTIVE');
      const childGroup = await queryWorkgroup(user.token, childGroupId);
      expect(childGroup.resourceScopeRelation).toBe('INHERITED');
      expect(childGroup.resourceUnreleased).toBe(false);

      const shared = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SHARED',
          name: 'shared-archive-w53',
        }),
      );
      await archiveWorkflowInstance(user.token, shared.id, true);
      expect((await queryWorkflowInstance(user.token, shared.id)).resourceUnreleased).toBe(false);
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS54 归档后手动释放收敛 RELEASED 且归档状态/详情保留 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w54');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await archiveWorkflowInstance(user.token, root.instanceId, true);
      const released = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(released.status).toBe('RELEASED');
      expect(released.resourceUnreleased).toBe(false);
      const detail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(detail.archived).toBe(true);
      expect(detail.resourceScope?.status).toBe('RELEASED');
      expect(fake.worktreeRemoves).toHaveLength(0);

      const wg = await createWorkgroupAndWait(user.token, fake, {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workspaceId,
        isolationMode: 'SUB_WORKER',
        worktreeMode: 'NONE',
      });
      await waitFor(
        async () => {
          const s = await readScopeByRoot('WORKGROUP', wg.view.id);
          return s?.status === 'ACTIVE' ? s : undefined;
        },
        15_000,
        'group scope active',
      );
      await archiveWorkgroup(user.token, wg.view.id, false);
      const groupReleased = await releaseResourceScope(user.token, 'WORKGROUP', wg.view.id);
      expect(groupReleased.status).toBe('RELEASED');
      expect(groupReleased.resourceUnreleased).toBe(false);
      const groupDetail = await queryWorkgroup(user.token, wg.view.id);
      expect(groupDetail.status).toBe('ARCHIVED');
      expect(groupDetail.resourceScope?.status).toBe('RELEASED');
      const summaries = await queryWorkgroupSummaries(user.token, true);
      expect(summaries.find((s: any) => s.id === wg.view.id)?.resourceUnreleased).toBe(false);
      expect(fake.worktreeRemoves).toHaveLength(0);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS55 归档工作组 destroyWorktrees:true 不阻断且不自动释放 scope (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w55', { isGitRepo: true });
      const workspaceId = await createWorkspace(user.token, fake.controllerId, { git: true });
      const wg = await createWorkgroupAndWait(user.token, fake, {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workspaceId,
        isolationMode: 'SUB_WORKER',
        worktreeMode: 'PER_MEMBER',
      });
      await waitFor(
        async () => {
          const s = await readScopeByRoot('WORKGROUP', wg.view.id);
          return s?.status === 'ACTIVE' ? s : undefined;
        },
        15_000,
        'group scope active',
      );
      const archived = await archiveWorkgroup(user.token, wg.view.id, true);
      expect(archived.status).toBe('ARCHIVED');
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      const scope = await readScopeByRoot('WORKGROUP', wg.view.id);
      expect(scope?.status).toBe('ACTIVE');
      expect(fake.worktreeRemoves.length).toBeGreaterThanOrEqual(1);
      const orchestrator = wg.view.members.find((m: any) => m.slug === 'orchestrator');
      const memberDoc = await readMemberDoc(orchestrator.id);
      expect(['REMOVED', 'PENDING', 'FAILED']).toContain(memberDoc?.worktreeCleanupState);
      if (memberDoc?.worktreePath) {
        expect(memberDoc.worktreeCleanupState).toBe('REMOVED');
      }
      const detail = await queryWorkgroup(user.token, wg.view.id);
      expect(detail.resourceUnreleased).toBe(true);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS56 接续换绑：DB offline + socket 可达窗口旧域成功释放并切新域 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fakeA = await makeFake(user.token, 'w56a');
      const workspaceA = await createWorkspace(user.token, fakeA.controllerId);
      const root = await setupActiveWorkflow(user.token, fakeA, workspaceA);
      const fakeB = await makeFake(user.token, 'w56b');
      const workspaceB = await createWorkspace(user.token, fakeB.controllerId);
      await setControllerStatus(fakeA.controllerId, 'offline');
      const continued = await continueWorkflowInstance(user.token, root.instanceId, {
        controllerId: fakeB.controllerId,
        workspaceId: workspaceB,
        createWorkflowWorktree: false,
        harnessMappings: [{ nodeId: root.aiNodeId, acpServerType: 'opencode' }],
      });
      expect(continued.controllerId).toBe(fakeB.controllerId);
      expect(continued.continuationHistory).toHaveLength(1);
      expect(continued.resourceScopeRelation).toBe('OWNED');
      expect(continued.isolationMode).toBe('SUB_WORKER');
      expect(continued.resourceScope?.controllerId).toBe(fakeB.controllerId);
      expect(continued.resourceScope?.status).toBe('NONE');
      expect(continued.resourceScope?.runtime).toBeNull();
      expect(fakeA.scopeReleaseEvents).toHaveLength(1);
      const scope = await readScopeDoc(root.scopeId);
      expect(String(scope?.controllerId)).toBe(fakeB.controllerId);
      expect(scope?.status).toBe('NONE');
      expect(Number(scope?.generation)).toBe(2);
      expect(scope?.isolationMode).toBe('SUB_WORKER');
      const staleA = (scope?.staleBindings ?? []).find((b: any) => String(b.controllerId) === fakeA.controllerId);
      expect(staleA?.status).toBe('RELEASED');
      const wfDoc = await readWorkflowDoc(root.instanceId);
      expect(String(wfDoc?.resourceScopeId)).toBe(root.scopeId);

      await restartNode(user.token, root.instanceId, root.aiNodeId, {
        acpServerType: 'opencode',
        initNewWorktree: false,
      });
      const newSession = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, root.instanceId);
          const node = cur.nodes.find((n: any) => n.id === root.aiNodeId);
          return node?.sessionId && node.status === 'RUNNING' ? String(node.sessionId) : undefined;
        },
        20_000,
        'new B session started',
      );
      await waitSessionIdling(user.token, newSession, 15_000).catch(() => undefined);
      const scopeAfter = await readScopeDoc(root.scopeId);
      expect(scopeAfter?.status).toBe('ACTIVE');
      expect(Number(scopeAfter?.generation)).toBe(3);
      expect(fakeB.scopeInitEvents.map((e) => e.payload.generation)).toContain(3);
      const startB = fakeB.starts.find((s) => s.sessionId === newSession);
      expect(startB?.resourceScopeId).toBe(root.scopeId);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS57 接续换绑旧控制器离线：staleBinding RELEASE_FAILED 保留提示 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fakeA = await makeFake(user.token, 'w57a');
      const workspaceA = await createWorkspace(user.token, fakeA.controllerId);
      const root = await setupActiveWorkflow(user.token, fakeA, workspaceA);
      const fakeB = await makeFake(user.token, 'w57b');
      const workspaceB = await createWorkspace(user.token, fakeB.controllerId);
      fakeA.disconnect();
      await setControllerStatus(fakeA.controllerId, 'offline');
      await waitFor(
        async () => ((await readControllerDoc(fakeA.controllerId))?.status === 'offline' ? true : undefined),
        10_000,
        'A offline',
      );
      const continued = await continueWorkflowInstance(user.token, root.instanceId, {
        controllerId: fakeB.controllerId,
        workspaceId: workspaceB,
        createWorkflowWorktree: false,
        harnessMappings: [{ nodeId: root.aiNodeId, acpServerType: 'opencode' }],
      });
      expect(continued.resourceScope.controllerId).toBe(fakeB.controllerId);
      expect(continued.resourceScope.status).toBe('NONE');
      expect(continued.resourceScope.runtime).toBeNull();
      expect(continued.resourceUnreleased).toBe(true);
      expect(continued.resourceScope.canRetryRelease).toBe(false);
      const stale = continued.resourceScope.staleBindings.find(
        (b: any) => b.controllerId === fakeA.controllerId,
      );
      expect(stale.status).toBe('RELEASE_FAILED');
      expect(String(stale.error ?? '')).not.toBe('');
      expect(stale.controllerName === null || typeof stale.controllerName === 'string').toBe(true);
      const scope = await readScopeDoc(root.scopeId);
      expect(Number(scope?.generation)).toBe(2);
      expect(scope?.status).toBe('NONE');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS58 接续后旧控制器存量派生流程/会话不再下发 scope，新控制器会话携带 scope (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fakeA = await makeFake(user.token, 'w58a');
      const workspaceA = await createWorkspace(user.token, fakeA.controllerId);
      const root = await setupActiveWorkflow(user.token, fakeA, workspaceA);
      const childM = await callAdminTool(fakeA, root.aiSessionToken, root.aiSessionId, 'instantiateWorkflowFromContent', {
        controllerId: fakeA.controllerId,
        workspaceId: workspaceA,
        name: 'child-w58',
        nodes: simpleWorkflowNodes(),
      });
      expect(childM.isError).toBe(false);
      const childId = String(childM.data.id);
      const child = await queryWorkflowInstance(user.token, childId);
      const childHuman = child.nodes.find((n: any) => n.type === 'HUMAN');
      const childAi = child.nodes.find((n: any) => n.type === 'AI');
      await completeHumanNode(user.token, childId, childHuman.id, 'child start');
      const childSessionId = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, childId);
          const ai = cur.nodes.find((n: any) => n.id === childAi.id);
          return ai?.sessionId && ai.status === 'RUNNING' ? String(ai.sessionId) : undefined;
        },
        15_000,
        'child AI session',
      );
      await waitSessionIdling(user.token, childSessionId, 15_000).catch(() => undefined);
      const firstChildStart = fakeA.starts.find((s) => s.sessionId === childSessionId);
      expect(firstChildStart?.resourceScopeId).toBe(root.scopeId);

      const fakeB = await makeFake(user.token, 'w58b');
      const workspaceB = await createWorkspace(user.token, fakeB.controllerId);
      await setControllerStatus(fakeA.controllerId, 'offline');
      await continueWorkflowInstance(user.token, root.instanceId, {
        controllerId: fakeB.controllerId,
        workspaceId: workspaceB,
        createWorkflowWorktree: false,
        harnessMappings: [{ nodeId: root.aiNodeId, acpServerType: 'opencode' }],
      });
      await setControllerStatus(fakeA.controllerId, 'online');

      await restartNode(user.token, childId, childAi.id, {
        acpServerType: 'opencode',
        initNewWorktree: false,
      });
      const newChildSessionId = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, childId);
          const ai = cur.nodes.find((n: any) => n.id === childAi.id);
          return ai?.sessionId && ai.sessionId !== childSessionId && ai.status === 'RUNNING'
            ? String(ai.sessionId)
            : undefined;
        },
        20_000,
        'old-controller child new session',
      );
      await waitSessionIdling(user.token, newChildSessionId, 15_000).catch(() => undefined);
      const newChildStart = fakeA.starts.find((s) => s.sessionId === newChildSessionId);
      expect(newChildStart).toBeTruthy();
      expect(newChildStart?.resourceScopeId).toBeUndefined();
      expect(String((await readSessionDoc(newChildSessionId))?.resourceScopeId)).toBe(root.scopeId);

      await setSessionStatus(childSessionId, 'ended');
      // #923 新语义：旧工作流节点会话已退场，GraphQL resumeSession 必须拒绝且不向旧控制器下发 acp:resume
      const resumeOld = await gql<any>(RESUME_SESSION, { id: childSessionId }, user.token);
      expect(resumeOld.resumeSession.success).toBe(false);
      expect(resumeOld.resumeSession.error).toBe('session is ended');
      await sleep(500);
      expect(fakeA.resumes.some((r) => r.sessionId === childSessionId)).toBe(false);
      expect(String((await readSessionDoc(childSessionId))?.resourceScopeId)).toBe(root.scopeId);

      await restartNode(user.token, root.instanceId, root.aiNodeId, {
        acpServerType: 'opencode',
        initNewWorktree: false,
      });
      const newRootSessionId = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, root.instanceId);
          const node = cur.nodes.find((n: any) => n.id === root.aiNodeId);
          return node?.sessionId && node.status === 'RUNNING' ? String(node.sessionId) : undefined;
        },
        20_000,
        'B root new session',
      );
      await waitSessionIdling(user.token, newRootSessionId, 15_000).catch(() => undefined);
      const startB = fakeB.starts.find((s) => s.sessionId === newRootSessionId);
      expect(startB?.resourceScopeId).toBe(root.scopeId);
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS59 接续后旧控制器恢复：手动重试仅清旧绑定 / 根释放自动重试旧绑定 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fakeA = await makeFake(user.token, 'w59a');
      const workspaceA = await createWorkspace(user.token, fakeA.controllerId);
      const root = await setupActiveWorkflow(user.token, fakeA, workspaceA);
      const fakeB = await makeFake(user.token, 'w59b');
      const workspaceB = await createWorkspace(user.token, fakeB.controllerId);
      fakeA.disconnect();
      await setControllerStatus(fakeA.controllerId, 'offline');
      await waitFor(
        async () => ((await readControllerDoc(fakeA.controllerId))?.status === 'offline' ? true : undefined),
        10_000,
        'A offline',
      );
      await continueWorkflowInstance(user.token, root.instanceId, {
        controllerId: fakeB.controllerId,
        workspaceId: workspaceB,
        createWorkflowWorktree: false,
        harnessMappings: [{ nodeId: root.aiNodeId, acpServerType: 'opencode' }],
      });

      await fakeA.reconnect();
      await waitFor(
        async () => ((await readControllerDoc(fakeA.controllerId))?.status === 'online' ? true : undefined),
        10_000,
        'A back online',
      );
      await restartNode(user.token, root.instanceId, root.aiNodeId, {
        acpServerType: 'opencode',
        initNewWorktree: false,
      });
      const sessionOnB = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, root.instanceId);
          const node = cur.nodes.find((n: any) => n.id === root.aiNodeId);
          return node?.sessionId && node.status === 'RUNNING' ? String(node.sessionId) : undefined;
        },
        20_000,
        'B session for manual retry',
      );
      await waitSessionIdling(user.token, sessionOnB, 15_000).catch(() => undefined);
      await waitFor(
        async () => {
          const s = await readScopeDoc(root.scopeId);
          return s?.status === 'ACTIVE' ? s : undefined;
        },
        15_000,
        'scope ACTIVE on B',
      );
      const releaseBeforeA = fakeA.scopeReleaseEvents.length;
      const releaseBeforeB = fakeB.scopeReleaseEvents.length;
      const retried = await retryReleaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(retried.status).toBe('ACTIVE');
      expect(fakeA.scopeReleaseEvents.length).toBeGreaterThan(releaseBeforeA);
      expect(fakeB.scopeReleaseEvents.length).toBe(releaseBeforeB);
      expect(retried.staleBindings.every((b: any) => b.status === 'RELEASED')).toBe(true);
      expect(retried.staleBindings.every((b: any) => b.error == null)).toBe(true);
      expect(retried.runtime).toEqual({ cgroupV2: true, dockerProxy: true });
      expect(retried.resourceUnreleased).toBe(true);

      await seedStaleBinding(root.scopeId, {
        controllerId: fakeA.controllerId,
        generation: 99,
        status: 'RELEASE_FAILED',
        error: 'seeded old failure',
      });
      const tokenB = fakeB.sessionToken(sessionOnB);
      const done = await callWorkflowTool(fakeB, tokenB, sessionOnB, 'completeCurrentNode', {
        artifacts: [{ title: '执行结果', value: 'finish root' }],
      });
      expect(done.isError, JSON.stringify(done.data)).toBe(false);
      const finalScope = await waitFor(
        async () => {
          const doc = await readScopeDoc(root.scopeId);
          return doc?.status === 'RELEASED' ? doc : undefined;
        },
        20_000,
        'root release auto retries stale binding',
      );
      const stale99 = (finalScope.staleBindings ?? []).find(
        (b: any) => String(b.controllerId) === fakeA.controllerId && b.generation === 99,
      );
      expect(stale99?.status).toBe('RELEASED');
      expect(stale99?.error ?? null).toBeNull();
      expect(fakeA.scopeReleaseEvents.length).toBeGreaterThan(0);
      expect(fakeB.scopeReleaseEvents.length).toBeGreaterThan(0);
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS60 scope:adopted 对账：活跃保留、软删根/终态自动释放、空清单收敛 DEGRADED (需 MONGODB_URI)',
    async () => {
      {
        const { user, fake, workspaceId } = await base('w60a');
        const root = await setupActiveWorkflow(user.token, fake, workspaceId);
        await setScopeFields(root.scopeId, { runtime: null });
        fake.disconnect();
        await fake.reconnect({
          adoptedScopes: [
            { scopeId: root.scopeId, generation: 1, active: true, dockerProxyEnabled: true },
          ],
        });
        const scope = await waitFor(
          async () => {
            const doc = await readScopeDoc(root.scopeId);
            return doc?.runtime?.cgroupV2 === true ? doc : undefined;
          },
          10_000,
          'adopted active scope runtime updated',
        );
        expect(scope.status).toBe('ACTIVE');
        expect(fake.scopeReleaseEvents).toHaveLength(0);
      }

      {
        const { user, fake, workspaceId } = await base('w60b');
        const root = await setupActiveWorkflow(user.token, fake, workspaceId);
        fake.disconnect();
        await waitFor(
          async () => ((await readControllerDoc(fake.controllerId))?.status === 'offline' ? true : undefined),
          10_000,
          'controller offline for delete',
        );
        await deleteWorkflowInstance(user.token, root.instanceId);
        const failedScope = await readScopeDoc(root.scopeId);
        expect(failedScope?.status).toBe('RELEASE_FAILED');
        await fake.reconnect({
          adoptedScopes: [
            { scopeId: root.scopeId, generation: 1, active: true, dockerProxyEnabled: true },
          ],
        });
        const released = await waitFor(
          async () => {
            const doc = await readScopeDoc(root.scopeId);
            return doc?.status === 'RELEASED' ? doc : undefined;
          },
          15_000,
          'soft-deleted root reconciled to RELEASED',
        );
        expect(released.releaseReason).toBe('RECONCILE');
        expect(fake.scopeReleaseEvents.length).toBeGreaterThanOrEqual(1);
      }

      {
        const { user, fake, workspaceId } = await base('w60c');
        const root = await setupActiveWorkflow(user.token, fake, workspaceId);
        fake.disconnect();
        await fake.reconnect({ adoptedScopes: 'empty' });
        const degraded = await waitFor(
          async () => {
            const doc = await readScopeDoc(root.scopeId);
            return doc?.status === 'DEGRADED' ? doc : undefined;
          },
          10_000,
          'empty adopted degrades active scope',
        );
        expect(String(degraded.degradeReason ?? '')).not.toBe('');
        expect(degraded.runtime ?? null).toBeNull();
        expect(fake.scopeReleaseEvents).toHaveLength(0);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS61 scope:adopted 对账：当前 RELEASE_FAILED 与匹配失败旧绑定自动补清（含空清单与 SCOPE_NOT_FOUND）(需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w61');
      const root1 = await setupActiveWorkflow(user.token, fake, workspaceId);
      const unrelatedController = oid().toString();
      await setScopeFields(root1.scopeId, {
        status: 'RELEASE_FAILED',
        releaseError: 'seed failed',
        releaseAttempts: 1,
        runtime: null,
      });
      await seedStaleBinding(root1.scopeId, {
        controllerId: fake.controllerId,
        generation: 1,
        status: 'RELEASE_FAILED',
        error: 'self stale failed',
        recordedAt: '2026-01-01T00:00:01.000Z',
      });
      await seedStaleBinding(root1.scopeId, {
        controllerId: unrelatedController,
        generation: 0,
        status: 'RELEASE_FAILED',
        error: 'other controller failed',
        recordedAt: '2026-01-01T00:00:02.000Z',
      });
      const releaseBefore = fake.scopeReleaseEvents.length;
      fake.emitAdopted('empty');
      const scope1 = await waitFor(
        async () => {
          const doc = await readScopeDoc(root1.scopeId);
          const selfBinding = (doc?.staleBindings ?? []).find(
            (b: any) => String(b.controllerId) === fake.controllerId && b.generation === 1,
          );
          return selfBinding?.status === 'RELEASED' && doc?.status === 'RELEASE_FAILED'
            ? doc
            : undefined;
        },
        15_000,
        'self stale binding reconciled via empty adopted',
      );
      expect(fake.scopeReleaseEvents.length).toBeGreaterThan(releaseBefore);
      const selfB = scope1.staleBindings.find(
        (b: any) => String(b.controllerId) === fake.controllerId && b.generation === 1,
      );
      const otherB = scope1.staleBindings.find(
        (b: any) => String(b.controllerId) === unrelatedController,
      );
      expect(selfB.status).toBe('RELEASED');
      expect(selfB.error ?? null).toBeNull();
      expect(otherB.status).toBe('RELEASE_FAILED');
      expect(String(otherB.error ?? '')).not.toBe('');
      expect(scope1.status).toBe('RELEASE_FAILED');

      const root2 = await setupActiveWorkflow(user.token, fake, workspaceId);
      await seedStaleBinding(root2.scopeId, {
        controllerId: fake.controllerId,
        generation: 5,
        status: 'RELEASE_FAILED',
        error: 'stale for active scope',
        recordedAt: '2026-01-01T00:00:05.000Z',
      });
      fake.flags.releaseNotFound = true;
      // 当前域保持活跃：显式 adopted 清单包含 root2，避免空清单按对账规则将其收敛 DEGRADED
      fake.emitAdopted([
        { scopeId: root2.scopeId, generation: 1, active: true, dockerProxyEnabled: true },
      ]);
      const scope2 = await waitFor(
        async () => {
          const doc = await readScopeDoc(root2.scopeId);
          const binding = (doc?.staleBindings ?? []).find(
            (b: any) => String(b.controllerId) === fake.controllerId && b.generation === 5,
          );
          return binding?.status === 'RELEASED' ? doc : undefined;
        },
        15_000,
        'stale binding SCOPE_NOT_FOUND success',
      );
      expect(scope2.status).toBe('ACTIVE');
      const b5 = scope2.staleBindings.find((b: any) => b.generation === 5);
      expect(b5.status).toBe('RELEASED');
      expect(b5.error ?? null).toBeNull();
    },
    90_000,
  );
});

// ---------------------------------------------------------------------------
// 4.6 读模型、列表性能、权限与多租户（API-WFRS62~70）
// ---------------------------------------------------------------------------
async function personalGlobalWorkspace(userId: string): Promise<string> {
  const db = await getDb();
  const ws = await db.collection('workspaces').findOne({
    tenantId: oid(userId),
    type: 'global',
  });
  if (!ws) throw new Error(`personal global workspace not found for ${userId}`);
  return String(ws._id);
}

describe('WFRS 4.6 read model/list/permissions/multi-tenant (API-WFRS62~70)', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WFRS62 详情 ResourceScope 读模型字段/排序/改名/无宿主路径 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w62');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId, { name: 'old-root-w62' });
      const childM = await callAdminTool(fake, root.aiSessionToken, root.aiSessionId, 'instantiateWorkflowFromContent', {
        controllerId: fake.controllerId,
        workspaceId,
        name: 'child-w62',
        nodes: simpleWorkflowNodes(),
      });
      expect(childM.isError).toBe(false);
      const childId = String(childM.data.id);
      const child = await queryWorkflowInstance(user.token, childId);
      const childHuman = child.nodes.find((n: any) => n.type === 'HUMAN');
      await completeHumanNode(user.token, childId, childHuman.id, 'start child');
      const childSessionId = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, childId);
          const ai = cur.nodes.find((n: any) => n.type === 'AI');
          return ai?.sessionId && ai.status === 'RUNNING' ? String(ai.sessionId) : undefined;
        },
        15_000,
        'child AI session',
      );
      await waitSessionIdling(user.token, childSessionId, 15_000).catch(() => undefined);
      await seedSessionDoc({
        userId: user.userId,
        tenantId: user.tenantId,
        workspaceId: root.instance.resourceWorkspaceId,
        controllerId: fake.controllerId,
        status: 'ended',
        resourceScopeId: root.scopeId,
        workflowInstanceId: root.instanceId,
        controllerWorkspaceId: workspaceId,
        endedAt: new Date(),
      });
      const childWg = await callWorkgroupTool(fake, root.aiSessionToken, root.aiSessionId, 'workgroup_create', {
        name: 'group-w62',
        goal: 'group',
        worktree_mode: 'NONE',
      });
      expect(childWg.isError).toBe(false);
      const childGroupId = String(childWg.data.workgroupId);
      const childGroupView = await queryWorkgroup(user.token, childGroupId);
      const orchestrator = (childGroupView.members as any[]).find((m) => m.slug === 'orchestrator');
      if (orchestrator?.sessionId) {
        await closeSession(user.token, String(orchestrator.sessionId));
        await waitFor(
          async () => ((await readSessionDoc(String(orchestrator.sessionId)))?.status === 'ended' ? true : undefined),
          10_000,
          'workgroup orchestrator session ended',
        );
      }
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'gw-a-w62', 4262);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'gw-b-w62', 4263);
      const existingCtrl = await makeFake(user.token, 'w62ctrl');
      const missingCtrl = oid().toString();
      await seedStaleBinding(root.scopeId, {
        controllerId: existingCtrl.controllerId,
        generation: 0,
        status: 'RELEASED',
        error: null,
        recordedAt: '2026-02-01T00:00:01.000Z',
      });
      await seedStaleBinding(root.scopeId, {
        controllerId: missingCtrl,
        generation: 1,
        status: 'RELEASE_FAILED',
        error: 'host missing',
        recordedAt: '2026-02-01T00:00:02.000Z',
      });
      await renameWorkflowInstance(user.token, root.instanceId, 'renamed-root-w62');
      const detail = await queryWorkflowInstance(user.token, root.instanceId);
      const scope = detail.resourceScope;
      expect(scope.id).toBe(root.scopeId);
      expect(scope.rootName).toBe('renamed-root-w62');
      expect(scope.activeSessionCount).toBe(2);
      expect(scope.children).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'WORKFLOW', id: childId, name: 'child-w62' }),
          expect.objectContaining({ kind: 'WORKGROUP', id: childGroupId, name: 'group-w62' }),
        ]),
      );
      expect(scope.children).toHaveLength(2);
      expect(scope.gateways.map((g: any) => g.name).sort()).toEqual(['gw-a-w62', 'gw-b-w62']);
      for (const gw of scope.gateways) {
        expect(gw.port).toBeGreaterThan(0);
        expect(String(gw.endpoint)).toContain('/api/gateway/');
      }
      expect(scope.staleBindings).toHaveLength(2);
      expect(scope.staleBindings[0]).toMatchObject({
        controllerId: existingCtrl.controllerId,
        status: 'RELEASED',
      });
      expect(scope.staleBindings[0].controllerName).toBeTruthy();
      expect(scope.staleBindings[1]).toMatchObject({
        controllerId: missingCtrl,
        status: 'RELEASE_FAILED',
        error: 'host missing',
      });
      expect(scope.staleBindings[1].controllerName).toBeNull();
      expect(scope.runtime).toEqual({ cgroupV2: true, dockerProxy: true });
      expect(scope.canRelease).toBe(true);
      expect(scope.canRetryRelease).toBe(true);
      const serialized = JSON.stringify(scope);
      expect(serialized).not.toContain('cgroupPath');
      expect(serialized).not.toContain('tmpPath');
      expect(serialized).not.toContain('proxySocket');
      const dbScope = await readScopeDoc(root.scopeId);
      expect(Number(dbScope?.generation)).toBe(1);
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS63 派生布尔单一口径矩阵（含 OWNED/INHERITED 限定）(需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w63');
      const globalWsId = await personalGlobalWorkspace(user.userId);
      const statuses = ['NONE', 'PROVISIONING', 'ACTIVE', 'DEGRADED', 'RELEASING', 'RELEASED', 'RELEASE_FAILED'];
      const staleModes = ['none', 'released', 'failed'] as const;
      const unreleasedStatuses = new Set(['PROVISIONING', 'ACTIVE', 'DEGRADED', 'RELEASING', 'RELEASE_FAILED']);
      const expectedByGroupId = new Map<string, boolean>();
      let inheritedScopeId = '';
      for (const status of statuses) {
        for (const staleMode of staleModes) {
          if (status === 'RELEASED' && staleMode === 'failed') continue;
          const hasFailed = staleMode === 'failed';
          const staleBindings =
            staleMode === 'none'
              ? []
              : [
                  {
                    controllerId: fake.controllerId,
                    generation: 1,
                    status: hasFailed ? 'RELEASE_FAILED' : 'RELEASED',
                    error: hasFailed ? 'stale failure' : null,
                  },
                ];
          const expectedUnreleased = unreleasedStatuses.has(status) || hasFailed;
          const expectedCanRelease = status === 'ACTIVE' || status === 'DEGRADED';
          const expectedCanRetry =
            status === 'RELEASE_FAILED' ||
            ((status === 'ACTIVE' || status === 'DEGRADED') && hasFailed);
          const label = `${status}-${staleMode}`;

          const wfId = await seedWorkflowRoot({
            userId: user.userId,
            tenantId: user.tenantId,
            controllerId: fake.controllerId,
            workspaceId,
            resourceWorkspaceId: globalWsId,
            name: `wf-${label}`,
            resourceScopeRelation: 'OWNED',
            isolationMode: 'SUB_WORKER',
          });
          const wfScopeId = await seedResourceScope({
            userId: user.userId,
            tenantId: user.tenantId,
            resourceWorkspaceId: globalWsId,
            rootKind: 'WORKFLOW',
            rootId: wfId,
            rootName: `wf-${label}`,
            controllerId: fake.controllerId,
            status,
            staleBindings,
            runtime: status === 'ACTIVE' ? { cgroupV2: true, dockerProxy: true } : null,
          });
          await setWorkflowFields(wfId, { resourceScopeId: oid(wfScopeId) });
          const wf = await queryWorkflowInstance(user.token, wfId);
          expect(wf.resourceUnreleased, `wf ${label} unreleased`).toBe(expectedUnreleased);
          expect(wf.resourceScope.canRelease, `wf ${label} canRelease`).toBe(expectedCanRelease);
          expect(wf.resourceScope.canRetryRelease, `wf ${label} canRetry`).toBe(expectedCanRetry);

          const wgId = await seedWorkgroupRoot({
            userId: user.userId,
            tenantId: user.tenantId,
            controllerId: fake.controllerId,
            workspaceId: globalWsId,
            controllerWorkspaceId: workspaceId,
            name: `wg-${label}`,
            resourceScopeRelation: 'OWNED',
            isolationMode: 'SUB_WORKER',
          });
          const wgScopeId = await seedResourceScope({
            userId: user.userId,
            tenantId: user.tenantId,
            resourceWorkspaceId: globalWsId,
            rootKind: 'WORKGROUP',
            rootId: wgId,
            rootName: `wg-${label}`,
            controllerId: fake.controllerId,
            status,
            staleBindings,
            runtime: status === 'ACTIVE' ? { cgroupV2: true, dockerProxy: true } : null,
          });
          await setWorkgroupFields(wgId, { resourceScopeId: oid(wgScopeId) });
          expectedByGroupId.set(wgId, expectedUnreleased);
          const wg = await queryWorkgroup(user.token, wgId);
          expect(wg.resourceUnreleased, `wg ${label} unreleased`).toBe(expectedUnreleased);
          expect(wg.resourceScope.canRelease, `wg ${label} canRelease`).toBe(expectedCanRelease);
          expect(wg.resourceScope.canRetryRelease, `wg ${label} canRetry`).toBe(expectedCanRetry);
          if (status === 'ACTIVE' && staleMode === 'none') inheritedScopeId = wfScopeId;
        }
      }
      const summaries = await queryWorkgroupSummaries(user.token);
      for (const [wgId, expected] of expectedByGroupId) {
        expect(summaries.find((s: any) => s.id === wgId)?.resourceUnreleased, wgId).toBe(expected);
      }

      const childWfId = await seedWorkflowRoot({
        userId: user.userId,
        tenantId: user.tenantId,
        controllerId: fake.controllerId,
        workspaceId,
        resourceWorkspaceId: globalWsId,
        name: 'inherited-child-wf',
        resourceScopeId: inheritedScopeId,
        resourceScopeRelation: 'INHERITED',
        isolationMode: 'SUB_WORKER',
      });
      const childWf = await queryWorkflowInstance(user.token, childWfId);
      expect(childWf.resourceUnreleased).toBe(false);
      const childWgId = await seedWorkgroupRoot({
        userId: user.userId,
        tenantId: user.tenantId,
        controllerId: fake.controllerId,
        workspaceId: globalWsId,
        controllerWorkspaceId: workspaceId,
        name: 'inherited-child-wg',
        resourceScopeId: inheritedScopeId,
        resourceScopeRelation: 'INHERITED',
        isolationMode: 'SUB_WORKER',
      });
      const childWg = await queryWorkgroup(user.token, childWgId);
      expect(childWg.resourceUnreleased).toBe(false);
      const summaryRows = await queryWorkgroupSummaries(user.token);
      expect(summaryRows.find((s: any) => s.id === childWgId)?.resourceUnreleased).toBe(false);
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS64 列表/home/summary 不装配完整 scope 且批量派生/分页稳定 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w64');
      const globalWsId = await personalGlobalWorkspace(user.userId);
      const statuses = ['ACTIVE', 'DEGRADED', 'RELEASED', 'NONE', 'RELEASE_FAILED', 'SHARED'];
      const expectedWf = new Map<string, boolean>();
      const expectedWg = new Map<string, boolean>();
      for (let i = 0; i < 20; i += 1) {
        const status = statuses[i % statuses.length];
        const shared = status === 'SHARED';
        const inherited = i === 5;
        const wfId = await seedWorkflowRoot({
          userId: user.userId,
          tenantId: user.tenantId,
          controllerId: fake.controllerId,
          workspaceId,
          resourceWorkspaceId: globalWsId,
          name: `list-wf-${i}`,
          resourceScopeRelation: shared ? null : inherited ? 'INHERITED' : 'OWNED',
          isolationMode: shared ? 'SHARED' : 'SUB_WORKER',
        });
        if (!shared) {
          const scopeId = await seedResourceScope({
            userId: user.userId,
            tenantId: user.tenantId,
            resourceWorkspaceId: globalWsId,
            rootKind: 'WORKFLOW',
            rootId: wfId,
            controllerId: fake.controllerId,
            status: inherited ? 'ACTIVE' : status,
            runtime: status === 'ACTIVE' ? { cgroupV2: true, dockerProxy: true } : null,
          });
          await setWorkflowFields(wfId, { resourceScopeId: oid(scopeId) });
        }
        const unreleased =
          !shared && !inherited && ['PROVISIONING', 'ACTIVE', 'DEGRADED', 'RELEASING', 'RELEASE_FAILED'].includes(status);
        expectedWf.set(wfId, unreleased);

        const wgStatus = statuses[(i + 2) % statuses.length];
        const wgShared = wgStatus === 'SHARED';
        const wgId = await seedWorkgroupRoot({
          userId: user.userId,
          tenantId: user.tenantId,
          controllerId: fake.controllerId,
          workspaceId: globalWsId,
          controllerWorkspaceId: workspaceId,
          name: `list-wg-${i}`,
          resourceScopeRelation: wgShared ? null : 'OWNED',
          isolationMode: wgShared ? 'SHARED' : 'SUB_WORKER',
        });
        if (!wgShared) {
          const scopeId = await seedResourceScope({
            userId: user.userId,
            tenantId: user.tenantId,
            resourceWorkspaceId: globalWsId,
            rootKind: 'WORKGROUP',
            rootId: wgId,
            controllerId: fake.controllerId,
            status: wgStatus,
            runtime: wgStatus === 'ACTIVE' ? { cgroupV2: true, dockerProxy: true } : null,
          });
          await setWorkgroupFields(wgId, { resourceScopeId: oid(scopeId) });
        }
        expectedWg.set(
          wgId,
          !wgShared && ['PROVISIONING', 'ACTIVE', 'DEGRADED', 'RELEASING', 'RELEASE_FAILED'].includes(wgStatus),
        );
      }
      const page1 = await listWorkflowInstances(user.token, { first: 8 });
      expect(page1.items).toHaveLength(8);
      expect(page1.hasNextPage).toBe(true);
      expect(page1.nextCursor).toBeTruthy();
      for (const item of page1.items) {
        expect('resourceScope' in item).toBe(false);
        expect(item.resourceUnreleased).toBe(expectedWf.get(item.id));
      }
      const page2 = await listWorkflowInstances(user.token, { first: 8, after: page1.nextCursor });
      expect(page2.items).toHaveLength(8);
      expect(page2.items.some((i: any) => page1.items.some((j: any) => j.id === i.id))).toBe(false);
      const page3 = await listWorkflowInstances(user.token, { first: 8, after: page2.nextCursor });
      expect(page3.items).toHaveLength(4);
      expect(page3.hasNextPage).toBe(false);
      expect(page3.nextCursor).toBeNull();

      const home = await homeWorkflowInstances(user.token);
      expect(home).toHaveLength(20);
      for (const item of home) {
        expect('resourceScope' in item).toBe(false);
        expect(item.resourceUnreleased).toBe(expectedWf.get(item.id));
      }
      expect(JSON.stringify(home)).not.toContain('gateways');
      expect(JSON.stringify(home)).not.toContain('children');

      const summaries = await queryWorkgroupSummaries(user.token);
      expect(summaries).toHaveLength(20);
      for (const item of summaries) {
        expect('resourceScope' in item).toBe(false);
        expect(item.resourceUnreleased).toBe(expectedWg.get(item.id));
        expect(item).not.toHaveProperty('members');
        expect(item).not.toHaveProperty('messages');
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS65 历史无字段数据兼容读取且不误建 ResourceScope (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w65');
      const globalWsId = await personalGlobalWorkspace(user.userId);
      const legacyWfId = await seedLegacyWorkflow({
        userId: user.userId,
        tenantId: user.tenantId,
        controllerId: fake.controllerId,
        workspaceId,
        resourceWorkspaceId: globalWsId,
        name: 'legacy-wf-w65',
      });
      const legacyWgId = await seedLegacyWorkgroup({
        userId: user.userId,
        tenantId: user.tenantId,
        controllerId: fake.controllerId,
        workspaceId: globalWsId,
        controllerWorkspaceId: workspaceId,
        name: 'legacy-wg-w65',
      });
      const legacySessionId = await seedSessionDoc({
        userId: user.userId,
        tenantId: user.tenantId,
        workspaceId: globalWsId,
        controllerId: fake.controllerId,
        controllerWorkspaceId: workspaceId,
        resourceScopeId: null,
      });
      const legacyGatewayId = await seedGatewayDoc({
        userId: user.userId,
        tenantId: user.tenantId,
        controllerId: fake.controllerId,
        name: 'legacy-gw-w65',
        port: 4265,
        resourceScopeId: null,
      });

      const db = await getDb();
      const scopesBefore = await db.collection('resourcescopes').countDocuments({ userId: oid(user.userId) });
      const wf = await queryWorkflowInstance(user.token, legacyWfId);
      expect(wf).toBeTruthy();
      expect(wf.resourceScope).toBeNull();
      expect(wf.resourceScopeRelation).toBeNull();
      expect(wf.isolationMode).toBeNull();
      expect(wf.resourceUnreleased).toBe(false);
      const wg = await queryWorkgroup(user.token, legacyWgId);
      expect(wg.resourceScope).toBeNull();
      expect(wg.resourceScopeRelation).toBeNull();
      expect(wg.isolationMode).toBeNull();
      expect(wg.resourceUnreleased).toBe(false);
      const summaries = await queryWorkgroupSummaries(user.token);
      expect(summaries.find((s: any) => s.id === legacyWgId)?.resourceUnreleased).toBe(false);
      const session = await querySession(user.token, legacySessionId);
      expect(session?.id).toBe(legacySessionId);
      const gateways = await queryGateways(user.token, fake.controllerId);
      expect(gateways.gateways.find((g: any) => g.id === legacyGatewayId)?.resourceScopeId ?? null).toBeNull();
      expect(await db.collection('resourcescopes').countDocuments({ userId: oid(user.userId) })).toBe(scopesBefore);

      expect(await archiveWorkflowInstance(user.token, legacyWfId, true)).toBe(true);
      expect((await queryWorkflowInstance(user.token, legacyWfId))?.archived).toBe(true);
      expect(await deleteWorkflowInstance(user.token, legacyWfId)).toBe(true);
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      await archiveWorkgroup(user.token, legacyWgId, false);
      expect((await queryWorkgroup(user.token, legacyWgId))?.status).toBe('ARCHIVED');
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      expect(await db.collection('resourcescopes').countDocuments({ userId: oid(user.userId) })).toBe(scopesBefore);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS66 多租户/工作区可见性与越权零副作用 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w66');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'gw-w66', 4266);
      const wg = await createWorkgroupAndWait(user.token, fake, {
        controllerId: fake.controllerId,
        controllerWorkspaceId: workspaceId,
        isolationMode: 'SUB_WORKER',
        worktreeMode: 'NONE',
      });
      await waitFor(
        async () => {
          const s = await readScopeByRoot('WORKGROUP', wg.view.id);
          return s?.status === 'ACTIVE' ? s : undefined;
        },
        15_000,
        'wg scope active',
      );
      const intruder = await createUser();
      expect(await queryWorkflowInstance(intruder.token, root.instanceId)).toBeNull();
      expect(await queryWorkgroup(intruder.token, wg.view.id)).toBeNull();
      const summaries = await queryWorkgroupSummaries(intruder.token);
      expect(summaries.find((s: any) => s.id === wg.view.id)).toBeUndefined();
      expect((await listWorkflowInstances(intruder.token, { workspaceId })).items).toEqual([]);
      const releaseErr = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: root.instanceId },
        intruder.token,
      );
      expect(releaseErr.code).toBe('NOT_FOUND');
      const retryErr = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { retryReleaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: root.instanceId },
        intruder.token,
      );
      expect(retryErr.code).toBe('NOT_FOUND');
      const groupReleaseErr = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKGROUP', id: wg.view.id },
        intruder.token,
      );
      expect(groupReleaseErr.code).toBe('NOT_FOUND');
      expect((await readScopeDoc(root.scopeId))?.status).toBe('ACTIVE');
      expect((await readScopeByRoot('WORKGROUP', wg.view.id))?.status).toBe('ACTIVE');
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      expect((await queryGateways(user.token, fake.controllerId)).gateways.length).toBeGreaterThan(0);
      expect(await queryController(intruder.token, fake.controllerId)).toBeNull();
      expect((await queryControllers(intruder.token)).some((c: any) => c.id === fake.controllerId)).toBe(false);
      expect((await queryWorkflowInstance(user.token, root.instanceId)).resourceScope.status).toBe('ACTIVE');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS67 团队共享工作区后台清理覆盖多成员产物且不越界 (需 MONGODB_URI)',
    async () => {
      const userA = await createUser();
      const team = await createTeamWorkspaceFixture(userA.token, userA.username, 'admin');
      const fake = await makeFake(userA.token, 'w67', { workspaceIdHeader: team.workspaceId });
      const projectWorkspaceId = await createWorkspace(userA.token, fake.controllerId, {
        workspaceIdHeader: team.workspaceId,
      });
      const userB = await createUser();
      const userC = await createUser();
      await addTeamMember(team.tenantId, userB.username, 'developer');
      await addTeamMember(team.tenantId, userC.username, 'developer');

      const rootId = await seedWorkflowRoot({
        userId: userA.userId,
        tenantId: team.tenantId,
        controllerId: fake.controllerId,
        workspaceId: projectWorkspaceId,
        resourceWorkspaceId: team.workspaceId,
        name: 'team-root-w67',
        resourceScopeRelation: 'OWNED',
        isolationMode: 'SUB_WORKER',
      });
      const scopeId = await seedResourceScope({
        userId: userA.userId,
        tenantId: team.tenantId,
        resourceWorkspaceId: team.workspaceId,
        rootKind: 'WORKFLOW',
        rootId,
        rootName: 'team-root-w67',
        controllerId: fake.controllerId,
        status: 'ACTIVE',
        runtime: { cgroupV2: true, dockerProxy: true, boundAt: new Date() },
      });
      await setWorkflowFields(rootId, { resourceScopeId: oid(scopeId) });
      const sessionB = await seedSessionDoc({
        userId: userB.userId,
        tenantId: team.tenantId,
        workspaceId: team.workspaceId,
        controllerId: fake.controllerId,
        resourceScopeId: scopeId,
        workflowInstanceId: rootId,
        controllerWorkspaceId: projectWorkspaceId,
      });
      const sessionC = await seedSessionDoc({
        userId: userC.userId,
        tenantId: team.tenantId,
        workspaceId: team.workspaceId,
        controllerId: fake.controllerId,
        resourceScopeId: scopeId,
        workflowInstanceId: rootId,
        controllerWorkspaceId: projectWorkspaceId,
      });
      const gatewayC = await seedGatewayDoc({
        userId: userC.userId,
        tenantId: team.tenantId,
        controllerId: fake.controllerId,
        name: 'team-gw-w67',
        port: 4267,
        resourceScopeId: scopeId,
      });
      const otherUser = await createUser();
      const otherSession = await seedSessionDoc({
        userId: otherUser.userId,
        tenantId: otherUser.tenantId,
        workspaceId: otherUser.userId,
        controllerId: fake.controllerId,
        resourceScopeId: null,
      });
      const otherGateway = await seedGatewayDoc({
        userId: otherUser.userId,
        tenantId: otherUser.tenantId,
        controllerId: fake.controllerId,
        name: 'other-gw-w67',
        port: 4268,
        resourceScopeId: null,
      });

      const released = await gql<any>(
        `mutation R($k: ResourceScopeRootKind!, $id: ID!) {
          releaseResourceScope(rootKind: $k, rootId: $id) {
            id status resourceUnreleased releaseError
          }
        }`,
        { k: 'WORKFLOW', id: rootId },
        userA.token,
        { 'x-workspace-id': team.workspaceId },
      );
      expect(released.releaseResourceScope.status).toBe('RELEASED');
      expect(released.releaseResourceScope.releaseError).toBeNull();
      expect((await readSessionDoc(sessionB))?.status).toBe('ended');
      expect((await readSessionDoc(sessionC))?.status).toBe('ended');
      expect(await readGatewayDoc(gatewayC)).toBeNull();
      expect((await readSessionDoc(otherSession))?.status).not.toBe('ended');
      expect(await readGatewayDoc(otherGateway)).toBeTruthy();
      expect((await readScopeDoc(scopeId))?.status).toBe('RELEASED');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS68 未登录/只读工作区零副作用 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w68');
      const projectWorkspaceId = await createWorkspace(user.token, fake.controllerId);

      const unauthRelease = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: oid().toString() },
        undefined,
      );
      expect(unauthRelease.message).toBe('Not authenticated');
      const unauthRetry = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { retryReleaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: oid().toString() },
        undefined,
      );
      expect(unauthRetry.message).toBe('Not authenticated');
      const unauthQuery = await gqlError(
        'query Q($id: ID!) { workflowInstance(id: $id) { id resourceUnreleased } }',
        { id: oid().toString() },
        undefined,
      );
      expect(unauthQuery.message).toBe('Not authenticated');

      const team = await createTeamWorkspaceFixture(user.token, user.username, 'developer');
      const headers = { 'x-workspace-id': team.globalWorkspaceId };
      const db = await getDb();
      const creatorRootId = await seedWorkflowRoot({
        userId: user.userId,
        tenantId: team.tenantId,
        controllerId: fake.controllerId,
        workspaceId: projectWorkspaceId,
        resourceWorkspaceId: team.globalWorkspaceId,
        name: 'ro-root-w68',
        resourceScopeRelation: 'OWNED',
        isolationMode: 'SUB_WORKER',
      });
      const creatorScopeId = await seedResourceScope({
        userId: user.userId,
        tenantId: team.tenantId,
        resourceWorkspaceId: team.globalWorkspaceId,
        rootKind: 'WORKFLOW',
        rootId: creatorRootId,
        controllerId: fake.controllerId,
        status: 'ACTIVE',
        runtime: { cgroupV2: true, dockerProxy: true, boundAt: new Date() },
      });
      await setWorkflowFields(creatorRootId, { resourceScopeId: oid(creatorScopeId) });
      const creatorGroupId = await seedWorkgroupRoot({
        userId: user.userId,
        tenantId: team.tenantId,
        controllerId: fake.controllerId,
        workspaceId: team.globalWorkspaceId,
        controllerWorkspaceId: projectWorkspaceId,
        name: 'ro-group-w68',
        resourceScopeRelation: 'OWNED',
        isolationMode: 'SUB_WORKER',
      });
      const creatorGroupScopeId = await seedResourceScope({
        userId: user.userId,
        tenantId: team.tenantId,
        resourceWorkspaceId: team.globalWorkspaceId,
        rootKind: 'WORKGROUP',
        rootId: creatorGroupId,
        controllerId: fake.controllerId,
        status: 'ACTIVE',
        runtime: { cgroupV2: true, dockerProxy: true, boundAt: new Date() },
      });
      await setWorkgroupFields(creatorGroupId, { resourceScopeId: oid(creatorGroupScopeId) });
      const countsBeforeOps = {
        scopes: await db.collection('resourcescopes').countDocuments({}),
        instances: await db.collection('workflowinstances').countDocuments({}),
        groups: await db.collection('workgroups').countDocuments({}),
      };

      const instantiateErr = await gqlError(
        `mutation I($input: InstantiateWorkflowInput!) { instantiateWorkflow(input: $input) { id } }`,
        {
          input: workflowInstantiateInput({
            controllerId: fake.controllerId,
            workspaceId: projectWorkspaceId,
            isolationMode: 'SUB_WORKER',
            name: 'ro-instantiate-w68',
          }),
        },
        user.token,
        headers,
      );
      expect(instantiateErr.message).toContain('global workspace is read-only');

      const createGroupErr = await gqlError(
        `mutation G($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
        {
          input: {
            name: 'ro-group-create-w68',
            goal: 'x',
            controllerId: fake.controllerId,
            acpServerType: 'opencode',
            controllerWorkspaceId: projectWorkspaceId,
            worktreeMode: 'NONE',
            isolationMode: 'SUB_WORKER',
          },
        },
        user.token,
        headers,
      );
      expect(createGroupErr.message).toContain('global workspace is read-only');

      const releaseErr = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: creatorRootId },
        user.token,
        headers,
      );
      expect(releaseErr.message).toContain('global workspace is read-only');
      const retryErr = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { retryReleaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: creatorRootId },
        user.token,
        headers,
      );
      expect(retryErr.message).toContain('global workspace is read-only');
      const archiveErr = await gqlError(
        'mutation A($id: ID!) { archiveWorkflowInstance(id: $id, archived: true) }',
        { id: creatorRootId },
        user.token,
        headers,
      );
      expect(archiveErr.message).toContain('global workspace is read-only');
      const deleteErr = await gqlError(
        'mutation D($id: ID!) { deleteWorkflowInstance(id: $id) }',
        { id: creatorRootId },
        user.token,
        headers,
      );
      expect(deleteErr.message).toContain('global workspace is read-only');
      const groupArchiveErr = await gqlError(
        'mutation A($id: ID!) { archiveWorkgroup(id: $id, destroyWorktrees: false) { id } }',
        { id: creatorGroupId },
        user.token,
        headers,
      );
      expect(groupArchiveErr.message).toContain('global workspace is read-only');
      const groupDeleteErr = await gqlError(
        'mutation D($id: ID!) { deleteWorkgroup(id: $id, destroyWorktrees: false) }',
        { id: creatorGroupId },
        user.token,
        headers,
      );
      expect(groupDeleteErr.message).toContain('global workspace is read-only');

      expect(await db.collection('resourcescopes').countDocuments({})).toBe(countsBeforeOps.scopes);
      expect(await db.collection('workflowinstances').countDocuments({})).toBe(countsBeforeOps.instances);
      expect(await db.collection('workgroups').countDocuments({})).toBe(countsBeforeOps.groups);
      expect(fake.scopeReleaseEvents).toHaveLength(0);
      expect((await readScopeDoc(creatorScopeId))?.status).toBe('ACTIVE');
      expect((await readScopeDoc(creatorGroupScopeId))?.status).toBe('ACTIVE');
      expect((await readWorkflowDoc(creatorRootId))?.archivedAt ?? null).toBeNull();
      expect((await readWorkgroupDoc(creatorGroupId))?.status).toBe('ACTIVE');

      const readBack = await gql<any>(
        'query Q($id: ID!) { workflowInstance(id: $id) { id name resourceScope { id status } resourceUnreleased } }',
        { id: creatorRootId },
        user.token,
        headers,
      );
      expect(readBack.workflowInstance.resourceScope.status).toBe('ACTIVE');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFRS69 GraphQL mutation 错误码与幂等返回 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('w69');
      const shared = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SHARED',
          name: 'shared-w69',
        }),
      );
      const notRoot = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: shared.id },
        user.token,
      );
      expect(notRoot.code).toBe('RESOURCE_SCOPE_NOT_ROOT');
      const notRootRetry = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { retryReleaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: shared.id },
        user.token,
      );
      expect(notRootRetry.code).toBe('RESOURCE_SCOPE_NOT_ROOT');

      const noneInst = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SUB_WORKER',
          name: 'none-w69',
        }),
      );
      const noneRelease = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: noneInst.id },
        user.token,
      );
      expect(noneRelease.code).toBe('INVALID_STATE');
      const noneRetry = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { retryReleaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: noneInst.id },
        user.token,
      );
      expect(noneRetry.code).toBe('INVALID_STATE');

      const missingId = oid().toString();
      const notFound = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: missingId },
        user.token,
      );
      expect(notFound.code).toBe('NOT_FOUND');
      const notFoundRetry = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { retryReleaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: missingId },
        user.token,
      );
      expect(notFoundRetry.code).toBe('NOT_FOUND');
      const badKind = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { releaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'INVALID', id: missingId },
        user.token,
      );
      expect(badKind.messageAll).toContain('ResourceScopeRootKind');

      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      const released = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(released.status).toBe('RELEASED');
      const releaseAgain = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(releaseAgain.status).toBe('RELEASED');
      expect(releaseAgain.id).toBe(root.scopeId);
      const retryReleased = await gqlError(
        'mutation R($k: ResourceScopeRootKind!, $id: ID!) { retryReleaseResourceScope(rootKind: $k, rootId: $id) { id } }',
        { k: 'WORKFLOW', id: root.instanceId },
        user.token,
      );
      expect(retryReleased.code).toBe('INVALID_STATE');

      const releasing = await setupActiveWorkflow(user.token, fake, workspaceId);
      await setScopeFields(releasing.scopeId, { status: 'RELEASING' });
      const releaseOnReleasing = await releaseResourceScope(user.token, 'WORKFLOW', releasing.instanceId);
      expect(releaseOnReleasing.status).toBe('RELEASING');
      expect(fake.scopeReleaseEvents.filter((e) => e.payload.scopeId === releasing.scopeId)).toHaveLength(0);
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_REDIS || process.env.RUN_SLOW !== '1')(
    'API-WFRS70 释放回执超时收敛 RELEASE_FAILED（固定慢用例 ~60s，RUN_SLOW=1）(需 MONGODB_URI / REDIS_URL)',
    async () => {
      const { user, fake, workspaceId } = await base('w70');
      const root = await setupActiveWorkflow(user.token, fake, workspaceId);
      await createGatewayViaMcp(fake, root.aiSessionToken, root.aiSessionId, 'gw-w70', 4270);
      fake.flags.ignoreScopeRelease = true;
      const releasePromise = releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      const failedScope = await waitFor(
        async () => {
          const doc = await readScopeDoc(root.scopeId);
          return doc?.status === 'RELEASE_FAILED' ? doc : undefined;
        },
        75_000,
        'scope RELEASE_FAILED after release timeout (~60s)',
      );
      const mutationResult = await releasePromise;
      expect(mutationResult.status).toBe('RELEASE_FAILED');
      expect(String(failedScope.releaseError ?? '')).not.toBe('');
      expect(failedScope.releaseError).toMatch(/TIMEOUT|timed out|controller/i);
      expect((await readSessionDoc(root.aiSessionId))?.status).toBe('ended');
      const db = await getDb();
      expect(await db.collection('gateways').countDocuments({ resourceScopeId: oid(root.scopeId) })).toBe(0);
      const detail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(detail.resourceUnreleased).toBe(true);
      expect(detail.resourceScope?.canRetryRelease).toBe(true);

      fake.flags.ignoreScopeRelease = false;
      const retried = await retryReleaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(retried.status).toBe('RELEASED');
    },
    150_000,
  );
});

// ---------------------------------------------------------------------------
// 慢用例：API-WFRS15（初始化超时 ~30s）固定纳入 RUN_SLOW=1，置于套件末尾
// ---------------------------------------------------------------------------
describe.skipIf(process.env.RUN_SLOW !== '1')('WFRS slow init timeout (API-WFRS15, RUN_SLOW=1)', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WFRS15 scope:init 无回执超时降级（固定慢用例 ~30s，RUN_SLOW=1）(需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'w15', { ignoreScopeInit: true });
      const workspaceId = await createWorkspace(user.token, fake.controllerId);
      const inst = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({
          controllerId: fake.controllerId,
          workspaceId,
          isolationMode: 'SUB_WORKER',
          name: 'init-timeout-w15',
        }),
      );
      const human = inst.nodes.find((n: any) => n.type === 'HUMAN');
      const ai = inst.nodes.find((n: any) => n.type === 'AI');
      const completePromise = completeHumanNode(user.token, inst.id, human.id, 'start');
      await waitFor(
        () => (fake.scopeInitEvents.length >= 1 ? fake.scopeInitEvents[0] : undefined),
        10_000,
        'scope:init delivered',
      );
      expect(fake.scopeInitEvents[0].payload.scopeId).toBeTruthy();
      expect(fake.scopeInitEvents[0].payload.requestId).toBeTruthy();
      expect(fake.scopeInitEvents[0].payload.generation).toBe(1);
      const degraded = await waitFor(
        async () => {
          const scope = await readScopeByRoot('WORKFLOW', inst.id);
          return scope?.status === 'DEGRADED' ? scope : undefined;
        },
        45_000,
        'scope DEGRADED after init timeout',
      );
      expect(String(degraded.degradeReason ?? '')).not.toBe('');
      await completePromise;
      const running = await waitFor(
        async () => {
          const cur = await queryWorkflowInstance(user.token, inst.id);
          const node = cur.nodes.find((n: any) => n.id === ai.id);
          return node?.status === 'RUNNING' && node.sessionId ? { cur, sessionId: String(node.sessionId) } : undefined;
        },
        15_000,
        'AI node running after timeout degrade',
      );
      await waitSessionIdling(user.token, running.sessionId, 15_000);
      const start = fake.starts.find((s) => s.sessionId === running.sessionId);
      expect(start).toBeTruthy();
      expect(start?.resourceScopeId).toBeUndefined();
      expect(fake.scopeInitEvents).toHaveLength(1);
      expect(running.cur.resourceScope?.status).toBe('DEGRADED');
    },
    110_000,
  );
});
