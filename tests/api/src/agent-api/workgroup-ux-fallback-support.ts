import mongoose from 'mongoose';
import {
  API_URL,
  CONTROLLER_API_URL,
  HOME_DIR,
  MONGODB_URI,
  ORCHESTRATOR_TOOLS,
  WORKGROUP_TOOLS,
  ensureWorkspace,
  gql,
  gqlError,
  gqlRequest,
  internalApi,
  mcpCall,
  memberBySlug,
  registerFakeController,
  sleep,
  waitFor,
  type FakeController,
  type StartEvent,
  type WorkgroupFixture,
} from './workgroup-worktree-modes-support.js';

/**
 * Issue #765 工作组前端交互与兜底管理 API 集成测试底座（spec §2.3）。
 *
 * 复用 `workgroup-worktree-modes-support.ts` 的 fake controller（acp:check / acp:start/stop /
 * git:worktree:add/remove / fs:remove-dir）与 MCP relay；仅新增本增量字段、mutation 与 DB 夹具。
 */

export {
  API_URL,
  CONTROLLER_API_URL,
  HOME_DIR,
  MONGODB_URI,
  ORCHESTRATOR_TOOLS,
  WORKGROUP_TOOLS,
  ensureWorkspace,
  gql,
  gqlError,
  gqlRequest,
  internalApi,
  mcpCall,
  memberBySlug,
  registerFakeController,
  sleep,
  waitFor,
  type FakeController,
  type StartEvent,
  type WorkgroupFixture,
};

export const WORKGROUP_DETAIL_FIELDS = `
  id name status controllerId workspaceId goal worktreeMode initNewWorktree
  agentConfig { acpServerType modeId modelId }
  projectWorkspace { id name path controllerName }
  worktreePath worktreeBranch worktreeCleanupState worktreeCleanupError
  worktreeCleanupAttemptedAt worktreeRemovedAt createdAt unreadForHuman
  members {
    id slug kind subject state sessionId failReason createdAt destroyedAt
    worktreeMode worktreeScope worktreePath worktreeBranch
    agentConfig { acpServerType modeId modelId }
    statusUpdatedAt sessionStatus lastSessionActivityAt idleActionCount idleActionAt idleStalled
  }
  messages { id slug subject description sender receivers unreadForHuman createdAt }
`;

export const WORKGROUP_LIST_FIELDS = `id name status goal unreadForHuman`;

export const CREATE_WORKGROUP_UX = `
  mutation CreateWorkgroup($input: CreateWorkgroupInput!) {
    createWorkgroup(input: $input) { ${WORKGROUP_DETAIL_FIELDS} }
  }
`;

export const WORKGROUP_UX = `
  query Workgroup($id: ID!) { workgroup(id: $id) { ${WORKGROUP_DETAIL_FIELDS} } }
`;

export const WORKGROUPS_UX = `
  query Workgroups { workgroups { ${WORKGROUP_LIST_FIELDS} } }
`;

export const DESTROY_MEMBER_UX = `
  mutation DestroyMember($id: ID!, $memberId: ID!) {
    destroyWorkgroupMember(id: $id, memberId: $memberId) {
      id slug kind state sessionId failReason destroyedAt
      worktreePath worktreeBranch worktreeScope
    }
  }
`;

export const RETRY_MEMBER_UX = `
  mutation RetryMember($id: ID!, $memberId: ID!) {
    retryWorkgroupMember(id: $id, memberId: $memberId) {
      id slug kind state sessionId failReason destroyedAt
      worktreePath worktreeBranch worktreeScope
    }
  }
`;

export const MARK_ALL_READ_UX = `
  mutation MarkAllRead($id: ID!) {
    markWorkgroupMessagesRead(id: $id) { markedCount unreadForHuman }
  }
`;

export const SEND_MESSAGE_UX = `
  mutation SendMessage($id: ID!, $input: WorkgroupMessageInput!) {
    sendWorkgroupMessage(id: $id, input: $input) {
      id slug subject sender receivers unreadForHuman createdAt
    }
  }
`;

