/**
 * API-AUTO-07~18 / 21~25：Webhook 原始字节验签与流量守卫、安全模板、四类目标派发。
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
  createTrigger,
  createFrontUser,
  expectAutomationError,
  findAutomationOutbox,
  findRunDoc,
  findRunsByTrigger,
  findSessionDoc,
  findTriggerDoc,
  findWorkflowInstanceDoc,
  findWorkgroupDoc,
  getDb,
  getTrigger,
  gql,
  oid,
  postInboundWebhook,
  rotateSecret,
  sessionTargetConfig,
  signRawBody,
  testTrigger,
  uniqueName,
  updateTrigger,
  waitFor,
  workflowTargetConfig,
  workgroupTargetConfig,
  createWorkgroupAndWait,
  archiveWorkgroup,
  CREATE_TRIGGER_DOCUMENT,
  type FakeController,
  type FrontUser,
} from './automation-support.js';
import { setControllerMaxConcurrentWorkflows } from './workflow-concurrency-queue-support.js';

describe('Webhook 入站与四类目标派发（API-AUTO）', () => {
  let user: FrontUser;
  let token: string;
  let workspaceId: string;
  let fixture: { fake: FakeController; controllerId: string; workingDirectoryId: string };
  const extraFakes: FakeController[] = [];

  beforeAll(async () => {
    assertAutomationEnv();
    await connectAutomationDb();
    user = await createFrontUser();
    token = user.token;
    workspaceId = await personalWorkspaceIdSafe(user.userId);
    fixture = await createSessionFixture(token, 'auto-inbound');
  }, 90_000);

  afterAll(async () => {
    fixture?.fake?.disconnect();
    for (const fake of extraFakes) fake.disconnect();
  });

  async function personalWorkspaceIdSafe(userId: string): Promise<string> {
    const { personalWorkspaceId } = await import('./automation-support.js');
    return personalWorkspaceId(userId);
  }

  async function signedRequest(
    triggerId: string,
    secret: string,
    payload: unknown,
    options: {
      format?: 'SHA256_HEX_PREFIXED' | 'HEX' | 'BASE64';
      header?: string;
      rawBody?: Buffer | string;
      extraHeaders?: Record<string, string>;
    } = {},
  ) {
    const raw = options.rawBody ?? Buffer.from(JSON.stringify(payload), 'utf8');
    const header = options.header ?? 'X-ZAG-Signature-256';
    const format = options.format ?? 'SHA256_HEX_PREFIXED';
    return postInboundWebhook(triggerId, raw, {
      [header]: signRawBody(secret, raw, format),
      ...(options.extraHeaders ?? {}),
    });
  }

  async function createWebhookTarget(overrides: Record<string, unknown> = {}, headers?: Record<string, string>) {
    return createTrigger(
      token,
      {
        name: uniqueName('inbound'),
        kind: 'WEBHOOK',
        targetKind: 'SESSION',
        targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
        ...overrides,
      },
      headers,
    );
  }

  it('API-AUTO-07: HMAC_SHA256 3 种签名格式（原始字节空白保真、hex 大写）', async () => {
    const raw = Buffer.from('{\n  "id": 42,\n  "title": "hello"\n}', 'utf8');
    const prefixed = await createWebhookTarget({ authMode: 'HMAC_SHA256' });
    const prefixedSig = `sha256=${signRawBody(prefixed.webhookSecret!, raw, 'SHA256_HEX_PREFIXED').slice('sha256='.length).toUpperCase()}`;
    const res1 = await postInboundWebhook(prefixed.trigger.id, raw, { 'X-ZAG-Signature-256': prefixedSig });
    expect(res1.status).toBe(202);
    const body1 = await res1.json();
    expect(body1).toMatchObject({ accepted: true, status: 'SUCCEEDED' });
    expect(body1.runId).toBeTruthy();

    const tampered = Buffer.from('{\n  "id": 42, \n  "title": "hello"\n}', 'utf8');
    const resTampered = await postInboundWebhook(prefixed.trigger.id, tampered, {
      'X-ZAG-Signature-256': prefixedSig,
    });
    expect(resTampered.status).toBe(401);

    const hex = await createWebhookTarget({
      authMode: 'HMAC_SHA256',
      signatureHeader: 'Linear-Signature',
      signatureFormat: 'HEX',
    });
    const hexRes = await postInboundWebhook(hex.trigger.id, raw, {
      'Linear-Signature': signRawBody(hex.webhookSecret!, raw, 'HEX').toUpperCase(),
    });
    expect(hexRes.status).toBe(202);
    expect((await hexRes.json()).status).toBe('SUCCEEDED');

    const b64 = await createWebhookTarget({
      authMode: 'HMAC_SHA256',
      signatureHeader: 'X-Custom-Signature',
      signatureFormat: 'BASE64',
    });
    const b64Res = await postInboundWebhook(b64.trigger.id, raw, {
      'X-Custom-Signature': signRawBody(b64.webhookSecret!, raw, 'BASE64'),
    });
    expect(b64Res.status).toBe(202);
    expect((await b64Res.json()).status).toBe('SUCCEEDED');
  }, 60_000);

  it('API-AUTO-08: BEARER_TOKEN 标准头与自定义头（GitLab X-Gitlab-Token）', async () => {
    const standard = await createWebhookTarget({ authMode: 'BEARER_TOKEN' });
    const raw = Buffer.from('{"ok":true}');
    const ok = await postInboundWebhook(standard.trigger.id, raw, {
      Authorization: `Bearer ${standard.webhookSecret}`,
    });
    expect(ok.status).toBe(202);
    expect((await ok.json()).status).toBe('SUCCEEDED');
    for (const value of [
      standard.webhookSecret!,
      `bearer ${standard.webhookSecret}`,
      `Bearer wrong-${standard.webhookSecret}`,
    ]) {
      const res = await postInboundWebhook(standard.trigger.id, raw, { Authorization: value });
      expect(res.status).toBe(401);
    }

    const gitlab = await createWebhookTarget({
      authMode: 'BEARER_TOKEN',
      signatureHeader: 'X-Gitlab-Token',
    });
    const gitlabOk = await postInboundWebhook(gitlab.trigger.id, raw, {
      'X-Gitlab-Token': gitlab.webhookSecret!,
    });
    expect(gitlabOk.status).toBe(202);
    const gitlabBad = await postInboundWebhook(gitlab.trigger.id, raw, { 'X-Gitlab-Token': 'wrong' });
    expect(gitlabBad.status).toBe(401);
  }, 60_000);

  it('API-AUTO-09: 防探测统一 401 与零脏写', async () => {
    const before = await (await getDb()).collection('automationruns').countDocuments({});
    const trigger = await createWebhookTarget();
    const deleted = await createWebhookTarget();
    await gql(
      `mutation Delete($id: ID!) { deleteAutomationTrigger(id: $id) }`,
      { id: deleted.trigger.id },
      token,
    );
    const cron = await createTrigger(token, {
      name: uniqueName('enum-cron'),
      kind: 'CRON',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
      cronExpr: '*/15 * * * *',
      timezone: 'UTC',
    });
    const raw = Buffer.from('{}');
    const cases = [
      postInboundWebhook('not-an-id', raw, { 'X-ZAG-Signature-256': 'sha256=abc' }),
      postInboundWebhook(oid().toString(), raw, { 'X-ZAG-Signature-256': 'sha256=abc' }),
      postInboundWebhook(deleted.trigger.id, raw, { 'X-ZAG-Signature-256': signRawBody(deleted.webhookSecret!, raw) }),
      postInboundWebhook(cron.trigger.id, raw, { 'X-ZAG-Signature-256': 'sha256=abc' }),
      postInboundWebhook(trigger.trigger.id, raw, { 'X-ZAG-Signature-256': 'sha256=deadbeef' }),
    ];
    for (const response of await Promise.all(cases)) {
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'unauthorized' });
    }
    const after = await (await getDb()).collection('automationruns').countDocuments({});
    expect(after).toBe(before);
  }, 60_000);

  it('API-AUTO-10: rotateAutomationWebhookSecret 即时轮换生效', async () => {
    const trigger = await createWebhookTarget();
    const rotated = await rotateSecret(token, trigger.trigger.id);
    expect(rotated.webhookSecret).toMatch(/^zag_whsec_/);
    expect(rotated.webhookSecret).not.toBe(trigger.webhookSecret);
    expect(rotated.trigger.webhookSecretHint).toContain(rotated.webhookSecret.slice(-4));

    const raw = Buffer.from('{"rotate":true}');
    const oldRes = await postInboundWebhook(trigger.trigger.id, raw, {
      'X-ZAG-Signature-256': signRawBody(trigger.webhookSecret!, raw),
    });
    expect(oldRes.status).toBe(401);
    const newRes = await postInboundWebhook(trigger.trigger.id, raw, {
      'X-ZAG-Signature-256': signRawBody(rotated.webhookSecret, raw),
    });
    expect(newRes.status).toBe(202);
    expect((await newRes.json()).status).toBe('SUCCEEDED');
  }, 60_000);

  it('API-AUTO-11: 请求体超过 256 KiB 返回 413 且不创建 AutomationRun', async () => {
    const trigger = await createWebhookTarget();
    const before = await (await getDb()).collection('automationruns').countDocuments({ triggerId: oid(trigger.trigger.id) });
    const raw = Buffer.alloc(262_145, 0x20);
    const res = await postInboundWebhook(trigger.trigger.id, raw, {
      'X-ZAG-Signature-256': signRawBody(trigger.webhookSecret!, raw),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'payload_too_large' });
    const after = await (await getDb()).collection('automationruns').countDocuments({ triggerId: oid(trigger.trigger.id) });
    expect(after).toBe(before);
  }, 60_000);

  it('API-AUTO-12: 合法签名非法 JSON 返回 400 + runId 并入队失败通知；空体按 {} 受理', async () => {
    const botTrigger = await createTrigger(token, {
      name: uniqueName('bad-json'),
      kind: 'WEBHOOK',
      targetKind: 'BOT',
      targetConfig: botTargetConfig(),
    });
    const badRaw = Buffer.from('{not-json');
    const badRes = await postInboundWebhook(botTrigger.trigger.id, badRaw, {
      'X-ZAG-Signature-256': signRawBody(botTrigger.webhookSecret!, badRaw),
    });
    expect(badRes.status).toBe(400);
    const badBody = await badRes.json();
    expect(badBody).toMatchObject({ error: 'invalid_json' });
    expect(badBody.runId).toBeTruthy();
    const run = await findRunDoc(badBody.runId);
    expect(run).toMatchObject({ status: 'FAILED', errorCode: 'WEBHOOK_INVALID_JSON' });
    const outbox = await waitFor(
      async () => {
        const rows = await findAutomationOutbox({ eventId: `automation-run:${badBody.runId}` });
        return rows.length > 0 ? rows : undefined;
      },
      20_000,
      'invalid json failure notification',
    );
    expect(outbox[0]).toMatchObject({ category: 'AUTOMATION_FAILED', eventType: 'automation.run.failed' });

    const emptyTrigger = await createWebhookTarget();
    const emptyRaw = Buffer.alloc(0);
    const emptyRes = await postInboundWebhook(emptyTrigger.trigger.id, emptyRaw, {
      'X-ZAG-Signature-256': signRawBody(emptyTrigger.webhookSecret!, emptyRaw),
    });
    expect(emptyRes.status).toBe(202);
    expect((await emptyRes.json()).status).toBe('SUCCEEDED');
  }, 60_000);

  it('API-AUTO-13: Redis 滑动窗口限流 429 与 60s 审计节流', async () => {
    const trigger = await createTrigger(token, {
      name: uniqueName('rate'),
      kind: 'WEBHOOK',
      targetKind: 'BOT',
      targetConfig: botTargetConfig(),
      rateLimitPerMinute: 2,
    });
    const raw = Buffer.from('{"rate":1}');
    const headers = { 'X-ZAG-Signature-256': signRawBody(trigger.webhookSecret!, raw) };
    const first = await postInboundWebhook(trigger.trigger.id, raw, headers);
    const second = await postInboundWebhook(trigger.trigger.id, raw, headers);
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    for (let i = 0; i < 3; i += 1) {
      const res = await postInboundWebhook(trigger.trigger.id, raw, headers);
      expect(res.status).toBe(429);
      const retryAfter = Number(res.headers.get('retry-after'));
      expect(Number.isInteger(retryAfter) && retryAfter > 0).toBe(true);
      const body = await res.json();
      expect(body.error).toBe('rate_limited');
      expect(body.retryAfterSec).toBeGreaterThan(0);
    }
    const runs = await findRunsByTrigger(trigger.trigger.id);
    expect(runs.filter((run) => run.status === 'SKIPPED_RATE_LIMITED')).toHaveLength(1);
  }, 60_000);

  it('API-AUTO-14: 停用触发器收到合法 Webhook 返回 202 SKIPPED_DISABLED', async () => {
    const trigger = await createTrigger(token, {
      name: uniqueName('disabled'),
      kind: 'WEBHOOK',
      targetKind: 'BOT',
      targetConfig: botTargetConfig(),
    });
    await updateTrigger(token, trigger.trigger.id, { enabled: false });
    const raw = Buffer.from('{}');
    const res = await postInboundWebhook(trigger.trigger.id, raw, {
      'X-ZAG-Signature-256': signRawBody(trigger.webhookSecret!, raw),
    });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toMatchObject({ accepted: false, status: 'SKIPPED_DISABLED' });
    expect(body.runId).toBeTruthy();
    expect(await findRunDoc(body.runId)).toMatchObject({ status: 'SKIPPED_DISABLED' });
  }, 60_000);

  it('API-AUTO-15: 幂等去重命中、失败释放去重锁与 D1 全空占位符跳过', async () => {
    const trigger = await createWebhookTarget({
      dedupeKeyExpr: 'gitlab:{{payload.id}}',
      dedupeWindowSec: 300,
    });
    const payload = { id: 42, title: 'dedupe' };
    const first = await signedRequest(trigger.trigger.id, trigger.webhookSecret!, payload);
    expect(first.status).toBe(202);
    expect((await first.json()).status).toBe('SUCCEEDED');
    const second = await signedRequest(trigger.trigger.id, trigger.webhookSecret!, payload);
    expect(second.status).toBe(202);
    const secondBody = await second.json();
    expect(secondBody).toMatchObject({ accepted: false, status: 'SKIPPED_DEDUPE' });
    expect((await findRunDoc(secondBody.runId))?.dedupeKey).toBe('gitlab:42');

    const failFixture = await createSessionFixture(token, 'auto-dedupe-fail');
    extraFakes.push(failFixture.fake);
    const failTrigger = await createTrigger(token, {
      name: uniqueName('dedupe-release'),
      kind: 'WEBHOOK',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(failFixture.controllerId, failFixture.workingDirectoryId),
      dedupeKeyExpr: 'id:{{payload.id}}',
      dedupeWindowSec: 300,
    });
    await (await getDb())
      .collection('controllers')
      .updateOne({ _id: oid(failFixture.controllerId) }, { $set: { status: 'offline' } });
    const failed = await signedRequest(failTrigger.trigger.id, failTrigger.webhookSecret!, { id: 99 });
    expect(failed.status).toBe(202);
    const failedBody = await failed.json();
    expect(failedBody).toMatchObject({ status: 'FAILED', errorCode: 'TARGET_CONTROLLER_OFFLINE' });
    await (await getDb())
      .collection('controllers')
      .updateOne({ _id: oid(failFixture.controllerId) }, { $set: { status: 'online' } });
    const retried = await signedRequest(failTrigger.trigger.id, failTrigger.webhookSecret!, { id: 99 });
    expect(retried.status).toBe(202);
    expect((await retried.json()).status).toBe('SUCCEEDED');

    const d1Trigger = await createWebhookTarget({
      dedupeKeyExpr: 'alert:{{payload.alerts[0].fingerprint}}',
      dedupeWindowSec: 300,
    });
    for (const id of [1, 2]) {
      const res = await signedRequest(d1Trigger.trigger.id, d1Trigger.webhookSecret!, { id });
      expect(res.status).toBe(202);
      expect((await res.json()).status).toBe('SUCCEEDED');
    }
  }, 90_000);

  it('API-AUTO-16: 冷却防抖命中与失败保留冷却锁', async () => {
    const trigger = await createWebhookTarget({
      cooldownSec: 60,
      dedupeKeyExpr: 'payload.id',
      dedupeWindowSec: 300,
    });
    const first = await signedRequest(trigger.trigger.id, trigger.webhookSecret!, { id: 1 });
    expect(first.status).toBe(202);
    expect((await first.json()).status).toBe('SUCCEEDED');
    const rawBefore = await findTriggerDoc(trigger.trigger.id);
    const lastTriggeredBefore = rawBefore?.lastTriggeredAt?.getTime?.() ?? new Date(rawBefore?.lastTriggeredAt).getTime();
    const second = await signedRequest(trigger.trigger.id, trigger.webhookSecret!, { id: 2 });
    expect(second.status).toBe(202);
    expect(await second.json()).toMatchObject({ accepted: false, status: 'SKIPPED_COOLDOWN' });
    const rawAfter = await findTriggerDoc(trigger.trigger.id);
    const lastTriggeredAfter = rawAfter?.lastTriggeredAt?.getTime?.() ?? new Date(rawAfter?.lastTriggeredAt).getTime();
    expect(lastTriggeredAfter).toBe(lastTriggeredBefore);

    const failFixture = await createSessionFixture(token, 'auto-cooldown-fail');
    extraFakes.push(failFixture.fake);
    const failTrigger = await createTrigger(token, {
      name: uniqueName('cooldown-fail'),
      kind: 'WEBHOOK',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(failFixture.controllerId, failFixture.workingDirectoryId),
      cooldownSec: 60,
      dedupeKeyExpr: 'payload.id',
      dedupeWindowSec: 300,
    });
    await (await getDb())
      .collection('controllers')
      .updateOne({ _id: oid(failFixture.controllerId) }, { $set: { status: 'offline' } });
    const failed = await signedRequest(failTrigger.trigger.id, failTrigger.webhookSecret!, { id: 1 });
    expect((await failed.json()).status).toBe('FAILED');
    const blocked = await signedRequest(failTrigger.trigger.id, failTrigger.webhookSecret!, { id: 2 });
    expect((await blocked.json()).status).toBe('SKIPPED_COOLDOWN');
  }, 90_000);

  it('API-AUTO-17: 原型污染拒绝、鉴权头剥离与对象 {{json:...}} 单次序列化', async () => {
    await expectAutomationError(
      CREATE_TRIGGER_DOCUMENT,
      {
        input: {
          name: uniqueName('proto'),
          kind: 'WEBHOOK',
          targetKind: 'BOT',
          targetConfig: botTargetConfig(),
          payloadTemplate: '{{payload.__proto__.polluted}}',
        },
      },
      token,
      'AUTOMATION_INVALID_TEMPLATE',
    );
    const trigger = await createTrigger(token, {
      name: uniqueName('template'),
      kind: 'WEBHOOK',
      targetKind: 'BOT',
      targetConfig: botTargetConfig(),
      payloadTemplate:
        '{{payload.issue.title}}|{{headers.x-custom-event}}|{{headers.authorization}}|{{headers.x-gitlab-token}}|{{json:payload.meta}}|{{uri:payload.title}}',
    });
    const result = await testTrigger(token, trigger.trigger.id, {
      dryRun: true,
      samplePayloadJson: JSON.stringify({
        issue: { title: 'Fix login' },
        meta: { env: 'prod' },
        title: 'a b/c',
      }),
      sampleHeaders: {
        'X-Custom-Event': 'deploy',
        authorization: 'Bearer top-secret',
        'x-gitlab-token': 'glpat-secret',
      },
    });
    expect(result.renderedPrompt).toBe(
      ['Fix login', 'deploy', '', '', '{"env":"prod"}', 'a%20b%2Fc'].join('|'),
    );
    expect(result.renderedPrompt).not.toContain('top-secret');
    expect(result.renderedPrompt).not.toContain('glpat-secret');

    // 自定义 signatureHeader 动态剥离：BEARER_TOKEN 与 HMAC_SHA256 两种模式
    for (const spec of [
      { authMode: 'BEARER_TOKEN' as const, signatureHeader: 'X-My-Token', label: 'token-bearer' },
      {
        authMode: 'HMAC_SHA256' as const,
        signatureHeader: 'X-My-Signature',
        signatureFormat: 'HEX' as const,
        label: 'token-hmac',
      },
    ]) {
      const headerLower = spec.signatureHeader.toLowerCase();
      const customTrigger = await createTrigger(token, {
        name: uniqueName(spec.label),
        kind: 'WEBHOOK',
        targetKind: 'BOT',
        targetConfig: botTargetConfig(),
        authMode: spec.authMode,
        signatureHeader: spec.signatureHeader,
        ...(spec.signatureFormat ? { signatureFormat: spec.signatureFormat } : {}),
        payloadTemplate: `{{headers.${headerLower}}}|{{payload.ok}}`,
        dedupeKeyExpr: `k:{{headers.${headerLower}}}`,
      });
      const dry = await testTrigger(token, customTrigger.trigger.id, {
        dryRun: true,
        samplePayloadJson: JSON.stringify({ ok: true }),
        sampleHeaders: { [spec.signatureHeader]: 'custom-secret-token' },
      });
      expect(dry.renderedPrompt).toBe('|true');
      expect(dry.renderedPrompt).not.toContain('custom-secret-token');
      expect(dry.extractedDedupeKey).toBeNull();

      const raw = Buffer.from(JSON.stringify({ ok: true }));
      const headers: Record<string, string> =
        spec.authMode === 'BEARER_TOKEN'
          ? { [spec.signatureHeader]: customTrigger.webhookSecret! }
          : {
              [spec.signatureHeader]: signRawBody(
                customTrigger.webhookSecret!,
                raw,
                spec.signatureFormat ?? 'HEX',
              ),
            };
      const inbound = await postInboundWebhook(customTrigger.trigger.id, raw, headers);
      expect(inbound.status).toBe(202);
      const inboundBody = await inbound.json();
      expect(inboundBody.status).toBe('FAILED');
      expect(inboundBody.errorCode).toBe('BOT_RUNTIME_UNAVAILABLE');
      const run = await findRunDoc(inboundBody.runId);
      expect(run?.dedupeKey).toBeNull();
      expect(JSON.stringify(run)).not.toContain('custom-secret-token');
      expect(JSON.stringify(run)).not.toContain(customTrigger.webhookSecret!);
      const outbox = await waitFor(
        async () => {
          const rows = await findAutomationOutbox({ eventId: `automation-run:${inboundBody.runId}` });
          return rows.length > 0 ? rows : undefined;
        },
        20_000,
        'custom signature header failure notification',
      );
      expect(JSON.stringify(outbox[0])).not.toContain('custom-secret-token');
      expect(JSON.stringify(outbox[0])).not.toContain(customTrigger.webhookSecret!);
    }
  }, 90_000);

  it('API-AUTO-18: 超长模板静态分片与 32,000 字符预预算安全截断', async () => {
    const trigger = await createTrigger(token, {
      name: uniqueName('long-template'),
      kind: 'WEBHOOK',
      targetKind: 'BOT',
      targetConfig: botTargetConfig(),
      payloadTemplate: `${'A'.repeat(6000)}{{payload.body}}`,
    });
    const result = await testTrigger(token, trigger.trigger.id, {
      dryRun: true,
      samplePayloadJson: JSON.stringify({ body: 'B'.repeat(50_000) }),
    });
    expect(result.dryRun).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.renderedPrompt.length).toBeLessThanOrEqual(32_000);
    expect(result.renderedPrompt.endsWith('[... 内容已按自动化长度上限截断]')).toBe(true);
  }, 60_000);

  it('API-AUTO-21: WORKFLOW 目标派发（autoComplete=true）与 #882 控制器并发排队', async () => {
    const wfFixture = await createSessionFixture(token, 'auto-wf-queue');
    extraFakes.push(wfFixture.fake);
    await setControllerMaxConcurrentWorkflows(token, wfFixture.controllerId, 1);
    const { configuredWorkflowId } = await createConfiguredWorkflowFixture(
      token,
      wfFixture.controllerId,
      'auto-wf-queue',
    );
    const trigger = await createTrigger(token, {
      name: uniqueName('workflow-dispatch'),
      kind: 'WEBHOOK',
      targetKind: 'WORKFLOW',
      targetConfig: workflowTargetConfig(configuredWorkflowId, wfFixture.workingDirectoryId, {
        instanceNameTemplate: `修复-{{payload.id}}-${'x'.repeat(100)}`,
        autoCompleteFirstHumanNode: true,
      }),
      payloadTemplate: '修复任务 {{payload.id}}',
    });
    const res1 = await signedRequest(trigger.trigger.id, trigger.webhookSecret!, { id: 1 });
    const res2 = await signedRequest(trigger.trigger.id, trigger.webhookSecret!, { id: 2 });
    expect(res1.status).toBe(202);
    expect(res2.status).toBe(202);
    const body1 = await res1.json();
    const body2 = await res2.json();
    expect(body1).toMatchObject({
      accepted: true,
      status: 'SUCCEEDED',
      createdResourceType: 'WORKFLOW_INSTANCE',
    });
    expect(body2).toMatchObject({
      accepted: true,
      status: 'SUCCEEDED',
      createdResourceType: 'WORKFLOW_INSTANCE',
    });
    const instance1 = await findWorkflowInstanceDoc(body1.createdResourceId);
    const instance2 = await findWorkflowInstanceDoc(body2.createdResourceId);
    expect(instance1?.name.length).toBeLessThanOrEqual(64);
    expect(instance2?.name.length).toBeLessThanOrEqual(64);
    expect(instance1?.name.length).toBeGreaterThanOrEqual(1);
    expect(instance2?.name.length).toBeLessThanOrEqual(64);
    expect(instance1?.resourceScopeId ?? null).toBeNull();
    expect(instance2?.resourceScopeId ?? null).toBeNull();
    expect(instance1?.isolationMode).toBe('SHARED');

    const nodeStatus = async (instanceId: string, nodeKey: string) => {
      const doc = await findWorkflowInstanceDoc(instanceId);
      return (doc?.nodes ?? []).find((node: any) => node.nodeKey === nodeKey)?.status;
    };
    await waitFor(
      async () => {
        const s1 = await nodeStatus(body1.createdResourceId, 'run');
        const s2 = await nodeStatus(body2.createdResourceId, 'run');
        return s1 === 'RUNNING' && s2 === 'QUEUED' ? true : undefined;
      },
      25_000,
      'workflow concurrency QUEUED state',
    );
    const fresh1 = await findWorkflowInstanceDoc(body1.createdResourceId);
    const human1 = (fresh1?.nodes ?? []).find((node: any) => node.nodeKey === 'input');
    expect(human1?.status).toBe('DONE');
    expect(JSON.stringify(fresh1?.blackboard ?? {})).toContain('修复任务 1');
    expect(await nodeStatus(body1.createdResourceId, 'run')).toBe('RUNNING');
    expect(await nodeStatus(body2.createdResourceId, 'run')).toBe('QUEUED');
  }, 90_000);

  it('API-AUTO-22: WORKFLOW 目标手动确认模式（autoCompleteFirstHumanNode=false）', async () => {
    const wfFixture = await createSessionFixture(token, 'auto-wf-manual');
    extraFakes.push(wfFixture.fake);
    const { configuredWorkflowId } = await createConfiguredWorkflowFixture(
      token,
      wfFixture.controllerId,
      'auto-wf-manual',
    );
    const trigger = await createTrigger(token, {
      name: uniqueName('workflow-manual'),
      kind: 'WEBHOOK',
      targetKind: 'WORKFLOW',
      targetConfig: workflowTargetConfig(configuredWorkflowId, wfFixture.workingDirectoryId, {
        autoCompleteFirstHumanNode: false,
      }),
    });
    const res = await signedRequest(trigger.trigger.id, trigger.webhookSecret!, { id: 22 });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toMatchObject({
      accepted: true,
      status: 'SUCCEEDED',
      createdResourceType: 'WORKFLOW_INSTANCE',
    });
    const instance = await findWorkflowInstanceDoc(body.createdResourceId);
    const human = (instance?.nodes ?? []).find((node: any) => node.nodeKey === 'input');
    const ai = (instance?.nodes ?? []).find((node: any) => node.nodeKey === 'run');
    expect(human?.status).toBe('READY');
    expect(ai?.status).toBe('INITIALIZING');
  }, 60_000);

  it('API-AUTO-23: SESSION 目标预设标题防覆写与空模板行为', async () => {
    const trigger = await createWebhookTarget({
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId, {
        titleTemplate: '告警-{{payload.id}}',
      }),
      payloadTemplate: '请排查超长故障描述 {{payload.id}}',
    });
    const res = await signedRequest(trigger.trigger.id, trigger.webhookSecret!, { id: 101 });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toMatchObject({
      accepted: true,
      status: 'SUCCEEDED',
      createdResourceType: 'SESSION',
    });
    const sessionId = body.createdResourceId as string;
    await waitFor(
      async () => {
        const session = await findSessionDoc(sessionId);
        if (session?.title !== '告警-101') return undefined;
        const messages = await (await getDb())
          .collection('acpmessages')
          .countDocuments({ sessionId: oid(sessionId), direction: 'input' });
        return messages > 0 ? true : undefined;
      },
      25_000,
      'session title preserved after queued message dispatch',
    );
    expect((await findSessionDoc(sessionId))?.title).toBe('告警-101');

    const emptyTrigger = await createWebhookTarget({ payloadTemplate: null });
    const emptyRes = await signedRequest(emptyTrigger.trigger.id, emptyTrigger.webhookSecret!, { id: 102 });
    expect(emptyRes.status).toBe(202);
    const emptyBody = await emptyRes.json();
    expect(emptyBody).toMatchObject({ accepted: true, status: 'SUCCEEDED', createdResourceType: 'SESSION' });
    const queued = await (await getDb())
      .collection('sessionqueuedprompts')
      .countDocuments({ sessionId: oid(emptyBody.createdResourceId) });
    expect(queued).toBe(0);
  }, 90_000);

  it('API-AUTO-24: WORKGROUP 目标参数映射与归档工作组失败', async () => {
    const wgFixture = await createSessionFixture(token, 'auto-workgroup');
    extraFakes.push(wgFixture.fake);
    const activeGroup = await createWorkgroupAndWait(token, wgFixture.fake, {
      controllerId: wgFixture.controllerId,
      controllerWorkspaceId: wgFixture.workingDirectoryId,
      name: uniqueName('auto-wg'),
      goal: '自动化派发目标',
      worktreeMode: 'NONE',
    });
    const trigger = await createTrigger(token, {
      name: uniqueName('workgroup-dispatch'),
      kind: 'WEBHOOK',
      targetKind: 'WORKGROUP',
      targetConfig: workgroupTargetConfig(activeGroup.view.id, {
        receiverSlugs: ['orchestrator'],
        delivery: 'QUEUE',
      }),
      payloadTemplate: null,
    });
    const res = await signedRequest(trigger.trigger.id, trigger.webhookSecret!, { id: 24 });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toMatchObject({
      accepted: true,
      status: 'SUCCEEDED',
      createdResourceType: 'WORKGROUP',
    });
    const messages = await (await getDb())
      .collection('workgroupmessages')
      .find({ workgroupId: oid(activeGroup.view.id) })
      .toArray();
    expect(messages.length).toBeGreaterThan(0);
    const last = messages[messages.length - 1];
    expect(last.receiverSlugs).toContain('orchestrator');
    expect(String(last.body)).toContain('由自动化触发器');

    const archivedGroup = await createWorkgroupAndWait(token, wgFixture.fake, {
      controllerId: wgFixture.controllerId,
      controllerWorkspaceId: wgFixture.workingDirectoryId,
      name: uniqueName('auto-wg-archived'),
      goal: '自动化归档目标',
      worktreeMode: 'NONE',
    });
    await archiveWorkgroup(token, archivedGroup.view.id, false);
    const archivedTrigger = await createTrigger(token, {
      name: uniqueName('workgroup-archived'),
      kind: 'WEBHOOK',
      targetKind: 'WORKGROUP',
      targetConfig: workgroupTargetConfig(archivedGroup.view.id, {
        receiverSlugs: ['orchestrator'],
        delivery: 'QUEUE',
      }),
    });
    const archivedRes = await signedRequest(
      archivedTrigger.trigger.id,
      archivedTrigger.webhookSecret!,
      { id: 25 },
    );
    expect(archivedRes.status).toBe(202);
    const archivedBody = await archivedRes.json();
    expect(archivedBody).toMatchObject({
      accepted: false,
      status: 'FAILED',
      errorCode: 'TARGET_RESOURCE_NOT_FOUND',
    });
    const outbox = await waitFor(
      async () => {
        const rows = await findAutomationOutbox({ eventId: `automation-run:${archivedBody.runId}` });
        return rows.length > 0 ? rows : undefined;
      },
      20_000,
      'archived workgroup failure notification',
    );
    expect(outbox[0]).toMatchObject({ category: 'AUTOMATION_FAILED' });
  }, 90_000);

  it('API-AUTO-25: BOT 目标端口解耦降级返回 BOT_RUNTIME_UNAVAILABLE 并留痕通知', async () => {
    const trigger = await createTrigger(token, {
      name: uniqueName('bot-dispatch'),
      kind: 'WEBHOOK',
      targetKind: 'BOT',
      targetConfig: botTargetConfig(),
    });
    const res = await signedRequest(trigger.trigger.id, trigger.webhookSecret!, { id: 25 });
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body).toMatchObject({
      accepted: false,
      status: 'FAILED',
      errorCode: 'BOT_RUNTIME_UNAVAILABLE',
    });
    const run = await findRunDoc(body.runId);
    expect(run).toMatchObject({ status: 'FAILED', errorCode: 'BOT_RUNTIME_UNAVAILABLE' });
    expect(String(run?.error ?? '')).toContain('Bot');
    const outbox = await waitFor(
      async () => {
        const rows = await findAutomationOutbox({ eventId: `automation-run:${body.runId}` });
        return rows.length > 0 ? rows : undefined;
      },
      20_000,
      'bot runtime failure notification',
    );
    expect(outbox[0]).toMatchObject({ category: 'AUTOMATION_FAILED' });
  }, 60_000);
});
