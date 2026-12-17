import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import mongoose from 'mongoose';
import Redis from 'ioredis';
import {
  API_URL,
  CONTROLLER_API_URL,
  MONGODB_URI,
  REDIS_URL,
  HAS_MONGO,
  HAS_REDIS,
  HOME_DIR,
  gql,
  gqlRaw,
  gqlRequest,
  gqlError,
  waitFor,
  sleep,
  registerFakeController as registerBaseFakeController,
  createWorkspace as createBaseWorkspace,
  createFrontUser,
  createTeamWorkspaceFixture,
  readControllerDoc,
  readSessionDoc,
  readWorkflowDoc,
  readWorkgroupDoc,
  getDb as baseGetDb,
  oid,
  relayMcpTool as baseRelayMcpTool,
  mcpCall as baseMcpCall,
  callAdminTool as baseCallAdminTool,
  callWorkgroupTool as baseCallWorkgroupTool,
  setupActiveWorkflow as baseSetupActiveWorkflow,
  addTeamMember as baseAddTeamMember,
  waitSessionIdling as baseWaitSessionIdling,
  type FakeController,
  type FakeControllerOptions,
} from './workflow-resource-scope-support.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';
import {
  McpTestClient,
  createPat as baseCreatePat,
  futureIso,
  personalWorkspaceId,
} from '../support/control-plane.js';

export {
  API_URL,
  CONTROLLER_API_URL,
  MONGODB_URI,
  REDIS_URL,
  HAS_MONGO,
  HAS_REDIS,
  HOME_DIR,
  gql,
  gqlRaw,
  gqlRequest,
  gqlError,
  waitFor,
  sleep,
  createFrontUser,
  createTeamWorkspaceFixture,
  McpTestClient,
  futureIso,
  personalWorkspaceId,
  readControllerDoc,
  readSessionDoc,
  readWorkflowDoc,
  readWorkgroupDoc,
  oid,
  baseRelayMcpTool as relayMcpTool,
  baseMcpCall as mcpCall,
  baseCallAdminTool as callAdminTool,
  baseCallWorkgroupTool as callWorkgroupTool,
  baseAddTeamMember as addTeamMember,
};

export const HAS_ADMIN_API = Boolean(process.env.ADMIN_API_URL);
export const ADMIN_API_URL = process.env.ADMIN_API_URL ?? '';

export interface WdcFakeController extends FakeController {
  scans: Array<Record<string, any>>;
  fsMkdirs: Array<Record<string, any>>;
  gitInits: Array<Record<string, any>>;
  workflowScans: Array<Record<string, any>>;
  coauthors: Array<Record<string, any>>;
}

export interface WdcFakeOptions extends FakeControllerOptions {
  worktrees?: Array<{ repoPath: string; worktreePath: string; branch: string }>;
  scanResult?: Record<string, any>;
  scanFailure?: boolean;
  listSessions?: Array<Record<string, unknown>>;
  workflowTemplates?: Array<Record<string, unknown>>;
}

const DEFAULT_SCAN_RESULT = {
  success: true,
  sources: [
    {
      source: 'zag',
      knowledgeBases: [
        {
          folder: 'wdc-kb',
          schema: '{"name":"WDC 知识库","description":"测试库"}',
          documents: [{ path: 'guide.md', content: '# 指南\n\n正文' }],
        },
      ],
    },
    { source: 'docs-knowledges', knowledgeBases: [] },
    { source: 'docs-root', knowledgeBases: [] },
  ],
};

export async function registerFakeController(
  token: string,
  tag: string,
  opts: WdcFakeOptions = {},
): Promise<WdcFakeController> {
  const fake = (await registerBaseFakeController(token, tag, opts)) as WdcFakeController;
  fake.scans = [];
  fake.fsMkdirs = [];
  fake.gitInits = [];
  fake.workflowScans = [];
  fake.coauthors = [];
  if (opts.worktrees) fake.worktrees.push(...opts.worktrees);
  const client = fake.client;
  const sessionFixture = opts.listSessions ?? [
    { sessionId: `hist-${tag}-1`, title: '历史 1', cwd: String(opts.homeDir ?? HOME_DIR), updatedAt: new Date().toISOString() },
    { sessionId: `hist-${tag}-2`, title: '历史 2', cwd: String(opts.homeDir ?? HOME_DIR), updatedAt: null },
  ];
  const templateFixture = opts.workflowTemplates ?? [
    { fileName: 'dev-flow.json', content: JSON.stringify({ name: '仓库开发流程', description: '', nodes: defaultWorkflowNodes() }) },
  ];

  client.on('fs:browse', (data: Record<string, any>) => {
    client.emit('fs:browse:result', {
      requestId: data.requestId,
      entries: [{ name: 'project', path: `${HOME_DIR}/project`, isDirectory: true }],
    });
  });
  client.on('fs:home', (data: Record<string, any>) => {
    client.emit('fs:home:result', { requestId: data.requestId, path: HOME_DIR });
  });

  client.on('git:init', (data: Record<string, any>) => {
    fake.gitInits.push(data);
    client.emit('git:init:result', { requestId: data.requestId, success: true });
  });
  client.on('git:worktree:coauthor', (data: Record<string, any>) => {
    fake.coauthors.push(data);
    client.emit('git:worktree:coauthor:result', { requestId: data.requestId, success: true });
  });
  client.on('fs:mkdir', (data: Record<string, any>) => {
    fake.fsMkdirs.push(data);
    client.emit('fs:mkdir:result', {
      requestId: data.requestId,
      success: true,
      name: String(data.folderName ?? ''),
      path: `${String(data.parentPath ?? '')}/${String(data.folderName ?? '')}`,
    });
  });
  client.on('workflow-templates:scan', (data: Record<string, any>) => {
    fake.workflowScans.push(data);
    client.emit('workflow-templates:scan:result', {
      requestId: data.requestId,
      success: true,
      templates: templateFixture,
      truncated: false,
    });
  });
  client.on('acp:list-sessions', (data: Record<string, any>) => {
    client.emit('acp:list-sessions:result', {
      requestId: data.requestId,
      success: true,
      sessions: sessionFixture.map((item) => ({ ...item, cwd: String(data.cwd ?? item.cwd ?? '') })),
    });
  });
  client.on('acp:load-session', (data: Record<string, any>) => {
    client.emit('acp:load-session:result', {
      requestId: data.requestId,
      success: true,
      sessionId: data.sessionId,
      title: `History - ${data.sessionId}`,
      messages: [
        { direction: 'input', type: 'text', content: JSON.stringify({ text: 'hi' }) },
        { direction: 'output', type: 'text', content: JSON.stringify({ text: 'hello' }) },
      ],
    });
  });
  client.on('knowledge-bases:scan', (data: Record<string, any>) => {
    fake.scans.push(data);
    if (opts.scanFailure) {
      client.emit('knowledge-bases:scan:result', {
        requestId: data.requestId,
        success: false,
        error: 'scan failed',
      });
      return;
    }
    client.emit('knowledge-bases:scan:result', {
      requestId: data.requestId,
      ...(opts.scanResult ?? DEFAULT_SCAN_RESULT),
    });
  });
  return fake;
}