export const ARCHIVE_WORKGROUP_UX = `
  mutation ArchiveWorkgroup($id: ID!, $destroyWorktrees: Boolean) {
    archiveWorkgroup(id: $id, destroyWorktrees: $destroyWorktrees) { id status }
  }
`;

export interface UxWorkgroupFixture extends WorkgroupFixture {
  controllerWorkspaceId: string;
}

export async function createWorkgroupUx(
  token: string,
  fake: FakeController,
  input: Record<string, unknown> = {},
): Promise<UxWorkgroupFixture> {
  const name = `wgux-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const controllerWorkspaceId = await ensureWorkspace(token, fake);
  const data = await gql<any>(
    CREATE_WORKGROUP_UX,
    {
      input: {
        name,
        goal: '标准目标',
        controllerId: fake.controllerId,
        acpServerType: 'opencode',
        controllerWorkspaceId,
        modeId: 'build',
        modelId: 'mimo',
        ...input,
      },
    },
    token,
  );
  const view = data.createWorkgroup;
  const orchestrator = memberBySlug(view, 'orchestrator');
  const start = await waitFor(
    () => fake.starts.find((entry) => entry.sessionId === orchestrator.sessionId),
    10_000,
    'orchestrator acp:start',
  );
  return {
    id: view.id,
    name,
    workspaceId: view.workspaceId,
    view,
    orchestratorSessionId: orchestrator.sessionId,
    orchestratorToken: start.mcpEndpoint?.token as string,
    fake,
    controllerWorkspaceId,
  };
}

export async function queryWorkgroupUx(token: string, id: string): Promise<any> {
  return (await gql<any>(WORKGROUP_UX, { id }, token)).workgroup;
}

export async function queryWorkgroupsUx(
  token: string,
  workspaceId?: string,
): Promise<any[]> {
  return (await gql<any>(WORKGROUPS_UX, {}, token, workspaceId)).workgroups;
}

export async function destroyMemberUx(
  token: string,
  groupId: string,
  memberId: string,
): Promise<any> {
  return (await gql<any>(DESTROY_MEMBER_UX, { id: groupId, memberId }, token))
    .destroyWorkgroupMember;
}

export async function retryMemberUx(
  token: string,
  groupId: string,
  memberId: string,
): Promise<any> {
  return (await gql<any>(RETRY_MEMBER_UX, { id: groupId, memberId }, token))
    .retryWorkgroupMember;
}

export async function markAllReadUx(
  token: string,
  groupId: string,
  workspaceId?: string,
): Promise<{ markedCount: number; unreadForHuman: number }> {
  return (await gql<any>(MARK_ALL_READ_UX, { id: groupId }, token, workspaceId))
    .markWorkgroupMessagesRead;
}

export async function sendMessageUx(
  token: string,
  groupId: string,
  input: Record<string, unknown>,
): Promise<any> {
  return (await gql<any>(SEND_MESSAGE_UX, { id: groupId, input }, token))
    .sendWorkgroupMessage;
}

export async function archiveWorkgroupUx(token: string, id: string): Promise<any> {
  return (await gql<any>(ARCHIVE_WORKGROUP_UX, { id, destroyWorktrees: false }, token))
    .archiveWorkgroup;
}

export async function createMemberViaMcpUx(
  token: string,
  wg: UxWorkgroupFixture,
  slug: string,
  input: Record<string, unknown> = {},
): Promise<{ isError: boolean; data: any }> {
  const result = await mcpCall(
    wg.fake,
    wg.orchestratorToken,
    wg.orchestratorSessionId,
    ORCHESTRATOR_TOOLS,
    'role_create',
    {
      slug,
      subject: slug,
      initial_prompt: '实现',
      ...input,
    },
  );
  if (result.isError) return result;
  const view = await queryWorkgroupUx(token, wg.id);
  const member = memberBySlug(view, slug);
  if (member.sessionId) {
    await waitFor(
      () => wg.fake.starts.find((entry) => entry.sessionId === member.sessionId),
      10_000,
      `${slug} acp:start`,
    );
  }
  return result;
}

/** 建组后经 MCP 创建一个成员并返回刷新后的成员行 */
export async function createMemberRow(
  token: string,
  wg: UxWorkgroupFixture,
  slug: string,
  input: Record<string, unknown> = {},
): Promise<any> {
  await createMemberViaMcpUx(token, wg, slug, input);
  const view = await queryWorkgroupUx(token, wg.id);
  return memberBySlug(view, slug);
}

export function dbOf(): mongoose.mongo.Db {
  if (!MONGODB_URI) throw new Error('MONGODB_URI required');
  if (!mongoose.connection.db) throw new Error('mongoose not connected');
  return mongoose.connection.db;
}

export async function readGroupDoc(id: string) {
  return dbOf()
    .collection('workgroups')
    .findOne({ _id: new mongoose.Types.ObjectId(id) });
}

export async function readMemberDoc(id: string) {
  return dbOf()
    .collection('workgroupmembers')
    .findOne({ _id: new mongoose.Types.ObjectId(id) });
}

export async function readSessionDoc(id: string) {
  return dbOf()
    .collection('sessions')
    .findOne({ _id: new mongoose.Types.ObjectId(id) });
}

export async function groupCount() {
  return dbOf().collection('workgroups').countDocuments({});
}

export async function memberCount(workgroupId: string) {
  return dbOf()
    .collection('workgroupmembers')
    .countDocuments({ workgroupId: new mongoose.Types.ObjectId(workgroupId) });
}

export async function sessionCountByWorkgroup(workgroupId: string) {
  return dbOf()
    .collection('sessions')
    .countDocuments({ workgroupInstanceId: new mongoose.Types.ObjectId(workgroupId) });
}

/** 直写历史工作组（缺 goal / 空 agentConfig / 缺失项目工作区关联） */
export async function seedLegacyGroup(input: {
  userId: string;
  tenantId: string;
  workspaceId: string;
  controllerWorkspaceId?: mongoose.Types.ObjectId | null;
  controllerId: string;
  overrides?: Record<string, unknown>;
}): Promise<string> {
  const id = new mongoose.Types.ObjectId();
  const doc: Record<string, unknown> = {
    _id: id,
    userId: new mongoose.Types.ObjectId(input.userId),
    tenantId: new mongoose.Types.ObjectId(input.tenantId),
    workspaceId: new mongoose.Types.ObjectId(input.workspaceId),
    controllerWorkspaceId:
      input.controllerWorkspaceId ?? new mongoose.Types.ObjectId(),
    controllerId: new mongoose.Types.ObjectId(input.controllerId),
    name: `legacy-${id.toString()}`,
    goal: 'legacy goal',
    agentConfig: { acpServerType: 'opencode', modeId: 'build', modelId: 'mimo' },
    worktreeMode: 'NONE',
    status: 'ACTIVE',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...input.overrides,
  };
  await dbOf().collection('workgroups').insertOne(doc as never);
  return String(id);
}

/** 直写成员状态（模拟创建阶段失败 / 历史残废组） */
export async function setMemberState(
  memberId: string,
  state: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await dbOf()
    .collection('workgroupmembers')
    .updateOne(
      { _id: new mongoose.Types.ObjectId(memberId) },
      { $set: { state, ...extra } },
    );
}

export async function setGroupSharedRemoved(groupId: string): Promise<void> {
  await dbOf()
    .collection('workgroups')
    .updateOne(
      { _id: new mongoose.Types.ObjectId(groupId) },
      { $set: { worktreeCleanupState: 'REMOVED', worktreeRemovedAt: new Date() } },
    );
}

export async function deleteControllerWorkspace(id: string): Promise<void> {
  await dbOf()
    .collection('controllerworkspaces')
    .deleteOne({ _id: new mongoose.Types.ObjectId(id) });
}

export async function deleteController(id: string): Promise<void> {
  await dbOf()
    .collection('controllers')
    .deleteOne({ _id: new mongoose.Types.ObjectId(id) });
}

export async function readControllerWorkspace(id: string) {
  return dbOf()
    .collection('controllerworkspaces')
    .findOne({ _id: new mongoose.Types.ObjectId(id) });
}

export function startCount(fake: FakeController, sessionId?: string): number {
  return sessionId
    ? fake.starts.filter((entry) => entry.sessionId === sessionId).length
    : fake.starts.length;
}
