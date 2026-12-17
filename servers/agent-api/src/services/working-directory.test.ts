import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));

vi.mock('../models/working-directory.js', () => ({
  WorkingDirectory: {
    find: vi.fn(),
    findOne: vi.fn(),
    findOneAndUpdate: vi.fn(),
    findById: vi.fn(),
    findByIdAndUpdate: vi.fn(),
    findOneAndDelete: vi.fn(),
    countDocuments: vi.fn(),
    deleteMany: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock('../models/controller.js', () => ({
  Controller: {
    find: vi.fn(),
    findOne: vi.fn(),
  },
}));

vi.mock('./session.js', () => ({
  sessionService: {
    archiveByWorkingDirectory: vi.fn(),
  },
}));

vi.mock('./controller.js', () => ({
  controllerService: {
    findAllByUser: vi.fn(),
  },
}));

import { runWithWorkspace } from './workspace-context.js';
import { workingDirectoryService } from './working-directory.js';
import { sessionService } from './session.js';
import { controllerService } from './controller.js';
import { WorkingDirectory } from '../models/working-directory.js';
import { Controller } from '../models/controller.js';
import { getRedisClient } from '../middleware/redis.js';

describe('WorkingDirectoryService', () => {
  let mockRedisClient: {
    publish: ReturnType<typeof vi.fn>;
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    del: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();

    mockRedisClient = {
      publish: vi.fn().mockResolvedValue(1),
      get: vi.fn().mockResolvedValue(null),
      set: vi.fn().mockResolvedValue('OK'),
      del: vi.fn().mockResolvedValue(1),
    };
    vi.mocked(getRedisClient).mockReturnValue(mockRedisClient as never);
  });

  describe('setDefaultBranch', () => {
    it('should update defaultBranch and return workspace', async () => {
      const mockSave = vi.fn().mockResolvedValue(undefined);
      const mockWorkspace = {
        _id: 'ws-1',
        userId: 'user-1',
        controllerId: 'ctrl-1',
        name: 'Project',
        path: '/home/project',
        isEnabled: true,
        defaultBranch: null,
        createdAt: new Date('2026-01-01'),
        updatedAt: new Date('2026-01-01'),
        save: mockSave,
        toObject: vi.fn().mockReturnThis(),
      };
      vi.mocked(WorkingDirectory.findOne).mockResolvedValue(mockWorkspace as never);

      const result = await workingDirectoryService.setDefaultBranch('ws-1', 'user-1', 'main');

      expect(mockSave).toHaveBeenCalled();
      expect(mockWorkspace.defaultBranch).toBe('main');
      expect(result.defaultBranch).toBe('main');
    });

    it('should throw when workspace not found', async () => {
      vi.mocked(WorkingDirectory.findOne).mockResolvedValue(null);

      await expect(
        workingDirectoryService.setDefaultBranch('ws-1', 'user-1', 'main'),
      ).rejects.toThrow('Working directory not found');
    });
  });

  describe('detectGitRepo', () => {
    it('should detect git repo via redis pub/sub', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          userId: 'user-1',
          status: 'online',
        }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ws-1',
          userId: 'user-1',
          controllerId: 'ctrl-1',
          path: '/home/project',
        }),
      } as never);

      const gitResult = {
        isGitRepo: true,
        currentBranch: 'main',
        branches: ['main', 'develop'],
        defaultBranch: 'main',
      };

      // First get returns null (cache miss), then returns result
      mockRedisClient.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(JSON.stringify(gitResult));

      const result = await workingDirectoryService.detectGitRepo('ctrl-1', 'ws-1', 'user-1');

      expect(mockRedisClient.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"git:check"'),
      );
      expect(result).toEqual(gitResult);
    });

    it('should return cached result if available', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'online',
        }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ws-1',
          path: '/home/project',
        }),
      } as never);

      const cachedResult = {
        isGitRepo: true,
        currentBranch: 'main',
        branches: ['main'],
        defaultBranch: 'main',
      };
      mockRedisClient.get.mockResolvedValueOnce(JSON.stringify(cachedResult));

      const result = await workingDirectoryService.detectGitRepo('ctrl-1', 'ws-1', 'user-1');

      expect(mockRedisClient.publish).not.toHaveBeenCalled();
      expect(result).toEqual(cachedResult);
    });

    it('should throw when controller offline', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'offline',
        }),
      } as never);

      await expect(
        workingDirectoryService.detectGitRepo('ctrl-1', 'ws-1', 'user-1'),
      ).rejects.toThrow('Controller is offline');
    });

    it('should throw when controller not found in detectGitRepo', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(
        workingDirectoryService.detectGitRepo('ctrl-1', 'ws-1', 'user-1'),
      ).rejects.toThrow('Controller not found');
    });

    it('should throw when workspace not found in detectGitRepo', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'online',
        }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(
        workingDirectoryService.detectGitRepo('ctrl-1', 'ws-1', 'user-1'),
      ).rejects.toThrow('Working directory not found');
    });

    it('should throw timeout when no result after polling', async () => {
      vi.useFakeTimers();

      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'online',
        }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ws-1',
          path: '/home/project',
        }),
      } as never);
      mockRedisClient.get.mockResolvedValue(null);

      const promise = workingDirectoryService.detectGitRepo('ctrl-1', 'ws-1', 'user-1');
      promise.catch(() => {});

      await vi.advanceTimersByTimeAsync(30000);

      await expect(promise).rejects.toThrow('Git detection timeout');

      vi.useRealTimers();
    });
  });

  describe('initGitRepo', () => {
    it('should init git repo via redis pub/sub', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'online',
        }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ws-1',
          path: '/home/project',
        }),
      } as never);

      // First get returns null (waiting), then returns success
      mockRedisClient.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(JSON.stringify({ success: true }));

      const result = await workingDirectoryService.initGitRepo('ctrl-1', 'ws-1', 'user-1');

      expect(mockRedisClient.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"git:init"'),
      );
      expect(result).toBe(true);
    });

    it('should invalidate branches cache after successful init', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'online',
        }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ws-1',
          path: '/home/project',
        }),
      } as never);

      mockRedisClient.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(JSON.stringify({ success: true }));

      await workingDirectoryService.initGitRepo('ctrl-1', 'ws-1', 'user-1');

      expect(mockRedisClient.del).toHaveBeenCalledWith(
        expect.stringContaining('git:branches:'),
      );
    });

    it('should throw when init fails', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'online',
        }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ws-1',
          path: '/home/project',
        }),
      } as never);

      mockRedisClient.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(JSON.stringify({ success: false, error: 'permission denied' }));

      await expect(
        workingDirectoryService.initGitRepo('ctrl-1', 'ws-1', 'user-1'),
      ).rejects.toThrow('permission denied');
    });

    it('should throw when controller not found in initGitRepo', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(
        workingDirectoryService.initGitRepo('ctrl-1', 'ws-1', 'user-1'),
      ).rejects.toThrow('Controller not found');
    });

    it('should throw when controller offline in initGitRepo', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'offline',
        }),
      } as never);

      await expect(
        workingDirectoryService.initGitRepo('ctrl-1', 'ws-1', 'user-1'),
      ).rejects.toThrow('Controller is offline');
    });

    it('should throw when workspace not found in initGitRepo', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'online',
        }),
      } as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(
        workingDirectoryService.initGitRepo('ctrl-1', 'ws-1', 'user-1'),
      ).rejects.toThrow('Working directory not found');
    });
  });

  describe('createFolder', () => {
    it('should create folder via redis pub/sub', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'online',
        }),
      } as never);

      mockRedisClient.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(JSON.stringify({ success: true, name: 'new-folder', path: '/home/user/new-folder' }));

      const result = await workingDirectoryService.createFolder('ctrl-1', 'user-1', '/home/user', 'new-folder');

      expect(mockRedisClient.publish).toHaveBeenCalledWith(
        'session:command',
        expect.stringContaining('"type":"fs:mkdir"'),
      );
      expect(result.name).toBe('new-folder');
      expect(result.path).toBe('/home/user/new-folder');
    });

    it('should throw when controller not found', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(
        workingDirectoryService.createFolder('ctrl-1', 'user-1', '/home/user', 'new-folder'),
      ).rejects.toThrow('Controller not found');
    });

    it('should throw when controller offline', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'offline',
        }),
      } as never);

      await expect(
        workingDirectoryService.createFolder('ctrl-1', 'user-1', '/home/user', 'new-folder'),
      ).rejects.toThrow('Controller is offline');
    });

    it('should throw on mkdir failure', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: 'ctrl-1',
          status: 'online',
        }),
      } as never);

      mockRedisClient.get
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(JSON.stringify({ success: false, error: 'permission denied' }));

      await expect(
        workingDirectoryService.createFolder('ctrl-1', 'user-1', '/home/user', 'new-folder'),
      ).rejects.toThrow('permission denied');
    });
  });

  describe('删除/清空工作区连带归档（T-WSARC4）', () => {
    const workspaceDoc = {
      _id: 'ws-1',
      userId: 'user-1',
      controllerId: 'ctrl-1',
      name: 'project',
      path: '/home/user/project',
    };

    it('delete：先连带归档再删除工作区行（顺序断言）', async () => {
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(workspaceDoc),
      } as never);
      vi.mocked(sessionService.archiveByWorkingDirectory).mockResolvedValue(2 as never);
      vi.mocked(WorkingDirectory.findOneAndDelete).mockResolvedValue(workspaceDoc as never);

      await expect(workingDirectoryService.delete('ws-1', 'user-1')).resolves.toBe(true);

      expect(sessionService.archiveByWorkingDirectory).toHaveBeenCalledWith('user-1', workspaceDoc);
      expect(WorkingDirectory.findOneAndDelete).toHaveBeenCalledWith({
        _id: 'ws-1',
        userId: 'user-1',
      });
      expect(
        vi.mocked(sessionService.archiveByWorkingDirectory).mock.invocationCallOrder[0],
      ).toBeLessThan(
        vi.mocked(WorkingDirectory.findOneAndDelete).mock.invocationCallOrder[0],
      );
    });

    it('delete：归档失败抛错中止删除（工作区行保留）', async () => {
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(workspaceDoc),
      } as never);
      vi.mocked(sessionService.archiveByWorkingDirectory).mockRejectedValue(new Error('archive failed'));

      await expect(workingDirectoryService.delete('ws-1', 'user-1')).rejects.toThrow(
        'archive failed',
      );
      expect(WorkingDirectory.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('delete：工作区不存在返回 false 且不触发归档', async () => {
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(workingDirectoryService.delete('nope', 'user-1')).resolves.toBe(false);
      expect(sessionService.archiveByWorkingDirectory).not.toHaveBeenCalled();
      expect(WorkingDirectory.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('clear：逐个工作区连带归档，全部成功后才 deleteMany', async () => {
      const second = { ...workspaceDoc, _id: 'ws-2' };
      vi.mocked(WorkingDirectory.find).mockReturnValue({
        lean: vi.fn().mockResolvedValue([workspaceDoc, second]),
      } as never);
      vi.mocked(sessionService.archiveByWorkingDirectory).mockResolvedValue(1 as never);
      vi.mocked(WorkingDirectory.deleteMany).mockResolvedValue({ deletedCount: 2 } as never);

      await expect(workingDirectoryService.clear('ctrl-1', 'user-1')).resolves.toBe(true);

      expect(sessionService.archiveByWorkingDirectory).toHaveBeenCalledTimes(2);
      expect(sessionService.archiveByWorkingDirectory).toHaveBeenNthCalledWith(1, 'user-1', workspaceDoc);
      expect(sessionService.archiveByWorkingDirectory).toHaveBeenNthCalledWith(2, 'user-1', second);
      expect(WorkingDirectory.deleteMany).toHaveBeenCalledWith({
        controllerId: 'ctrl-1',
        userId: 'user-1',
      });
      expect(
        vi.mocked(sessionService.archiveByWorkingDirectory).mock.invocationCallOrder[1],
      ).toBeLessThan(vi.mocked(WorkingDirectory.deleteMany).mock.invocationCallOrder[0]);
    });

    it('clear：任一工作区归档失败即中止（deleteMany 不执行）', async () => {
      vi.mocked(WorkingDirectory.find).mockReturnValue({
        lean: vi
          .fn()
          .mockResolvedValue([workspaceDoc, { ...workspaceDoc, _id: 'ws-2' }]),
      } as never);
      vi.mocked(sessionService.archiveByWorkingDirectory)
        .mockResolvedValueOnce(1 as never)
        .mockRejectedValueOnce(new Error('archive failed'));

      await expect(workingDirectoryService.clear('ctrl-1', 'user-1')).rejects.toThrow(
        'archive failed',
      );
      expect(sessionService.archiveByWorkingDirectory).toHaveBeenCalledTimes(2);
      expect(WorkingDirectory.deleteMany).not.toHaveBeenCalled();
    });
  });

  describe('工作区成员共享项目工作区（T-CW-TEAM）', () => {
    const teamContext = {
      id: 'ws-team',
      tenantId: 'tenant-team',
      type: 'normal' as const,
      role: 'developer' as const,
      readOnly: false,
      globalWorkspaceId: 'ws-global',
    };

    it('findAllByUser：返回本工作区控制器下的全部项目工作区（不按创建者过滤）', async () => {
      vi.mocked(controllerService.findAllByUser).mockResolvedValue([
        { id: '507f1f77bcf86cd799439021', status: 'online' },
      ] as never);
      vi.mocked(WorkingDirectory.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([{ _id: 'ws-a', userId: 'user-a', controllerId: '507f1f77bcf86cd799439021', name: 'A 的目录', createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01') }]),
        }),
      } as never);

      const rows = await runWithWorkspace(teamContext, () =>
        workingDirectoryService.findAllByUser('user-b'),
      );

      expect(controllerService.findAllByUser).toHaveBeenCalledWith('user-b');
      expect(WorkingDirectory.find).toHaveBeenCalledWith({
        controllerId: { $in: [new mongoose.Types.ObjectId('507f1f77bcf86cd799439021')] },
      });
      expect(rows.map((row) => row.name)).toEqual(['A 的目录']);
    });

    it('findAllByUser：仅返回 online 控制器下的工作区（offline/registering/unbound 不返回）', async () => {
      vi.mocked(controllerService.findAllByUser).mockResolvedValue([
        { id: '507f1f77bcf86cd799439021', status: 'online' },
        { id: '507f1f77bcf86cd799439022', status: 'offline' },
        { id: '507f1f77bcf86cd799439023', status: 'registering' },
        { id: '507f1f77bcf86cd799439024', status: 'unbound' },
      ] as never);
      vi.mocked(WorkingDirectory.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([]),
        }),
      } as never);

      await runWithWorkspace(teamContext, () => workingDirectoryService.findAllByUser('user-b'));

      const filter = vi.mocked(WorkingDirectory.find).mock.calls[0][0] as unknown as {
        controllerId: { $in: unknown[] };
      };
      expect(filter.controllerId.$in.map((id) => String(id))).toEqual(['507f1f77bcf86cd799439021']);
    });

    it('findAllByUser：无可用控制器时短路返回空集', async () => {
      vi.mocked(controllerService.findAllByUser).mockResolvedValue([
        { id: '507f1f77bcf86cd799439022', status: 'offline' },
      ] as never);

      const rows = await runWithWorkspace(teamContext, () =>
        workingDirectoryService.findAllByUser('user-b'),
      );

      expect(rows).toEqual([]);
      expect(WorkingDirectory.find).not.toHaveBeenCalled();
    });

    it('findAllByController：控制器可见时不按 userId 过滤', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: '507f1f77bcf86cd799439021' }),
      } as never);
      vi.mocked(WorkingDirectory.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([{ _id: 'ws-a', userId: 'user-a', controllerId: '507f1f77bcf86cd799439021', name: 'A 的目录', createdAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01') }]),
        }),
      } as never);

      const rows = await runWithWorkspace(teamContext, () =>
        workingDirectoryService.findAllByController('507f1f77bcf86cd799439021', 'user-b'),
      );

      expect(Controller.findOne).toHaveBeenCalledWith({ _id: '507f1f77bcf86cd799439021' });
      expect(WorkingDirectory.find).toHaveBeenCalledWith({ controllerId: '507f1f77bcf86cd799439021' });
      expect(rows).toHaveLength(1);
    });

    it('findById：成员可读取他人创建的项目工作区', async () => {
      vi.mocked(WorkingDirectory.findById).mockReturnValue({
        lean: vi.fn().mockResolvedValue({
          _id: '507f1f77bcf86cd799439011',
          userId: 'user-a',
          controllerId: '507f1f77bcf86cd799439021',
          name: 'A 的目录',
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        }),
      } as never);
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: '507f1f77bcf86cd799439021' }),
      } as never);

      const row = await runWithWorkspace(teamContext, () =>
        workingDirectoryService.findById('507f1f77bcf86cd799439011', 'user-b'),
      );

      expect(row).toMatchObject({ name: 'A 的目录', userId: 'user-a' });
    });

    it('create：同一控制器下的数量/路径去重按控制器维度（团队成员共享）', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: '507f1f77bcf86cd799439021' }),
      } as never);
      vi.mocked(WorkingDirectory.countDocuments).mockResolvedValue(0 as never);
      vi.mocked(WorkingDirectory.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);
      vi.mocked(WorkingDirectory.create).mockImplementation((async () => ({
        toObject: () => ({
          _id: 'ws-new',
          userId: 'user-b',
          controllerId: '507f1f77bcf86cd799439021',
          name: 'shared',
          path: '/home/user/shared',
          isEnabled: true,
          createdAt: new Date('2026-01-01'),
          updatedAt: new Date('2026-01-01'),
        }),
      })) as never);

      await runWithWorkspace(teamContext, () =>
        workingDirectoryService.create('507f1f77bcf86cd799439021', 'user-b', '/home/user/shared'),
      );

      expect(WorkingDirectory.countDocuments).toHaveBeenCalledWith({ controllerId: '507f1f77bcf86cd799439021' });
      expect(WorkingDirectory.findOne).toHaveBeenCalledWith({
        controllerId: '507f1f77bcf86cd799439021',
        path: '/home/user/shared',
      });
    });
  });
});

