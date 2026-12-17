import { afterAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import {
  ADMIN_API_URL,
  HAS_ADMIN_API,
  HAS_MONGO,
  HAS_REDIS,
  HOME_DIR,
  adminInternalRequest,
  addTeamMember,
  browseFolder,
  clearWorkingDirectories,
  closeDb,
  closeRedis,
  controlPlaneCall,
  configureRepoWorkflow,
  continueWorkflowInstance,
  createConfiguredWorkflow,
  createFolder,
  createFrontUser,
  createIssuesLinkage,
  createPat,
  createSession,
  createTeamWorkspaceFixture,
  createWorkflowTemplateAndConfigured,
  createWorkgroup,
  createWorkgroupWithOrchestrator,
  callPlatformTool,
  createWorkingDirectory,
  createWorkingDirectoryLegacy,
  defaultWorkflowNodes,
  deleteWorktree,
  deleteWorkingDirectory,
  detectGitRepo,
  getHomeDirectory,
  gql,
  gqlError,
  gqlRaw,
  homeOverview,
  importHistorySessions,
  initGitRepo,
  instantiateWorkflow,
  insertLegacyDoc,
  legacyArchiveImpact,
  legacyWorkspaceWorktrees,
  listHistorySessions,
  listMcpServerTools,
  personalWorkspaceId,
  queryCloudHost,
  queryIssuesLinkages,
  querySession,
  querySessions,
  queryVisibleWorkingDirectories,
  queryWorkflowInstance,
  queryWorkflowInstances,
  queryWorkgroup,
  queryWorkgroupSummaries,
  queryWorkingDirectories,
  readDb,
  readMcpServerResource,
  readDocs,
  redisDel,
  redisGet,
  redisSet,
  registerFakeController,
  repoKnowledgeBaseHosts,
  repoKnowledgeBases,
  repoWorkflowTemplates,
  seedCloudHost,
  seedGithubRepoAccess,
  setDefaultBranch,
  setFakeWorktrees,
  setupWorkflowAdminSession,
  startMockGithubLabelsServer,
  toggleWorkingDirectory,
  updateDbDoc,
  updateIssuesLinkage,
  workingDirectoryArchiveImpact,
  workingDirectoryWorktrees,
  waitFor,
  type MockGithubLabelsServer,
  type WdcFakeController,
} from './working-directory-cloud-container-support.js';

const createdFakes: WdcFakeController[] = [];
const githubMocks: MockGithubLabelsServer[] = [];

function track(fake: WdcFakeController): WdcFakeController {
  createdFakes.push(fake);
  return fake;
}

async function withController(
  token: string,
  tag: string,
  opts: Parameters<typeof registerFakeController>[2] = {},
) {
  const fake = track(await registerFakeController(token, tag, { isGitRepo: true, ...opts }));
  return fake;
}

const FORBIDDEN_TERMS = ['云电脑', '云主机', '项目工作区', '控制器工作区'];

function expectNoForbiddenTerms(text: string, label: string) {
  for (const term of FORBIDDEN_TERMS) {
    expect(text, `${label} 不得包含旧称 ${term}`).not.toContain(term);
  }
}

async function createTeamUser(adminToken: string, team: { tenantId: string; globalWorkspaceId: string }) {
  const member = await createFrontUser();
  await addTeamMember(team.tenantId, member.username, 'developer');
  return member;
}

async function addWorkspaceMember(
  token: string,
  workspaceId: string,
  userId: string,
  headers: Record<string, string>,
) {
  return gql<any>(
    `mutation($workspaceId: ID!, $userId: ID!) { addTenantWorkspaceMember(workspaceId: $workspaceId, userId: $userId) { id memberCount } }`,
    { workspaceId, userId },
    token,
    headers,
  );
}

async function markControllerOffline(fake: WdcFakeController): Promise<void> {
  fake.disconnect();
  await updateDbDoc(
    'controllers',
    { _id: new mongoose.Types.ObjectId(fake.controllerId) },
    { $set: { status: 'offline' } },
  );
}

async function countDocs(collection: string, filter: Record<string, unknown> = {}): Promise<number> {
  const db = await readDb();
  return db.collection(collection).countDocuments(filter as never);
}

async function queryConfiguredWorkflow(token: string, id: string): Promise<any> {
  return (await gql<any>(
    `query($id: ID!) { configuredWorkflow(id: $id) { id name sourceWorkingDirectoryId sourceWorkspaceId resourceWorkspaceId controllerId } }`,
    { id },
    token,
  )).configuredWorkflow;
}

afterAll(async () => {
  for (const fake of createdFakes) fake.stop();
  for (const mock of githubMocks) await mock.close().catch(() => undefined);
  await closeDb();
  await closeRedis();
});

describe('API-WDC1~3 工作目录 canonical / 旧别名 / 错误码', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WDC1 canonical GraphQL 工作目录生命周期与双集合写入 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc1');
      const path = `${HOME_DIR}/project-a`;
      const created = await createWorkingDirectory(user.token, fake.controllerId, path);
      expect(created).toMatchObject({
        controllerId: fake.controllerId,
        name: 'project-a',
        path,
        isEnabled: true,
      });
      expect(created.id).toBeTruthy();
      expect(typeof created.createdAt).toBe('string');
      expect(typeof created.updatedAt).toBe('string');
      const list = await queryWorkingDirectories(user.token, fake.controllerId);
      expect(list.map((row) => row.id)).toContain(created.id);
      const visible = await queryVisibleWorkingDirectories(user.token);
      expect(visible.map((row) => row.id)).toContain(created.id);

      const db = await readDb();
      const oid = new mongoose.Types.ObjectId(created.id);
      const canonical = await db.collection('workingdirectories').findOne({ _id: oid });
      const legacy = await db.collection('controllerworkspaces').findOne({ _id: oid });
      expect(canonical).toMatchObject({ name: 'project-a', path, isEnabled: true });
      expect(legacy).toMatchObject({ name: 'project-a', path, isEnabled: true });
      expect(String(canonical?._id)).toBe(String(legacy?._id));
      const indexes = await db.collection('workingdirectories').indexes();
      expect(
        indexes.some(
          (idx) =>
            idx.name === 'userId_1_controllerId_1' ||
            JSON.stringify(idx.key) === JSON.stringify({ userId: 1, controllerId: 1 }),
        ),
      ).toBe(true);

      const toggled = await toggleWorkingDirectory(user.token, created.id);
      expect(toggled.isEnabled).toBe(false);
      expect((await db.collection('workingdirectories').findOne({ _id: oid }))?.isEnabled).toBe(false);
      expect((await db.collection('controllerworkspaces').findOne({ _id: oid }))?.isEnabled).toBe(false);
      const branched = await setDefaultBranch(user.token, created.id, 'main');
      expect(branched.defaultBranch).toBe('main');
      expect((await db.collection('workingdirectories').findOne({ _id: oid }))?.defaultBranch).toBe('main');
      expect((await db.collection('controllerworkspaces').findOne({ _id: oid }))?.defaultBranch).toBe('main');
      expect(await workingDirectoryArchiveImpact(user.token, created.id)).toBe(0);

      expect(await deleteWorkingDirectory(user.token, created.id)).toBe(true);
      expect((await queryWorkingDirectories(user.token, fake.controllerId)).map((r) => r.id)).not.toContain(created.id);
      expect(await db.collection('workingdirectories').findOne({ _id: oid })).toBeNull();
      expect(await db.collection('controllerworkspaces').findOne({ _id: oid })).toBeNull();
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC2 旧 GraphQL 别名兼容映射与同 _id 双写 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc2');
      const legacy = await createWorkingDirectoryLegacy(user.token, fake.controllerId, `${HOME_DIR}/legacy-proj`);
      expect(legacy).toMatchObject({ controllerId: fake.controllerId, name: 'legacy-proj', isEnabled: true });
      const db = await readDb();
      const oid = new mongoose.Types.ObjectId(legacy.id);
      expect(await db.collection('workingdirectories').findOne({ _id: oid })).toBeTruthy();
      expect(await db.collection('controllerworkspaces').findOne({ _id: oid })).toBeTruthy();

      const legacyList = await gql<any>(
        `query($controllerId: ID!) { controllerWorkspaces(controllerId: $controllerId) { id name path isEnabled defaultBranch } }`,
        { controllerId: fake.controllerId },
        user.token,
      );
      expect(legacyList.controllerWorkspaces.map((r: any) => r.id)).toContain(legacy.id);
      const allLegacy = await gql<any>(`query { workspaces { id name } }`, undefined, user.token);
      expect(allLegacy.workspaces.map((r: any) => r.id)).toContain(legacy.id);
      const toggled = await gql<any>(
        `mutation($id: ID!) { toggleWorkspace(id: $id) { id isEnabled } }`,
        { id: legacy.id },
        user.token,
      );
      expect(toggled.toggleWorkspace.isEnabled).toBe(false);
      await gql(
        `mutation($id: ID!) { setWorkspaceDefaultBranch(id: $id, defaultBranch: "main") { id defaultBranch } }`,
        { id: legacy.id },
        user.token,
      );
      const canonical = (await queryWorkingDirectories(user.token, fake.controllerId)).find(
        (r) => r.id === legacy.id,
      );
      expect(canonical).toMatchObject({ isEnabled: false, defaultBranch: 'main' });
      expect((await db.collection('workingdirectories').findOne({ _id: oid }))?.defaultBranch).toBe('main');
      expect((await db.collection('controllerworkspaces').findOne({ _id: oid }))?.defaultBranch).toBe('main');

      // 再建一条用于 archive impact 与 legacy 查询同值
      const legacy2 = await createWorkingDirectoryLegacy(user.token, fake.controllerId, `${HOME_DIR}/legacy-proj-2`);
      const impactNew = await workingDirectoryArchiveImpact(user.token, legacy2.id);
      const impactOld = await legacyArchiveImpact(user.token, legacy2.id);
      expect(impactOld.sessionCount).toBe(impactNew);
      expect(await workingDirectoryArchiveImpact(user.token, legacy.id)).toBe(0);
      expect(await legacyArchiveImpact(user.token, legacy.id)).toEqual({ sessionCount: 0 });
      expect(
        await gql<any>(
          `mutation($controllerId: ID!) { clearWorkspaces(controllerId: $controllerId) }`,
          { controllerId: fake.controllerId },
          user.token,
        ),
      ).toEqual({ clearWorkspaces: true });
      expect(
        await db.collection('workingdirectories').countDocuments({ controllerId: new mongoose.Types.ObjectId(fake.controllerId) }),
      ).toBe(0);
      expect(
        await db.collection('controllerworkspaces').countDocuments({ controllerId: new mongoose.Types.ObjectId(fake.controllerId) }),
      ).toBe(0);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC3 canonical 错误码/文案与旧别名错误兼容 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc3');
      const path = `${HOME_DIR}/dup-proj`;
      const first = await createWorkingDirectory(user.token, fake.controllerId, path);
      const countBeforeDup = await countDocs('workingdirectories', {
        controllerId: new mongoose.Types.ObjectId(fake.controllerId),
      });
      const dup = await gqlError(
        `mutation($input: CreateWorkingDirectoryInput!) { createWorkingDirectory(input: $input) { id } }`,
        { input: { controllerId: fake.controllerId, path } },
        user.token,
      );
      expect(dup.message).toBe('Working directory already exists');
      expect(dup.code).toBe('WORKING_DIRECTORY_ALREADY_EXISTS');
      expect(
        await countDocs('workingdirectories', {
          controllerId: new mongoose.Types.ObjectId(fake.controllerId),
        }),
      ).toBe(countBeforeDup);

      const missing = await gqlError(
        `query($controllerId: ID!, $workingDirectoryId: ID) { detectGitRepo(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId) { isGitRepo } }`,
        { controllerId: fake.controllerId, workingDirectoryId: new mongoose.Types.ObjectId().toString() },
        user.token,
      );
      expect(missing.message).toBe('Working directory not found');
      expect(missing.code).toBe('WORKING_DIRECTORY_NOT_FOUND');

      const legacyDup = await gqlError(
        `mutation($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id } }`,
        { input: { controllerId: fake.controllerId, path } },
        user.token,
      );
      expect(legacyDup.message).toBe('Workspace already exists');
      expect(legacyDup.code).toBe('WORKING_DIRECTORY_ALREADY_EXISTS');
      const missingId = new mongoose.Types.ObjectId().toString();
      const legacyMissing = await gqlError(
        `mutation($id: ID!) { toggleWorkspace(id: $id) { id } }`,
        { id: missingId },
        user.token,
      );
      expect(legacyMissing.message).toBe('Workspace not found');
      expect(legacyMissing.code).toBe('WORKING_DIRECTORY_NOT_FOUND');
      const legacyMissingBranch = await gqlError(
        `mutation($id: ID!) { setWorkspaceDefaultBranch(id: $id, defaultBranch: "main") { id } }`,
        { id: missingId },
        user.token,
      );
      expect(legacyMissingBranch.message).toBe('Workspace not found');
      expect(legacyMissingBranch.code).toBe('WORKING_DIRECTORY_NOT_FOUND');

      // 通过正常 API 创建到第 10 个，再验证 canonical 与 legacy 上限错误
      for (let i = 1; i < 10; i += 1) {
        await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/limit-${i}`);
      }
      expect(await countDocs('workingdirectories', { controllerId: new mongoose.Types.ObjectId(fake.controllerId) })).toBe(10);
      const limitErr = await gqlError(
        `mutation($input: CreateWorkingDirectoryInput!) { createWorkingDirectory(input: $input) { id } }`,
        { input: { controllerId: fake.controllerId, path: `${HOME_DIR}/limit-over` } },
        user.token,
      );
      expect(limitErr.message).toBe('Maximum working directories reached');
      expect(limitErr.code).toBe('WORKING_DIRECTORY_LIMIT_REACHED');
      const legacyLimitErr = await gqlError(
        `mutation($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id } }`,
        { input: { controllerId: fake.controllerId, path: `${HOME_DIR}/limit-legacy-over` } },
        user.token,
      );
      expect(legacyLimitErr.message).toBe('Maximum workspaces reached');
      expect(legacyLimitErr.code).toBe('WORKING_DIRECTORY_LIMIT_REACHED');
      expect(await countDocs('workingdirectories', { controllerId: new mongoose.Types.ObjectId(fake.controllerId) })).toBe(10);
      expect(first.id).toBeTruthy();
    },
    90_000,
  );
});

describe('API-WDC4~8 入参归一矩阵与读模型', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WDC4 CreateSessionInput 归一：仅新/仅旧/同值/冲突/缺失 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc4');
      const w1 = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/sess-a`);
      const w2 = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/sess-b`);
      const tenantWs = await personalWorkspaceId(user.token);

      const onlyNew = await createSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w1.id,
      });
      const onlyOld = await createSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workspaceId: w1.id,
      });
      const same = await createSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w1.id,
        workspaceId: w1.id,
      });
      for (const s of [onlyNew, onlyOld, same]) {
        expect(s.workingDirectoryId).toBe(w1.id);
      }
      const db = await readDb();
      for (const s of [onlyNew, onlyOld, same]) {
        const row = await db.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(s.id) });
        expect(String(row?.workingDirectoryId)).toBe(w1.id);
        expect(String(row?.controllerWorkspaceId)).toBe(w1.id);
        expect(String(row?.workspaceId)).toBe(tenantWs);
        expect(String(row?.workspaceId)).not.toBe(w1.id);
      }
      const sessionCountBefore = await countDocs('sessions', {
        userId: new mongoose.Types.ObjectId(user.userId),
      });
      const conflict = await gqlError(
        `mutation($input: CreateSessionInput!) { createSession(input: $input) { session { id } } }`,
        {
          input: {
            controllerId: fake.controllerId,
            acpServerType: 'opencode',
            workingDirectoryId: w1.id,
            workspaceId: w2.id,
          },
        },
        user.token,
      );
      expect(conflict.code).toBe('BAD_USER_INPUT');
      expect(conflict.message).toContain('workingDirectoryId');
      expect(conflict.message).not.toContain(w1.id);
      expect(conflict.message).not.toContain(w2.id);
      const missing = await gqlError(
        `mutation($input: CreateSessionInput!) { createSession(input: $input) { session { id } } }`,
        { input: { controllerId: fake.controllerId, acpServerType: 'opencode' } },
        user.token,
      );
      expect(missing.code).toBe('BAD_USER_INPUT');
      expect(missing.message).toContain('workingDirectoryId');
      expect(
        await countDocs('sessions', { userId: new mongoose.Types.ObjectId(user.userId) }),
      ).toBe(sessionCountBefore);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC5 HomeOverview workingDirectories / workspaces / workspaceContext 与 worktrees (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc5');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/home-a`);
      const wtPath = `${HOME_DIR}/home-a/.wt`;
      setFakeWorktrees(fake, [{ path: wtPath, branch: 'feat' }]);
      const offlineFake = await withController(user.token, 'wdc5-offline');
      const wOff = await createWorkingDirectory(user.token, offlineFake.controllerId, `${HOME_DIR}/home-off`);
      offlineFake.disconnect();
      await updateDbDoc(
        'controllers',
        { _id: new mongoose.Types.ObjectId(offlineFake.controllerId) },
        { $set: { status: 'offline' } },
      );
      const overview = await homeOverview(user.token);
      const ids = overview.workingDirectories.map((r: any) => r.id);
      expect(ids).toContain(w.id);
      expect(ids).not.toContain(wOff.id);
      const legacyIds = overview.workspaces.map((r: any) => r.id);
      expect(legacyIds).toEqual(ids);
      expect(overview.workingDirectories.find((r: any) => r.id === w.id)).toMatchObject({ name: 'home-a' });
      expect(overview.workspaceContext.myWorkspaces.length).toBeGreaterThan(0);
      for (const ws of overview.workspaceContext.myWorkspaces) {
        expect(typeof ws.id).toBe('string');
        expect(typeof ws.type).toBe('string');
        expect(ws.id).not.toBe(w.id);
      }
      const wd = overview.workingDirectories.find((r: any) => r.id === w.id);
      expect(wd.worktrees.some((entry: any) => entry.path === wtPath && entry.branch === 'feat')).toBe(true);
      expect(Array.isArray(wd.worktrees[0].sessions)).toBe(true);
      expect(typeof wd.worktrees[0].sessionCount).toBe('number');
      const visibleAfter = await queryVisibleWorkingDirectories(user.token);
      expect(visibleAfter.map((r) => r.id)).not.toContain(wOff.id);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC6 工作流与工作组 GraphQL 入参归一矩阵与 DB 双写 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fakeA = await withController(user.token, 'wdc6-a');
      const fakeB = await withController(user.token, 'wdc6-b');
      const w1 = await createWorkingDirectory(user.token, fakeA.controllerId, `${HOME_DIR}/wf-a`);
      const w2 = await createWorkingDirectory(user.token, fakeA.controllerId, `${HOME_DIR}/wf-b`);
      const w2B = await createWorkingDirectory(user.token, fakeB.controllerId, `${HOME_DIR}/wf-c`);
      const tenantWs = await personalWorkspaceId(user.token);
      const db = await readDb();

      // ConfigureRepoWorkflow Required group
      const repoBase = { fileName: 'dev.json', name: 'wdc-repo', nodes: defaultWorkflowNodes() };
      const cfgNew = await configureRepoWorkflow(user.token, { ...repoBase, workingDirectoryId: w1.id });
      const cfgOld = await configureRepoWorkflow(user.token, { ...repoBase, name: 'wdc-repo-old', workspaceId: w1.id });
      const cfgSame = await configureRepoWorkflow(user.token, {
        ...repoBase,
        name: 'wdc-repo-same',
        workingDirectoryId: w1.id,
        workspaceId: w1.id,
      });
      for (const cfg of [cfgNew, cfgOld, cfgSame]) {
        expect(cfg.sourceWorkingDirectoryId).toBe(w1.id);
        expect(cfg.sourceWorkspaceId).toBe(w1.id);
        expect(cfg.resourceWorkspaceId).toBe(tenantWs);
        expect(cfg.resourceWorkspaceId).not.toBe(w1.id);
        const row = await db.collection('configuredworkflows').findOne({ _id: new mongoose.Types.ObjectId(cfg.id) });
        expect(String(row?.sourceWorkingDirectoryId)).toBe(w1.id);
        expect(String(row?.sourceWorkspaceId)).toBe(w1.id);
        expect(String(row?.resourceWorkspaceId)).toBe(tenantWs);
      }
      const cfgCountBefore = await countDocs('configuredworkflows', {
        userId: new mongoose.Types.ObjectId(user.userId),
      });
      for (const badInput of [
        { ...repoBase, workingDirectoryId: w1.id, workspaceId: w2.id },
        { ...repoBase },
      ]) {
        const err = await gqlError(
          `mutation($input: ConfigureRepoWorkflowInput!) { configureRepoWorkflow(input: $input) { id } }`,
          { input: badInput },
          user.token,
        );
        expect(err.code).toBe('BAD_USER_INPUT');
      }
      expect(
        await countDocs('configuredworkflows', { userId: new mongoose.Types.ObjectId(user.userId) }),
      ).toBe(cfgCountBefore);

      // InstantiateWorkflow Required group
      const wfBase = { source: 'BLANK', controllerId: fakeA.controllerId, name: 'wdc-wf', nodes: defaultWorkflowNodes() };
      const instNew = await instantiateWorkflow(user.token, { ...wfBase, workingDirectoryId: w1.id });
      const instOld = await instantiateWorkflow(user.token, { ...wfBase, name: 'wdc-wf-old', workspaceId: w1.id });
      const instSame = await instantiateWorkflow(user.token, {
        ...wfBase,
        name: 'wdc-wf-same',
        workingDirectoryId: w1.id,
        workspaceId: w1.id,
      });
      for (const inst of [instNew, instOld, instSame]) {
        expect(inst.workingDirectoryId).toBe(w1.id);
        expect(inst.workspaceId).toBe(w1.id);
        expect(inst.workingDirectory.id).toBe(w1.id);
        expect(inst.resourceWorkspaceId).toBe(tenantWs);
        const row = await db.collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(inst.id) });
        expect(String(row?.workingDirectoryId)).toBe(w1.id);
        expect(String(row?.workspaceId)).toBe(w1.id);
        expect(String(row?.resourceWorkspaceId)).toBe(tenantWs);
      }
      const instCountBefore = await countDocs('workflowinstances', {
        userId: new mongoose.Types.ObjectId(user.userId),
      });
      for (const badInput of [
        { ...wfBase, workingDirectoryId: w1.id, workspaceId: w2.id },
        { ...wfBase },
      ]) {
        const err = await gqlError(
          `mutation($input: InstantiateWorkflowInput!) { instantiateWorkflow(input: $input) { id } }`,
          { input: badInput },
          user.token,
        );
        expect(err.code).toBe('BAD_USER_INPUT');
      }
      expect(
        await countDocs('workflowinstances', { userId: new mongoose.Types.ObjectId(user.userId) }),
      ).toBe(instCountBefore);

      // CreateWorkgroup Required group
      const groupBase = {
        name: 'wdc-group',
        goal: 'test',
        controllerId: fakeA.controllerId,
        acpServerType: 'opencode',
        worktreeMode: 'NONE',
      };
      const gNew = await createWorkgroup(user.token, { ...groupBase, workingDirectoryId: w1.id });
      const gOld = await createWorkgroup(user.token, { ...groupBase, name: 'wdc-group-old', controllerWorkspaceId: w1.id });
      const gSame = await createWorkgroup(user.token, {
        ...groupBase,
        name: 'wdc-group-same',
        workingDirectoryId: w1.id,
        controllerWorkspaceId: w1.id,
      });
      for (const g of [gNew, gOld, gSame]) {
        expect(g.workingDirectory.id).toBe(w1.id);
        expect(g.workspaceId).toBe(tenantWs);
        expect(g.workspaceId).not.toBe(w1.id);
        const row = await db.collection('workgroups').findOne({ _id: new mongoose.Types.ObjectId(g.id) });
        expect(String(row?.workingDirectoryId)).toBe(w1.id);
        expect(String(row?.controllerWorkspaceId)).toBe(w1.id);
        expect(String(row?.workspaceId)).toBe(tenantWs);
      }
      const groupCountBefore = await countDocs('workgroups', {
        userId: new mongoose.Types.ObjectId(user.userId),
      });
      for (const badInput of [
        { ...groupBase, workingDirectoryId: w1.id, controllerWorkspaceId: w2.id },
        { ...groupBase },
      ]) {
        const err = await gqlError(
          `mutation($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
          { input: badInput },
          user.token,
        );
        expect(err.code).toBe('BAD_USER_INPUT');
      }
      expect(
        await countDocs('workgroups', { userId: new mongoose.Types.ObjectId(user.userId) }),
      ).toBe(groupCountBefore);

      // ContinueWorkflowInstance Required group: 仅新/仅旧/同值成功 + 双写 + history；冲突/缺失零副作用
      const makeInstance = async (name: string) =>
        instantiateWorkflow(user.token, { ...wfBase, name, workingDirectoryId: w1.id });
      const aiNode = (inst: any) => inst.nodes.find((n: any) => n.type === 'AI');
      const contCases = [
        { mode: 'new' as const, targetDir: w2B },
        { mode: 'old' as const, targetDir: w2B },
        { mode: 'same' as const, targetDir: w2B },
      ];
      const contInstances = [] as Array<{ inst: any; mode: 'new' | 'old' | 'same'; targetDir: any }>;
      for (const item of contCases) {
        const inst = await makeInstance(`wdc-cont-${item.mode}`);
        contInstances.push({ ...item, inst });
      }
      const contSource = await makeInstance('wdc-cont-probe');
      for (const badInput of [
        { controllerId: fakeB.controllerId, harnessMappings: [{ nodeId: aiNode(contSource).id, acpServerType: 'opencode' }] },
        {
          controllerId: fakeB.controllerId,
          workingDirectoryId: w2B.id,
          workspaceId: w1.id,
          harnessMappings: [{ nodeId: aiNode(contSource).id, acpServerType: 'opencode' }],
        },
      ]) {
        const err = await gqlError(
          `mutation($id: ID!, $input: ContinueWorkflowInstanceInput!) { continueWorkflowInstance(id: $id, input: $input) { id } }`,
          { id: contSource.id, input: badInput },
          user.token,
        );
        expect(err.code).toBe('BAD_USER_INPUT');
      }
      expect((await queryWorkflowInstance(user.token, contSource.id)).workingDirectoryId).toBe(w1.id);
      expect((await queryWorkflowInstance(user.token, contSource.id)).controllerId).toBe(fakeA.controllerId);
      await markControllerOffline(fakeA);
      for (const { inst, mode, targetDir } of contInstances) {
        const input: Record<string, unknown> = {
          controllerId: fakeB.controllerId,
          harnessMappings: [{ nodeId: aiNode(inst).id, acpServerType: 'opencode' }],
        };
        if (mode === 'new') input.workingDirectoryId = targetDir.id;
        else if (mode === 'old') input.workspaceId = targetDir.id;
        else {
          input.workingDirectoryId = targetDir.id;
          input.workspaceId = targetDir.id;
        }
        const continued = await continueWorkflowInstance(user.token, inst.id, input);
        expect(continued.workingDirectoryId).toBe(targetDir.id);
        expect(continued.workspaceId).toBe(targetDir.id);
        const history = continued.continuationHistory.at(-1);
        expect(history.fromWorkingDirectoryId).toBe(w1.id);
        expect(history.fromWorkspaceId).toBe(w1.id);
        expect(history.toWorkingDirectoryId).toBe(targetDir.id);
        expect(history.toWorkspaceId).toBe(targetDir.id);
        const row = await db.collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(inst.id) });
        expect(String(row?.workingDirectoryId)).toBe(targetDir.id);
        expect(String(row?.workspaceId)).toBe(targetDir.id);
        const histRow = (row?.continuationHistory as Array<Record<string, unknown>>).at(-1)!;
        expect(String(histRow.fromWorkingDirectoryId)).toBe(w1.id);
        expect(String(histRow.fromWorkspaceId)).toBe(w1.id);
        expect(String(histRow.toWorkingDirectoryId)).toBe(targetDir.id);
        expect(String(histRow.toWorkspaceId)).toBe(targetDir.id);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC7 CloudHost 默认工作目录字段与租户 workspaceId 区分 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc7', { type: 'cloud' });
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/host-default`);
      const tenantWs = await personalWorkspaceId(user.token);
      const hostId = await seedCloudHost(user, { controllerId: fake.controllerId, workingDirectoryId: w.id });
      const host = await queryCloudHost(user.token, hostId);
      expect(host.workingDirectoryId).toBe(w.id);
      expect(host.defaultWorkingDirectory).toBe(`${HOME_DIR}/host-default`);
      expect(host.hasDefaultWorkingDirectory).toBe(true);
      expect(host.defaultWorkspace).toBe(host.defaultWorkingDirectory);
      expect(host.hasDefaultWorkspace).toBe(true);
      expect(host.workspaceId).toBe(tenantWs);
      expect(host.workspaceId).not.toBe(w.id);

      // local 控制器夹具：cloudHost 必须为 null
      const localFake = await withController(user.token, 'wdc7-local');
      const home = await gql<any>(
        `query { homeOverview { controllers { id cloudHost { id workingDirectoryId defaultWorkingDirectory hasDefaultWorkingDirectory workspaceId } } } }`,
        undefined,
        user.token,
      );
      const cloudController = home.homeOverview.controllers.find((c: any) => c.id === fake.controllerId);
      expect(cloudController, `homeOverview.controllers 应包含 cloud 控制器 ${fake.controllerId}`).toBeTruthy();
      expect(cloudController.cloudHost).toMatchObject({
        id: hostId,
        workingDirectoryId: w.id,
        defaultWorkingDirectory: `${HOME_DIR}/host-default`,
        hasDefaultWorkingDirectory: true,
        workspaceId: tenantWs,
      });
      const localController = home.homeOverview.controllers.find((c: any) => c.id === localFake.controllerId);
      expect(localController, `homeOverview.controllers 应包含 local 控制器 ${localFake.controllerId}`).toBeTruthy();
      expect(localController.cloudHost).toBeNull();

      // 旧行仅 workspaceId 无 workingDirectoryId：双读 fallback
      const legacyHostId = await seedCloudHost(user, { controllerId: fake.controllerId, legacyWorkspaceId: w.id });
      const db = await readDb();
      const rawLegacy = await db.collection('cloudhosts').findOne({ _id: new mongoose.Types.ObjectId(legacyHostId) });
      expect(rawLegacy?.workingDirectoryId ?? null).toBeNull();
      expect(String(rawLegacy?.workspaceId)).toBe(w.id);
      const legacyHost = await queryCloudHost(user.token, legacyHostId);
      expect(legacyHost.workingDirectoryId).toBe(w.id);
      expect(legacyHost.defaultWorkingDirectory).toBe(`${HOME_DIR}/host-default`);
      expect(legacyHost.hasDefaultWorkingDirectory).toBe(true);
      expect(legacyHost.defaultWorkspace).toBe(legacyHost.defaultWorkingDirectory);
      expect(legacyHost.workspaceId).toBe(tenantWs);

      const emptyHostId = await seedCloudHost(user, { controllerId: fake.controllerId });
      const emptyHost = await queryCloudHost(user.token, emptyHostId);
      expect(emptyHost.workingDirectoryId).toBeNull();
      expect(emptyHost.hasDefaultWorkingDirectory).toBe(false);
      expect(emptyHost.defaultWorkingDirectory).toBeTruthy();
      expect(emptyHost.defaultWorkspace).toBe(emptyHost.defaultWorkingDirectory);
      expect(emptyHost.workspaceId).toBe(tenantWs);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC8 CloudHostIssuesLinkage 新旧参数字段归一与可见性 (需 MONGODB_URI)',
    async () => {
      const githubMock = await startMockGithubLabelsServer();
      githubMocks.push(githubMock);
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc8');
      const w1 = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/link-a`);
      const w2 = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/link-b`);
      const tenantWs = await personalWorkspaceId(user.token);
      const repoFullName = `wdc-org/repo-${Date.now().toString(36)}`;
      await seedGithubRepoAccess(user, repoFullName, tenantWs);
      const configuredWorkflowId = await createConfiguredWorkflow(user.token, fake.controllerId);
      const base = {
        controllerId: fake.controllerId,
        configuredWorkflowId,
        repoFullNames: [repoFullName],
      };

      const n = await createIssuesLinkage(user.token, {
        ...base,
        labelName: 'start-wdc-new',
        workingDirectoryId: w1.id,
      });
      expect(n.workingDirectoryId).toBe(w1.id);
      expect(n.controllerWorkspaceId).toBe(w1.id);
      const o = await createIssuesLinkage(user.token, {
        ...base,
        labelName: 'start-wdc-old',
        controllerWorkspaceId: w1.id,
      });
      expect(o.workingDirectoryId).toBe(w1.id);
      expect(o.controllerWorkspaceId).toBe(w1.id);
      const s = await createIssuesLinkage(user.token, {
        ...base,
        labelName: 'start-wdc-same',
        workingDirectoryId: w1.id,
        controllerWorkspaceId: w1.id,
      });
      expect(s.workingDirectoryId).toBe(w1.id);
      const updated = await updateIssuesLinkage(user.token, n.id, {
        ...base,
        labelName: 'start-wdc-updated',
        controllerWorkspaceId: w1.id,
      });
      expect(updated.workingDirectoryId).toBe(w1.id);
      expect(updated.controllerWorkspaceId).toBe(w1.id);

      const db = await readDb();
      for (const row of [n, o, s, updated]) {
        const doc = await db.collection('cloud_host_issues_linkages').findOne({
          _id: new mongoose.Types.ObjectId(row.id),
        });
        expect(String(doc?.workingDirectoryId)).toBe(w1.id);
        expect(String(doc?.controllerWorkspaceId)).toBe(w1.id);
      }
      const list = await queryIssuesLinkages(user.token, fake.controllerId);
      expect(list.find((r) => r.id === n.id)?.workingDirectoryId).toBe(w1.id);
      expect(list.find((r) => r.id === n.id)?.controllerWorkspaceId).toBe(w1.id);
      expect(githubMock.calls.some((c) => c.method === 'GET' && c.path.includes('/labels/'))).toBe(true);

      const linkageCountBefore = await countDocs('cloud_host_issues_linkages', {
        controllerId: new mongoose.Types.ObjectId(fake.controllerId),
      });
      const conflict = await gqlError(
        `mutation($input: CloudHostIssuesLinkageInput!) { createCloudHostIssuesLinkage(input: $input) { id } }`,
        {
          input: {
            ...base,
            labelName: 'start-wdc-conflict',
            workingDirectoryId: w1.id,
            controllerWorkspaceId: w2.id,
          },
        },
        user.token,
      );
      expect(conflict.code).toBe('BAD_USER_INPUT');
      const missing = await gqlError(
        `mutation($input: CloudHostIssuesLinkageInput!) { createCloudHostIssuesLinkage(input: $input) { id } }`,
        { input: { ...base, labelName: 'start-wdc-missing' } },
        user.token,
      );
      expect(missing.message).toBe('Working directory not found');
      expect(missing.code).toBe('WORKING_DIRECTORY_NOT_FOUND');
      const notFound = await gqlError(
        `mutation($input: CloudHostIssuesLinkageInput!) { createCloudHostIssuesLinkage(input: $input) { id } }`,
        {
          input: {
            ...base,
            labelName: 'start-wdc-notfound',
            workingDirectoryId: new mongoose.Types.ObjectId().toString(),
          },
        },
        user.token,
      );
      expect(notFound.message).toBe('Working directory not found');
      expect(notFound.code).toBe('WORKING_DIRECTORY_NOT_FOUND');
      const updateConflict = await gqlError(
        `mutation($id: ID!, $input: CloudHostIssuesLinkageInput!) { updateCloudHostIssuesLinkage(id: $id, input: $input) { id } }`,
        {
          id: n.id,
          input: {
            ...base,
            labelName: 'start-wdc-upd-conflict',
            workingDirectoryId: w1.id,
            controllerWorkspaceId: w2.id,
          },
        },
        user.token,
      );
      expect(updateConflict.code).toBe('BAD_USER_INPUT');
      const updateMissing = await gqlError(
        `mutation($id: ID!, $input: CloudHostIssuesLinkageInput!) { updateCloudHostIssuesLinkage(id: $id, input: $input) { id } }`,
        { id: n.id, input: { ...base, labelName: 'start-wdc-upd-missing' } },
        user.token,
      );
      expect(updateMissing.message).toBe('Working directory not found');
      expect(updateMissing.code).toBe('WORKING_DIRECTORY_NOT_FOUND');
      const updateNotFound = await gqlError(
        `mutation($id: ID!, $input: CloudHostIssuesLinkageInput!) { updateCloudHostIssuesLinkage(id: $id, input: $input) { id } }`,
        {
          id: n.id,
          input: {
            ...base,
            labelName: 'start-wdc-upd-notfound',
            workingDirectoryId: new mongoose.Types.ObjectId().toString(),
          },
        },
        user.token,
      );
      expect(updateNotFound.message).toBe('Working directory not found');
      expect(updateNotFound.code).toBe('WORKING_DIRECTORY_NOT_FOUND');
      expect(
        await countDocs('cloud_host_issues_linkages', {
          controllerId: new mongoose.Types.ObjectId(fake.controllerId),
        }),
      ).toBe(linkageCountBefore);

      // cloud 控制器夹具：workingDirectoryId 归 null（忽略入参）
      const cloudFake = await withController(user.token, 'wdc8-cloud', { type: 'cloud' });
      await seedCloudHost(user, { controllerId: cloudFake.controllerId });
      const cloudWorkflowId = await createConfiguredWorkflow(user.token, cloudFake.controllerId);
      const cloudLinkage = await createIssuesLinkage(user.token, {
        controllerId: cloudFake.controllerId,
        workingDirectoryId: w1.id,
        configuredWorkflowId: cloudWorkflowId,
        labelName: 'start-wdc-cloud',
        repoFullNames: [repoFullName],
      });
      expect(cloudLinkage.workingDirectoryId).toBeNull();
      expect(cloudLinkage.controllerWorkspaceId).toBeNull();
      const cloudDoc = await db.collection('cloud_host_issues_linkages').findOne({
        _id: new mongoose.Types.ObjectId(cloudLinkage.id),
      });
      expect(cloudDoc?.workingDirectoryId ?? null).toBeNull();
      expect(cloudDoc?.controllerWorkspaceId ?? null).toBeNull();
    },
    90_000,
  );
});

