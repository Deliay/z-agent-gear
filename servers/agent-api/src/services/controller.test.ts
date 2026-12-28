import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/controller.js', () => ({
  Controller: {
    find: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    deleteOne: vi.fn(),
  },
  DEFAULT_MAX_CONCURRENT_WORKFLOWS: 2,
  MIN_MAX_CONCURRENT_WORKFLOWS: 1,
  MAX_MAX_CONCURRENT_WORKFLOWS: 100,
  normalizeMaxConcurrentWorkflows: (raw: unknown) =>
    typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 100 ? raw : 2,
}));

vi.mock('../models/controller-key.js', () => ({
  ControllerKey: {
    deleteOne: vi.fn(),
  },
}));

vi.mock('../services/key-cache.js', () => ({
  evictKeyById: vi.fn(),
}));

vi.mock('./command.js', () => ({
  commandService: {
    sendShutdown: vi.fn(),
  },
}));

vi.mock('../models/mcp-server.js', () => ({
  McpServer: {
    countDocuments: vi.fn(),
    exists: vi.fn(),
  },
}));

vi.mock('../models/custom-mcp-server.js', () => ({
  CustomMcpServer: {
    find: vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([]),
    })),
  },
}));

vi.mock('./workflow/configured.js', () => ({
  configuredWorkflowService: {
    deleteRepoScopedByController: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('./cloud-host-issues-linkage.js', () => ({
  cloudHostIssuesLinkageService: {
    cleanup: vi.fn().mockResolvedValue({ deleted: [], failed: [] }),
    deleteByController: vi.fn().mockResolvedValue(0),
  },
}));

import { controllerService } from '../services/controller.js';
import { workflowConcurrencyScheduler } from './workflow/workflow-concurrency-scheduler.js';
import { runWithWorkspace } from './workspace-context.js';
import { Controller } from '../models/controller.js';
import { ControllerKey } from '../models/controller-key.js';
import { McpServer } from '../models/mcp-server.js';
import { CustomMcpServer } from '../models/custom-mcp-server.js';
import { evictKeyById } from '../services/key-cache.js';
import { commandService } from './command.js';
import { configuredWorkflowService } from './workflow/configured.js';
import { cloudHostIssuesLinkageService } from './cloud-host-issues-linkage.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ControllerService', () => {
  describe('findAllByUser', () => {
    it('should return all controllers for a user', async () => {
      const mockControllers = [
        {
          _id: { toString: () => 'ctrl1' },
          name: 'My Machine',
          hostname: 'dev-machine',
          type: 'local',
          status: 'online',
          keyId: { toString: () => 'key1' },
          version: '1.0.0',
          ptyAvailable: true,
          lastHeartbeatAt: new Date(),
          createdAt: new Date('2024-01-01'),
          updatedAt: new Date('2024-01-01'),
        },
      ];

      vi.mocked(Controller.find).mockReturnValue({
        sort: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue(mockControllers),
      } as never);

      const result = await controllerService.findAllByUser('user1');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('My Machine');
      expect(result[0].ptyAvailable).toBe(true);
    });

    it('ptyFeatures 读侧映射真实能力位并归一缺省/非法值为 false', async () => {
      vi.mocked(Controller.find).mockReturnValue({
        sort: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([
          {
            _id: { toString: () => 'ctrl1' }, name: 'Modern', hostname: 'm', type: 'local', status: 'online',
            keyId: { toString: () => 'key1' }, version: '2.32.0', ptyAvailable: true,
            ptyFeatures: { tuiAttach: true, ptyCliHook: true },
            createdAt: new Date('2024-01-01'), updatedAt: new Date('2024-01-01'),
          },
          {
            _id: { toString: () => 'ctrl2' }, name: 'Legacy', hostname: 'l', type: 'local', status: 'online',
            keyId: { toString: () => 'key2' }, version: '2.0.0', ptyAvailable: true,
            createdAt: new Date('2024-01-01'), updatedAt: new Date('2024-01-01'),
          },
        ]),
      } as never);
      const result = await controllerService.findAllByUser('user1');
      expect(result[0].ptyFeatures).toEqual({ tuiAttach: true, ptyCliHook: true });
      expect(result[1].ptyFeatures).toEqual({ tuiAttach: false, ptyCliHook: false });
    });

    it('存量文档缺 ptyAvailable 时归一为 false（非空 GraphQL 字段防崩）', async () => {
      vi.mocked(Controller.find).mockReturnValue({
        sort: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([
          {
            _id: { toString: () => 'ctrl1' },
            name: 'Legacy',
            hostname: 'legacy-host',
            type: 'local',
            status: 'online',
            keyId: { toString: () => 'key1' },
            version: '1.0.0',
            createdAt: new Date('2024-01-01'),
            updatedAt: new Date('2024-01-01'),
          },
        ]),
      } as never);

      const result = await controllerService.findAllByUser('user1');
      expect(result[0].ptyAvailable).toBe(false);
    });
  });

  describe('rename', () => {
    it('should rename a controller', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: { toString: () => 'ctrl1' },
          type: 'local',
        }),
      } as never);
      vi.mocked(Controller.findOneAndUpdate).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: { toString: () => 'ctrl1' },
          name: 'New Name',
          hostname: 'dev-machine',
          type: 'local',
          status: 'online',
          keyId: { toString: () => 'key1' },
          version: '1.0.0',
          lastHeartbeatAt: null,
          createdAt: new Date('2024-01-01'),
          updatedAt: new Date('2024-01-01'),
        }),
      } as never);

      const result = await controllerService.rename('ctrl1', 'user1', 'New Name');

      expect(result).toBeDefined();
      expect(result?.name).toBe('New Name');
    });

    it('should return null when controller not found', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      const result = await controllerService.rename('ctrl1', 'user1', 'New Name');

      expect(result).toBeNull();
      expect(Controller.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('T-CCOP1: rejects renaming a cloud controller without any write', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: { toString: () => 'ctrl-cloud' },
          type: 'cloud',
        }),
      } as never);

      await expect(
        controllerService.rename('ctrl-cloud', 'user1', 'New Name'),
      ).rejects.toThrow('cloud controller cannot be renamed');
      expect(Controller.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('unbind', () => {
    it('should delete key and controller, send shutdown, and evict cache', async () => {
      vi.mocked(Controller.findOne).mockResolvedValue({
        keyId: { toString: () => 'key1' },
      } as never);
      vi.mocked(commandService.sendShutdown).mockResolvedValue();
      vi.mocked(evictKeyById).mockResolvedValue(true);
      vi.mocked(ControllerKey.deleteOne).mockResolvedValue({} as never);
      vi.mocked(Controller.deleteOne).mockResolvedValue({} as never);

      const result = await controllerService.unbind('ctrl1', 'user1');

      expect(result).toBe(true);
      expect(commandService.sendShutdown).toHaveBeenCalledWith('key1');
      expect(evictKeyById).toHaveBeenCalledWith('key1');
      expect(ControllerKey.deleteOne).toHaveBeenCalledWith({ _id: 'key1' });
      expect(Controller.deleteOne).toHaveBeenCalledWith({ _id: 'ctrl1' });
    });

    it('should return false when controller not found', async () => {
      vi.mocked(Controller.findOne).mockResolvedValue(null as never);

      const result = await controllerService.unbind('ctrl1', 'user1');

      expect(result).toBe(false);
    });

    it('T-CCOP2: rejects unbinding a cloud controller before any side effect', async () => {
      vi.mocked(Controller.findOne).mockResolvedValue({
        keyId: { toString: () => 'key-cloud' },
        type: 'cloud',
      } as never);

      await expect(
        controllerService.unbind('ctrl-cloud', 'user1'),
      ).rejects.toThrow('cloud controller cannot be unbound');

      expect(commandService.sendShutdown).not.toHaveBeenCalled();
      expect(evictKeyById).not.toHaveBeenCalled();
      expect(ControllerKey.deleteOne).not.toHaveBeenCalled();
      expect(Controller.deleteOne).not.toHaveBeenCalled();
    });

    it('T-LRW3: 本地控制器解绑级联清理 REPO 工作流与 Issues 联动（best-effort）', async () => {
      vi.mocked(Controller.findOne).mockResolvedValue({
        keyId: { toString: () => 'key-local' },
        type: 'local',
      } as never);
      vi.mocked(commandService.sendShutdown).mockResolvedValue();
      vi.mocked(evictKeyById).mockResolvedValue(true);
      vi.mocked(ControllerKey.deleteOne).mockResolvedValue({} as never);
      vi.mocked(Controller.deleteOne).mockResolvedValue({} as never);

      await expect(controllerService.unbind('ctrl-local', 'user1')).resolves.toBe(true);

      expect(configuredWorkflowService.deleteRepoScopedByController).toHaveBeenCalledWith(
        'ctrl-local',
      );
      expect(cloudHostIssuesLinkageService.cleanup).toHaveBeenCalledWith('user1', 'ctrl-local');
      expect(cloudHostIssuesLinkageService.deleteByController).toHaveBeenCalledWith('ctrl-local');
      expect(Controller.deleteOne).toHaveBeenCalledWith({ _id: 'ctrl-local' });
    });

    it('T-LRW3b: 级联清理失败不阻断解绑', async () => {
      vi.mocked(Controller.findOne).mockResolvedValue({
        keyId: { toString: () => 'key-local' },
        type: 'local',
      } as never);
      vi.mocked(configuredWorkflowService.deleteRepoScopedByController).mockRejectedValueOnce(
        new Error('boom'),
      );
      vi.mocked(cloudHostIssuesLinkageService.cleanup).mockRejectedValueOnce(new Error('boom'));
      vi.mocked(cloudHostIssuesLinkageService.deleteByController).mockRejectedValueOnce(
        new Error('boom'),
      );
      vi.mocked(commandService.sendShutdown).mockResolvedValue();
      vi.mocked(evictKeyById).mockResolvedValue(true);
      vi.mocked(ControllerKey.deleteOne).mockResolvedValue({} as never);
      vi.mocked(Controller.deleteOne).mockResolvedValue({} as never);

      await expect(controllerService.unbind('ctrl-local', 'user1')).resolves.toBe(true);
      expect(Controller.deleteOne).toHaveBeenCalledWith({ _id: 'ctrl-local' });
    });
  });

  describe('setWorktreeDir', () => {
    it('should set worktreeDir and return controller', async () => {
      vi.mocked(Controller.findOneAndUpdate).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: { toString: () => 'ctrl1' },
          name: 'My Machine',
          hostname: 'dev-machine',
          type: 'local',
          status: 'online',
          keyId: { toString: () => 'key1' },
          worktreeDir: '/custom/worktrees',
          version: '1.0.0',
          lastHeartbeatAt: null,
          createdAt: new Date('2024-01-01'),
          updatedAt: new Date('2024-01-01'),
        }),
      } as never);

      const result = await controllerService.setWorktreeDir('ctrl1', 'user1', '/custom/worktrees');

      expect(result).toBeDefined();
      expect(result?.worktreeDir).toBe('/custom/worktrees');
      expect(Controller.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: 'ctrl1', userId: 'user1' },
        { worktreeDir: '/custom/worktrees' },
        { returnDocument: 'after' },
      );
    });

    it('should return null when controller not found', async () => {
      vi.mocked(Controller.findOneAndUpdate).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      const result = await controllerService.setWorktreeDir('ctrl1', 'user1', '/custom/worktrees');
      expect(result).toBeNull();
    });
  });

  describe('setDefaultMcp', () => {
    const controllerDoc = () => {
      const state: { defaultMcp?: Record<string, unknown> } = {};
      const doc = {
        set: vi.fn((key: string, value: Record<string, unknown>) => {
          if (key === 'defaultMcp') state.defaultMcp = value;
        }),
        save: vi.fn().mockResolvedValue(undefined),
        toObject: vi.fn(() => ({
          _id: { toString: () => 'ctrl1' },
          name: 'My Machine',
          hostname: 'dev-machine',
          type: 'local',
          status: 'online',
          keyId: { toString: () => 'key1' },
          version: '1.0.0',
          lastHeartbeatAt: null,
          createdAt: new Date('2024-01-01'),
          updatedAt: new Date('2024-01-01'),
          defaultMcp: state.defaultMcp,
        })),
      };
      return doc;
    };

    it('returns null when controller does not belong to the user', async () => {
      vi.mocked(Controller.findOne).mockResolvedValue(null as never);
      await expect(
        controllerService.setDefaultMcp('user1', 'ctrl1', { useAllEnabled: true }),
      ).resolves.toBeNull();
    });

    it('normalizes serverIds to empty when useAllEnabled=true', async () => {
      const doc = controllerDoc();
      vi.mocked(Controller.findOne).mockResolvedValue(doc as never);

      const result = await controllerService.setDefaultMcp('user1', 'ctrl1', {
        useAllEnabled: true,
        serverIds: ['507f1f77bcf86cd799439021'],
      });

      expect(doc.set).toHaveBeenCalledWith('defaultMcp', {
        useAllEnabled: true,
        serverIds: [],
        customMcpServerIds: [],
      });
      expect(McpServer.countDocuments).not.toHaveBeenCalled();
      expect(result?.defaultMcp).toEqual({
        useAllEnabled: true,
        serverIds: [],
        customMcpServerIds: [],
      });
    });

    it('dedupes and validates serverIds when useAllEnabled=false', async () => {
      const doc = controllerDoc();
      vi.mocked(Controller.findOne).mockResolvedValue(doc as never);
      vi.mocked(McpServer.countDocuments).mockResolvedValue(1 as never);
      const id = '507f1f77bcf86cd799439021';

      await controllerService.setDefaultMcp('user1', 'ctrl1', {
        useAllEnabled: false,
        serverIds: [id, id],
      });

      expect(McpServer.countDocuments).toHaveBeenCalledWith({
        _id: { $in: [id] },
        userId: 'user1',
        enabled: true,
        name: {
          $nin: [
            'agent-cloud-host-tools',
            'agent-session-preview-tools',
            'agent-valut-tools',
            'agent-custom-tools',
            'agent-knowledge-base-tools',
            'agent-gateway-tools',
            'agent-workgroup-tools',
            'agent-workgroup-member-tools',
            'agent-workgroup-orchestrator-tools',
          ],
        },
      });
      expect(doc.set).toHaveBeenCalledWith('defaultMcp', {
        useAllEnabled: false,
        serverIds: [id],
        customMcpServerIds: [],
      });
    });

    it('throws MCP_SERVER_NOT_FOUND for disabled or unknown servers', async () => {
      const doc = controllerDoc();
      vi.mocked(Controller.findOne).mockResolvedValue(doc as never);
      vi.mocked(McpServer.countDocuments).mockResolvedValue(0 as never);

      await expect(
        controllerService.setDefaultMcp('user1', 'ctrl1', {
          useAllEnabled: false,
          serverIds: ['507f1f77bcf86cd799439021'],
        }),
      ).rejects.toThrow('MCP_SERVER_NOT_FOUND');
      expect(doc.save).not.toHaveBeenCalled();
    });

    it('C-11: platform cloud tools server returns MCP_SERVER_NOT_SELECTABLE', async () => {
      const doc = controllerDoc();
      vi.mocked(Controller.findOne).mockResolvedValue(doc as never);
      vi.mocked(McpServer.countDocuments).mockResolvedValue(0 as never);
      vi.mocked(McpServer.exists).mockResolvedValue({ _id: 'platform' } as never);

      await expect(
        controllerService.setDefaultMcp('user1', 'ctrl1', {
          useAllEnabled: false,
          serverIds: ['507f1f77bcf86cd799439021'],
        }),
      ).rejects.toThrow('MCP_SERVER_NOT_SELECTABLE');
      expect(doc.save).not.toHaveBeenCalled();
    });

    it('rejects malformed ids without querying the database', async () => {
      const doc = controllerDoc();
      vi.mocked(Controller.findOne).mockResolvedValue(doc as never);

      await expect(
        controllerService.setDefaultMcp('user1', 'ctrl1', {
          useAllEnabled: false,
          serverIds: ['not-an-object-id'],
        }),
      ).rejects.toThrow('MCP_SERVER_NOT_FOUND');
    });

    it('accepts an explicit empty array (= inject nothing)', async () => {
      const doc = controllerDoc();
      vi.mocked(Controller.findOne).mockResolvedValue(doc as never);

      await controllerService.setDefaultMcp('user1', 'ctrl1', {
        useAllEnabled: false,
        serverIds: [],
      });

      expect(doc.set).toHaveBeenCalledWith('defaultMcp', {
        useAllEnabled: false,
        serverIds: [],
        customMcpServerIds: [],
      });
    });

    // #669 回归：自定义 MCP 此前不在控制器默认 MCP 候选内。
    it('#669: 校验并持久化 customMcpServerIds，且与 useAllEnabled 独立', async () => {
      const doc = controllerDoc();
      vi.mocked(Controller.findOne).mockResolvedValue(doc as never);
      const customId = '64b0000000000000000000c1';
      vi.mocked(CustomMcpServer.find).mockReturnValue({
        select: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([{ _id: customId }]),
      } as never);

      const result = await controllerService.setDefaultMcp('user1', 'ctrl1', {
        useAllEnabled: true,
        customMcpServerIds: [customId, customId],
      });

      expect(CustomMcpServer.find).toHaveBeenCalledWith({ _id: { $in: [customId] } });
      expect(doc.set).toHaveBeenCalledWith('defaultMcp', {
        useAllEnabled: true,
        serverIds: [],
        customMcpServerIds: [customId],
      });
      expect(result?.defaultMcp).toEqual({
        useAllEnabled: true,
        serverIds: [],
        customMcpServerIds: [customId],
      });
    });

    it('#669: 不存在/不可见的自定义 MCP 返回 CUSTOM_MCP_SERVER_NOT_FOUND 且不写库', async () => {
      const doc = controllerDoc();
      vi.mocked(Controller.findOne).mockResolvedValue(doc as never);
      vi.mocked(CustomMcpServer.find).mockReturnValue({
        select: vi.fn().mockReturnThis(),
        lean: vi.fn().mockResolvedValue([]),
      } as never);

      await expect(
        controllerService.setDefaultMcp('user1', 'ctrl1', {
          useAllEnabled: false,
          serverIds: [],
          customMcpServerIds: ['64b0000000000000000000c1'],
        }),
      ).rejects.toThrow('CUSTOM_MCP_SERVER_NOT_FOUND');
      expect(doc.save).not.toHaveBeenCalled();
    });

    it('#669: 非法自定义 MCP id 直接拒绝（不查询）', async () => {
      const doc = controllerDoc();
      vi.mocked(Controller.findOne).mockResolvedValue(doc as never);

      await expect(
        controllerService.setDefaultMcp('user1', 'ctrl1', {
          useAllEnabled: false,
          serverIds: [],
          customMcpServerIds: ['not-an-object-id'],
        }),
      ).rejects.toThrow('CUSTOM_MCP_SERVER_NOT_FOUND');
      expect(CustomMcpServer.find).not.toHaveBeenCalled();
    });

    it('#669: 未传 customMcpServerIds 时保留控制器既有配置（旧客户端兼容）', async () => {
      const doc = controllerDoc();
      const existingCustomId = '64b0000000000000000000c2';
      (doc as unknown as { defaultMcp?: unknown }).defaultMcp = {
        useAllEnabled: false,
        serverIds: [],
        customMcpServerIds: [existingCustomId],
      };
      vi.mocked(Controller.findOne).mockResolvedValue(doc as never);

      await controllerService.setDefaultMcp('user1', 'ctrl1', {
        useAllEnabled: false,
        serverIds: [],
      });

      expect(doc.set).toHaveBeenCalledWith('defaultMcp', {
        useAllEnabled: false,
        serverIds: [],
        customMcpServerIds: [existingCustomId],
      });
    });
  });
});


