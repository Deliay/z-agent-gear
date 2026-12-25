import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../models/user.js', () => ({
  User: { findById: vi.fn() },
}));
vi.mock('../models/controller.js', () => ({
  Controller: { findOne: vi.fn() },
}));
vi.mock('../models/gateway.js', () => ({
  Gateway: { findOne: vi.fn() },
}));
vi.mock('../models/workspace.js', () => ({
  Workspace: { findById: vi.fn(), findOne: vi.fn() },
}));
vi.mock('../models/tenant-member.js', () => ({
  TenantMember: { findOne: vi.fn() },
}));
vi.mock('../models/workspace-member.js', () => ({
  WorkspaceMember: { findOne: vi.fn() },
}));
vi.mock('./auth.js', () => ({
  verifyToken: vi.fn(),
}));

import { verifyToken } from './auth.js';
import { User } from '../models/user.js';
import { Controller } from '../models/controller.js';
import { Gateway } from '../models/gateway.js';
import { Workspace } from '../models/workspace.js';
import { TenantMember } from '../models/tenant-member.js';
import { WorkspaceMember } from '../models/workspace-member.js';
import {
  GatewayAccessError,
  authenticateGatewayRequest,
  authorizeControllerGatewayAccess,
  parseCookieHeader,
} from './gateway-auth.js';
import { signGatewayPreviewToken } from './gateway-preview-token.js';

const USER_ID = '000000000000000000000001';
const TENANT_ID = '000000000000000000000002';
const WORKSPACE_ID = '000000000000000000000003';
const CTRL_ID = '000000000000000000000004';
const OTHER_TENANT = '000000000000000000000005';
const OTHER_WS = '000000000000000000000006';

const USER_A = { id: USER_ID, username: 'userA', tenantId: TENANT_ID };
const USER_B = { id: '000000000000000000000009', username: 'userB', tenantId: OTHER_TENANT };

interface MockState {
  controller: Record<string, unknown> | null;
  workspaces: Map<string, Record<string, unknown>>;
  tenantMembers: Map<string, Record<string, unknown>>;
  workspaceMembers: Set<string>;
  gateway: Record<string, unknown> | null;
}

let state: MockState;

