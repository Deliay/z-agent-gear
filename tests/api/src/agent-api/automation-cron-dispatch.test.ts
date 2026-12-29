/**
 * API-AUTO-26 / 27 / 31：Cron 调度、多副本 CAS 抢占、Misfire 跳过、冷却降级防自锁、创建者失权回退通知。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertAutomationEnv,
  botTargetConfig,
  cleanupTriggerRedis,
  connectAutomationDb,
  createFrontUser,
  createSessionFixture,
  createTeamTenantWorkspace,
  createTrigger,
  expectAutomationError,
  findAutomationOutbox,
  findRunDoc,
  findRunsByTrigger,
  findTriggerDoc,
  getDb,
  listRuns,
  oid,
  personalWorkspaceId,
  postInboundWebhook,
  sessionTargetConfig,
  signRawBody,
  uniqueName,
  waitFor,
  type FakeController,
  type FrontUser,
} from './automation-support.js';
import { GET_RUNS_DOCUMENT } from './automation-support.js';

describe('Cron 调度与失权回退（API-AUTO）', () => {
  let user: FrontUser;
  let token: string;
  let fixture: { fake: FakeController; controllerId: string; workingDirectoryId: string };
  const extraFakes: FakeController[] = [];

  beforeAll(async () => {
    assertAutomationEnv();
    await connectAutomationDb();
    user = await createFrontUser();
    token = user.token;
    fixture = await createSessionFixture(token, 'auto-cron');
  }, 90_000);

  afterAll(async () => {
    fixture?.fake?.disconnect();
    for (const fake of extraFakes) fake.disconnect();
  });

  it('API-AUTO-26: Cron 到点触发与多副本并发抢占幂等', async () => {
    const trigger = await createTrigger(token, {
      name: uniqueName('cron-due'),
      kind: 'CRON',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
      cronExpr: '*/15 * * * *',
      timezone: 'UTC',
      payloadTemplate: 'cron {{trigger.name}}',
    });
    const triggerId = trigger.trigger.id;
    await cleanupTriggerRedis(triggerId);
    const db = await getDb();
    const due = new Date(Date.now() - 5_000);
    await db
      .collection('automationtriggers')
      .updateOne({ _id: oid(triggerId) }, { $set: { nextRunAt: due, lastTriggeredAt: null } });

    const runs = await waitFor(
      async () => {
        const rows = (await db.collection('automationruns').find({ triggerId: oid(triggerId), source: 'CRON' }).toArray()) as any[];
        return rows.length > 0 ? rows : undefined;
      },
      60_000,
      'cron due run',
    );
    await waitFor(
      async () => {
        const rows = (await db.collection('automationruns').find({ triggerId: oid(triggerId), source: 'CRON' }).toArray()) as any[];
        return rows.length === 1 && rows[0].status === 'SUCCEEDED' ? true : undefined;
      },
      30_000,
      'cron run SUCCEEDED',
    );
    const freshTrigger = await findTriggerDoc(triggerId);
    expect(new Date(freshTrigger?.nextRunAt).getTime()).toBeGreaterThan(Date.now() - 10_000);
    expect(freshTrigger?.lastTriggeredAt).toBeInstanceOf(Date);
    const finalRuns = (await db.collection('automationruns').find({ triggerId: oid(triggerId), source: 'CRON' }).toArray()) as any[];
    expect(finalRuns).toHaveLength(1);
    expect(finalRuns[0].status).toBe('SUCCEEDED');

    // 多副本并发抢占：同一 (nextRunAt=T0) 条件 CAS 仅 1 个成功
    const casTrigger = await createTrigger(token, {
      name: uniqueName('cron-cas'),
      kind: 'CRON',
      targetKind: 'BOT',
      targetConfig: botTargetConfig(),
      cronExpr: '*/15 * * * *',
      timezone: 'UTC',
    });
    const t0 = new Date(Date.now() + 3600_000);
    await db.collection('automationtriggers').updateOne(
      { _id: oid(casTrigger.trigger.id) },
      { $set: { nextRunAt: t0 } },
    );
    const filter = {
      _id: oid(casTrigger.trigger.id),
      kind: 'CRON',
      enabled: true,
      deletedAt: null,
      nextRunAt: t0,
    };
    const [claimA, claimB] = await Promise.all([
      db.collection('automationtriggers').findOneAndUpdate(
        filter,
        { $set: { nextRunAt: new Date(t0.getTime() + 900_000) } },
        { returnDocument: 'before' },
      ),
      db.collection('automationtriggers').findOneAndUpdate(
        filter,
        { $set: { nextRunAt: new Date(t0.getTime() + 1_800_000) } },
        { returnDocument: 'before' },
      ),
    ]);
    const winners = [claimA, claimB].filter(Boolean);
    expect(winners).toHaveLength(1);
  }, 120_000);

  it('API-AUTO-27: 超过 2 分钟宽限窗口 Misfire 跳过（0 补发）与冷却降级防自锁', async () => {
    const misfire = await createTrigger(token, {
      name: uniqueName('cron-misfire'),
      kind: 'CRON',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
      cronExpr: '*/15 * * * *',
      timezone: 'UTC',
    });
    await cleanupTriggerRedis(misfire.trigger.id);
    const db = await getDb();
    const oldRun = new Date(Date.now() - 300_000);
    await db.collection('automationtriggers').updateOne(
      { _id: oid(misfire.trigger.id) },
      { $set: { nextRunAt: oldRun, lastTriggeredAt: null } },
    );
    await waitFor(
      async () => {
        const doc = await findTriggerDoc(misfire.trigger.id);
        const next = doc?.nextRunAt ? new Date(doc.nextRunAt).getTime() : 0;
        return next > Date.now() ? true : undefined;
      },
      60_000,
      'misfire nextRunAt advanced',
    );
    const misfireRuns = await findRunsByTrigger(misfire.trigger.id);
    expect(misfireRuns.filter((run) => run.source === 'CRON')).toHaveLength(0);
    expect((await findTriggerDoc(misfire.trigger.id))?.lastTriggeredAt).toBeNull();

    const cooldown = await createTrigger(token, {
      name: uniqueName('cron-cooldown'),
      kind: 'CRON',
      targetKind: 'SESSION',
      targetConfig: sessionTargetConfig(fixture.controllerId, fixture.workingDirectoryId),
      cronExpr: '*/15 * * * *',
      timezone: 'UTC',
      cooldownSec: 60,
    });
    await cleanupTriggerRedis(cooldown.trigger.id);
    await db.collection('automationtriggers').updateOne(
      { _id: oid(cooldown.trigger.id) },
      { $set: { nextRunAt: new Date(Date.now() - 5_000), lastTriggeredAt: null } },
    );
    const run = await waitFor(
      async () => {
        const rows = (await db
          .collection('automationruns')
          .find({ triggerId: oid(cooldown.trigger.id), source: 'CRON' })
          .toArray()) as any[];
        return rows.length > 0 ? rows[0] : undefined;
      },
      60_000,
      'cron cooldown fallback run',
    );
    expect(run.status).toBe('SUCCEEDED');
  }, 120_000);

  it('API-AUTO-31: 创建者失权/移出租户实时权限复核与管理员通知回退', async () => {
    // 场景 1：团队 admin1 在全局工作区 G 创建触发器后降权为 developer（保留另一活跃 admin2）
    const admin1 = await createFrontUser();
    const admin2 = await createFrontUser();
    const team = await createTeamTenantWorkspace({
      adminUserId: admin1.userId,
      memberUserId: admin2.userId,
    });
    const db = await getDb();
    // fixture 中 admin2 默认 developer；提升为 admin
    await db.collection('tenantmembers').updateOne(
      { tenantId: oid(team.teamTenantId), userId: oid(admin2.userId) },
      { $set: { role: 'admin' } },
    );
    const globalHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const trigger1 = await createTrigger(
      admin1.token,
      {
        name: uniqueName('perm-global'),
        kind: 'WEBHOOK',
        targetKind: 'BOT',
        targetConfig: botTargetConfig(),
      },
      globalHeaders,
    );
    // admin1 降权为 developer
    await db.collection('tenantmembers').updateOne(
      { tenantId: oid(team.teamTenantId), userId: oid(admin1.userId) },
      { $set: { role: 'developer' } },
    );
    const raw1 = Buffer.from('{"case":1}');
    const res1 = await postInboundWebhook(trigger1.trigger.id, raw1, {
      'X-ZAG-Signature-256': signRawBody(trigger1.webhookSecret!, raw1),
    });
    expect(res1.status).toBe(202);
    const body1 = await res1.json();
    expect(body1).toMatchObject({
      accepted: false,
      status: 'FAILED',
      errorCode: 'AUTOMATION_ACTOR_PERMISSION_DENIED',
    });
    expect((await findRunDoc(body1.runId))?.errorCode).toBe('AUTOMATION_ACTOR_PERMISSION_DENIED');

    const adminOutbox1 = await waitFor(
      async () => {
        const rows = await findAutomationOutbox({
          eventId: `automation-run:${body1.runId}:admin:${admin2.userId}`,
        });
        return rows.length > 0 ? rows : undefined;
      },
      20_000,
      'admin fallback notification (global demotion)',
    );
    expect(adminOutbox1[0]).toMatchObject({
      userId: oid(admin2.userId),
      category: 'AUTOMATION_FAILED',
      eventType: 'automation.run.failed',
    });
    const creatorOutbox1 = await findAutomationOutbox({
      eventId: `automation-run:${body1.runId}`,
    });
    expect(creatorOutbox1.filter((row) => String(row.userId) === admin1.userId)).toHaveLength(0);
    expect(
      await db.collection('notificationoutbox').countDocuments({
        userId: oid(admin1.userId),
        category: 'AUTOMATION_FAILED',
      }),
    ).toBe(0);

    // 场景 2：团队成员 M 在普通工作区 W1 创建触发器后被移出团队租户
    const adminX = await createFrontUser();
    const member = await createFrontUser();
    const team2 = await createTeamTenantWorkspace({
      adminUserId: adminX.userId,
      memberUserId: member.userId,
    });
    const w1Headers = { 'x-workspace-id': team2.normalWorkspaceId };
    const trigger2 = await createTrigger(
      member.token,
      {
        name: uniqueName('perm-member'),
        kind: 'WEBHOOK',
        targetKind: 'BOT',
        targetConfig: botTargetConfig(),
      },
      w1Headers,
    );
    await db.collection('tenantmembers').deleteOne({
      tenantId: oid(team2.teamTenantId),
      userId: oid(member.userId),
    });
    const raw2 = Buffer.from('{"case":2}');
    const res2 = await postInboundWebhook(trigger2.trigger.id, raw2, {
      'X-ZAG-Signature-256': signRawBody(trigger2.webhookSecret!, raw2),
    });
    expect(res2.status).toBe(202);
    const body2 = await res2.json();
    expect(body2).toMatchObject({
      accepted: false,
      status: 'FAILED',
      errorCode: 'AUTOMATION_ACTOR_PERMISSION_DENIED',
    });
    const adminOutbox2 = await waitFor(
      async () => {
        const rows = await findAutomationOutbox({
          eventId: `automation-run:${body2.runId}:admin:${adminX.userId}`,
        });
        return rows.length > 0 ? rows : undefined;
      },
      20_000,
      'admin fallback notification (member removed)',
    );
    expect(adminOutbox2[0]).toMatchObject({
      userId: oid(adminX.userId),
      category: 'AUTOMATION_FAILED',
    });
    expect(
      await db.collection('notificationoutbox').countDocuments({
        userId: oid(member.userId),
        category: 'AUTOMATION_FAILED',
      }),
    ).toBe(0);
    expect(
      await findAutomationOutbox({ eventId: `automation-run:${body2.runId}` }),
    ).toHaveLength(0);

    // 场景 3：团队成员仍在租户但被移出普通工作区 WorkspaceMember
    const adminW = await createFrontUser();
    const memberW = await createFrontUser();
    const team3 = await createTeamTenantWorkspace({
      adminUserId: adminW.userId,
      memberUserId: memberW.userId,
    });
    const w3Headers = { 'x-workspace-id': team3.normalWorkspaceId };
    const trigger3 = await createTrigger(
      memberW.token,
      {
        name: uniqueName('perm-ws-member'),
        kind: 'WEBHOOK',
        targetKind: 'BOT',
        targetConfig: botTargetConfig(),
      },
      w3Headers,
    );
    await db.collection('workspacemembers').deleteOne({
      workspaceId: oid(team3.normalWorkspaceId),
      userId: oid(memberW.userId),
    });
    const raw3 = Buffer.from('{"case":3}');
    const res3 = await postInboundWebhook(trigger3.trigger.id, raw3, {
      'X-ZAG-Signature-256': signRawBody(trigger3.webhookSecret!, raw3),
    });
    expect(res3.status).toBe(202);
    const body3 = await res3.json();
    expect(body3).toMatchObject({
      accepted: false,
      status: 'FAILED',
      errorCode: 'AUTOMATION_ACTOR_PERMISSION_DENIED',
    });
    const adminOutbox3 = await waitFor(
      async () => {
        const rows = await findAutomationOutbox({
          eventId: `automation-run:${body3.runId}:admin:${adminW.userId}`,
        });
        return rows.length > 0 ? rows : undefined;
      },
      20_000,
      'admin fallback notification (workspace member removed)',
    );
    expect(adminOutbox3[0]).toMatchObject({ userId: oid(adminW.userId), category: 'AUTOMATION_FAILED' });
    expect(
      await db.collection('notificationoutbox').countDocuments({
        userId: oid(memberW.userId),
        category: 'AUTOMATION_FAILED',
      }),
    ).toBe(0);

    // 场景 4：Webhook 非法 JSON 失败分支的创建者已降权为 global developer → 回退活跃 admin
    const adminInv = await createFrontUser();
    const adminInv2 = await createFrontUser();
    const team4 = await createTeamTenantWorkspace({
      adminUserId: adminInv.userId,
      memberUserId: adminInv2.userId,
    });
    const invHeaders = { 'x-workspace-id': team4.globalWorkspaceId };
    const trigger4 = await createTrigger(
      adminInv.token,
      {
        name: uniqueName('invalid-json-demoted'),
        kind: 'WEBHOOK',
        targetKind: 'BOT',
        targetConfig: botTargetConfig(),
      },
      invHeaders,
    );
    await db.collection('tenantmembers').updateOne(
      { tenantId: oid(team4.teamTenantId), userId: oid(adminInv.userId) },
      { $set: { role: 'developer' } },
    );
    await db.collection('tenantmembers').updateOne(
      { tenantId: oid(team4.teamTenantId), userId: oid(adminInv2.userId) },
      { $set: { role: 'admin' } },
    );
    const raw4 = Buffer.from('{bad-json');
    const res4 = await postInboundWebhook(trigger4.trigger.id, raw4, {
      'X-ZAG-Signature-256': signRawBody(trigger4.webhookSecret!, raw4),
    });
    expect(res4.status).toBe(400);
    const body4 = await res4.json();
    expect(body4).toMatchObject({ error: 'invalid_json' });
    const run4 = await findRunDoc(body4.runId);
    expect(run4).toMatchObject({ status: 'FAILED', errorCode: 'WEBHOOK_INVALID_JSON' });
    const adminOutbox4 = await waitFor(
      async () => {
        const rows = await findAutomationOutbox({
          eventId: `automation-run:${body4.runId}:admin:${adminInv2.userId}`,
        });
        return rows.length > 0 ? rows : undefined;
      },
      20_000,
      'admin fallback notification (invalid json + demoted creator)',
    );
    expect(adminOutbox4[0]).toMatchObject({ userId: oid(adminInv2.userId), category: 'AUTOMATION_FAILED' });
    expect(
      await db.collection('notificationoutbox').countDocuments({
        userId: oid(adminInv.userId),
        category: 'AUTOMATION_FAILED',
      }),
    ).toBe(0);
  }, 120_000);
});