// ---------------------------------------------------------------------------
// Working directory GraphQL helpers
// ---------------------------------------------------------------------------

export const CREATE_WORKING_DIRECTORY = `
  mutation CreateWorkingDirectory($input: CreateWorkingDirectoryInput!) {
    createWorkingDirectory(input: $input) {
      id userId controllerId name path isEnabled isGitRepo defaultBranch createdAt updatedAt
    }
  }
`;
export const CREATE_WORKSPACE_LEGACY = `
  mutation CreateWorkspace($input: CreateWorkspaceInput!) {
    createWorkspace(input: $input) {
      id userId controllerId name path isEnabled isGitRepo defaultBranch createdAt updatedAt
    }
  }
`;
const WORKING_DIRECTORIES = `
  query WorkingDirectories($controllerId: ID!) {
    workingDirectories(controllerId: $controllerId) {
      id userId controllerId name path isEnabled isGitRepo defaultBranch createdAt updatedAt
    }
  }
`;
const VISIBLE_WORKING_DIRECTORIES = `
  query VisibleWorkingDirectories {
    visibleWorkingDirectories {
      id controllerId name path isEnabled isGitRepo defaultBranch
    }
  }
`;
const TOGGLE_WD = `mutation ToggleWd($id: ID!) { toggleWorkingDirectory(id: $id) { id isEnabled } }`;
const SET_DEFAULT_BRANCH = `mutation SetDefaultBranch($id: ID!, $defaultBranch: String!) { setWorkingDirectoryDefaultBranch(id: $id, defaultBranch: $defaultBranch) { id defaultBranch } }`;
const DELETE_WD = `mutation DeleteWd($id: ID!) { deleteWorkingDirectory(id: $id) }`;
const CLEAR_WD = `mutation ClearWd($controllerId: ID!) { clearWorkingDirectories(controllerId: $controllerId) }`;
const ARCHIVE_IMPACT = `mutation Impact($id: ID!) { workingDirectoryArchiveImpact(id: $id) { sessionCount } }`;
const LEGACY_ARCHIVE_IMPACT = `mutation LegacyImpact($id: ID!) { workspaceArchiveImpact(id: $id) { sessionCount } }`;
const WD_WORKTREES = `query WdWorktrees($controllerId: ID!, $workingDirectoryId: ID) { workingDirectoryWorktrees(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId) { path branch sessionCount sessions { id } } }`;
const LEGACY_WORKTREES = `query LegacyWorktrees($controllerId: ID!, $workspaceId: ID) { workspaceWorktrees(controllerId: $controllerId, workspaceId: $workspaceId) { path branch sessionCount } }`;
const DETECT_GIT = `query DetectGit($controllerId: ID!, $workingDirectoryId: ID, $workspaceId: ID) { detectGitRepo(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) { isGitRepo currentBranch branches defaultBranch } }`;
const INIT_GIT = `mutation InitGit($controllerId: ID!, $workingDirectoryId: ID) { initGitRepo(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId) }`;
const DELETE_WORKTREE = `mutation DeleteWorktree($controllerId: ID!, $workingDirectoryId: ID, $worktreePath: String!) { deleteWorktree(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, worktreePath: $worktreePath) { success closedSessionIds failures { sessionId error } error } }`;
const BROWSE_FOLDER = `query Browse($controllerId: ID!, $path: String) { browseFolder(controllerId: $controllerId, path: $path) { name path isDirectory } }`;
const HOME_DIRECTORY = `query HomeDir($controllerId: ID!) { getHomeDirectory(controllerId: $controllerId) }`;
const CREATE_FOLDER = `mutation CreateFolder($controllerId: ID!, $parentPath: String!, $folderName: String!) { createFolder(controllerId: $controllerId, parentPath: $parentPath, folderName: $folderName) { name path isDirectory } }`;

