import { describe, it, expect, vi, afterEach } from 'vitest';
import { workspaceService } from '../workspace-service.js';
import {
  assertWorkspaceAllowed,
  resolveResourceWorkspace,
  resolveVisibleAllowlist,
} from './workspace-scope.js';
import type { ControlPlaneAuth } from './types.js';

const WS_A = '507f1f77bcf86cd799439011';
const WS_B = '507f1f77bcf86cd799439012';
const TENANT = '507f1f77bcf86cd799439013';

const auth: ControlPlaneAuth = {
  patId: 'p1',
  userId: 'u1',
  tenantId: TENANT,
  workspaceIds: [WS_A],
  scopes: ['SESSIONS_READ'],
};

function accessible() {
  return [
    {
      workspace: { _id: WS_A, name: 'A', tenantId: TENANT, type: 'normal' },
      tenantName: 'T',
      role: 'developer' as const,
    },
    {
      workspace: { _id: WS_B, name: 'B', tenantId: TENANT, type: 'global' },
      tenantName: 'T',
      role: 'admin' as const,
    },
  ];
}

afterEach(() => vi.restoreAllMocks());

describe('T-CPMCP3 workspace 裁决', () => {
  it('可见 allowlist = PAT 授权 ∩ 用户可见集', async () => {
    vi.spyOn(workspaceService, 'accessibleWorkspaces').mockResolvedValue(accessible() as never);
    const visible = await resolveVisibleAllowlist(auth);
    expect(visible.map((workspace) => workspace.id)).toEqual([WS_A]);
  });

  it('显式 workspace 越界 → WORKSPACE_NOT_FOUND', async () => {
    vi.spyOn(workspaceService, 'accessibleWorkspaces').mockResolvedValue(accessible() as never);
    await expect(assertWorkspaceAllowed(auth, WS_B)).rejects.toMatchObject({
      code: 'WORKSPACE_NOT_FOUND',
    });
    await expect(assertWorkspaceAllowed(auth, 'not-an-id')).rejects.toMatchObject({
      code: 'WORKSPACE_NOT_FOUND',
    });
  });

  it('资源反查：显式 {_id, tenantId} 点查，不存在返回 null', async () => {
    const lean = vi.fn().mockResolvedValue(null);
    const model = {
      findOne: vi.fn().mockReturnValue({ select: () => ({ lean }) }),
    };
    const result = await resolveResourceWorkspace(auth, model, WS_A, 'workspaceId');
    expect(result).toBeNull();
    expect(model.findOne).toHaveBeenCalledWith({
      _id: WS_A,
      tenantId: TENANT,
    });
  });
});
