import { describe, it, expect, vi, beforeEach } from 'vitest';
import { gatewayResolvers } from './gateway.js';

vi.mock('../../services/gateway.js', () => ({
  gatewayService: {
    findAllByController: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    createPreviewToken: vi.fn(),
  },
}));

vi.mock('../../config/index.js', () => ({
  config: {
    gatewayMaxPerController: 5,
  },
}));

import { gatewayService } from '../../services/gateway.js';

const mockContext = {
  currentUser: { id: 'user1', username: 'testuser' },
  tenantId: 'tenant1',
};

const emptyContext = {
  currentUser: null,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Gateway Resolvers', () => {
  describe('Query.gateways', () => {
    it('should return gateways for authenticated user', async () => {
      const mockResult = { gateways: [{ id: 'gw1', name: 'svc', port: 3000 }], total: 1, limit: 0 };
      vi.mocked(gatewayService.findAllByController).mockResolvedValue(mockResult);

      const result = await gatewayResolvers.Query.gateways(
        {},
        { controllerId: 'ctrl1' },
        mockContext,
      );

      expect(result).toEqual(mockResult);
      expect(gatewayService.findAllByController).toHaveBeenCalledWith('ctrl1', 'user1');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        gatewayResolvers.Query.gateways({}, { controllerId: 'ctrl1' }, emptyContext),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Mutation.createGateway', () => {
    it('should create a gateway', async () => {
      const mockResult = { id: 'gw1', controllerId: 'ctrl1', name: 'my-svc', port: 3000, status: 'active' };
      vi.mocked(gatewayService.create).mockResolvedValue(mockResult);

      const result = await gatewayResolvers.Mutation.createGateway(
        {},
        { controllerId: 'ctrl1', name: 'my-svc', port: 3000 },
        mockContext,
      );

      expect(result).toEqual(mockResult);
      expect(gatewayService.create).toHaveBeenCalledWith('ctrl1', 'user1', 'my-svc', 3000, 5);
    });

    it('should throw when not authenticated', async () => {
      await expect(
        gatewayResolvers.Mutation.createGateway(
          {},
          { controllerId: 'ctrl1', name: 'my-svc', port: 3000 },
          emptyContext,
        ),
      ).rejects.toThrow('Not authenticated');
    });

    it('should propagate service error messages', async () => {
      vi.mocked(gatewayService.create).mockRejectedValue(new Error('Controller not found'));

      await expect(
        gatewayResolvers.Mutation.createGateway(
          {},
          { controllerId: 'ctrl1', name: 'my-svc', port: 3000 },
          mockContext,
        ),
      ).rejects.toThrow('Controller not found');
    });
  });

  describe('Mutation.deleteGateway', () => {
    it('should delete a gateway', async () => {
      vi.mocked(gatewayService.delete).mockResolvedValue(true);

      const result = await gatewayResolvers.Mutation.deleteGateway(
        {},
        { controllerId: 'ctrl1', name: 'my-svc' },
        mockContext,
      );

      expect(result).toBe(true);
      expect(gatewayService.delete).toHaveBeenCalledWith('ctrl1', 'user1', 'my-svc');
    });

    it('should throw when not authenticated', async () => {
      await expect(
        gatewayResolvers.Mutation.deleteGateway(
          {},
          { controllerId: 'ctrl1', name: 'my-svc' },
          emptyContext,
        ),
      ).rejects.toThrow('Not authenticated');
    });
  });

  describe('Mutation.createGatewayPreviewToken', () => {
    it('should issue preview token with sessionId and without sessionId', async () => {
      const issued = {
        token: 'tok',
        previewNonce: 'nonce',
        basePath: '/api/gateway/ctrl1/svc/',
        endpoint: 'http://localhost:10001/api/gateway/ctrl1/svc/',
        expiresAt: '2026-12-25T10:00:00.000Z',
      };
      vi.mocked(gatewayService.createPreviewToken).mockResolvedValue(issued as never);

      const withSession = await gatewayResolvers.Mutation.createGatewayPreviewToken(
        {},
        { sessionId: 'sess1', controllerId: 'ctrl1', gatewayName: 'svc' },
        mockContext,
      );
      expect(withSession).toEqual(issued);
      expect(gatewayService.createPreviewToken).toHaveBeenCalledWith({
        userId: 'user1',
        sessionId: 'sess1',
        controllerId: 'ctrl1',
        gatewayName: 'svc',
      });

      await gatewayResolvers.Mutation.createGatewayPreviewToken(
        {},
        { controllerId: 'ctrl1', gatewayName: 'svc' },
        mockContext,
      );
      expect(gatewayService.createPreviewToken).toHaveBeenLastCalledWith({
        userId: 'user1',
        sessionId: null,
        controllerId: 'ctrl1',
        gatewayName: 'svc',
      });
    });

    it('should require authentication', async () => {
      await expect(
        gatewayResolvers.Mutation.createGatewayPreviewToken(
          {},
          { controllerId: 'ctrl1', gatewayName: 'svc' },
          emptyContext,
        ),
      ).rejects.toThrow('Not authenticated');
      expect(gatewayService.createPreviewToken).not.toHaveBeenCalled();
    });

    it('should map NOT_FOUND / BAD_USER_INPUT / FORBIDDEN error codes', async () => {
      const cases: Array<[string, string]> = [
        ['Session not found', 'NOT_FOUND'],
        ['Gateway not found or not active', 'NOT_FOUND'],
        ['Controller not found', 'NOT_FOUND'],
        ['Session controller mismatch', 'BAD_USER_INPUT'],
        ['Controller is not online', 'BAD_USER_INPUT'],
        ['global workspace is read-only', 'FORBIDDEN'],
      ];
      for (const [message, code] of cases) {
        vi.mocked(gatewayService.createPreviewToken).mockRejectedValueOnce(new Error(message));
        let caught: { message: string; extensions?: { code?: string } } | undefined;
        try {
          await gatewayResolvers.Mutation.createGatewayPreviewToken(
            {},
            { controllerId: 'ctrl1', gatewayName: 'svc' },
            mockContext,
          );
        } catch (err) {
          caught = err as { message: string; extensions?: { code?: string } };
        }
        expect(caught?.message).toBe(message);
        expect(caught?.extensions?.code).toBe(code);
      }
    });
  });

  describe('read-only workspace write interception', () => {
    it('createGateway / deleteGateway map global workspace is read-only to FORBIDDEN', async () => {
      vi.mocked(gatewayService.create).mockRejectedValueOnce(new Error('global workspace is read-only'));
      await expect(
        gatewayResolvers.Mutation.createGateway(
          {},
          { controllerId: 'ctrl1', name: 'svc', port: 3000 },
          mockContext,
        ),
      ).rejects.toMatchObject({
        message: 'global workspace is read-only',
        extensions: { code: 'FORBIDDEN' },
      });

      vi.mocked(gatewayService.delete).mockRejectedValueOnce(new Error('global workspace is read-only'));
      await expect(
        gatewayResolvers.Mutation.deleteGateway(
          {},
          { controllerId: 'ctrl1', name: 'svc' },
          mockContext,
        ),
      ).rejects.toMatchObject({
        message: 'global workspace is read-only',
        extensions: { code: 'FORBIDDEN' },
      });
    });

    it('gateways query maps Controller not found to NOT_FOUND', async () => {
      vi.mocked(gatewayService.findAllByController).mockRejectedValueOnce(new Error('Controller not found'));
      await expect(
        gatewayResolvers.Query.gateways({}, { controllerId: 'ctrl1' }, mockContext),
      ).rejects.toMatchObject({
        message: 'Controller not found',
        extensions: { code: 'NOT_FOUND' },
      });
    });
  });

});