export async function createWorkingDirectory(
  token: string,
  controllerId: string,
  path?: string,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ createWorkingDirectory: any }>(
    CREATE_WORKING_DIRECTORY,
    { input: { controllerId, path: path ?? `${HOME_DIR}/project-${Date.now().toString(36)}` } },
    token,
    headers,
  );
  return data.createWorkingDirectory;
}

export async function createWorkingDirectoryLegacy(
  token: string,
  controllerId: string,
  path?: string,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ createWorkspace: any }>(
    CREATE_WORKSPACE_LEGACY,
    { input: { controllerId, path: path ?? `/home/fake/legacy-${Date.now().toString(36)}` } },
    token,
    headers,
  );
  return data.createWorkspace;
}

export async function queryWorkingDirectories(token: string, controllerId: string, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<{ workingDirectories: any[] }>(WORKING_DIRECTORIES, { controllerId }, token, headers)).workingDirectories;
}
export async function queryVisibleWorkingDirectories(token: string, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<{ visibleWorkingDirectories: any[] }>(VISIBLE_WORKING_DIRECTORIES, undefined, token, headers)).visibleWorkingDirectories;
}
export async function toggleWorkingDirectory(token: string, id: string, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(TOGGLE_WD, { id }, token, headers)).toggleWorkingDirectory;
}
export async function setDefaultBranch(token: string, id: string, defaultBranch: string, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(SET_DEFAULT_BRANCH, { id, defaultBranch }, token, headers)).setWorkingDirectoryDefaultBranch;
}
export async function deleteWorkingDirectory(token: string, id: string, headers?: Record<string, string>): Promise<boolean> {
  return (await gql<{ deleteWorkingDirectory: boolean }>(DELETE_WD, { id }, token, headers)).deleteWorkingDirectory;
}
export async function clearWorkingDirectories(token: string, controllerId: string, headers?: Record<string, string>): Promise<boolean> {
  return (await gql<{ clearWorkingDirectories: boolean }>(CLEAR_WD, { controllerId }, token, headers)).clearWorkingDirectories;
}
export async function workingDirectoryArchiveImpact(token: string, id: string, headers?: Record<string, string>): Promise<number> {
  return (await gql<any>(ARCHIVE_IMPACT, { id }, token, headers)).workingDirectoryArchiveImpact.sessionCount;
}
export async function legacyArchiveImpact(token: string, id: string, headers?: Record<string, string>): Promise<{ sessionCount: number }> {
  return (await gql<any>(LEGACY_ARCHIVE_IMPACT, { id }, token, headers)).workspaceArchiveImpact;
}
export async function workingDirectoryWorktrees(token: string, controllerId: string, workingDirectoryId: string, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(WD_WORKTREES, { controllerId, workingDirectoryId }, token, headers)).workingDirectoryWorktrees;
}
export async function legacyWorkspaceWorktrees(token: string, controllerId: string, workspaceId: string, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(LEGACY_WORKTREES, { controllerId, workspaceId }, token, headers)).workspaceWorktrees;
}
export async function detectGitRepo(token: string, controllerId: string, workingDirectoryId: string, legacy = false, headers?: Record<string, string>): Promise<any> {
  const variables = legacy
    ? { controllerId, workspaceId: workingDirectoryId }
    : { controllerId, workingDirectoryId };
  return (await gql<any>(DETECT_GIT, variables, token, headers)).detectGitRepo;
}
export async function initGitRepo(token: string, controllerId: string, workingDirectoryId: string, headers?: Record<string, string>): Promise<boolean> {
  return (await gql<any>(INIT_GIT, { controllerId, workingDirectoryId }, token, headers)).initGitRepo;
}
export async function deleteWorktree(token: string, controllerId: string, workingDirectoryId: string, worktreePath: string, headers?: Record<string, string>, legacy = false): Promise<any> {
  const variables = legacy
    ? { controllerId, workspaceId: workingDirectoryId, worktreePath }
    : { controllerId, workingDirectoryId, worktreePath };
  const query = legacy
    ? `mutation($controllerId: ID!, $workspaceId: ID, $worktreePath: String!) { deleteWorktree(controllerId: $controllerId, workspaceId: $workspaceId, worktreePath: $worktreePath) { success closedSessionIds failures { sessionId error } error } }`
    : DELETE_WORKTREE;
  return (await gql<any>(query, variables, token, headers)).deleteWorktree;
}
export async function browseFolder(token: string, controllerId: string, path?: string, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(BROWSE_FOLDER, { controllerId, path }, token, headers)).browseFolder;
}
export async function getHomeDirectory(token: string, controllerId: string, headers?: Record<string, string>): Promise<string | null> {
  return (await gql<any>(HOME_DIRECTORY, { controllerId }, token, headers)).getHomeDirectory;
}
export async function createFolder(token: string, controllerId: string, parentPath: string, folderName: string, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(CREATE_FOLDER, { controllerId, parentPath, folderName }, token, headers)).createFolder;
}

// ---------------------------------------------------------------------------
// Session / Workflow / Workgroup helpers
// ---------------------------------------------------------------------------