describe('ControllerService.setMaxConcurrentWorkflows (T-WCQ-CTRL)', () => {
  const controllerId = '507f1f77bcf86cd799439011';

  function makeDoc(existing: unknown = 2) {
    const state: { maxConcurrentWorkflows?: number } = { maxConcurrentWorkflows: existing as number };
    const doc = {
      set: vi.fn((key: string, value: unknown) => {
        if (key === 'maxConcurrentWorkflows') state.maxConcurrentWorkflows = value as number;
      }),
      save: vi.fn().mockResolvedValue(undefined),
      toObject: vi.fn(() => ({
        _id: { toString: () => controllerId },
        name: 'My Machine',
        hostname: 'dev-machine',
        type: 'local',
        status: 'online',
        keyId: { toString: () => 'key1' },
        version: '1.0.0',
        maxConcurrentWorkflows: state.maxConcurrentWorkflows,
        lastHeartbeatAt: null,
        createdAt: new Date('2024-01-01'),
        updatedAt: new Date('2024-01-01'),
      })),
    };
    return doc;
  }

  it('rejects invalid values before any DB access with exact message', async () => {
    for (const invalid of [0, -1, 101, 1.5, Number.NaN]) {
      await expect(
        controllerService.setMaxConcurrentWorkflows('user1', controllerId, invalid),
      ).rejects.toThrow('maxConcurrentWorkflows must be an integer between 1 and 100');
    }
    expect(Controller.findOne).not.toHaveBeenCalled();
  });

  it('rejects read-only workspace before DB access with zero side effects', async () => {
    const readonly = {
      id: 'ws-global',
      tenantId: 'tenant-1',
      type: 'global' as const,
      role: 'developer' as const,
      readOnly: true,
      globalWorkspaceId: 'ws-global',
    };
    await expect(
      runWithWorkspace(readonly, () =>
        controllerService.setMaxConcurrentWorkflows('user1', controllerId, 3),
      ),
    ).rejects.toThrow('global workspace is read-only');
    expect(Controller.findOne).not.toHaveBeenCalled();
  });

  it('returns null when controller not found or invisible', async () => {
    vi.mocked(Controller.findOne).mockResolvedValue(null as never);
    await expect(
      controllerService.setMaxConcurrentWorkflows('user1', controllerId, 3),
    ).resolves.toBeNull();
    await expect(
      controllerService.setMaxConcurrentWorkflows('user1', 'not-an-object-id', 3),
    ).resolves.toBeNull();
  });

  it('saves valid value, maps normalized field and wakes scheduler', async () => {
    const doc = makeDoc(2);
    const wake = vi.spyOn(workflowConcurrencyScheduler, 'wake').mockImplementation(() => undefined);
    vi.mocked(Controller.findOne).mockResolvedValue(doc as never);
    const result = await controllerService.setMaxConcurrentWorkflows('user1', controllerId, 100);
    expect(doc.set).toHaveBeenCalledWith('maxConcurrentWorkflows', 100);
    expect(doc.save).toHaveBeenCalledTimes(1);
    expect(result?.maxConcurrentWorkflows).toBe(100);
    expect(wake).toHaveBeenCalledWith(controllerId);
    wake.mockRestore();
  });

  it('normalizes missing/legacy invalid value to 2 in mapController', async () => {
    vi.mocked(Controller.find).mockReturnValue({
      sort: vi.fn().mockReturnThis(),
      lean: vi.fn().mockResolvedValue([
        {
          _id: { toString: () => 'ctrl-legacy' },
          name: 'Legacy',
          hostname: 'legacy-host',
          type: 'local',
          status: 'online',
          keyId: { toString: () => 'key1' },
          version: '1.0.0',
          maxConcurrentWorkflows: 999,
          createdAt: new Date('2024-01-01'),
          updatedAt: new Date('2024-01-01'),
        },
      ]),
    } as never);
    const mapped = await controllerService.findAllByUser('user1');
    expect(mapped[0]?.maxConcurrentWorkflows).toBe(2);
  });
});