describe('API-WDC9~13 工作目录行为回归', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WDC9 删除工作目录连带归档普通会话与 archiveImpact 精确口径 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc9');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/archive-a`);
      const s1 = await createSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w.id,
      });
      const s2 = await createSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w.id,
      });
      const sArchived = await createSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w.id,
      });
      await gql(`mutation($id: ID!) { archiveSession(id: $id, archived: true) }`, { id: sArchived.id }, user.token);
      // 工作流节点会话（不参与普通会话统计/连带归档）
      const inst = await instantiateWorkflow(user.token, {
        source: 'BLANK',
        controllerId: fake.controllerId,
        workingDirectoryId: w.id,
        name: 'wdc9-wf',
        nodes: defaultWorkflowNodes(),
      });
      const human = inst.nodes.find((n: any) => n.type === 'HUMAN');
      const ai = inst.nodes.find((n: any) => n.type === 'AI');
      await gql(
        `mutation($instanceId: ID!, $nodeId: ID!) { completeHumanNode(instanceId: $instanceId, nodeId: $nodeId) { id status } }`,
        { instanceId: inst.id, nodeId: human.id },
        user.token,
      );
      const wfSessionId = await (async () => {
        const start = Date.now();
        while (Date.now() - start < 15000) {
          const current = await queryWorkflowInstance(user.token, inst.id);
          const aiNode = current?.nodes.find((n: any) => n.id === ai.id);
          if (aiNode?.sessionId) return String(aiNode.sessionId);
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error('workflow AI session did not start');
      })();

      expect(await workingDirectoryArchiveImpact(user.token, w.id)).toBe(2);
      expect(await deleteWorkingDirectory(user.token, w.id)).toBe(true);
      const db = await readDb();
      const doc1 = await db.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(s1.id) });
      const doc2 = await db.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(s2.id) });
      expect(doc1?.archivedAt).toBeTruthy();
      expect(doc2?.archivedAt).toBeTruthy();
      const wfSession = await db.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(wfSessionId) });
      expect(wfSession?.archivedAt ?? null).toBeNull();
      expect(await db.collection('workingdirectories').findOne({ _id: new mongoose.Types.ObjectId(w.id) })).toBeNull();
      expect(await db.collection('controllerworkspaces').findOne({ _id: new mongoose.Types.ObjectId(w.id) })).toBeNull();
      expect(await deleteWorkingDirectory(user.token, w.id)).toBe(false);
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC10 Git 检测/初始化/目录浏览与默认分支回填 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc10', { isGitRepo: true });
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/git-a`);
      const detected = await detectGitRepo(user.token, fake.controllerId, w.id);
      expect(detected).toMatchObject({ isGitRepo: true, currentBranch: 'main', defaultBranch: 'main' });
      expect(detected.branches).toContain('main');
      const db = await readDb();
      const oid = new mongoose.Types.ObjectId(w.id);
      expect((await db.collection('workingdirectories').findOne({ _id: oid }))?.isGitRepo).toBe(true);
      expect((await db.collection('workingdirectories').findOne({ _id: oid }))?.defaultBranch).toBe('main');
      expect((await db.collection('controllerworkspaces').findOne({ _id: oid }))?.isGitRepo).toBe(true);
      expect((await db.collection('controllerworkspaces').findOne({ _id: oid }))?.defaultBranch).toBe('main');

      expect(await initGitRepo(user.token, fake.controllerId, w.id)).toBe(true);
      expect(fake.gitInits.length).toBeGreaterThanOrEqual(1);
      expect(fake.gitInits.at(-1)).toMatchObject({ path: `${HOME_DIR}/git-a` });
      const folders = await browseFolder(user.token, fake.controllerId, HOME_DIR);
      expect(folders.some((entry: any) => entry.name === 'project' && entry.isDirectory)).toBe(true);
      expect(await getHomeDirectory(user.token, fake.controllerId)).toBe(HOME_DIR);
      const folder = await createFolder(user.token, fake.controllerId, HOME_DIR, 'new-dir');
      expect(folder).toMatchObject({ name: 'new-dir', isDirectory: true });
      expect(fake.fsMkdirs.at(-1)).toMatchObject({
        parentPath: HOME_DIR,
        folderName: 'new-dir',
      });
      const legacyDetected = await detectGitRepo(user.token, fake.controllerId, w.id, true);
      expect(legacyDetected.isGitRepo).toBe(true);

      const wOther = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/git-b`);
      const detectMissing = await gqlError(
        `query($controllerId: ID!) { detectGitRepo(controllerId: $controllerId) { isGitRepo } }`,
        { controllerId: fake.controllerId },
        user.token,
      );
      expect(detectMissing.code).toBe('BAD_USER_INPUT');
      const detectConflict = await gqlError(
        `query($controllerId: ID!, $workingDirectoryId: ID, $workspaceId: ID) { detectGitRepo(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) { isGitRepo } }`,
        { controllerId: fake.controllerId, workingDirectoryId: w.id, workspaceId: wOther.id },
        user.token,
      );
      expect(detectConflict.code).toBe('BAD_USER_INPUT');
      const initMissing = await gqlError(
        `mutation($controllerId: ID!) { initGitRepo(controllerId: $controllerId) }`,
        { controllerId: fake.controllerId },
        user.token,
      );
      expect(initMissing.code).toBe('BAD_USER_INPUT');
      const initConflict = await gqlError(
        `mutation($controllerId: ID!, $workingDirectoryId: ID, $workspaceId: ID) { initGitRepo(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) }`,
        { controllerId: fake.controllerId, workingDirectoryId: w.id, workspaceId: wOther.id },
        user.token,
      );
      expect(initConflict.code).toBe('BAD_USER_INPUT');

      const offlineFake = await withController(user.token, 'wdc10-offline', { isGitRepo: true });
      const wOff = await createWorkingDirectory(user.token, offlineFake.controllerId, `${HOME_DIR}/git-off`);
      offlineFake.disconnect();
      await updateDbDoc(
        'controllers',
        { _id: new mongoose.Types.ObjectId(offlineFake.controllerId) },
        { $set: { status: 'offline' } },
      );
      const offlineErr = await gqlError(
        `query($controllerId: ID!, $workingDirectoryId: ID!) { detectGitRepo(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId) { isGitRepo } }`,
        { controllerId: offlineFake.controllerId, workingDirectoryId: wOff.id },
        user.token,
      );
      expect(offlineErr.message).toBe('Controller is offline');
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC11 Worktree 查询与强制删除（新旧目录参数） (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc11');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/wt-a`);
      const wt1 = `${HOME_DIR}/wt-a/.wt-feat`;
      const wt2 = `${HOME_DIR}/wt-a/.wt-fix`;
      setFakeWorktrees(fake, [
        { path: wt1, branch: 'feat-x' },
        { path: wt2, branch: 'fix-y' },
      ]);
      const listNew = await workingDirectoryWorktrees(user.token, fake.controllerId, w.id);
      const listOld = await legacyWorkspaceWorktrees(user.token, fake.controllerId, w.id);
      const shape = (rows: any[]) =>
        rows.map((item) => ({ path: item.path, branch: item.branch, sessionCount: item.sessionCount }));
      expect(shape(listNew)).toEqual(shape(listOld));
      expect(listNew.some((item) => item.path === wt1 && item.branch === 'feat-x')).toBe(true);
      expect(Array.isArray(listNew[0].sessions)).toBe(true);

      const worktreesMissing = await gqlError(
        `query($controllerId: ID!) { workingDirectoryWorktrees(controllerId: $controllerId) { path } }`,
        { controllerId: fake.controllerId },
        user.token,
      );
      expect(worktreesMissing.code).toBe('BAD_USER_INPUT');
      const worktreesConflict = await gqlError(
        `query($controllerId: ID!, $workingDirectoryId: ID, $workspaceId: ID) { workingDirectoryWorktrees(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) { path } }`,
        {
          controllerId: fake.controllerId,
          workingDirectoryId: w.id,
          workspaceId: new mongoose.Types.ObjectId().toString(),
        },
        user.token,
      );
      expect(worktreesConflict.code).toBe('BAD_USER_INPUT');
      const legacyWorktreesMissing = await gqlError(
        `query($controllerId: ID!) { workspaceWorktrees(controllerId: $controllerId) { path } }`,
        { controllerId: fake.controllerId },
        user.token,
      );
      expect(legacyWorktreesMissing.code).toBe('BAD_USER_INPUT');
      const legacyWorktreesConflict = await gqlError(
        `query($controllerId: ID!, $workingDirectoryId: ID, $workspaceId: ID) { workspaceWorktrees(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) { path } }`,
        {
          controllerId: fake.controllerId,
          workingDirectoryId: w.id,
          workspaceId: new mongoose.Types.ObjectId().toString(),
        },
        user.token,
      );
      expect(legacyWorktreesConflict.code).toBe('BAD_USER_INPUT');

      const removedNew = await deleteWorktree(user.token, fake.controllerId, w.id, wt1);
      expect(removedNew.success).toBe(true);
      expect(fake.worktreeRemoves.at(-1)).toMatchObject({ worktreePath: wt1 });
      const removedOld = await deleteWorktree(user.token, fake.controllerId, w.id, wt2, undefined, true);
      expect(removedOld.success).toBe(true);
      expect(fake.worktreeRemoves.at(-1)).toMatchObject({ worktreePath: wt2 });

      const newParamErr = await gqlError(
        `mutation($controllerId: ID!, $workingDirectoryId: ID, $worktreePath: String!) { deleteWorktree(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, worktreePath: $worktreePath) { success } }`,
        { controllerId: fake.controllerId, workingDirectoryId: w.id, worktreePath: '/tmp/not-managed-path' },
        user.token,
      );
      expect(newParamErr.message).toBe('worktree path is not managed by this working directory');
      const oldParamErr = await gqlError(
        `mutation($controllerId: ID!, $workspaceId: ID, $worktreePath: String!) { deleteWorktree(controllerId: $controllerId, workspaceId: $workspaceId, worktreePath: $worktreePath) { success } }`,
        { controllerId: fake.controllerId, workspaceId: w.id, worktreePath: '/tmp/not-managed-path' },
        user.token,
      );
      expect(oldParamErr.message).toBe('worktree path is not managed by this workspace');

      const removesBefore = fake.worktreeRemoves.length;
      const missingParam = await gqlError(
        `mutation($controllerId: ID!, $worktreePath: String!) { deleteWorktree(controllerId: $controllerId, worktreePath: $worktreePath) { success } }`,
        { controllerId: fake.controllerId, worktreePath: wt1 },
        user.token,
      );
      expect(missingParam.code).toBe('BAD_USER_INPUT');
      const conflict = await gqlError(
        `mutation($controllerId: ID!, $workingDirectoryId: ID, $workspaceId: ID, $worktreePath: String!) { deleteWorktree(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId, worktreePath: $worktreePath) { success } }`,
        {
          controllerId: fake.controllerId,
          workingDirectoryId: w.id,
          workspaceId: new mongoose.Types.ObjectId().toString(),
          worktreePath: wt1,
        },
        user.token,
      );
      expect(conflict.code).toBe('BAD_USER_INPUT');
      expect(fake.worktreeRemoves.length).toBe(removesBefore);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC12 toggle/setDefaultBranch 持久化与 SessionReadOnlyReason.WORKSPACE_MISSING 回归 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc12');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/ro-a`);
      const session = await createSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w.id,
      });
      expect((await querySession(user.token, session.id)).readOnlyReason).toBeNull();
      const toggled = await toggleWorkingDirectory(user.token, w.id);
      expect(toggled.isEnabled).toBe(false);
      const branched = await setDefaultBranch(user.token, w.id, 'dev');
      expect(branched.defaultBranch).toBe('dev');
      const db = await readDb();
      const oid = new mongoose.Types.ObjectId(w.id);
      expect((await db.collection('workingdirectories').findOne({ _id: oid }))?.isEnabled).toBe(false);
      expect((await db.collection('controllerworkspaces').findOne({ _id: oid }))?.isEnabled).toBe(false);
      expect((await db.collection('workingdirectories').findOne({ _id: oid }))?.defaultBranch).toBe('dev');
      expect((await db.collection('controllerworkspaces').findOne({ _id: oid }))?.defaultBranch).toBe('dev');

      const ghost = new mongoose.Types.ObjectId();
      await updateDbDoc(
        'sessions',
        { _id: new mongoose.Types.ObjectId(session.id) },
        { $set: { workingDirectoryId: ghost, controllerWorkspaceId: ghost } },
      );
      expect((await querySession(user.token, session.id)).readOnlyReason).toBe('WORKSPACE_MISSING');

      const wDel = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/ro-del`);
      const sessionDel = await createSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: wDel.id,
      });
      expect(await deleteWorkingDirectory(user.token, wDel.id)).toBe(true);
      const deletedRow = await db.collection('sessions').findOne({
        _id: new mongoose.Types.ObjectId(sessionDel.id),
      });
      expect(deletedRow?.archivedAt).toBeTruthy();
      expect((await querySession(user.token, sessionDel.id)).readOnlyReason).toBe('WORKSPACE_MISSING');

      const w2 = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/ro-b`);
      const fresh = await createSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w2.id,
      });
      expect((await querySession(user.token, fresh.id)).readOnlyReason).toBeNull();
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC13 会话历史同步/导入参数归一与租户工作区隔离 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc13');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/hist-a`);
      const tenantWs = await personalWorkspaceId(user.token);
      const newParams = await listHistorySessions(user.token, {
        controllerId: fake.controllerId,
        workingDirectoryId: w.id,
      });
      const oldParams = await listHistorySessions(user.token, {
        controllerId: fake.controllerId,
        workspaceId: w.id,
      });
      expect(newParams.sessions.map((s: any) => s.sessionId)).toEqual(
        oldParams.sessions.map((s: any) => s.sessionId),
      );
      const conflict = await gqlError(
        `query($controllerId: ID!, $workingDirectoryId: ID, $workspaceId: ID) { listHistorySessions(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) { sessions { sessionId } } }`,
        {
          controllerId: fake.controllerId,
          workingDirectoryId: w.id,
          workspaceId: new mongoose.Types.ObjectId().toString(),
        },
        user.token,
      );
      expect(conflict.code).toBe('BAD_USER_INPUT');
      const missing = await gqlError(
        `query($controllerId: ID!) { listHistorySessions(controllerId: $controllerId) { sessions { sessionId } } }`,
        { controllerId: fake.controllerId },
        user.token,
      );
      expect(missing.code).toBe('BAD_USER_INPUT');
      const notFound = await gqlError(
        `query($controllerId: ID!, $workingDirectoryId: ID) { listHistorySessions(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId) { sessions { sessionId } } }`,
        { controllerId: fake.controllerId, workingDirectoryId: new mongoose.Types.ObjectId().toString() },
        user.token,
      );
      expect(notFound.message).toBe('Working directory not found');
      expect(notFound.code).toBe('WORKING_DIRECTORY_NOT_FOUND');

      const sessionCountBefore = await countDocs('sessions', { userId: new mongoose.Types.ObjectId(user.userId) });
      const importConflict = await gqlError(
        `mutation($controllerId: ID!, $workingDirectoryId: ID, $workspaceId: ID, $sessionIds: [String!]!) { importHistorySessions(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId, sessionIds: $sessionIds) { sessionId } }`,
        {
          controllerId: fake.controllerId,
          workingDirectoryId: w.id,
          workspaceId: new mongoose.Types.ObjectId().toString(),
          sessionIds: [newParams.sessions[0].sessionId],
        },
        user.token,
      );
      expect(importConflict.code).toBe('BAD_USER_INPUT');
      const importMissing = await gqlError(
        `mutation($controllerId: ID!, $sessionIds: [String!]!) { importHistorySessions(controllerId: $controllerId, sessionIds: $sessionIds) { sessionId } }`,
        { controllerId: fake.controllerId, sessionIds: [newParams.sessions[0].sessionId] },
        user.token,
      );
      expect(importMissing.code).toBe('BAD_USER_INPUT');
      expect(await countDocs('sessions', { userId: new mongoose.Types.ObjectId(user.userId) })).toBe(sessionCountBefore);

      const importedNew = await importHistorySessions(user.token, {
        controllerId: fake.controllerId,
        workingDirectoryId: w.id,
        sessionIds: [newParams.sessions[0].sessionId],
      });
      expect(importedNew[0]?.success).toBe(true);
      const importedOld = await importHistorySessions(user.token, {
        controllerId: fake.controllerId,
        workspaceId: w.id,
        sessionIds: [newParams.sessions[1].sessionId],
      });
      expect(importedOld[0]?.success).toBe(true);
      for (const imported of [importedNew[0], importedOld[0]]) {
        const session = await querySession(user.token, imported.sessionId);
        expect(session.workingDirectoryId).toBe(w.id);
        const db = await readDb();
        const row = await db.collection('sessions').findOne({
          _id: new mongoose.Types.ObjectId(imported.sessionId),
        });
        expect(String(row?.workspaceId)).toBe(tenantWs);
        expect(String(row?.workingDirectoryId)).toBe(w.id);
        expect(String(row?.controllerWorkspaceId)).toBe(w.id);
      }
    },
    60_000,
  );
});

