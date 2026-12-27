/**
 * 工作流界面信息降噪（Issue #921）后端 API 集成契约回归/表征套件（API-WFNR1~8）。
 *
 * 依据 docs/engineering/plan/20261226-feat-workflow-ui-noise-reduction-api-spec.md：
 * 本需求零后端/契约改动，套件锁定前端呈现所依赖的既有 agent-api GraphQL 字段、
 * 读模型派生（resourceUnreleased / canRelease / canRetryRelease）、释放/重试/归档/
 * 继承/共享/历史与鉴权/多租户/只读边界，不修改后端生产行为。
 *
 * 环境：需要 Aspire 启动 agent-api + controller-api + MongoDB/Redis，并注入
 * API_URL / CONTROLLER_API_URL / INTERNAL_API_TOKEN / MONGODB_URI。
 * 缺 MONGODB_URI 时依赖用例显式 skip 并标注「(需 MONGODB_URI)」，核心契约守卫仍可独立运行。
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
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
  simpleWorkflowNodes,
  instantiateWorkflow,
  workflowInstantiateInput,
  queryWorkflowInstance,
  archiveWorkflowInstance,
  releaseResourceScope,
  retryReleaseResourceScope,
  completeHumanNode,
  callAdminTool,
  createTeamWorkspaceFixture,
  readWorkflowDoc,
  readScopeDoc,
  readScopeByRoot,
  countScopesForRoot,
  seedLegacyWorkflow,
  seedStaleBinding,
  seedWorkflowRoot,
  seedResourceScope,
  setWorkflowFields,
  getDb,
  getRedis,
  oid,
  gql,
  gqlRaw,
  gqlError,
  waitFor,
  waitSessionIdling,
  type FakeController,
} from './workflow-resource-scope-support.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';

const LIST_FIELDS = `
  id configuredWorkflowId controllerId workingDirectoryId resourceWorkspaceId name
  currentNodeNames lastNodeName lastNodeStatus archived unavailableReason
  resourceScopeRelation isolationMode resourceUnreleased
  workingDirectory { id name }
  controller { id name }
  nodes { id type status }
  createdAt updatedAt
`;

const HOME_FIELDS = `
  id configuredWorkflowId controllerId workingDirectoryId resourceWorkspaceId name
  currentNodeNames lastNodeName lastNodeStatus archived unavailableReason
  resourceScopeRelation isolationMode resourceUnreleased
  workingDirectory { id name }
  controller { id name }
  nodes { id name type status }
  createdAt updatedAt
`;

// 与 apps/agent-web/src/graphql/workflow.ts GET_WORKFLOW_INSTANCES 轻量选择集一致
const LIST_QUERY = `
  query WfnrWorkflowInstances($workingDirectoryId: ID, $controllerId: ID, $archived: Boolean, $first: Int, $after: String) {
    workflowInstances(
      workingDirectoryId: $workingDirectoryId
      controllerId: $controllerId
      archived: $archived
      first: $first
      after: $after
    ) {
      items { ${LIST_FIELDS} }
      nextCursor
      hasNextPage
    }
  }
`;

// 与 apps/agent-web/src/graphql/home.ts HOME_OVERVIEW 中 HOME_WORKFLOW_INSTANCE_FIELDS 一致
const HOME_QUERY = `
  query WfnrHomeOverview {
    homeOverview {
      workflowInstances { ${HOME_FIELDS} }
    }
  }
`;

const RELEASE_MUTATION = `
  mutation WfnrRelease($k: ResourceScopeRootKind!, $id: ID!) {
    releaseResourceScope(rootKind: $k, rootId: $id) { id status }
  }
`;

const RETRY_MUTATION = `
  mutation WfnrRetry($k: ResourceScopeRootKind!, $id: ID!) {
    retryReleaseResourceScope(rootKind: $k, rootId: $id) { id status }
  }
`;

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
const trackedWorkflows: Array<{ id: string; userId: string }> = [];
const trackedReadOnlySeeds: Array<{
  rootId: string;
  scopeId: string;
  tenantId: string;
  resourceWorkspaceId: string;
  userId: string;
}> = [];

function trackWorkflow(id: string, userId: string): void {
  trackedWorkflows.push({ id, userId });
}

function trackReadOnlySeed(seed: {
  rootId: string;
  scopeId: string;
  tenantId: string;
  resourceWorkspaceId: string;
  userId: string;
}): void {
  trackedReadOnlySeeds.push(seed);
}

/**
 * 清理本用例创建的实例/作用域/会话。
 * - 只读工作区 seed 夹具按 { _id, tenantId, resourceWorkspaceId } 三重条件精确删除；
 * - 其它 tracked 实例只删除本用例登记的 _id/userId 文档，不触碰非本用例数据；
 * - 任一失败由 afterEach 捕获，不掩盖主断言失败；清理验证用例直接调用并断言无残留。
 */
async function cleanupTrackedFixtures(): Promise<void> {
  if (!HAS_MONGO) return;
  const db = await getDb();
  const seeded = trackedReadOnlySeeds.splice(0);
  const workflows = trackedWorkflows.splice(0);
  for (const seed of seeded) {
    await db.collection('workflowinstances').deleteOne({
      _id: oid(seed.rootId),
      tenantId: oid(seed.tenantId),
      resourceWorkspaceId: oid(seed.resourceWorkspaceId),
    });
    await db.collection('resourcescopes').deleteOne({
      _id: oid(seed.scopeId),
      tenantId: oid(seed.tenantId),
      resourceWorkspaceId: oid(seed.resourceWorkspaceId),
    });
  }
  for (const wf of workflows) {
    await db.collection('resourcescopes').deleteOne({
      rootKind: 'WORKFLOW',
      rootId: oid(wf.id),
      userId: oid(wf.userId),
    });
    await db.collection('sessions').deleteMany({
      workflowInstanceId: oid(wf.id),
      userId: oid(wf.userId),
    });
    await db.collection('workflowinstances').deleteOne({
      _id: oid(wf.id),
      userId: oid(wf.userId),
    });
  }
}

async function cleanupRedisResultKeys(fakes: FakeController[]): Promise<void> {
  if (!HAS_REDIS) return;
  try {
    const requestIds = new Set<string>();
    for (const fake of fakes) {
      for (const ev of [
        ...fake.scopeInitEvents,
        ...fake.scopeReleaseEvents,
        ...fake.scopeReconcileEvents,
      ]) {
        const requestId = ev.payload?.requestId;
        if (requestId) requestIds.add(String(requestId));
      }
    }
    if (requestIds.size === 0) return;
    const keys = [...requestIds].map((id) => `scope:result:${id}`);
    await getRedis().del(...keys);
  } catch {
    // 清理失败不掩盖主断言
  }
}

