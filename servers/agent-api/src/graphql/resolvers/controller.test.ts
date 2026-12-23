import { describe, it, expect, vi, beforeEach } from 'vitest';
import { GraphQLError } from 'graphql';
import { controllerResolvers } from './controller.js';

vi.mock('../../services/controller-key.js', () => ({
  controllerKeyService: {
    create: vi.fn(),
    findAllByUser: vi.fn(),
    rename: vi.fn(),
    regenerate: vi.fn(),
  },
  CLOUD_CONTROLLER_KEY_REGENERATE_REJECTED: 'cloud controller key cannot be regenerated',
}));

vi.mock('../../services/controller.js', () => ({
  controllerService: {
    findAllByUser: vi.fn(),
    findById: vi.fn(),
    rename: vi.fn(),
    unbind: vi.fn(),
    setWorktreeDir: vi.fn(),
    setDefaultMcp: vi.fn(),
    setMaxConcurrentWorkflows: vi.fn(),
  },
  CLOUD_CONTROLLER_RENAME_REJECTED: 'cloud controller cannot be renamed',
  CLOUD_CONTROLLER_UNBIND_REJECTED: 'cloud controller cannot be unbound',
  MAX_CONCURRENT_WORKFLOWS_INVALID_MESSAGE: 'maxConcurrentWorkflows must be an integer between 1 and 100',
}));

vi.mock('../../models/mcp-server.js', () => ({
  McpServer: {
    find: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([]),
    })),
  },
}));

vi.mock('../../models/custom-mcp-server.js', () => ({
  CustomMcpServer: {
    find: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([]),
    })),
  },
}));

vi.mock('../../services/agent-gear-version.js', () => ({
  getLatestAgentGearVersion: vi.fn(),
}));

import { controllerKeyService } from '../../services/controller-key.js';
import { controllerService } from '../../services/controller.js';
import { McpServer } from '../../models/mcp-server.js';
import { CustomMcpServer } from '../../models/custom-mcp-server.js';
import { getLatestAgentGearVersion } from '../../services/agent-gear-version.js';

const mockContext = {
  currentUser: { id: 'user1', username: 'testuser' },
};

const emptyContext = {
  currentUser: null,
};

beforeEach(() => {
  vi.clearAllMocks();
});

/** 捕获 Promise 拒绝值（失败时明确报错）。 */
async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected promise to reject');
    },
    (err: unknown) => err,
  );
}