const CREATE_SESSION = `mutation CreateSession($input: CreateSessionInput!) { createSession(input: $input) { session { id controllerId workingDirectoryId acpServerType cwd worktreePath status readOnlyReason } } }`;
const SESSION_QUERY = `query Session($id: ID!) { session(id: $id) { id controllerId workingDirectoryId cwd worktreePath status readOnlyReason } }`;
const SESSIONS_QUERY = `query Sessions($controllerId: ID, $archived: Boolean) { sessions(controllerId: $controllerId, archived: $archived) { id workingDirectoryId cwd status archived readOnlyReason } }`;
const LIST_HISTORY = `query ListHistory($controllerId: ID!, $workingDirectoryId: ID, $workspaceId: ID) { listHistorySessions(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) { sessions { sessionId title cwd updatedAt } nextCursor } }`;
const IMPORT_HISTORY = `mutation ImportHistory($controllerId: ID!, $workingDirectoryId: ID, $workspaceId: ID, $sessionIds: [String!]!) { importHistorySessions(controllerId: $controllerId, workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId, sessionIds: $sessionIds) { sessionId acpSessionId success error } }`;

export async function createSession(token: string, input: Record<string, unknown>, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(CREATE_SESSION, { input }, token, headers)).createSession.session;
}
export async function querySession(token: string, id: string, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(SESSION_QUERY, { id }, token, headers)).session;
}
export async function querySessions(token: string, variables: Record<string, unknown> = {}, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(SESSIONS_QUERY, variables, token, headers)).sessions;
}
export async function listHistorySessions(token: string, variables: Record<string, unknown>, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(LIST_HISTORY, variables, token, headers)).listHistorySessions;
}
export async function importHistorySessions(token: string, variables: Record<string, unknown>, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(IMPORT_HISTORY, variables, token, headers)).importHistorySessions;
}

const CONFIGURE_REPO = `mutation ConfigureRepo($input: ConfigureRepoWorkflowInput!) { configureRepoWorkflow(input: $input) { id name controllerId sourceKind sourceRepoPath sourceWorkingDirectoryId sourceWorkspaceId resourceWorkspaceId } }`;
const INSTANTIATE = `mutation Instantiate($input: InstantiateWorkflowInput!) { instantiateWorkflow(input: $input) { id name controllerId workingDirectoryId workspaceId resourceWorkspaceId workingDirectory { id name path } workspace { id name path } nodes { id nodeKey type status } continuationHistory { fromControllerId fromWorkingDirectoryId fromWorkspaceId toControllerId toWorkingDirectoryId toWorkspaceId at } } }`;
const CONTINUE = `mutation Continue($id: ID!, $input: ContinueWorkflowInstanceInput!) { continueWorkflowInstance(id: $id, input: $input) { id controllerId workingDirectoryId workspaceId continuationHistory { fromControllerId fromWorkingDirectoryId fromWorkspaceId toControllerId toWorkingDirectoryId toWorkspaceId at } } }`;
const WORKFLOW_INSTANCE = `query WorkflowInstance($id: ID!) { workflowInstance(id: $id) { id name controllerId workingDirectoryId workspaceId resourceWorkspaceId workingDirectory { id name path } workspace { id name path } nodes { id nodeKey type status sessionId } continuationHistory { fromControllerId fromWorkingDirectoryId fromWorkspaceId toControllerId toWorkingDirectoryId toWorkspaceId at } } }`;
const WORKFLOW_INSTANCES = `query WorkflowInstances($workingDirectoryId: ID, $workspaceId: ID) { workflowInstances(workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) { items { id name workingDirectoryId workspaceId resourceWorkspaceId } } }`;
const REPO_TEMPLATES = `query RepoTemplates($workingDirectoryId: ID, $workspaceId: ID) { repoWorkflowTemplates(workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId) { fileName name valid errors } }`;
const CONFIGURE_WORKFLOW = `mutation ConfigureWorkflow($templateId: ID!, $input: ConfigureWorkflowInput!) { configureWorkflow(templateId: $templateId, input: $input) { id name controllerId } }`;
const CREATE_TEMPLATE = `mutation CreateTemplate($input: WorkflowTemplateInput!) { createWorkflowTemplate(input: $input) { id name nodes { nodeKey } } }`;
const COMPLETE_HUMAN = `mutation CompleteHuman($instanceId: ID!, $nodeId: ID!) { completeHumanNode(instanceId: $instanceId, nodeId: $nodeId) { id status } }`;

export async function configureRepoWorkflow(token: string, input: Record<string, unknown>, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(CONFIGURE_REPO, { input }, token, headers)).configureRepoWorkflow;
}
export async function instantiateWorkflow(token: string, input: Record<string, unknown>, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(INSTANTIATE, { input }, token, headers)).instantiateWorkflow;
}
export async function continueWorkflowInstance(token: string, id: string, input: Record<string, unknown>, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(CONTINUE, { id, input }, token, headers)).continueWorkflowInstance;
}
export async function queryWorkflowInstance(token: string, id: string, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(WORKFLOW_INSTANCE, { id }, token, headers)).workflowInstance;
}
export async function queryWorkflowInstances(token: string, variables: Record<string, unknown>, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(WORKFLOW_INSTANCES, variables, token, headers)).workflowInstances.items;
}
export async function repoWorkflowTemplates(token: string, variables: Record<string, unknown>, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(REPO_TEMPLATES, variables, token, headers)).repoWorkflowTemplates;
}
export async function createConfiguredWorkflow(
  token: string,
  controllerId: string,
  nodes: any[] = defaultWorkflowNodes(),
): Promise<string> {
  const templateNodes = nodes.map((node) => {
    const { agentConfig: _agentConfig, ...rest } = node;
    return rest;
  });
  const template = await gql<any>(
    CREATE_TEMPLATE,
    { input: { name: `wdc-tpl-${Date.now().toString(36)}`, nodes: templateNodes } },
    token,
  );
  const configured = await gql<any>(
    CONFIGURE_WORKFLOW,
    {
      templateId: template.createWorkflowTemplate.id,
      input: { name: `wdc-cfg-${Date.now().toString(36)}`, controllerId, nodes },
    },
    token,
  );
  return configured.configureWorkflow.id;
}

