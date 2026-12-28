import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  adminGql, ensureAdminLogin, gql, createFreshUser, createNativeTuiFakeControllerWithWorkspace,
  createPtyCliHarnessWorkload, configureHarnessTuiAttachCommand, trackNativeTuiFakeController,
  trackCleanup, cleanupNativeTui, mongoDb, waitFor,
} from '../agent-api/native-tui-support.js';

let adminToken = '';
const cleanupWorkloads: Array<() => Promise<void>> = [];

beforeAll(async () => {
  adminToken = await ensureAdminLogin();
});
afterAll(async () => {
  for (const fn of cleanupWorkloads.splice(0).reverse()) await fn().catch(() => undefined);
  await cleanupNativeTui();
});

const CONFIGS = `query { adminHarnessConfigs { harnessKey displayName source compactCommand protocolMode tuiAttachCommand ptyCliCommand hookEnvName updatedAt } }`;

describe('API-NTUI1~4 管理端 Harness/Workload 配置与目录', () => {
  it('API-NTUI1 未认证拒绝 + adminHarnessConfigs 读模型全集与默认值', async () => {
    const anon = await adminGql(CONFIGS);
    expect(anon.errors?.[0]?.message).toBe('Not authenticated');
    const wl = await createPtyCliHarnessWorkload(adminToken);
    cleanupWorkloads.push(wl.cleanup);
    const acpKey = `qa_acp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 32);
    const acpWl = await adminGql<any>(`mutation($input: CreateCloudWorkloadInput!) { adminCreateCloudWorkload(input: $input) { id harnessKey } }`, {
      input: { name: `QA ACP ${acpKey}`, initScript: 'echo ok', workloadKind: 'HARNESS', harnessKey: acpKey, acpCommand: 'qa-acp', acpArgs: [], visibility: 'PUBLIC' },
    }, adminToken);
    expect(acpWl.errors).toBeUndefined();
    cleanupWorkloads.push(async () => { await adminGql(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id: acpWl.data.adminCreateCloudWorkload.id }, adminToken); });
    const res = await adminGql<any>(CONFIGS, undefined, adminToken);
    expect(res.errors).toBeUndefined();
    const byKey = new Map(res.data!.adminHarnessConfigs.map((c: any) => [c.harnessKey, c]));
    for (const key of ['opencode', 'kimi_code', 'deepseek_harness', 'claude_code', 'codex', 'github_copilot', 'gemini_cli', 'mimo_code']) {
      expect(byKey.has(key)).toBe(true);
      const row = byKey.get(key) as any;
      expect(typeof row.displayName).toBe('string');
      expect(row.displayName.length).toBeGreaterThan(0);
      expect(typeof row.updatedAt).toBe('string');
    }
    for (const key of ['claude_code', 'codex', 'github_copilot', 'gemini_cli', 'mimo_code']) {
      expect(byKey.get(key)).toMatchObject({ source: 'BUILTIN', protocolMode: 'ACP', tuiAttachCommand: [], ptyCliCommand: [], hookEnvName: null });
    }
    expect(byKey.get('opencode')).toMatchObject({ source: 'BUILTIN', protocolMode: 'ACP', tuiAttachCommand: [], ptyCliCommand: [], hookEnvName: null });
    expect(byKey.get(wl.harnessKey)).toMatchObject({ protocolMode: 'PTY_CLI', ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'], hookEnvName: 'MY_CLI_HOOK', tuiAttachCommand: [] });
    expect(byKey.get(acpKey)).toMatchObject({ protocolMode: 'ACP', compactCommand: '/compact', tuiAttachCommand: [], ptyCliCommand: [], hookEnvName: null });
  });

  it('API-NTUI2 upsertHarnessConfig 字段级语义与校验矩阵', async () => {
    const noAcp = await createPtyCliHarnessWorkload(adminToken);
    cleanupWorkloads.push(noAcp.cleanup);
    const rejectFlip = await adminGql<any>(`mutation { upsertHarnessConfig(harnessKey: "${noAcp.harnessKey}", compactCommand: "/compact", runtime: { protocolMode: ACP, ptyCliCommand: [], hookEnvName: null, tuiAttachCommand: ["x"] }) { harnessKey } }`, undefined, adminToken);
    expect(rejectFlip.errors?.[0]?.message).toBe('acp command is required');
    const afterReject = await adminGql<any>(CONFIGS, undefined, adminToken);
    expect(afterReject.data.adminHarnessConfigs.find((c: any) => c.harnessKey === noAcp.harnessKey)).toMatchObject({ protocolMode: 'PTY_CLI', tuiAttachCommand: [] });
    const db = await mongoDb();
    const rejectRow = await db!.collection('cloudworkloads').findOne({ harnessKey: noAcp.harnessKey });
    expect(rejectRow).toMatchObject({ protocolMode: 'PTY_CLI', acpCommand: null, ptyCliCommand: ['fake-cli', '--cwd={{cwd}}'], hookEnvName: 'MY_CLI_HOOK' });
    const wl = await createPtyCliHarnessWorkload(adminToken, { acpCommand: 'qa-acp' });
    cleanupWorkloads.push(wl.cleanup);
    await configureHarnessTuiAttachCommand(adminToken, 'claude_code', ['claude-agent-acp', '--resume={{acpSessionId}}', '--cwd={{cwd}}']);
    let res = await adminGql<any>(CONFIGS, undefined, adminToken);
    expect(res.data.adminHarnessConfigs.find((c: any) => c.harnessKey === 'claude_code').tuiAttachCommand).toEqual(['claude-agent-acp', '--resume={{acpSessionId}}', '--cwd={{cwd}}']);
    await configureHarnessTuiAttachCommand(adminToken, 'claude_code', []);
    const badPty = await adminGql(`mutation { upsertHarnessConfig(harnessKey: "${wl.harnessKey}", compactCommand: "/compact", runtime: { tuiAttachCommand: ["x"] }) { harnessKey } }`, undefined, adminToken);
    expect(badPty.errors?.[0]?.message).toBe('tui attach command is not allowed for pty cli mode');
    const preset = await adminGql(`mutation { upsertHarnessConfig(harnessKey: "opencode", compactCommand: "/compact", runtime: { protocolMode: PTY_CLI }) { harnessKey } }`, undefined, adminToken);
    expect(preset.errors?.[0]?.message).toBe('preset harness protocol mode is immutable');
    const reserved = await adminGql(`mutation { upsertHarnessConfig(harnessKey: "codex", compactCommand: "/compact", runtime: { protocolMode: PTY_CLI }) { harnessKey } }`, undefined, adminToken);
    expect(reserved.errors?.[0]?.message).toBe('harness protocol config is only allowed for harness workload');
    const invalidTuiVectors: Array<[unknown[], string]> = [
      [[''], 'invalid tui attach command'],
      [['a', 'b', 'c', ...Array(18).fill('x')], 'invalid tui attach command'],
      [['x'.repeat(257)], 'invalid tui attach command'],
      [['node', 'x'.repeat(129)], 'invalid tui attach command'],
      [['node', 'a\nb'], 'invalid tui attach command'],
      [['node', 'a\u0000b'], 'invalid tui attach command'],
      [['node', 'a;b'], 'command contains shell metacharacters'],
      [['node', 'a|b'], 'command contains shell metacharacters'],
      [['node', 'a&b'], 'command contains shell metacharacters'],
      [['node', 'a$b'], 'command contains shell metacharacters'],
      [['node', 'a`b'], 'command contains shell metacharacters'],
      [['node', 'a>b'], 'command contains shell metacharacters'],
      [['node', 'a<b'], 'command contains shell metacharacters'],
      [['bash', '-c', 'echo hi'], 'shell interpreter invocation is not allowed'],
      [['cmd', '/c', 'echo hi'], 'shell interpreter invocation is not allowed'],
      [['node', '{{shell}}'], 'invalid placeholder in tui attach command'],
      [['node', '{{acpSessionId'], 'invalid placeholder in tui attach command'],
      [['node', '{{cwd}}', '{{'], 'invalid placeholder in tui attach command'],
    ];
    for (const [argv, expected] of invalidTuiVectors) {
      const bad = await adminGql<any>(
        `mutation($argv: [String!]!) { upsertHarnessConfig(harnessKey: "claude_code", compactCommand: "/compact", runtime: { tuiAttachCommand: $argv }) { harnessKey } }`,
        { argv },
        adminToken,
      );
      expect(bad.errors?.[0]?.message, `invalid tui vector ${JSON.stringify(argv).slice(0, 80)}`).toBe(expected);
    }
    const claudeAfterInvalid = await adminGql<any>(CONFIGS, undefined, adminToken);
    expect(claudeAfterInvalid.data.adminHarnessConfigs.find((c: any) => c.harnessKey === 'claude_code').tuiAttachCommand).toEqual([]);
    const user = await createFreshUser();
    const fake = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fake);
    await waitFor(async () => (fake.received['harness:specs']?.length ?? 0) > 0, 10000, 'initial harness:specs');
    const flip = await adminGql<any>(`mutation { upsertHarnessConfig(harnessKey: "${wl.harnessKey}", compactCommand: "/compact", runtime: { protocolMode: ACP, ptyCliCommand: [], hookEnvName: null, tuiAttachCommand: ["x"] }) { harnessKey protocolMode tuiAttachCommand } }`, undefined, adminToken);
    expect(flip.errors).toBeUndefined();
    expect(flip.data.upsertHarnessConfig).toMatchObject({ protocolMode: 'ACP', tuiAttachCommand: ['x'] });
    const afterFlip = await adminGql<any>(CONFIGS, undefined, adminToken);
    expect(afterFlip.data.adminHarnessConfigs.find((c: any) => c.harnessKey === wl.harnessKey)).toMatchObject({ protocolMode: 'ACP', tuiAttachCommand: ['x'], ptyCliCommand: [], hookEnvName: null });
    const flippedRow = await db!.collection('cloudworkloads').findOne({ harnessKey: wl.harnessKey });
    expect(flippedRow).toMatchObject({ protocolMode: 'ACP', ptyCliCommand: [], hookEnvName: null, acpCommand: 'qa-acp' });
    await waitFor(async () => {
      const specs = fake.received['harness:specs']?.at(-1)?.specs ?? [];
      return specs.some((sp: any) => sp.key === wl.harnessKey && sp.protocolMode === 'ACP' && Array.isArray(sp.tuiAttachCommand) && sp.tuiAttachCommand[0] === 'x') ? true : null;
    }, 12000, 'harness:specs after ACP flip');
    const acpPtyCliReject = await adminGql(
      `mutation { upsertHarnessConfig(harnessKey: "${wl.harnessKey}", compactCommand: "/compact", runtime: { ptyCliCommand: ["new-cli"] }) { harnessKey } }`,
      undefined,
      adminToken,
    );
    expect(acpPtyCliReject.errors?.[0]?.message).toBe('pty cli command is not allowed for acp mode');
    const acpHookReject = await adminGql(
      `mutation { upsertHarnessConfig(harnessKey: "${wl.harnessKey}", compactCommand: "/compact", runtime: { hookEnvName: "X_HOOK" }) { harnessKey } }`,
      undefined,
      adminToken,
    );
    expect(acpHookReject.errors?.[0]?.message).toBe('hook env name is only allowed for pty cli mode');
    const afterAcpRejects = await adminGql<any>(CONFIGS, undefined, adminToken);
    expect(afterAcpRejects.data.adminHarnessConfigs.find((c: any) => c.harnessKey === wl.harnessKey)).toMatchObject({
      protocolMode: 'ACP',
      tuiAttachCommand: ['x'],
      ptyCliCommand: [],
      hookEnvName: null,
    });
  });

  it('API-NTUI3 工作负载形态校验矩阵、跨表 tuiAttach 互斥与删除清理', async () => {
    const acpKey = `qa_acp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 32);
    const create = await adminGql<any>(`mutation($input: CreateCloudWorkloadInput!) { adminCreateCloudWorkload(input: $input) { id harnessKey protocolMode ptyCliCommand hookEnvName } }`, { input: { name: `QA ACP ${acpKey}`, initScript: 'echo ok', workloadKind: 'HARNESS', harnessKey: acpKey, acpCommand: 'qa-acp', acpArgs: [] } }, adminToken);
    expect(create.errors).toBeUndefined();
    const id = create.data.adminCreateCloudWorkload.id;
    cleanupWorkloads.push(async () => { await adminGql(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id }, adminToken); });
    expect(create.data.adminCreateCloudWorkload).toMatchObject({ protocolMode: 'ACP', ptyCliCommand: [], hookEnvName: null });
    // 形态字段校验矩阵：逐字错误且零新增
    const workloadCountBefore = await (await mongoDb())!.collection('cloudworkloads').countDocuments({ workloadKind: 'harness' });
    const invalidWorkloadInputs: Array<[Record<string, unknown>, string]> = [
      [{ workloadKind: 'HARNESS', protocolMode: 'PTY_CLI', acpCommand: null, ptyCliCommand: [] }, 'pty cli command is required'],
      [{ workloadKind: 'HARNESS', protocolMode: 'PTY_CLI', acpCommand: null, ptyCliCommand: ['fake-cli', '{{acpSessionId}}'] }, 'invalid placeholder in pty cli command'],
      [{ workloadKind: 'HARNESS', protocolMode: 'PTY_CLI', acpCommand: null, ptyCliCommand: ['fake-cli', 'a|b'] }, 'command contains shell metacharacters'],
      [{ workloadKind: 'HARNESS', protocolMode: 'PTY_CLI', acpCommand: null, ptyCliCommand: ['bash', '-c', 'echo hi'] }, 'shell interpreter invocation is not allowed'],
      [{ workloadKind: 'HARNESS', protocolMode: 'PTY_CLI', acpCommand: null, ptyCliCommand: ['fake-cli'], hookEnvName: 'bad-name' }, 'invalid hook env name'],
      [{ workloadKind: 'HARNESS', protocolMode: 'PTY_CLI', acpCommand: null, ptyCliCommand: ['fake-cli'], hookEnvName: 'ZAG_HOOK_TOKEN' }, 'invalid hook env name'],
      [{ workloadKind: 'HARNESS', protocolMode: 'PTY_CLI', acpCommand: null, ptyCliCommand: ['fake-cli'], hookEnvName: '__proto__' }, 'invalid hook env name'],
      [{ workloadKind: 'HARNESS', protocolMode: 'PTY_CLI', acpCommand: null, ptyCliCommand: ['fake-cli'], hookEnvName: 'lower_case' }, 'invalid hook env name'],
      [{ workloadKind: 'HARNESS', protocolMode: 'PTY_CLI', acpCommand: null, ptyCliCommand: ['fake-cli'], hookEnvName: 'A'.repeat(65) }, 'invalid hook env name'],
      [{ workloadKind: 'HARNESS', protocolMode: 'ACP', ptyCliCommand: ['x'] }, 'pty cli command is not allowed for acp mode'],
      [{ workloadKind: 'HARNESS', protocolMode: 'ACP', acpCommand: 'qa-acp', hookEnvName: 'X_HOOK' }, 'hook env name is only allowed for pty cli mode'],
      [{ workloadKind: 'HARNESS', protocolMode: 'ACP' }, 'acp command is required'],
      [{ workloadKind: 'STANDARD', protocolMode: 'ACP' }, 'harness config is only allowed for harness workload'],
      [{ workloadKind: 'STANDARD', ptyCliCommand: ['x'] }, 'harness config is only allowed for harness workload'],
      [{ workloadKind: 'STANDARD', hookEnvName: 'X_HOOK' }, 'harness config is only allowed for harness workload'],
    ];
    let invalidAttempt = 0;
    for (const [fields, expected] of invalidWorkloadInputs) {
      invalidAttempt += 1;
      const harnessKey = `qa_bad_${Date.now().toString(36).slice(-5)}_${invalidAttempt}`;
      const bad = await adminGql<any>(
        `mutation($input: CreateCloudWorkloadInput!){ adminCreateCloudWorkload(input:$input){ id } }`,
        { input: { name: `qa-bad-${Date.now().toString(36)}-${invalidAttempt}`, initScript: 'echo ok', ...(fields.workloadKind === 'HARNESS' ? { harnessKey } : {}), ...fields } },
        adminToken,
      );
      expect(bad.errors?.[0]?.message, `matrix ${invalidAttempt}: ${expected}`).toBe(expected);
    }
    expect(await (await mongoDb())!.collection('cloudworkloads').countDocuments({ workloadKind: 'harness' })).toBe(workloadCountBefore);
    // 内置预设协议形态不可变
    const allWorkloads = await adminGql<any>(`query { adminCloudWorkloads { id harnessKey isPreset } }`, undefined, adminToken);
    const preset = allWorkloads.data.adminCloudWorkloads.find((w: any) => w.isPreset === true && w.harnessKey === 'opencode');
    if (preset) {
      const presetUpdate = await adminGql<any>(
        `mutation($id: ID!){ adminUpdateCloudWorkload(id:$id, input:{ protocolMode: PTY_CLI, ptyCliCommand: ["fake-cli"] }){ id protocolMode } }`,
        { id: preset.id },
        adminToken,
      );
      expect(presetUpdate.errors?.[0]?.message).toBe('preset harness protocol mode is immutable');
    }
    await configureHarnessTuiAttachCommand(adminToken, acpKey, ['tui', '--resume={{acpSessionId}}']);
    const blocked = await adminGql<any>(`mutation($id: ID!, $input: UpdateCloudWorkloadInput!) { adminUpdateCloudWorkload(id: $id, input: $input) { id } }`, { id, input: { protocolMode: 'PTY_CLI', ptyCliCommand: ['fake-cli'] } }, adminToken);
    expect(blocked.errors?.[0]?.message).toBe('tui attach command is not allowed for pty cli mode');
    await configureHarnessTuiAttachCommand(adminToken, acpKey, []);
    const switched = await adminGql<any>(`mutation($id: ID!, $input: UpdateCloudWorkloadInput!) { adminUpdateCloudWorkload(id: $id, input: $input) { id protocolMode ptyCliCommand hookEnvName } }`, { id, input: { protocolMode: 'PTY_CLI', ptyCliCommand: ['fake-cli'], hookEnvName: 'CLI_HOOK' } }, adminToken);
    expect(switched.errors).toBeUndefined();
    expect(switched.data.adminUpdateCloudWorkload).toMatchObject({ protocolMode: 'PTY_CLI', ptyCliCommand: ['fake-cli'], hookEnvName: 'CLI_HOOK' });
    const back = await adminGql<any>(`mutation($id: ID!, $input: UpdateCloudWorkloadInput!) { adminUpdateCloudWorkload(id: $id, input: $input) { id protocolMode } }`, { id, input: { protocolMode: 'ACP', acpCommand: 'qa-acp' } }, adminToken);
    expect(back.errors).toBeUndefined();
    const stdBad = await adminGql<any>(`mutation { adminCreateCloudWorkload(input: { name: "std-${Date.now()}", initScript: "echo ok", workloadKind: STANDARD, protocolMode: ACP }) { id } }`, undefined, adminToken);
    expect(stdBad.errors?.[0]?.message).toBe('harness config is only allowed for harness workload');
    const del = await adminGql<any>(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id }, adminToken);
    expect(del.errors).toBeUndefined();
    const after = await adminGql<any>(CONFIGS, undefined, adminToken);
    expect(after.data.adminHarnessConfigs.some((c: any) => c.harnessKey === acpKey)).toBe(false);
  });

  it('API-NTUI4 acpCapabilities 新字段、能力门控与租户可见性过滤', async () => {
    const user = await createFreshUser();
    const fx = await createNativeTuiFakeControllerWithWorkspace(user.token);
    trackNativeTuiFakeController(fx);
    const wl = await createPtyCliHarnessWorkload(adminToken, { visibility: 'PUBLIC' });
    cleanupWorkloads.push(wl.cleanup);
    const acpKey = `qa_acp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`.slice(0, 32);
    const acpWl = await adminGql<any>(`mutation($input: CreateCloudWorkloadInput!) { adminCreateCloudWorkload(input: $input) { id harnessKey } }`, {
      input: { name: `QA ACP ${acpKey}`, initScript: 'echo ok', workloadKind: 'HARNESS', harnessKey: acpKey, acpCommand: 'qa-acp', acpArgs: [], visibility: 'PUBLIC' },
    }, adminToken);
    expect(acpWl.errors).toBeUndefined();
    cleanupWorkloads.push(async () => { await adminGql(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id: acpWl.data.adminCreateCloudWorkload.id }, adminToken); });
    await configureHarnessTuiAttachCommand(adminToken, acpKey, ['tui-agent', '--resume={{acpSessionId}}']);
    const res = await gql<any>(`query($id: ID!) { acpCapabilities(controllerId: $id) { type available version checkedAt protocolMode displayName tuiAttachAvailable } }`, { id: fx.controllerId }, user.token);
    expect(res.errors).toBeUndefined();
    const caps = res.data.acpCapabilities;
    expect(caps.length).toBeGreaterThanOrEqual(8);
    expect(caps.some((c: any) => c.type === 'claude_code' && c.protocolMode === 'ACP')).toBe(true);
    expect(caps.find((c: any) => c.type === wl.harnessKey)).toMatchObject({ protocolMode: 'PTY_CLI', tuiAttachAvailable: false });
    expect(caps.find((c: any) => c.type === acpKey)).toMatchObject({ protocolMode: 'ACP', tuiAttachAvailable: true });
    for (const cap of caps) {
      expect(typeof cap.displayName).toBe('string');
      expect(cap.displayName.length).toBeGreaterThan(0);
      expect(cap.checkedAt).toBeTruthy();
    }
    for (const key of ['claude_code', 'codex', 'github_copilot', 'gemini_cli', 'mimo_code']) {
      expect(caps.find((c: any) => c.type === key)?.protocolMode).toBe('ACP');
    }
    const hidden = await createPtyCliHarnessWorkload(adminToken, { visibility: 'HIDDEN', visibleTenantIds: [] });
    cleanupWorkloads.push(hidden.cleanup);
    const hiddenRes = await gql<any>(`query($id: ID!) { acpCapabilities(controllerId: $id) { type } }`, { id: fx.controllerId }, user.token);
    expect(hiddenRes.data.acpCapabilities.some((c: any) => c.type === hidden.harnessKey)).toBe(false);
    const createHidden = await gql<any>(`mutation($input: CreateSessionInput!) { createSession(input: $input) { session { id } } }`, { input: { controllerId: fx.controllerId, acpServerType: hidden.harnessKey, workingDirectoryId: fx.workspaceId } }, user.token);
    expect(createHidden.errors?.[0]?.message).toMatch(/unsupported harness type|harness is not available/);
    // ctrlNoTui：旧版/关闭能力控制器 tuiAttachAvailable=false
    const noTui = await createNativeTuiFakeControllerWithWorkspace(user.token, { omitPtyFeatures: true });
    trackNativeTuiFakeController(noTui);
    const noTuiCaps = await gql<any>(`query($id: ID!) { acpCapabilities(controllerId: $id) { type tuiAttachAvailable } }`, { id: noTui.controllerId }, user.token);
    expect(noTuiCaps.data.acpCapabilities.every((c: any) => c.tuiAttachAvailable === false)).toBe(true);
    const ctrls = await gql<any>(`query { controllers { id ptyAvailable ptyFeatures { tuiAttach ptyCliHook } } }`, undefined, user.token);
    expect(ctrls.data.controllers.find((c: any) => c.id === noTui.controllerId)?.ptyFeatures).toEqual({ tuiAttach: false, ptyCliHook: false });
  });
});