describe('API-WDC14~18 工作流 / 工作组 / 知识库', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WDC14 工作流实例 canonical 字段、旧别名与 workingDirectory loader (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc14');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/wf-loader`);
      const tenantWs = await personalWorkspaceId(user.token);
      const configured = await configureRepoWorkflow(user.token, {
        fileName: 'dev.json',
        name: 'wdc-wf-14-cfg',
        nodes: defaultWorkflowNodes(),
        workingDirectoryId: w.id,
      });
      const cfg = await queryConfiguredWorkflow(user.token, configured.id);
      expect(cfg.sourceWorkingDirectoryId).toBe(w.id);
      expect(cfg.sourceWorkspaceId).toBe(w.id);
      expect(cfg.resourceWorkspaceId).toBe(tenantWs);

      const input = {
        source: 'BLANK',
        controllerId: fake.controllerId,
        workingDirectoryId: w.id,
        name: 'wdc-wf-14',
        nodes: defaultWorkflowNodes(),
      };
      const i1 = await instantiateWorkflow(user.token, input);
      expect(i1.workingDirectoryId).toBe(w.id);
      expect(i1.workspaceId).toBe(w.id);
      expect(i1.workingDirectory.id).toBe(w.id);
      expect(i1.workspace.id).toBe(w.id);
      expect(i1.workingDirectory).toMatchObject({ name: i1.workspace.name, path: i1.workspace.path });
      expect(i1.resourceWorkspaceId).toBe(tenantWs);
      expect(i1.resourceWorkspaceId).not.toBe(w.id);
      const i2 = await instantiateWorkflow(user.token, {
        ...input,
        name: 'wdc-wf-14-old',
        workingDirectoryId: undefined,
        workspaceId: w.id,
      });
      expect(i2.workingDirectoryId).toBe(w.id);
      const byNew = await queryWorkflowInstances(user.token, { workingDirectoryId: w.id });
      const byOld = await queryWorkflowInstances(user.token, { workspaceId: w.id });
      expect(byNew.map((r) => r.id)).toEqual(byOld.map((r) => r.id));
      expect(byNew.map((r) => r.id)).toEqual(expect.arrayContaining([i1.id, i2.id]));
      // Optional 组：两参皆缺失不按目录过滤，且不得误报 BAD_USER_INPUT
      const unfiltered = await queryWorkflowInstances(user.token, {});
      expect(unfiltered.map((r) => r.id)).toEqual(expect.arrayContaining([i1.id, i2.id]));
      const db = await readDb();
      const row = await db.collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(i2.id) });
      expect(String(row?.workingDirectoryId)).toBe(w.id);
      expect(String(row?.workspaceId)).toBe(w.id);
      expect(String(row?.resourceWorkspaceId)).toBe(tenantWs);

      // 仅含新字段 fromWorkingDirectoryId/toWorkingDirectoryId 的 continuationHistory 行：
      // canonical 与旧别名输出必须同值（不得因 pick 固定读 workingDirectoryId 丢值）
      await updateDbDoc(
        'workflowinstances',
        { _id: new mongoose.Types.ObjectId(i2.id) },
        {
          $set: {
            continuationHistory: [
              {
                fromControllerId: new mongoose.Types.ObjectId(fake.controllerId),
                fromWorkingDirectoryId: new mongoose.Types.ObjectId(w.id),
                toControllerId: new mongoose.Types.ObjectId(fake.controllerId),
                toWorkingDirectoryId: new mongoose.Types.ObjectId(w.id),
                at: new Date(),
              },
            ],
          },
        },
      );
      const onlyNewHistory = await queryWorkflowInstance(user.token, i2.id);
      expect(onlyNewHistory.continuationHistory[0]).toMatchObject({
        fromWorkingDirectoryId: w.id,
        fromWorkspaceId: w.id,
        toWorkingDirectoryId: w.id,
        toWorkspaceId: w.id,
      });
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC15 工作流接续参数归一与 continuationHistory 新旧字段 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fakeA = await withController(user.token, 'wdc15-a');
      const fakeB = await withController(user.token, 'wdc15-b');
      const w1 = await createWorkingDirectory(user.token, fakeA.controllerId, `${HOME_DIR}/cont-a`);
      const w2 = await createWorkingDirectory(user.token, fakeB.controllerId, `${HOME_DIR}/cont-b`);
      const db = await readDb();
      const makeInstance = async (suffix: string) =>
        instantiateWorkflow(user.token, {
          source: 'BLANK',
          controllerId: fakeA.controllerId,
          workingDirectoryId: w1.id,
          name: `wdc-cont-${suffix}`,
          nodes: defaultWorkflowNodes(),
          createWorkflowWorktree: false,
        });

      const instances = [] as Array<{ mode: 'new' | 'old' | 'same'; instance: any }>;
      for (const mode of ['new', 'old', 'same'] as const) {
        instances.push({ mode, instance: await makeInstance(mode) });
      }
      const probe = await makeInstance('probe');
      const ai = probe.nodes.find((n: any) => n.type === 'AI');
      const before = await db.collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(probe.id) });
      for (const badInput of [
        { controllerId: fakeB.controllerId, harnessMappings: [{ nodeId: ai.id, acpServerType: 'opencode' }] },
        {
          controllerId: fakeB.controllerId,
          workingDirectoryId: w1.id,
          workspaceId: w2.id,
          harnessMappings: [{ nodeId: ai.id, acpServerType: 'opencode' }],
        },
      ]) {
        const err = await gqlError(
          `mutation($id: ID!, $input: ContinueWorkflowInstanceInput!) { continueWorkflowInstance(id: $id, input: $input) { id } }`,
          { id: probe.id, input: badInput },
          user.token,
        );
        expect(err.code).toBe('BAD_USER_INPUT');
      }
      const after = await db.collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(probe.id) });
      expect(String(after?.controllerId)).toBe(fakeA.controllerId);
      expect(String(after?.workingDirectoryId)).toBe(w1.id);
      expect(after?.continuationHistory ?? []).toEqual(before?.continuationHistory ?? []);

      await markControllerOffline(fakeA);
      for (const { mode, instance } of instances) {
        const aiNode = instance.nodes.find((n: any) => n.type === 'AI');
        const input: Record<string, unknown> = {
          controllerId: fakeB.controllerId,
          harnessMappings: [{ nodeId: aiNode.id, acpServerType: 'opencode' }],
        };
        if (mode === 'new' || mode === 'same') input.workingDirectoryId = w2.id;
        if (mode === 'old' || mode === 'same') input.workspaceId = w2.id;
        const continued = await continueWorkflowInstance(user.token, instance.id, input);
        expect(continued.workingDirectoryId).toBe(w2.id);
        expect(continued.workspaceId).toBe(w2.id);
        const history = continued.continuationHistory.at(-1);
        expect(history.fromWorkingDirectoryId).toBe(w1.id);
        expect(history.fromWorkspaceId).toBe(w1.id);
        expect(history.toWorkingDirectoryId).toBe(w2.id);
        expect(history.toWorkspaceId).toBe(w2.id);
        const row = await db.collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(instance.id) });
        expect(String(row?.workingDirectoryId)).toBe(w2.id);
        expect(String(row?.workspaceId)).toBe(w2.id);
        const histRow = (row?.continuationHistory as Array<Record<string, unknown>>).at(-1)!;
        expect(String(histRow.fromWorkingDirectoryId)).toBe(w1.id);
        expect(String(histRow.toWorkingDirectoryId)).toBe(w2.id);
        expect(String(histRow.fromWorkspaceId)).toBe(w1.id);
        expect(String(histRow.toWorkspaceId)).toBe(w2.id);
      }
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC16 仓库工作流模板扫描与 configureRepoWorkflow 新/旧字段 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc16');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/repo-wf`);
      const tenantWs = await personalWorkspaceId(user.token);
      const newList = await repoWorkflowTemplates(user.token, { workingDirectoryId: w.id });
      const oldList = await repoWorkflowTemplates(user.token, { workspaceId: w.id });
      expect(newList.length).toBeGreaterThan(0);
      expect(newList.map((t) => t.fileName)).toEqual(oldList.map((t) => t.fileName));
      expect(fake.workflowScans.at(-1)?.path).toBe(`${HOME_DIR}/repo-wf`);
      const conflict = await gqlError(
        `query($workingDirectoryId: ID, $workspaceId: ID) { repoWorkflowTemplates(workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) { fileName } }`,
        { workingDirectoryId: w.id, workspaceId: new mongoose.Types.ObjectId().toString() },
        user.token,
      );
      expect(conflict.code).toBe('BAD_USER_INPUT');
      const missingArg = await gqlError(
        `query { repoWorkflowTemplates { fileName } }`,
        undefined,
        user.token,
      );
      expect(missingArg.code).toBe('BAD_USER_INPUT');
      const missingDir = await gqlError(
        `query($workingDirectoryId: ID) { repoWorkflowTemplates(workingDirectoryId: $workingDirectoryId) { fileName } }`,
        { workingDirectoryId: new mongoose.Types.ObjectId().toString() },
        user.token,
      );
      expect(missingDir.message).toBe('Working directory not found');

      const cfgBase = { fileName: 'dev.json', name: 'wdc-repo-cfg', nodes: defaultWorkflowNodes() };
      const cfgNew = await configureRepoWorkflow(user.token, { ...cfgBase, workingDirectoryId: w.id });
      const cfgOld = await configureRepoWorkflow(user.token, {
        ...cfgBase,
        name: 'wdc-repo-cfg-old',
        workspaceId: w.id,
      });
      for (const cfg of [cfgNew, cfgOld]) {
        expect(cfg.sourceWorkingDirectoryId).toBe(w.id);
        expect(cfg.sourceWorkspaceId).toBe(w.id);
        expect(cfg.resourceWorkspaceId).toBe(tenantWs);
        const db = await readDb();
        const row = await db.collection('configuredworkflows').findOne({ _id: new mongoose.Types.ObjectId(cfg.id) });
        expect(String(row?.sourceWorkingDirectoryId)).toBe(w.id);
        expect(String(row?.sourceWorkspaceId)).toBe(w.id);
        expect(String(row?.resourceWorkspaceId)).toBe(tenantWs);
      }

      const githubFake = await withController(user.token, 'wdc16-github');
      const wGh = await createWorkingDirectory(user.token, githubFake.controllerId, `${HOME_DIR}/gh-wf`);
      await updateDbDoc(
        'controllers',
        { _id: new mongoose.Types.ObjectId(githubFake.controllerId) },
        { $set: { type: 'github' } },
      );
      const unsupported = await gqlError(
        `query($workingDirectoryId: ID) { repoWorkflowTemplates(workingDirectoryId: $workingDirectoryId) { fileName } }`,
        { workingDirectoryId: wGh.id },
        user.token,
      );
      expect(unsupported.message).toContain('repo workflow only supports cloud host or local controller');
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC17 工作组读投影 workingDirectory 与成员/会话继承 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc17');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/wg-17`);
      const tenantWs = await personalWorkspaceId(user.token);
      const group = await createWorkgroup(user.token, {
        name: 'wdc-group-17',
        goal: 'test projection',
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w.id,
        worktreeMode: 'NONE',
      });
      const fetched = await queryWorkgroup(user.token, group.id);
      expect(fetched.workingDirectory.id).toBe(w.id);
      expect(fetched.projectWorkspace.id).toBe(w.id);
      expect(fetched.workingDirectory).toMatchObject({
        name: fetched.projectWorkspace.name,
        path: fetched.projectWorkspace.path,
        controllerName: fetched.projectWorkspace.controllerName,
      });
      expect(fetched.workspaceId).toBe(tenantWs);
      expect(fetched.workspaceId).not.toBe(w.id);
      const summaries = await queryWorkgroupSummaries(user.token);
      expect(summaries.some((g) => g.id === group.id)).toBe(true);
      const summaryWithDirectory = await gqlRaw(
        `query { workgroupSummaries { workingDirectory { id } } }`,
        undefined,
        user.token,
      );
      expect(summaryWithDirectory.errors?.length ?? 0).toBeGreaterThan(0);
      const orchestrator = fetched.members.find((m: any) => m.slug === 'orchestrator');
      expect(orchestrator?.sessionId).toBeTruthy();
      const orchestratorSession = await querySession(user.token, orchestrator.sessionId);
      expect(orchestratorSession.workingDirectoryId).toBe(w.id);
      const db = await readDb();
      const sessionRow = await db.collection('sessions').findOne({
        _id: new mongoose.Types.ObjectId(orchestrator.sessionId),
      });
      expect(String(sessionRow?.workspaceId)).toBe(tenantWs);
      expect(String(sessionRow?.workingDirectoryId)).toBe(w.id);

      // 目录关联缺失投影 null（直删模拟历史/缺失数据）
      await db.collection('workingdirectories').deleteOne({ _id: new mongoose.Types.ObjectId(w.id) });
      await db.collection('controllerworkspaces').deleteOne({ _id: new mongoose.Types.ObjectId(w.id) });
      const missing = await queryWorkgroup(user.token, group.id);
      expect(missing.workingDirectory).toBeNull();
      expect(missing.projectWorkspace).toBeNull();

      // 控制器不匹配：组仍指向 controller A，工作目录属于 controller B → 投影 null 不泄露存在性
      const fakeB = await withController(user.token, 'wdc17-b');
      const wOther = await createWorkingDirectory(user.token, fakeB.controllerId, `${HOME_DIR}/wg-17-other`);
      await db.collection('workgroups').updateOne(
        { _id: new mongoose.Types.ObjectId(group.id) },
        { $set: { workingDirectoryId: new mongoose.Types.ObjectId(wOther.id), controllerWorkspaceId: new mongoose.Types.ObjectId(wOther.id) } },
      );
      const mismatch = await queryWorkgroup(user.token, group.id);
      expect(mismatch.workingDirectory).toBeNull();
      expect(mismatch.projectWorkspace).toBeNull();
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO || !HAS_REDIS)(
    'API-WDC18 RepoKnowledgeBase host/query 归一、缓存键双读双写与错误口径 (需 MONGODB_URI/REDIS_URL)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc18');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/kb-18`);
      const hosts = await repoKnowledgeBaseHosts(user.token);
      const host = hosts.find((h) => h.workingDirectoryId === w.id);
      expect(host).toBeTruthy();
      expect(host?.workspaceId).toBe(w.id);
      expect(host?.workingDirectoryName).toBe('kb-18');
      expect(host?.workspaceName).toBe(host?.workingDirectoryName);
      expect(host?.controllerType).toBe('local');

      const newQuery = await repoKnowledgeBases(user.token, { workingDirectoryId: w.id });
      const oldQuery = await repoKnowledgeBases(user.token, { workspaceId: w.id });
      expect(newQuery.length).toBeGreaterThan(0);
      expect(newQuery.map((k) => k.id)).toEqual(oldQuery.map((k) => k.id));
      expect(newQuery[0].workingDirectoryId).toBe(w.id);
      expect(newQuery[0].workspaceId).toBe(w.id);
      expect(newQuery[0].id).toContain(`repo:${w.id}:`);
      expect(fake.scans.length).toBeGreaterThanOrEqual(1);
      expect(fake.scans.at(-1)?.path).toBe(`${HOME_DIR}/kb-18`);

      const conflict = await gqlError(
        `query($workingDirectoryId: ID, $workspaceId: ID) { repoKnowledgeBases(workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) { id } }`,
        { workingDirectoryId: w.id, workspaceId: new mongoose.Types.ObjectId().toString() },
        user.token,
      );
      expect(conflict.code).toBe('BAD_USER_INPUT');
      const missingArg = await gqlError(
        `query { repoKnowledgeBases { id } }`,
        undefined,
        user.token,
      );
      expect(missingArg.code).toBe('BAD_USER_INPUT');
      const notFound = await gqlError(
        `query($workingDirectoryId: ID) { repoKnowledgeBases(workingDirectoryId: $workingDirectoryId) { id } }`,
        { workingDirectoryId: new mongoose.Types.ObjectId().toString() },
        user.token,
      );
      expect(notFound.message).toBe('Working directory not found');
      expect(notFound.code).toBe('WORKING_DIRECTORY_NOT_FOUND');

      const key = `repo-knowledge-bases:wd:${w.id}`;
      const legacyKey = `repo-knowledge-bases:ws:${w.id}`;
      const cached = await redisGet(key);
      expect(cached, `cache key ${key}`).toBeTruthy();
      const { getRedis } = await import('./working-directory-cloud-container-support.js');
      const ttl = await getRedis().ttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(300);

      // 旧键只读 fallback：删除新键，旧键写入可区分内容；必须直接读旧键且不得触发重扫
      const legacyPayload = JSON.parse(cached as string) as { knowledgeBases: Array<Record<string, unknown>> };
      legacyPayload.knowledgeBases = [
        { ...legacyPayload.knowledgeBases[0], name: 'legacy-cache-marker' },
      ];
      await redisDel(key);
      await redisSet(legacyKey, JSON.stringify(legacyPayload));
      const scansBeforeFallback = fake.scans.length;
      const fallback = await repoKnowledgeBases(user.token, { workingDirectoryId: w.id });
      expect(fallback.length).toBe(1);
      expect(fallback[0].name).toBe('legacy-cache-marker');
      expect(fake.scans.length).toBe(scansBeforeFallback);
      expect(await redisGet(key)).toBeTruthy();

      // refresh 清理新旧键并重扫写入新键
      await redisSet(legacyKey, JSON.stringify(legacyPayload));
      await repoKnowledgeBases(user.token, { workingDirectoryId: w.id, refresh: true });
      expect(await redisGet(key)).toBeTruthy();
      expect(await redisGet(legacyKey)).toBeNull();
      await redisDel(key, legacyKey);

      // 扫描失败统一错误口径
      const failFake = await withController(user.token, 'wdc18-fail', { scanFailure: true });
      const wFail = await createWorkingDirectory(user.token, failFake.controllerId, `${HOME_DIR}/kb-18-fail`);
      const scanFailed = await gqlError(
        `query($workingDirectoryId: ID) { repoKnowledgeBases(workingDirectoryId: $workingDirectoryId) { id } }`,
        { workingDirectoryId: wFail.id },
        user.token,
      );
      expect(scanFailed.message).toBe('repo knowledge base scan failed');
    },
    60_000,
  );
});

describe('API-WDC19~23 MCP 契约与错误码', () => {
  it('API-WDC19 控制面 MCP 输出 workingDirectoryId 与旧输出别名/租户区分', async () => {
    const user = await createFrontUser();
    const fake = await withController(user.token, 'wdc19');
    const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/mcp-19`);
    const tenantWs = await personalWorkspaceId(user.token);
    const pat = await createPat(user.token, tenantWs);
    const session = await createSession(user.token, {
      controllerId: fake.controllerId,
      acpServerType: 'opencode',
      workingDirectoryId: w.id,
    });
    const instance = await instantiateWorkflow(user.token, {
      source: 'BLANK',
      controllerId: fake.controllerId,
      workingDirectoryId: w.id,
      name: 'wdc-mcp-19',
      nodes: defaultWorkflowNodes(),
    });
    const summary = await controlPlaneCall(pat.rawToken, 'get_session_summary', { sessionId: session.id });
    expect(summary.isError).toBe(false);
    expect(summary.data.workingDirectoryId).toBe(w.id);
    expect(summary.data.projectWorkspaceId).toBe(w.id);
    expect(summary.data.workspaceId).toBe(tenantWs);
    const list = await controlPlaneCall(pat.rawToken, 'list_sessions', { workspaceId: tenantWs });
    expect(list.isError).toBe(false);
    const item = list.data.items.find((s: any) => s.id === session.id);
    expect(item.workingDirectoryId).toBe(w.id);
    expect(item.projectWorkspaceId).toBe(w.id);
    expect(item.workspaceId).toBe(tenantWs);
    const controllers = await controlPlaneCall(pat.rawToken, 'list_controllers', { workspaceId: tenantWs });
    expect(controllers.isError).toBe(false);
    expect(controllers.data.items.every((c: any) => c.workspaceId === tenantWs)).toBe(true);
    const run = await controlPlaneCall(pat.rawToken, 'get_workflow_run', { workflowInstanceId: instance.id });
    expect(run.isError).toBe(false);
    expect(run.data.workingDirectoryId).toBe(w.id);
    expect(run.data.projectWorkspaceId).toBe(w.id);
    expect(run.data.workspaceId).toBe(tenantWs);
    expectNoForbiddenTerms(JSON.stringify({ summary: summary.data, list: list.data, controllers: controllers.data, run: run.data }), 'WDC19 MCP outputs');
  });

  it.skipIf(!HAS_MONGO)(
    'API-WDC20 控制面 MCP 输入归一与 WORKING_DIRECTORY_NOT_FOUND / WORKSPACE_NOT_FOUND 分码 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc20');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/mcp-20`);
      const tenantWs = await personalWorkspaceId(user.token);
      const pat = await createPat(user.token, tenantWs);
      const configuredWorkflowId = await createConfiguredWorkflow(user.token, fake.controllerId);

      const other = await createFrontUser();
      const otherFake = await withController(other.token, 'wdc20-other');
      const otherW = await createWorkingDirectory(other.token, otherFake.controllerId, `${HOME_DIR}/mcp-20-other`);
      const otherWs = await personalWorkspaceId(other.token);

      const countSessions = () => countDocs('sessions', { userId: new mongoose.Types.ObjectId(user.userId) });
      const countInstances = () =>
        countDocs('workflowinstances', { userId: new mongoose.Types.ObjectId(user.userId) });

      const sessionBefore = await countSessions();
      const createdSessions: Array<{ id: string }> = [];
      for (const [label, input] of [
        ['new', { workingDirectoryId: w.id }],
        ['old', { projectWorkspaceId: w.id }],
        ['same', { workingDirectoryId: w.id, projectWorkspaceId: w.id }],
      ] as const) {
        const result = await controlPlaneCall(pat.rawToken, 'create_session', {
          workspaceId: tenantWs,
          controllerId: fake.controllerId,
          acpServerType: 'opencode',
          ...input,
        });
        expect(result.isError, `${label}: ${JSON.stringify(result.data)}`).toBe(false);
        createdSessions.push(result.data);
        const db = await readDb();
        const row = await db.collection('sessions').findOne({
          _id: new mongoose.Types.ObjectId(result.data.sessionId),
        });
        expect(String(row?.workingDirectoryId)).toBe(w.id);
        expect(String(row?.controllerWorkspaceId)).toBe(w.id);
        expect(String(row?.workspaceId)).toBe(tenantWs);
      }
      expect(await countSessions()).toBe(sessionBefore + 3);

      for (const bad of [
        { controllerId: fake.controllerId },
        {
          controllerId: fake.controllerId,
          workingDirectoryId: w.id,
          projectWorkspaceId: new mongoose.Types.ObjectId().toString(),
        },
      ]) {
        const result = await controlPlaneCall(pat.rawToken, 'create_session', {
          workspaceId: tenantWs,
          ...bad,
        });
        expect(result.isError).toBe(true);
        expect(result.data).toEqual({ code: 'VALIDATION_ERROR', message: 'invalid parameters' });
      }
      const notFound = await controlPlaneCall(pat.rawToken, 'create_session', {
        workspaceId: tenantWs,
        controllerId: fake.controllerId,
        workingDirectoryId: new mongoose.Types.ObjectId().toString(),
      });
      expect(notFound.isError).toBe(true);
      expect(notFound.data).toEqual({
        code: 'WORKING_DIRECTORY_NOT_FOUND',
        message: 'working directory not found',
      });
      const crossTenantDir = await controlPlaneCall(pat.rawToken, 'create_session', {
        workspaceId: tenantWs,
        controllerId: fake.controllerId,
        workingDirectoryId: otherW.id,
      });
      expect(crossTenantDir.isError).toBe(true);
      expect(crossTenantDir.data).toEqual({
        code: 'WORKING_DIRECTORY_NOT_FOUND',
        message: 'working directory not found',
      });
      const badWorkspace = await controlPlaneCall(pat.rawToken, 'create_session', {
        workspaceId: new mongoose.Types.ObjectId().toString(),
        controllerId: fake.controllerId,
        workingDirectoryId: w.id,
      });
      expect(badWorkspace.isError).toBe(true);
      expect(badWorkspace.data).toEqual({ code: 'WORKSPACE_NOT_FOUND', message: 'workspace not found' });
      const otherWorkspace = await controlPlaneCall(pat.rawToken, 'list_sessions', {
        workspaceId: otherWs,
      });
      expect(otherWorkspace.isError).toBe(true);
      expect(otherWorkspace.data).toEqual({ code: 'WORKSPACE_NOT_FOUND', message: 'workspace not found' });
      expect(await countSessions()).toBe(sessionBefore + 3);

      const instanceBefore = await countInstances();
      for (const [label, input] of [
        ['new', { workingDirectoryId: w.id }],
        ['old', { projectWorkspaceId: w.id }],
        ['same', { workingDirectoryId: w.id, projectWorkspaceId: w.id }],
      ] as const) {
        const result = await controlPlaneCall(pat.rawToken, 'trigger_workflow', {
          workspaceId: tenantWs,
          configuredWorkflowId,
          controllerId: fake.controllerId,
          name: `mcp-20-${label}`,
          ...input,
        });
        expect(result.isError, `${label}: ${JSON.stringify(result.data)}`).toBe(false);
        const db = await readDb();
        const row = await db.collection('workflowinstances').findOne({
          _id: new mongoose.Types.ObjectId(result.data.instanceId),
        });
        expect(String(row?.workingDirectoryId)).toBe(w.id);
        expect(String(row?.workspaceId)).toBe(w.id);
        expect(String(row?.resourceWorkspaceId)).toBe(tenantWs);
      }
      expect(await countInstances()).toBe(instanceBefore + 3);
      for (const bad of [
        { controllerId: fake.controllerId, configuredWorkflowId },
        {
          controllerId: fake.controllerId,
          configuredWorkflowId,
          workingDirectoryId: w.id,
          projectWorkspaceId: new mongoose.Types.ObjectId().toString(),
        },
      ]) {
        const result = await controlPlaneCall(pat.rawToken, 'trigger_workflow', {
          workspaceId: tenantWs,
          ...bad,
        });
        expect(result.isError).toBe(true);
        expect(result.data).toEqual({ code: 'VALIDATION_ERROR', message: 'invalid parameters' });
      }
      const triggerNotFound = await controlPlaneCall(pat.rawToken, 'trigger_workflow', {
        workspaceId: tenantWs,
        configuredWorkflowId,
        controllerId: fake.controllerId,
        workingDirectoryId: otherW.id,
      });
      expect(triggerNotFound.isError).toBe(true);
      expect(triggerNotFound.data).toEqual({
        code: 'WORKING_DIRECTORY_NOT_FOUND',
        message: 'working directory not found',
      });
      const triggerOtherWs = await controlPlaneCall(pat.rawToken, 'trigger_workflow', {
        workspaceId: otherWs,
        configuredWorkflowId,
        controllerId: fake.controllerId,
        workingDirectoryId: w.id,
      });
      expect(triggerOtherWs.isError).toBe(true);
      expect(triggerOtherWs.data).toEqual({ code: 'WORKSPACE_NOT_FOUND', message: 'workspace not found' });
      expect(await countInstances()).toBe(instanceBefore + 3);
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC21 工作流管理 MCP 三个实例化工具 schema/归一/错误码 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc21');
      const w1 = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/mcp-21-a`);
      const w2 = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/mcp-21-b`);
      const adminSession = await setupWorkflowAdminSession(user.token, fake, w1.id, 'wdc21');
      const tools = await listMcpServerTools(
        fake,
        adminSession.aiSessionToken,
        adminSession.aiSessionId,
        'agent-workflow-admin-tools',
      );
      const names = tools.map((t) => t.name);
      for (const name of [
        'instantiateWorkflowFromTemplate',
        'instantiateWorkflowFromConfigured',
        'instantiateWorkflowFromContent',
        'getWorkflowToolInputSchema',
      ]) {
        expect(names).toContain(name);
      }
      for (const name of [
        'instantiateWorkflowFromTemplate',
        'instantiateWorkflowFromConfigured',
        'instantiateWorkflowFromContent',
      ]) {
        const tool = tools.find((t) => t.name === name);
        const schema = tool.inputSchema;
        expect(schema.properties.workingDirectoryId).toBeTruthy();
        expect(schema.properties.workspaceId).toBeTruthy();
        expect(schema.required).not.toContain('workspaceId');
        expect(schema.required).not.toContain('workingDirectoryId');
        expect(schema.anyOf).toEqual([
          { required: ['workingDirectoryId'] },
          { required: ['workspaceId'] },
        ]);
        expectNoForbiddenTerms(JSON.stringify(tool), `admin tool ${name}`);
        expect(JSON.stringify(tool)).toContain('工作目录');
        const schemaOut = await controlPlaneToolFromAdmin(
          fake,
          adminSession,
          'getWorkflowToolInputSchema',
          { toolName: name },
        );
        expect(schemaOut.isError).toBe(false);
        expect(schemaOut.data).toEqual({ toolName: name, inputSchema: schema });
      }
      const templateAndConfigured = await createWorkflowTemplateAndConfigured(
        user.token,
        fake.controllerId,
        defaultWorkflowNodes(),
      );
      const cases: Array<{
        tool: string;
        base: Record<string, unknown>;
      }> = [
        {
          tool: 'instantiateWorkflowFromTemplate',
          base: {
            templateId: templateAndConfigured.templateId,
            controllerId: fake.controllerId,
            name: 'mcp21-template',
            nodes: templateAndConfigured.nodes,
          },
        },
        {
          tool: 'instantiateWorkflowFromConfigured',
          base: {
            configuredWorkflowId: templateAndConfigured.configuredWorkflowId,
            controllerId: fake.controllerId,
            name: 'mcp21-configured',
            nodes: templateAndConfigured.nodes,
          },
        },
        {
          tool: 'instantiateWorkflowFromContent',
          base: {
            controllerId: fake.controllerId,
            name: 'mcp21-content',
            nodes: defaultWorkflowNodes(),
          },
        },
      ];
      const db = await readDb();
      const countInstances = () =>
        countDocs('workflowinstances', { userId: new mongoose.Types.ObjectId(user.userId) });
      for (const item of cases) {
        for (const [variant, input] of [
          ['new', { workingDirectoryId: w1.id }],
          ['old', { workspaceId: w1.id }],
          ['same', { workingDirectoryId: w1.id, workspaceId: w1.id }],
        ] as const) {
          const result = await controlPlaneToolFromAdmin(fake, adminSession, item.tool, {
            ...item.base,
            name: `${String(item.base.name)}-${variant}`,
            ...input,
          });
          expect(result.isError, `${item.tool}/${variant}: ${JSON.stringify(result.data)}`).toBe(false);
          expect(result.data.id).toBeTruthy();
          const row = await db.collection('workflowinstances').findOne({
            _id: new mongoose.Types.ObjectId(result.data.id),
          });
          expect(String(row?.workingDirectoryId)).toBe(w1.id);
          expect(String(row?.workspaceId)).toBe(w1.id);
        }
        const before = await countInstances();
        for (const bad of [
          {},
          { workingDirectoryId: w1.id, workspaceId: w2.id },
        ]) {
          const result = await controlPlaneToolFromAdmin(fake, adminSession, item.tool, {
            ...item.base,
            name: `${String(item.base.name)}-bad`,
            ...bad,
          });
          expect(result.isError).toBe(true);
          expect(result.data.code).toBe('VALIDATION_ERROR');
        }
        expect(await countInstances()).toBe(before);
      }
    },
    180_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC22 工作组编排者 MCP role_create.worktree_mode 枚举兼容与输出归一 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc22');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/mcp-22`);
      const group = await createWorkgroupWithOrchestrator(user.token, fake, {
        name: 'wdc-group-22',
        goal: 'enum compat',
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w.id,
        worktreeMode: 'NONE',
      });
      const tools = await listMcpServerTools(
        fake,
        group.orchestratorToken,
        group.orchestratorSessionId,
        'agent-workgroup-orchestrator-tools',
      );
      const roleCreate = tools.find((t) => t.name === 'role_create');
      expect(roleCreate).toBeTruthy();
      const modeSchema = roleCreate.inputSchema.properties.worktree_mode;
      expect(modeSchema.enum).toEqual(
        expect.arrayContaining(['INHERIT', 'ISOLATED', 'WORKING_DIRECTORY', 'WORKSPACE']),
      );
      expect(String(modeSchema.description)).toContain('WORKING_DIRECTORY 直接工作目录');
      expect(String(modeSchema.description)).toContain('WORKSPACE');
      expectNoForbiddenTerms(JSON.stringify(roleCreate), 'role_create schema');

      const callRole = (args: Record<string, unknown>) =>
        callPlatformTool(
          fake,
          group.orchestratorToken,
          group.orchestratorSessionId,
          'agent-workgroup-orchestrator-tools',
          'role_create',
          args,
        );
      const newRole = await callRole({
        slug: 'dev-new',
        subject: '开发新',
        initial_prompt: '实现',
        worktree_mode: 'WORKING_DIRECTORY',
      });
      expect(newRole.isError, JSON.stringify(newRole.data)).toBe(false);
      expect(newRole.data.worktree_mode).toBe('WORKING_DIRECTORY');
      expect(newRole.data.worktree_scope ?? null).toBeNull();
      const oldRole = await callRole({
        slug: 'dev-old',
        subject: '开发旧',
        initial_prompt: '实现',
        worktree_mode: 'WORKSPACE',
      });
      expect(oldRole.isError, JSON.stringify(oldRole.data)).toBe(false);
      expect(oldRole.data.worktree_mode).toBe('WORKING_DIRECTORY');
      expect(oldRole.data.worktree_scope ?? null).toBeNull();
      const db = await readDb();
      const memberRowsBeforeBad = await db.collection('workgroupmembers').countDocuments({
        workgroupId: new mongoose.Types.ObjectId(group.view.id),
      });
      const bad = await callRole({
        slug: 'dev-bad',
        subject: '非法',
        initial_prompt: '实现',
        worktree_mode: 'BAD_MODE',
      });
      expect(bad.isError).toBe(true);
      expect(bad.data.code).toBe('INVALID_PARAMS');
      expect(
        await db.collection('workgroupmembers').countDocuments({
          workgroupId: new mongoose.Types.ObjectId(group.view.id),
        }),
      ).toBe(memberRowsBeforeBad);

      const fetched = await queryWorkgroup(user.token, group.view.id);
      for (const member of fetched.members) {
        expect(member.worktreeMode).not.toBe('WORKSPACE');
      }
      for (const slug of ['dev-new', 'dev-old']) {
        const member = fetched.members.find((m: any) => m.slug === slug);
        expect(member?.worktreeMode).toBe('WORKING_DIRECTORY');
        expect(member?.worktreeScope ?? null).toBeNull();
        const raw = await db.collection('workgroupmembers').findOne({
          workgroupId: new mongoose.Types.ObjectId(group.view.id),
          slug,
        });
        expect(['WORKING_DIRECTORY', 'WORKSPACE']).toContain(raw?.worktreeMode);
        expect(member?.sessionId).toBeTruthy();
        const memberSession = await querySession(user.token, member.sessionId);
        expect(memberSession.workingDirectoryId).toBe(w.id);
      }
    },
    90_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC23 平台 MCP 工具描述/提示词/资源正文术语 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc23');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/mcp-23`);
      const adminSession = await setupWorkflowAdminSession(user.token, fake, w.id, 'wdc23');
      const adminTools = await listMcpServerTools(
        fake,
        adminSession.aiSessionToken,
        adminSession.aiSessionId,
        'agent-workflow-admin-tools',
      );
      expectNoForbiddenTerms(JSON.stringify(adminTools), 'agent-workflow-admin-tools');
      const adminLists = await readMcpServerResource(
        fake,
        adminSession.aiSessionToken,
        adminSession.aiSessionId,
        'agent-workflow-admin-tools',
        'resources/list',
      );
      const resourceUris = (adminLists.resources ?? []).map((r: any) => r.uri);
      expect(resourceUris).toEqual(
        expect.arrayContaining([
          'zag://agent-workflow-admin-tools/prompt/workflow-schema',
          'zag://agent-workflow-admin-tools/prompt/workflow-project-persistence',
        ]),
      );
      for (const uri of [
        'zag://agent-workflow-admin-tools/prompt/workflow-schema',
        'zag://agent-workflow-admin-tools/prompt/workflow-project-persistence',
      ]) {
        const resource = await readMcpServerResource(
          fake,
          adminSession.aiSessionToken,
          adminSession.aiSessionId,
          'agent-workflow-admin-tools',
          'resources/read',
          { uri },
        );
        const text = String(resource.contents?.[0]?.text ?? '');
        expect(resource.contents?.[0]?.mimeType).toBe('text/markdown');
        expect(text.length).toBeGreaterThan(0);
        expectNoForbiddenTerms(text, `resource ${uri}`);
        if (uri.endsWith('workflow-project-persistence')) {
          expect(text).toMatch(/工作目录|云容器/);
        }
      }
      const workflowTools = await listMcpServerTools(
        fake,
        adminSession.aiSessionToken,
        adminSession.aiSessionId,
        'agent-workflow-tools',
      );
      expectNoForbiddenTerms(JSON.stringify(workflowTools), 'agent-workflow-tools');

      const group = await createWorkgroupWithOrchestrator(user.token, fake, {
        name: 'wdc-group-23',
        goal: 'terms',
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w.id,
        worktreeMode: 'NONE',
      });
      const workgroupTools = await listMcpServerTools(
        fake,
        group.orchestratorToken,
        group.orchestratorSessionId,
        'agent-workgroup-tools',
      );
      expectNoForbiddenTerms(JSON.stringify(workgroupTools), 'agent-workgroup-tools');
      const orchestratorTools = await listMcpServerTools(
        fake,
        group.orchestratorToken,
        group.orchestratorSessionId,
        'agent-workgroup-orchestrator-tools',
      );
      expectNoForbiddenTerms(JSON.stringify(orchestratorTools), 'agent-workgroup-orchestrator-tools');
      const roleCreate = orchestratorTools.find((t) => t.name === 'role_create');
      expect(String(roleCreate?.description)).toContain('工作目录');
      expect(String(roleCreate?.inputSchema?.properties?.worktree_mode?.description)).toContain(
        'WORKING_DIRECTORY 直接工作目录',
      );
      // workgroup orchestrator prompt 已写入会话启动载荷（如控制器收到）也应使用 canonical 术语
      const promptText = JSON.stringify(fake.starts);
      expectNoForbiddenTerms(promptText, 'fake acp:start payloads');
      expect(fake.starts.length).toBeGreaterThan(0);
    },
    120_000,
  );
});