export function defaultWorkflowNodes(): any[] {
  return [
    { nodeKey: 'input', type: 'HUMAN', name: '需求', stage: '需求', dependsOn: [], requiresWorktree: false },
    {
      nodeKey: 'exec',
      type: 'AI',
      name: '执行',
      stage: '执行',
      prompts: ['执行任务'],
      artifactTitles: ['产物'],
      dependsOn: ['input'],
      requiresWorktree: false,
      agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
    },
  ];
}

const CREATE_WORKGROUP = `mutation CreateWorkgroup($input: CreateWorkgroupInput!) { createWorkgroup(input: $input) { id name controllerId workspaceId goal workingDirectory { id name path controllerName } projectWorkspace { id name path controllerName } worktreeMode members { id slug kind worktreeMode worktreeScope sessionId } } }`;
const WORKGROUP_QUERY = `query Workgroup($id: ID!) { workgroup(id: $id) { id name controllerId workspaceId workingDirectory { id name path controllerName } projectWorkspace { id name path controllerName } members { id slug kind worktreeMode worktreeScope sessionId } } }`;
const WORKGROUPS_QUERY = `query Workgroups { workgroups { id name workspaceId workingDirectory { id name path } } }`;
const SUMMARIES_QUERY = `query Summaries { workgroupSummaries { id name status memberCount unreadForHuman } }`;

export async function createWorkgroup(token: string, input: Record<string, unknown>, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(CREATE_WORKGROUP, { input }, token, headers)).createWorkgroup;
}
export async function queryWorkgroup(token: string, id: string, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(WORKGROUP_QUERY, { id }, token, headers)).workgroup;
}
export async function queryWorkgroups(token: string, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(WORKGROUPS_QUERY, undefined, token, headers)).workgroups;
}
export async function queryWorkgroupSummaries(token: string, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(SUMMARIES_QUERY, undefined, token, headers)).workgroupSummaries;
}

// ---------------------------------------------------------------------------
// Cloud host / Knowledge base / Admin
// ---------------------------------------------------------------------------

export async function seedCloudHost(
  user: { userId: string; tenantId: string },
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const db = await baseGetDb();
  const hostId = oid();
  const now = new Date();
  const { legacyWorkspaceId, ...rest } = overrides;
  const tenantWorkspaceId =
    (rest.resourceWorkspaceId as string | undefined) ??
    String(await personalGlobalWorkspaceId(db, user.userId));
  const objectIdOrNull = (value: unknown): mongoose.Types.ObjectId | null => {
    if (value === null || value === undefined || value === '') return null;
    return value instanceof mongoose.Types.ObjectId
      ? value
      : new mongoose.Types.ObjectId(String(value));
  };
  const canonicalDirId =
    rest.workingDirectoryId !== undefined ? objectIdOrNull(rest.workingDirectoryId) : null;
  const legacyWorkspaceValue =
    rest.workspaceId !== undefined
      ? objectIdOrNull(rest.workspaceId)
      : legacyWorkspaceId !== undefined
        ? objectIdOrNull(legacyWorkspaceId)
        : canonicalDirId;
  const controllerId = objectIdOrNull(rest.controllerId ?? oid());
  if (!controllerId) throw new Error('seedCloudHost requires controllerId');
  const doc: Record<string, unknown> = {
    _id: hostId,
    userId: new mongoose.Types.ObjectId(user.userId),
    tenantId: new mongoose.Types.ObjectId(user.tenantId),
    name: `wdc-host-${hostId.toString().slice(-6)}`,
    harnessKeys: ['opencode'],
    harnessTypes: ['OPENCODE'],
    status: 'RUNNING',
    controllerId,
    keyId: new mongoose.Types.ObjectId(),
    workingDirectoryId: canonicalDirId,
    workspaceId: legacyWorkspaceValue,
    resourceWorkspaceId: new mongoose.Types.ObjectId(tenantWorkspaceId),
    containerId: null,
    defaultSessionId: null,
    createDefaultSession: false,
    startedAt: now,
    readyAt: now,
    stoppedAt: null,
    failureReason: null,
    deletedAt: null,
    specId: 'spec-x',
    createdAt: now,
    updatedAt: now,
    ...rest,
    controllerId,
    keyId: objectIdOrNull(rest.keyId) ?? new mongoose.Types.ObjectId(),
    workingDirectoryId: canonicalDirId,
    workspaceId: legacyWorkspaceValue,
    resourceWorkspaceId: new mongoose.Types.ObjectId(tenantWorkspaceId),
    userId: new mongoose.Types.ObjectId(user.userId),
    tenantId: new mongoose.Types.ObjectId(user.tenantId),
  };
  // 旧行夹具（仅旧 workspaceId 无新字段）必须保持 workingDirectoryId 缺失/null
  if (legacyWorkspaceId !== undefined && rest.workingDirectoryId === undefined) {
    doc.workingDirectoryId = null;
  }
  await db.collection('cloudhosts').insertOne(doc);
  return hostId.toString();
}

export const CLOUD_HOST_QUERY = `query CloudHost($id: ID!) { cloudHost(id: $id) { id name controllerId workingDirectoryId defaultWorkingDirectory hasDefaultWorkingDirectory defaultWorkspace hasDefaultWorkspace workspaceId status } }`;
export async function queryCloudHost(token: string, id: string, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(CLOUD_HOST_QUERY, { id }, token, headers)).cloudHost;
}

