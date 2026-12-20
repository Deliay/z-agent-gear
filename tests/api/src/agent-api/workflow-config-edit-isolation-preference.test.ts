import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import {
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
  createWorkflowTemplate,
  configureWorkflow,
  configureRepoWorkflow,
  updateConfiguredWorkflow,
  deleteConfiguredWorkflow,
  queryConfiguredWorkflow,
  queryConfiguredWorkflows,
  homeConfiguredWorkflows,
  configuredWorkflowInputNodes,
  repoWorkflowNodes,
  insertLegacyConfiguredWorkflow,
  attachWorkflowTemplateScanCounter,
  setFakeCapabilities,
  refreshAcpCapabilities,
  readConfiguredWorkflowDoc,
  instantiateWorkflow,
  queryWorkflowInstance,
  setupActiveWorkflow,
  callAdminTool,
  waitFor,
  sleep,
  gql,
  gqlRaw,
  gqlError,
  getDb,
  oid,
  readScopeByRoot,
  countScopesForRoot,
  readWorkflowDoc,
  readControllerDoc,
  createPat,
  futureIso,
  McpTestClient,
  personalWorkspaceId,
  type FakeController,
} from './workflow-config-edit-isolation-preference-support.js';

assertRequiredEnv();

const activeFakes: FakeController[] = [];
let tagSeq = 0;

async function makeFake(
  token: string,
  tag?: string,
  opts?: Parameters<typeof registerFakeController>[2],
): Promise<FakeController> {
  const fake = await registerFakeController(token, tag ?? `wcip${++tagSeq}`, opts);
  activeFakes.push(fake);
  return fake;
}

beforeAll(async () => {
  assertRequiredEnv();
  if (HAS_MONGO) await connectMongoIfNeeded();
}, 30_000);

afterAll(async () => {
  await closeMongo();
  await closeRedis();
});

afterEach(() => {
  for (const fake of activeFakes.splice(0)) {
    try {
      fake.disconnect();
    } catch {
      // ignore
    }
  }
});

const SUPPORTED_CAPABILITIES = {
  supported: true,
  cgroupV2: true,
  dockerProxy: true,
  platform: 'linux',
};
const UNSUPPORTED_CAPABILITIES = {
  supported: false,
  cgroupV2: false,
  dockerProxy: false,
  platform: 'linux',
};

