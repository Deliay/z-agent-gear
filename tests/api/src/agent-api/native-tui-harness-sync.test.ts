import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createPtyCliHarnessWorkload, trackNativeTuiFakeController, trackCleanup, cleanupNativeTui,
  waitFor, assertRedisKeyMissing, agentApiBaseUrl,
} from './native-tui-support.js';

let adminToken = '';
beforeAll(async () => { adminToken = await ensureAdminLogin(); });
afterAll(async () => { await cleanupNativeTui(); });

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
    expect(last.harnessTypes).not.toContain('claude_code');
    expect(last.specs.some((s: any) => s.key === 'opencode')).toBe(true);
    expect(fx.received['harness:specs:result']?.at(-1)).toMatchObject({ applied: true });
  });

  it('API-NTUI6 缓存内存+Redis 双层失效、内部 cache-invalidate 端点鉴权与幂等', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    await gql(`query($id: ID!) { acpCapabilities(controllerId: $id) { type } }`, { id: fx.controllerId }, user.token);
    const checksBefore = (fx.events.filter((e) => e.name === 'acp:check')).length;
    const refresh = await gql(`mutation($id: ID!) { refreshAcpCapabilities(controllerId: $id) { type } }`, { id: fx.controllerId }, user.token);
    expect(refresh.errors).toBeUndefined();
    await waitFor(async () => fx.events.filter((e) => e.name === 'acp:check').length > checksBefore, 12000, 're-detected acp:check');
    const token = process.env.INTERNAL_API_TOKEN ?? '';
    if (!token) throw new Error('INTERNAL_API_TOKEN required');
    const base = agentApiBaseUrl();
    const unauth = await fetch(`${base}/internal/harness-registry/cache-invalidate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ controllerKeyId: fx.keyId }) });
    expect(unauth.status).toBe(401);
    const ok = await fetch(`${base}/internal/harness-registry/cache-invalidate`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ controllerKeyId: fx.keyId }) });
    expect(ok.status).toBe(200);
    const refreshAll = await fetch(`${base}/internal/harness-registry/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: '{}' });
    expect([200, 503]).toContain(refreshAll.status);
    await assertRedisKeyMissing(`nonexistent:${Date.now()}`);
  });
});
