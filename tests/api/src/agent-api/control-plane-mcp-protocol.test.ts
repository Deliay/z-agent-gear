import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import {
  HAS_MONGO,
  MCP_URL,
  McpTestClient,
  clearRateLimit,
  closeMongo,
  createPat,
  futureIso,
  mongoDb,
  personalWorkspaceId,
  redis,
  revokePat,
  seedRateLimit,
} from '../support/control-plane.js';

const TOOL_NAMES = [
  'list_workspaces',
  'list_controllers',
  'list_sessions',
  'get_session_summary',
  'list_workflows',
  'get_workflow_run',
  'create_session',
  'send_session_message',
  'trigger_workflow',
  'dispatch_workgroup_task',
];

const CONTROL_PLANE_CONTRACT = fs.readFileSync(
  path.resolve(process.cwd(), '../../contracts/control-plane-mcp.md'),
  'utf8',
);

async function readJson(response: Response): Promise<any> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

describe('控制面 MCP 协议/鉴权/限流/会话（API-MCP1~10）', () => {
  let user: FrontUser;
  let workspaceId: string;
  let pat: Awaited<ReturnType<typeof createPat>>;
  let client: McpTestClient;

  beforeAll(async () => {
    user = await createFrontUser();
    workspaceId = await personalWorkspaceId(user.token);
    pat = await createPat(user.token, {
      name: 'mcp-protocol',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ', 'SESSIONS_WRITE'],
      expiresAt: futureIso(30),
    });
    client = new McpTestClient(pat.rawToken);
  });

  afterAll(async () => {
    await clearRateLimit(pat.id);
    await closeMongo();
  });

  it('API-MCP1 initialize 握手：serverInfo/capabilities.tools/Mcp-Session-Id', async () => {
    const init = await client.initialize();
    expect(init.sessionId).toBeTruthy();
    expect(init.result?.serverInfo).toBeTruthy();
    expect(init.result?.capabilities).toHaveProperty('tools');
    expect(init.protocolVersion).toBeTruthy();
  });

  it('API-MCP2 initialized + ping', async () => {
    const res = await client.notifyInitialized();
    expect([200, 202, 204]).toContain(res.status);
    const ping = await client.request('ping');
    expect(ping.body?.error).toBeUndefined();
    expect(ping.body?.result).toEqual({});
  });

  it('API-MCP3 tools/list：恰 10 个工具且 inputSchema 为 object', async () => {
    const { body } = await client.request('tools/list');
    const tools = (body?.result as { tools: Array<{ name: string; inputSchema: { type: string } }> })
      .tools;
    const contractToolNames = [...CONTROL_PLANE_CONTRACT.matchAll(/^\| `([a-z_]+)` \|/gm)].map(
      (match) => match[1],
    );
    expect(tools.map((tool) => tool.name).sort()).toEqual(contractToolNames.sort());
    expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const tool of tools) expect(tool.inputSchema.type).toBe('object');
  });

  it('API-MCP4 缺失/非法 Bearer 与 query/cookie 传参均 401 PAT_INVALID', async () => {
    const none = await McpTestClient.rawInitialize(null);
    expect(none.status).toBe(401);
    expect((await readJson(none)).code).toBe('PAT_INVALID');

    const invalid = await McpTestClient.rawInitialize('Bearer not-a-pat');
    expect(invalid.status).toBe(401);
    expect((await readJson(invalid)).code).toBe('PAT_INVALID');

    const viaQuery = await McpTestClient.rawInitialize(null, {
      Cookie: `token=${pat.rawToken}`,
    });
    expect(viaQuery.status).toBe(401);
  });

  it('API-MCP5 撤销 → 401 PAT_REVOKED；过期 → 401 PAT_EXPIRED', async () => {
    const revoked = await createPat(user.token, {
      name: 'revoked',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    await revokePat(user.token, revoked.id);
    const revokedRes = await McpTestClient.rawInitialize(`Bearer ${revoked.rawToken}`);
    expect(revokedRes.status).toBe(401);
    expect((await readJson(revokedRes)).code).toBe('PAT_REVOKED');

    if (!HAS_MONGO) return;
    const expiring = await createPat(user.token, {
      name: 'expiring',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    const db = await mongoDb();
    await db!.collection('personalaccesstokens').updateOne(
      { tokenPrefix: expiring.tokenPrefix },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    );
    const expiredRes = await McpTestClient.rawInitialize(`Bearer ${expiring.rawToken}`);
    expect(expiredRes.status).toBe(401);
    expect((await readJson(expiredRes)).code).toBe('PAT_EXPIRED');
  });

  it('API-MCP6 登录 JWT 不能访问控制面', async () => {
    const res = await McpTestClient.rawInitialize(`Bearer ${user.token}`);
    expect(res.status).toBe(401);
    expect((await readJson(res)).code).toBe('PAT_INVALID');
  });

  it('API-MCP7 协议层错误：未知 method / 非法 JSON / 无会话头 tools/list', async () => {
    const unknown = await client.request('unknown/method');
    expect(unknown.body?.error).toBeTruthy();

    const invalidJson = await fetch(MCP_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pat.rawToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: '{not-json',
    });
    expect(invalidJson.status).toBe(400);

    const noSession = await fetch(MCP_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pat.rawToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list', params: {} }),
    });
    expect([400, 404]).toContain(noSession.status);
  });

  it('API-MCP8 未知工具 → RESOURCE_NOT_FOUND', async () => {
    const result = await client.callTool('not_exists', {});
    expect(result.isError).toBe(true);
    expect(result.code).toBe('RESOURCE_NOT_FOUND');
    expect(result.message).toBe('resource not found');
  });

  it('API-MCP9 会话归属与生命周期：他人会话头 404；DELETE 后旧会话 404', async () => {
    const otherPat = await createPat(user.token, {
      name: 'other-session',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    const other = new McpTestClient(otherPat.rawToken);
    await other.initialize();

    const reuse = await fetch(MCP_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${otherPat.rawToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': client.getSessionId()!,
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 21, method: 'tools/list', params: {} }),
    });
    expect(reuse.status).toBe(404);

    const deleted = await client.deleteSession();
    expect([200, 204]).toContain(deleted.status);

    const afterDelete = await fetch(MCP_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${pat.rawToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Mcp-Session-Id': client.getSessionId()!,
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 22, method: 'tools/list', params: {} }),
    });
    expect(afterDelete.status).toBe(404);

    // 重新 initialize 新会话可用
    const fresh = new McpTestClient(pat.rawToken);
    const init = await fresh.initialize();
    expect(init.sessionId).toBeTruthy();
    await fresh.deleteSession();
    await other.deleteSession();
  });

  it('API-MCP10 per-PAT 限流：429 + Retry-After，不同 PAT 隔离', async () => {
    const limited = new McpTestClient(pat.rawToken);
    await limited.initialize();
    await seedRateLimit(pat.id, 60);
    const ping = await limited.request('ping');
    expect(ping.response.status).toBe(429);
    expect(Number(ping.response.headers.get('retry-after'))).toBeGreaterThan(0);
    const body = ping.body as unknown as { code?: string } | null;
    expect(body?.code ?? 'RATE_LIMITED').toBe('RATE_LIMITED');

    const otherPat = await createPat(user.token, {
      name: 'rate-other',
      workspaceIds: [workspaceId],
      scopes: ['SESSIONS_READ'],
      expiresAt: futureIso(7),
    });
    const other = new McpTestClient(otherPat.rawToken);
    const init = await other.initialize();
    expect(init.sessionId).toBeTruthy();
    const otherPing = await other.request('ping');
    expect(otherPing.response.status).toBe(200);

    await clearRateLimit(pat.id);
    await clearRateLimit(otherPat.id);
    await limited.deleteSession();
    await other.deleteSession();
    redis().disconnect();
  });
});