afterEach(async () => {
  const fakes = activeFakes.splice(0);
  for (const fake of fakes) {
    try {
      fake.disconnect();
    } catch {
      // ignore
    }
  }
  await cleanupRedisResultKeys(fakes);
  try {
    await cleanupTrackedFixtures();
  } catch {
    // 清理失败不掩盖主断言；清理验证用例直接调用并断言无残留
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

/**
 * 与 support `setupActiveWorkflow` 同流程，但在实例化成功后立即登记用例级清理，
 * 确保后续推进/等待失败时仍能按 _id + userId 精确清理本用例创建的实例与 scope。
 */
async function setupTrackedActiveWorkflow(
  token: string,
  fake: FakeController,
  workspaceId: string,
  userId: string,
  opts: {
    isolationMode?: 'SUB_WORKER' | 'SHARED' | null;
    name?: string;
    nodes?: any[];
    createWorkflowWorktree?: boolean;
    humanInput?: string;
    timeoutMs?: number;
  } = {},
): Promise<{
  instance: any;
  instanceId: string;
  humanNodeId: string;
  aiNodeId: string;
  aiSessionId: string;
  aiSessionToken: string;
  scopeId: string;
  scope: any;
}> {
  const instance = await instantiateWorkflow(
    token,
    workflowInstantiateInput({
      controllerId: fake.controllerId,
      workspaceId,
      name: opts.name,
      nodes: opts.nodes,
      isolationMode: opts.isolationMode !== undefined ? opts.isolationMode : 'SUB_WORKER',
      createWorkflowWorktree: opts.createWorkflowWorktree,
    }),
  );
  trackWorkflow(instance.id, userId);
  const human = instance.nodes.find((n: any) => n.type === 'HUMAN')!;
  const ai = instance.nodes.find((n: any) => n.type === 'AI')!;
  await completeHumanNode(token, instance.id, human.id, opts.humanInput ?? '开始执行');
  const started = await waitFor(
    async () => {
      const current = await queryWorkflowInstance(token, instance.id);
      const aiNode = current?.nodes.find((n: any) => n.id === ai.id);
      if (!aiNode?.sessionId) return undefined;
      return aiNode.status === 'RUNNING' ? { current, sessionId: String(aiNode.sessionId) } : undefined;
    },
    opts.timeoutMs ?? 20_000,
    `AI node session start for workflow ${instance.id}`,
  );
  await waitSessionIdling(token, started.sessionId, 15_000);
  const scope = started.current.resourceScope;
  if (scope) {
    await waitFor(
      async () => {
        const current = await queryWorkflowInstance(token, instance.id);
        return current?.resourceScope?.status === 'ACTIVE' ? current.resourceScope : undefined;
      },
      15_000,
      `scope ACTIVE for workflow ${instance.id}`,
    );
  }
  const fresh = await queryWorkflowInstance(token, instance.id);
  return {
    instance: fresh,
    instanceId: instance.id,
    humanNodeId: human.id,
    aiNodeId: ai.id,
    aiSessionId: started.sessionId,
    aiSessionToken: fake.sessionToken(started.sessionId),
    scopeId: fresh.resourceScope?.id ?? (instance.resourceScopeId ? String(instance.resourceScopeId) : ''),
    scope: fresh.resourceScope,
  };
}

function releaseEventsFor(fake: FakeController, scopeId: string) {
  return fake.scopeReleaseEvents.filter((ev) => String(ev.payload.scopeId) === scopeId);
}

function snapshotDoc(doc: unknown): string {
  return JSON.stringify(doc);
}

describe('WFNR 详情/列表读模型与契约守卫（API-WFNR1~2、8）', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WFNR1 ACTIVE 根实例详情读模型完整字段且无宿主路径 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('wfnr1');
      const root = await setupTrackedActiveWorkflow(user.token, fake, workspaceId, user.userId, {
        name: 'wfnr1-root',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(root.instanceId, user.userId);

      const detail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(detail).toBeTruthy();
      expect(detail.id).toBe(root.instanceId);
      expect(detail.resourceScopeRelation).toBe('OWNED');
      expect(detail.isolationMode).toBe('SUB_WORKER');
      expect(detail.resourceUnreleased).toBe(true);

      const scope = detail.resourceScope;
      expect(scope).toBeTruthy();
      expect(scope.id).toBe(root.scopeId);
      expect(scope.rootKind).toBe('WORKFLOW');
      expect(scope.rootId).toBe(root.instanceId);
      expect(scope.rootName).toBe('wfnr1-root');
      expect(scope.status).toBe('ACTIVE');
      expect(scope.controllerId).toBe(fake.controllerId);
      expect(scope.isolationMode).toBe('SUB_WORKER');
      expect(scope.activeSessionCount).toBeGreaterThanOrEqual(1);
      expect(Array.isArray(scope.children)).toBe(true);
      expect(scope.children).toEqual([]);
      expect(Array.isArray(scope.gateways)).toBe(true);
      expect(scope.gateways).toEqual([]);
      expect(Array.isArray(scope.staleBindings)).toBe(true);
      expect(scope.staleBindings).toEqual([]);
      expect(scope.canRelease).toBe(true);
      expect(scope.canRetryRelease).toBe(false);
      expect(scope.resourceUnreleased).toBe(true);
      expect(scope.runtime).toEqual({ cgroupV2: true, dockerProxy: true });
      expect(scope.degradeReason).toBeNull();
      expect(scope.releaseError).toBeNull();
      expect(scope.releasedAt).toBeNull();
      expect(typeof scope.createdAt).toBe('string');
      expect(typeof scope.updatedAt).toBe('string');

      const serialized = JSON.stringify(detail);
      for (const forbidden of ['cgroupPath', 'tmpPath', 'proxySocket']) {
        expect(serialized).not.toContain(forbidden);
      }

      // 探测契约外宿主路径字段：应返回 GraphQL 校验错误且无数据泄露
      for (const forbiddenField of ['cgroupPath', 'tmpPath', 'proxySocket']) {
        const raw = await gqlRaw<{ workflowInstance?: unknown }>(
          `query WfnrProbe($id: ID!) { workflowInstance(id: $id) { resourceScope { ${forbiddenField} } } }`,
          { id: root.instanceId },
          user.token,
        );
        expect(raw.errors?.[0]?.message ?? '').toContain('Cannot query field');
        expect(raw.data?.workflowInstance ?? null).toBeNull();
      }

      // DB 事实源一致性
      const wfDoc = await readWorkflowDoc(root.instanceId);
      const scopeDoc = await readScopeDoc(root.scopeId);
      expect(String(wfDoc?.resourceScopeId)).toBe(root.scopeId);
      expect(String(scopeDoc?._id)).toBe(root.scopeId);
      expect(String(scopeDoc?.rootKind)).toBe('WORKFLOW');
      expect(String(scopeDoc?.rootId)).toBe(root.instanceId);
      expect(String(scopeDoc?.controllerId)).toBe(fake.controllerId);
      expect(String(scopeDoc?.status)).toBe('ACTIVE');
      const db = await getDb();
      expect(
        await db
          .collection('resourcescopes')
          .countDocuments({ rootKind: 'WORKFLOW', rootId: oid(root.instanceId) }),
      ).toBe(1);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFNR2 列表/首页轻量选择集保留 resourceUnreleased 且不装配完整 scope (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('wfnr2');
      const active = await setupTrackedActiveWorkflow(user.token, fake, workspaceId, user.userId, {
        name: 'wfnr2-active',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(active.instanceId, user.userId);

      const releasedFake = await makeFake(user.token, 'wfnr2-rel');
      const releasedWorkspace = await createWorkspace(user.token, releasedFake.controllerId);
      const released = await setupTrackedActiveWorkflow(user.token, releasedFake, releasedWorkspace, user.userId, {
        name: 'wfnr2-released',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(released.instanceId, user.userId);
      await releaseResourceScope(user.token, 'WORKFLOW', released.instanceId);

      const sharedFake = await makeFake(user.token, 'wfnr2-shared');
      const sharedWorkspace = await createWorkspace(user.token, sharedFake.controllerId);
      const shared = await setupTrackedActiveWorkflow(user.token, sharedFake, sharedWorkspace, user.userId, {
        name: 'wfnr2-shared',
        isolationMode: 'SHARED',
      });
      trackWorkflow(shared.instanceId, user.userId);

      const wfDocBefore = snapshotDoc(await readWorkflowDoc(active.instanceId));

      const listOnce = await gql<any>(LIST_QUERY, { first: 50 }, user.token);
      const listItems: any[] = listOnce.workflowInstances.items;
      expect(Array.isArray(listItems)).toBe(true);
      expect(listOnce.workflowInstances.hasNextPage).toBe(false);
      expect(listOnce.workflowInstances.nextCursor).toBeNull();

      for (const item of listItems) {
        expect(item).not.toHaveProperty('resourceScope');
      }

      const activeItem = listItems.find((item) => item.id === active.instanceId);
      expect(activeItem).toBeTruthy();
      expect(activeItem.resourceUnreleased).toBe(true);
      expect(activeItem.resourceScopeRelation).toBe('OWNED');
      expect(activeItem.isolationMode).toBe('SUB_WORKER');
      expect(activeItem.controllerId).toBe(fake.controllerId);
      expect(activeItem.workingDirectoryId).toBe(workspaceId);
      expect(activeItem.configuredWorkflowId ?? null).toBeNull();
      expect(activeItem.name).toBe('wfnr2-active');
      expect(activeItem.archived).toBe(false);
      expect(Array.isArray(activeItem.currentNodeNames)).toBe(true);
      expect(Array.isArray(activeItem.nodes)).toBe(true);
      expect(activeItem.nodes.length).toBeGreaterThanOrEqual(2);
      for (const node of activeItem.nodes) {
        expect(typeof node.id).toBe('string');
        expect(typeof node.type).toBe('string');
        expect(typeof node.status).toBe('string');
      }
      expect(activeItem.workingDirectory?.id).toBe(workspaceId);
      expect(activeItem.controller?.id).toBe(fake.controllerId);
      expect(typeof activeItem.createdAt).toBe('string');
      expect(typeof activeItem.updatedAt).toBe('string');

      const activeDoc = await readWorkflowDoc(active.instanceId);
      expect(String(activeDoc?.controllerId)).toBe(activeItem.controllerId);
      expect(String(activeDoc?.workspaceId)).toBe(activeItem.workingDirectoryId);
      expect(String(activeDoc?.resourceWorkspaceId)).toBe(activeItem.resourceWorkspaceId);
      expect(String(activeDoc?.name)).toBe(activeItem.name);
      expect(Array.isArray(activeDoc?.nodes)).toBe(true);
      expect((activeDoc?.nodes as any[]).length).toBe(activeItem.nodes.length);

      const releasedItem = listItems.find((item) => item.id === released.instanceId);
      expect(releasedItem).toBeTruthy();
      expect(releasedItem.resourceUnreleased).toBe(false);
      expect(releasedItem.resourceScopeRelation).toBe('OWNED');
      expect(releasedItem.isolationMode).toBe('SUB_WORKER');

      const sharedItem = listItems.find((item) => item.id === shared.instanceId);
      expect(sharedItem).toBeTruthy();
      expect(sharedItem.resourceUnreleased).toBe(false);
      expect(sharedItem.resourceScopeRelation).toBeNull();
      expect(sharedItem.isolationMode).toBe('SHARED');

      const homeOnce = await gql<any>(HOME_QUERY, undefined, user.token);
      const homeItems: any[] = homeOnce.homeOverview.workflowInstances;
      expect(Array.isArray(homeItems)).toBe(true);
      for (const item of homeItems) {
        expect(item).not.toHaveProperty('resourceScope');
      }
      const homeActive = homeItems.find((item) => item.id === active.instanceId);
      expect(homeActive).toBeTruthy();
      expect(homeActive.resourceUnreleased).toBe(true);
      expect(homeActive.resourceScopeRelation).toBe('OWNED');
      expect(homeActive.isolationMode).toBe('SUB_WORKER');
      expect(homeActive.controllerId).toBe(fake.controllerId);
      expect(homeActive.workingDirectoryId).toBe(workspaceId);
      expect(homeActive.workingDirectory?.id).toBe(workspaceId);
      expect(homeActive.controller?.id).toBe(fake.controllerId);
      expect(Array.isArray(homeActive.nodes)).toBe(true);
      expect(homeActive.nodes.length).toBe(activeItem.nodes.length);
      for (const node of homeActive.nodes) {
        expect(typeof node.name).toBe('string');
      }
      const homeReleased = homeItems.find((item) => item.id === released.instanceId);
      expect(homeReleased?.resourceUnreleased).toBe(false);
      const homeShared = homeItems.find((item) => item.id === shared.instanceId);
      expect(homeShared?.resourceScopeRelation).toBeNull();
      expect(homeShared?.isolationMode).toBe('SHARED');
      expect(homeShared?.resourceUnreleased).toBe(false);

      // 连续只读查询结果一致
      const listTwice = await gql<any>(LIST_QUERY, { first: 50 }, user.token);
      const homeTwice = await gql<any>(HOME_QUERY, undefined, user.token);
      expect(listTwice).toEqual(listOnce);
      expect(homeTwice).toEqual(homeOnce);

      // 分页连接形状与游标连续性
      const page1 = await gql<any>(LIST_QUERY, { first: 2 }, user.token);
      expect(page1.workflowInstances.items).toHaveLength(2);
      expect(page1.workflowInstances.hasNextPage).toBe(true);
      expect(typeof page1.workflowInstances.nextCursor).toBe('string');
      const page2 = await gql<any>(
        LIST_QUERY,
        { first: 2, after: page1.workflowInstances.nextCursor },
        user.token,
      );
      expect(page2.workflowInstances.items).toHaveLength(1);
      expect(page2.workflowInstances.hasNextPage).toBe(false);
      expect(page2.workflowInstances.nextCursor).toBeNull();
      const ids = [
        ...page1.workflowInstances.items.map((item: any) => item.id),
        ...page2.workflowInstances.items.map((item: any) => item.id),
      ];
      expect(new Set(ids).size).toBe(3);

      // 只读查询不改写 DB 关键字段（updatedAt 等）
      expect(snapshotDoc(await readWorkflowDoc(active.instanceId))).toBe(wfDocBefore);
    },
    120_000,
  );

  it(
    'API-WFNR8 GraphQL 契约守卫（introspection + 前端选择集 + mutation schema 校验）',
    async () => {
      const resourceScopeType = await gql<{ __type: { fields: Array<{ name: string }> } }>(
        `query WfnrType { __type(name: "ResourceScope") { fields { name } } }`,
      );
      const RESOURCE_SCOPE_FIELDS = [
        'id',
        'rootKind',
        'rootId',
        'rootName',
        'controllerId',
        'isolationMode',
        'status',
        'degradeReason',
        'releaseError',
        'activeSessionCount',
        'children',
        'gateways',
        'staleBindings',
        'canRelease',
        'canRetryRelease',
        'resourceUnreleased',
        'runtime',
        'releasedAt',
        'createdAt',
        'updatedAt',
      ];
      const actualScopeFields = resourceScopeType.__type.fields.map((f) => f.name).sort();
      expect(actualScopeFields).toEqual([...RESOURCE_SCOPE_FIELDS].sort());
      for (const forbidden of ['cgroupPath', 'tmpPath', 'proxySocket', 'releaseReason']) {
        expect(actualScopeFields).not.toContain(forbidden);
      }

      const workflowType = await gql<{ __type: { fields: Array<{ name: string }> } }>(
        `query WfnrType { __type(name: "WorkflowInstance") { fields { name } } }`,
      );
      const workflowFields = workflowType.__type.fields.map((f) => f.name);
      for (const required of [
        'resourceScope',
        'resourceScopeRelation',
        'isolationMode',
        'resourceUnreleased',
      ]) {
        expect(workflowFields).toContain(required);
      }
      for (const forbidden of ['cgroupPath', 'tmpPath', 'proxySocket', 'releaseReason']) {
        expect(workflowFields).not.toContain(forbidden);
      }

      const mutationType = await gql<{ __type: { fields: Array<{ name: string }> } }>(
        `query WfnrType { __type(name: "Mutation") { fields { name } } }`,
      );
      const mutationFields = mutationType.__type.fields.map((f) => f.name);
      expect(mutationFields).toContain('releaseResourceScope');
      expect(mutationFields).toContain('retryReleaseResourceScope');

      const statusType = await gql<{ __type: { enumValues: Array<{ name: string }> } }>(
        `query WfnrType { __type(name: "ResourceScopeStatus") { enumValues { name } } }`,
      );
      const actualStatuses = statusType.__type.enumValues.map((v) => v.name).sort();
      expect(actualStatuses).toEqual(
        ['NONE', 'PROVISIONING', 'ACTIVE', 'DEGRADED', 'RELEASING', 'RELEASED', 'RELEASE_FAILED'].sort(),
      );

      // 前端实际 operation 选择集经 schema 校验可执行，不出现 Cannot query field
      const user = await createUser();
      const missingId = oid().toString();
      const detailResult = await gql<any>(
        `query WfnrDetail($id: ID!) {
          workflowInstance(id: $id) {
            id
            resourceScope {
              id rootKind rootId rootName controllerId isolationMode status
              degradeReason releaseError activeSessionCount
              children { kind id name }
              gateways { id controllerId name port status createdAt endpoint resourceScopeId }
              staleBindings { controllerId controllerName status error recordedAt }
              canRelease canRetryRelease resourceUnreleased
              runtime { cgroupV2 dockerProxy }
              releasedAt createdAt updatedAt
            }
            resourceScopeRelation isolationMode resourceUnreleased
          }
        }`,
        { id: missingId },
        user.token,
      );
      expect(detailResult.workflowInstance).toBeNull();

      const listResult = await gql<any>(LIST_QUERY, { first: 10 }, user.token);
      expect(Array.isArray(listResult.workflowInstances.items)).toBe(true);
      expect(typeof listResult.workflowInstances.hasNextPage).toBe('boolean');
      const homeResult = await gql<any>(HOME_QUERY, undefined, user.token);
      expect(Array.isArray(homeResult.homeOverview.workflowInstances)).toBe(true);

      // 合法不存在的 rootId：应返回业务 NOT_FOUND 而非 GraphQL schema 错误
      const releaseErr = await gqlError(
        RELEASE_MUTATION,
        { k: 'WORKFLOW', id: missingId },
        user.token,
      );
      expect(releaseErr.code).toBe('NOT_FOUND');
      const retryErr = await gqlError(
        RETRY_MUTATION,
        { k: 'WORKFLOW', id: missingId },
        user.token,
      );
      expect(retryErr.code).toBe('NOT_FOUND');

      const probe = await gqlRaw(
        `query WfnrProbe($id: ID!) { workflowInstance(id: $id) { resourceScope { cgroupPath } } }`,
        { id: missingId },
        user.token,
      );
      expect(probe.errors?.[0]?.message ?? '').toContain('Cannot query field');
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFNR8 只读重复查询无数据库副作用 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('wfnr8');
      const root = await setupTrackedActiveWorkflow(user.token, fake, workspaceId, user.userId, {
        name: 'wfnr8-root',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(root.instanceId, user.userId);

      const db = await getDb();
      const wfBefore = snapshotDoc(await readWorkflowDoc(root.instanceId));
      const scopeBefore = snapshotDoc(await readScopeDoc(root.scopeId));
      const countsBefore = {
        workflows: await db
          .collection('workflowinstances')
          .countDocuments({ userId: oid(user.userId) }),
        scopes: await db
          .collection('resourcescopes')
          .countDocuments({ userId: oid(user.userId) }),
        sessions: await db.collection('sessions').countDocuments({ userId: oid(user.userId) }),
        gateways: await db.collection('gateways').countDocuments({ userId: oid(user.userId) }),
      };

      const detailSnapshots: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const detail = await queryWorkflowInstance(user.token, root.instanceId);
        expect(detail.resourceScope?.id).toBe(root.scopeId);
        expect(detail.resourceScope?.status).toBe('ACTIVE');
        detailSnapshots.push(snapshotDoc(detail));
      }
      expect(detailSnapshots[1]).toBe(detailSnapshots[0]);
      expect(detailSnapshots[2]).toBe(detailSnapshots[0]);

      for (let i = 0; i < 2; i += 1) {
        const list = await gql<any>(LIST_QUERY, { first: 50 }, user.token);
        expect(
          list.workflowInstances.items.some((item: any) => item.id === root.instanceId),
        ).toBe(true);
        const home = await gql<any>(HOME_QUERY, undefined, user.token);
        expect(
          home.homeOverview.workflowInstances.some((item: any) => item.id === root.instanceId),
        ).toBe(true);
      }

      expect(snapshotDoc(await readWorkflowDoc(root.instanceId))).toBe(wfBefore);
      expect(snapshotDoc(await readScopeDoc(root.scopeId))).toBe(scopeBefore);
      expect(
        await db.collection('workflowinstances').countDocuments({ userId: oid(user.userId) }),
      ).toBe(countsBefore.workflows);
      expect(
        await db.collection('resourcescopes').countDocuments({ userId: oid(user.userId) }),
      ).toBe(countsBefore.scopes);
      expect(
        await db.collection('sessions').countDocuments({ userId: oid(user.userId) }),
      ).toBe(countsBefore.sessions);
      expect(
        await db.collection('gateways').countDocuments({ userId: oid(user.userId) }),
      ).toBe(countsBefore.gateways);
      expect(fake.scopeReleaseEvents).toHaveLength(0);
    },
    90_000,
  );
});

describe('WFNR 释放/重试、归档与继承/共享边界（API-WFNR3~6）', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WFNR3 释放/重试状态收敛与失败/旧绑定字段可读 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('wfnr3');

      // ① 成功路径
      const successRoot = await setupTrackedActiveWorkflow(user.token, fake, workspaceId, user.userId, {
        name: 'wfnr3-success',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(successRoot.instanceId, user.userId);
      expect(releaseEventsFor(fake, successRoot.scopeId)).toHaveLength(0);

      const released = await releaseResourceScope(user.token, 'WORKFLOW', successRoot.instanceId);
      expect(released.id).toBe(successRoot.scopeId);
      expect(released.status).toBe('RELEASED');
      expect(released.canRelease).toBe(false);
      expect(released.canRetryRelease).toBe(false);
      expect(released.resourceUnreleased).toBe(false);
      expect(released.releaseError).toBeNull();
      expect(released.releasedAt).toBeTruthy();

      const successDetail = await queryWorkflowInstance(user.token, successRoot.instanceId);
      expect(successDetail.resourceUnreleased).toBe(false);
      expect(successDetail.resourceScope?.status).toBe('RELEASED');
      expect(successDetail.resourceScope?.canRelease).toBe(false);
      expect(successDetail.resourceScope?.canRetryRelease).toBe(false);

      const successEvents = releaseEventsFor(fake, successRoot.scopeId);
      expect(successEvents).toHaveLength(1);
      expect(successEvents[0].payload.scopeId).toBe(successRoot.scopeId);
      expect(successEvents[0].payload.requestId).toBeTruthy();
      expect(String(successEvents[0].payload.controllerId)).toBe(fake.controllerId);
      const successDoc = await readScopeDoc(successRoot.scopeId);
      expect(successDoc?.status).toBe('RELEASED');
      expect(successDoc?.releaseReason).toBe('MANUAL');
      expect(successDoc?.releasedAt).toBeTruthy();

      // ② 失败 → 重试路径（独立 fake/workspace，避免占用同一控制器并发槽位）
      const failFake = await makeFake(user.token, 'wfnr3-fail');
      const failWorkspace = await createWorkspace(user.token, failFake.controllerId);
      const failRoot = await setupTrackedActiveWorkflow(user.token, failFake, failWorkspace, user.userId, {
        name: 'wfnr3-fail',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(failRoot.instanceId, user.userId);
      failFake.flags.failRelease = true;
      failFake.flags.failReleaseError = 'SCOPE_RELEASE_FAILED';

      const failed = await releaseResourceScope(user.token, 'WORKFLOW', failRoot.instanceId);
      expect(failed.status).toBe('RELEASE_FAILED');
      expect(String(failed.releaseError ?? '')).toContain('SCOPE_RELEASE_FAILED');
      expect(failed.canRelease).toBe(false);
      expect(failed.canRetryRelease).toBe(true);
      expect(failed.resourceUnreleased).toBe(true);
      const failedDetail = await queryWorkflowInstance(user.token, failRoot.instanceId);
      expect(failedDetail.resourceUnreleased).toBe(true);
      expect(failedDetail.resourceScope?.status).toBe('RELEASE_FAILED');
      expect(failedDetail.resourceScope?.canRetryRelease).toBe(true);
      const failedDoc = await readScopeDoc(failRoot.scopeId);
      expect(Number(failedDoc?.releaseAttempts)).toBeGreaterThanOrEqual(1);

      failFake.flags.failRelease = false;
      const retried = await retryReleaseResourceScope(user.token, 'WORKFLOW', failRoot.instanceId);
      expect(retried.status).toBe('RELEASED');
      expect(retried.releaseError).toBeNull();
      expect(retried.canRelease).toBe(false);
      expect(retried.canRetryRelease).toBe(false);
      expect(retried.resourceUnreleased).toBe(false);
      expect(releaseEventsFor(failFake, failRoot.scopeId)).toHaveLength(2);
      const retriedDetail = await queryWorkflowInstance(user.token, failRoot.instanceId);
      expect(retriedDetail.resourceUnreleased).toBe(false);
      expect(retriedDetail.resourceScope?.status).toBe('RELEASED');

      // ③ 旧控制器残留字段可读（直写模拟旧绑定字段语义）
      const staleFake = await makeFake(user.token, 'wfnr3-stale');
      const staleWorkspace = await createWorkspace(user.token, staleFake.controllerId);
      const staleRoot = await setupTrackedActiveWorkflow(user.token, staleFake, staleWorkspace, user.userId, {
        name: 'wfnr3-stale',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(staleRoot.instanceId, user.userId);
      const oldFake = await makeFake(user.token, 'wfnr3-old');
      const missingControllerId = oid().toString();
      await seedStaleBinding(staleRoot.scopeId, {
        controllerId: oldFake.controllerId,
        generation: 0,
        status: 'RELEASE_FAILED',
        error: 'offline',
        recordedAt: '2026-01-01T00:00:01.000Z',
      });
      await seedStaleBinding(staleRoot.scopeId, {
        controllerId: missingControllerId,
        generation: 1,
        status: 'RELEASED',
        error: null,
        recordedAt: '2026-01-01T00:00:02.000Z',
      });

      const staleDetail = await queryWorkflowInstance(user.token, staleRoot.instanceId);
      const staleBindings = staleDetail.resourceScope?.staleBindings ?? [];
      expect(staleBindings).toHaveLength(2);
      expect(staleBindings[0]).toMatchObject({
        controllerId: oldFake.controllerId,
        status: 'RELEASE_FAILED',
        error: 'offline',
      });
      expect(staleBindings[0].controllerName).toBeTruthy();
      expect(staleBindings[1]).toMatchObject({
        controllerId: missingControllerId,
        status: 'RELEASED',
        error: null,
      });
      expect(staleBindings[1].controllerName).toBeNull();
      expect(staleDetail.resourceScope?.canRelease).toBe(true);
      expect(staleDetail.resourceScope?.canRetryRelease).toBe(true);
      expect(staleDetail.resourceScope?.resourceUnreleased).toBe(true);

      const staleRetried = await retryReleaseResourceScope(
        user.token,
        'WORKFLOW',
        staleRoot.instanceId,
      );
      expect(staleRetried.status).toBe('ACTIVE');
      expect(staleRetried.staleBindings.every((b: any) => b.status === 'RELEASED')).toBe(true);
      expect(staleRetried.staleBindings.every((b: any) => b.error == null)).toBe(true);
      expect(staleRetried.canRetryRelease).toBe(false);
      expect(staleRetried.resourceUnreleased).toBe(true);
      expect(releaseEventsFor(oldFake, staleRoot.scopeId)).toHaveLength(1);

      // ④ 已 RELEASED 根重复 release 幂等；retry 返回 INVALID_STATE 且零副作用
      const eventsBeforeRepeat = releaseEventsFor(fake, successRoot.scopeId).length;
      const docBeforeRepeat = snapshotDoc(await readScopeDoc(successRoot.scopeId));

      const releasedAgain = await releaseResourceScope(
        user.token,
        'WORKFLOW',
        successRoot.instanceId,
      );
      expect(releasedAgain.id).toBe(successRoot.scopeId);
      expect(releasedAgain.status).toBe('RELEASED');
      expect(releasedAgain.canRelease).toBe(false);
      expect(releasedAgain.canRetryRelease).toBe(false);
      expect(releasedAgain.resourceUnreleased).toBe(false);
      expect(releaseEventsFor(fake, successRoot.scopeId)).toHaveLength(eventsBeforeRepeat);

      const retryReleased = await gqlError(
        RETRY_MUTATION,
        { k: 'WORKFLOW', id: successRoot.instanceId },
        user.token,
      );
      expect(retryReleased.code).toBe('INVALID_STATE');
      expect(releaseEventsFor(fake, successRoot.scopeId)).toHaveLength(eventsBeforeRepeat);
      expect(snapshotDoc(await readScopeDoc(successRoot.scopeId))).toBe(docBeforeRepeat);
    },
    150_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFNR4 归档不自动释放且已归档根实例仍可查看/释放/重试 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('wfnr4');

      const root = await setupTrackedActiveWorkflow(user.token, fake, workspaceId, user.userId, {
        name: 'wfnr4-active',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(root.instanceId, user.userId);
      expect(releaseEventsFor(fake, root.scopeId)).toHaveLength(0);

      expect(await archiveWorkflowInstance(user.token, root.instanceId, true)).toBe(true);
      const archivedDoc = await readWorkflowDoc(root.instanceId);
      expect(archivedDoc?.archivedAt).toBeTruthy();
      const archivedDetail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(archivedDetail.archived).toBe(true);
      expect(archivedDetail.resourceUnreleased).toBe(true);
      expect(archivedDetail.resourceScope?.status).toBe('ACTIVE');
      expect(releaseEventsFor(fake, root.scopeId)).toHaveLength(0);

      const released = await releaseResourceScope(user.token, 'WORKFLOW', root.instanceId);
      expect(released.status).toBe('RELEASED');
      expect(released.resourceUnreleased).toBe(false);
      expect(released.releasedAt).toBeTruthy();
      const releasedDetail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(releasedDetail.archived).toBe(true);
      expect(releasedDetail.resourceScope?.status).toBe('RELEASED');
      expect(releasedDetail.resourceUnreleased).toBe(false);
      expect(releaseEventsFor(fake, root.scopeId)).toHaveLength(1);

      const failRoot = await setupTrackedActiveWorkflow(user.token, fake, workspaceId, user.userId, {
        name: 'wfnr4-failed-archived',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(failRoot.instanceId, user.userId);
      fake.flags.failRelease = true;
      fake.flags.failReleaseError = 'SCOPE_RELEASE_FAILED';
      const failed = await releaseResourceScope(user.token, 'WORKFLOW', failRoot.instanceId);
      expect(failed.status).toBe('RELEASE_FAILED');
      expect(String(failed.releaseError ?? '')).not.toBe('');

      expect(await archiveWorkflowInstance(user.token, failRoot.instanceId, true)).toBe(true);
      expect((await readWorkflowDoc(failRoot.instanceId))?.archivedAt).toBeTruthy();
      const failedArchivedDetail = await queryWorkflowInstance(user.token, failRoot.instanceId);
      expect(failedArchivedDetail.archived).toBe(true);
      expect(failedArchivedDetail.resourceUnreleased).toBe(true);
      expect(failedArchivedDetail.resourceScope?.status).toBe('RELEASE_FAILED');
      expect(String(failedArchivedDetail.resourceScope?.releaseError ?? '')).not.toBe('');
      expect(failedArchivedDetail.resourceScope?.canRetryRelease).toBe(true);

      fake.flags.failRelease = false;
      const retried = await retryReleaseResourceScope(user.token, 'WORKFLOW', failRoot.instanceId);
      expect(retried.status).toBe('RELEASED');
      expect(retried.resourceUnreleased).toBe(false);
      const finalDetail = await queryWorkflowInstance(user.token, failRoot.instanceId);
      expect(finalDetail.archived).toBe(true);
      expect(finalDetail.resourceScope?.status).toBe('RELEASED');
      expect(finalDetail.resourceUnreleased).toBe(false);
      expect(releaseEventsFor(fake, failRoot.scopeId)).toHaveLength(2);
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFNR5 继承子流程仅继承不可独立释放且 resourceUnreleased=false (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('wfnr5');
      const root = await setupTrackedActiveWorkflow(user.token, fake, workspaceId, user.userId, {
        name: 'wfnr5-root',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(root.instanceId, user.userId);

      const derived = await callAdminTool(
        fake,
        root.aiSessionToken,
        root.aiSessionId,
        'instantiateWorkflowFromContent',
        {
          controllerId: fake.controllerId,
          workspaceId,
          name: 'wfnr5-child',
          nodes: simpleWorkflowNodes(),
        },
      );
      expect(derived.isError, JSON.stringify(derived.data)).toBe(false);
      const childId = String(derived.data.id);
      trackWorkflow(childId, user.userId);

      const child = await queryWorkflowInstance(user.token, childId);
      expect(child).toBeTruthy();
      expect(child.resourceScopeRelation).toBe('INHERITED');
      expect(child.isolationMode).toBe('SUB_WORKER');
      expect(child.resourceUnreleased).toBe(false);
      expect(child.resourceScope?.id).toBe(root.scopeId);
      expect(child.resourceScope?.rootId).toBe(root.instanceId);
      expect(child.resourceScope?.rootKind).toBe('WORKFLOW');
      expect(child.resourceScope?.status).toBe('ACTIVE');

      const childDoc = await readWorkflowDoc(childId);
      expect(String(childDoc?.resourceScopeId)).toBe(root.scopeId);
      expect(await countScopesForRoot(childId)).toBe(0);
      expect(await readScopeByRoot('WORKFLOW', childId)).toBeNull();
      expect(await countScopesForRoot(root.instanceId)).toBe(1);

      const rootDetail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(rootDetail.resourceUnreleased).toBe(true);
      expect(rootDetail.resourceScope?.status).toBe('ACTIVE');

      const scopeBefore = snapshotDoc(await readScopeDoc(root.scopeId));
      const childDocBefore = snapshotDoc(await readWorkflowDoc(childId));
      const releaseEventsBefore = fake.scopeReleaseEvents.length;

      const releaseErr = await gqlError(
        RELEASE_MUTATION,
        { k: 'WORKFLOW', id: childId },
        user.token,
      );
      expect(releaseErr.code).toBe('RESOURCE_SCOPE_NOT_ROOT');
      const retryErr = await gqlError(RETRY_MUTATION, { k: 'WORKFLOW', id: childId }, user.token);
      expect(retryErr.code).toBe('RESOURCE_SCOPE_NOT_ROOT');

      expect(fake.scopeReleaseEvents).toHaveLength(releaseEventsBefore);
      expect(snapshotDoc(await readScopeDoc(root.scopeId))).toBe(scopeBefore);
      expect(snapshotDoc(await readWorkflowDoc(childId))).toBe(childDocBefore);
      expect(await countScopesForRoot(childId)).toBe(0);
      expect(await countScopesForRoot(root.instanceId)).toBe(1);
      expect((await readScopeDoc(root.scopeId))?.status).toBe('ACTIVE');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFNR6 普通共享模式/历史无作用域不创建 scope 且无降级误报 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('wfnr6');
      const shared = await setupTrackedActiveWorkflow(user.token, fake, workspaceId, user.userId, {
        name: 'wfnr6-shared',
        isolationMode: 'SHARED',
      });
      trackWorkflow(shared.instanceId, user.userId);

      const sharedDetail = await queryWorkflowInstance(user.token, shared.instanceId);
      expect(sharedDetail).toBeTruthy();
      expect(sharedDetail.isolationMode).toBe('SHARED');
      expect(sharedDetail.resourceScopeRelation).toBeNull();
      expect(sharedDetail.resourceScope).toBeNull();
      expect(sharedDetail.resourceUnreleased).toBe(false);
      const sharedDoc = await readWorkflowDoc(shared.instanceId);
      expect(sharedDoc?.resourceScopeId ?? null).toBeNull();
      expect(await countScopesForRoot(shared.instanceId)).toBe(0);
      expect(await readScopeByRoot('WORKFLOW', shared.instanceId)).toBeNull();
      expect(fake.scopeEvents).toHaveLength(0);

      const releaseEventsBefore = fake.scopeReleaseEvents.length;
      const sharedReleaseErr = await gqlError(
        RELEASE_MUTATION,
        { k: 'WORKFLOW', id: shared.instanceId },
        user.token,
      );
      expect(sharedReleaseErr.code).toBe('RESOURCE_SCOPE_NOT_ROOT');
      const sharedRetryErr = await gqlError(
        RETRY_MUTATION,
        { k: 'WORKFLOW', id: shared.instanceId },
        user.token,
      );
      expect(sharedRetryErr.code).toBe('RESOURCE_SCOPE_NOT_ROOT');
      expect(fake.scopeReleaseEvents).toHaveLength(releaseEventsBefore);
      expect(await countScopesForRoot(shared.instanceId)).toBe(0);
      expect(await readScopeByRoot('WORKFLOW', shared.instanceId)).toBeNull();

      const db = await getDb();
      const globalWsId = await personalGlobalWorkspaceId(db, user.userId);
      const legacyId = await seedLegacyWorkflow({
        userId: user.userId,
        tenantId: user.tenantId,
        controllerId: fake.controllerId,
        workspaceId,
        resourceWorkspaceId: globalWsId,
        name: 'wfnr6-legacy',
      });
      trackWorkflow(legacyId, user.userId);

      const legacyDetail = await queryWorkflowInstance(user.token, legacyId);
      expect(legacyDetail).toBeTruthy();
      expect(legacyDetail.resourceScope).toBeNull();
      expect(legacyDetail.resourceScopeRelation).toBeNull();
      expect(legacyDetail.isolationMode).toBeNull();
      expect(legacyDetail.resourceUnreleased).toBe(false);
      expect(await countScopesForRoot(legacyId)).toBe(0);
      expect(await readScopeByRoot('WORKFLOW', legacyId)).toBeNull();

      const legacyReleaseErr = await gqlError(
        RELEASE_MUTATION,
        { k: 'WORKFLOW', id: legacyId },
        user.token,
      );
      expect(legacyReleaseErr.code).toBe('RESOURCE_SCOPE_NOT_ROOT');
      const legacyRetryErr = await gqlError(
        RETRY_MUTATION,
        { k: 'WORKFLOW', id: legacyId },
        user.token,
      );
      expect(legacyRetryErr.code).toBe('RESOURCE_SCOPE_NOT_ROOT');
      expect(fake.scopeReleaseEvents).toHaveLength(releaseEventsBefore);
      expect(await countScopesForRoot(legacyId)).toBe(0);

      const list = await gql<any>(LIST_QUERY, { first: 50 }, user.token);
      const listItems: any[] = list.workflowInstances.items;
      const sharedItem = listItems.find((item) => item.id === shared.instanceId);
      expect(sharedItem).toMatchObject({
        resourceScopeRelation: null,
        isolationMode: 'SHARED',
        resourceUnreleased: false,
      });
      const legacyItem = listItems.find((item) => item.id === legacyId);
      expect(legacyItem).toMatchObject({
        resourceScopeRelation: null,
        isolationMode: null,
        resourceUnreleased: false,
      });
      for (const item of [sharedItem, legacyItem]) {
        expect(item).not.toHaveProperty('resourceScope');
      }
      expect(fake.scopeReleaseEvents).toHaveLength(releaseEventsBefore);
      expect(fake.scopeEvents.filter((ev) => ev.type === 'scope:init')).toHaveLength(0);
    },
    120_000,
  );
});

describe('WFNR 鉴权、多租户与只读零副作用（API-WFNR7）', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WFNR7 未登录/越权/只读工作区释放与重试零副作用 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId } = await base('wfnr7');
      const root = await setupTrackedActiveWorkflow(user.token, fake, workspaceId, user.userId, {
        name: 'wfnr7-root',
        isolationMode: 'SUB_WORKER',
      });
      trackWorkflow(root.instanceId, user.userId);

      const userB = await createUser();
      const team = await createTeamWorkspaceFixture(user.token, user.username, 'developer');
      const roRootId = await seedWorkflowRoot({
        userId: user.userId,
        tenantId: team.tenantId,
        controllerId: fake.controllerId,
        workspaceId,
        resourceWorkspaceId: team.globalWorkspaceId,
        name: 'wfnr7-ro-root',
        resourceScopeRelation: 'OWNED',
        isolationMode: 'SUB_WORKER',
      });
      const roScopeId = await seedResourceScope({
        userId: user.userId,
        tenantId: team.tenantId,
        resourceWorkspaceId: team.globalWorkspaceId,
        rootKind: 'WORKFLOW',
        rootId: roRootId,
        controllerId: fake.controllerId,
        status: 'ACTIVE',
        runtime: { cgroupV2: true, dockerProxy: true, boundAt: new Date() },
      });
      await setWorkflowFields(roRootId, { resourceScopeId: oid(roScopeId) });
      trackReadOnlySeed({
        rootId: roRootId,
        scopeId: roScopeId,
        tenantId: team.tenantId,
        resourceWorkspaceId: team.globalWorkspaceId,
        userId: user.userId,
      });

      const db = await getDb();
      const countsBefore = {
        workflows: await db.collection('workflowinstances').countDocuments({}),
        scopes: await db.collection('resourcescopes').countDocuments({}),
        sessions: await db.collection('sessions').countDocuments({}),
        gateways: await db.collection('gateways').countDocuments({}),
      };
      const eventsBefore = fake.scopeEvents.length;
      const releaseEventsBefore = fake.scopeReleaseEvents.length;
      const rootScopeBefore = snapshotDoc(await readScopeDoc(root.scopeId));
      const roScopeBefore = snapshotDoc(await readScopeDoc(roScopeId));
      const roRootBefore = snapshotDoc(await readWorkflowDoc(roRootId));

      // ① 未登录请求一律拒绝
      const noAuthDetail = await gqlError(
        `query WfnrDetail($id: ID!) { workflowInstance(id: $id) { id resourceUnreleased } }`,
        { id: root.instanceId },
        undefined,
      );
      expect(noAuthDetail.message).toBe('Not authenticated');
      const noAuthList = await gqlError(
        `query WfnrList { workflowInstances(first: 10) { items { id } nextCursor hasNextPage } }`,
        undefined,
        undefined,
      );
      expect(noAuthList.message).toBe('Not authenticated');
      const noAuthHome = await gqlError(
        `query WfnrHome { homeOverview { workflowInstances { id } } }`,
        undefined,
        undefined,
      );
      expect(noAuthHome.message).toBe('Not authenticated');
      const noAuthRelease = await gqlError(
        RELEASE_MUTATION,
        { k: 'WORKFLOW', id: root.instanceId },
        undefined,
      );
      expect(noAuthRelease.message).toBe('Not authenticated');
      const noAuthRetry = await gqlError(
        RETRY_MUTATION,
        { k: 'WORKFLOW', id: root.instanceId },
        undefined,
      );
      expect(noAuthRetry.message).toBe('Not authenticated');

      // ② 用户 B 不可见/不可释放/不可重试 A 的实例
      expect(await queryWorkflowInstance(userB.token, root.instanceId)).toBeNull();
      const bList = await gql<any>(LIST_QUERY, { first: 50 }, userB.token);
      expect(
        bList.workflowInstances.items.some((item: any) => item.id === root.instanceId),
      ).toBe(false);
      const bHome = await gql<any>(HOME_QUERY, undefined, userB.token);
      expect(
        bHome.homeOverview.workflowInstances.some((item: any) => item.id === root.instanceId),
      ).toBe(false);
      const bRelease = await gqlError(
        RELEASE_MUTATION,
        { k: 'WORKFLOW', id: root.instanceId },
        userB.token,
      );
      expect(bRelease.code).toBe('NOT_FOUND');
      const bRetry = await gqlError(
        RETRY_MUTATION,
        { k: 'WORKFLOW', id: root.instanceId },
        userB.token,
      );
      expect(bRetry.code).toBe('NOT_FOUND');

      // ④ 全局只读工作区写操作被既有错误拒绝
      const headers = { 'x-workspace-id': team.globalWorkspaceId };
      const roRelease = await gqlError(
        RELEASE_MUTATION,
        { k: 'WORKFLOW', id: roRootId },
        user.token,
        headers,
      );
      expect(roRelease.message).toContain('global workspace is read-only');
      const roRetry = await gqlError(
        RETRY_MUTATION,
        { k: 'WORKFLOW', id: roRootId },
        user.token,
        headers,
      );
      expect(roRetry.message).toContain('global workspace is read-only');

      // ③ 复核 A 的实例/作用域保持原样
      const aDetail = await queryWorkflowInstance(user.token, root.instanceId);
      expect(aDetail?.resourceScope?.status).toBe('ACTIVE');
      expect(aDetail?.resourceUnreleased).toBe(true);
      const serialized = JSON.stringify(aDetail);
      for (const forbidden of ['cgroupPath', 'tmpPath', 'proxySocket', 'stack']) {
        expect(serialized).not.toContain(forbidden);
      }

      // ⑤ 无事件、无文档写入/删除、无状态变化
      expect(fake.scopeEvents).toHaveLength(eventsBefore);
      expect(fake.scopeReleaseEvents).toHaveLength(releaseEventsBefore);
      expect(snapshotDoc(await readScopeDoc(root.scopeId))).toBe(rootScopeBefore);
      expect(snapshotDoc(await readScopeDoc(roScopeId))).toBe(roScopeBefore);
      expect(snapshotDoc(await readWorkflowDoc(roRootId))).toBe(roRootBefore);
      expect(await db.collection('workflowinstances').countDocuments({})).toBe(
        countsBefore.workflows,
      );
      expect(await db.collection('resourcescopes').countDocuments({})).toBe(countsBefore.scopes);
      expect(await db.collection('sessions').countDocuments({})).toBe(countsBefore.sessions);
      expect(await db.collection('gateways').countDocuments({})).toBe(countsBefore.gateways);
    },
    150_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WFNR7 清理验证 只读工作区 seed 夹具清理后无残留 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'wfnr7-clean');
      const workspaceId = await createWorkspace(user.token, fake.controllerId);
      const team = await createTeamWorkspaceFixture(user.token, user.username, 'developer');
      const roRootId = await seedWorkflowRoot({
        userId: user.userId,
        tenantId: team.tenantId,
        controllerId: fake.controllerId,
        workspaceId,
        resourceWorkspaceId: team.globalWorkspaceId,
        name: 'wfnr7-clean-root',
        resourceScopeRelation: 'OWNED',
        isolationMode: 'SUB_WORKER',
      });
      const roScopeId = await seedResourceScope({
        userId: user.userId,
        tenantId: team.tenantId,
        resourceWorkspaceId: team.globalWorkspaceId,
        rootKind: 'WORKFLOW',
        rootId: roRootId,
        controllerId: fake.controllerId,
        status: 'ACTIVE',
        runtime: { cgroupV2: true, dockerProxy: true, boundAt: new Date() },
      });
      await setWorkflowFields(roRootId, { resourceScopeId: oid(roScopeId) });
      trackReadOnlySeed({
        rootId: roRootId,
        scopeId: roScopeId,
        tenantId: team.tenantId,
        resourceWorkspaceId: team.globalWorkspaceId,
        userId: user.userId,
      });

      const db = await getDb();
      const wfTriple = {
        _id: oid(roRootId),
        tenantId: oid(team.tenantId),
        resourceWorkspaceId: oid(team.globalWorkspaceId),
      };
      const scopeTriple = {
        _id: oid(roScopeId),
        tenantId: oid(team.tenantId),
        resourceWorkspaceId: oid(team.globalWorkspaceId),
      };
      expect(
        await db.collection('workflowinstances').countDocuments({ ...wfTriple, deletedAt: null }),
      ).toBe(1);
      expect(
        await db.collection('resourcescopes').countDocuments({ ...scopeTriple, status: 'ACTIVE' }),
      ).toBe(1);

      await cleanupTrackedFixtures();

      expect(await db.collection('workflowinstances').countDocuments(wfTriple)).toBe(0);
      expect(
        await db.collection('workflowinstances').countDocuments({ ...wfTriple, deletedAt: null }),
      ).toBe(0);
      expect(await db.collection('resourcescopes').countDocuments(scopeTriple)).toBe(0);
      expect(
        await db
          .collection('resourcescopes')
          .countDocuments({ rootKind: 'WORKFLOW', rootId: oid(roRootId), status: 'ACTIVE' }),
      ).toBe(0);
    },
    60_000,
  );
});