let nameSeq = 0;
function uniqueName(prefix: string): string {
  nameSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${nameSeq}`;
}

function configuredInput(params: {
  name?: string;
  controllerId: string;
  nodes?: any[];
  /** undefined = 不传字段；null = 显式 null；string = 显式枚举值 */
  preferredIsolationMode?: string | null;
}): Record<string, unknown> {
  const input: Record<string, unknown> = {
    name: params.name ?? uniqueName('cfg'),
    controllerId: params.controllerId,
    nodes: params.nodes ?? configuredWorkflowInputNodes(),
  };
  if (params.preferredIsolationMode !== undefined) {
    input.preferredIsolationMode = params.preferredIsolationMode;
  }
  return input;
}

async function makeConfig(
  token: string,
  templateId: string,
  controllerId: string,
  params: {
    name?: string;
    nodes?: any[];
    preferredIsolationMode?: string | null;
  } = {},
): Promise<any> {
  return configureWorkflow(
    token,
    templateId,
    configuredInput({ controllerId, ...params }),
  );
}

function instantiateInput(params: {
  source?: 'CONFIGURED' | 'TEMPLATE' | 'BLANK';
  controllerId: string;
  workingDirectoryId: string;
  configuredWorkflowId?: string;
  templateId?: string;
  name?: string;
  nodes?: any[];
  /** undefined = 省略字段 */
  isolationMode?: 'SUB_WORKER' | 'SHARED';
}): Record<string, unknown> {
  const input: Record<string, unknown> = {
    source: params.source ?? 'CONFIGURED',
    controllerId: params.controllerId,
    workingDirectoryId: params.workingDirectoryId,
    name: params.name ?? uniqueName('inst'),
    nodes: params.nodes ?? configuredWorkflowInputNodes(),
  };
  if (params.configuredWorkflowId !== undefined) input.configuredWorkflowId = params.configuredWorkflowId;
  if (params.templateId !== undefined) input.templateId = params.templateId;
  if (params.isolationMode !== undefined) input.isolationMode = params.isolationMode;
  return input;
}

function configuredDocSnapshot(doc: any): Record<string, unknown> {
  return {
    name: doc.name,
    controllerId: String(doc.controllerId),
    preferredIsolationMode: doc.preferredIsolationMode ?? null,
    sourceKind: doc.sourceKind ?? 'PLATFORM',
    sourceRepoPath: doc.sourceRepoPath ?? null,
    sourceWorkingDirectoryId: doc.sourceWorkingDirectoryId ? String(doc.sourceWorkingDirectoryId) : null,
    sourceWorkspaceId: doc.sourceWorkspaceId ? String(doc.sourceWorkspaceId) : null,
    resourceWorkspaceId: doc.resourceWorkspaceId ? String(doc.resourceWorkspaceId) : null,
    sourceTemplateId: doc.sourceTemplateId ? String(doc.sourceTemplateId) : null,
    sourceTemplateVersion: doc.sourceTemplateVersion ?? null,
    nodes: doc.nodes,
    updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : doc.updatedAt,
  };
}

async function expectIsolationResult(
  token: string,
  instanceId: string,
  expected: 'SUB_WORKER' | 'SHARED',
  expectedScopeStatus = 'NONE',
): Promise<any | null> {
  const inst = await queryWorkflowInstance(token, instanceId);
  expect(inst, `instance ${instanceId} exists`).toBeTruthy();
  const doc = await readWorkflowDoc(instanceId);
  expect(inst.isolationMode).toBe(expected);
  expect(doc?.isolationMode).toBe(expected);
  if (expected === 'SUB_WORKER') {
    expect(inst.resourceScopeRelation).toBe('OWNED');
    expect(inst.resourceScope?.id).toBeTruthy();
    expect(String(doc?.resourceScopeId)).toBe(String(inst.resourceScope?.id));
    expect(inst.resourceScope?.status).toBe(expectedScopeStatus);
    expect(inst.resourceScope?.degradeReason ?? null).toBeNull();
    expect(inst.resourceUnreleased).toBe(false);
    const scope = await readScopeByRoot('WORKFLOW', instanceId);
    expect(scope, `scope root for ${instanceId}`).toBeTruthy();
    expect(String(scope.rootKind)).toBe('WORKFLOW');
    expect(String(scope.rootId)).toBe(instanceId);
    expect(String(scope.controllerId)).toBe(String(inst.controllerId));
    expect(scope.status).toBe(expectedScopeStatus);
    return scope;
  }
  expect(inst.resourceScope).toBeNull();
  expect(inst.resourceScopeId ?? null).toBeNull();
  expect(inst.resourceScopeRelation ?? null).toBeNull();
  expect(doc?.resourceScopeId ?? null).toBeNull();
  expect(doc?.resourceScopeRelation ?? null).toBeNull();
  expect(await countScopesForRoot(instanceId)).toBe(0);
  expect(inst.resourceUnreleased).toBe(false);
  return null;
}

async function base(tag: string, fakeOpts?: Parameters<typeof registerFakeController>[2]) {
  const user = await createUser();
  const fake = await makeFake(user.token, tag, fakeOpts);
  const workspaceId = await createWorkspace(user.token, fake.controllerId);
  const templateId = await createWorkflowTemplate(user.token, { name: uniqueName(`tpl-${tag}`) });
  return { user, fake, workspaceId, templateId };
}

async function countUserDocs(collectionName: string, userId: string): Promise<number> {
  const db = await getDb();
  return db.collection(collectionName).countDocuments({ userId: oid(userId) });
}

describe('WCIP 配置读写、REPO 编辑与权限（API-WCIP1~7）', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WCIP1 preferredIsolationMode 创建默认/显式与读模型一致 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'wcip1');
      const workspaceId = await createWorkspace(user.token, fake.controllerId);
      const templateId = await createWorkflowTemplate(user.token, { name: uniqueName('tpl-wcip1') });

      const platformDefault = await configureWorkflow(
        user.token,
        templateId,
        configuredInput({ name: 'wcip1-p-default', controllerId: fake.controllerId }),
      );
      const platformShared = await configureWorkflow(
        user.token,
        templateId,
        configuredInput({ name: 'wcip1-p-shared', controllerId: fake.controllerId, preferredIsolationMode: 'SHARED' }),
      );
      expect(platformDefault.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
      expect(platformShared.preferredIsolationMode).toBe('SHARED');

      const repoDefault = await configureRepoWorkflow(user.token, {
        workingDirectoryId: workspaceId,
        fileName: 'dev-flow.json',
        name: 'wcip1-r-default',
        nodes: configuredWorkflowInputNodes(),
      });
      const repoShared = await configureRepoWorkflow(user.token, {
        workingDirectoryId: workspaceId,
        fileName: 'dev-flow.json',
        name: 'wcip1-r-shared',
        nodes: configuredWorkflowInputNodes(),
        preferredIsolationMode: 'SHARED',
      });
      expect(repoDefault.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
      expect(repoShared.preferredIsolationMode).toBe('SHARED');
      expect(repoShared.sourceKind).toBe('REPO');
      expect(repoShared.sourceRepoPath).toBe('.zag/workflow/templates/dev-flow.json');
      expect(repoShared.sourceWorkingDirectoryId).toBe(workspaceId);
      expect(repoShared.sourceWorkspaceId).toBe(workspaceId);

      const expected: Record<string, string> = {
        [platformDefault.id]: 'SUB_WORKER_PREFERRED',
        [platformShared.id]: 'SHARED',
        [repoDefault.id]: 'SUB_WORKER_PREFERRED',
        [repoShared.id]: 'SHARED',
      };

      for (const [id, preference] of Object.entries(expected)) {
        const detail = await queryConfiguredWorkflow(user.token, id);
        expect(detail?.preferredIsolationMode, `detail ${id}`).toBe(preference);
        const doc = await readConfiguredWorkflowDoc(id);
        expect(doc?.preferredIsolationMode, `db ${id}`).toBe(preference);
      }
      const list = await queryConfiguredWorkflows(user.token, fake.controllerId);
      const listById = new Map(list.map((item) => [item.id, item]));
      for (const [id, preference] of Object.entries(expected)) {
        expect(listById.get(id)?.preferredIsolationMode, `list ${id}`).toBe(preference);
      }
      const home = await homeConfiguredWorkflows(user.token);
      const homeById = new Map(home.map((item) => [item.id, item]));
      for (const [id, preference] of Object.entries(expected)) {
        expect(homeById.get(id)?.preferredIsolationMode, `home ${id}`).toBe(preference);
      }
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP2 存量缺失/null 偏好读侧归一与更新保持 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'wcip2');
      const legacyMissingId = await insertLegacyConfiguredWorkflow(user, {
        controllerId: fake.controllerId,
        name: 'wcip2-legacy-missing',
        nodes: configuredWorkflowInputNodes(),
      });
      const legacyNullId = await insertLegacyConfiguredWorkflow(user, {
        controllerId: fake.controllerId,
        name: 'wcip2-legacy-null',
        nodes: configuredWorkflowInputNodes(),
        includePreference: true,
        preferredIsolationMode: null,
      });

      for (const id of [legacyMissingId, legacyNullId]) {
        const detail = await queryConfiguredWorkflow(user.token, id);
        expect(detail?.preferredIsolationMode, `detail ${id}`).toBe('SUB_WORKER_PREFERRED');
      }
      const list = await queryConfiguredWorkflows(user.token, fake.controllerId);
      for (const id of [legacyMissingId, legacyNullId]) {
        expect(list.find((item) => item.id === id)?.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
      }
      const home = await homeConfiguredWorkflows(user.token);
      for (const id of [legacyMissingId, legacyNullId]) {
        expect(home.find((item) => item.id === id)?.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
      }

      // 缺省/null 更新不覆盖存量默认语义
      const updatedNull = await updateConfiguredWorkflow(
        user.token,
        legacyMissingId,
        configuredInput({
          name: 'wcip2-missing-renamed',
          controllerId: fake.controllerId,
          preferredIsolationMode: null,
        }),
      );
      expect(updatedNull.name).toBe('wcip2-missing-renamed');
      expect(updatedNull.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
      expect((await readConfiguredWorkflowDoc(legacyMissingId))?.preferredIsolationMode).toBe(
        'SUB_WORKER_PREFERRED',
      );

      const updatedOmitted = await updateConfiguredWorkflow(
        user.token,
        legacyMissingId,
        configuredInput({ name: 'wcip2-missing-renamed-2', controllerId: fake.controllerId }),
      );
      expect(updatedOmitted.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');

      const updatedShared = await updateConfiguredWorkflow(
        user.token,
        legacyNullId,
        configuredInput({
          name: 'wcip2-null-to-shared',
          controllerId: fake.controllerId,
          preferredIsolationMode: 'SHARED',
        }),
      );
      expect(updatedShared.preferredIsolationMode).toBe('SHARED');
      expect((await readConfiguredWorkflowDoc(legacyNullId))?.preferredIsolationMode).toBe('SHARED');
      expect(updatedShared.sourceKind).toBe('PLATFORM');
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP3 平台来源编辑偏好语义、全量节点编辑与校验零副作用 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fakeC1 = await makeFake(user.token, 'wcip3c1');
      const fakeC2 = await makeFake(user.token, 'wcip3c2');
      const templateId = await createWorkflowTemplate(user.token, { name: uniqueName('tpl-wcip3') });
      await refreshAcpCapabilities(user.token, fakeC2.controllerId);
      const cfg = await makeConfig(user.token, templateId, fakeC1.controllerId, { name: 'wcip3-initial' });
      const initialDoc = await readConfiguredWorkflowDoc(cfg.id);
      expect(cfg.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
      expect(initialDoc?.sourceTemplateId).toBeTruthy();

      const editedNodes = configuredWorkflowInputNodes({ execPrompts: ['编辑后的提示词'], execName: '执行V2' });
      const first = await updateConfiguredWorkflow(
        user.token,
        cfg.id,
        configuredInput({
          name: 'wcip3-edited',
          controllerId: fakeC1.controllerId,
          nodes: editedNodes,
          preferredIsolationMode: 'SHARED',
        }),
      );
      expect(first).toMatchObject({
        name: 'wcip3-edited',
        preferredIsolationMode: 'SHARED',
        sourceKind: 'PLATFORM',
      });
      expect(first.sourceTemplateId).toBe(String(initialDoc?.sourceTemplateId));
      expect(first.sourceTemplateVersion).toBe(initialDoc?.sourceTemplateVersion);
      const firstDoc = await readConfiguredWorkflowDoc(cfg.id);
      expect(firstDoc?.preferredIsolationMode).toBe('SHARED');
      expect(firstDoc?.nodes.find((n: any) => n.nodeKey === 'exec')?.prompts).toEqual(['编辑后的提示词']);

      for (const variant of [
        { preferredIsolationMode: null },
        {},
      ] as const) {
        const kept = await updateConfiguredWorkflow(
          user.token,
          cfg.id,
          configuredInput({
            name: 'wcip3-edited',
            controllerId: fakeC1.controllerId,
            nodes: editedNodes,
            ...(Object.hasOwn(variant, 'preferredIsolationMode') ? { preferredIsolationMode: null } : {}),
          }),
        );
        expect(kept.preferredIsolationMode).toBe('SHARED');
      }

      const switched = await updateConfiguredWorkflow(
        user.token,
        cfg.id,
        configuredInput({
          name: 'wcip3-switched',
          controllerId: fakeC2.controllerId,
          nodes: editedNodes,
          preferredIsolationMode: 'SUB_WORKER_PREFERRED',
        }),
      );
      expect(switched.controllerId).toBe(fakeC2.controllerId);
      expect(switched.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
      expect(switched.sourceKind).toBe('PLATFORM');

      // 非法更新：双首节点 / 缺 Agent 配置 / 能力不可用 / 非法名称 → 可读错误且零副作用
      const beforeInvalid = configuredDocSnapshot(await readConfiguredWorkflowDoc(cfg.id));
      const invalidCases: Array<{ label: string; input: Record<string, unknown>; pattern: RegExp }> = [
        {
          label: 'double-first',
          input: configuredInput({
            name: 'wcip3-bad-graph',
            controllerId: fakeC2.controllerId,
            nodes: [
              { nodeKey: 'input', type: 'HUMAN', name: '需求输入', stage: '阶段一', dependsOn: [], requiresWorktree: false },
              {
                nodeKey: 'exec',
                type: 'AI',
                name: 'AI执行',
                stage: '阶段一',
                prompts: ['x'],
                dependsOn: [],
                requiresWorktree: false,
                agentConfig: { acpServerType: 'opencode', initNewWorktree: false },
              },
            ],
            preferredIsolationMode: 'SHARED',
          }),
          pattern: /首节点必须唯一/,
        },
        {
          label: 'missing-agent-config',
          input: configuredInput({
            name: 'wcip3-bad-agent',
            controllerId: fakeC2.controllerId,
            nodes: [
              { nodeKey: 'input', type: 'HUMAN', name: '需求输入', stage: '阶段一', dependsOn: [], requiresWorktree: false },
              { nodeKey: 'exec', type: 'AI', name: 'AI执行', stage: '阶段一', prompts: ['x'], dependsOn: ['input'], requiresWorktree: false },
            ],
            preferredIsolationMode: 'SHARED',
          }),
          pattern: /缺少 Agent 配置/,
        },
        {
          label: 'unavailable-harness',
          input: configuredInput({
            name: 'wcip3-bad-harness',
            controllerId: fakeC2.controllerId,
            nodes: [
              { nodeKey: 'input', type: 'HUMAN', name: '需求输入', stage: '阶段一', dependsOn: [], requiresWorktree: false },
              {
                nodeKey: 'exec',
                type: 'AI',
                name: 'AI执行',
                stage: '阶段一',
                prompts: ['x'],
                dependsOn: ['input'],
                requiresWorktree: false,
                agentConfig: { acpServerType: 'missing-harness', initNewWorktree: false },
              },
            ],
            preferredIsolationMode: 'SHARED',
          }),
          pattern: /不在该控制器可用列表内/,
        },
        ...['', '   ', 'x'.repeat(65)].map((badName) => ({
          label: `invalid-name-${badName.length}`,
          input: configuredInput({
            name: badName,
            controllerId: fakeC2.controllerId,
            preferredIsolationMode: 'SHARED',
          }),
          pattern: /^invalid workflow name$/,
        })),
      ];

      for (const invalid of invalidCases) {
        const err = await gqlError(
          `mutation U($id: ID!, $input: ConfigureWorkflowInput!) {
            updateConfiguredWorkflow(id: $id, input: $input) { id }
          }`,
          { id: cfg.id, input: invalid.input },
          user.token,
        );
        expect(err.errors.length, `${invalid.label} errors`).toBeGreaterThan(0);
        expect(err.message, `${invalid.label}: ${err.message}`).toMatch(invalid.pattern);
        expect(configuredDocSnapshot(await readConfiguredWorkflowDoc(cfg.id)), invalid.label).toEqual(beforeInvalid);
      }

      const trimmed = await updateConfiguredWorkflow(
        user.token,
        cfg.id,
        configuredInput({
          name: '  wcip3-trimmed  ',
          controllerId: fakeC2.controllerId,
          preferredIsolationMode: 'SUB_WORKER_PREFERRED',
        }),
      );
      expect(trimmed.name).toBe('wcip3-trimmed');
      expect((await readConfiguredWorkflowDoc(cfg.id))?.name).toBe('wcip3-trimmed');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP4 REPO 来源编辑成功且来源字段/控制器不变、不重扫仓库 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'wcip4');
      const scans = attachWorkflowTemplateScanCounter(fake);
      const workspaceId = await createWorkspace(user.token, fake.controllerId);
      const repo = await configureRepoWorkflow(user.token, {
        workingDirectoryId: workspaceId,
        fileName: 'dev-flow.json',
        name: 'wcip4-repo',
        nodes: repoWorkflowNodes(),
      });
      const initialDoc = await readConfiguredWorkflowDoc(repo.id);
      const scansBefore = scans.length;

      const editedNodes = repoWorkflowNodes({ execPrompts: ['仓库编辑后提示词'], execName: '仓库执行V2' });
      const updated = await updateConfiguredWorkflow(
        user.token,
        repo.id,
        configuredInput({
          name: 'wcip4-repo-edited',
          controllerId: fake.controllerId,
          nodes: editedNodes,
          preferredIsolationMode: 'SHARED',
        }),
      );
      expect(scans.length).toBe(scansBefore);
      expect(updated).toMatchObject({
        name: 'wcip4-repo-edited',
        preferredIsolationMode: 'SHARED',
        sourceKind: 'REPO',
        controllerId: fake.controllerId,
      });
      const updatedDoc = await readConfiguredWorkflowDoc(repo.id);
      expect(updatedDoc?.name).toBe('wcip4-repo-edited');
      expect(updatedDoc?.preferredIsolationMode).toBe('SHARED');
      expect(updatedDoc?.nodes.find((n: any) => n.nodeKey === 'exec')?.prompts).toEqual([
        '仓库编辑后提示词',
      ]);
      for (const field of [
        'sourceKind',
        'sourceRepoPath',
        'sourceWorkingDirectoryId',
        'sourceWorkspaceId',
        'resourceWorkspaceId',
        'controllerId',
      ]) {
        expect(String(updatedDoc?.[field]), field).toBe(String(initialDoc?.[field]));
      }

      const second = await updateConfiguredWorkflow(
        user.token,
        repo.id,
        configuredInput({ name: 'wcip4-repo-edited', controllerId: fake.controllerId, nodes: editedNodes }),
      );
      expect(second.preferredIsolationMode).toBe('SHARED');
      expect(scans.length).toBe(scansBefore);

      const detail = await queryConfiguredWorkflow(user.token, repo.id);
      expect(detail?.sourceKind).toBe('REPO');
      expect(detail?.preferredIsolationMode).toBe('SHARED');
      const list = await queryConfiguredWorkflows(user.token, fake.controllerId);
      expect(
        list.find((item) => item.id === repo.id),
      ).toMatchObject({ sourceKind: 'REPO', preferredIsolationMode: 'SHARED' });
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP5 REPO 编辑切换控制器被拒绝且零副作用 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fakeC1 = await makeFake(user.token, 'wcip5c1');
      const fakeC2 = await makeFake(user.token, 'wcip5c2');
      const workspaceId = await createWorkspace(user.token, fakeC1.controllerId);
      const repo = await configureRepoWorkflow(user.token, {
        workingDirectoryId: workspaceId,
        fileName: 'dev-flow.json',
        name: 'wcip5-repo',
        nodes: repoWorkflowNodes(),
      });
      const otherUser = await createUser();
      const otherFake = await makeFake(otherUser.token, 'wcip5other');
      const before = configuredDocSnapshot(await readConfiguredWorkflowDoc(repo.id));
      const eventsBefore = { c1: fakeC1.events.length, c2: fakeC2.events.length, other: otherFake.events.length };
      const startsBefore = {
        c1: fakeC1.starts.length,
        c2: fakeC2.starts.length,
        other: otherFake.starts.length,
      };

      for (const controllerId of [fakeC2.controllerId, oid().toString(), otherFake.controllerId]) {
        const err = await gqlError(
          `mutation U($id: ID!, $input: ConfigureWorkflowInput!) {
            updateConfiguredWorkflow(id: $id, input: $input) { id }
          }`,
          {
            id: repo.id,
            input: configuredInput({
              name: 'wcip5-should-not-apply',
              controllerId,
              preferredIsolationMode: 'SHARED',
            }),
          },
          user.token,
        );
        expect(err.message).toBe('repo workflow controller cannot be changed');
      }

      expect(configuredDocSnapshot(await readConfiguredWorkflowDoc(repo.id))).toEqual(before);
      expect(fakeC1.events.length).toBe(eventsBefore.c1);
      expect(fakeC2.events.length).toBe(eventsBefore.c2);
      expect(otherFake.events.length).toBe(eventsBefore.other);
      expect(fakeC1.starts.length).toBe(startsBefore.c1);
      expect(fakeC2.starts.length).toBe(startsBefore.c2);
      expect(otherFake.starts.length).toBe(startsBefore.other);
      expect(fakeC1.scopeEvents.length).toBe(0);
      expect(fakeC2.scopeEvents.length).toBe(0);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP6 编辑校验失败与离线能力错误（可读文案、原配置不变） (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fake = await makeFake(user.token, 'wcip6');
      const workspaceId = await createWorkspace(user.token, fake.controllerId);
      const templateId = await createWorkflowTemplate(user.token, { name: uniqueName('tpl-wcip6') });
      const platform = await makeConfig(user.token, templateId, fake.controllerId, { name: 'wcip6-platform' });
      const repo = await configureRepoWorkflow(user.token, {
        workingDirectoryId: workspaceId,
        fileName: 'dev-flow.json',
        name: 'wcip6-repo',
        nodes: repoWorkflowNodes(),
      });
      const controllerDoc = await readControllerDoc(fake.controllerId);
      const controllerName = controllerDoc?.name || fake.controllerId;

      const targets = [
        { id: platform.id, controllerId: fake.controllerId, label: 'platform' },
        { id: repo.id, controllerId: fake.controllerId, label: 'repo' },
      ];
      const beforeByTarget = new Map<string, Record<string, unknown>>();
      for (const target of targets) {
        beforeByTarget.set(target.id, configuredDocSnapshot(await readConfiguredWorkflowDoc(target.id)));
      }

      const invalidInputs: Array<{ input: Record<string, unknown>; pattern: RegExp }> = [
        {
          input: configuredInput({
            name: 'wcip6-bad-graph',
            controllerId: fake.controllerId,
            nodes: [
              { nodeKey: 'input', type: 'HUMAN', name: '需求输入', stage: '阶段一', dependsOn: [], requiresWorktree: false },
              {
                nodeKey: 'exec',
                type: 'AI',
                name: 'AI执行',
                stage: '阶段一',
                prompts: ['x'],
                dependsOn: [],
                requiresWorktree: false,
                agentConfig: { acpServerType: 'opencode', initNewWorktree: false },
              },
            ],
          }),
          pattern: /首节点必须唯一/,
        },
        {
          input: configuredInput({
            name: 'wcip6-missing-agent',
            controllerId: fake.controllerId,
            nodes: [
              { nodeKey: 'input', type: 'HUMAN', name: '需求输入', stage: '阶段一', dependsOn: [], requiresWorktree: false },
              { nodeKey: 'exec', type: 'AI', name: 'AI执行', stage: '阶段一', prompts: ['x'], dependsOn: ['input'], requiresWorktree: false },
            ],
          }),
          pattern: /缺少 Agent 配置/,
        },
        {
          input: configuredInput({
            name: 'wcip6-bad-harness',
            controllerId: fake.controllerId,
            nodes: [
              { nodeKey: 'input', type: 'HUMAN', name: '需求输入', stage: '阶段一', dependsOn: [], requiresWorktree: false },
              {
                nodeKey: 'exec',
                type: 'AI',
                name: 'AI执行',
                stage: '阶段一',
                prompts: ['x'],
                dependsOn: ['input'],
                requiresWorktree: false,
                agentConfig: { acpServerType: 'missing-harness', initNewWorktree: false },
              },
            ],
          }),
          pattern: /不在该控制器可用列表内/,
        },
        {
          input: configuredInput({ name: '   ', controllerId: fake.controllerId }),
          pattern: /^invalid workflow name$/,
        },
        {
          input: configuredInput({ name: 'x'.repeat(65), controllerId: fake.controllerId }),
          pattern: /^invalid workflow name$/,
        },
      ];

      for (const target of targets) {
        for (const invalid of invalidInputs) {
          const err = await gqlError(
            `mutation U($id: ID!, $input: ConfigureWorkflowInput!) {
              updateConfiguredWorkflow(id: $id, input: $input) { id }
            }`,
            { id: target.id, input: invalid.input },
            user.token,
          );
          expect(err.errors.length, `${target.label} errors`).toBeGreaterThan(0);
          expect(err.message, `${target.label}: ${err.message}`).toMatch(invalid.pattern);
          expect(configuredDocSnapshot(await readConfiguredWorkflowDoc(target.id)), target.label).toEqual(
            beforeByTarget.get(target.id),
          );
        }
      }

      // 断开控制器 → 等待 offline → 经 GraphQL 清除能力缓存
      fake.disconnect();
      await waitFor(
        async () => ((await readControllerDoc(fake.controllerId))?.status === 'offline' ? true : undefined),
        15_000,
        'wcip6 controller offline',
      );
      await refreshAcpCapabilities(user.token, fake.controllerId);

      for (const target of targets) {
        const err = await gqlError(
          `mutation U($id: ID!, $input: ConfigureWorkflowInput!) {
            updateConfiguredWorkflow(id: $id, input: $input) { id }
          }`,
          {
            id: target.id,
            input: configuredInput({ name: `wcip6-offline-${target.label}`, controllerId: fake.controllerId }),
          },
          user.token,
        );
        expect(err.message, `${target.label} offline`).toBe(
          `控制器「${controllerName}」的 Agent 能力信息不可用（可能离线），请确认控制器在线后重试`,
        );
        expect(configuredDocSnapshot(await readConfiguredWorkflowDoc(target.id)), target.label).toEqual(
          beforeByTarget.get(target.id),
        );
      }

      // REPO 不同 controllerId 仍优先命中控制器不可变校验（早于能力探测）
      const repoChangeErr = await gqlError(
        `mutation U($id: ID!, $input: ConfigureWorkflowInput!) {
          updateConfiguredWorkflow(id: $id, input: $input) { id }
        }`,
        {
          id: repo.id,
          input: configuredInput({
            name: 'wcip6-repo-change',
            controllerId: oid().toString(),
            preferredIsolationMode: 'SHARED',
          }),
        },
        user.token,
      );
      expect(repoChangeErr.message).toBe('repo workflow controller cannot be changed');

      // 重新连回并恢复
      await fake.reconnect();
      await waitFor(
        async () => ((await readControllerDoc(fake.controllerId))?.status === 'online' ? true : undefined),
        15_000,
        'wcip6 controller online',
      );
      await refreshAcpCapabilities(user.token, fake.controllerId);
      const instancesBefore = await countUserDocs('workflowinstances', user.userId);
      const scopesBefore = await countUserDocs('resourcescopes', user.userId);
      const recovered = await updateConfiguredWorkflow(
        user.token,
        platform.id,
        configuredInput({ name: 'wcip6-recovered', controllerId: fake.controllerId }),
      );
      expect(recovered.name).toBe('wcip6-recovered');
      expect(recovered.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
      expect(await countUserDocs('workflowinstances', user.userId)).toBe(instancesBefore);
      expect(await countUserDocs('resourcescopes', user.userId)).toBe(scopesBefore);
      expect(fake.scopeEvents.length).toBe(0);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP7 未登录、跨用户/跨租户、全局只读工作区与写路径零副作用 (需 MONGODB_URI)',
    async () => {
      const userA = await createUser();
      const fakeA = await makeFake(userA.token, 'wcip7a');
      const workspaceA = await createWorkspace(userA.token, fakeA.controllerId);
      const templateA = await createWorkflowTemplate(userA.token, { name: uniqueName('tpl-wcip7a') });
      const configA = await makeConfig(userA.token, templateA, fakeA.controllerId, { name: 'wcip7-a-cfg' });

      // ① 未登录：全部入口 Not authenticated，无写入
      const db = await getDb();
      const countsBeforeUnauth = {
        configured: await db.collection('configuredworkflows').countDocuments({}),
        instances: await db.collection('workflowinstances').countDocuments({}),
        scopes: await db.collection('resourcescopes').countDocuments({}),
      };
      const unauthCalls: Array<{ query: string; variables: Record<string, unknown> }> = [
        {
          query: `mutation C($templateId: ID!, $input: ConfigureWorkflowInput!) { configureWorkflow(templateId: $templateId, input: $input) { id } }`,
          variables: {
            templateId: templateA,
            input: configuredInput({ controllerId: fakeA.controllerId }),
          },
        },
        {
          query: `mutation C($input: ConfigureRepoWorkflowInput!) { configureRepoWorkflow(input: $input) { id } }`,
          variables: {
            input: {
              workingDirectoryId: workspaceA,
              fileName: 'dev-flow.json',
              name: 'wcip7-unauth-repo',
              nodes: repoWorkflowNodes(),
            },
          },
        },
        {
          query: `mutation U($id: ID!, $input: ConfigureWorkflowInput!) { updateConfiguredWorkflow(id: $id, input: $input) { id } }`,
          variables: {
            id: configA.id,
            input: configuredInput({ name: 'wcip7-unauth-update', controllerId: fakeA.controllerId }),
          },
        },
        {
          query: `query Q { configuredWorkflows { id } }`,
          variables: {},
        },
        {
          query: `mutation I($input: InstantiateWorkflowInput!) { instantiateWorkflow(input: $input) { id } }`,
          variables: {
            input: instantiateInput({
              configuredWorkflowId: configA.id,
              controllerId: fakeA.controllerId,
              workingDirectoryId: workspaceA,
            }),
          },
        },
      ];
      for (const call of unauthCalls) {
        const err = await gqlError(call.query, call.variables, undefined);
        expect(err.message).toBe('Not authenticated');
      }
      expect(await db.collection('configuredworkflows').countDocuments({})).toBe(countsBeforeUnauth.configured);
      expect(await db.collection('workflowinstances').countDocuments({})).toBe(countsBeforeUnauth.instances);
      expect(await db.collection('resourcescopes').countDocuments({})).toBe(countsBeforeUnauth.scopes);

      // ② 跨用户/跨租户：B 无法读取/更新/实例化 A 的配置
      const userB = await createUser();
      const fakeB = await makeFake(userB.token, 'wcip7b');
      const workspaceB = await createWorkspace(userB.token, fakeB.controllerId);
      const configADocBefore = configuredDocSnapshot(await readConfiguredWorkflowDoc(configA.id));
      const aInstancesBefore = await countUserDocs('workflowinstances', userA.userId);
      const aScopesBefore = await countUserDocs('resourcescopes', userA.userId);
      const fakeAEventsBefore = fakeA.events.length;

      const bDetail = await queryConfiguredWorkflow(userB.token, configA.id);
      expect(bDetail).toBeNull();
      const bList = await queryConfiguredWorkflows(userB.token, fakeB.controllerId);
      expect(bList.find((item) => item.id === configA.id)).toBeUndefined();
      const bUpdateErr = await gqlError(
        `mutation U($id: ID!, $input: ConfigureWorkflowInput!) { updateConfiguredWorkflow(id: $id, input: $input) { id } }`,
        {
          id: configA.id,
          input: configuredInput({ name: 'wcip7-b-update', controllerId: fakeB.controllerId }),
        },
        userB.token,
      );
      expect(bUpdateErr.message).toBe('已配置工作流不存在或无权限');
      const bInstantiateErr = await gqlError(
        `mutation I($input: InstantiateWorkflowInput!) { instantiateWorkflow(input: $input) { id } }`,
        {
          input: instantiateInput({
            source: 'CONFIGURED',
            configuredWorkflowId: configA.id,
            controllerId: fakeB.controllerId,
            workingDirectoryId: workspaceB,
          }),
        },
        userB.token,
      );
      expect(bInstantiateErr.message).toBe('已配置工作流不存在或无权限');

      expect(configuredDocSnapshot(await readConfiguredWorkflowDoc(configA.id))).toEqual(configADocBefore);
      expect(await countUserDocs('workflowinstances', userA.userId)).toBe(aInstancesBefore);
      expect(await countUserDocs('resourcescopes', userA.userId)).toBe(aScopesBefore);
      expect(fakeA.events.length).toBe(fakeAEventsBefore);
      expect(fakeA.scopeEvents.length).toBe(0);

      // ③ 团队只读全局工作区（developer）：写入口拒绝且零副作用
      const team = await createTeamWorkspaceFixture(userA.token, userA.username, 'developer');
      const headers = { 'x-workspace-id': team.globalWorkspaceId };
      const beforeReadOnly = {
        configured: await db.collection('configuredworkflows').countDocuments({ userId: oid(userA.userId) }),
        instances: await db.collection('workflowinstances').countDocuments({ userId: oid(userA.userId) }),
        scopes: await db.collection('resourcescopes').countDocuments({ userId: oid(userA.userId) }),
        events: fakeA.events.length,
      };
      const readOnlyCalls: Array<{ query: string; variables: Record<string, unknown> }> = [
        {
          query: `mutation C($templateId: ID!, $input: ConfigureWorkflowInput!) { configureWorkflow(templateId: $templateId, input: $input) { id } }`,
          variables: {
            templateId: templateA,
            input: configuredInput({ controllerId: fakeA.controllerId }),
          },
        },
        {
          query: `mutation C($input: ConfigureRepoWorkflowInput!) { configureRepoWorkflow(input: $input) { id } }`,
          variables: {
            input: {
              workingDirectoryId: workspaceA,
              fileName: 'dev-flow.json',
              name: 'wcip7-ro-repo',
              nodes: repoWorkflowNodes(),
            },
          },
        },
        {
          query: `mutation U($id: ID!, $input: ConfigureWorkflowInput!) { updateConfiguredWorkflow(id: $id, input: $input) { id } }`,
          variables: {
            id: configA.id,
            input: configuredInput({ name: 'wcip7-ro-update', controllerId: fakeA.controllerId }),
          },
        },
        {
          query: `mutation I($input: InstantiateWorkflowInput!) { instantiateWorkflow(input: $input) { id } }`,
          variables: {
            input: instantiateInput({
              configuredWorkflowId: configA.id,
              controllerId: fakeA.controllerId,
              workingDirectoryId: workspaceA,
            }),
          },
        },
      ];
      for (const call of readOnlyCalls) {
        const err = await gqlError(call.query, call.variables, userA.token, headers);
        expect(err.message).toContain('global workspace is read-only');
      }
      expect(
        await db.collection('configuredworkflows').countDocuments({ userId: oid(userA.userId) }),
      ).toBe(beforeReadOnly.configured);
      expect(
        await db.collection('workflowinstances').countDocuments({ userId: oid(userA.userId) }),
      ).toBe(beforeReadOnly.instances);
      expect(
        await db.collection('resourcescopes').countDocuments({ userId: oid(userA.userId) }),
      ).toBe(beforeReadOnly.scopes);
      expect(fakeA.events.length).toBe(beforeReadOnly.events);

      // 只读查询仍可执行（按既有可读范围）
      const readOnlyList = await queryConfiguredWorkflows(userA.token, fakeA.controllerId, headers);
      expect(Array.isArray(readOnlyList)).toBe(true);
    },
    90_000,
  );
});

describe('WCIP 实例化隔离模式解析矩阵与回归（API-WCIP8~17）', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WCIP8 USER+CONFIGURED 偏好 SUB_WORKER_PREFERRED + 云容器能力支持 → SUB_WORKER (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId, templateId } = await base('wcip8', {
        type: 'cloud',
        capabilities: SUPPORTED_CAPABILITIES,
      });
      const cfg = await makeConfig(user.token, templateId, fake.controllerId, { name: 'wcip8-cfg' });
      const inst = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip8-inst',
        }),
      );
      await expectIsolationResult(user.token, inst.id, 'SUB_WORKER');
      expect(inst.resourceScope?.status).toBe('NONE');
      expect(inst.resourceScope?.degradeReason ?? null).toBeNull();
      expect(fake.scopeEvents.length).toBe(0);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP9 USER+CONFIGURED 偏好 SUB_WORKER_PREFERRED + 本地控制器能力支持 → SUB_WORKER (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId, templateId } = await base('wcip9', {
        type: 'local',
        capabilities: SUPPORTED_CAPABILITIES,
      });
      const cfg = await makeConfig(user.token, templateId, fake.controllerId, { name: 'wcip9-cfg' });
      const inst = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip9-inst',
        }),
      );
      await expectIsolationResult(user.token, inst.id, 'SUB_WORKER');
      expect(fake.scopeEvents.length).toBe(0);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP10 USER+CONFIGURED 偏好 SUB_WORKER_PREFERRED + 云容器能力不支持 → 直接 SHARED (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId, templateId } = await base('wcip10', {
        type: 'cloud',
        capabilities: UNSUPPORTED_CAPABILITIES,
      });
      const cfg = await makeConfig(user.token, templateId, fake.controllerId, { name: 'wcip10-cfg' });
      const inst = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip10-inst',
        }),
      );
      await expectIsolationResult(user.token, inst.id, 'SHARED');
      expect(inst.resourceScope).toBeNull();
      expect(inst.resourceUnreleased).toBe(false);
      expect(JSON.stringify(inst)).not.toContain('DEGRADED');
      expect(fake.scopeEvents.length).toBe(0);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP11 USER+CONFIGURED 偏好 SUB_WORKER_PREFERRED + 本地不支持或能力缺失 → 直接 SHARED (需 MONGODB_URI)',
    async () => {
      // ① 本地控制器显式 supported=false
      {
        const { user, fake, workspaceId, templateId } = await base('wcip11a', {
          type: 'local',
          capabilities: UNSUPPORTED_CAPABILITIES,
        });
        const cfg = await makeConfig(user.token, templateId, fake.controllerId, { name: 'wcip11a-cfg' });
        const inst = await instantiateWorkflow(
          user.token,
          instantiateInput({
            configuredWorkflowId: cfg.id,
            controllerId: fake.controllerId,
            workingDirectoryId: workspaceId,
            name: 'wcip11a-inst',
          }),
        );
        await expectIsolationResult(user.token, inst.id, 'SHARED');
        expect(fake.scopeEvents.length).toBe(0);
      }
      // ② 控制器未上报 resourceScopeCapabilities（omitCapabilities）
      {
        const { user, fake, workspaceId, templateId } = await base('wcip11b', {
          type: 'local',
          omitCapabilities: true,
        });
        const cfg = await makeConfig(user.token, templateId, fake.controllerId, { name: 'wcip11b-cfg' });
        const inst = await instantiateWorkflow(
          user.token,
          instantiateInput({
            configuredWorkflowId: cfg.id,
            controllerId: fake.controllerId,
            workingDirectoryId: workspaceId,
            name: 'wcip11b-inst',
          }),
        );
        await expectIsolationResult(user.token, inst.id, 'SHARED');
        expect(fake.scopeEvents.length).toBe(0);
      }
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP12 偏好 SHARED 时即使控制器能力支持也恒 SHARED (需 MONGODB_URI)',
    async () => {
      for (const type of ['cloud', 'local'] as const) {
        const { user, fake, workspaceId, templateId } = await base(`wcip12-${type}`, {
          type,
          capabilities: SUPPORTED_CAPABILITIES,
        });
        const cfg = await makeConfig(user.token, templateId, fake.controllerId, {
          name: `wcip12-${type}-cfg`,
          preferredIsolationMode: 'SHARED',
        });
        const inst = await instantiateWorkflow(
          user.token,
          instantiateInput({
            configuredWorkflowId: cfg.id,
            controllerId: fake.controllerId,
            workingDirectoryId: workspaceId,
            name: `wcip12-${type}-inst`,
          }),
        );
        await expectIsolationResult(user.token, inst.id, 'SHARED');
        expect(fake.scopeEvents.length).toBe(0);
      }
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP13 显式 isolationMode 始终优先于偏好 (需 MONGODB_URI)',
    async () => {
      // ① 偏好 SHARED + 控制器支持 + 显式 SUB_WORKER → SUB_WORKER
      {
        const { user, fake, workspaceId, templateId } = await base('wcip13a', {
          type: 'cloud',
          capabilities: SUPPORTED_CAPABILITIES,
        });
        const cfg = await makeConfig(user.token, templateId, fake.controllerId, {
          name: 'wcip13a-cfg',
          preferredIsolationMode: 'SHARED',
        });
        const inst = await instantiateWorkflow(
          user.token,
          instantiateInput({
            configuredWorkflowId: cfg.id,
            controllerId: fake.controllerId,
            workingDirectoryId: workspaceId,
            name: 'wcip13a-inst',
            isolationMode: 'SUB_WORKER',
          }),
        );
        await expectIsolationResult(user.token, inst.id, 'SUB_WORKER');
        expect((await readConfiguredWorkflowDoc(cfg.id))?.preferredIsolationMode).toBe('SHARED');
      }
      // ② 偏好 SUB_WORKER_PREFERRED + 控制器支持 + 显式 SHARED → SHARED
      {
        const { user, fake, workspaceId, templateId } = await base('wcip13b', {
          type: 'cloud',
          capabilities: SUPPORTED_CAPABILITIES,
        });
        const cfg = await makeConfig(user.token, templateId, fake.controllerId, {
          name: 'wcip13b-cfg',
          preferredIsolationMode: 'SUB_WORKER_PREFERRED',
        });
        const inst = await instantiateWorkflow(
          user.token,
          instantiateInput({
            configuredWorkflowId: cfg.id,
            controllerId: fake.controllerId,
            workingDirectoryId: workspaceId,
            name: 'wcip13b-inst',
            isolationMode: 'SHARED',
          }),
        );
        await expectIsolationResult(user.token, inst.id, 'SHARED');
        expect(fake.scopeEvents.length).toBe(0);
      }
      // ③ 偏好 SUB_WORKER_PREFERRED + 控制器不支持 + 显式 SUB_WORKER → SUB_WORKER（既有显式语义）
      {
        const { user, fake, workspaceId, templateId } = await base('wcip13c', {
          type: 'cloud',
          capabilities: UNSUPPORTED_CAPABILITIES,
        });
        const cfg = await makeConfig(user.token, templateId, fake.controllerId, {
          name: 'wcip13c-cfg',
          preferredIsolationMode: 'SUB_WORKER_PREFERRED',
        });
        const inst = await instantiateWorkflow(
          user.token,
          instantiateInput({
            configuredWorkflowId: cfg.id,
            controllerId: fake.controllerId,
            workingDirectoryId: workspaceId,
            name: 'wcip13c-inst',
            isolationMode: 'SUB_WORKER',
          }),
        );
        await expectIsolationResult(user.token, inst.id, 'SUB_WORKER');
        expect((await readConfiguredWorkflowDoc(cfg.id))?.preferredIsolationMode).toBe(
          'SUB_WORKER_PREFERRED',
        );
      }
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP14 控制器能力实时变化后再次实例化按最新能力解析 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId, templateId } = await base('wcip14', {
        type: 'cloud',
        capabilities: UNSUPPORTED_CAPABILITIES,
      });
      const cfg = await makeConfig(user.token, templateId, fake.controllerId, { name: 'wcip14-cfg' });

      const inst1 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip14-inst1',
        }),
      );
      await expectIsolationResult(user.token, inst1.id, 'SHARED');

      await setFakeCapabilities(fake, SUPPORTED_CAPABILITIES);
      const inst2 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip14-inst2',
        }),
      );
      await expectIsolationResult(user.token, inst2.id, 'SUB_WORKER');

      await setFakeCapabilities(fake, UNSUPPORTED_CAPABILITIES);
      const inst3 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip14-inst3',
        }),
      );
      await expectIsolationResult(user.token, inst3.id, 'SHARED');
      expect((await readConfiguredWorkflowDoc(cfg.id))?.preferredIsolationMode).toBe(
        'SUB_WORKER_PREFERRED',
      );
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP15 修改偏好不影响已创建实例 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId, templateId } = await base('wcip15', {
        type: 'cloud',
        capabilities: SUPPORTED_CAPABILITIES,
      });
      const cfg = await makeConfig(user.token, templateId, fake.controllerId, { name: 'wcip15-cfg' });
      const i1 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip15-i1',
          nodes: configuredWorkflowInputNodes({ execPrompts: ['旧提示词v1'] }),
        }),
      );
      const scope1 = await expectIsolationResult(user.token, i1.id, 'SUB_WORKER');
      const i1DocBefore = await readWorkflowDoc(i1.id);
      const i1DetailBefore = await queryWorkflowInstance(user.token, i1.id);

      await updateConfiguredWorkflow(
        user.token,
        cfg.id,
        configuredInput({
          name: 'wcip15-cfg',
          controllerId: fake.controllerId,
          nodes: configuredWorkflowInputNodes({ execPrompts: ['新提示词v2'] }),
          preferredIsolationMode: 'SHARED',
        }),
      );
      const i2 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip15-i2',
        }),
      );
      await expectIsolationResult(user.token, i2.id, 'SHARED');

      const i1DocAfter = await readWorkflowDoc(i1.id);
      expect(i1DocAfter?.isolationMode).toBe('SUB_WORKER');
      expect(String(i1DocAfter?.resourceScopeId)).toBe(String(i1DocBefore?.resourceScopeId));
      expect(i1DocAfter?.resourceScopeRelation).toBe('OWNED');
      expect(i1DocAfter?.nodes).toEqual(i1DocBefore?.nodes);
      const i1DetailAfter = await queryWorkflowInstance(user.token, i1.id);
      expect(i1DetailAfter?.isolationMode).toBe(i1DetailBefore?.isolationMode);
      expect(i1DetailAfter?.resourceScope?.id).toBe(i1DetailBefore?.resourceScope?.id);
      expect(i1DetailAfter?.nodes).toEqual(i1DetailBefore?.nodes);
      expect((await readScopeByRoot('WORKFLOW', i1.id))?.status).toBe(scope1?.status);

      // 反向：偏好 SHARED 实例不受改为 SUB_WORKER_PREFERRED 影响
      const cfgShared = await makeConfig(user.token, templateId, fake.controllerId, {
        name: 'wcip15-cfg-shared',
        preferredIsolationMode: 'SHARED',
      });
      const i3 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfgShared.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip15-i3',
        }),
      );
      await expectIsolationResult(user.token, i3.id, 'SHARED');
      await updateConfiguredWorkflow(
        user.token,
        cfgShared.id,
        configuredInput({
          name: 'wcip15-cfg-shared',
          controllerId: fake.controllerId,
          preferredIsolationMode: 'SUB_WORKER_PREFERRED',
        }),
      );
      await expectIsolationResult(user.token, i3.id, 'SHARED');
      const i4 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfgShared.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip15-i4',
        }),
      );
      await expectIsolationResult(user.token, i4.id, 'SUB_WORKER');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP16 TEMPLATE/BLANK 来源默认口径保持不变 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fakeCloud = await makeFake(user.token, 'wcip16cloud', {
        type: 'cloud',
        capabilities: SUPPORTED_CAPABILITIES,
      });
      const fakeLocal = await makeFake(user.token, 'wcip16local', {
        type: 'local',
        capabilities: SUPPORTED_CAPABILITIES,
      });
      const wsCloud = await createWorkspace(user.token, fakeCloud.controllerId);
      const wsLocal = await createWorkspace(user.token, fakeLocal.controllerId);
      const templateId = await createWorkflowTemplate(user.token, { name: uniqueName('tpl-wcip16') });
      // 同时存在偏好 SHARED 的已配置工作流，不得参与 TEMPLATE/BLANK 解析
      await makeConfig(user.token, templateId, fakeCloud.controllerId, {
        name: 'wcip16-cloud-shared',
        preferredIsolationMode: 'SHARED',
      });

      // ① TEMPLATE 省略 isolationMode
      const tplCloud = await instantiateWorkflow(
        user.token,
        instantiateInput({
          source: 'TEMPLATE',
          templateId,
          controllerId: fakeCloud.controllerId,
          workingDirectoryId: wsCloud,
          name: 'wcip16-tpl-cloud',
        }),
      );
      await expectIsolationResult(user.token, tplCloud.id, 'SUB_WORKER');
      const tplLocal = await instantiateWorkflow(
        user.token,
        instantiateInput({
          source: 'TEMPLATE',
          templateId,
          controllerId: fakeLocal.controllerId,
          workingDirectoryId: wsLocal,
          name: 'wcip16-tpl-local',
        }),
      );
      await expectIsolationResult(user.token, tplLocal.id, 'SHARED');

      // ② BLANK 省略 isolationMode
      const blankCloud = await instantiateWorkflow(
        user.token,
        instantiateInput({
          source: 'BLANK',
          controllerId: fakeCloud.controllerId,
          workingDirectoryId: wsCloud,
          name: 'wcip16-blank-cloud',
        }),
      );
      await expectIsolationResult(user.token, blankCloud.id, 'SUB_WORKER');
      const blankLocal = await instantiateWorkflow(
        user.token,
        instantiateInput({
          source: 'BLANK',
          controllerId: fakeLocal.controllerId,
          workingDirectoryId: wsLocal,
          name: 'wcip16-blank-local',
        }),
      );
      await expectIsolationResult(user.token, blankLocal.id, 'SHARED');

      // ③ 显式覆盖
      const blankCloudShared = await instantiateWorkflow(
        user.token,
        instantiateInput({
          source: 'BLANK',
          controllerId: fakeCloud.controllerId,
          workingDirectoryId: wsCloud,
          name: 'wcip16-blank-cloud-shared',
          isolationMode: 'SHARED',
        }),
      );
      await expectIsolationResult(user.token, blankCloudShared.id, 'SHARED');
      const blankLocalSub = await instantiateWorkflow(
        user.token,
        instantiateInput({
          source: 'BLANK',
          controllerId: fakeLocal.controllerId,
          workingDirectoryId: wsLocal,
          name: 'wcip16-blank-local-sub',
          isolationMode: 'SUB_WORKER',
        }),
      );
      await expectIsolationResult(user.token, blankLocalSub.id, 'SUB_WORKER');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP17 AUTOMATION 与会话内派生（SESSION）忽略偏好 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId, templateId } = await base('wcip17', {
        type: 'cloud',
        capabilities: SUPPORTED_CAPABILITIES,
      });
      await seedCloudHost(user, fake.controllerId, workspaceId);
      const cfg = await makeConfig(user.token, templateId, fake.controllerId, {
        name: 'wcip17-cfg',
        preferredIsolationMode: 'SUB_WORKER_PREFERRED',
      });

      // ① AUTOMATION：control-plane trigger_workflow 不建域、保持 SHARED
      const globalWorkspaceId = await personalWorkspaceId(user.token);
      const pat = await createPat(user.token, {
        name: `wcip17-pat-${Date.now()}`,
        workspaceIds: [globalWorkspaceId],
        scopes: ['WORKFLOWS_TRIGGER'],
        expiresAt: futureIso(30),
      });
      const client = new McpTestClient(pat.rawToken);
      await client.initialize();
      await client.notifyInitialized();
      const autoResult = await client.callTool('trigger_workflow', {
        workspaceId: globalWorkspaceId,
        configuredWorkflowId: cfg.id,
        controllerId: fake.controllerId,
        projectWorkspaceId: workspaceId,
        name: 'wcip17-auto',
      });
      expect(autoResult.isError, JSON.stringify(autoResult)).toBe(false);
      const autoInstanceId = String(autoResult.data.instanceId);
      const autoInst = await queryWorkflowInstance(user.token, autoInstanceId);
      expect(autoInst.isolationMode).toBe('SHARED');
      expect(autoInst.resourceScope ?? null).toBeNull();
      expect(autoInst.resourceScopeRelation ?? null).toBeNull();
      expect(await readScopeByRoot('WORKFLOW', autoInstanceId)).toBeNull();
      expect(await countScopesForRoot(autoInstanceId)).toBe(0);
      expect(fake.scopeEvents.length).toBe(0);
      await client.deleteSession();

      // ② SESSION：父域为 SUB_WORKER + 配置偏好 SHARED → 继承父域，忽略偏好
      const rootSub = await setupActiveWorkflow(user.token, fake, workspaceId, {
        isolationMode: 'SUB_WORKER',
        name: 'wcip17-root-sub',
      });
      const cfgShared = await makeConfig(user.token, templateId, fake.controllerId, {
        name: 'wcip17-cfg-shared',
        preferredIsolationMode: 'SHARED',
      });
      const childResult = await callAdminTool(
        fake,
        rootSub.aiSessionToken,
        rootSub.aiSessionId,
        'instantiateWorkflowFromConfigured',
        {
          configuredWorkflowId: cfgShared.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip17-child-shared',
          nodes: configuredWorkflowInputNodes(),
        },
      );
      expect(childResult.isError, JSON.stringify(childResult.data)).toBe(false);
      const childId = String(childResult.data.id);
      const child = await queryWorkflowInstance(user.token, childId);
      expect(child.resourceScope?.id).toBe(rootSub.scopeId);
      expect(child.resourceScopeRelation).toBe('INHERITED');
      expect(child.isolationMode).toBe('SUB_WORKER');
      expect(await countScopesForRoot(childId)).toBe(0);

      // ③ SESSION：父域为 SHARED（无父域）+ 配置偏好 SUB_WORKER_PREFERRED → SHARED，忽略偏好
      const rootShared = await setupActiveWorkflow(user.token, fake, workspaceId, {
        isolationMode: 'SHARED',
        name: 'wcip17-root-shared',
      });
      expect(rootShared.instance.resourceScope ?? null).toBeNull();
      const childSharedResult = await callAdminTool(
        fake,
        rootShared.aiSessionToken,
        rootShared.aiSessionId,
        'instantiateWorkflowFromConfigured',
        {
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip17-child-no-parent',
          nodes: configuredWorkflowInputNodes(),
        },
      );
      expect(childSharedResult.isError, JSON.stringify(childSharedResult.data)).toBe(false);
      const childSharedId = String(childSharedResult.data.id);
      const childShared = await queryWorkflowInstance(user.token, childSharedId);
      expect(childShared.isolationMode).toBe('SHARED');
      expect(childShared.resourceScope ?? null).toBeNull();
      expect(childShared.resourceScopeRelation ?? null).toBeNull();
      expect(await countScopesForRoot(childSharedId)).toBe(0);
      expect((await readConfiguredWorkflowDoc(cfg.id))?.preferredIsolationMode).toBe(
        'SUB_WORKER_PREFERRED',
      );
    },
    120_000,
  );
});

describe('WCIP 契约边界、跨租户隔离与编辑后生效（API-WCIP18~21）', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WCIP18 GraphQL 契约非空读模型与非法枚举校验 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId, templateId } = await base('wcip18');
      const db = await getDb();
      const countConfigs = () =>
        db.collection('configuredworkflows').countDocuments({ userId: oid(user.userId) });
      const before = await countConfigs();

      // ① 非法枚举字符串：三个 mutation 均被 GraphQL 拒绝且零副作用
      const invalidEnumMutations: Array<{ query: string; variables: Record<string, unknown>; id?: string }> = [
        {
          query: `mutation C($templateId: ID!, $input: ConfigureWorkflowInput!) {
            configureWorkflow(templateId: $templateId, input: $input) { id }
          }`,
          variables: {
            templateId,
            input: configuredInput({
              name: 'wcip18-invalid-platform',
              controllerId: fake.controllerId,
              preferredIsolationMode: 'INVALID_VALUE',
            }),
          },
        },
        {
          query: `mutation C($input: ConfigureRepoWorkflowInput!) {
            configureRepoWorkflow(input: $input) { id }
          }`,
          variables: {
            input: {
              workingDirectoryId: workspaceId,
              fileName: 'dev-flow.json',
              name: 'wcip18-invalid-repo',
              nodes: repoWorkflowNodes(),
              preferredIsolationMode: 'INVALID_VALUE',
            },
          },
        },
      ];
      for (const mutation of invalidEnumMutations) {
        const err = await gqlError(mutation.query, mutation.variables, user.token);
        expect(err.errors.length).toBeGreaterThan(0);
        expect(`${err.message} ${JSON.stringify(err.errors)}`).toMatch(/INVALID_VALUE|WorkflowIsolationPreference/);
        expect(err.code).not.toBe('INTERNAL_SERVER_ERROR');
      }
      expect(await countConfigs()).toBe(before);

      const valid = await makeConfig(user.token, templateId, fake.controllerId, {
        name: 'wcip18-valid',
        preferredIsolationMode: 'SHARED',
      });
      const invalidUpdate = await gqlError(
        `mutation U($id: ID!, $input: ConfigureWorkflowInput!) {
          updateConfiguredWorkflow(id: $id, input: $input) { id }
        }`,
        {
          id: valid.id,
          input: configuredInput({
            name: 'wcip18-invalid-update',
            controllerId: fake.controllerId,
            preferredIsolationMode: 'INVALID_VALUE',
          }),
        },
        user.token,
      );
      expect(invalidUpdate.errors.length).toBeGreaterThan(0);
      expect(`${invalidUpdate.message} ${JSON.stringify(invalidUpdate.errors)}`).toMatch(
        /INVALID_VALUE|WorkflowIsolationPreference/,
      );
      expect((await readConfiguredWorkflowDoc(valid.id))?.preferredIsolationMode).toBe('SHARED');
      expect((await readConfiguredWorkflowDoc(valid.id))?.name).toBe('wcip18-valid');

      // ② 存量缺失/null 文档读取非空归一
      const legacyMissingId = await insertLegacyConfiguredWorkflow(user, {
        controllerId: fake.controllerId,
        name: 'wcip18-legacy-missing',
        nodes: configuredWorkflowInputNodes(),
      });
      const legacyNullId = await insertLegacyConfiguredWorkflow(user, {
        controllerId: fake.controllerId,
        name: 'wcip18-legacy-null',
        nodes: configuredWorkflowInputNodes(),
        includePreference: true,
        preferredIsolationMode: null,
      });
      for (const id of [legacyMissingId, legacyNullId]) {
        const detail = await queryConfiguredWorkflow(user.token, id);
        expect(detail?.preferredIsolationMode).toBe('SUB_WORKER_PREFERRED');
      }
      const list = await queryConfiguredWorkflows(user.token, fake.controllerId);
      expect(list.find((item) => item.id === legacyMissingId)?.preferredIsolationMode).toBe(
        'SUB_WORKER_PREFERRED',
      );
      expect(list.find((item) => item.id === legacyNullId)?.preferredIsolationMode).toBe(
        'SUB_WORKER_PREFERRED',
      );

      // ③ 两个合法枚举值均可写入/读取
      for (const preference of ['SUB_WORKER_PREFERRED', 'SHARED'] as const) {
        const cfg = await makeConfig(user.token, templateId, fake.controllerId, {
          name: `wcip18-${preference}`,
          preferredIsolationMode: preference,
        });
        expect(cfg.preferredIsolationMode).toBe(preference);
        expect((await queryConfiguredWorkflow(user.token, cfg.id))?.preferredIsolationMode).toBe(
          preference,
        );
      }
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP19 跨用户/跨租户实例化隔离与能力读取归属 (需 MONGODB_URI)',
    async () => {
      const userA = await createUser();
      const fakeA = await makeFake(userA.token, 'wcip19a', {
        type: 'cloud',
        capabilities: UNSUPPORTED_CAPABILITIES,
      });
      const workspaceA = await createWorkspace(userA.token, fakeA.controllerId);
      const templateA = await createWorkflowTemplate(userA.token, { name: uniqueName('tpl-wcip19a') });
      const configA = await makeConfig(userA.token, templateA, fakeA.controllerId, {
        name: 'wcip19-a-cfg',
      });
      const configADocBefore = configuredDocSnapshot(await readConfiguredWorkflowDoc(configA.id));

      const userB = await createUser();
      const fakeB = await makeFake(userB.token, 'wcip19b', {
        type: 'cloud',
        capabilities: SUPPORTED_CAPABILITIES,
      });
      const workspaceB = await createWorkspace(userB.token, fakeB.controllerId);
      const templateB = await createWorkflowTemplate(userB.token, { name: uniqueName('tpl-wcip19b') });
      const configB = await makeConfig(userB.token, templateB, fakeB.controllerId, {
        name: 'wcip19-b-cfg',
      });

      const bInstancesBefore = await countUserDocs('workflowinstances', userB.userId);
      const bScopesBefore = await countUserDocs('resourcescopes', userB.userId);
      const fakeAEventsBefore = fakeA.events.length;
      const fakeAStartsBefore = fakeA.starts.length;

      // ① B 用 A 的 configuredWorkflowId + B 自己的控制器/工作目录
      const err1 = await gqlError(
        `mutation I($input: InstantiateWorkflowInput!) { instantiateWorkflow(input: $input) { id } }`,
        {
          input: instantiateInput({
            source: 'CONFIGURED',
            configuredWorkflowId: configA.id,
            controllerId: fakeB.controllerId,
            workingDirectoryId: workspaceB,
            name: 'wcip19-cross-1',
          }),
        },
        userB.token,
      );
      expect(err1.message).toBe('已配置工作流不存在或无权限');

      // ② B 用 A 的 configuredWorkflowId + A 的 controllerId + B 的工作目录
      const err2 = await gqlError(
        `mutation I($input: InstantiateWorkflowInput!) { instantiateWorkflow(input: $input) { id } }`,
        {
          input: instantiateInput({
            source: 'CONFIGURED',
            configuredWorkflowId: configA.id,
            controllerId: fakeA.controllerId,
            workingDirectoryId: workspaceB,
            name: 'wcip19-cross-2',
          }),
        },
        userB.token,
      );
      expect([
        '已配置工作流不存在或无权限',
        '控制器不存在或不属于当前用户',
        '工作目录不存在、无权限或不属于该控制器',
      ]).toContain(err2.message);

      // ③ B 用自身配置/控制器探测 A 的控制器能力上下文
      const err3 = await gqlError(
        `mutation I($input: InstantiateWorkflowInput!) { instantiateWorkflow(input: $input) { id } }`,
        {
          input: instantiateInput({
            source: 'BLANK',
            controllerId: fakeA.controllerId,
            workingDirectoryId: workspaceB,
            name: 'wcip19-cross-3',
          }),
        },
        userB.token,
      );
      expect([
        '已配置工作流不存在或无权限',
        '控制器不存在或不属于当前用户',
        '工作目录不存在、无权限或不属于该控制器',
      ]).toContain(err3.message);

      expect(await countUserDocs('workflowinstances', userB.userId)).toBe(bInstancesBefore);
      expect(await countUserDocs('resourcescopes', userB.userId)).toBe(bScopesBefore);
      expect(fakeA.events.length).toBe(fakeAEventsBefore);
      expect(fakeA.starts.length).toBe(fakeAStartsBefore);
      expect(configuredDocSnapshot(await readConfiguredWorkflowDoc(configA.id))).toEqual(configADocBefore);

      // B 自己的合法实例化按 B 控制器 supported=true 正常解析为 SUB_WORKER
      const bInst = await instantiateWorkflow(
        userB.token,
        instantiateInput({
          source: 'CONFIGURED',
          configuredWorkflowId: configB.id,
          controllerId: fakeB.controllerId,
          workingDirectoryId: workspaceB,
          name: 'wcip19-b-legal',
        }),
      );
      await expectIsolationResult(userB.token, bInst.id, 'SUB_WORKER');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP20 编辑保存后后续实例化使用新配置、旧实例不变、删除配置不影响旧实例 (需 MONGODB_URI)',
    async () => {
      const { user, fake, workspaceId, templateId } = await base('wcip20', {
        type: 'cloud',
        capabilities: SUPPORTED_CAPABILITIES,
      });
      const cfg = await makeConfig(user.token, templateId, fake.controllerId, {
        name: 'wcip20-cfg-old',
        nodes: configuredWorkflowInputNodes({ execPrompts: ['旧提示词'] }),
        preferredIsolationMode: 'SUB_WORKER_PREFERRED',
      });
      const i1 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip20-i1',
          nodes: configuredWorkflowInputNodes({ execPrompts: ['旧提示词'] }),
        }),
      );
      await expectIsolationResult(user.token, i1.id, 'SUB_WORKER');
      const i1DocBefore = await readWorkflowDoc(i1.id);
      const i1DetailBefore = await queryWorkflowInstance(user.token, i1.id);

      const newNodes = configuredWorkflowInputNodes({
        execPrompts: ['新提示词'],
        execName: '新执行节点名',
      });
      const updated = await updateConfiguredWorkflow(
        user.token,
        cfg.id,
        configuredInput({
          name: 'wcip20-cfg-new',
          controllerId: fake.controllerId,
          nodes: newNodes,
          preferredIsolationMode: 'SHARED',
        }),
      );
      expect(updated.name).toBe('wcip20-cfg-new');
      expect(updated.preferredIsolationMode).toBe('SHARED');
      const updatedDoc = await readConfiguredWorkflowDoc(cfg.id);
      expect(updatedDoc?.name).toBe('wcip20-cfg-new');
      expect(updatedDoc?.preferredIsolationMode).toBe('SHARED');
      expect(updatedDoc?.nodes.find((n: any) => n.nodeKey === 'exec')?.prompts).toEqual(['新提示词']);

      const i2 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: cfg.id,
          controllerId: fake.controllerId,
          workingDirectoryId: workspaceId,
          name: 'wcip20-i2',
          nodes: newNodes,
        }),
      );
      await expectIsolationResult(user.token, i2.id, 'SHARED');
      const i2Doc = await readWorkflowDoc(i2.id);
      expect(i2Doc?.nodes.find((n: any) => n.nodeKey === 'exec')?.prompts).toEqual(['新提示词']);
      expect(i2Doc?.nodes.find((n: any) => n.nodeKey === 'exec')?.name).toBe('新执行节点名');

      // I1 快照自包含，不受编辑追溯影响
      const i1DocAfterEdit = await readWorkflowDoc(i1.id);
      expect(i1DocAfterEdit?.name).toBe(i1DocBefore?.name);
      expect(i1DocAfterEdit?.nodes).toEqual(i1DocBefore?.nodes);
      expect(i1DocAfterEdit?.isolationMode).toBe('SUB_WORKER');
      expect(String(i1DocAfterEdit?.resourceScopeId)).toBe(String(i1DocBefore?.resourceScopeId));

      // 删除配置后旧实例仍可查询、配置查询返回 null
      await deleteConfiguredWorkflow(user.token, cfg.id);
      expect(await queryConfiguredWorkflow(user.token, cfg.id)).toBeNull();
      const i1Detail = await queryWorkflowInstance(user.token, i1.id);
      const i2Detail = await queryWorkflowInstance(user.token, i2.id);
      expect(i1Detail?.isolationMode).toBe('SUB_WORKER');
      expect(i1Detail?.nodes).toEqual(i1DetailBefore?.nodes);
      expect(i1Detail?.resourceScope?.status).toBe('NONE');
      expect(i2Detail?.isolationMode).toBe('SHARED');
      expect(i2Detail?.nodes.find((n: any) => n.nodeKey === 'exec')?.prompts).toEqual(['新提示词']);
      expect(i2Detail?.resourceScope ?? null).toBeNull();
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WCIP21 存量缺失偏好记录实例化按默认 SUB_WORKER_PREFERRED 语义解析 (需 MONGODB_URI)',
    async () => {
      const user = await createUser();
      const fakeC1 = await makeFake(user.token, 'wcip21c1', {
        type: 'cloud',
        capabilities: SUPPORTED_CAPABILITIES,
      });
      const fakeC2 = await makeFake(user.token, 'wcip21c2', {
        type: 'cloud',
        capabilities: UNSUPPORTED_CAPABILITIES,
      });
      const workspaceC1 = await createWorkspace(user.token, fakeC1.controllerId);
      const workspaceC2 = await createWorkspace(user.token, fakeC2.controllerId);
      const legacyC1 = await insertLegacyConfiguredWorkflow(user, {
        controllerId: fakeC1.controllerId,
        name: 'wcip21-legacy-c1',
        nodes: configuredWorkflowInputNodes(),
      });
      const legacyC2 = await insertLegacyConfiguredWorkflow(user, {
        controllerId: fakeC2.controllerId,
        name: 'wcip21-legacy-c2',
        nodes: configuredWorkflowInputNodes(),
      });

      const i1 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: legacyC1,
          controllerId: fakeC1.controllerId,
          workingDirectoryId: workspaceC1,
          name: 'wcip21-i1',
        }),
      );
      await expectIsolationResult(user.token, i1.id, 'SUB_WORKER');

      const i2 = await instantiateWorkflow(
        user.token,
        instantiateInput({
          configuredWorkflowId: legacyC2,
          controllerId: fakeC2.controllerId,
          workingDirectoryId: workspaceC2,
          name: 'wcip21-i2',
        }),
      );
      await expectIsolationResult(user.token, i2.id, 'SHARED');
      expect(fakeC2.scopeEvents.length).toBe(0);

      // 不要求/不产生 DB 回填迁移
      expect((await readConfiguredWorkflowDoc(legacyC1))?.preferredIsolationMode).toBeUndefined();
      expect((await readConfiguredWorkflowDoc(legacyC2))?.preferredIsolationMode).toBeUndefined();
    },
    60_000,
  );
});
