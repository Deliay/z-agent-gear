/**
 * API-AUTO-01~06 / 19 / 20 / 28 / 29 / 30 / 32
 * 管理面 CRUD、Cron 预览、外部预设、试运行、分页、隔离、只读、失败通知与索引迁移。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AGENT_API_BASE,
  assertAutomationEnv,
  botTargetConfig,
  cleanupTriggerRedis,
  connectAutomationDb,
  createConfiguredWorkflowFixture,
  createSessionFixture,
  createTeamTenantWorkspace,
  createTrigger,
  createFrontUser,
  deleteTrigger,
  expectAutomationError,
  findAutomationOutbox,
  findRunDoc,
  findRunsByTrigger,
  findTriggerDoc,
  getDb,
  getTrigger,
  getWebhookPresets,
  gql,
  gqlRaw,
  listRuns,
  listTriggers,
  oid,
  personalWorkspaceId,
  postInboundWebhook,
  previewCron,
  rotateSecret,
  sessionTargetConfig,
  signRawBody,
  startWebhookReceiver,
  testTrigger,
  verifySignature,
  uniqueName,
  updateTrigger,
  waitFor,
  type FakeController,
  type FrontUser,
  CREATE_TRIGGER_DOCUMENT,
  ROTATE_SECRET_DOCUMENT,
  TEST_TRIGGER_DOCUMENT,
} from './automation-support.js';

describe('自动化触发器管理面（API-AUTO）', () => {
  let user: FrontUser;
  let token: string;
  let workspaceId: string;
  let fixture: { fake: FakeController; controllerId: string; workingDirectoryId: string };
  let pipelineDirectoryId: string;
  const extraFakes: FakeController[] = [];

  beforeAll(async () => {
    assertAutomationEnv();
    await connectAutomationDb();
    user = await createFrontUser();
    token = user.token;
    workspaceId = await personalWorkspaceId(user.userId);
    fixture = await createSessionFixture(token, 'auto-triggers');
    pipelineDirectoryId = fixture.workingDirectoryId;
    await createConfiguredWorkflowFixture(token, fixture.controllerId, 'auto');
  }, 90_000);

  afterAll(async () => {
    fixture?.fake?.disconnect();
    for (const fake of extraFakes) fake.disconnect();
  });

  it('API-AUTO-01: 创建 Webhook 触发器与一次性密钥安全', async () => {
    const created = await createTrigger(token, {
      name: uniqueName('webhook'),
      kind: 'WEBHOOK',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
      authMode: 'HMAC_SHA256',
    });
    expect(created.webhookSecret).toMatch(/^zag_whsec_/);
    const trigger = created.trigger;
    expect(trigger.webhookSecretSet).toBe(true);
    expect(trigger.webhookSecretHint).toBeTruthy();
    expect(trigger.webhookSecretHint).toContain(created.webhookSecret!.slice(-4));
    expect(trigger.webhookSecretHint).not.toContain(created.webhookSecret!);
    const base = (process.env.PUBLIC_BASE_URL || AGENT_API_BASE).replace(/\/+$/, '');
    expect(trigger.webhookUrl).toBe(`${base}/api/webhooks/inbound/${trigger.id}`);
    expect(trigger.signatureHeader).toBe('X-ZAG-Signature-256');
    expect(trigger.signatureFormat).toBe('SHA256_HEX_PREFIXED');
    expect(trigger.rateLimitPerMinute).toBe(30);
    expect(trigger.workspaceId).toBe(workspaceId);

    const fetched = await getTrigger(token, trigger.id);
    expect(fetched).toBeTruthy();
    expect(fetched).not.toHaveProperty('webhookSecret');
    expect(fetched).not.toHaveProperty('webhookSecretEncrypted');
    expect(fetched.targetConfig.workflow).toBeNull();
    expect(fetched.targetConfig.workgroup).toBeNull();
    expect(fetched.targetConfig.bot).toBeNull();
    expect(JSON.stringify(fetched)).not.toContain(created.webhookSecret!);

    const listed = await listTriggers(token);
    expect(listed.some((item) => item.id === trigger.id)).toBe(true);
    expect(JSON.stringify(listed)).not.toContain(created.webhookSecret!);

    const raw = await findTriggerDoc(trigger.id);
    expect(raw?.webhookSecretEncrypted).toMatchObject({
      iv: expect.any(String),
      ciphertext: expect.any(String),
      tag: expect.any(String),
    });
    expect(JSON.stringify(raw)).not.toContain(created.webhookSecret!);
    expect(raw?.tenantId.toString()).toBe(user.tenantId);
    expect(raw?.workspaceId.toString()).toBe(workspaceId);
    await cleanupTriggerRedis(trigger.id);
  });

  it('API-AUTO-02: 创建 Cron、停用/重启重算 nextRunAt 与软删除', async () => {
    const created = await createTrigger(token, {
      name: uniqueName('cron'),
      kind: 'CRON',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
      cronExpr: '*/15 * * * *',
      timezone: 'Asia/Shanghai',
      dedupeKeyExpr: 'payload.id',
      dedupeWindowSec: 300,
    });
    expect(created.webhookSecret).toBeNull();
    const trigger = created.trigger;
    expect(trigger.webhookSecretSet).toBe(false);
    expect(trigger.dedupeKeyExpr).toBeNull();
    expect(trigger.dedupeWindowSec).toBe(0);
    expect(new Date(trigger.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    expect(trigger.nextRunAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/);

    const disabled = await updateTrigger(token, trigger.id, { enabled: false });
    expect(disabled.nextRunAt).toBeNull();
    const enabled = await updateTrigger(token, trigger.id, { enabled: true });
    expect(new Date(enabled.nextRunAt).getTime()).toBeGreaterThan(Date.now());
    expect(enabled.nextRunAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/);

    expect(await deleteTrigger(token, trigger.id)).toBe(true);
    expect(await getTrigger(token, trigger.id)).toBeNull();
    const raw = await findTriggerDoc(trigger.id);
    expect(raw?.deletedAt).toBeInstanceOf(Date);
    expect(raw?.enabled).toBe(false);
    expect(raw?.nextRunAt).toBeNull();
  });

  it('API-AUTO-03: authMode 切换自动归一与 kind 不可变（CRON 轮换拒绝）', async () => {
    const created = await createTrigger(token, {
      name: uniqueName('auth'),
      kind: 'WEBHOOK',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
      authMode: 'HMAC_SHA256',
    });
    const bearer = await updateTrigger(token, created.trigger.id, { authMode: 'BEARER_TOKEN' });
    expect(bearer.signatureHeader).toBe('Authorization');
    expect(bearer.signatureFormat).toBeNull();
    const hmac = await updateTrigger(token, created.trigger.id, { authMode: 'HMAC_SHA256' });
    expect(hmac.signatureHeader).toBe('X-ZAG-Signature-256');
    expect(hmac.signatureFormat).toBe('SHA256_HEX_PREFIXED');

    const cron = await createTrigger(token, {
      name: uniqueName('cron-kind'),
      kind: 'CRON',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
      cronExpr: '*/30 * * * *',
      timezone: 'UTC',
    });
    const err = await expectAutomationError(
      ROTATE_SECRET_DOCUMENT,
      { id: cron.trigger.id },
      token,
      'AUTOMATION_WEBHOOK_ONLY',
    );
    expect(err.message).toBeTruthy();
  });

  it('API-AUTO-04: Cron 预览与非法表达式 / 非法时区 / 周期 < 5 分钟拦截', async () => {
    const preview = await previewCron(token, '0 9 * * 1-5', 'Asia/Shanghai', 5);
    expect(preview.valid).toBe(true);
    expect(preview.error).toBeNull();
    expect(preview.nextRuns).toHaveLength(5);
    expect(preview.nextRuns.every((item) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/.test(item))).toBe(true);
    expect(preview.minIntervalSeconds).toBeGreaterThanOrEqual(300);

    const invalidPreview = await previewCron(token, '*/5 * * * * *', 'UTC', 5);
    expect(invalidPreview.valid).toBe(false);

    const base = {
      kind: 'CRON',
      targetKind: 'BOT',
      targetConfig: botTargetConfig(),
      timezone: 'UTC',
    };
    await expectAutomationError(
      CREATE_TRIGGER_DOCUMENT,
      { input: { ...base, name: uniqueName('bad6'), cronExpr: '*/5 * * * * *' } },
      token,
      'AUTOMATION_INVALID_CRON',
    );
    await expectAutomationError(
      CREATE_TRIGGER_DOCUMENT,
      { input: { ...base, name: uniqueName('badtz'), cronExpr: '0 9 * * *', timezone: 'Mars/Olympus' } },
      token,
      'AUTOMATION_INVALID_TIMEZONE',
    );
    for (const cronExpr of ['*/2 * * * *', '0,3 * * * *', '58,1 * * * *']) {
      await expectAutomationError(
        CREATE_TRIGGER_DOCUMENT,
        { input: { ...base, name: uniqueName('short'), cronExpr } },
        token,
        'AUTOMATION_CRON_INTERVAL_TOO_SHORT',
      );
    }
  });

  it('API-AUTO-05: signatureHeader 非法与 targetConfig 不匹配校验', async () => {
    const base = {
      name: uniqueName('bad-cfg'),
      kind: 'WEBHOOK',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
    };
    for (const signatureHeader of ['Host', 'Bad Header!']) {
      await expectAutomationError(
        CREATE_TRIGGER_DOCUMENT,
        { input: { ...base, signatureHeader } },
        token,
        'AUTOMATION_INVALID_HEADER_NAME',
      );
    }
    await expectAutomationError(
      CREATE_TRIGGER_DOCUMENT,
      {
        input: {
          name: uniqueName('mismatch'),
          kind: 'WEBHOOK',
          targetKind: 'WORKFLOW',
          targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
        },
      },
      token,
      'AUTOMATION_INVALID_TARGET_CONFIG',
    );
    await expectAutomationError(
      CREATE_TRIGGER_DOCUMENT,
      {
        input: {
          name: uniqueName('not-found-wf'),
          kind: 'WEBHOOK',
          targetKind: 'WORKFLOW',
          targetConfig: {
            workflow: {
              configuredWorkflowId: oid(),
              workingDirectoryId: pipelineDirectoryId,
              createWorkflowWorktree: false,
              autoCompleteFirstHumanNode: true,
            },
          },
        },
      },
      token,
      'AUTOMATION_INVALID_TARGET_CONFIG',
    );
  });

  it('API-AUTO-06: automationWebhookPresets 4 套内置预设契约校验', async () => {
    const presets = await getWebhookPresets(token);
    const keys = presets.map((preset) => preset.key);
    expect(keys).toEqual(
      expect.arrayContaining(['gitlab-mr-issue', 'linear-issue', 'jira-issue', 'monitoring-alert']),
    );
    for (const preset of presets) {
      expect(() => JSON.parse(preset.samplePayloadJson)).not.toThrow();
    }
    const gitlab = presets.find((preset) => preset.key === 'gitlab-mr-issue');
    expect(gitlab).toMatchObject({
      authMode: 'BEARER_TOKEN',
      signatureHeader: 'X-Gitlab-Token',
      signatureFormat: null,
    });
    const linear = presets.find((preset) => preset.key === 'linear-issue');
    expect(linear).toMatchObject({
      authMode: 'HMAC_SHA256',
      signatureHeader: 'Linear-Signature',
      signatureFormat: 'HEX',
    });
  });

  it('API-AUTO-19: testAutomationTrigger 干跑预览与真实试跑语义（失败不入队通知）', async () => {
    const created = await createTrigger(token, {
      name: uniqueName('dryrun'),
      kind: 'WEBHOOK',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
      payloadTemplate: '标题={{payload.title}} 环境={{json:payload.meta}}',
      dedupeKeyExpr: 'bug:{{payload.id}}',
    });
    const dry = await testTrigger(token, created.trigger.id, {
      dryRun: true,
      samplePayloadJson: JSON.stringify({ id: 9, title: '登录失败', meta: { env: 'prod' } }),
      sampleHeaders: { 'X-Custom-Event': 'push', Authorization: 'Bearer hidden' },
    });
    expect(dry).toMatchObject({
      dryRun: true,
      renderedPrompt: '标题=登录失败 环境={"env":"prod"}',
      extractedDedupeKey: 'bug:9',
      run: null,
    });
    expect((await findRunsByTrigger(created.trigger.id)).length).toBe(0);

    const real = await testTrigger(token, created.trigger.id, {
      dryRun: false,
      samplePayloadJson: JSON.stringify({ id: 10, title: '登录失败', meta: { env: 'prod' } }),
    });
    expect(real.run).toMatchObject({
      source: 'MANUAL_TEST',
      status: 'SUCCEEDED',
    });
    expect(real.run.createdResourceId).toBeTruthy();

    const bot = await createTrigger(token, {
      name: uniqueName('manual-fail'),
      kind: 'WEBHOOK',
      targetKind: 'BOT',
      targetConfig: botTargetConfig(),
    });
    const failed = await testTrigger(token, bot.trigger.id, { dryRun: false });
    expect(failed.run.status).toBe('FAILED');
    expect(failed.run.errorCode).toBe('BOT_RUNTIME_UNAVAILABLE');
    expect(await findAutomationOutbox({ eventId: `automation-run:${failed.run.id}` })).toHaveLength(0);
    expect(await findAutomationOutbox({ userId: user.userId, workspaceId })).toHaveLength(0);
  }, 60_000);

  it('API-AUTO-20: automationRuns 倒序稳定游标分页', async () => {
    const trigger = await createTrigger(token, {
      name: uniqueName('runs'),
      kind: 'WEBHOOK',
      targetKind: 'BOT',
      targetConfig: botTargetConfig(),
    });
    for (let i = 0; i < 5; i += 1) {
      await testTrigger(token, trigger.trigger.id, { dryRun: false });
    }
    const page1 = await listRuns(token, trigger.trigger.id, { first: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.hasNextPage).toBe(true);
    expect(page1.nextCursor).toBeTruthy();
    const page2 = await listRuns(token, trigger.trigger.id, { first: 2, after: page1.nextCursor });
    expect(page2.items).toHaveLength(2);
    expect(page2.hasNextPage).toBe(true);
    const page3 = await listRuns(token, trigger.trigger.id, { first: 2, after: page2.nextCursor });
    expect(page3.items).toHaveLength(1);
    expect(page3.hasNextPage).toBe(false);
    expect(page3.nextCursor).toBeNull();
    const all = [...page1.items, ...page2.items, ...page3.items];
    expect(new Set(all.map((item) => item.id)).size).toBe(5);
    const keys = all.map((item) => `${item.createdAt}|${item.id}`);
    expect(keys).toEqual([...keys].sort().reverse());
  }, 60_000);

  it('API-AUTO-28: 无 userId 工作区集合跨工作区与跨租户硬隔离', async () => {
    const userA = await createFrontUser();
    const userB = await createFrontUser();
    const team = await createTeamTenantWorkspace({
      adminUserId: userA.userId,
      memberUserId: userB.userId,
    });
    const trigger = await createTrigger(
      userA.token,
      {
        name: uniqueName('isolated'),
        kind: 'WEBHOOK',
        targetKind: 'BOT',
        targetConfig: botTargetConfig(),
      },
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    const tested = await testTrigger(
      userA.token,
      trigger.trigger.id,
      { dryRun: false },
      { 'x-workspace-id': team.globalWorkspaceId },
    );
    expect(tested.run.id).toBeTruthy();

    const w2Headers = { 'x-workspace-id': team.normalWorkspaceId };
    expect(await listTriggers(userA.token, {}, w2Headers)).toEqual([]);
    expect(await getTrigger(userA.token, trigger.trigger.id, w2Headers)).toBeNull();
    expect((await listRuns(userA.token, trigger.trigger.id, {}, w2Headers)).items).toEqual([]);
    const initialTriggerDoc = await findTriggerDoc(trigger.trigger.id);
    for (const [query, variables] of [
      [
        `mutation Update($id: ID!, $input: UpdateAutomationTriggerInput!) { updateAutomationTrigger(id: $id, input: $input) { id } }`,
        { id: trigger.trigger.id, input: { name: 'hijack' } },
      ],
      [
        `mutation Delete($id: ID!) { deleteAutomationTrigger(id: $id) }`,
        { id: trigger.trigger.id },
      ],
      [ROTATE_SECRET_DOCUMENT, { id: trigger.trigger.id }],
      [TEST_TRIGGER_DOCUMENT, { id: trigger.trigger.id, input: { dryRun: true } }],
    ] as Array<[string, Record<string, unknown>]>) {
      await expectAutomationError(query, variables, userA.token, 'AUTOMATION_TRIGGER_NOT_FOUND', w2Headers);
    }

    // 另一租户用户 B（默认个人工作区）不可见且零写
    expect(await listTriggers(userB.token)).toEqual([]);
    expect(await getTrigger(userB.token, trigger.trigger.id)).toBeNull();
    expect((await listRuns(userB.token, trigger.trigger.id)).items).toEqual([]);
    for (const [query, variables] of [
      [
        `mutation Update($id: ID!, $input: UpdateAutomationTriggerInput!) { updateAutomationTrigger(id: $id, input: $input) { id } }`,
        { id: trigger.trigger.id, input: { name: 'hijack-by-b' } },
      ],
      [`mutation Delete($id: ID!) { deleteAutomationTrigger(id: $id) }`, { id: trigger.trigger.id }],
      [ROTATE_SECRET_DOCUMENT, { id: trigger.trigger.id }],
      [TEST_TRIGGER_DOCUMENT, { id: trigger.trigger.id, input: { dryRun: true } }],
      [TEST_TRIGGER_DOCUMENT, { id: trigger.trigger.id, input: { dryRun: false } }],
    ] as Array<[string, Record<string, unknown>]>) {
      await expectAutomationError(query, variables, userB.token, 'AUTOMATION_TRIGGER_NOT_FOUND');
    }
    // 跨工作区/跨租户越权写未产生任何 DB 副作用
    const untouched = await findTriggerDoc(trigger.trigger.id);
    expect(untouched?.name).toBe(trigger.trigger.name);
    expect(untouched?.deletedAt ?? null).toBeNull();
    expect(untouched?.webhookSecretEncrypted?.ciphertext).toBe(
      initialTriggerDoc?.webhookSecretEncrypted?.ciphertext,
    );
    expect((await findRunsByTrigger(trigger.trigger.id)).length).toBe(1);
    // 原用户 A 在正确工作区仍可读回（证明隔离不是误删）
    expect((await getTrigger(userA.token, trigger.trigger.id, { 'x-workspace-id': team.globalWorkspaceId }))?.id).toBe(
      trigger.trigger.id,
    );
  }, 60_000);

  it('API-AUTO-29: 全局工作区只读开发者角色全写拦截且零副作用', async () => {
    const admin = await createFrontUser();
    const developer = await createFrontUser();
    const team = await createTeamTenantWorkspace({
      adminUserId: admin.userId,
      memberUserId: developer.userId,
    });
    const adminHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const devHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const created = await createTrigger(
      admin.token,
      {
        name: uniqueName('readonly'),
        kind: 'WEBHOOK',
        targetKind: 'BOT',
        targetConfig: botTargetConfig(),
      },
      adminHeaders,
    );
    const triggerId = created.trigger.id;
    expect((await listTriggers(developer.token, {}, devHeaders)).map((item) => item.id)).toContain(triggerId);
    expect((await getTrigger(developer.token, triggerId, devHeaders))?.id).toBe(triggerId);
    expect((await listRuns(developer.token, triggerId, {}, devHeaders)).items).toEqual([]);
    expect(await getWebhookPresets(developer.token, devHeaders)).toHaveLength(4);
    expect((await previewCron(developer.token, '0 9 * * *', 'UTC', 5, devHeaders)).valid).toBe(true);

    const readonlyWrites: Array<[string, Record<string, unknown>]> = [
      [
        CREATE_TRIGGER_DOCUMENT,
        {
          input: {
            name: uniqueName('dev-create'),
            kind: 'WEBHOOK',
            targetKind: 'BOT',
            targetConfig: botTargetConfig(),
          },
        },
      ],
      [
        `mutation Update($id: ID!, $input: UpdateAutomationTriggerInput!) { updateAutomationTrigger(id: $id, input: $input) { id } }`,
        { id: triggerId, input: { name: 'dev-update' } },
      ],
      [`mutation Delete($id: ID!) { deleteAutomationTrigger(id: $id) }`, { id: triggerId }],
      [ROTATE_SECRET_DOCUMENT, { id: triggerId }],
      [TEST_TRIGGER_DOCUMENT, { id: triggerId, input: { dryRun: true } }],
      [TEST_TRIGGER_DOCUMENT, { id: triggerId, input: { dryRun: false } }],
    ];
    for (const [query, variables] of readonlyWrites) {
      const err = await expectAutomationError(query, variables, developer.token, 'WORKSPACE_READ_ONLY', devHeaders);
      expect(err.message).toBe('global workspace is read-only');
    }
    const raw = await findTriggerDoc(triggerId);
    expect(raw?.name).toBe(created.trigger.name);
    expect((await findRunsByTrigger(triggerId)).length).toBe(0);
  }, 60_000);

  it('API-AUTO-30: 目标离线失败通知与出站 Webhook 脱敏校验', async () => {
    const receiver = await startWebhookReceiver({ port: 18080 });
    try {
      const webhookSecret = 'auto-notify-secret-123456';
      const endpoint = await gql<any>(
        `mutation Create($input: CreateWebhookEndpointInput!) {
          createWebhookEndpoint(input: $input) { id url }
        }`,
        {
          input: {
            scope: 'USER',
            name: uniqueName('auto-notify'),
            url: receiver.url,
            secret: webhookSecret,
            eventCategories: ['AUTOMATION_FAILED'],
          },
        },
        token,
      );
      expect(endpoint.createWebhookEndpoint.id).toBeTruthy();

      const targetFixture = await createSessionFixture(token, 'auto-offline');
      extraFakes.push(targetFixture.fake);
      const trigger = await createTrigger(token, {
        name: uniqueName('offline'),
        kind: 'WEBHOOK',
        targetKind: 'SESSION',
        targetConfig: sessionTargetConfig(targetFixture.controllerId, targetFixture.workingDirectoryId),
        payloadTemplate: 'payload={{payload.secret_token}}',
      });
      await targetFixture.fake.disconnect();
      // 通过 DB 将控制器置离线（Socket 断开状态更新可能有延迟）
      await (await getDb())
        .collection('controllers')
        .updateOne({ _id: oid(targetFixture.controllerId) }, { $set: { status: 'offline' } });

      const rawBody = JSON.stringify({ secret_token: 'leaked_123' });
      const res = await postInboundWebhook(trigger.trigger.id, rawBody, {
        'X-ZAG-Signature-256': signRawBody(trigger.webhookSecret!, rawBody),
      });
      expect(res.status).toBe(202);
      const body = await res.json();
      expect(body).toMatchObject({
        accepted: false,
        status: 'FAILED',
        errorCode: 'TARGET_CONTROLLER_OFFLINE',
      });
      const runId = body.runId as string;

      const outbox = await waitFor(
        async () => {
          const rows = await findAutomationOutbox({ eventId: `automation-run:${runId}` });
          return rows.length > 0 ? rows : undefined;
        },
        30_000,
        'automation failure outbox',
      );
      expect(outbox[0]).toMatchObject({
        eventId: `automation-run:${runId}`,
        eventType: 'automation.run.failed',
        category: 'AUTOMATION_FAILED',
      });
      expect(JSON.stringify(outbox[0])).not.toContain('leaked_123');
      expect(JSON.stringify(outbox[0])).not.toContain(trigger.webhookSecret!);
      expect(JSON.stringify(outbox[0])).not.toContain(signRawBody(trigger.webhookSecret!, rawBody));

      const record = await waitFor(
        () => (receiver.requests.length > 0 ? receiver.requests[receiver.requests.length - 1] : undefined),
        30_000,
        'outbound webhook delivery',
      );
      expect(record.headers['x-zag-event']).toBe('automation.run.failed');
      expect(
        verifySignature(webhookSecret, record.rawBody, record.headers['x-zag-signature-256']),
      ).toBe(true);
      const payload = JSON.parse(record.rawBody.toString('utf8'));
      expect(payload.deepLink).toContain(`/workflows/automations?triggerId=${trigger.trigger.id}&runId=${runId}`);
      expect(payload.data).toMatchObject({
        automationTriggerId: trigger.trigger.id,
        automationRunId: runId,
      });
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain('leaked_123');
      expect(serialized).not.toContain(trigger.webhookSecret!);
      expect(serialized).not.toContain(signRawBody(trigger.webhookSecret!, rawBody));
    } finally {
      await receiver.close();
    }
  }, 60_000);

  it('API-AUTO-32: 052 索引不变量、工作区删除保护与 10 类通知偏好回归', async () => {
    const db = await getDb();
    const triggerIndexes = await db.collection('automationtriggers').indexes();
    const runIndexes = await db.collection('automationruns').indexes();
    const workspaceList = triggerIndexes.find((index) => index.name === 'idx_automation_triggers_workspace_list');
    const cronDue = triggerIndexes.find((index) => index.name === 'idx_automation_triggers_cron_due');
    const page = runIndexes.find((index) => index.name === 'idx_automation_runs_trigger_page');
    const ttl = runIndexes.find((index) => index.name === 'idx_automation_runs_ttl');
    expect(workspaceList?.key).toEqual({ tenantId: 1, workspaceId: 1, deletedAt: 1, createdAt: -1 });
    expect(cronDue?.key).toEqual({ kind: 1, enabled: 1, nextRunAt: 1 });
    expect(cronDue?.partialFilterExpression).toEqual({ kind: 'CRON', enabled: true, deletedAt: null });
    expect(page?.key).toEqual({ tenantId: 1, workspaceId: 1, triggerId: 1, createdAt: -1, _id: -1 });
    expect(ttl?.expireAfterSeconds).toBe(2_592_000);

    const admin = await createFrontUser();
    const member = await createFrontUser();
    const team = await createTeamTenantWorkspace({ adminUserId: admin.userId, memberUserId: member.userId });
    const headers = { 'x-workspace-id': team.normalWorkspaceId };
    const trigger = await createTrigger(
      admin.token,
      {
        name: uniqueName('delete-guard'),
        kind: 'WEBHOOK',
        targetKind: 'BOT',
        targetConfig: botTargetConfig(),
      },
      headers,
    );
    const deleteWorkspace = () =>
      gqlRaw(`mutation DeleteTenantWorkspace($id: ID!) { deleteTenantWorkspace(id: $id) }`, {
        id: team.normalWorkspaceId,
      }, admin.token);
    const blocked = await deleteWorkspace();
    expect(blocked.errors?.[0]?.message).toBe('workspace is not empty');
    expect(await deleteTrigger(admin.token, trigger.trigger.id, headers)).toBe(true);
    const deleted = await deleteWorkspace();
    expect(deleted.errors).toBeUndefined();
    expect(deleted.data?.deleteTenantWorkspace).toBe(true);

    const settings = await gql<any>(
      `query NotificationSettings { notificationSettings { preferences { categories { category enabled } } } }`,
      undefined,
      admin.token,
    );
    const categories = settings.notificationSettings.preferences.categories;
    expect(categories).toHaveLength(10);
    expect(categories).toContainEqual({ category: 'AUTOMATION_FAILED', enabled: true });
  }, 60_000);
});
