import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AGENT_API_BASE,
  HAS_MONGO,
  HAS_REDIS,
  PNG_BYTES,
  STREAM_BODY,
  addTeamMemberByUsername,
  addWorkspaceMemberByUserId,
  controllerStatus,
  createFrontUser,
  createGatewayPreviewTokenGql,
  createSessionForController,
  deleteSession,
  gatewayApiUrl,
  gql,
  openRawWsUpgrade,
  personalWorkspaceId,
  registerGatewayFakeController,
  relayMcpJsonRpc,
  sleep,
  startMockDevServer,
  unsetControllerWorkspaceId,
  waitFor,
  type GatewayFakeController,
  type MockDevServer,
  type SessionFixture,
} from './gateway-app-preview-support.js';
import { createTeamWorkspace } from '../support/control-plane.js';

const WS_BASE = AGENT_API_BASE.replace(/^http/, 'ws');

const GATEWAYS_QUERY = `
  query Gateways($controllerId: ID!) {
    gateways(controllerId: $controllerId) {
      gateways { id controllerId name port status endpoint }
      total
      limit
    }
  }
`;

const CREATE_GATEWAY = `
  mutation CreateGateway($controllerId: ID!, $name: String!, $port: Int!) {
    createGateway(controllerId: $controllerId, name: $name, port: $port) {
      id controllerId name port status endpoint
    }
  }
`;

const DELETE_GATEWAY = `
  mutation DeleteGateway($controllerId: ID!, $name: String!) {
    deleteGateway(controllerId: $controllerId, name: $name)
  }
`;

const CREATE_PREVIEW_TOKEN = `
  mutation CreateGatewayPreviewToken($sessionId: ID, $controllerId: ID!, $gatewayName: String!) {
    createGatewayPreviewToken(sessionId: $sessionId, controllerId: $controllerId, gatewayName: $gatewayName) {
      token previewNonce basePath endpoint expiresAt
    }
  }
`;

function createGateway(token: string, controllerId: string, name: string, port: number, workspaceId?: string) {
  const headers: Record<string, string> = {};
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  return gql<{ createGateway: Record<string, any> }>(
    CREATE_GATEWAY,
    { controllerId, name, port },
    token,
    headers,
  );
}

function deleteGateway(token: string, controllerId: string, name: string, workspaceId?: string) {
  const headers: Record<string, string> = {};
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  return gql<{ deleteGateway: boolean }>(
    DELETE_GATEWAY,
    { controllerId, name },
    token,
    headers,
  );
}

function listGateways(token: string, controllerId: string, workspaceId?: string) {
  const headers: Record<string, string> = {};
  if (workspaceId) headers['x-workspace-id'] = workspaceId;
  return gql<{ gateways: { gateways: Array<Record<string, any>>; total: number; limit: number } }>(
    GATEWAYS_QUERY,
    { controllerId },
    token,
    headers,
  );
}

let userA: Awaited<ReturnType<typeof createFrontUser>>;
let userB: Awaited<ReturnType<typeof createFrontUser>>;
let adminUser: Awaited<ReturnType<typeof createFrontUser>>;
let devMember: Awaited<ReturnType<typeof createFrontUser>>;
let devNonMember: Awaited<ReturnType<typeof createFrontUser>>;
let team: { tenantId: string; globalWorkspaceId: string; workspaceId: string };
let userAPersonalGlobalWs = '';

let mockDevServer: MockDevServer;
let fakeModern: GatewayFakeController;
let ctrlModern = '';
let fakeLegacy: GatewayFakeController;
let ctrlLegacy = '';
let fakeLegacyNullWs: GatewayFakeController;
let ctrlLegacyNullWs = '';
let fakeTeam: GatewayFakeController;
let ctrlTeam = '';
let fakeGlobal: GatewayFakeController;
let ctrlGlobal = '';
let deadPort = 0;
let sessionS1: SessionFixture;
const extraControllers: GatewayFakeController[] = [];
const createdSessions: Array<{ id: string; token: string }> = [];

async function issuePreviewToken(
  token: string,
  variables: { sessionId?: string; controllerId: string; gatewayName: string },
  workspaceId?: string,
): Promise<Record<string, any>> {
  const res = await createGatewayPreviewTokenGql(token, variables, workspaceId);
  expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
  return res.data!.createGatewayPreviewToken!;
}

async function fetchGateway(
  path: string,
  init: RequestInit & { headers?: Record<string, string> } = {},
): Promise<Response> {
  return fetch(`${AGENT_API_BASE}${path}`, init);
}