const HOME_OVERVIEW = `query HomeOverview { homeOverview { workingDirectories { id name worktrees { path branch sessions { id } sessionCount } } workspaces { id name } workspaceContext { myWorkspaces { id name type } } } }`;
export async function homeOverview(token: string, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(HOME_OVERVIEW, undefined, token, headers)).homeOverview;
}

const REPO_KB_HOSTS = `query RepoKbHosts { repoKnowledgeBaseHosts { controllerId controllerName controllerType workingDirectoryId workspaceId workingDirectoryName workspaceName scanSupported } }`;
const REPO_KBS = `query RepoKbs($workingDirectoryId: ID, $workspaceId: ID, $refresh: Boolean) { repoKnowledgeBases(workingDirectoryId: $workingDirectoryId, workspaceId: $workspaceId, refresh: $refresh) { id name source folder workingDirectoryId workspaceId valid documentCount } }`;
export async function repoKnowledgeBaseHosts(token: string, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(REPO_KB_HOSTS, undefined, token, headers)).repoKnowledgeBaseHosts;
}
export async function repoKnowledgeBases(token: string, variables: Record<string, unknown>, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(REPO_KBS, variables, token, headers)).repoKnowledgeBases;
}

const ISSUES_LINKAGE_INPUT = `mutation CreateLinkage($input: CloudHostIssuesLinkageInput!) { createCloudHostIssuesLinkage(input: $input) { id controllerId workingDirectoryId controllerWorkspaceId configuredWorkflowId configuredWorkflowName labelName repoFullNames } }`;
const ISSUES_LINKAGES = `query Linkages($controllerId: ID!) { cloudHostIssuesLinkages(controllerId: $controllerId) { id controllerId workingDirectoryId controllerWorkspaceId configuredWorkflowId labelName repoFullNames } }`;

export async function createIssuesLinkage(token: string, input: Record<string, unknown>, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(ISSUES_LINKAGE_INPUT, { input }, token, headers)).createCloudHostIssuesLinkage;
}
const UPDATE_ISSUES_LINKAGE = `mutation UpdateLinkage($id: ID!, $input: CloudHostIssuesLinkageInput!) { updateCloudHostIssuesLinkage(id: $id, input: $input) { id controllerId workingDirectoryId controllerWorkspaceId configuredWorkflowId configuredWorkflowName labelName repoFullNames } }`;
export async function updateIssuesLinkage(token: string, id: string, input: Record<string, unknown>, headers?: Record<string, string>): Promise<any> {
  return (await gql<any>(UPDATE_ISSUES_LINKAGE, { id, input }, token, headers)).updateCloudHostIssuesLinkage;
}
export async function queryIssuesLinkages(token: string, controllerId: string, headers?: Record<string, string>): Promise<any[]> {
  return (await gql<any>(ISSUES_LINKAGES, { controllerId }, token, headers)).cloudHostIssuesLinkages;
}

// ---------------------------------------------------------------------------
// MCP / PAT / DB / Redis
// ---------------------------------------------------------------------------

export async function createPat(
  token: string,
  workspaceId: string,
  scopes: string[] = [
    'SESSIONS_READ',
    'SESSIONS_WRITE',
    'WORKFLOWS_READ',
    'WORKFLOWS_TRIGGER',
    'WORKGROUPS_DISPATCH',
  ],
  headers?: Record<string, string>,
): Promise<any> {
  return baseCreatePat(
    token,
    {
      name: `wdc-pat-${Date.now().toString(36)}`,
      workspaceIds: [workspaceId],
      scopes,
      expiresAt: futureIso(30),
    },
    headers,
  );
}

export async function mcpControlRequest(opts: {
  patToken: string;
  sessionId?: string;
  method: string;
  params?: Record<string, unknown>;
}): Promise<Response> {
  const url = `${API_URL.replace(/\/graphql\/?$/, '')}/mcp/control-plane`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${opts.patToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (opts.sessionId) {
    headers['Mcp-Session-Id'] = opts.sessionId;
    headers['MCP-Protocol-Version'] = '2025-06-18';
  }
  return fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      ...(opts.method.startsWith('notifications/') ? {} : { id: 1 }),
      method: opts.method,
      params: opts.params ?? {},
    }),
  });
}

export async function controlPlaneCall(
  patToken: string,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any }> {
  const client = new McpTestClient(patToken);
  await client.initialize();
  await client.notifyInitialized();
  const result = await client.callTool(toolName, args);
  return {
    isError: result.isError,
    data: result.isError ? { code: result.code, message: result.message } : result.data,
  };
}

export async function adminInternalRequest(
  method: string,
  path: string,
  body: unknown,
  token: string | null = process.env.INTERNAL_API_TOKEN ?? null,
): Promise<{ status: number; body: any }> {
  const base = ADMIN_API_URL.replace(/\/graphql\/?$/, '');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let parsed: any = null;
  const text = await res.text();
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}

let mongoConn: typeof mongoose | null = null;
export async function readDb(): Promise<mongoose.mongo.Db> {
  if (!HAS_MONGO) throw new Error('MONGODB_URI is required');
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(MONGODB_URI as string);
  }
  return mongoose.connection.db!;
}
export function collections(db: mongoose.mongo.Db, name: string) {
  return db.collection(name);
}
export async function readDocs(collection: string, filter: Record<string, unknown> = {}): Promise<any[]> {
  const db = await readDb();
  return db.collection(collection).find(filter).toArray();
}
export async function insertLegacyDoc(collection: string, doc: Record<string, unknown>): Promise<void> {
  const db = await readDb();
  await db.collection(collection).insertOne(doc as never);
}
export async function updateDbDoc(
  collection: string,
  filter: Record<string, unknown>,
  update: Record<string, unknown>,
): Promise<void> {
  const db = await readDb();
  await db.collection(collection).updateOne(filter as never, update as never);
}
export async function closeDb(): Promise<void> {
  if (mongoose.connection.readyState === 1) await mongoose.disconnect();
}

