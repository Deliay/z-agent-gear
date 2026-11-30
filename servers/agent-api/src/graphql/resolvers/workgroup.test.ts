import { describe, expect, it, vi, beforeEach } from 'vitest';
import { GraphQLError, type GraphQLObjectType } from 'graphql';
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
      get: vi.fn(),
      getMessageBodyForUser: vi.fn(),
      archive: vi.fn(),
      delete: vi.fn(),
    },
  };
});

const { WorkgroupError, workgroupService } = await import('../../services/workgroup/service.js');
const { workgroupResolvers } = await import('./workgroup.js');
const { typeDefs } = await import('../schemas/index.js');
const { resolvers } = await import('./index.js');

const context = { currentUser: { id: 'user-1' } } as unknown as AuthContext;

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
      ),
    ).rejects.toThrow('Not authenticated');
  });

  it('createWorkgroup 委托 createByUser 并透传可选 mode/model', async () => {
    vi.mocked(workgroupService.createByUser).mockResolvedValue({ id: 'wg-1' } as never);
    await workgroupResolvers.Mutation.createWorkgroup(
      {},
      {
        input: {
          name: 'n',
          goal: 'g',
          controllerId: 'c',
          acpServerType: 'opencode',
          controllerWorkspaceId: 'w',
          modeId: null,
          modelId: 'm',
        },
      },
      context,
    );
    expect(workgroupService.createByUser).toHaveBeenCalledWith('user-1', {
      name: 'n',
      goal: 'g',
      controllerId: 'c',
      acpServerType: 'opencode',
      controllerWorkspaceId: 'w',
      modeId: undefined,
      modelId: 'm',
    });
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
    });
  });

  it('WorkgroupError 文案逐字透传，其余收敛 internal error', async () => {
    vi.mocked(workgroupService.createByUser).mockRejectedValueOnce(
      new WorkgroupError('INVALID_PARAMS', 'name 不能为空'),
    );
    await expect(
      workgroupResolvers.Mutation.createWorkgroup(
        {},
        { input: {} as never },
        context,
      ),
    ).rejects.toMatchObject({ message: 'name 不能为空' });

    vi.mocked(workgroupService.createByUser).mockRejectedValueOnce(new Error('boom'));
    await expect(
      workgroupResolvers.Mutation.createWorkgroup(
        {},
        { input: {} as never },
        context,
      ),
    ).rejects.toMatchObject({ message: 'internal error' });

    vi.mocked(workgroupService.createByUser).mockRejectedValueOnce(
      new GraphQLError('Not authenticated'),
    );
    await expect(
      workgroupResolvers.Mutation.createWorkgroup(
        {},
        { input: {} as never },
        context,
      ),
    ).rejects.toMatchObject({ message: 'Not authenticated' });
  });

  it('登记守卫：createWorkgroup / sendWorkgroupMessage 在可执行 schema 上生效', () => {
    const schema = makeExecutableSchema({ typeDefs, resolvers });
    const mutation = schema.getType('Mutation') as GraphQLObjectType;
    const fields = mutation.getFields();
    expect(fields.createWorkgroup.resolve).toEqual(expect.any(Function));
    expect(fields.sendWorkgroupMessage.resolve).toEqual(expect.any(Function));
    const workgroup = schema.getType('Workgroup') as GraphQLObjectType;
    expect(workgroup.getFields().unreadForHuman).toBeDefined();
    const message = schema.getType('WorkgroupMessage') as GraphQLObjectType;
    expect(message.getFields().unreadForHuman).toBeDefined();
  });
});