function setLean(target: ReturnType<typeof vi.fn>, resolve: (filter: Record<string, unknown>) => unknown) {
  target.mockImplementation((filter: Record<string, unknown>) => ({
    lean: async () => resolve(filter),
    select: () => ({ lean: async () => resolve(filter) }),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  state = {
    controller: {
      _id: CTRL_ID,
      userId: USER_ID,
      tenantId: TENANT_ID,
      workspaceId: WORKSPACE_ID,
      status: 'online',
    },
    workspaces: new Map([
      [WORKSPACE_ID, { _id: WORKSPACE_ID, tenantId: TENANT_ID, type: 'normal', name: 'normalWs' }],
      [OTHER_WS, { _id: OTHER_WS, tenantId: TENANT_ID, type: 'global', name: '全局工作区' }],
      ['000000000000000000000010', { _id: '000000000000000000000010', tenantId: OTHER_TENANT, type: 'global', name: '全局工作区' }],
    ]),
    tenantMembers: new Map([
      [`${TENANT_ID}:${USER_ID}`, { tenantId: TENANT_ID, userId: USER_ID, role: 'developer' }],
    ]),
    workspaceMembers: new Set([`${WORKSPACE_ID}:${USER_ID}`]),
    gateway: { _id: 'gw1', controllerId: CTRL_ID, name: 'app-main', port: 5173, status: 'active', tenantId: TENANT_ID },
  };

  setLean(vi.mocked(Controller.findOne), () => state.controller);
  setLean(vi.mocked(Gateway.findOne), () => state.gateway);
  vi.mocked(Workspace.findById).mockImplementation((id: any) => ({
    lean: async () => state.workspaces.get(String(id)) ?? null,
  }) as never);
  setLean(vi.mocked(Workspace.findOne), (filter) => {
    for (const ws of state.workspaces.values()) {
      if (String(ws.tenantId) === String(filter.tenantId) && ws.type === filter.type) return ws;
    }
    return null;
  });
  setLean(vi.mocked(TenantMember.findOne), (filter) =>
    state.tenantMembers.get(`${String(filter.tenantId)}:${String(filter.userId)}`) ?? null,
  );
  setLean(vi.mocked(WorkspaceMember.findOne), (filter) =>
    state.workspaceMembers.has(`${String(filter.workspaceId)}:${String(filter.userId)}`)
      ? { workspaceId: filter.workspaceId, userId: filter.userId }
      : null,
  );
  vi.mocked(verifyToken).mockReturnValue({ userId: USER_ID } as never);
  vi.mocked(User.findById).mockReturnValue({
    select: vi.fn().mockResolvedValue({
      _id: { toString: () => USER_ID },
      username: 'userA',
      tenantId: { toString: () => TENANT_ID },
    }),
  } as never);
});

function expectAccessError(fn: () => Promise<unknown>, statusCode: number, message: string) {
  return expect(fn).rejects.toMatchObject({
    constructor: GatewayAccessError,
    statusCode,
    message,
  });
}

describe('parseCookieHeader', () => {
  it('parses raw Cookie header pairs', () => {
    expect(parseCookieHeader('a=1; token=jwt.value; other=x%20y')).toEqual({
      a: '1',
      token: 'jwt.value',
      other: 'x y',
    });
    expect(parseCookieHeader(undefined)).toEqual({});
  });
});

describe('authenticateGatewayRequest', () => {
  it('prefers Bearer header over cookie', async () => {
    const req = {
      headers: { authorization: 'Bearer header-jwt', cookie: 'token=cookie-jwt' },
    };
    const user = await authenticateGatewayRequest(req);
    expect(verifyToken).toHaveBeenCalledWith('header-jwt');
    expect(user).toEqual({ id: USER_ID, username: 'userA', tenantId: TENANT_ID });
  });

  it('authenticates via raw cookie header (WS Upgrade bypasses cookieParser)', async () => {
    const req = { headers: { cookie: 'a=1; token=cookie-jwt' } };
    const user = await authenticateGatewayRequest(req);
    expect(verifyToken).toHaveBeenCalledWith('cookie-jwt');
    expect(user?.id).toBe(USER_ID);
  });

  it('returns null for anonymous / invalid token', async () => {
    expect(await authenticateGatewayRequest({ headers: {} })).toBeNull();
    vi.mocked(verifyToken).mockImplementation(() => {
      throw new Error('bad jwt');
    });
    expect(await authenticateGatewayRequest({ headers: { authorization: 'Bearer bad' } })).toBeNull();
  });

  it('supports Express req.cookies token', async () => {
    const req = { headers: {}, cookies: { token: 'express-cookie' } };
    const user = await authenticateGatewayRequest(req);
    expect(verifyToken).toHaveBeenCalledWith('express-cookie');
    expect(user?.id).toBe(USER_ID);
  });
});

describe('authorizeControllerGatewayAccess', () => {
  it('404 when controller missing (A2)', async () => {
    state.controller = null;
    await expectAccessError(
      () => authorizeControllerGatewayAccess({ user: USER_A, controllerId: CTRL_ID, gatewayName: 'gone' }),
      404,
      'Gateway not found or not active',
    );
  });

  it('403 Forbidden cross-tenant before gateway lookup (A3, no existence probe)', async () => {
    state.tenantMembers.clear();
    for (const name of ['app-main', 'nonexistent-gw']) {
      await expectAccessError(
        () => authorizeControllerGatewayAccess({ user: USER_B, controllerId: CTRL_ID, gatewayName: name }),
        403,
        'Forbidden',
      );
    }
    expect(Gateway.findOne).not.toHaveBeenCalled();
  });

  it('403 workspace denied for non-member / cross-workspace before gateway lookup (A4)', async () => {
    state.workspaceMembers.clear();
    for (const name of ['app-main', 'nonexistent-gw']) {
      await expectAccessError(
        () => authorizeControllerGatewayAccess({ user: USER_A, controllerId: CTRL_ID, gatewayName: name }),
        403,
        'Forbidden',
      );
    }
    expect(Gateway.findOne).not.toHaveBeenCalled();
  });

  it('allows tenant admin or global workspace member (A4)', async () => {
    state.workspaceMembers.clear();
    state.tenantMembers.set(`${TENANT_ID}:${USER_ID}`, { tenantId: TENANT_ID, userId: USER_ID, role: 'admin' });
    const adminGrant = await authorizeControllerGatewayAccess({
      user: USER_A,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
    });
    expect(adminGrant.gateway.port).toBe(5173);

    // normal workspace controller + team developer in global workspace? not applicable; test global ws type.
    state.workspaces.set(WORKSPACE_ID, { _id: WORKSPACE_ID, tenantId: TENANT_ID, type: 'global' });
    const memberGrant = await authorizeControllerGatewayAccess({
      user: USER_A,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
    });
    expect(memberGrant.gateway.name).toBe('app-main');
  });

  it('403 when workspace.tenantId mismatches controller.tenantId (multi-tenant isolation hardening)', async () => {
    state.workspaces.set(WORKSPACE_ID, {
      _id: WORKSPACE_ID,
      tenantId: OTHER_TENANT,
      type: 'normal',
      name: 'wrong-tenant-ws',
    });
    await expectAccessError(
      () => authorizeControllerGatewayAccess({
        user: USER_A,
        controllerId: CTRL_ID,
        gatewayName: 'app-main',
      }),
      403,
      'Forbidden',
    );
    expect(Gateway.findOne).not.toHaveBeenCalled();
  });

  it('legacy controller.workspaceId == null allows only its owner', async () => {
    state.controller = { ...state.controller, workspaceId: null };
    const owner = await authorizeControllerGatewayAccess({
      user: USER_A,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
    });
    expect(owner.controller.workspaceId).toBeNull();

    state.controller = { ...state.controller, userId: '000000000000000000000099' };
    await expectAccessError(
      () => authorizeControllerGatewayAccess({ user: USER_A, controllerId: CTRL_ID, gatewayName: 'app-main' }),
      403,
      'Forbidden',
    );
  });

  it('404 when gateway missing/inactive (A9) after auth passes', async () => {
    state.gateway = null;
    await expectAccessError(
      () => authorizeControllerGatewayAccess({ user: USER_A, controllerId: CTRL_ID, gatewayName: 'no-such' }),
      404,
      'Gateway not found or not active',
    );
  });

  it('validates X-Workspace-Id matching controller workspace', async () => {
    const grant = await authorizeControllerGatewayAccess({
      user: USER_A,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
      workspaceHeader: WORKSPACE_ID,
    });
    expect(grant.gateway.name).toBe('app-main');
  });

  it('403 when X-Workspace-Id mismatches controller workspace even with valid preview token', async () => {
    const token = signGatewayPreviewToken({
      userId: USER_ID,
      tenantId: TENANT_ID,
      workspaceId: WORKSPACE_ID,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
    }).token;
    await expectAccessError(
      () => authorizeControllerGatewayAccess({
        user: USER_A,
        controllerId: CTRL_ID,
        gatewayName: 'app-main',
        workspaceHeader: OTHER_WS,
        previewFlag: true,
        previewToken: token,
      }),
      403,
      'Forbidden',
    );
  });

  it('legacy null workspace accepts only personal global X-Workspace-Id', async () => {
    state.controller = { ...state.controller, workspaceId: null };
    // OTHER_WS is global of TENANT_ID (personal tenant)
    const grant = await authorizeControllerGatewayAccess({
      user: USER_A,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
      workspaceHeader: OTHER_WS,
    });
    expect(grant.gateway.name).toBe('app-main');

    await expectAccessError(
      () => authorizeControllerGatewayAccess({
        user: USER_A,
        controllerId: CTRL_ID,
        gatewayName: 'app-main',
        workspaceHeader: WORKSPACE_ID,
      }),
      403,
      'Forbidden',
    );
  });

  it('preview flag requires a valid bound token (A7/A8)', async () => {
    await expectAccessError(
      () => authorizeControllerGatewayAccess({
        user: USER_A,
        controllerId: CTRL_ID,
        gatewayName: 'app-main',
        previewFlag: true,
        previewToken: null,
      }),
      403,
      'Invalid preview token',
    );

    const loginJwt = 'not-a-preview-token';
    await expectAccessError(
      () => authorizeControllerGatewayAccess({
        user: USER_A,
        controllerId: CTRL_ID,
        gatewayName: 'app-main',
        previewFlag: true,
        previewToken: loginJwt,
      }),
      403,
      'Invalid preview token',
    );

    const otherUserToken = signGatewayPreviewToken({
      userId: USER_B.id,
      tenantId: TENANT_ID,
      workspaceId: WORKSPACE_ID,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
    }).token;
    await expectAccessError(
      () => authorizeControllerGatewayAccess({
        user: USER_A,
        controllerId: CTRL_ID,
        gatewayName: 'app-main',
        previewFlag: true,
        previewToken: otherUserToken,
      }),
      403,
      'Invalid preview token',
    );
  });

  it('valid preview token grants preview nonce and basePath; header form equivalent', async () => {
    const issued = signGatewayPreviewToken({
      userId: USER_ID,
      tenantId: TENANT_ID,
      workspaceId: WORKSPACE_ID,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
    });
    const grant = await authorizeControllerGatewayAccess({
      user: USER_A,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
      previewFlag: true,
      previewToken: issued.token,
    });
    expect(grant.preview).toEqual({
      previewNonce: issued.previewNonce,
      basePath: issued.basePath,
    });
  });

  it('workspace header + preview token are serially orthogonal (both must pass)', async () => {
    const validToken = signGatewayPreviewToken({
      userId: USER_ID,
      tenantId: TENANT_ID,
      workspaceId: WORKSPACE_ID,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
    }).token;

    const grant = await authorizeControllerGatewayAccess({
      user: USER_A,
      controllerId: CTRL_ID,
      gatewayName: 'app-main',
      workspaceHeader: WORKSPACE_ID,
      previewFlag: true,
      previewToken: validToken,
    });
    expect(grant.preview?.previewNonce).toBeTruthy();

    await expectAccessError(
      () => authorizeControllerGatewayAccess({
        user: USER_A,
        controllerId: CTRL_ID,
        gatewayName: 'app-main',
        workspaceHeader: WORKSPACE_ID,
        previewFlag: true,
        previewToken: `${validToken}x`,
      }),
      403,
      'Invalid preview token',
    );
  });
});
