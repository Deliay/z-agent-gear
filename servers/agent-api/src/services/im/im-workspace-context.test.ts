import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  userFindById: vi.fn(),
  memberFindOne: vi.fn(),
  resolveWorkspaceContext: vi.fn(),
}));

vi.mock('../../models/user.js', () => ({
  User: { findById: () => ({ select: () => ({ lean: () => mocks.userFindById() }) }) },
}));
vi.mock('../../models/tenant-member.js', () => ({
  TenantMember: { findOne: () => ({ select: () => ({ lean: () => mocks.memberFindOne() }) }) },
}));
vi.mock('../../middleware/auth.js', () => ({
  resolveWorkspaceContext: (...args: unknown[]) => mocks.resolveWorkspaceContext(...args),
}));

import { loadImActorUser, resolveImWorkspaceContext } from './im-workspace-context.js';

const TEAM = '507f1f77bcf86cd799439011';
const PERSONAL = '507f1f77bcf86cd799439012';
const USER_ID = '507f1f77bcf86cd799439013';
const WS_ID = '507f1f77bcf86cd799439014';

describe('im-workspace-context 团队租户成员', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('团队租户成员 users.tenantId 仍指向个人租户时按 TenantMember 放行', async () => {
    mocks.userFindById.mockResolvedValue({ _id: USER_ID, tenantId: PERSONAL, name: 'team-dev' });
    mocks.memberFindOne.mockResolvedValue({ _id: 'member-1' });
    const user = await loadImActorUser(USER_ID, TEAM);
    expect(user).toEqual({ id: USER_ID, tenantId: TEAM, name: 'team-dev' });
    expect(mocks.memberFindOne).toHaveBeenCalled();
  });

  it('非租户成员拒绝 IM_WORKSPACE_ACCESS_DENIED', async () => {
    mocks.userFindById.mockResolvedValue({ _id: USER_ID, tenantId: PERSONAL, name: 'stranger' });
    mocks.memberFindOne.mockResolvedValue(null);
    await expect(loadImActorUser(USER_ID, TEAM)).rejects.toThrow('IM_WORKSPACE_ACCESS_DENIED');
  });

  it('resolveImWorkspaceContext 校验工作区归属租户一致（团队工作区成功）', async () => {
    mocks.resolveWorkspaceContext.mockResolvedValue({
      id: WS_ID, tenantId: TEAM, type: 'normal', role: 'admin', readOnly: false, globalWorkspaceId: WS_ID,
    });
    const ctx = await resolveImWorkspaceContext({ id: USER_ID, tenantId: TEAM, name: 'team-dev' }, WS_ID, TEAM);
    expect(ctx.workspace.tenantId).toBe(TEAM);
    await expect(
      resolveImWorkspaceContext({ id: USER_ID, tenantId: TEAM, name: 'team-dev' }, WS_ID, PERSONAL),
    ).rejects.toThrow('IM_WORKSPACE_ACCESS_DENIED');
  });
});