let redisClient: Redis | null = null;
export function getRedis(): Redis {
  if (!HAS_REDIS) throw new Error('REDIS_URL is required');
  if (!redisClient) {
    redisClient = new Redis(REDIS_URL as string, {
      ...(String(REDIS_URL).startsWith('rediss://') ? { tls: { rejectUnauthorized: false } } : {}),
    });
  }
  return redisClient;
}
export async function redisGet(key: string): Promise<string | null> {
  return getRedis().get(key);
}
export async function redisSet(key: string, value: string, ttlSeconds = 300): Promise<void> {
  await getRedis().set(key, value, 'EX', ttlSeconds);
}
export async function redisDel(...keys: string[]): Promise<void> {
  if (keys.length > 0) await getRedis().del(...keys);
}
export async function closeRedis(): Promise<void> {
  if (redisClient) {
    await redisClient.quit().catch(() => undefined);
    redisClient = null;
  }
}

export function setFakeWorktrees(fake: FakeController, entries: Array<{ path: string; branch?: string }>): void {
  fake.client.removeAllListeners('git:worktree:list');
  fake.client.on('git:worktree:list', (data: { requestId: string }) => {
    fake.client.emit('git:worktree:list:result', {
      requestId: data.requestId,
      success: true,
      worktrees: entries,
    });
  });
}

// ---------------------------------------------------------------------------
// Generic MCP relay / platform servers / fixtures
// ---------------------------------------------------------------------------

