import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  GraphQLError,
  parse,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
} from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { AuthContext } from './auth.js';

vi.mock('../../services/workgroup/service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/workgroup/service.js')>();
  return {
    ...actual,
    workgroupService: {
      createByUser: vi.fn(),
      sendMessageByHuman: vi.fn(),
      listViews: vi.fn(),
      listSummaries: vi.fn(),
      get: vi.fn(),
      nudgeMember: vi.fn(),
      switchMemberModel: vi.fn(),
      getMessageBodyForUser: vi.fn(),
      archive: vi.fn(),
      delete: vi.fn(),
      destroyMemberForUser: vi.fn(),
      retryMember: vi.fn(),
      markAllMessagesReadForHuman: vi.fn(),
    },
  };
});

vi.mock('../../services/workgroup/worktree-cleanup.js', () => ({
  listWorkgroupWorktrees: vi.fn(),
  getSharedWorktree: vi.fn(),
  destroyMemberWorktree: vi.fn(),
  destroyGroupWorktrees: vi.fn(),
  destroySharedWorktree: vi.fn(),
}));

const { WorkgroupError, workgroupService } = await import('../../services/workgroup/service.js');
const {
  listWorkgroupWorktrees,
  getSharedWorktree,
  destroyMemberWorktree,
  destroyGroupWorktrees,
  destroySharedWorktree,
} = await import('../../services/workgroup/worktree-cleanup.js');
const { workgroupResolvers, wantsMemberRuntime, wantsWorkgroupEnvironment, wantsMemberRuntimeOnObject } =
  await import('./workgroup.js');
const { typeDefs } = await import('../schemas/index.js');
const { resolvers } = await import('./index.js');

const context = { currentUser: { id: 'user-1' } } as unknown as AuthContext;

/** 最小 ResolveInfo（无选择集 = 不装配运行态） */
const EMPTY_INFO = { fieldNodes: [], fragments: {} } as unknown as GraphQLResolveInfo;

const MEMBER_RUNTIME_FRAGMENT = `
  fragment MemberRuntime on WorkgroupMember {
    statusUpdatedAt sessionStatus lastSessionActivityAt
    idleActionCount idleActionAt idleStalled
  }
`;

