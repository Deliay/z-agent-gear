import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createPtyCliHarnessWorkload, trackNativeTuiFakeController, trackCleanup, cleanupNativeTui,
  waitFor, agentApiBaseUrl, readRedisJson, redis,
} from './native-tui-support.js';

let adminToken = '';
beforeAll(async () => { adminToken = await ensureAdminLogin(); });
afterAll(async () => { await cleanupNativeTui(); });

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('API-NTUI5~6 Harness 目录同步与能力缓存双层失效', () => {
  it('API-NTUI5 harness:specs 下发装配范围、applied 字段与 Redis 结果键映射', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    await waitFor(async () => (fx.received['harness:specs'] ?? []).length > 0, 10000, 'initial harness:specs');
    const wl = await createPtyCliHarnessWorkload(adminToken);
    trackCleanup(wl.cleanup);
    await waitFor(async () => (fx.received['harness:specs'] ?? []).some((p) => p.specs?.some((s: any) => s.key === wl.harnessKey)), 12000, 'harness:specs after save');
    const last = fx.received['harness:specs']!.at(-1);
    expect(last.harnessTypes).toEqual(last.specs.map((s: any) => s.key));
    for (const key of ['opencode', 'kimi_code', 'deepseek_harness']) expect(last.harnessTypes).toContain(key);
    for (const key of ['claude_code', 'codex', 'github_copilot', 'gemini_cli', 'mimo_code']) expect(last.harnessTypes).not.toContain(key);
    const customSpec = last.specs.find((s: any) => s.key === wl.harnessKey);
    expect(customSpec).toMatchObject({ key: wl.harnessKey, protocolMode: 'PTY_CLI', ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'], hookEnvName: 'MY_CLI_HOOK', tuiAttachCommand: [], command: '', args: [] });
    expect(last.specs.some((s: any) => s.key === 'opencode')).toBe(true);
    for (const spec of last.specs) {
      expect(spec).toHaveProperty('displayName');
      expect(spec).toHaveProperty('probeCommand');
      expect(Array.isArray(spec.args)).toBe(true);
      expect(Array.isArray(spec.tuiAttachCommand)).toBe(true);
      expect(Array.isArray(spec.ptyCliCommand)).toBe(true);
      if (spec.protocolMode === 'ACP') expect(spec.ptyCliCommand).toEqual([]);
      if (spec.protocolMode === 'PTY_CLI') expect(spec.tuiAttachCommand).toEqual([]);
    }
    expect(fx.sent['harness:specs:result']?.at(-1)).toMatchObject({ applied: true });
    const requestId = last.requestId as string;
    const result = await waitFor(async () => await readRedisJson(`harness:specs:${requestId}`), 3000, 'harness specs result key');
    expect(result).toMatchObject({ requestId, success: true, count: last.specs.length });
    const ttl = await redis().ttl(`harness:specs:${requestId}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60);
    // refreshAcpCapabilities 返回前会触发重新同步
    const syncsBeforeRefresh = fx.received['harness:specs']?.length ?? 0;
    const refresh = await gql(`mutation($id: ID!) { refreshAcpCapabilities(controllerId: $id) { type tuiAttachAvailable } }`, { id: fx.controllerId }, user.token);
    expect(refresh.errors).toBeUndefined();
    await waitFor(async () => (fx.received['harness:specs']?.length ?? 0) > syncsBeforeRefresh, 8000, 'sync triggered by refreshAcpCapabilities');
  });

  it('API-NTUI6 缓存内存+Redis 双层失效、内部 cache-invalidate 端点鉴权与幂等', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    await gql(`query($id: ID!) { acpCapabilities(controllerId: $id) { type } }`, { id: fx.controllerId }, user.token);
    const checksBefore = (fx.events.filter((e) => e.name === 'acp:check')).length;
    // 保存新 Harness 后立即查询：缓存（内存+Redis）须失效并重新探测到新条目
    const savedWl = await createPtyCliHarnessWorkload(adminToken, { visibility: 'PUBLIC' });
    trackCleanup(savedWl.cleanup);
    await waitFor(async () => {
      const specs = fx.received['harness:specs']?.at(-1)?.specs ?? [];
      return specs.some((s: any) => s.key === savedWl.harnessKey) ? true : null;
    }, 12000, 'new harness spec synced to controller');
    const capsAfterSave = await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!) { acpCapabilities(controllerId: $id) { type protocolMode tuiAttachAvailable } }`, { id: fx.controllerId }, user.token);
      return r.data?.acpCapabilities?.some((c: any) => c.type === savedWl.harnessKey) ? r.data.acpCapabilities : null;
    }, 15000, 'new harness visible after cache invalidation');
    expect(capsAfterSave.find((c: any) => c.type === savedWl.harnessKey)).toMatchObject({ protocolMode: 'PTY_CLI', tuiAttachAvailable: false });
    expect((fx.events.filter((e) => e.name === 'acp:check')).length).toBeGreaterThan(checksBefore);
    const checksBeforeRefresh = fx.events.filter((e) => e.name === 'acp:check').length;
    const refresh = await gql(`mutation($id: ID!) { refreshAcpCapabilities(controllerId: $id) { type } }`, { id: fx.controllerId }, user.token);
    expect(refresh.errors).toBeUndefined();
    await waitFor(async () => fx.events.filter((e) => e.name === 'acp:check').length > checksBeforeRefresh, 12000, 're-detected acp:check');
    const token = process.env.INTERNAL_API_TOKEN ?? '';
    if (!token) throw new Error('INTERNAL_API_TOKEN required');
    const base = agentApiBaseUrl();
    const unauth = await fetch(`${base}/internal/harness-registry/cache-invalidate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ controllerKeyId: fx.keyId }) });
    expect(unauth.status).toBe(401);
    const wrong = await fetch(`${base}/internal/harness-registry/cache-invalidate`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-token' }, body: JSON.stringify({ controllerKeyId: fx.keyId }) });
    expect(wrong.status).toBe(401);
    const badBody = await fetch(`${base}/internal/harness-registry/cache-invalidate`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' });
    expect([400, 422]).toContain(badBody.status);
    const checksBeforeInvalidate = fx.events.filter((e) => e.name === 'acp:check').length;
    const ok = await fetch(`${base}/internal/harness-registry/cache-invalidate`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ controllerKeyId: fx.keyId }) });
    expect(ok.status).toBe(200);
    // 双层失效：下一次查询重新触发 acp:check
    await gql(`query($id: ID!) { acpCapabilities(controllerId: $id) { type } }`, { id: fx.controllerId }, user.token);
    await waitFor(async () => fx.events.filter((e) => e.name === 'acp:check').length > checksBeforeInvalidate, 8000, 'cache invalidate re-detect');
    const refreshUnauth = await fetch(`${base}/internal/harness-registry/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(refreshUnauth.status).toBe(401);
    const syncsBeforeRefreshAll = fx.received['harness:specs']?.length ?? 0;
    const refreshAll = await fetch(`${base}/internal/harness-registry/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' });
    expect([200, 503]).toContain(refreshAll.status);
    await waitFor(async () => (fx.received['harness:specs']?.length ?? 0) > syncsBeforeRefreshAll, 10000, 'local controller sync on registry refresh');
  });
});