function auth(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${token}`, ...extra };
}

beforeAll(async () => {
  userA = await createFrontUser();
  userB = await createFrontUser();
  adminUser = await createFrontUser();
  devMember = await createFrontUser();
  devNonMember = await createFrontUser();

  team = await createTeamWorkspace(adminUser.token, adminUser.username, 'admin');
  await addTeamMemberByUsername(
    adminUser.token,
    team.globalWorkspaceId,
    team.tenantId,
    devMember.username,
    'developer',
  );
  await addWorkspaceMemberByUserId(adminUser.token, team.workspaceId, devMember.userId);
  await addTeamMemberByUsername(
    adminUser.token,
    team.globalWorkspaceId,
    team.tenantId,
    devNonMember.username,
    'developer',
  );
  userAPersonalGlobalWs = await personalWorkspaceId(userA.token);

  mockDevServer = await startMockDevServer();
  const net = await import('node:net');
  deadPort = await new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const p = (probe.address() as { port: number }).port;
      probe.close(() => resolve(p));
    });
  });

  fakeModern = await registerGatewayFakeController({ token: userA.token, mode: 'modern' });
  ctrlModern = fakeModern.controllerId;
  for (const [name, port] of [
    ['app-main', mockDevServer.port],
    ['gw-other', mockDevServer.port],
    ['dead-port', deadPort],
  ] as const) {
    const res = await createGateway(userA.token, ctrlModern, name, port);
    expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
  }

  fakeLegacy = await registerGatewayFakeController({
    token: userA.token,
    mode: 'legacy',
    responseDelayMs: 80,
  });
  ctrlLegacy = fakeLegacy.controllerId;
  const legacyGw = await createGateway(userA.token, ctrlLegacy, 'legacy-app', 3000);
  expect(legacyGw.errors, JSON.stringify(legacyGw.errors)).toBeUndefined();

  fakeLegacyNullWs = await registerGatewayFakeController({
    token: userA.token,
    mode: 'legacy',
    responseDelayMs: 0,
  });
  ctrlLegacyNullWs = fakeLegacyNullWs.controllerId;
  const nullWsGw = await createGateway(userA.token, ctrlLegacyNullWs, 'null-ws-gw', 3001);
  expect(nullWsGw.errors, JSON.stringify(nullWsGw.errors)).toBeUndefined();
  if (HAS_MONGO) {
    await unsetControllerWorkspaceId(ctrlLegacyNullWs);
  }

  fakeTeam = await registerGatewayFakeController({
    token: adminUser.token,
    mode: 'modern',
    workspaceId: team.workspaceId,
  });
  ctrlTeam = fakeTeam.controllerId;

  fakeGlobal = await registerGatewayFakeController({
    token: adminUser.token,
    mode: 'modern',
    workspaceId: team.globalWorkspaceId,
  });
  ctrlGlobal = fakeGlobal.controllerId;

  sessionS1 = await createSessionForController(fakeModern, userA.token, ctrlModern);
  createdSessions.push({ id: sessionS1.sessionId, token: userA.token });
}, 90_000);

afterAll(async () => {
  for (const session of createdSessions) {
    await deleteSession(session.id, session.token);
  }
  for (const controller of [fakeModern, fakeLegacy, fakeLegacyNullWs, fakeTeam, fakeGlobal, ...extraControllers]) {
    try {
      controller?.stop();
    } catch {
      // ignore
    }
  }
  await mockDevServer?.close();
}, 60_000);

describe('gateway app preview API (Issue #891)', () => {
  it('API-APV1: createGatewayPreviewToken requires auth; signs bound token with/without sessionId and same-origin fields', async () => {
    const anon = await gql(CREATE_PREVIEW_TOKEN, {
      sessionId: sessionS1.sessionId,
      controllerId: ctrlModern,
      gatewayName: 'app-main',
    });
    expect(anon.errors?.[0]?.message).toBe('Not authenticated');

    const withSession = await issuePreviewToken(userA.token, {
      sessionId: sessionS1.sessionId,
      controllerId: ctrlModern,
      gatewayName: 'app-main',
    });
    expect(withSession.token).toBeTruthy();
    expect(withSession.previewNonce).toBeTruthy();
    expect(withSession.basePath).toBe(`/api/gateway/${ctrlModern}/app-main/`);
    expect(Number.isNaN(Date.parse(withSession.expiresAt))).toBe(false);
    expect(Date.parse(withSession.expiresAt)).toBeGreaterThan(Date.now());

    const gateways = await listGateways(userA.token, ctrlModern);
    expect(gateways.errors).toBeUndefined();
    const row = gateways.data!.gateways.gateways.find((g) => g.name === 'app-main');
    expect(row?.endpoint).toBe(withSession.endpoint);

    const withoutSession = await issuePreviewToken(userA.token, {
      controllerId: ctrlModern,
      gatewayName: 'app-main',
    });
    expect(withoutSession.token).toBeTruthy();
    expect(withoutSession.previewNonce).not.toBe(withSession.previewNonce);
  });

  it('API-APV2: createGatewayPreviewToken input boundaries and error codes', async () => {
    const missingSession = await createGatewayPreviewTokenGql(userA.token, {
      sessionId: '000000000000000000000000',
      controllerId: ctrlModern,
      gatewayName: 'app-main',
    });
    expect(missingSession.errors?.[0]?.message).toBe('Session not found');
    expect(missingSession.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');

    const fakeB = await registerGatewayFakeController({ token: userB.token, mode: 'legacy' });
    extraControllers.push(fakeB);
    const sessionB = await createSessionForController(fakeB, userB.token, fakeB.controllerId);
    createdSessions.push({ id: sessionB.sessionId, token: userB.token });
    const otherSession = await createGatewayPreviewTokenGql(userA.token, {
      sessionId: sessionB.sessionId,
      controllerId: ctrlModern,
      gatewayName: 'app-main',
    });
    expect(otherSession.errors?.[0]?.message).toBe('Session not found');
    expect(otherSession.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');

    const ctrl2 = await registerGatewayFakeController({ token: userA.token, mode: 'legacy' });
    extraControllers.push(ctrl2);
    const mismatch = await createGatewayPreviewTokenGql(userA.token, {
      sessionId: sessionS1.sessionId,
      controllerId: ctrl2.controllerId,
      gatewayName: 'app-main',
    });
    expect(mismatch.errors?.[0]?.message).toBe('Session controller mismatch');
    expect(mismatch.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');

    const noGateway = await createGatewayPreviewTokenGql(userA.token, {
      controllerId: ctrlModern,
      gatewayName: 'no-such-gateway',
    });
    expect(noGateway.errors?.[0]?.message).toBe('Gateway not found or not active');
    expect(noGateway.errors?.[0]?.extensions?.code).toBe('NOT_FOUND');

    ctrl2.stop();
    extraControllers.splice(extraControllers.indexOf(ctrl2), 1);
    await waitFor(
      async () => (await controllerStatus(ctrl2.controllerId, userA.token)) === 'offline',
      10_000,
      'ctrl2 offline',
    );
    const offline = await createGatewayPreviewTokenGql(userA.token, {
      controllerId: ctrl2.controllerId,
      gatewayName: 'anything',
    });
    expect(offline.errors?.[0]?.message).toBe('Controller is not online');
    expect(offline.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
  }, 30_000);

  it('API-APV3: team workspace members share gateways, controller-level limit and delete; non-member cannot probe', async () => {
    const first = await createGateway(adminUser.token, ctrlTeam, 'gw-admin', mockDevServer.port, team.workspaceId);
    expect(first.errors, JSON.stringify(first.errors)).toBeUndefined();

    const listed = await listGateways(devMember.token, ctrlTeam, team.workspaceId);
    expect(listed.errors).toBeUndefined();
    expect(listed.data!.gateways.gateways.some((g) => g.name === 'gw-admin')).toBe(true);
    expect(listed.data!.gateways.total).toBeGreaterThanOrEqual(1);
    expect(listed.data!.gateways.limit).toBeGreaterThan(0);

    const tokenForMember = await issuePreviewToken(
      devMember.token,
      { controllerId: ctrlTeam, gatewayName: 'gw-admin' },
      team.workspaceId,
    );
    expect(tokenForMember.token).toBeTruthy();

    const devCreated = await createGateway(
      devMember.token,
      ctrlTeam,
      'gw-dev',
      mockDevServer.port,
      team.workspaceId,
    );
    expect(devCreated.errors, JSON.stringify(devCreated.errors)).toBeUndefined();

    for (const name of ['gw-other', 'gw-4', 'gw-5']) {
      const token = name === 'gw-4' ? adminUser.token : devMember.token;
      const res = await createGateway(token, ctrlTeam, name, mockDevServer.port, team.workspaceId);
      expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
    }

    const sixth = await createGateway(
      devMember.token,
      ctrlTeam,
      'gw-6',
      mockDevServer.port,
      team.workspaceId,
    );
    expect(sixth.errors?.[0]?.message).toBe('Maximum 5 gateways per controller');

    const deleted = await deleteGateway(devMember.token, ctrlTeam, 'gw-admin', team.workspaceId);
    expect(deleted.errors).toBeUndefined();
    expect(deleted.data?.deleteGateway).toBe(true);
    const afterDelete = await listGateways(devMember.token, ctrlTeam, team.workspaceId);
    expect(afterDelete.data!.gateways.gateways.some((g) => g.name === 'gw-admin')).toBe(false);

    const nonMemberList = await listGateways(devNonMember.token, ctrlTeam);
    expect(nonMemberList.errors?.[0]?.message).toBe('Controller not found');
    const nonMemberToken = await createGatewayPreviewTokenGql(devNonMember.token, {
      controllerId: ctrlTeam,
      gatewayName: 'gw-dev',
    });
    expect(nonMemberToken.errors?.[0]?.message).toBe('Controller not found');
  }, 30_000);

  it('API-APV4: global workspace developer is read-only for gateway writes but can read/list/preview', async () => {
    const created = await createGateway(
      adminUser.token,
      ctrlGlobal,
      'gw-global',
      mockDevServer.port,
      team.globalWorkspaceId,
    );
    expect(created.errors, JSON.stringify(created.errors)).toBeUndefined();

    const createForbidden = await createGateway(
      devMember.token,
      ctrlGlobal,
      'gw-forbidden',
      mockDevServer.port,
      team.globalWorkspaceId,
    );
    expect(createForbidden.errors?.[0]?.message).toBe('global workspace is read-only');
    expect(createForbidden.errors?.[0]?.extensions?.code).toBe('FORBIDDEN');

    const deleteForbidden = await deleteGateway(
      devMember.token,
      ctrlGlobal,
      'gw-global',
      team.globalWorkspaceId,
    );
    expect(deleteForbidden.errors?.[0]?.message).toBe('global workspace is read-only');
    expect(deleteForbidden.errors?.[0]?.extensions?.code).toBe('FORBIDDEN');

    const listed = await listGateways(devMember.token, ctrlGlobal, team.globalWorkspaceId);
    expect(listed.errors).toBeUndefined();
    expect(listed.data!.gateways.gateways.map((g) => g.name)).toEqual(['gw-global']);
    expect(listed.data!.gateways.total).toBe(1);

    const preview = await issuePreviewToken(
      devMember.token,
      { controllerId: ctrlGlobal, gatewayName: 'gw-global' },
      team.globalWorkspaceId,
    );
    expect(preview.token).toBeTruthy();
  });

  it('API-APV5: proxy 401/403 isolation (no gateway-name existence probe) and cookie authentication', async () => {
    const created = await createGateway(
      adminUser.token,
      ctrlTeam,
      'gw-team',
      mockDevServer.port,
      team.workspaceId,
    );
    expect(created.errors, JSON.stringify(created.errors)).toBeUndefined();

    for (const headers of [
      {},
      { Authorization: 'Bearer invalid.jwt.token' },
      { Cookie: 'token=bad-token' },
    ]) {
      const res = await fetchGateway(`/api/gateway/${ctrlTeam}/gw-team/`, { headers });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: 'Not authenticated' });
    }

    for (const headers of [
      auth(userB.token),
      auth(devNonMember.token),
    ]) {
      for (const name of ['gw-team', 'nonexistent-gw']) {
        const res = await fetchGateway(`/api/gateway/${ctrlTeam}/${name}/`, { headers });
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: 'Forbidden' });
      }
    }

    const okRes = await fetchGateway(`/api/gateway/${ctrlTeam}/gw-team/`, {
      headers: { Cookie: `token=${devMember.token}` },
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toContain('Mock dev server');

    const missing = await fetchGateway(`/api/gateway/${ctrlTeam}/no-such/`, {
      headers: { Cookie: `token=${devMember.token}` },
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'Gateway not found or not active' });
  }, 20_000);

  it.skipIf(!HAS_MONGO)('API-APV6: legacy personal controller.workspaceId == null fallback limited to owner + personal global workspace', async () => {
    const noHeader = await fetchGateway(`/api/gateway/${ctrlLegacyNullWs}/null-ws-gw/`, {
      headers: auth(userA.token),
    });
    expect(noHeader.status).toBe(200);

    const personalGlobal = await fetchGateway(`/api/gateway/${ctrlLegacyNullWs}/null-ws-gw/`, {
      headers: auth(userA.token, { 'X-Workspace-Id': userAPersonalGlobalWs }),
    });
    expect(personalGlobal.status).toBe(200);

    const teamWs = await fetchGateway(`/api/gateway/${ctrlLegacyNullWs}/null-ws-gw/`, {
      headers: auth(userA.token, { 'X-Workspace-Id': team.workspaceId }),
    });
    expect(teamWs.status).toBe(403);
    expect(await teamWs.json()).toEqual({ error: 'Forbidden' });

    const preview = await issuePreviewToken(userA.token, {
      controllerId: ctrlLegacyNullWs,
      gatewayName: 'null-ws-gw',
    });
    const previewRes = await fetchGateway(
      `/api/gateway/${ctrlLegacyNullWs}/null-ws-gw/?__zag_preview=1&__zag_pt=${preview.token}`,
      { headers: auth(userA.token) },
    );
    expect(previewRes.status).toBe(200);

    const other = await fetchGateway(`/api/gateway/${ctrlLegacyNullWs}/null-ws-gw/`, {
      headers: auth(userB.token),
    });
    expect(other.status).toBe(403);
    const otherToken = await createGatewayPreviewTokenGql(userB.token, {
      controllerId: ctrlLegacyNullWs,
      gatewayName: 'null-ws-gw',
    });
    expect(otherToken.errors?.[0]?.message).toBe('Controller not found');
  }, 20_000);

  it('API-APV7: X-Workspace-Id and preview token are serially orthogonal; token cannot be forged or reused', async () => {
    const ptDev = await issuePreviewToken(
      devMember.token,
      { controllerId: ctrlTeam, gatewayName: 'gw-team' },
      team.workspaceId,
    );
    const base = `/api/gateway/${ctrlTeam}`;

    const onlyFlag = await fetchGateway(`${base}/gw-team/?__zag_preview=1`, {
      headers: auth(devMember.token),
    });
    expect(onlyFlag.status).toBe(403);
    expect(await onlyFlag.json()).toEqual({ error: 'Invalid preview token' });

    const loginJwt = await fetchGateway(
      `${base}/gw-team/?__zag_preview=1&__zag_pt=${userA.token}`,
      { headers: auth(devMember.token) },
    );
    expect(loginJwt.status).toBe(403);
    expect(await loginJwt.json()).toEqual({ error: 'Invalid preview token' });

    const otherMember = await fetchGateway(
      `${base}/gw-team/?__zag_preview=1&__zag_pt=${ptDev.token}`,
      { headers: auth(adminUser.token) },
    );
    expect(otherMember.status).toBe(403);
    expect(await otherMember.json()).toEqual({ error: 'Invalid preview token' });

    const otherGateway = await fetchGateway(
      `${base}/gw-other/?__zag_preview=1&__zag_pt=${ptDev.token}`,
      { headers: auth(devMember.token) },
    );
    expect(otherGateway.status).toBe(403);
    expect(await otherGateway.json()).toEqual({ error: 'Invalid preview token' });

    const wrongWorkspace = await fetchGateway(
      `${base}/gw-team/?__zag_preview=1&__zag_pt=${ptDev.token}`,
      { headers: auth(devMember.token, { 'X-Workspace-Id': team.globalWorkspaceId }) },
    );
    expect(wrongWorkspace.status).toBe(403);

    const tampered = `${ptDev.token.slice(0, -4)}${ptDev.token.endsWith('aaaa') ? 'bbbb' : 'aaaa'}`;
    const tamperedRes = await fetchGateway(
      `${base}/gw-team/?__zag_preview=1&__zag_pt=${tampered}`,
      { headers: auth(devMember.token, { 'X-Workspace-Id': team.workspaceId }) },
    );
    expect(tamperedRes.status).toBe(403);
    expect(await tamperedRes.json()).toEqual({ error: 'Invalid preview token' });

    const headerForm = await fetchGateway(`${base}/gw-team/`, {
      headers: auth(devMember.token, {
        'X-Zag-Preview': '1',
        'X-Zag-Preview-Token': ptDev.token,
      }),
    });
    expect(headerForm.status).toBe(200);
    const headerHtml = await headerForm.text();
    expect(headerHtml).toContain('data-zag-inspector="1"');
    expect(headerHtml).toContain('zag-inspector.js');
  }, 20_000);

  it('API-APV8: normal access is zero-intrusion; authenticated preview injects script and relaxes headers only for preview', async () => {
    const beforeNormal = mockDevServer.requests.length;
    const normal = await fetchGateway(`/api/gateway/${ctrlModern}/app-main/`, {
      headers: auth(userA.token, { Cookie: `token=${userA.token}; app=1` }),
    });
    expect(normal.status).toBe(200);
    const normalUpstream = mockDevServer.requests.slice(beforeNormal).find((r) => !r.upgrade);
    expect(normalUpstream?.headers.authorization).toBeUndefined();
    expect(normalUpstream?.headers.cookie).toBe('app=1');
    expect(await normal.text()).toBe(mockDevServer.html);
    expect(normal.headers.get('x-frame-options')).toBe('DENY');
    expect(normal.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(normal.headers.get('etag')).toBe('"v1"');
    expect(normal.headers.get('cache-control')).toBe('public, max-age=3600');

    const issued = await issuePreviewToken(userA.token, {
      controllerId: ctrlModern,
      gatewayName: 'app-main',
    });
    const preview = await fetchGateway(
      `/api/gateway/${ctrlModern}/app-main/?__zag_preview=1&__zag_pt=${issued.token}`,
      { headers: auth(userA.token) },
    );
    expect(preview.status).toBe(200);
    expect(preview.headers.get('x-frame-options')).toBeNull();
    expect(preview.headers.get('etag')).toBeNull();
    expect(preview.headers.get('referrer-policy')).toBe('same-origin');
    expect(preview.headers.get('cache-control')).toBe('private, no-store');
    const csp = preview.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toContain("frame-ancestors 'none'");
    expect(csp).toMatch(/script-src[^;]*'self'/);
    const html = await preview.text();
    const expectedScript =
      `<script src="/api/gateway-assets/zag-inspector.js?v=1" data-zag-inspector="1" ` +
      `data-zag-token="${issued.previewNonce}" data-zag-base-path="/api/gateway/${ctrlModern}/app-main/"></script>`;
    expect(html).toContain(`${expectedScript}</body>`);
    expect(html.indexOf('data-zag-inspector')).toBeLessThan(html.lastIndexOf('</body>'));
    expect(preview.headers.get('content-length')).toBe(String(Buffer.byteLength(html, 'utf8')));
  }, 20_000);

  it('API-APV9: preview passes non-HTML untouched and decompresses upstream gzip HTML before injection', async () => {
    const issued = await issuePreviewToken(userA.token, {
      controllerId: ctrlModern,
      gatewayName: 'app-main',
    });
    const query = `__zag_preview=1&__zag_pt=${issued.token}`;

    const jsonRes = await fetchGateway(`/api/gateway/${ctrlModern}/app-main/api/data?${query}`, {
      headers: auth(userA.token),
    });
    expect(jsonRes.status).toBe(200);
    const jsonText = await jsonRes.text();
    expect(jsonText).toBe('{"ok":true}');
    expect(jsonText).not.toContain('zag-inspector');

    const binRes = await fetchGateway(`/api/gateway/${ctrlModern}/app-main/binary?${query}`, {
      headers: auth(userA.token),
    });
    expect(binRes.status).toBe(200);
    expect(Buffer.from(await binRes.arrayBuffer())).toEqual(PNG_BYTES);

    const gzipRes = await fetchGateway(`/api/gateway/${ctrlModern}/app-main/gzip-html?${query}`, {
      headers: auth(userA.token),
    });
    expect(gzipRes.status).toBe(200);
    expect(gzipRes.headers.get('content-encoding')).toBeNull();
    const gzipText = await gzipRes.text();
    expect(gzipText).toContain('zag-inspector.js');
    expect(gzipText).toContain('Mock dev server');
  }, 20_000);

  it('API-APV10: zag-inspector.js endpoint requires login and serves lightweight script', async () => {
    const anon = await fetchGateway('/api/gateway-assets/zag-inspector.js');
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ error: 'Not authenticated' });

    const bearer = await fetchGateway('/api/gateway-assets/zag-inspector.js', {
      headers: auth(userA.token),
    });
    expect(bearer.status).toBe(200);
    expect(bearer.headers.get('content-type')).toContain('application/javascript');
    expect(bearer.headers.get('x-content-type-options')).toBe('nosniff');
    expect(bearer.headers.get('cache-control')).toContain('private');
    const script = await bearer.text();
    expect(script.length).toBeGreaterThan(0);
    expect(Buffer.byteLength(script, 'utf8')).toBeLessThanOrEqual(25 * 1024);
    expect(script).toContain('zag:setInspectMode');
    expect(script).toContain('history.replaceState');

    const cookie = await fetchGateway('/api/gateway-assets/zag-inspector.js?v=1', {
      headers: { Cookie: `token=${userA.token}` },
    });
    expect(cookie.status).toBe(200);
  });

  it('API-APV11: no-slash GET/HEAD 302 normalization keeps query; upstream path/query strip internal params', async () => {
    const anon = await fetchGateway(`/api/gateway/${ctrlModern}/app-main`, { redirect: 'manual' });
    expect(anon.status).toBe(401);

    const crossTenant = await fetchGateway(`/api/gateway/${ctrlModern}/app-main`, {
      redirect: 'manual',
      headers: auth(userB.token),
    });
    expect(crossTenant.status).toBe(403);

    const issued = await issuePreviewToken(userA.token, {
      controllerId: ctrlModern,
      gatewayName: 'app-main',
    });
    const redirect = await fetchGateway(
      `/api/gateway/${ctrlModern}/app-main?foo=1&__zag_preview=1&__zag_pt=${issued.token}`,
      { redirect: 'manual', headers: auth(userA.token) },
    );
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get('location')).toBe(
      `/api/gateway/${ctrlModern}/app-main/?foo=1&__zag_preview=1&__zag_pt=${issued.token}`,
    );

    const head = await fetchGateway(`/api/gateway/${ctrlModern}/app-main?a=2`, {
      method: 'HEAD',
      redirect: 'manual',
      headers: auth(userA.token),
    });
    expect(head.status).toBe(302);
    expect(head.headers.get('location')).toBe(`/api/gateway/${ctrlModern}/app-main/?a=2`);

    const before = mockDevServer.requests.length;
    const subPathRes = await fetchGateway(
      `/api/gateway/${ctrlModern}/app-main/app/page?import&raw&q=a%20b&__zag_preview=1&__zag_pt=${issued.token}`,
      { headers: auth(userA.token, { Cookie: `token=${userA.token}; app=1` }) },
    );
    expect(subPathRes.status).toBe(200);
    expect(await subPathRes.text()).toContain('zag-inspector.js');
    const upstreamReq = mockDevServer.requests.slice(before).find((r) => !r.upgrade);
    expect(upstreamReq?.url).toBe('/app/page?import&raw&q=a%20b');
    expect(upstreamReq?.headers['x-zag-preview']).toBeUndefined();
    expect(upstreamReq?.headers['x-zag-preview-token']).toBeUndefined();
    expect(upstreamReq?.headers.authorization).toBeUndefined();
    expect(upstreamReq?.headers.cookie).toBe('app=1');
  }, 20_000);

  it('API-APV12: POST JSON body passthrough (router before express.json), no-slash POST proxy and /stream compression exemption', async () => {
    const body = '{"hello":"world","n":42}';
    const echoRes = await fetchGateway(`/api/gateway/${ctrlModern}/app-main/echo?k=v`, {
      method: 'POST',
      headers: auth(userA.token, { 'Content-Type': 'application/json' }),
      body,
    });
    expect(echoRes.status).toBe(200);
    const echoed = await echoRes.json();
    expect(echoed.url).toBe('/echo?k=v');
    expect(echoed.contentType).toBe('application/json');
    expect(echoed.body).toBe(body);

    const rootPost = await fetchGateway(`/api/gateway/${ctrlModern}/app-main`, {
      method: 'POST',
      redirect: 'manual',
      headers: auth(userA.token, { 'Content-Type': 'application/json' }),
      body: '{"root":true}',
    });
    expect(rootPost.status).toBe(200);
    expect(await rootPost.text()).toBe('root-post');

    const streamRes = await fetchGateway(`/api/gateway/${ctrlModern}/app-main/api/stream`, {
      headers: auth(userA.token, { 'Accept-Encoding': 'gzip, br' }),
    });
    expect(streamRes.status).toBe(200);
    expect(streamRes.headers.get('content-encoding')).toBeNull();
    expect(await streamRes.text()).toBe(STREAM_BODY);
  }, 20_000);

  it('API-APV13: modern concurrent HTTP (no cross-talk), binary/multi-value headers, 20MiB limit and dead port 502', async () => {
    const ids = ['1', '2', '3', '4', '5', '6'];
    const delays = [500, 150, 150, 150, 150, 150];
    const startedAt = Date.now();
    const results = await Promise.all(
      ids.map(async (id, index) => {
        const res = await fetchGateway(
          `/api/gateway/${ctrlModern}/app-main/slow?ms=${delays[index]}&id=${id}`,
          { headers: auth(userA.token) },
        );
        return { id, status: res.status, body: await res.text() };
      }),
    );
    const elapsed = Date.now() - startedAt;
    for (const result of results) {
      expect(result.status).toBe(200);
      expect(result.body).toBe(result.id);
    }
    expect(elapsed).toBeLessThan(950);

    const binRes = await fetchGateway(`/api/gateway/${ctrlModern}/app-main/binary`, {
      headers: auth(userA.token),
    });
    expect(binRes.status).toBe(200);
    expect(Buffer.from(await binRes.arrayBuffer())).toEqual(PNG_BYTES);
    const cookies = binRes.headers.getSetCookie();
    expect(cookies).toContain('a=1');
    expect(cookies).toContain('b=2');

    const hugeRes = await fetchGateway(`/api/gateway/${ctrlModern}/app-main/huge`, {
      headers: auth(userA.token),
    });
    expect(hugeRes.status).toBe(502);

    const deadRes = await fetchGateway(`/api/gateway/${ctrlModern}/dead-port/`, {
      headers: auth(userA.token),
    });
    expect(deadRes.status).toBe(502);
  }, 40_000);

  it('API-APV14: legacy agent-gear auto-creates tunnel on demand and serializes concurrent requests FIFO without cross-talk', async () => {
    await fakeLegacy.reconnect();
    const createBase = fakeLegacy.createEvents.length;
    const dataBase = fakeLegacy.dataEvents.length;
    const timelineBase = fakeLegacy.timeline.length;

    const ids = ['A', 'B', 'C'];
    const results = await Promise.all(
      ids.map(async (id) => {
        const res = await fetchGateway(`/api/gateway/${ctrlLegacy}/legacy-app/echo-id/${id}`, {
          headers: auth(userA.token),
        });
        return { id, status: res.status, body: await res.text() };
      }),
    );
    for (const result of results) {
      expect(result.status).toBe(200);
      expect(result.body).toBe(result.id);
    }

    await waitFor(
      () => fakeLegacy.timeline.length >= timelineBase + 6,
      5_000,
      'legacy timeline',
    );
    const timeline = fakeLegacy.timeline.slice(timelineBase);
    expect(timeline.map((item) => item.type)).toEqual([
      'data', 'response', 'data', 'response', 'data', 'response',
    ]);
    expect(fakeLegacy.createEvents.length - createBase).toBe(1);
    expect(fakeLegacy.dataEvents.length - dataBase).toBe(3);
  }, 30_000);

  it('API-APV15: WS Upgrade auth/authorization 401/403/403/404 without gateway-name leak', async () => {
    const wsUrl = (controllerId: string, name: string) =>
      `${WS_BASE}/api/gateway/${controllerId}/${name}/hmr`;

    const anon = await openRawWsUpgrade(wsUrl(ctrlModern, 'app-main'), {});
    expect(anon.upgraded).toBe(false);
    expect(anon.statusCode).toBe(401);

    const crossTenant = await openRawWsUpgrade(wsUrl(ctrlModern, 'app-main'), auth(userB.token));
    expect(crossTenant.upgraded).toBe(false);
    expect(crossTenant.statusCode).toBe(403);

    const noWorkspace = await openRawWsUpgrade(wsUrl(ctrlTeam, 'gw-team'), auth(devNonMember.token));
    expect(noWorkspace.upgraded).toBe(false);
    expect(noWorkspace.statusCode).toBe(403);

    const missingGateway = await openRawWsUpgrade(
      wsUrl(ctrlModern, 'no-such'),
      auth(userA.token),
    );
    expect(missingGateway.upgraded).toBe(false);
    expect(missingGateway.statusCode).toBe(404);
  }, 20_000);

  it('API-APV16: modern WS/HMR relays text/binary frames, subprotocol, symmetric close and one-way Redis channels', async () => {
    let observer: { events: { c2s: Array<Record<string, any>>; s2c: Array<Record<string, any>> }; stop: () => Promise<void> } | null = null;
    if (HAS_REDIS) {
      const { redis } = await import('../support/control-plane.js');
      const sub = redis().duplicate();
      const events = { c2s: [] as Array<Record<string, any>>, s2c: [] as Array<Record<string, any>> };
      sub.on('message', (channel: string, message: string) => {
        try {
          const parsed = JSON.parse(message) as Record<string, any>;
          if (channel === 'port-forward:ws:c2s') events.c2s.push(parsed);
          if (channel === 'port-forward:ws:s2c') events.s2c.push(parsed);
        } catch {
          // ignore
        }
      });
      try {
        await sub.subscribe('port-forward:ws:c2s', 'port-forward:ws:s2c');
        observer = {
          events,
          async stop() {
            try {
              await sub.unsubscribe('port-forward:ws:c2s', 'port-forward:ws:s2c');
            } catch {
              // ignore
            }
            sub.disconnect();
          },
        };
      } catch {
        observer = null;
        sub.disconnect();
      }
    }

    const wsUrl = `${WS_BASE}/api/gateway/${ctrlModern}/app-main/hmr?token=abc&import&raw&q=a%20b&__zag_preview=1`;
    const beforeHmr = mockDevServer.hmrRequests.length;
    const result = await openRawWsUpgrade(
      wsUrl,
      { Cookie: `token=${userA.token}; app=1`, Authorization: `Bearer ${userA.token}` },
      ['vite-hmr'],
    );
    try {
      expect(result.upgraded).toBe(true);
      expect(result.protocol).toBe('vite-hmr');
      const ws = result.ws!;
      const hmrRequest = mockDevServer.hmrRequests.at(-1);
      expect(mockDevServer.hmrRequests.length).toBeGreaterThan(beforeHmr);
      expect(hmrRequest?.url).toBe('/hmr?token=abc&import&raw&q=a%20b');
      expect(hmrRequest?.headers['sec-websocket-protocol']).toContain('vite-hmr');
      expect(hmrRequest?.headers.authorization).toBeUndefined();
      expect(hmrRequest?.headers.cookie).toBe('app=1');

      const received: Array<{ data: Buffer; isBinary: boolean }> = [];
      ws.on('message', (data, isBinary) => {
        received.push({ data: Buffer.from(data as Buffer), isBinary });
      });
      const binaryPayload = Buffer.from([0, 1, 2, 255]);
      ws.send('{"type":"ping"}');
      ws.send(binaryPayload);
      await waitFor(() => received.length >= 2, 5_000, 'ws echoes');
      const textEcho = received.find((item) => !item.isBinary);
      const binaryEcho = received.find((item) => item.isBinary);
      expect(textEcho?.data.toString('utf8')).toBe('{"type":"ping"}');
      expect(binaryEcho?.data).toEqual(binaryPayload);

      const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
      ws.close(1000, 'bye');
      await closed;
      await waitFor(
        () => mockDevServer.wsCloseEvents.some((event) => event.url === '/hmr?token=abc&import&raw&q=a%20b'),
        5_000,
        'upstream ws close',
      );
      await sleep(200);

      if (observer) {
        const { c2s, s2c } = observer.events;
        const c2sTypes = new Set(c2s.map((m) => m.type));
        const s2cTypes = new Set(s2c.map((m) => m.type));
        expect([...c2sTypes].every((type) => ['open', 'data', 'close'].includes(String(type)))).toBe(true);
        expect([...s2cTypes].every((type) => ['opened', 'data', 'close'].includes(String(type)))).toBe(true);
        expect(c2sTypes.has('open')).toBe(true);
        expect(c2sTypes.has('data')).toBe(true);
        expect(c2sTypes.has('close')).toBe(true);
        expect(s2cTypes.has('opened')).toBe(true);
        expect(s2cTypes.has('data')).toBe(true);
        expect(s2cTypes.has('close')).toBe(true);
        expect(c2s.length).toBeLessThan(20);
        expect(s2c.length).toBeLessThan(20);
      }
    } finally {
      await observer?.stop();
      try {
        result.ws?.terminate();
      } catch {
        // ignore
      }
    }
  }, 25_000);

  it('API-APV17: WS degradation (legacy 501 immediate, offline 502 timeout, concurrency limit 16 and release)', async () => {
    const legacyWsUrl = `${WS_BASE}/api/gateway/${ctrlLegacy}/legacy-app/hmr`;
    const startedAt = Date.now();
    const legacyResult = await openRawWsUpgrade(legacyWsUrl, auth(userA.token));
    expect(legacyResult.upgraded).toBe(false);
    expect(legacyResult.statusCode).toBe(501);
    expect(`${legacyResult.body ?? ''} ${JSON.stringify(legacyResult.responseHeaders ?? {})}`).toContain(
      'WS_PROXY_UNSUPPORTED',
    );
    expect(Date.now() - startedAt).toBeLessThan(1500);

    const legacyHttp = await fetchGateway(`/api/gateway/${ctrlLegacy}/legacy-app/`, {
      headers: auth(userA.token),
    });
    expect(legacyHttp.status).toBe(200);
    expect(await legacyHttp.text()).toBe('ok');

    const fakeOffline = await registerGatewayFakeController({ token: userA.token, mode: 'modern' });
    extraControllers.push(fakeOffline);
    const offlineGw = await createGateway(
      userA.token,
      fakeOffline.controllerId,
      'offline-gw',
      mockDevServer.port,
    );
    expect(offlineGw.errors, JSON.stringify(offlineGw.errors)).toBeUndefined();
    fakeOffline.stop();
    extraControllers.splice(extraControllers.indexOf(fakeOffline), 1);
    await waitFor(
      async () => (await controllerStatus(fakeOffline.controllerId, userA.token)) === 'offline',
      10_000,
      'offline controller status',
    );
    const offlineResult = await openRawWsUpgrade(
      `${WS_BASE}/api/gateway/${fakeOffline.controllerId}/offline-gw/hmr`,
      auth(userA.token),
    );
    expect(offlineResult.upgraded).toBe(false);
    expect(offlineResult.statusCode).toBe(502);

    const modernWsUrl = `${WS_BASE}/api/gateway/${ctrlModern}/app-main/hmr`;
    const openConnections: Awaited<ReturnType<typeof openRawWsUpgrade>>[] = [];
    try {
      for (let i = 0; i < 16; i++) {
        const opened = await openRawWsUpgrade(modernWsUrl, auth(userA.token));
        expect(opened.upgraded, `connection ${i + 1}`).toBe(true);
        openConnections.push(opened);
      }
      const seventeenth = await openRawWsUpgrade(modernWsUrl, auth(userA.token));
      expect(seventeenth.upgraded).toBe(false);
      expect(seventeenth.statusCode).toBe(429);

      const first = openConnections[0]!.ws!;
      const closed = new Promise<void>((resolve) => first.once('close', () => resolve()));
      first.close(1000);
      await closed;
      await sleep(250);
      const replacement = await openRawWsUpgrade(modernWsUrl, auth(userA.token));
      expect(replacement.upgraded).toBe(true);
      openConnections.push(replacement);
    } finally {
      for (const connection of openConnections) {
        try {
          connection.ws?.close(1000);
        } catch {
          // ignore
        }
      }
      await sleep(200);
    }
  }, 35_000);

  it('API-APV18: platform MCP gateway-exposure-guidance updated and MCP create shares controller-level limit', async () => {
    const fakeMcp = await registerGatewayFakeController({
      token: adminUser.token,
      mode: 'modern',
      workspaceId: team.workspaceId,
    });
    extraControllers.push(fakeMcp);
    for (let i = 1; i <= 4; i++) {
      const res = await createGateway(
        adminUser.token,
        fakeMcp.controllerId,
        `mcp-${i}`,
        mockDevServer.port,
        team.workspaceId,
      );
      expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
    }
    const session = await createSessionForController(
      fakeMcp,
      devMember.token,
      fakeMcp.controllerId,
      { workspaceHeaders: { 'x-workspace-id': team.workspaceId } },
    );
    createdSessions.push({ id: session.sessionId, token: devMember.token });
    expect(session.mcpToken).toBeTruthy();

    const resources = await relayMcpJsonRpc(
      fakeMcp,
      session.sessionId,
      session.mcpToken,
      'agent-gateway-tools',
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'resources/read',
        params: { uri: 'zag://agent-gateway-tools/prompt/gateway-exposure-guidance' },
      },
    );
    expect(resources.status).toBe(200);
    const promptText = String(resources.body?.result?.contents?.[0]?.text ?? '');
    expect(promptText).toContain('403');
    expect(promptText).toContain('跨租户');
    expect(promptText).toContain('跨工作区');
    expect(promptText).toContain('WebSocket / HMR 透传');
    expect(promptText).toContain('hmr: false');
    expect(promptText).toContain('旧版控制器');
    expect(promptText).toContain('base');
    expect(promptText).toContain('allowedHosts');
    expect(promptText).toContain('禁止自行拼接');

    const fifth = await relayMcpJsonRpc(
      fakeMcp,
      session.sessionId,
      session.mcpToken,
      'agent-gateway-tools',
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'gateway_create_endpoint', arguments: { name: 'mcp-5', port: mockDevServer.port } },
      },
    );
    expect(fifth.status).toBe(200);
    expect(fifth.body?.result?.isError).toBeFalsy();
    const fifthParsed = JSON.parse(String(fifth.body?.result?.content?.[0]?.text ?? '{}'));
    expect(fifthParsed).toMatchObject({
      name: 'mcp-5',
      port: mockDevServer.port,
      status: 'active',
      basePath: `/api/gateway/${fakeMcp.controllerId}/mcp-5/`,
    });
    expect(fifthParsed.endpoint).toContain(`/api/gateway/${fakeMcp.controllerId}/mcp-5/`);

    const sixth = await relayMcpJsonRpc(
      fakeMcp,
      session.sessionId,
      session.mcpToken,
      'agent-gateway-tools',
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'gateway_create_endpoint', arguments: { name: 'mcp-6', port: mockDevServer.port } },
      },
    );
    expect(sixth.status).toBe(200);
    expect(sixth.body?.result?.isError).toBe(true);
    const sixthParsed = JSON.parse(String(sixth.body?.result?.content?.[0]?.text ?? '{}'));
    expect(sixthParsed.message).toBe('Maximum 5 gateways per controller');
  }, 40_000);
});