/** 由 GraphQL 查询文档构造 ResolveInfo（fieldNodes/fragments 取根查询字段） */
function infoFor(query: string, fieldName = 'workgroup'): GraphQLResolveInfo {
  const document = parse(query);
  const fragments: GraphQLResolveInfo['fragments'] = {};
  for (const definition of document.definitions) {
    if (definition.kind === 'FragmentDefinition') {
      fragments[definition.name.value] = definition;
    }
  }
  const operation = document.definitions.find(
    (definition) => definition.kind === 'OperationDefinition',
  ) as unknown as { selectionSet: { selections: Array<{ kind: string; name?: { value: string } }> } };
  const root = operation.selectionSet.selections.find(
    (selection) => selection.kind === 'Field' && selection.name?.value === fieldName,
  ) as unknown as GraphQLResolveInfo['fieldNodes'][number];
  return { fieldNodes: [root], fragments } as unknown as GraphQLResolveInfo;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('workgroup resolvers（Phase 3）', () => {
  it('未认证统一 Not authenticated', async () => {
    await expect(
      workgroupResolvers.Mutation.createWorkgroup(
        {},
        { input: {} as never },
        {} as AuthContext,
        EMPTY_INFO,
      ),
    ).rejects.toThrow('Not authenticated');
  });

  it('createWorkgroup 委托 createByUser 并透传可选 mode/model 与选择集', async () => {
    vi.mocked(workgroupService.createByUser).mockResolvedValue({ id: 'wg-1' } as never);
    await workgroupResolvers.Mutation.createWorkgroup(
      {},
      {
        input: {
          name: 'n',
          goal: 'g',
          controllerId: 'c',
          acpServerType: 'opencode',
          workingDirectoryId: 'w',
        controllerWorkspaceId: 'w',
          modeId: null,
          modelId: 'm',
        },
      },
      context,
      EMPTY_INFO,
    );
    expect(workgroupService.createByUser).toHaveBeenCalledWith(
      'user-1',
      {
        name: 'n',
        goal: 'g',
        controllerId: 'c',
        acpServerType: 'opencode',
        workingDirectoryId: 'w',
        controllerWorkspaceId: 'w',
        modeId: undefined,
        modelId: 'm',
        worktreeMode: undefined,
        initNewWorktree: undefined,
      },
      { withRuntime: false, withEnvironment: false },
    );
  });

  it('createWorkgroup 透传 worktreeMode（initNewWorktree 保持可空，D1）', async () => {
    vi.mocked(workgroupService.createByUser).mockResolvedValue({ id: 'wg-1' } as never);
    await workgroupResolvers.Mutation.createWorkgroup(
      {},
      {
        input: {
          name: 'n',
          goal: 'g',
          controllerId: 'c',
          acpServerType: 'opencode',
          workingDirectoryId: 'w',
        controllerWorkspaceId: 'w',
          worktreeMode: 'GROUP_SHARED',
          initNewWorktree: null,
        },
      },
      context,
      EMPTY_INFO,
    );
    expect(workgroupService.createByUser).toHaveBeenLastCalledWith(
      'user-1',
      {
        name: 'n',
        goal: 'g',
        controllerId: 'c',
        acpServerType: 'opencode',
        workingDirectoryId: 'w',
        controllerWorkspaceId: 'w',
        worktreeMode: 'GROUP_SHARED',
        initNewWorktree: undefined,
      },
      { withRuntime: false, withEnvironment: false },
    );
  });

  it('sendWorkgroupMessage 委托 sendMessageByHuman 并归一可空字段', async () => {
    vi.mocked(workgroupService.sendMessageByHuman).mockResolvedValue({ id: 'm-1' } as never);
    await workgroupResolvers.Mutation.sendWorkgroupMessage(
      {},
      {
        id: 'wg-1',
        input: { slug: null, subject: null, description: null, body: '正文', receivers: null },
      },
      context,
    );
    expect(workgroupService.sendMessageByHuman).toHaveBeenCalledWith('user-1', 'wg-1', {
      slug: undefined,
      subject: undefined,
      description: undefined,
      body: '正文',
      receivers: undefined,
      delivery: undefined,
    });
  });

  it('T-WGSTB23: sendWorkgroupMessage 透传 delivery；workgroupSummaries 透传 archived 三态', async () => {
    vi.mocked(workgroupService.sendMessageByHuman).mockResolvedValue({ id: 'm-1' } as never);
    await workgroupResolvers.Mutation.sendWorkgroupMessage(
      {},
      { id: 'wg-1', input: { body: '正文', delivery: 'INTERRUPT' } },
      context,
    );
    expect(workgroupService.sendMessageByHuman).toHaveBeenLastCalledWith('user-1', 'wg-1', {
      slug: undefined,
      subject: undefined,
      description: undefined,
      body: '正文',
      receivers: undefined,
      delivery: 'INTERRUPT',
    });

    vi.mocked(workgroupService.listSummaries).mockResolvedValue([] as never);
    await workgroupResolvers.Query.workgroupSummaries({}, {}, context);
    expect(workgroupService.listSummaries).toHaveBeenLastCalledWith('user-1', undefined);
    await workgroupResolvers.Query.workgroupSummaries({}, { archived: true }, context);
    expect(workgroupService.listSummaries).toHaveBeenLastCalledWith('user-1', true);
    await workgroupResolvers.Query.workgroupSummaries({}, { archived: false }, context);
    expect(workgroupService.listSummaries).toHaveBeenLastCalledWith('user-1', false);
  });

  it('WorkgroupError 文案逐字透传，其余收敛 internal error', async () => {
    vi.mocked(workgroupService.createByUser).mockRejectedValueOnce(
      new WorkgroupError('INVALID_PARAMS', 'name 不能为空'),
    );
    await expect(
      workgroupResolvers.Mutation.createWorkgroup(
        {},
        { input: { workingDirectoryId: 'w' } as never },
        context,
        EMPTY_INFO,
      ),
    ).rejects.toMatchObject({ message: 'name 不能为空' });

    vi.mocked(workgroupService.createByUser).mockRejectedValueOnce(new Error('boom'));
    await expect(
      workgroupResolvers.Mutation.createWorkgroup(
        {},
        { input: { workingDirectoryId: 'w' } as never },
        context,
        EMPTY_INFO,
      ),
    ).rejects.toMatchObject({ message: 'internal error' });

    vi.mocked(workgroupService.createByUser).mockRejectedValueOnce(
      new GraphQLError('Not authenticated'),
    );
    await expect(
      workgroupResolvers.Mutation.createWorkgroup(
        {},
        { input: { workingDirectoryId: 'w' } as never },
        context,
        EMPTY_INFO,
      ),
    ).rejects.toMatchObject({ message: 'Not authenticated' });
  });

  it('登记守卫：createWorkgroup / sendWorkgroupMessage 在可执行 schema 上生效', () => {
    const schema = makeExecutableSchema({ typeDefs, resolvers });
    const mutation = schema.getType('Mutation') as GraphQLObjectType;
    const fields = mutation.getFields();
    expect(fields.createWorkgroup.resolve).toEqual(expect.any(Function));
    expect(fields.sendWorkgroupMessage.resolve).toEqual(expect.any(Function));
    expect(fields.destroyWorkgroupWorktree.resolve).toEqual(expect.any(Function));
    expect(fields.destroyWorkgroupWorktrees.resolve).toEqual(expect.any(Function));
    expect(fields.nudgeWorkgroupMember.resolve).toEqual(expect.any(Function));
    expect(fields.switchWorkgroupMemberModel.resolve).toEqual(expect.any(Function));
    const workgroup = schema.getType('Workgroup') as GraphQLObjectType;
    expect(workgroup.getFields().unreadForHuman).toBeDefined();
    const message = schema.getType('WorkgroupMessage') as GraphQLObjectType;
    expect(message.getFields().unreadForHuman).toBeDefined();
    const member = schema.getType('WorkgroupMember') as GraphQLObjectType;
    expect(member.getFields().agentConfig).toBeDefined();
    for (const field of [
      'statusUpdatedAt',
      'sessionStatus',
      'lastSessionActivityAt',
      'idleActionCount',
      'idleActionAt',
      'idleStalled',
      'effectiveModelId',
      'effectiveModeId',
      'availableModels',
      'availableModes',
    ]) {
      expect(member.getFields()[field], field).toBeDefined();
    }
  });

  it('T-WGFB8: archiveWorkgroup 透传 withRuntime/withEnvironment 选择集', async () => {
    vi.mocked(workgroupService.archive).mockResolvedValue({ id: 'wg-1' } as never);
    await workgroupResolvers.Mutation.archiveWorkgroup(
      {},
      { id: 'wg-1' },
      context,
      infoFor(
        `mutation { archiveWorkgroup(id: "x") {
          projectWorkspace { id }
          members { sessionStatus }
        } }`,
        'archiveWorkgroup',
      ),
    );
    expect(workgroupService.archive).toHaveBeenLastCalledWith('user-1', 'wg-1', {
      destroyWorktrees: false,
      withRuntime: true,
      withEnvironment: true,
    });
  });

  it('workgroups(archived) 透传三档过滤语义（省略 = undefined，基础选择集不装配运行态）', async () => {
    vi.mocked(workgroupService.listViews).mockResolvedValue([] as never);
    await workgroupResolvers.Query.workgroups({}, {}, context, EMPTY_INFO);
    expect(workgroupService.listViews).toHaveBeenLastCalledWith('user-1', undefined, {
      withRuntime: false,
      withEnvironment: false,
    });
    await workgroupResolvers.Query.workgroups({}, { archived: true }, context, EMPTY_INFO);
    expect(workgroupService.listViews).toHaveBeenLastCalledWith('user-1', true, {
      withRuntime: false,
      withEnvironment: false,
    });
    await workgroupResolvers.Query.workgroups({}, { archived: false }, context, EMPTY_INFO);
    expect(workgroupService.listViews).toHaveBeenLastCalledWith('user-1', false, {
      withRuntime: false,
      withEnvironment: false,
    });
  });

  it('T-WGRES1: wantsMemberRuntime 识别基础/运行态/fragment spread/inline fragment', () => {
    expect(
      wantsMemberRuntime(
        infoFor(`query { workgroup(id: "x") { id members { slug state } } }`),
      ),
    ).toBe(false);
    expect(
      wantsMemberRuntime(
        infoFor(`query { workgroup(id: "x") { members { slug idleStalled } } }`),
      ),
    ).toBe(true);
    expect(
      wantsMemberRuntime(
        infoFor(`
          ${MEMBER_RUNTIME_FRAGMENT}
          query { workgroup(id: "x") { members { ...MemberRuntime } } }
        `),
      ),
    ).toBe(true);
    expect(
      wantsMemberRuntime(
        infoFor(`
          query { workgroups { members { ... on WorkgroupMember { sessionStatus } } } }
        `, 'workgroups'),
      ),
    ).toBe(true);
  });

  it('T-WGRES1: resolver 按选择集透传 withRuntime', async () => {
    vi.mocked(workgroupService.get).mockResolvedValue(null as never);
    vi.mocked(workgroupService.listViews).mockResolvedValue([] as never);
    await workgroupResolvers.Query.workgroup(
      {},
      { id: 'wg-1' },
      context,
      infoFor(`query { workgroup(id: "x") { members { sessionStatus } } }`),
    );
    expect(workgroupService.get).toHaveBeenLastCalledWith('user-1', 'wg-1', {
      withRuntime: true,
      withEnvironment: false,
    });
    await workgroupResolvers.Query.workgroups(
      {},
      {},
      context,
      infoFor(`query { workgroups { id members { slug } } }`, 'workgroups'),
    );
    expect(workgroupService.listViews).toHaveBeenLastCalledWith('user-1', undefined, {
      withRuntime: false,
      withEnvironment: false,
    });
  });

  it('nudgeWorkgroupMember 委托 nudgeMember 并透传 note', async () => {
    vi.mocked(workgroupService.nudgeMember).mockResolvedValue({ id: 'msg-1' } as never);
    await workgroupResolvers.Mutation.nudgeWorkgroupMember(
      {},
      { id: 'wg-1', memberId: 'm-1', note: '请继续补充测试' },
      context,
    );
    expect(workgroupService.nudgeMember).toHaveBeenCalledWith(
      'user-1',
      'wg-1',
      'm-1',
      '请继续补充测试',
    );

    await workgroupResolvers.Mutation.nudgeWorkgroupMember(
      {},
      { id: 'wg-1', memberId: 'm-1', note: null },
      context,
    );
    expect(workgroupService.nudgeMember).toHaveBeenLastCalledWith(
      'user-1',
      'wg-1',
      'm-1',
      undefined,
    );
  });

  it('archiveWorkgroup destroyWorktrees 缺省 false、显式 true 透传（含选择集）', async () => {
    vi.mocked(workgroupService.archive).mockResolvedValue({ id: 'wg-1' } as never);
    await workgroupResolvers.Mutation.archiveWorkgroup({}, { id: 'wg-1' }, context, EMPTY_INFO);
    expect(workgroupService.archive).toHaveBeenLastCalledWith('user-1', 'wg-1', {
      destroyWorktrees: false,
      withRuntime: false,
      withEnvironment: false,
    });
    await workgroupResolvers.Mutation.archiveWorkgroup(
      {},
      { id: 'wg-1', destroyWorktrees: true },
      context,
      EMPTY_INFO,
    );
    expect(workgroupService.archive).toHaveBeenLastCalledWith('user-1', 'wg-1', {
      destroyWorktrees: true,
      withRuntime: false,
      withEnvironment: false,
    });
  });

  it('deleteWorkgroup destroyWorktrees 缺省 true、显式 false 透传', async () => {
    vi.mocked(workgroupService.delete).mockResolvedValue(true as never);
    await workgroupResolvers.Mutation.deleteWorkgroup({}, { id: 'wg-1' }, context);
    expect(workgroupService.delete).toHaveBeenLastCalledWith('user-1', 'wg-1', {
      destroyWorktrees: true,
    });
    await workgroupResolvers.Mutation.deleteWorkgroup(
      {},
      { id: 'wg-1', destroyWorktrees: false },
      context,
    );
    expect(workgroupService.delete).toHaveBeenLastCalledWith('user-1', 'wg-1', {
      destroyWorktrees: false,
    });
  });

  it('workgroupWorktrees / destroyWorkgroupWorktree(s) 委托清理模块', async () => {
    vi.mocked(listWorkgroupWorktrees).mockResolvedValue([] as never);
    vi.mocked(getSharedWorktree).mockResolvedValue(null as never);
    vi.mocked(destroyMemberWorktree).mockResolvedValue({ destroyed: 1 } as never);
    vi.mocked(destroyGroupWorktrees).mockResolvedValue({ destroyed: 2 } as never);
    vi.mocked(destroySharedWorktree).mockResolvedValue({ success: true } as never);

    await workgroupResolvers.Query.workgroupWorktrees({}, { id: 'wg-1' }, context);
    expect(listWorkgroupWorktrees).toHaveBeenCalledWith('user-1', 'wg-1');

    await workgroupResolvers.Query.workgroupSharedWorktree({}, { id: 'wg-1' }, context);
    expect(getSharedWorktree).toHaveBeenCalledWith('user-1', 'wg-1');

    await workgroupResolvers.Mutation.destroyWorkgroupWorktree(
      {},
      { id: 'wg-1', memberId: 'm-1' },
      context,
    );
    expect(destroyMemberWorktree).toHaveBeenCalledWith('user-1', 'wg-1', 'm-1');

    await workgroupResolvers.Mutation.destroyWorkgroupWorktrees({}, { id: 'wg-1' }, context);
    expect(destroyGroupWorktrees).toHaveBeenCalledWith('user-1', 'wg-1');

    await workgroupResolvers.Mutation.destroyWorkgroupSharedWorktree({}, { id: 'wg-1' }, context);
    expect(destroySharedWorktree).toHaveBeenCalledWith('user-1', 'wg-1');
  });

  it('越界文案逐字透传（worktree path is not managed by this working directory）', async () => {
    vi.mocked(destroyMemberWorktree).mockRejectedValueOnce(
      new WorkgroupError(
        'WORKTREE_PATH_INVALID',
        'worktree path is not managed by this working directory',
      ),
    );
    await expect(
      workgroupResolvers.Mutation.destroyWorkgroupWorktree(
        {},
        { id: 'wg-1', memberId: 'm-1' },
        context,
      ),
    ).rejects.toMatchObject({ message: 'worktree path is not managed by this working directory' });
  });

  it('WorkgroupMember.agentConfig 字段 resolver 归一空对象为 null', () => {
    expect(workgroupResolvers.WorkgroupMember.agentConfig({ agentConfig: {} })).toBeNull();
    expect(
      workgroupResolvers.WorkgroupMember.agentConfig({
        agentConfig: { acpServerType: 'kimi_code', modeId: '', modelId: '' },
      }),
    ).toEqual({ acpServerType: 'kimi_code', modeId: '', modelId: '' });
  });

  it('T-WGFB8: wantsWorkgroupEnvironment 识别 projectWorkspace（含 fragment/inline）', () => {
    expect(
      wantsWorkgroupEnvironment(
        infoFor(`query { workgroup(id: "x") { id goal agentConfig { acpServerType } } }`),
      ),
    ).toBe(false);
    expect(
      wantsWorkgroupEnvironment(
        infoFor(`query { workgroup(id: "x") { projectWorkspace { id name } } }`),
      ),
    ).toBe(true);
    expect(
      wantsWorkgroupEnvironment(
        infoFor(`
          fragment Detail on Workgroup { projectWorkspace { path } }
          query { workgroup(id: "x") { ...Detail } }
        `),
      ),
    ).toBe(true);
    expect(
      wantsWorkgroupEnvironment(
        infoFor(`
          query { workgroups { ... on Workgroup { projectWorkspace { id } } } }
        `, 'workgroups'),
      ),
    ).toBe(true);
  });

  it('T-WGFB8: workgroup/workgroups 按选择集透传 withEnvironment', async () => {
    vi.mocked(workgroupService.get).mockResolvedValue(null as never);
    vi.mocked(workgroupService.listViews).mockResolvedValue([] as never);

    await workgroupResolvers.Query.workgroup(
      {},
      { id: 'wg-1' },
      context,
      infoFor(`query { workgroup(id: "x") { projectWorkspace { id } } }`),
    );
    expect(workgroupService.get).toHaveBeenLastCalledWith('user-1', 'wg-1', {
      withRuntime: false,
      withEnvironment: true,
    });

    await workgroupResolvers.Query.workgroups(
      {},
      {},
      context,
      infoFor(`query { workgroups { id } }`, 'workgroups'),
    );
    expect(workgroupService.listViews).toHaveBeenLastCalledWith('user-1', undefined, {
      withRuntime: false,
      withEnvironment: false,
    });
  });

  it('T-WGFB8: createWorkgroup 透传 withRuntime/withEnvironment 选择集', async () => {
    vi.mocked(workgroupService.createByUser).mockResolvedValue({ id: 'wg-1' } as never);
    await workgroupResolvers.Mutation.createWorkgroup(
      {},
      {
        input: {
          name: 'n',
          goal: 'g',
          controllerId: 'c',
          acpServerType: 'opencode',
          workingDirectoryId: 'w',
        controllerWorkspaceId: 'w',
        },
      },
      context,
      infoFor(`
        mutation {
          createWorkgroup(input: {}) {
            projectWorkspace { id }
            members { sessionStatus }
          }
        }
      `, 'createWorkgroup'),
    );
    expect(workgroupService.createByUser).toHaveBeenLastCalledWith(
      'user-1',
      expect.any(Object),
      { withRuntime: true, withEnvironment: true },
    );
  });

  it('T-WGFB8: destroy/retry 透传成员根对象运行态选择集', async () => {
    vi.mocked(workgroupService.destroyMemberForUser).mockResolvedValue({ id: 'm-1' } as never);
    vi.mocked(workgroupService.retryMember).mockResolvedValue({ id: 'm-1' } as never);

    await workgroupResolvers.Mutation.destroyWorkgroupMember(
      {},
      { id: 'wg-1', memberId: 'm-1' },
      context,
      infoFor(
        `mutation { destroyWorkgroupMember(id: "x", memberId: "m") { id state } }`,
        'destroyWorkgroupMember',
      ),
    );
    expect(workgroupService.destroyMemberForUser).toHaveBeenLastCalledWith('user-1', 'wg-1', 'm-1', {
      withRuntime: false,
    });

    await workgroupResolvers.Mutation.retryWorkgroupMember(
      {},
      { id: 'wg-1', memberId: 'm-1' },
      context,
      infoFor(
        `mutation { retryWorkgroupMember(id: "x", memberId: "m") { id sessionStatus } }`,
        'retryWorkgroupMember',
      ),
    );
    expect(workgroupService.retryMember).toHaveBeenLastCalledWith('user-1', 'wg-1', 'm-1', {
      withRuntime: true,
    });
  });

  it('T-WGFB8: wantsMemberRuntimeOnObject 仅按成员对象字段名判定', () => {
    expect(
      wantsMemberRuntimeOnObject(
        infoFor(
          `mutation { retryWorkgroupMember(id: "x", memberId: "m") { id state } }`,
          'retryWorkgroupMember',
        ),
      ),
    ).toBe(false);
    expect(
      wantsMemberRuntimeOnObject(
        infoFor(
          `mutation { retryWorkgroupMember(id: "x", memberId: "m") { sessionStatus idleStalled } }`,
          'retryWorkgroupMember',
        ),
      ),
    ).toBe(true);
  });

  it('T-WGFB8: markWorkgroupMessagesRead 委托并原样返回计数', async () => {
    vi.mocked(workgroupService.markAllMessagesReadForHuman).mockResolvedValue({
      markedCount: 3,
      unreadForHuman: 0,
    } as never);
    const result = await workgroupResolvers.Mutation.markWorkgroupMessagesRead(
      {},
      { id: 'wg-1' },
      context,
    );
    expect(workgroupService.markAllMessagesReadForHuman).toHaveBeenCalledWith('user-1', 'wg-1');
    expect(result).toEqual({ markedCount: 3, unreadForHuman: 0 });
  });

  it('T-WGFB8: Workgroup.agentConfig 字段 resolver 归一空对象为 null', () => {
    expect(workgroupResolvers.Workgroup.agentConfig({ agentConfig: {} })).toBeNull();
    expect(
      workgroupResolvers.Workgroup.agentConfig({
        agentConfig: { acpServerType: 'opencode', modeId: 'build', modelId: 'mimo' },
      }),
    ).toEqual({ acpServerType: 'opencode', modeId: 'build', modelId: 'mimo' });
  });

  it('T-WGFB8: 新字段与三个 mutation 在可执行 schema 上登记生效', () => {
    const schema = makeExecutableSchema({ typeDefs, resolvers });
    const mutation = schema.getType('Mutation') as GraphQLObjectType;
    for (const field of [
      'destroyWorkgroupMember',
      'retryWorkgroupMember',
      'markWorkgroupMessagesRead',
    ]) {
      expect(mutation.getFields()[field]?.resolve, field).toEqual(expect.any(Function));
    }
    const workgroup = schema.getType('Workgroup') as GraphQLObjectType;
    expect(workgroup.getFields().goal).toBeDefined();
    expect(workgroup.getFields().agentConfig.resolve).toEqual(expect.any(Function));
    expect(workgroup.getFields().projectWorkspace).toBeDefined();
  });
});

describe('workgroup resolvers 错误信封与换模型（T-WGERR1~3、#762）', () => {
  it('T-WGERR1: WorkgroupError 透传 extensions.code / details，message 逐字不变', async () => {
    vi.mocked(workgroupService.switchMemberModel).mockRejectedValueOnce(
      new WorkgroupError('MODEL_NOT_AVAILABLE', '模型不可用', {
        availableModels: [{ id: 'gpt', name: 'GPT' }],
      }),
    );
    const error = await workgroupResolvers.Mutation.switchWorkgroupMemberModel(
      {},
      { workgroupId: 'wg-1', memberId: 'm-1', modelId: 'nope' },
      context,
    ).catch((err: unknown) => err as GraphQLError);

    expect(error).toBeInstanceOf(GraphQLError);
    expect((error as GraphQLError).message).toBe('模型不可用');
    expect((error as GraphQLError).extensions).toMatchObject({
      code: 'MODEL_NOT_AVAILABLE',
      details: { availableModels: [{ id: 'gpt', name: 'GPT' }] },
    });
  });

  it('T-WGERR2: 非业务错误仍收敛 internal error（不带 code）', async () => {
    vi.mocked(workgroupService.switchMemberModel).mockRejectedValueOnce(new Error('boom'));
    const error = await workgroupResolvers.Mutation.switchWorkgroupMemberModel(
      {},
      { workgroupId: 'wg-1', memberId: 'm-1', modelId: 'gpt' },
      context,
    ).catch((err: unknown) => err as GraphQLError);
    expect((error as GraphQLError).message).toBe('internal error');
    expect((error as GraphQLError).extensions).toEqual({});
  });

  it('T-WGERR3: 选择集命中 4 个模型字段即触发运行态装配', () => {
    for (const field of [
      'effectiveModelId',
      'effectiveModeId',
      'availableModels { id }',
      'availableModes { id }',
    ]) {
      expect(
        wantsMemberRuntime(
          infoFor(`query { workgroup(id: "x") { members { ${field} } } }`),
        ),
        field,
      ).toBe(true);
    }
    expect(
      wantsMemberRuntime(infoFor(`query { workgroup(id: "x") { members { slug } } }`)),
    ).toBe(false);
  });

  it('switchWorkgroupMemberModel 归一可空参数并只返回成员视图', async () => {
    vi.mocked(workgroupService.switchMemberModel).mockResolvedValueOnce({
      member: { id: 'm-1', slug: 'dev' },
      previousModelId: 'mimo',
      modelId: 'gpt',
      modeId: null,
    } as never);

    const view = await workgroupResolvers.Mutation.switchWorkgroupMemberModel(
      {},
      { workgroupId: 'wg-1', memberId: 'm-1', modelId: 'gpt', modeId: '', continuePrompt: ' ' },
      context,
    );
    expect(view).toEqual({ id: 'm-1', slug: 'dev' });
    expect(workgroupService.switchMemberModel).toHaveBeenCalledWith('user-1', {
      workgroupId: 'wg-1',
      memberId: 'm-1',
      modelId: 'gpt',
      modeId: '',
      continuePrompt: ' ',
    });

    vi.mocked(workgroupService.switchMemberModel).mockResolvedValueOnce({
      member: { id: 'm-1', slug: 'dev' },
      previousModelId: 'mimo',
      modelId: 'gpt',
      modeId: null,
    } as never);
    await workgroupResolvers.Mutation.switchWorkgroupMemberModel(
      {},
      { workgroupId: 'wg-1', memberId: 'm-1', modelId: 'gpt' },
      context,
    );
    expect(workgroupService.switchMemberModel).toHaveBeenLastCalledWith('user-1', {
      workgroupId: 'wg-1',
      memberId: 'm-1',
      modelId: 'gpt',
      modeId: undefined,
      continuePrompt: undefined,
    });
  });
});