let wdcMcpSeq = 0;
export async function relayMcpRequest(
  fake: WdcFakeController,
  token: string,
  sessionId: string,
  serverName: string,
  body: Record<string, unknown>,
): Promise<{ status: number; body: any }> {
  const requestId = `wdc_mcp_${++wdcMcpSeq}_${Date.now()}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`MCP relay timeout: ${serverName} ${String(body.method ?? '')}`)),
      60_000,
    );
    const onResponse = (payload: { requestId: string; status: number; body: any }) => {
      if (payload.requestId !== requestId) return;
      clearTimeout(timer);
      fake.client.off('mcp:response', onResponse);
      resolve(payload);
    };
    fake.client.on('mcp:response', onResponse);
    fake.client.emit('mcp:request', {
      requestId,
      sessionId,
      serverName,
      token,
      body: { jsonrpc: '2.0', id: ++wdcMcpSeq, ...body },
    });
  });
}

export async function listMcpServerTools(
  fake: WdcFakeController,
  token: string,
  sessionId: string,
  serverName: string,
): Promise<any[]> {
  const response = await relayMcpRequest(fake, token, sessionId, serverName, {
    method: 'tools/list',
    params: {},
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  expect(response.body?.error, JSON.stringify(response.body)).toBeUndefined();
  return (response.body?.result?.tools ?? []) as any[];
}

export async function readMcpServerResource(
  fake: WdcFakeController,
  token: string,
  sessionId: string,
  serverName: string,
  method: 'resources/list' | 'resources/read',
  params: Record<string, unknown> = {},
): Promise<any> {
  const response = await relayMcpRequest(fake, token, sessionId, serverName, {
    method,
    params,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  expect(response.body?.error, JSON.stringify(response.body)).toBeUndefined();
  return response.body?.result;
}

export async function callPlatformTool(
  fake: WdcFakeController,
  token: string,
  sessionId: string,
  serverName: string,
  toolName: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any; text: string; body: any }> {
  const response = await relayMcpRequest(fake, token, sessionId, serverName, {
    method: 'tools/call',
    params: { name: toolName, arguments: args },
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  const result = response.body?.result;
  if (!result) throw new Error(`MCP tool ${serverName}/${toolName} failed: ${JSON.stringify(response.body)}`);
  const text = String(result.content?.[0]?.text ?? '');
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  return { isError: result.isError === true, data, text, body: response.body };
}

export async function setupWorkflowAdminSession(
  token: string,
  fake: WdcFakeController,
  workingDirectoryId: string,
  name = 'wdc-admin',
): Promise<{ instanceId: string; aiSessionId: string; aiSessionToken: string }> {
  const root = await baseSetupActiveWorkflow(token, fake, workingDirectoryId, {
    isolationMode: 'SUB_WORKER',
    name: `${name}-${Date.now().toString(36)}`,
  });
  // 等 endpoint 收敛，避免 tools/list 立即调用时 MCP endpoint 尚未 active
  await waitFor(
    async () => {
      const response = await relayMcpRequest(fake, root.aiSessionToken, root.aiSessionId, 'agent-workflow-admin-tools', {
        method: 'tools/list',
        params: {},
      });
      return response.status === 200 && response.body?.result ? true : undefined;
    },
    15_000,
    `admin MCP endpoint active for session ${root.aiSessionId}`,
  );
  return {
    instanceId: root.instanceId,
    aiSessionId: root.aiSessionId,
    aiSessionToken: root.aiSessionToken,
  };
}

export async function createWorkflowTemplateAndConfigured(
  token: string,
  controllerId: string,
  nodes: any[] = defaultWorkflowNodes(),
): Promise<{ templateId: string; configuredWorkflowId: string; nodes: any[] }> {
  const templateNodes = nodes.map((node) => {
    const { agentConfig: _agentConfig, ...rest } = node;
    return rest;
  });
  const template = await gql<any>(
    CREATE_TEMPLATE,
    { input: { name: `wdc-tpl-${Date.now().toString(36)}`, nodes: templateNodes } },
    token,
  );
  const templateId = template.createWorkflowTemplate.id as string;
  const configured = await gql<any>(
    CONFIGURE_WORKFLOW,
    {
      templateId,
      input: { name: `wdc-cfg-${Date.now().toString(36)}`, controllerId, nodes },
    },
    token,
  );
  return { templateId, configuredWorkflowId: configured.configureWorkflow.id, nodes };
}

export async function createWorkgroupWithOrchestrator(
  token: string,
  fake: WdcFakeController,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<{ view: any; orchestratorSessionId: string; orchestratorToken: string }> {
  const view = await createWorkgroup(token, input, headers);
  const orchestrator = (view.members as any[]).find((m) => m.slug === 'orchestrator');
  if (!orchestrator?.sessionId) throw new Error('workgroup orchestrator session missing');
  const start = await waitFor(
    () => [...fake.starts].reverse().find((entry) => entry.sessionId === orchestrator.sessionId),
    20_000,
    `orchestrator acp:start for workgroup ${view.id}`,
  );
  const orchestratorToken = start.mcpEndpoint?.token as string | undefined;
  if (!orchestratorToken) throw new Error('orchestrator mcp token missing');
  await waitFor(
    async () => {
      const response = await relayMcpRequest(
        fake,
        orchestratorToken,
        orchestrator.sessionId,
        'agent-workgroup-orchestrator-tools',
        { method: 'tools/list', params: {} },
      );
      return response.status === 200 && response.body?.result ? true : undefined;
    },
    15_000,
    `orchestrator MCP endpoint active for session ${orchestrator.sessionId}`,
  );
  return {
    view,
    orchestratorSessionId: orchestrator.sessionId,
    orchestratorToken,
  };
}

export interface MockGithubLabelsServer {
  url: string;
  port: number;
  calls: Array<{ method: string; path: string }>;
  close(): Promise<void>;
}

/** WDC8 本地 GitHub 标签/安装 token mock；服务端需以 GITHUB_API_BASE 指向该端口。 */
export async function startMockGithubLabelsServer(port?: number): Promise<MockGithubLabelsServer> {
  const calls: Array<{ method: string; path: string }> = [];
  const resolvedPort = port ?? Number(new URL(process.env.GITHUB_API_BASE ?? 'http://127.0.0.1:19418').port || 19418);
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? 'GET';
    req.resume();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    calls.push({ method, path });
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (method === 'POST' && /^\/app\/installations\/\d+\/access_tokens$/.test(path)) {
      return json(201, {
        token: `ghs_wdc_${Date.now()}`,
        expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      });
    }
    if (method === 'GET' && /^\/repos\/[^/]+\/[^/]+\/labels\/[^/]+$/.test(path)) {
      return json(404, { message: 'Not Found' });
    }
    if (method === 'POST' && /^\/repos\/[^/]+\/[^/]+\/labels$/.test(path)) {
      return json(201, { id: Date.now(), name: 'wdc-label' });
    }
    if (method === 'DELETE' && /^\/repos\/[^/]+\/[^/]+\/labels\/[^/]+$/.test(path)) {
      res.writeHead(204);
      res.end();
      return;
    }
    json(404, { message: 'Not Found' });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(resolvedPort, '127.0.0.1', () => resolve());
  });
  return {
    url: `http://127.0.0.1:${resolvedPort}`,
    port: resolvedPort,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** 直写模拟历史/窗口 GitHub 授权夹具（account + installation），供 Issues 联动在 mock GitHub 下走通。 */
export async function seedGithubRepoAccess(
  user: { userId: string; tenantId: string },
  repoFullName: string,
  workspaceId: string,
): Promise<{ accountId: mongoose.Types.ObjectId; installationId: number }> {
  const db = await readDb();
  const accountId = oid();
  const githubUserId = Math.floor(100000 + Math.random() * 800000);
  const installationId = Math.floor(1000000 + Math.random() * 8000000);
  const now = new Date();
  await db.collection('githubaccounts').insertOne({
    _id: accountId,
    userId: String(user.userId),
    tenantId: String(user.tenantId),
    workspaceId: String(workspaceId),
    githubUserId,
    githubLogin: `wdc-bot-${githubUserId}`,
    accessToken: 'wdc-encrypted-access-token',
    tokenExpiresAt: new Date(Date.now() + 86_400_000),
    createdAt: now,
    updatedAt: now,
  });
  await db.collection('githubinstallations').insertOne({
    _id: oid(),
    accountId,
    githubUserId,
    installationId,
    accountLogin: `wdc-bot-${githubUserId}`,
    accountType: 'User',
    repos: [
      {
        repoId: Math.floor(100000 + Math.random() * 800000),
        repoName: repoFullName.split('/')[1],
        fullName: repoFullName,
        private: false,
        permissions: { read: true, write: true },
      },
    ],
    createdAt: now,
    updatedAt: now,
  });
  return { accountId, installationId };
}

export async function createWorkingDirectoryViaBase(...args: Parameters<typeof createBaseWorkspace>) {
  return createBaseWorkspace(...args);
}
export { baseGetDb as getDb };
