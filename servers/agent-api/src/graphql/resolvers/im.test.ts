import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  listBindableApps: vi.fn(),
  listForUser: vi.fn(),
  create: vi.fn(),
}));
vi.mock('../../services/im/im-app-connection-service.js', () => ({
  imAppConnectionService: { list: (...a: unknown[]) => mocks.list(...a), listBindableApps: (...a: unknown[]) => mocks.listBindableApps(...a), create: (...a: unknown[]) => mocks.create(...a) },
}));
vi.mock('../../services/im/im-user-binding-service.js', () => ({
  imUserBindingService: { listForUser: (...a: unknown[]) => mocks.listForUser(...a) },
}));
vi.mock('../../services/im/im-channel-binding-service.js', () => ({ imChannelBindingService: {} }));
vi.mock('../../services/im/wechat-qr-auth-service.js', () => ({ wechatQrAuthService: {} }));

import { imResolvers } from './im.js';

const authCtx = {
  currentUser: { id: 'u1', tenantId: 'personal-t1', name: 'A' },
  tenantId: 'personal-t1',
  workspaceAccess: { id: 'ws', tenantId: 'team-t1', type: 'normal', role: 'developer', readOnly: false },
} as never;

describe('imResolvers', () => {
  beforeEach(() => vi.clearAllMocks());

  it('未认证抛 Not authenticated', async () => {
    await expect(imResolvers.Query.imAppConnections({}, {}, { currentUser: null } as never)).rejects.toThrow(
      'Not authenticated',
    );
  });

  it('团队租户请求优先使用 workspaceAccess.tenantId（非个人租户指针）', async () => {
    mocks.list.mockResolvedValue([]);
    await imResolvers.Query.imAppConnections({}, {}, authCtx);
    expect(mocks.list).toHaveBeenCalledWith('u1', 'team-t1');
    mocks.listBindableApps.mockResolvedValue([]);
    await imResolvers.Query.imBindableApps({}, {}, authCtx);
    expect(mocks.listBindableApps).toHaveBeenCalledWith('u1', 'team-t1');
    mocks.listForUser.mockResolvedValue([]);
    await imResolvers.Query.imUserBindings({}, { platform: 'SLACK' }, authCtx);
    expect(mocks.listForUser).toHaveBeenCalledWith('u1', 'team-t1', 'SLACK');
  });

  it('白名单错误逐字透传，未知错误收敛 internal error 不泄露细节', async () => {
    mocks.create.mockRejectedValueOnce(new Error('IM_ADMIN_REQUIRED'));
    await expect(
      imResolvers.Mutation.createImAppConnection({}, { input: {} as never }, authCtx),
    ).rejects.toThrow('IM_ADMIN_REQUIRED');
    mocks.create.mockRejectedValueOnce(new Error('mongo secrets stack detail'));
    await expect(
      imResolvers.Mutation.createImAppConnection({}, { input: {} as never }, authCtx),
    ).rejects.toThrow('internal error');
  });
});
