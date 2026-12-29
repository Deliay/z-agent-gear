import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../models/gateway.js', () => ({
  Gateway: {
    find: vi.fn(),
    findOne: vi.fn(),
    findOneAndDelete: vi.fn(),
    countDocuments: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock('../models/controller.js', () => ({
  Controller: {
    findOne: vi.fn(),
    collection: { findOne: vi.fn() },
  },
}));

vi.mock('../models/session.js', () => ({
  Session: {
    findOne: vi.fn(),
  },
}));

vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn(async () => 1),
}));

import { gatewayService } from './gateway.js';
import { Gateway } from '../models/gateway.js';
import { Controller } from '../models/controller.js';
import { Session } from '../models/session.js';
import { publish } from '../middleware/publish.js';
import { runWithWorkspace, type WorkspaceContext } from './workspace-context.js';
import { buildGatewayEndpoint } from './gateway-endpoint.js';
import { config } from '../config/index.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GatewayService', () => {
  describe('findAllByController', () => {
    it('should return gateways for a controller', async () => {
      const now = new Date();
      vi.mocked(Gateway.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([
            {
              _id: { toString: () => 'gw1' },
              controllerId: { toString: () => 'ctrl1' },
              name: 'my-service',
              port: 3000,
              status: 'active',
              createdAt: now,
            },
          ]),
        }),
      } as never);

      const result = await gatewayService.findAllByController('ctrl1', 'user1');

      expect(result.gateways).toHaveLength(1);
      expect(result.gateways[0].name).toBe('my-service');
      expect(result.gateways[0].port).toBe(3000);
      expect(result.gateways[0].endpoint).toBe(
        buildGatewayEndpoint(config.publicBaseUrl, 'ctrl1', 'my-service'),
      );
      expect(result.total).toBe(1);
      expect(result.limit).toBe(config.gatewayMaxPerController);
    });

    it('should return empty list when no gateways exist', async () => {
      vi.mocked(Gateway.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([]),
        }),
      } as never);

      const result = await gatewayService.findAllByController('ctrl1', 'user1');

      expect(result.gateways).toHaveLength(0);
      expect(result.total).toBe(0);
    });
  });

  describe('create', () => {
    it('should create a gateway and publish Redis command', async () => {
      const now = new Date();
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl1', status: 'online' }),
      } as never);
      vi.mocked(Gateway.countDocuments).mockResolvedValue(0);
      vi.mocked(Gateway.findOne).mockResolvedValue(null);
      vi.mocked(Gateway.create).mockResolvedValue({
        toObject: () => ({
          _id: { toString: () => 'gw1' },
          controllerId: { toString: () => 'ctrl1' },
          name: 'my-service',
          port: 3000,
          status: 'active',
          createdAt: now,
        }),
      } as never);

      const result = await gatewayService.create('ctrl1', 'user1', 'my-service', 3000, 5);

      expect(result.name).toBe('my-service');
      expect(result.port).toBe(3000);
      expect(result.status).toBe('active');
      expect(result.endpoint).toBe(
        buildGatewayEndpoint(config.publicBaseUrl, 'ctrl1', 'my-service'),
      );
      expect(vi.mocked(publish)).toHaveBeenCalledWith('port-forward:command', {
        type: 'tunnel:create',
        controllerId: 'ctrl1',
        port: 3000,
      });
    });

    it('should throw when controller not found', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      await expect(gatewayService.create('ctrl1', 'user1', 'svc', 3000, 5)).rejects.toThrow(
        'Controller not found',
      );
    });

    it('should throw when controller is not online', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl1', status: 'offline' }),
      } as never);

      await expect(gatewayService.create('ctrl1', 'user1', 'svc', 3000, 5)).rejects.toThrow(
        'Controller is not online',
      );
    });

    it('should throw when max gateways exceeded', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl1', status: 'online' }),
      } as never);
      vi.mocked(Gateway.countDocuments).mockResolvedValue(5);

      await expect(gatewayService.create('ctrl1', 'user1', 'svc', 3000, 5)).rejects.toThrow(
        'Maximum 5 gateways per controller',
      );
    });

    it('should throw when name already exists', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl1', status: 'online' }),
      } as never);
      vi.mocked(Gateway.countDocuments).mockResolvedValue(1);
      vi.mocked(Gateway.findOne).mockResolvedValue({ _id: 'gw1' } as never);

      await expect(gatewayService.create('ctrl1', 'user1', 'my-service', 3000, 5)).rejects.toThrow(
        'Gateway name already exists',
      );
    });

    it('should throw when name contains invalid characters', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl1', status: 'online' }),
      } as never);

      await expect(gatewayService.create('ctrl1', 'user1', 'my service!', 3000, 5)).rejects.toThrow(
        'Name can only contain letters, numbers, hyphens, and underscores',
      );
    });

    it('should throw when name is too long', async () => {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl1', status: 'online' }),
      } as never);

      await expect(gatewayService.create('ctrl1', 'user1', 'a'.repeat(51), 3000, 5)).rejects.toThrow(
        'Name length must be 1-50 characters',
      );
    });
  });

  describe('delete', () => {
    it('should delete a gateway by name and publish Redis command', async () => {
      vi.mocked(Gateway.findOneAndDelete).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ port: 3000 }),
      } as never);

      const result = await gatewayService.delete('ctrl1', 'user1', 'my-service');

      expect(result).toBe(true);
      expect(vi.mocked(publish)).toHaveBeenCalledWith('port-forward:command', {
        type: 'tunnel:close',
        controllerId: 'ctrl1',
        port: 3000,
      });
    });

    it('should return false when gateway not found', async () => {
      vi.mocked(Gateway.findOneAndDelete).mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      } as never);

      const result = await gatewayService.delete('ctrl1', 'user1', 'nonexistent');

      expect(result).toBe(false);
    });
  });

  describe('endpoint 派生（T-GWS / T-GMCP-REPRO-1）', () => {
    function mockCreateDeps() {
      const now = new Date();
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ _id: 'ctrl1', status: 'online' }),
      } as never);
      vi.mocked(Gateway.countDocuments).mockResolvedValue(0);
      vi.mocked(Gateway.findOne).mockResolvedValue(null);
      vi.mocked(Gateway.create).mockResolvedValue({
        toObject: () => ({
          _id: { toString: () => 'gw1' },
          controllerId: { toString: () => 'ctrl1' },
          name: 'my-service',
          port: 3000,
          status: 'active',
          createdAt: now,
        }),
      } as never);
    }

    it('T-GWS1/T-GMCP-REPRO-1: create 返回具体 endpoint（默认 PUBLIC_BASE_URL）', async () => {
      mockCreateDeps();

      const result = await gatewayService.create('ctrl1', 'user1', 'my-service', 3000, 5);

      expect(result.endpoint).toBe('http://localhost:10001/api/gateway/ctrl1/my-service/');
    });

    it('T-GWS2: create 的 endpoint 与纯函数 helper 逐字一致', async () => {
      mockCreateDeps();

      const result = await gatewayService.create('ctrl1', 'user1', 'my-service', 3000, 5);

      expect(result.endpoint).toBe(
        buildGatewayEndpoint(config.publicBaseUrl, 'ctrl1', 'my-service'),
      );
    });

    it('T-GWS3: findAllByController 每条均带 endpoint 且与 helper 一致；既有字段不变', async () => {
      const now = new Date();
      vi.mocked(Gateway.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([
            {
              _id: { toString: () => 'gw1' },
              controllerId: { toString: () => 'ctrl1' },
              name: 'a-svc',
              port: 3000,
              status: 'active',
              createdAt: now,
            },
            {
              _id: { toString: () => 'gw2' },
              controllerId: { toString: () => 'ctrl1' },
              name: 'b-svc',
              port: 3001,
              status: 'active',
              createdAt: now,
            },
          ]),
        }),
      } as never);

      const result = await gatewayService.findAllByController('ctrl1', 'user1');

      expect(result.gateways.map((row) => row.endpoint)).toEqual([
        buildGatewayEndpoint(config.publicBaseUrl, 'ctrl1', 'a-svc'),
        buildGatewayEndpoint(config.publicBaseUrl, 'ctrl1', 'b-svc'),
      ]);
      expect(result.gateways[0]).toMatchObject({
        id: 'gw1',
        controllerId: 'ctrl1',
        name: 'a-svc',
        port: 3000,
        status: 'active',
      });
      expect(result.limit).toBe(config.gatewayMaxPerController);
    });

    it('T-GWS4: delete 不返回 endpoint（既有行为零变化）', async () => {
      vi.mocked(Gateway.findOneAndDelete).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ port: 3000 }),
      } as never);

      await expect(gatewayService.delete('ctrl1', 'user1', 'my-service')).resolves.toBe(true);
    });
  });

  describe('工作区权限与控制器级上限（Issue #891）', () => {
    const teamContext: WorkspaceContext = {
      id: 'ws-team',
      tenantId: 'tenant-team',
      type: 'normal',
      role: 'developer',
      readOnly: false,
      globalWorkspaceId: 'ws-global',
    };
    const globalReadOnlyContext: WorkspaceContext = {
      id: 'ws-global',
      tenantId: 'tenant-team',
      type: 'global',
      role: 'developer',
      readOnly: true,
      globalWorkspaceId: 'ws-global',
    };
    const personalGlobalContext = (userId: string): WorkspaceContext => ({
      id: 'ws-personal',
      tenantId: userId,
      type: 'global',
      role: 'admin',
      readOnly: false,
      globalWorkspaceId: 'ws-personal',
    });

    function mockController(doc: Record<string, unknown> | null) {
      vi.mocked(Controller.findOne).mockReturnValue({
        lean: vi.fn().mockResolvedValue(doc),
      } as never);
    }

    it('findAllByController 在 WorkspaceContext 下校验 Controller 可见性并按 tenant 查询', async () => {
      mockController({ _id: 'ctrl1', status: 'online' });
      vi.mocked(Gateway.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([]),
        }),
      } as never);

      const result = await runWithWorkspace(teamContext, () =>
        gatewayService.findAllByController('ctrl1', 'dev-user'),
      );
      expect(result.limit).toBe(config.gatewayMaxPerController);
      expect(Controller.findOne).toHaveBeenCalledWith({ _id: 'ctrl1' });
      expect(Gateway.find).toHaveBeenCalledWith({ controllerId: 'ctrl1', tenantId: 'tenant-team' });
    });

    it('findAllByController 控制器不可见抛 Controller not found', async () => {
      mockController(null);
      await expect(
        runWithWorkspace(teamContext, () => gatewayService.findAllByController('ctrl1', 'dev-user')),
      ).rejects.toThrow('Controller not found');
    });

    it('create/delete 在全局只读工作区抛 global workspace is read-only（零副作用）', async () => {
      await expect(
        runWithWorkspace(globalReadOnlyContext, () =>
          gatewayService.create('ctrl1', 'dev-user', 'svc', 3000, 5),
        ),
      ).rejects.toThrow('global workspace is read-only');
      await expect(
        runWithWorkspace(globalReadOnlyContext, () =>
          gatewayService.delete('ctrl1', 'dev-user', 'svc'),
        ),
      ).rejects.toThrow('global workspace is read-only');
      expect(Gateway.create).not.toHaveBeenCalled();
      expect(Gateway.findOneAndDelete).not.toHaveBeenCalled();
    });

    it('create 使用控制器级 countDocuments({ controllerId })', async () => {
      mockController({ _id: 'ctrl1', status: 'online' });
      vi.mocked(Gateway.countDocuments).mockResolvedValue(4);
      vi.mocked(Gateway.findOne).mockResolvedValue(null);
      vi.mocked(Gateway.create).mockResolvedValue({
        toObject: () => ({
          _id: { toString: () => 'gw1' },
          controllerId: { toString: () => 'ctrl1' },
          name: 'svc',
          port: 3000,
          status: 'active',
          createdAt: new Date(),
        }),
      } as never);

      await runWithWorkspace(teamContext, () =>
        gatewayService.create('ctrl1', 'dev-user', 'svc', 3000, 5),
      );
      expect(Gateway.countDocuments).toHaveBeenCalledWith({ controllerId: 'ctrl1' });
    });

    it('delete 在 WorkspaceContext 下校验 Controller 后按 tenantId 删除', async () => {
      mockController({ _id: 'ctrl1', status: 'online' });
      vi.mocked(Gateway.findOneAndDelete).mockReturnValue({
        lean: vi.fn().mockResolvedValue({ port: 3000 }),
      } as never);
      const result = await runWithWorkspace(teamContext, () =>
        gatewayService.delete('ctrl1', 'dev-user', 'svc'),
      );
      expect(result).toBe(true);
      expect(Gateway.findOneAndDelete).toHaveBeenCalledWith({
        controllerId: 'ctrl1',
        name: 'svc',
        tenantId: 'tenant-team',
      });
    });

    describe('createPreviewToken', () => {
      function setupController(overrides: Record<string, unknown> = {}) {
        mockController({
          _id: 'ctrl1',
          userId: 'user1',
          tenantId: 'tenant-team',
          workspaceId: 'ws-team',
          status: 'online',
          ...overrides,
        });
      }

      it('with sessionId signs token bound to user/tenant/workspace/controller/gateway', async () => {
        setupController();
        vi.mocked(Session.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ _id: 'sess1', controllerId: 'ctrl1', userId: 'user1' }),
        } as never);
        vi.mocked(Gateway.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({
            _id: 'gw1',
            controllerId: 'ctrl1',
            name: 'app-main',
            port: 5173,
            status: 'active',
            tenantId: 'tenant-team',
          }),
        } as never);

        const result = await runWithWorkspace(teamContext, () =>
          gatewayService.createPreviewToken({
            userId: 'user1',
            sessionId: 'sess1',
            controllerId: 'ctrl1',
            gatewayName: 'app-main',
          }),
        );
        expect(result.token).toBeTruthy();
        expect(result.basePath).toBe('/api/gateway/ctrl1/app-main/');
        expect(result.endpoint).toContain('/api/gateway/ctrl1/app-main/');
        expect(Date.parse(result.expiresAt)).toBeGreaterThan(Date.now());
        expect(Session.findOne).toHaveBeenCalledWith({ _id: 'sess1' });
        expect(Gateway.findOne).toHaveBeenCalledWith({
          controllerId: 'ctrl1',
          name: 'app-main',
          status: 'active',
          tenantId: 'tenant-team',
        });
      });

      it('throws Session not found / Session controller mismatch', async () => {
        setupController();
        vi.mocked(Session.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);
        await expect(
          runWithWorkspace(teamContext, () =>
            gatewayService.createPreviewToken({
              userId: 'user1', sessionId: 'missing', controllerId: 'ctrl1', gatewayName: 'app-main',
            }),
          ),
        ).rejects.toThrow('Session not found');

        vi.mocked(Session.findOne).mockReturnValue({
          lean: vi.fn().mockResolvedValue({ _id: 'sess1', controllerId: 'ctrl2' }),
        } as never);
        await expect(
          runWithWorkspace(teamContext, () =>
            gatewayService.createPreviewToken({
              userId: 'user1', sessionId: 'sess1', controllerId: 'ctrl1', gatewayName: 'app-main',
            }),
          ),
        ).rejects.toThrow('Session controller mismatch');
      });

      it('omitted sessionId skips session query and validates controller/gateway', async () => {
        setupController();
        vi.mocked(Gateway.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: 'gw1', name: 'app-main' }) } as never);
        const result = await runWithWorkspace(teamContext, () =>
          gatewayService.createPreviewToken({
            userId: 'user1', controllerId: 'ctrl1', gatewayName: 'app-main',
          }),
        );
        expect(result.token).toBeTruthy();
        expect(Session.findOne).not.toHaveBeenCalled();
      });

      it('rejects missing controller / offline controller / missing active gateway', async () => {
        mockController(null);
        await expect(
          runWithWorkspace(teamContext, () =>
            gatewayService.createPreviewToken({
              userId: 'user1', controllerId: 'ctrl1', gatewayName: 'app-main',
            }),
          ),
        ).rejects.toThrow('Controller not found');

        setupController({ status: 'offline' });
        await expect(
          runWithWorkspace(teamContext, () =>
            gatewayService.createPreviewToken({
              userId: 'user1', controllerId: 'ctrl1', gatewayName: 'app-main',
            }),
          ),
        ).rejects.toThrow('Controller is not online');

        setupController();
        vi.mocked(Gateway.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue(null) } as never);
        await expect(
          runWithWorkspace(teamContext, () =>
            gatewayService.createPreviewToken({
              userId: 'user1', controllerId: 'ctrl1', gatewayName: 'app-main',
            }),
          ),
        ).rejects.toThrow('Gateway not found or not active');
      });

      it('read-only global workspace allows preview token issuance', async () => {
        mockController({
          _id: 'ctrl1',
          userId: 'admin1',
          tenantId: 'tenant-team',
          workspaceId: 'ws-global',
          status: 'online',
        });
        vi.mocked(Gateway.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: 'gw1', name: 'gw-global' }) } as never);
        const result = await runWithWorkspace(globalReadOnlyContext, () =>
          gatewayService.createPreviewToken({
            userId: 'dev-user', controllerId: 'ctrl1', gatewayName: 'gw-global',
          }),
        );
        expect(result.token).toBeTruthy();
      });

      it('legacy controller.workspaceId == null fallback only for owner in personal global context', async () => {
        const legacyCtrlId = '000000000000000000000001';
        const legacyUserA = '000000000000000000000002';
        mockController(null);
        vi.mocked(Controller.collection.findOne).mockResolvedValue({
          _id: legacyCtrlId,
          userId: legacyUserA,
          tenantId: legacyUserA,
          workspaceId: null,
          status: 'online',
        } as never);
        vi.mocked(Gateway.findOne).mockReturnValue({ lean: vi.fn().mockResolvedValue({ _id: 'gw1', name: 'null-ws-gw' }) } as never);

        const result = await runWithWorkspace(personalGlobalContext(legacyUserA), () =>
          gatewayService.createPreviewToken({
            userId: legacyUserA, controllerId: legacyCtrlId, gatewayName: 'null-ws-gw',
          }),
        );
        expect(result.token).toBeTruthy();

        vi.mocked(Controller.collection.findOne).mockResolvedValue(null);
        const legacyUserB = '000000000000000000000003';
        await expect(
          runWithWorkspace(personalGlobalContext(legacyUserB), () =>
            gatewayService.createPreviewToken({
              userId: legacyUserB, controllerId: legacyCtrlId, gatewayName: 'null-ws-gw',
            }),
          ),
        ).rejects.toThrow('Controller not found');
      });
    });
  });

});