describe('Controller Resolvers', () => {
  describe('Query.controllerKeys', () => {
    it('should return all keys for authenticated user', async () => {
      const mockKeys = [{ id: 'key1', name: 'Key 1' }];
      vi.mocked(controllerKeyService.findAllByUser).mockResolvedValue(mockKeys);

      const result = await controllerResolvers.Query.controllerKeys(
        {},
        {},
        mockContext,
      );

      expect(result).toEqual(mockKeys);
      expect(controllerKeyService.findAllByUser).toHaveBeenCalledWith('user1');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        controllerResolvers.Query.controllerKeys({}, {}, emptyContext),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Query.controllers', () => {
    it('should return all controllers for authenticated user', async () => {
      const mockControllers = [{ id: 'ctrl1', name: 'My Machine' }];
      vi.mocked(controllerService.findAllByUser).mockResolvedValue(mockControllers);

      const result = await controllerResolvers.Query.controllers(
        {},
        {},
        mockContext,
      );

      expect(result).toEqual(mockControllers);
      expect(controllerService.findAllByUser).toHaveBeenCalledWith('user1');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        controllerResolvers.Query.controllers({}, {}, emptyContext),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Query.controller', () => {
    it('should return a controller by id', async () => {
      const mockController = { id: 'ctrl1', name: 'My Machine' };
      vi.mocked(controllerService.findById).mockResolvedValue(mockController);

      const result = await controllerResolvers.Query.controller(
        {},
        { id: 'ctrl1' },
        mockContext,
      );

      expect(result).toEqual(mockController);
      expect(controllerService.findById).toHaveBeenCalledWith('ctrl1', 'user1');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        controllerResolvers.Query.controller({}, { id: 'ctrl1' }, emptyContext),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Mutation.createControllerKey', () => {
    it('should create a new controller key', async () => {
      const mockResult = { key: { id: 'key1' }, rawKey: 'zag_k_1_abc' };
      vi.mocked(controllerKeyService.create).mockResolvedValue(mockResult);

      const result = await controllerResolvers.Mutation.createControllerKey(
        {},
        { input: { name: 'My Key', type: 'local' } },
        mockContext,
      );

      expect(result).toEqual(mockResult);
      expect(controllerKeyService.create).toHaveBeenCalledWith('user1', {
        name: 'My Key',
        type: 'local',
      });
    });

    it('should throw when not authenticated', async () => {
      await expect(
        controllerResolvers.Mutation.createControllerKey(
          {},
          { input: { name: 'My Key', type: 'local' } },
          emptyContext,
        ),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Mutation.renameControllerKey', () => {
    it('should rename a controller key', async () => {
      const mockResult = { id: 'key1', name: 'New Name' };
      vi.mocked(controllerKeyService.rename).mockResolvedValue(mockResult);

      const result = await controllerResolvers.Mutation.renameControllerKey(
        {},
        { input: { id: 'key1', name: 'New Name' } },
        mockContext,
      );

      expect(result).toEqual(mockResult);
      expect(controllerKeyService.rename).toHaveBeenCalledWith('key1', 'user1', 'New Name');
    });

    it('should throw when key not found', async () => {
      vi.mocked(controllerKeyService.rename).mockResolvedValue(null);

      await expect(
        controllerResolvers.Mutation.renameControllerKey(
          {},
          { input: { id: 'key1', name: 'New Name' } },
          mockContext,
        ),
      ).rejects.toThrow('Key not found');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        controllerResolvers.Mutation.renameControllerKey(
          {},
          { input: { id: 'key1', name: 'New Name' } },
          emptyContext,
        ),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Mutation.renameController', () => {
    it('should rename a controller', async () => {
      const mockResult = { id: 'ctrl1', name: 'New Name' };
      vi.mocked(controllerService.rename).mockResolvedValue(mockResult);

      const result = await controllerResolvers.Mutation.renameController(
        {},
        { input: { id: 'ctrl1', name: 'New Name' } },
        mockContext,
      );

      expect(result).toEqual(mockResult);
      expect(controllerService.rename).toHaveBeenCalledWith('ctrl1', 'user1', 'New Name');
    });

    it('should throw when controller not found', async () => {
      vi.mocked(controllerService.rename).mockResolvedValue(null);

      await expect(
        controllerResolvers.Mutation.renameController(
          {},
          { input: { id: 'ctrl1', name: 'New Name' } },
          mockContext,
        ),
      ).rejects.toThrow('Controller not found');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        controllerResolvers.Mutation.renameController(
          {},
          { input: { id: 'ctrl1', name: 'New Name' } },
          emptyContext,
        ),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Mutation.unbindController', () => {
    it('should unbind a controller', async () => {
      vi.mocked(controllerService.unbind).mockResolvedValue(true);

      const result = await controllerResolvers.Mutation.unbindController(
        {},
        { id: 'ctrl1' },
        mockContext,
      );

      expect(result).toBe(true);
      expect(controllerService.unbind).toHaveBeenCalledWith('ctrl1', 'user1');
    });

    it('should return false when unbind fails', async () => {
      vi.mocked(controllerService.unbind).mockResolvedValue(false);

      const result = await controllerResolvers.Mutation.unbindController(
        {},
        { id: 'ctrl1' },
        mockContext,
      );

      expect(result).toBe(false);
    });

    it('should throw when not authenticated', async () => {
      await expect(
        controllerResolvers.Mutation.unbindController(
          {},
          { id: 'ctrl1' },
          emptyContext,
        ),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Mutation.regenerateControllerKey', () => {
    it('should regenerate a controller key', async () => {
      const mockResult = { key: { id: 'key1' }, rawKey: 'zag_k_1_newkey' };
      vi.mocked(controllerKeyService.regenerate).mockResolvedValue(mockResult);

      const result = await controllerResolvers.Mutation.regenerateControllerKey(
        {},
        { input: { controllerId: 'ctrl1' } },
        mockContext,
      );

      expect(result).toEqual(mockResult);
      expect(controllerKeyService.regenerate).toHaveBeenCalledWith('ctrl1', 'user1');
    });

    it('should throw when controller not found', async () => {
      vi.mocked(controllerKeyService.regenerate).mockResolvedValue(null);

      await expect(
        controllerResolvers.Mutation.regenerateControllerKey(
          {},
          { input: { controllerId: 'ctrl1' } },
          mockContext,
        ),
      ).rejects.toThrow('Controller not found');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        controllerResolvers.Mutation.regenerateControllerKey(
          {},
          { input: { controllerId: 'ctrl1' } },
          emptyContext,
        ),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Controller.defaultMcp', () => {
    it('normalizes legacy rows without defaultMcp to useAllEnabled=true', async () => {
      const result = await controllerResolvers.Controller.defaultMcp({}, {}, mockContext);
      expect(result).toEqual({ useAllEnabled: true, serverIds: [], customMcpServerIds: [] });
    });

    it('keeps useAllEnabled=false and filters deleted servers for display', async () => {
      vi.mocked(McpServer.find).mockReturnValue({
        select: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([{ _id: 'srv-1' }]),
      } as never);

      const result = await controllerResolvers.Controller.defaultMcp(
        {
          defaultMcp: {
            useAllEnabled: false,
            serverIds: ['srv-1', 'srv-deleted'],
          },
        },
        {},
        mockContext,
      );

      expect(result).toEqual({
        useAllEnabled: false,
        serverIds: ['srv-1'],
        customMcpServerIds: [],
      });
    });

    // #669 回归：自定义 MCP 默认项需输出，并剔除已删除项。
    it('#669: outputs customMcpServerIds and filters deleted custom servers', async () => {
      vi.mocked(McpServer.find).mockReturnValue({
        select: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([{ _id: 'srv-1' }]),
      } as never);
      vi.mocked(CustomMcpServer.find).mockReturnValue({
        select: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([{ _id: 'cmcp-1' }]),
      } as never);

      const result = await controllerResolvers.Controller.defaultMcp(
        {
          defaultMcp: {
            useAllEnabled: false,
            serverIds: ['srv-1'],
            customMcpServerIds: ['cmcp-1', 'cmcp-deleted'],
          },
        },
        {},
        mockContext,
      );

      expect(CustomMcpServer.find).toHaveBeenCalledWith({
        _id: { $in: ['cmcp-1', 'cmcp-deleted'] },
      });
      expect(result).toEqual({
        useAllEnabled: false,
        serverIds: ['srv-1'],
        customMcpServerIds: ['cmcp-1'],
      });
    });
  });

  describe('Mutation.setControllerDefaultMcp', () => {
    it('returns the updated controller and passes args through', async () => {
      const controller = {
        id: 'ctrl1',
        defaultMcp: {
          useAllEnabled: false,
          serverIds: ['srv-1'],
          customMcpServerIds: ['cmcp-1'],
        },
      };
      vi.mocked(controllerService.setDefaultMcp).mockResolvedValue(controller);

      const result = await controllerResolvers.Mutation.setControllerDefaultMcp(
        {},
        {
          controllerId: 'ctrl1',
          useAllEnabled: false,
          serverIds: ['srv-1'],
          customMcpServerIds: ['cmcp-1'],
        },
        mockContext,
      );

      expect(result).toEqual(controller);
      expect(controllerService.setDefaultMcp).toHaveBeenCalledWith('user1', 'ctrl1', {
        useAllEnabled: false,
        serverIds: ['srv-1'],
        customMcpServerIds: ['cmcp-1'],
      });
    });

    it('maps MCP_SERVER_NOT_FOUND to a GraphQL error', async () => {
      vi.mocked(controllerService.setDefaultMcp).mockRejectedValue(
        new Error('MCP_SERVER_NOT_FOUND'),
      );

      await expect(
        controllerResolvers.Mutation.setControllerDefaultMcp(
          {},
          { controllerId: 'ctrl1', useAllEnabled: false, serverIds: ['srv-x'] },
          mockContext,
        ),
      ).rejects.toThrow('MCP_SERVER_NOT_FOUND');
    });

    it('throws Controller not found when the controller is not the caller’s', async () => {
      vi.mocked(controllerService.setDefaultMcp).mockResolvedValue(null);

      await expect(
        controllerResolvers.Mutation.setControllerDefaultMcp(
          {},
          { controllerId: 'ctrl1', useAllEnabled: true },
          mockContext,
        ),
      ).rejects.toThrow('Controller not found');
    });

    it('throws when not authenticated', async () => {
      await expect(
        controllerResolvers.Mutation.setControllerDefaultMcp(
          {},
          { controllerId: 'ctrl1', useAllEnabled: true },
          emptyContext,
        ),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('T-CCOP4: renameController cloud rejection whitelist', () => {
    it('passes the whitelisted message through as a GraphQLError', async () => {
      vi.mocked(controllerService.rename).mockRejectedValue(
        new Error('cloud controller cannot be renamed'),
      );

      const err = await captureRejection(
        controllerResolvers.Mutation.renameController(
          {},
          { input: { id: 'ctrl-cloud', name: 'New Name' } },
          mockContext,
        ),
      );

      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).message).toBe('cloud controller cannot be renamed');
    });

    it('lets non-whitelisted errors bubble unchanged', async () => {
      vi.mocked(controllerService.rename).mockRejectedValue(new Error('unexpected db failure'));

      const err = await captureRejection(
        controllerResolvers.Mutation.renameController(
          {},
          { input: { id: 'ctrl1', name: 'New Name' } },
          mockContext,
        ),
      );

      expect(err).not.toBeInstanceOf(GraphQLError);
      expect((err as Error).message).toBe('unexpected db failure');
    });
  });

  describe('T-CCOP5: unbindController cloud rejection whitelist', () => {
    it('passes the whitelisted message through as a GraphQLError', async () => {
      vi.mocked(controllerService.unbind).mockRejectedValue(
        new Error('cloud controller cannot be unbound'),
      );

      const err = await captureRejection(
        controllerResolvers.Mutation.unbindController({}, { id: 'ctrl-cloud' }, mockContext),
      );

      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).message).toBe('cloud controller cannot be unbound');
    });

    it('lets non-whitelisted errors bubble unchanged', async () => {
      vi.mocked(controllerService.unbind).mockRejectedValue(new Error('unexpected db failure'));

      const err = await captureRejection(
        controllerResolvers.Mutation.unbindController({}, { id: 'ctrl1' }, mockContext),
      );

      expect(err).not.toBeInstanceOf(GraphQLError);
      expect((err as Error).message).toBe('unexpected db failure');
    });
  });

  describe('T-CCOP6: regenerateControllerKey cloud rejection whitelist', () => {
    it('passes the whitelisted message through as a GraphQLError', async () => {
      vi.mocked(controllerKeyService.regenerate).mockRejectedValue(
        new Error('cloud controller key cannot be regenerated'),
      );

      const err = await captureRejection(
        controllerResolvers.Mutation.regenerateControllerKey(
          {},
          { input: { controllerId: 'ctrl-cloud' } },
          mockContext,
        ),
      );

      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).message).toBe('cloud controller key cannot be regenerated');
    });

    it('lets non-whitelisted errors bubble unchanged', async () => {
      vi.mocked(controllerKeyService.regenerate).mockRejectedValue(
        new Error('Failed to revoke old key from cache.'),
      );

      const err = await captureRejection(
        controllerResolvers.Mutation.regenerateControllerKey(
          {},
          { input: { controllerId: 'ctrl1' } },
          mockContext,
        ),
      );

      expect(err).not.toBeInstanceOf(GraphQLError);
      expect((err as Error).message).toBe('Failed to revoke old key from cache.');
    });
  });
});

describe('Controller.agentGearVersion（T-LGV1/T-LGV2）', () => {
  const resolveAgentGearVersion = () =>
    (controllerResolvers.Controller as unknown as {
      agentGearVersion: (parent: Record<string, unknown>) => Promise<unknown>;
    }).agentGearVersion;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-LGV1 本地：当前/最新版本与 upgradeAvailable 真假', async () => {
    vi.mocked(getLatestAgentGearVersion).mockResolvedValue('2.24.0');

    await expect(
      resolveAgentGearVersion()({ id: 'c1', type: 'local', version: '2.23.0' }),
    ).resolves.toEqual({
      currentVersion: '2.23.0',
      latestVersion: '2.24.0',
      upgradeAvailable: true,
    });

    await expect(
      resolveAgentGearVersion()({ id: 'c1', type: 'local', version: '2.24.0' }),
    ).resolves.toEqual({
      currentVersion: '2.24.0',
      latestVersion: '2.24.0',
      upgradeAvailable: false,
    });
  });

  it('T-LGV1b 最新版本获取失败降级 latestVersion=null（不阻塞查询）', async () => {
    vi.mocked(getLatestAgentGearVersion).mockRejectedValue(new Error('registry down'));

    await expect(
      resolveAgentGearVersion()({ id: 'c1', type: 'local', version: '2.23.0' }),
    ).resolves.toEqual({
      currentVersion: '2.23.0',
      latestVersion: null,
      upgradeAvailable: false,
    });
  });

  it('T-LGV2 非 local（cloud / github）返回 null', async () => {
    vi.mocked(getLatestAgentGearVersion).mockResolvedValue('2.24.0');

    await expect(
      resolveAgentGearVersion()({ id: 'c1', type: 'cloud', version: '2.23.0' }),
    ).resolves.toBeNull();
    await expect(
      resolveAgentGearVersion()({ id: 'c2', type: 'github', version: '2.23.0' }),
    ).resolves.toBeNull();
    expect(getLatestAgentGearVersion).not.toHaveBeenCalled();
  });
});

describe('Controller.ptyAvailable 归一化（T-PTYG2）', () => {
  it('true 透出 true；缺失/false/非布尔归一为 false', () => {
    const resolve = controllerResolvers.Controller.ptyAvailable as (parent: Record<string, unknown>) => boolean;
    expect(resolve({ ptyAvailable: true })).toBe(true);
    expect(resolve({ ptyAvailable: false })).toBe(false);
    expect(resolve({})).toBe(false);
    expect(resolve({ ptyAvailable: 'true' })).toBe(false);
  });
});


describe('Controller 并发字段与设置 mutation（T-WCQ-CTRL-RESOLVER）', () => {
  it('maxConcurrentWorkflows 缺省/非法归一 2，合法原样返回', () => {
    const resolve = controllerResolvers.Controller.maxConcurrentWorkflows as (p: Record<string, unknown>) => number;
    expect(resolve({})).toBe(2);
    expect(resolve({ maxConcurrentWorkflows: null })).toBe(2);
    expect(resolve({ maxConcurrentWorkflows: 101 })).toBe(2);
    expect(resolve({ maxConcurrentWorkflows: 1 })).toBe(1);
    expect(resolve({ maxConcurrentWorkflows: 100 })).toBe(100);
  });

  it('workflowConcurrency 通过请求级 loader 装配并透传', async () => {
    const load = vi.fn().mockResolvedValue({
      maxConcurrentWorkflows: 2,
      activeWorkflowCount: 1,
      queuedWorkflowCount: 0,
      slotsAvailable: 1,
      queue: [],
    });
    const result = await controllerResolvers.Controller.workflowConcurrency(
      { id: 'c1', maxConcurrentWorkflows: 2 },
      {},
      { currentUser: { id: 'user1' }, loaders: { controllerWorkflowConcurrency: { load } } } as never,
    );
    expect(load).toHaveBeenCalledWith('c1');
    expect(result.activeWorkflowCount).toBe(1);
  });

  it('workflowConcurrency loader 缺失/失败降级安全空概览', async () => {
    const failLoader = { load: vi.fn().mockRejectedValue(new Error('db down')) };
    const result = await controllerResolvers.Controller.workflowConcurrency(
      { id: 'c1', maxConcurrentWorkflows: 5 },
      {},
      { currentUser: { id: 'user1' }, loaders: { controllerWorkflowConcurrency: failLoader } } as never,
    );
    expect(result).toEqual({
      maxConcurrentWorkflows: 5,
      activeWorkflowCount: 0,
      queuedWorkflowCount: 0,
      slotsAvailable: 5,
      queue: [],
    });
    const fallback = await controllerResolvers.Controller.workflowConcurrency(
      { id: 'c2' },
      {},
      { currentUser: { id: 'user1' } } as never,
    );
    expect(fallback.maxConcurrentWorkflows).toBe(2);
  });

  it('mutation 未认证 → Not authenticated', async () => {
    await expect(
      controllerResolvers.Mutation.setControllerMaxConcurrentWorkflows(
        {},
        { controllerId: 'c1', maxConcurrentWorkflows: 3 },
        emptyContext as never,
      ),
    ).rejects.toThrow('Not authenticated');
    expect(controllerService.setMaxConcurrentWorkflows).not.toHaveBeenCalled();
  });

  it('mutation 委托服务、返回结果、不存在 → Controller not found、错误文案原样透传', async () => {
    vi.mocked(controllerService.setMaxConcurrentWorkflows).mockResolvedValue({
      id: 'c1',
      maxConcurrentWorkflows: 4,
    });
    const ok = await controllerResolvers.Mutation.setControllerMaxConcurrentWorkflows(
      {},
      { controllerId: 'c1', maxConcurrentWorkflows: 4 },
      mockContext as never,
    );
    expect(ok).toMatchObject({ id: 'c1', maxConcurrentWorkflows: 4 });
    expect(controllerService.setMaxConcurrentWorkflows).toHaveBeenCalledWith('user1', 'c1', 4);

    vi.mocked(controllerService.setMaxConcurrentWorkflows).mockResolvedValue(null);
    await expect(
      controllerResolvers.Mutation.setControllerMaxConcurrentWorkflows(
        {},
        { controllerId: 'missing', maxConcurrentWorkflows: 4 },
        mockContext as never,
      ),
    ).rejects.toThrow('Controller not found');

    vi.mocked(controllerService.setMaxConcurrentWorkflows).mockRejectedValue(
      new Error('global workspace is read-only'),
    );
    await expect(
      controllerResolvers.Mutation.setControllerMaxConcurrentWorkflows(
        {},
        { controllerId: 'c1', maxConcurrentWorkflows: 4 },
        mockContext as never,
      ),
    ).rejects.toThrow('global workspace is read-only');

    vi.mocked(controllerService.setMaxConcurrentWorkflows).mockRejectedValue(
      new Error('maxConcurrentWorkflows must be an integer between 1 and 100'),
    );
    await expect(
      controllerResolvers.Mutation.setControllerMaxConcurrentWorkflows(
        {},
        { controllerId: 'c1', maxConcurrentWorkflows: 0 },
        mockContext as never,
      ),
    ).rejects.toThrow('maxConcurrentWorkflows must be an integer between 1 and 100');
  });
});