describe('WorkingDirectoryService 只读/双写/旧集合回退（#482）', () => {
  const readOnlyContext = {
    id: 'ws-global',
    tenantId: 'tenant-1',
    type: 'global' as const,
    role: 'developer' as const,
    readOnly: true,
    globalWorkspaceId: 'ws-global',
  };

  let mockRedis: { publish: ReturnType<typeof vi.fn>; get: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    vi.clearAllMocks();
    mockRedis = { publish: vi.fn().mockResolvedValue(1), get: vi.fn().mockResolvedValue(null) };
    vi.mocked(getRedisClient).mockReturnValue(mockRedis as never);
  });

  it('全局只读工作区拦截所有写服务且零 DB/控制器副作用', async () => {
    const calls: Array<() => Promise<unknown>> = [
      () => workingDirectoryService.create('507f1f77bcf86cd799439021', 'user-1', '/home/x'),
      () => workingDirectoryService.toggle('507f1f77bcf86cd799439021', 'user-1'),
      () => workingDirectoryService.delete('507f1f77bcf86cd799439021', 'user-1'),
      () => workingDirectoryService.clear('507f1f77bcf86cd799439021', 'user-1'),
      () => workingDirectoryService.setDefaultBranch('507f1f77bcf86cd799439021', 'user-1', 'main'),
      () => workingDirectoryService.detectGitRepo('507f1f77bcf86cd799439021', '507f1f77bcf86cd799439022', 'user-1'),
      () => workingDirectoryService.initGitRepo('507f1f77bcf86cd799439021', '507f1f77bcf86cd799439022', 'user-1'),
      () => workingDirectoryService.createFolder('507f1f77bcf86cd799439021', 'user-1', '/home', 'x'),
    ];
    for (const call of calls) {
      await expect(runWithWorkspace(readOnlyContext, call)).rejects.toThrow('global workspace is read-only');
    }
    expect(WorkingDirectory.create).not.toHaveBeenCalled();
    expect(WorkingDirectory.findOneAndDelete).not.toHaveBeenCalled();
    expect(WorkingDirectory.deleteMany).not.toHaveBeenCalled();
    expect(mockRedis.publish).not.toHaveBeenCalled();
  });

  function withRawCollections(legacy: Record<string, unknown>, canonical: Record<string, unknown>) {
    const readyDesc = Object.getOwnPropertyDescriptor(mongoose.connection, 'readyState');
    const collectionSpy = vi.spyOn(mongoose.connection, 'collection').mockImplementation(((name: string) =>
      name === 'workingdirectories' ? canonical : legacy) as never);
    Object.defineProperty(mongoose.connection, 'readyState', { configurable: true, value: 1 });
    return () => {
      collectionSpy.mockRestore();
      if (readyDesc) Object.defineProperty(mongoose.connection, 'readyState', readyDesc);
      else delete (mongoose.connection as unknown as { readyState?: number }).readyState;
    };
  }

  it('create 双写新集合与旧集合 controllerworkspaces（同 _id）', async () => {
    vi.mocked(Controller.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: 'c', status: 'online' }) } as never);
    vi.mocked(WorkingDirectory.countDocuments).mockResolvedValue(0 as never);
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);
    const docId = new mongoose.Types.ObjectId();
    vi.mocked(WorkingDirectory.create).mockResolvedValue({
      toObject: () => ({
        _id: docId,
        userId: 'user-1',
        controllerId: '507f1f77bcf86cd799439021',
        name: 'x',
        path: '/home/x',
        isEnabled: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    } as never);
    const legacy = {
      find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
      findOne: vi.fn().mockResolvedValue(null),
      updateOne: vi.fn().mockResolvedValue({ upsertedCount: 1 }),
      deleteOne: vi.fn(),
      deleteMany: vi.fn(),
    };
    const canonical = { find: vi.fn(), findOne: vi.fn().mockResolvedValue(null), updateOne: vi.fn(), deleteOne: vi.fn(), deleteMany: vi.fn() };
    const restore = withRawCollections(legacy, canonical);
    try {
      const created = await workingDirectoryService.create('507f1f77bcf86cd799439021', 'user-1', '/home/x');
      expect(created.path).toBe('/home/x');
      expect(WorkingDirectory.create).toHaveBeenCalledWith(expect.objectContaining({ path: '/home/x' }));
      expect(legacy.updateOne).toHaveBeenCalledWith(
        { _id: docId },
        { $setOnInsert: expect.objectContaining({ path: '/home/x' }) },
        { upsert: true },
      );
    } finally {
      restore();
    }
  });

  it('create 旧集合已有同 controller+path 时回退判重并报 Workspace already exists 兼容语义', async () => {
    vi.mocked(Controller.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: 'c', status: 'online' }) } as never);
    vi.mocked(WorkingDirectory.countDocuments).mockResolvedValue(0 as never);
    vi.mocked(WorkingDirectory.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);
    const legacy = {
      find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([]) }),
      findOne: vi.fn().mockResolvedValue({ _id: new mongoose.Types.ObjectId(), path: '/home/x' }),
      updateOne: vi.fn(),
      deleteOne: vi.fn(),
      deleteMany: vi.fn(),
    };
    const canonical = { find: vi.fn(), findOne: vi.fn().mockResolvedValue(null), updateOne: vi.fn(), deleteOne: vi.fn(), deleteMany: vi.fn() };
    const restore = withRawCollections(legacy, canonical);
    try {
      await expect(
        workingDirectoryService.create('507f1f77bcf86cd799439021', 'user-1', '/home/x'),
      ).rejects.toThrow('Working directory already exists');
      expect(WorkingDirectory.create).not.toHaveBeenCalled();
    } finally {
      restore();
    }
  });

  it('clear 同时删除新旧集合且对双集合并集逐个归档', async () => {
    const oid = new mongoose.Types.ObjectId();
    const userId = '507f1f77bcf86cd799439031';
    const controllerId = '507f1f77bcf86cd799439021';
    vi.mocked(Controller.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: controllerId, status: 'online' }) } as never);
    vi.mocked(WorkingDirectory.find).mockReturnValue({
      lean: vi.fn().mockResolvedValue([{ _id: oid, controllerId, userId, path: '/a' }]),
    } as never);
    vi.mocked(WorkingDirectory.deleteMany).mockResolvedValue({ deletedCount: 1 } as never);
    const legacy = {
      find: vi.fn().mockReturnValue({ toArray: vi.fn().mockResolvedValue([{ _id: oid, path: '/a' }, { _id: new mongoose.Types.ObjectId(), path: '/b' }]) }),
      findOne: vi.fn(),
      updateOne: vi.fn(),
      deleteOne: vi.fn(),
      deleteMany: vi.fn().mockResolvedValue({ deletedCount: 2 }),
    };
    const canonical = { find: vi.fn(), findOne: vi.fn(), updateOne: vi.fn(), deleteOne: vi.fn(), deleteMany: vi.fn() };
    const restore = withRawCollections(legacy, canonical);
    try {
      await expect(workingDirectoryService.clear(controllerId, userId)).resolves.toBe(true);
      expect(sessionService.archiveByWorkingDirectory).toHaveBeenCalledTimes(2);
      expect(WorkingDirectory.deleteMany).toHaveBeenCalledWith({ controllerId, userId });
      expect(legacy.deleteMany).toHaveBeenCalled();
    } finally {
      restore();
    }
  });
});