describe('API-WDC24~31 权限、多租户、只读、未登录与旧数据 fallback', () => {
  it.skipIf(!HAS_MONGO)(
    'API-WDC24 团队共享工作区成员可见性与工作目录 CRUD (需 MONGODB_URI)',
    async () => {
      const admin = await createFrontUser();
      const team = await createTeamWorkspaceFixture(admin.token, admin.username, 'admin');
      const member = await createTeamUser(admin.token, team);
      const teamHeaders = { 'x-workspace-id': team.workspaceId };
      await addWorkspaceMember(admin.token, team.workspaceId, member.userId, teamHeaders);
      const fake = await withController(admin.token, 'wdc24', {
        workspaceIdHeader: team.workspaceId,
      });
      const w = await createWorkingDirectory(admin.token, fake.controllerId, `${HOME_DIR}/team-a`, teamHeaders);
      const memberList = await queryWorkingDirectories(member.token, fake.controllerId, teamHeaders);
      expect(memberList.map((r) => r.id)).toContain(w.id);
      const memberVisible = await queryVisibleWorkingDirectories(member.token, teamHeaders);
      expect(memberVisible.map((r) => r.id)).toContain(w.id);
      const wb = await createWorkingDirectory(member.token, fake.controllerId, `${HOME_DIR}/team-b`, teamHeaders);
      expect(wb.controllerId).toBe(fake.controllerId);
      const adminList = await queryWorkingDirectories(admin.token, fake.controllerId, teamHeaders);
      expect(adminList.map((r) => r.id).sort()).toEqual([w.id, wb.id].sort());

      const db = await readDb();
      const wRow = await db.collection('workingdirectories').findOne({ _id: new mongoose.Types.ObjectId(w.id) });
      const wbRow = await db.collection('workingdirectories').findOne({ _id: new mongoose.Types.ObjectId(wb.id) });
      const controllerRow = await db.collection('controllers').findOne({
        _id: new mongoose.Types.ObjectId(fake.controllerId),
      });
      expect(String(wRow?.tenantId)).toBe(String(controllerRow?.tenantId));
      expect(String(wbRow?.tenantId)).toBe(String(controllerRow?.tenantId));
      expect(String(wbRow?.tenantId)).toBe(team.tenantId);
    },
    60_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC25 跨用户/跨租户隔离与零副作用 (需 MONGODB_URI)',
    async () => {
      const owner = await createFrontUser();
      const other = await createFrontUser();
      const fake = await withController(owner.token, 'wdc25');
      const fakeOther = await withController(other.token, 'wdc25-other');
      const w = await createWorkingDirectory(owner.token, fake.controllerId, `${HOME_DIR}/iso-a`);
      const session = await createSession(owner.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w.id,
      });
      const instance = await instantiateWorkflow(owner.token, {
        source: 'BLANK',
        controllerId: fake.controllerId,
        workingDirectoryId: w.id,
        name: 'wdc25-wf',
        nodes: defaultWorkflowNodes(),
      });
      const group = await createWorkgroup(owner.token, {
        name: 'wdc25-group',
        goal: 'isolation',
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w.id,
        worktreeMode: 'NONE',
      });
      const hostId = await seedCloudHost(owner, {
        controllerId: fake.controllerId,
        workingDirectoryId: w.id,
      });
      const db = await readDb();
      const before = {
        workingDirectory: await db.collection('workingdirectories').findOne({ _id: new mongoose.Types.ObjectId(w.id) }),
        session: await db.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(session.id) }),
        instance: await db.collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(instance.id) }),
        group: await db.collection('workgroups').findOne({ _id: new mongoose.Types.ObjectId(group.id) }),
        host: await db.collection('cloudhosts').findOne({ _id: new mongoose.Types.ObjectId(hostId) }),
      };
      const countsBefore = {
        sessions: await countDocs('sessions'),
        instances: await countDocs('workflowinstances'),
        groups: await countDocs('workgroups'),
        workingDirs: await countDocs('workingdirectories'),
      };
      const startsBefore = fake.starts.length;
      const gitInitsBefore = fake.gitInits.length;

      const toggleErr = await gqlError(
        `mutation($id: ID!) { toggleWorkingDirectory(id: $id) { id isEnabled } }`,
        { id: w.id },
        other.token,
      );
      expect(toggleErr.message).toBe('Working directory not found');
      const setBranchErr = await gqlError(
        `mutation($id: ID!) { setWorkingDirectoryDefaultBranch(id: $id, defaultBranch: "hack") { id } }`,
        { id: w.id },
        other.token,
      );
      expect(setBranchErr.message).toBe('Working directory not found');
      const deleteResult = await deleteWorkingDirectory(other.token, w.id);
      expect(deleteResult).toBe(false);
      const legacyToggleErr = await gqlError(
        `mutation($id: ID!) { toggleWorkspace(id: $id) { id } }`,
        { id: w.id },
        other.token,
      );
      expect(legacyToggleErr.message).toBe('Workspace not found');

      for (const [field, value] of [
        ['workingDirectoryId', w.id],
        ['workspaceId', w.id],
      ] as const) {
        const sessionErr = await gqlError(
          `mutation($input: CreateSessionInput!) { createSession(input: $input) { session { id } } }`,
          { input: { controllerId: fakeOther.controllerId, acpServerType: 'opencode', [field]: value } },
          other.token,
        );
        expect(sessionErr.message).toMatch(/not found|Working directory not found|不存在/i);
      }
      for (const [field, value] of [
        ['workingDirectoryId', w.id],
        ['workspaceId', w.id],
      ] as const) {
        const wfErr = await gqlError(
          `mutation($input: InstantiateWorkflowInput!) { instantiateWorkflow(input: $input) { id } }`,
          {
            input: {
              source: 'BLANK',
              controllerId: fakeOther.controllerId,
              name: 'wdc25-other-wf',
              nodes: defaultWorkflowNodes(),
              [field]: value,
            },
          },
          other.token,
        );
        expect(wfErr.message).toMatch(/not found|Working directory not found|不存在/i);
      }
      for (const [field, value] of [
        ['workingDirectoryId', w.id],
        ['controllerWorkspaceId', w.id],
      ] as const) {
        const groupErr = await gqlError(
          `mutation($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id } }`,
          {
            input: {
              name: 'wdc25-other-group',
              goal: 'x',
              controllerId: fakeOther.controllerId,
              acpServerType: 'opencode',
              worktreeMode: 'NONE',
              [field]: value,
            },
          },
          other.token,
        );
        expect(groupErr.message).toMatch(/not found|Working directory not found|不存在/i);
      }
      const continueErr = await gqlError(
        `mutation($id: ID!, $input: ContinueWorkflowInstanceInput!) { continueWorkflowInstance(id: $id, input: $input) { id } }`,
        {
          id: instance.id,
          input: {
            controllerId: fakeOther.controllerId,
            workingDirectoryId: w.id,
            harnessMappings: [],
          },
        },
        other.token,
      );
      expect(continueErr.message).toMatch(/not found|不存在|无权限/i);
      expect(await queryWorkflowInstance(other.token, instance.id)).toBeNull();
      expect(await queryWorkgroup(other.token, group.id)).toBeNull();
      expect(await queryCloudHost(other.token, hostId)).toBeNull();
      expect((await queryWorkingDirectories(other.token, fake.controllerId)).length).toBe(0);
      expect(await querySession(other.token, session.id)).toBeNull();

      expect(fake.starts.length).toBe(startsBefore);
      expect(fake.gitInits.length).toBe(gitInitsBefore);
      expect(await countDocs('sessions')).toBe(countsBefore.sessions);
      expect(await countDocs('workflowinstances')).toBe(countsBefore.instances);
      expect(await countDocs('workgroups')).toBe(countsBefore.groups);
      expect(await countDocs('workingdirectories')).toBe(countsBefore.workingDirs);
      expect(await db.collection('workingdirectories').findOne({ _id: new mongoose.Types.ObjectId(w.id) })).toEqual(
        before.workingDirectory,
      );
      expect(await db.collection('sessions').findOne({ _id: new mongoose.Types.ObjectId(session.id) })).toEqual(
        before.session,
      );
      expect(await db.collection('workflowinstances').findOne({ _id: new mongoose.Types.ObjectId(instance.id) })).toEqual(
        before.instance,
      );
      expect(await db.collection('workgroups').findOne({ _id: new mongoose.Types.ObjectId(group.id) })).toEqual(
        before.group,
      );
      expect(await db.collection('cloudhosts').findOne({ _id: new mongoose.Types.ObjectId(hostId) })).toEqual(
        before.host,
      );
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC26 全局只读工作区写路径零副作用 (需 MONGODB_URI)',
    async () => {
      const admin = await createFrontUser();
      const team = await createTeamWorkspaceFixture(admin.token, admin.username, 'admin');
      const developer = await createTeamUser(admin.token, team);
      const globalHeaders = { 'x-workspace-id': team.globalWorkspaceId };
      const devHeaders = { 'x-workspace-id': team.globalWorkspaceId };
      const fake = await withController(admin.token, 'wdc26', {
        workspaceIdHeader: team.globalWorkspaceId,
      });
      const w = await createWorkingDirectory(
        admin.token,
        fake.controllerId,
        `${HOME_DIR}/ro-global`,
        globalHeaders,
      );
      const wt = `${HOME_DIR}/ro-global/.wt-ro`;
      setFakeWorktrees(fake, [{ path: wt, branch: 'ro' }]);
      // admin 先创建管理员会话与工作组（含 orchestrator 会话），后续降级为 developer 复用其会话 token 验证平台 MCP 只读拒绝
      const adminSession = await createSession(
        admin.token,
        {
          controllerId: fake.controllerId,
          acpServerType: 'opencode',
          workingDirectoryId: w.id,
        },
        globalHeaders,
      );
      await waitFor(
        () => fake.starts.find((entry) => entry.sessionId === adminSession.id),
        15_000,
        `admin session acp:start ${adminSession.id}`,
      );
      const adminSessionToken = fake.sessionToken(adminSession.id);
      const group = await createWorkgroupWithOrchestrator(
        admin.token,
        fake,
        {
          name: 'wdc26-group',
          goal: 'ro',
          controllerId: fake.controllerId,
          acpServerType: 'opencode',
          workingDirectoryId: w.id,
          worktreeMode: 'NONE',
        },
        globalHeaders,
      );

      const db = await readDb();
      const teamObjectId = new mongoose.Types.ObjectId(team.tenantId);
      const snapshotCollections = async () => {
        const scoped = async (name: string) =>
          db
            .collection(name)
            .find({ tenantId: teamObjectId })
            .sort({ _id: 1 })
            .toArray();
        return {
          sessions: await scoped('sessions'),
          workflowinstances: await scoped('workflowinstances'),
          workgroups: await scoped('workgroups'),
          workingdirectories: await scoped('workingdirectories'),
          controllerworkspaces: await scoped('controllerworkspaces'),
          configuredworkflows: await scoped('configuredworkflows'),
          cloud_host_issues_linkages: await scoped('cloud_host_issues_linkages'),
        };
      };
      const baseline = await snapshotCollections();
      expect(baseline.sessions.length).toBeGreaterThan(0);
      expect(baseline.workgroups.length).toBeGreaterThan(0);
      expect(baseline.workingdirectories.length).toBeGreaterThan(0);
      const baselineCounts = {
        sessions: baseline.sessions.length,
        workflowinstances: baseline.workflowinstances.length,
        workgroups: baseline.workgroups.length,
        workingdirectories: baseline.workingdirectories.length,
        dirs: (await queryWorkingDirectories(developer.token, fake.controllerId, devHeaders)).length,
        starts: fake.starts.length,
        gitInits: fake.gitInits.length,
        fsMkdirs: fake.fsMkdirs.length,
        removes: fake.worktreeRemoves.length,
        worktreeAdds: fake.worktreeAdds.length,
        coauthors: fake.coauthors.length,
      };
      expect(baselineCounts.dirs).toBeGreaterThan(0);
      const writes: Array<() => Promise<any>> = [
        () =>
          gql(
            `mutation($input: CreateWorkingDirectoryInput!) { createWorkingDirectory(input: $input) { id } }`,
            { input: { controllerId: fake.controllerId, path: `${HOME_DIR}/ro-global-new` } },
            developer.token,
            devHeaders,
          ),
        () => toggleWorkingDirectory(developer.token, w.id, devHeaders),
        () => deleteWorkingDirectory(developer.token, w.id, devHeaders),
        () => clearWorkingDirectories(developer.token, fake.controllerId, devHeaders),
        () => setDefaultBranch(developer.token, w.id, 'hack', devHeaders),
        () => initGitRepo(developer.token, fake.controllerId, w.id, devHeaders),
        () => createFolder(developer.token, fake.controllerId, HOME_DIR, 'ro-folder', devHeaders),
        () => deleteWorktree(developer.token, fake.controllerId, w.id, wt, devHeaders),
        () => detectGitRepo(developer.token, fake.controllerId, w.id, false, devHeaders),
        () =>
          createSession(
            developer.token,
            {
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              workingDirectoryId: w.id,
            },
            devHeaders,
          ),
        () =>
          createSession(
            developer.token,
            {
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              workspaceId: w.id,
            },
            devHeaders,
          ),
        () =>
          createSession(
            developer.token,
            {
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              workingDirectoryId: w.id,
              enableWorktree: true,
              worktreeBranchSuffix: 'ro-branch',
            },
            devHeaders,
          ),
        () =>
          createSession(
            developer.token,
            {
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              workingDirectoryId: w.id,
              existingWorktreePath: wt,
            },
            devHeaders,
          ),
        () =>
          instantiateWorkflow(
            developer.token,
            {
              source: 'BLANK',
              controllerId: fake.controllerId,
              workingDirectoryId: w.id,
              name: 'wdc26-wf',
              nodes: defaultWorkflowNodes(),
            },
            devHeaders,
          ),
        () =>
          instantiateWorkflow(
            developer.token,
            {
              source: 'BLANK',
              controllerId: fake.controllerId,
              workspaceId: w.id,
              name: 'wdc26-wf-old',
              nodes: defaultWorkflowNodes(),
            },
            devHeaders,
          ),
        () =>
          createWorkgroup(
            developer.token,
            {
              name: 'wdc26-wg-dev',
              goal: 'ro',
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              workingDirectoryId: w.id,
              worktreeMode: 'GROUP_SHARED',
            },
            devHeaders,
          ),
        () =>
          createWorkgroup(
            developer.token,
            {
              name: 'wdc26-wg-dev-old',
              goal: 'ro',
              controllerId: fake.controllerId,
              acpServerType: 'opencode',
              controllerWorkspaceId: w.id,
              worktreeMode: 'GROUP_SHARED',
            },
            devHeaders,
          ),
        // 旧别名写入口同样必须在副作用前拒绝
        () =>
          gql(
            `mutation($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id } }`,
            { input: { controllerId: fake.controllerId, path: `${HOME_DIR}/ro-global-old` } },
            developer.token,
            devHeaders,
          ),
        () =>
          gql(
            `mutation($id: ID!) { toggleWorkspace(id: $id) { id } }`,
            { id: w.id },
            developer.token,
            devHeaders,
          ),
        () =>
          gql(
            `mutation($id: ID!, $defaultBranch: String!) { setWorkspaceDefaultBranch(id: $id, defaultBranch: $defaultBranch) { id } }`,
            { id: w.id, defaultBranch: 'hack' },
            developer.token,
            devHeaders,
          ),
        () =>
          gql(
            `mutation($controllerId: ID!) { clearWorkspaces(controllerId: $controllerId) }`,
            { controllerId: fake.controllerId },
            developer.token,
            devHeaders,
          ),
        () =>
          gql(
            `mutation($id: ID!) { deleteWorkspace(id: $id) }`,
            { id: w.id },
            developer.token,
            devHeaders,
          ),
      ];
      for (const write of writes) {
        await expect(write(), '只读全局工作区写操作必须拒绝').rejects.toThrow(
          'global workspace is read-only',
        );
      }
      // 其余写服务入口：读锁前/控制器命令与模型调用前统一顶层拒绝（非 per-item 吞错）
      const expectGqlReadOnly = async (
        label: string,
        query: string,
        variables: Record<string, unknown>,
      ) => {
        const err = await gqlError(query, variables, developer.token, devHeaders);
        expect(err.errors.length, `${label} 应返回 GraphQL errors`).toBeGreaterThan(0);
        expect(err.message, label).toBe('global workspace is read-only');
      };
      const randomId = new mongoose.Types.ObjectId().toString();
      await expectGqlReadOnly(
        'continueWorkflowInstance',
        `mutation($id: ID!, $input: ContinueWorkflowInstanceInput!) { continueWorkflowInstance(id: $id, input: $input) { id } }`,
        {
          id: randomId,
          input: {
            controllerId: fake.controllerId,
            workingDirectoryId: w.id,
            createWorkflowWorktree: true,
            harnessMappings: [],
          },
        },
      );
      await expectGqlReadOnly(
        'importHistorySessions',
        `mutation($controllerId: ID!, $workingDirectoryId: ID, $sessionIds: [String!]!) { importHistorySessions(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, sessionIds: $sessionIds) { sessionId success error } }`,
        {
          controllerId: fake.controllerId,
          workingDirectoryId: w.id,
          sessionIds: ['hist-ro-1'],
        },
      );
      await expectGqlReadOnly(
        'handoffSession',
        `mutation($input: HandoffSessionInput!) { handoffSession(input: $input) { session { id } } }`,
        {
          input: {
            sourceSessionId: adminSession.id,
            targetAcpServerType: 'opencode',
          },
        },
      );
      await expectGqlReadOnly(
        'configureRepoWorkflow',
        `mutation($input: ConfigureRepoWorkflowInput!) { configureRepoWorkflow(input: $input) { id } }`,
        {
          input: {
            workingDirectoryId: w.id,
            fileName: 'dev.json',
            name: 'ro-repo-cfg',
            nodes: defaultWorkflowNodes(),
          },
        },
      );
      for (const [label, query, variables] of [
        [
          'configureWorkflow',
          `mutation($templateId: ID!, $input: ConfigureWorkflowInput!) { configureWorkflow(templateId: $templateId, input: $input) { id } }`,
          {
            templateId: randomId,
            input: { controllerId: fake.controllerId, name: 'ro-cfg', nodes: defaultWorkflowNodes() },
          },
        ],
        [
          'updateConfiguredWorkflow',
          `mutation($id: ID!, $input: ConfigureWorkflowInput!) { updateConfiguredWorkflow(id: $id, input: $input) { id } }`,
          {
            id: randomId,
            input: { controllerId: fake.controllerId, name: 'ro-cfg', nodes: defaultWorkflowNodes() },
          },
        ],
      ] as const) {
        await expectGqlReadOnly(label, query, variables as unknown as Record<string, unknown>);
      }
      const linkageInput = {
        controllerId: fake.controllerId,
        workingDirectoryId: w.id,
        configuredWorkflowId: randomId,
        labelName: 'ro-linkage',
        repoFullNames: ['a/b'],
      };
      for (const [label, query, variables] of [
        [
          'createCloudHostIssuesLinkage',
          `mutation($input: CloudHostIssuesLinkageInput!) { createCloudHostIssuesLinkage(input: $input) { id } }`,
          { input: linkageInput },
        ],
        [
          'updateCloudHostIssuesLinkage',
          `mutation($id: ID!, $input: CloudHostIssuesLinkageInput!) { updateCloudHostIssuesLinkage(id: $id, input: $input) { id } }`,
          { id: randomId, input: linkageInput },
        ],
        [
          'deleteCloudHostIssuesLinkage',
          `mutation($id: ID!) { deleteCloudHostIssuesLinkage(id: $id) }`,
          { id: randomId },
        ],
        [
          'cleanupCloudHostIssuesLabels',
          `mutation($controllerId: ID!) { cleanupCloudHostIssuesLabels(controllerId: $controllerId) { deleted failed } }`,
          { controllerId: fake.controllerId },
        ],
      ] as const) {
        await expectGqlReadOnly(label, query, variables as unknown as Record<string, unknown>);
      }

      // 只读查询仍可用
      expect(
        (await queryWorkingDirectories(developer.token, fake.controllerId, devHeaders)).map(
          (r) => r.id,
        ),
      ).toContain(w.id);
      expect(
        (await queryVisibleWorkingDirectories(developer.token, devHeaders)).map((r) => r.id),
      ).toContain(w.id);
      expect(
        (await queryWorkingDirectories(developer.token, fake.controllerId, devHeaders)).length,
      ).toBe(baselineCounts.dirs);

      // MCP 控制面只读工作区 create_session → READ_ONLY_WORKSPACE
      const pat = await createPat(developer.token, team.globalWorkspaceId, undefined, devHeaders);
      const mcpResult = await controlPlaneCall(pat.rawToken, 'create_session', {
        workspaceId: team.globalWorkspaceId,
        controllerId: fake.controllerId,
        workingDirectoryId: w.id,
      });
      expect(mcpResult.isError).toBe(true);
      expect(mcpResult.data.code).toBe('READ_ONLY_WORKSPACE');
      expect(mcpResult.data.message).toBe('global workspace is read-only');

      // 平台 MCP 只读 workgroup_create / role_create（复用 admin 既有会话 token，降级后上下文 readOnly）
      await updateDbDoc(
        'tenantmembers',
        {
          tenantId: new mongoose.Types.ObjectId(team.tenantId),
          userId: new mongoose.Types.ObjectId(admin.userId),
        },
        { $set: { role: 'developer' } },
      );
      const wgCreate = await callPlatformTool(
        fake,
        adminSessionToken,
        adminSession.id,
        'agent-workgroup-tools',
        'workgroup_create',
        { name: 'wdc26-mcp-wg', goal: 'ro', worktree_mode: 'GROUP_SHARED' },
      );
      expect(wgCreate.isError).toBe(true);
      expect(wgCreate.data.message).toBe('global workspace is read-only');
      expect(wgCreate.data.code).toBe('FORBIDDEN');
      const roleCreate = await callPlatformTool(
        fake,
        group.orchestratorToken,
        group.orchestratorSessionId,
        'agent-workgroup-orchestrator-tools',
        'role_create',
        {
          slug: 'ro-role',
          subject: '只读角色',
          initial_prompt: '执行',
          worktree_mode: 'ISOLATED',
        },
      );
      expect(roleCreate.isError).toBe(true);
      expect(roleCreate.data.message).toBe('global workspace is read-only');
      expect(roleCreate.data.code).toBe('FORBIDDEN');

      // 零副作用：集合计数与既有数据快照均不变、控制器命令为 0
      expect(await snapshotCollections()).toEqual(baseline);
      expect(
        await countDocs('sessions', { tenantId: teamObjectId }),
      ).toBe(baselineCounts.sessions);
      expect(
        await countDocs('workflowinstances', { tenantId: teamObjectId }),
      ).toBe(baselineCounts.workflowinstances);
      expect(
        await countDocs('workgroups', { tenantId: teamObjectId }),
      ).toBe(baselineCounts.workgroups);
      expect(
        await countDocs('workingdirectories', { tenantId: teamObjectId }),
      ).toBe(baselineCounts.workingdirectories);
      expect(
        await countDocs('controllerworkspaces', { tenantId: teamObjectId }),
      ).toBe(baseline.controllerworkspaces.length);
      expect(fake.starts.length).toBe(baselineCounts.starts);
      expect(fake.gitInits.length).toBe(baselineCounts.gitInits);
      expect(fake.fsMkdirs.length).toBe(baselineCounts.fsMkdirs);
      expect(fake.worktreeRemoves.length).toBe(baselineCounts.removes);
      expect(fake.worktreeAdds.length).toBe(baselineCounts.worktreeAdds);
      expect(fake.coauthors.length).toBe(baselineCounts.coauthors);
      const groupFetched = await queryWorkgroup(developer.token, group.view.id, devHeaders);
      expect(groupFetched.id).toBe(group.view.id);
    },
    180_000,
  );

  it('API-WDC27 未登录/缺少 Token 拒绝', async () => {
    const queries: Array<[string, Record<string, unknown> | undefined]> = [
      ['query { workingDirectories(controllerId: "507f1f77bcf86cd799439011") { id } }', undefined],
      ['query { visibleWorkingDirectories { id } }', undefined],
      ['query { controllerWorkspaces(controllerId: "507f1f77bcf86cd799439011") { id } }', undefined],
      ['query { workspaces { id } }', undefined],
      ['mutation($input: CreateWorkingDirectoryInput!) { createWorkingDirectory(input: $input) { id } }', {
        input: { controllerId: '507f1f77bcf86cd799439011', path: '/tmp/x' },
      }],
      ['mutation($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id } }', {
        input: { controllerId: '507f1f77bcf86cd799439011', path: '/tmp/x' },
      }],
      ['mutation($id: ID!) { toggleWorkspace(id: $id) { id } }', { id: '507f1f77bcf86cd799439011' }],
      ['mutation($id: ID!) { deleteWorkspace(id: $id) }', { id: '507f1f77bcf86cd799439011' }],
      ['mutation($controllerId: ID!) { clearWorkspaces(controllerId: $controllerId) }', {
        controllerId: '507f1f77bcf86cd799439011',
      }],
      ['mutation($id: ID!, $defaultBranch: String!) { setWorkspaceDefaultBranch(id: $id, defaultBranch: $defaultBranch) { id } }', {
        id: '507f1f77bcf86cd799439011',
        defaultBranch: 'main',
      }],
      ['mutation($id: ID!) { workingDirectoryArchiveImpact(id: $id) { sessionCount } }', {
        id: '507f1f77bcf86cd799439011',
      }],
      ['mutation($id: ID!) { workspaceArchiveImpact(id: $id) { sessionCount } }', {
        id: '507f1f77bcf86cd799439011',
      }],
      ['query { session(id: "507f1f77bcf86cd799439011") { id workingDirectoryId } }', undefined],
    ];
    for (const [query, variables] of queries) {
      const res = await gqlRaw(query, variables);
      expect(res.errors?.[0]?.message, query).toBe('Not authenticated');
    }
    const url = `${(await import('./working-directory-cloud-container-support.js')).API_URL.replace(/\/graphql\/?$/, '')}/mcp/control-plane`;
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } },
    });
    for (const headers of [
      { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: 'Bearer invalid-pat',
      },
    ]) {
      const res = await fetch(url, { method: 'POST', headers, body });
      expect(res.status).toBe(401);
      const text = await res.text();
      expect(text).not.toMatch(/cloudHost|secret|token=/i);
      expect(JSON.parse(text)).toEqual({ error: 'unauthorized', code: 'PAT_INVALID' });
    }
  });

  it.skipIf(!HAS_MONGO)(
    'API-WDC28 旧集合/旧字段/旧枚举历史数据 fallback (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc28');
      const db = await readDb();
      const tenantWs = await personalWorkspaceId(user.token);
      const wOldId = new mongoose.Types.ObjectId();
      await insertLegacyDoc('controllerworkspaces', {
        _id: wOldId,
        userId: new mongoose.Types.ObjectId(user.userId),
        tenantId: new mongoose.Types.ObjectId(user.tenantId),
        controllerId: new mongoose.Types.ObjectId(fake.controllerId),
        name: 'legacy-wd',
        path: `${HOME_DIR}/legacy-wd`,
        isEnabled: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      expect(await db.collection('workingdirectories').findOne({ _id: wOldId })).toBeNull();
      const list = await queryWorkingDirectories(user.token, fake.controllerId);
      expect(list.map((r) => r.id)).toContain(wOldId.toString());
      const visible = await queryVisibleWorkingDirectories(user.token);
      expect(visible.map((r) => r.id)).toContain(wOldId.toString());

      // 旧字段会话：通过 API 创建后直改模拟旧实例写入窗口
      const wOld = list.find((r) => r.id === wOldId.toString());
      const session = await createSession(user.token, {
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: wOld.id,
      });
      await db.collection('sessions').updateOne(
        { _id: new mongoose.Types.ObjectId(session.id) },
        { $unset: { workingDirectoryId: '' }, $set: { controllerWorkspaceId: wOldId } },
      );
      const fallbackSession = await querySession(user.token, session.id);
      expect(fallbackSession.workingDirectoryId).toBe(wOldId.toString());
      const allSessions = await querySessions(user.token, { controllerId: fake.controllerId });
      expect(allSessions.some((s) => s.id === session.id && s.workingDirectoryId === wOldId.toString())).toBe(true);

      // 旧字段工作流实例 + continuationHistory 旧字段
      const instance = await instantiateWorkflow(user.token, {
        source: 'BLANK',
        controllerId: fake.controllerId,
        workingDirectoryId: wOld.id,
        name: 'wdc28-wf',
        nodes: defaultWorkflowNodes(),
      });
      await db.collection('workflowinstances').updateOne(
        { _id: new mongoose.Types.ObjectId(instance.id) },
        {
          $unset: { workingDirectoryId: '' },
          $set: {
            workspaceId: wOldId,
            continuationHistory: [{
              fromControllerId: new mongoose.Types.ObjectId(fake.controllerId),
              fromWorkspaceId: wOldId,
              toControllerId: new mongoose.Types.ObjectId(fake.controllerId),
              toWorkspaceId: wOldId,
              at: new Date(),
            }],
          },
        },
      );
      const fallbackWorkflow = await queryWorkflowInstance(user.token, instance.id);
      expect(fallbackWorkflow.workingDirectoryId).toBe(wOldId.toString());
      expect(fallbackWorkflow.workspaceId).toBe(wOldId.toString());
      expect(fallbackWorkflow.continuationHistory[0]).toMatchObject({
        fromWorkingDirectoryId: wOldId.toString(),
        fromWorkspaceId: wOldId.toString(),
        toWorkingDirectoryId: wOldId.toString(),
        toWorkspaceId: wOldId.toString(),
      });
      const listedWorkflows = await queryWorkflowInstances(user.token, { workingDirectoryId: wOld.id });
      expect(listedWorkflows.some((r) => r.id === instance.id)).toBe(true);

      // 旧字段 configuredWorkflow
      const configured = await configureRepoWorkflow(user.token, {
        fileName: 'legacy.json',
        name: 'wdc28-cfg',
        nodes: defaultWorkflowNodes(),
        workingDirectoryId: wOld.id,
      });
      await db.collection('configuredworkflows').updateOne(
        { _id: new mongoose.Types.ObjectId(configured.id) },
        { $unset: { sourceWorkingDirectoryId: '' }, $set: { sourceWorkspaceId: wOldId } },
      );
      const fallbackConfigured = await queryConfiguredWorkflow(user.token, configured.id);
      expect(fallbackConfigured.sourceWorkingDirectoryId).toBe(wOldId.toString());
      expect(fallbackConfigured.sourceWorkspaceId).toBe(wOldId.toString());
      expect(fallbackConfigured.resourceWorkspaceId).toBe(tenantWs);

      // 旧字段 CloudHost
      const hostId = await seedCloudHost(user, { controllerId: fake.controllerId, legacyWorkspaceId: wOldId.toString() });
      const fallbackHost = await queryCloudHost(user.token, hostId);
      expect(fallbackHost.workingDirectoryId).toBe(wOldId.toString());
      expect(fallbackHost.workspaceId).toBe(tenantWs);
      expect(fallbackHost.workspaceId).not.toBe(wOldId.toString());

      // 旧字段 Workgroup + 成员旧枚举 WORKSPACE
      const group = await createWorkgroup(user.token, {
        name: 'wdc28-group',
        goal: 'legacy',
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: wOld.id,
        worktreeMode: 'NONE',
      });
      await db.collection('workgroups').updateOne(
        { _id: new mongoose.Types.ObjectId(group.id) },
        { $unset: { workingDirectoryId: '', projectWorkspaceId: '' }, $set: { controllerWorkspaceId: wOldId } },
      );
      await db.collection('workgroupmembers').updateMany(
        { workgroupId: new mongoose.Types.ObjectId(group.id), kind: { $ne: 'HUMAN' } },
        { $set: { worktreeMode: 'WORKSPACE' } },
      );
      const fallbackGroup = await queryWorkgroup(user.token, group.id);
      expect(fallbackGroup.workingDirectory.id).toBe(wOldId.toString());
      expect(fallbackGroup.projectWorkspace.id).toBe(wOldId.toString());
      for (const member of fallbackGroup.members) {
        expect(member.worktreeMode).not.toBe('WORKSPACE');
      }
      const nonHuman = fallbackGroup.members.filter((m: any) => m.kind !== 'HUMAN');
      expect(nonHuman.length).toBeGreaterThan(0);
      for (const member of nonHuman) expect(member.worktreeMode).toBe('WORKING_DIRECTORY');

      // 对旧集合 Wold 执行写操作：双集合写回（legacy mirror canonical 同 _id）
      const toggled = await toggleWorkingDirectory(user.token, wOldId.toString());
      expect(toggled.isEnabled).toBe(false);
      const branched = await setDefaultBranch(user.token, wOldId.toString(), 'trunk');
      expect(branched.defaultBranch).toBe('trunk');
      const canonicalMirror = await db.collection('workingdirectories').findOne({ _id: wOldId });
      expect(canonicalMirror).toBeTruthy();
      expect(canonicalMirror?.isEnabled).toBe(false);
      expect(canonicalMirror?.defaultBranch).toBe('trunk');
      expect(await db.collection('workingdirectories').countDocuments({ _id: wOldId })).toBe(1);
      expect(await db.collection('controllerworkspaces').countDocuments({ _id: wOldId })).toBe(1);
      expect((await db.collection('controllerworkspaces').findOne({ _id: wOldId }))?.defaultBranch).toBe('trunk');
    },
    120_000,
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC29 旧枚举 WORKSPACE 读取归一与 canonical 值回归（窗口边界） (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc29');
      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/enum-a`);
      const group = await createWorkgroupWithOrchestrator(user.token, fake, {
        name: 'wdc-group-29',
        goal: 'enum read',
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        workingDirectoryId: w.id,
        worktreeMode: 'NONE',
      });
      const db = await readDb();
      const workgroupId = new mongoose.Types.ObjectId(group.view.id);
      await db.collection('workgroupmembers').updateOne(
        { workgroupId, slug: 'orchestrator' },
        { $set: { worktreeMode: 'WORKSPACE' } },
      );
      const beforeRole = await db.collection('workgroupmembers').countDocuments({ workgroupId });
      const callRole = (args: Record<string, unknown>) =>
        callPlatformTool(
          fake,
          group.orchestratorToken,
          group.orchestratorSessionId,
          'agent-workgroup-orchestrator-tools',
          'role_create',
          args,
        );
      const newRole = await callRole({
        slug: 'wd-new',
        subject: '新值',
        initial_prompt: '实现',
        worktree_mode: 'WORKING_DIRECTORY',
      });
      expect(newRole.isError).toBe(false);
      expect(newRole.data.worktree_mode).toBe('WORKING_DIRECTORY');
      const oldRole = await callRole({
        slug: 'wd-old',
        subject: '旧值',
        initial_prompt: '实现',
        worktree_mode: 'WORKSPACE',
      });
      expect(oldRole.isError).toBe(false);
      expect(oldRole.data.worktree_mode).toBe('WORKING_DIRECTORY');
      for (const slug of ['wd-new', 'wd-old']) {
        const row = await db.collection('workgroupmembers').findOne({ workgroupId, slug });
        expect(['WORKING_DIRECTORY', 'WORKSPACE']).toContain(row?.worktreeMode);
      }
      const badRole = await callRole({
        slug: 'wd-bad',
        subject: '非法',
        initial_prompt: '实现',
        worktree_mode: 'BAD_MODE',
      });
      expect(badRole.isError).toBe(true);
      expect(badRole.data.code).toBe('INVALID_PARAMS');
      expect(await db.collection('workgroupmembers').countDocuments({ workgroupId })).toBe(beforeRole + 2);

      // 存量 WORKSPACE 行读取归一为 WORKING_DIRECTORY；存量 WORKING_DIRECTORY 行保持 canonical
      await db.collection('workgroupmembers').updateOne(
        { workgroupId, slug: 'wd-old' },
        { $set: { worktreeMode: 'WORKING_DIRECTORY' } },
      );
      const fetched = await queryWorkgroup(user.token, group.view.id);
      expect(fetched.members.find((m: any) => m.slug === 'orchestrator')?.worktreeMode).toBe(
        'WORKING_DIRECTORY',
      );
      expect(fetched.members.find((m: any) => m.slug === 'wd-old')?.worktreeMode).toBe(
        'WORKING_DIRECTORY',
      );
      for (const member of fetched.members) {
        expect(member.worktreeMode).not.toBe('WORKSPACE');
      }
      const membersList = await callPlatformTool(
        fake,
        group.orchestratorToken,
        group.orchestratorSessionId,
        'agent-workgroup-orchestrator-tools',
        'members_list',
        {},
      );
      expect(membersList.isError).toBe(false);
      expect(JSON.stringify(membersList.data)).not.toContain('worktreeMode');
    },
    90_000,
  );

  it.skipIf(!HAS_ADMIN_API || !process.env.INTERNAL_API_TOKEN)(
    'API-WDC30 admin-api 云容器文案与错误码回归 (需 ADMIN_API_URL/INTERNAL_API_TOKEN)',
    async () => {
      const res = await adminInternalRequest('POST', '/internal/billing/api-keys', {
        ownerType: 'tenant',
        ownerId: new mongoose.Types.ObjectId().toString(),
        name: 'wdc-key',
        scope: 'cloud_host',
        cloudHostId: 'not-a-valid-object-id',
      });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'INVALID_BODY' });
      expect(JSON.stringify(res.body)).not.toMatch(/云电脑|云主机/);
      const unauth = await adminInternalRequest('POST', '/internal/billing/api-keys', {}, null);
      expect(unauth.status).toBe(401);
      const badToken = await adminInternalRequest('POST', '/internal/billing/api-keys', {}, 'invalid-token');
      expect(badToken.status).toBe(401);
      expect(JSON.stringify(unauth.body)).not.toMatch(/云电脑|云主机/);
      expect(JSON.stringify(badToken.body)).not.toMatch(/云电脑|云主机/);

      // admin-api GraphQL schema 描述只读查询：展示 云容器 / 容器运行时实例 术语且无旧称
      const schemaRes = await fetch(ADMIN_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: `query {
            __schema {
              types {
                name
                description
                fields { name description args { name description } }
              }
            }
          }`,
        }),
      });
      expect(schemaRes.status).toBe(200);
      const schemaBody = (await schemaRes.json()) as {
        errors?: unknown[];
        data?: { __schema: { types: Array<{ name: string; description: string | null }> } };
      };
      expect(schemaBody.errors, JSON.stringify(schemaBody.errors)).toBeUndefined();
      const workloadKindType = schemaBody.data?.__schema.types.find(
        (type) => type.name === 'CloudWorkloadKind',
      );
      expect(workloadKindType).toBeTruthy();
      expect(workloadKindType?.description ?? '').toContain('云容器');
      expect(workloadKindType?.description ?? '').toContain('容器运行时实例');
      expectNoForbiddenTerms(JSON.stringify(schemaBody.data), 'admin GraphQL schema');
      expect(ADMIN_API_URL).toContain('/graphql');
    },
  );

  it.skipIf(!HAS_MONGO)(
    'API-WDC31 CloudHost 默认工作目录缺失/空态与 CloudHost.workspaceId 租户映射回归 (需 MONGODB_URI)',
    async () => {
      const user = await createFrontUser();
      const fake = await withController(user.token, 'wdc31');
      const tenantWs = await personalWorkspaceId(user.token);
      const h = await seedCloudHost(user, { controllerId: fake.controllerId });
      const host = await queryCloudHost(user.token, h);
      expect(host.workingDirectoryId).toBeNull();
      expect(host.defaultWorkingDirectory).toBeTruthy();
      expect(host.hasDefaultWorkingDirectory).toBe(false);
      expect(host.defaultWorkspace).toBe(host.defaultWorkingDirectory);
      expect(host.hasDefaultWorkspace).toBe(false);
      expect(host.workspaceId).toBe(tenantWs);

      const missingId = new mongoose.Types.ObjectId();
      const h3 = await seedCloudHost(user, {
        controllerId: fake.controllerId,
        workingDirectoryId: missingId.toString(),
      });
      const host3 = await queryCloudHost(user.token, h3);
      expect(host3.workingDirectoryId).toBe(missingId.toString());
      expect(host3.hasDefaultWorkingDirectory).toBe(true);
      expect(host3.defaultWorkingDirectory).toBeTruthy();
      expect(host3.defaultWorkingDirectory).not.toBe('');
      expect(host3.workspaceId).toBe(tenantWs);

      const w = await createWorkingDirectory(user.token, fake.controllerId, `${HOME_DIR}/host-legacy`);
      const h2 = await seedCloudHost(user, { controllerId: fake.controllerId, legacyWorkspaceId: w.id });
      const host2 = await queryCloudHost(user.token, h2);
      expect(host2.workingDirectoryId).toBe(w.id);
      expect(host2.defaultWorkingDirectory).toBe(`${HOME_DIR}/host-legacy`);
      expect(host2.workspaceId).toBe(tenantWs);
    },
    60_000,
  );
});

// helper kept at bottom to avoid cyclic type import noise
async function controlPlaneToolFromAdmin(
  fake: WdcFakeController,
  session: { aiSessionId: string; aiSessionToken: string },
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; data: any; text: string; body: any }> {
  const response = await callPlatformTool(
    fake,
    session.aiSessionToken,
    session.aiSessionId,
    'agent-workflow-admin-tools',
    toolName,
    args,
  );
  return response;
}
