import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { AutomationTriggerService } from './trigger-service.js';
import { runWithWorkspace, type WorkspaceContext } from '../workspace-context.js';
import { toGraphQLError } from './errors.js';

let server: MongoMemoryServer;
const service = new AutomationTriggerService();

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-automation-trigger-service-test'));
}, 60_000);
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});
const db = () => mongoose.connection.db!;

function context(overrides: Partial<WorkspaceContext> = {}): WorkspaceContext {
  return {
    id: String(overrides.id ?? workspaceId),
    tenantId: String(overrides.tenantId ?? tenantId),
    type: 'normal',
    role: 'admin',
    readOnly: false,
    globalWorkspaceId: String(globalWorkspaceId),
    ...overrides,
  };
}

let tenantId: string;
let workspaceId: string;
let globalWorkspaceId: string;
let userId: string;
let controllerId: string;
let directoryId: string;

beforeAll(() => {
  tenantId = new mongoose.Types.ObjectId().toString();
  workspaceId = new mongoose.Types.ObjectId().toString();
  globalWorkspaceId = new mongoose.Types.ObjectId().toString();
  userId = new mongoose.Types.ObjectId().toString();
  controllerId = new mongoose.Types.ObjectId().toString();
  directoryId = new mongoose.Types.ObjectId().toString();
});

beforeEach(async () => {
  for (const name of ['automationtriggers', 'automationruns', 'controllers', 'workingdirectories']) {
    await db().collection(name).deleteMany({});
  }
  await db().collection('controllers').insertOne({
    _id: new mongoose.Types.ObjectId(controllerId),
    userId: new mongoose.Types.ObjectId(userId),
    tenantId: new mongoose.Types.ObjectId(tenantId),
    workspaceId: new mongoose.Types.ObjectId(workspaceId),
    name: 'local-controller',
    hostname: 'host-1',
    type: 'local',
    status: 'online',
    keyId: new mongoose.Types.ObjectId(),
    version: '2.30.0',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db().collection('workingdirectories').insertOne({
    _id: new mongoose.Types.ObjectId(directoryId),
    userId: new mongoose.Types.ObjectId(userId),
    tenantId: new mongoose.Types.ObjectId(tenantId),
    controllerId: new mongoose.Types.ObjectId(controllerId),
    name: 'demo-repo',
    path: '/repo',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
});

const sessionTarget = () => ({
  session: {
    controllerId,
    workingDirectoryId: directoryId,
    acpServerType: 'opencode',
    initNewWorktree: false,
  },
});

describe('AutomationTriggerService（CRUD/密钥/隔离/只读）', () => {
  it('创建 WEBHOOK：一次性密钥 + 密文落库 + 读侧不含明文/空对象归一化', async () => {
    const created = await runWithWorkspace(context(), () =>
      service.create(userId, {
        name: '告警触发器',
        kind: 'WEBHOOK',
        targetKind: 'SESSION',
        targetConfig: sessionTarget(),
        authMode: 'HMAC_SHA256',
        payloadTemplate: '告警 {{payload.id}}',
        dedupeKeyExpr: 'k:{{payload.id}}',
      }),
    );
    expect(created.webhookSecret).toMatch(/^zag_whsec_/);
    expect(created.trigger.webhookSecretSet).toBe(true);
    expect(created.trigger.webhookSecretHint).toContain(created.webhookSecret!.slice(-4));
    expect(created.trigger.signatureHeader).toBe('X-ZAG-Signature-256');
    expect(created.trigger.signatureFormat).toBe('SHA256_HEX_PREFIXED');
    expect(created.trigger.rateLimitPerMinute).toBe(30);
    expect(created.trigger.webhookUrl).toBe(
      `http://localhost:10001/api/webhooks/inbound/${created.trigger.id}`,
    );
    expect(created.trigger.targetConfig.workflow).toBeNull();
    expect(created.trigger.targetConfig.workgroup).toBeNull();
    expect(created.trigger.targetConfig.bot).toBeNull();
    expect(created.trigger).not.toHaveProperty('webhookSecretEncrypted');

    const raw = await db()
      .collection('automationtriggers')
      .findOne({ _id: new mongoose.Types.ObjectId(created.trigger.id) });
    expect(raw?.webhookSecretEncrypted).toMatchObject({
      iv: expect.any(String),
      ciphertext: expect.any(String),
      tag: expect.any(String),
    });
    expect(JSON.stringify(raw)).not.toContain(created.webhookSecret);
    expect(raw?.tenantId?.toString()).toBe(tenantId);
    expect(raw?.workspaceId?.toString()).toBe(workspaceId);

    const fetched = await runWithWorkspace(context(), () => service.get(created.trigger.id, userId));
    expect(fetched?.webhookSecretHint).toBe(created.trigger.webhookSecretHint);
    expect(fetched).not.toHaveProperty('webhookSecret');
    expect(fetched).not.toHaveProperty('webhookSecretEncrypted');
  });

  it('创建 CRON：清除 dedupe 字段、计算 nextRunAt；停用置 null、启用重算、软删除', async () => {
    const created = await runWithWorkspace(context(), () =>
      service.create(userId, {
        name: '定时巡检',
        kind: 'CRON',
        targetKind: 'SESSION',
        targetConfig: sessionTarget(),
        cronExpr: '*/15 * * * *',
        timezone: 'Asia/Shanghai',
        dedupeKeyExpr: 'payload.id',
        dedupeWindowSec: 300,
      }),
    );
    expect(created.webhookSecret).toBeNull();
    expect(created.trigger.webhookSecretSet).toBe(false);
    expect(created.trigger.dedupeKeyExpr).toBeNull();
    expect(created.trigger.dedupeWindowSec).toBe(0);
    expect(created.trigger.nextRunAt).toBeTruthy();
    expect(new Date(created.trigger.nextRunAt!).getTime()).toBeGreaterThan(Date.now());

    const disabled = await runWithWorkspace(context(), () =>
      service.update(userId, created.trigger.id, { enabled: false }),
    );
    expect(disabled.nextRunAt).toBeNull();
    expect(disabled.enabled).toBe(false);

    const enabled = await runWithWorkspace(context(), () =>
      service.update(userId, created.trigger.id, { enabled: true }),
    );
    expect(enabled.nextRunAt).toBeTruthy();
    expect(new Date(enabled.nextRunAt!).getTime()).toBeGreaterThan(Date.now());

    const deleted = await runWithWorkspace(context(), () => service.delete(userId, created.trigger.id));
    expect(deleted).toBe(true);
    expect(await runWithWorkspace(context(), () => service.get(created.trigger.id, userId))).toBeNull();
    const raw = await db()
      .collection('automationtriggers')
      .findOne({ _id: new mongoose.Types.ObjectId(created.trigger.id) });
    expect(raw?.deletedAt).toBeInstanceOf(Date);
    expect(raw?.enabled).toBe(false);
    expect(raw?.nextRunAt).toBeNull();
  });

  it('authMode 切换自动归一；CRON 轮换密钥拒绝 AUTOMATION_WEBHOOK_ONLY', async () => {
    const created = await runWithWorkspace(context(), () =>
      service.create(userId, {
        name: 'webhook-auth',
        kind: 'WEBHOOK',
        targetKind: 'SESSION',
        targetConfig: sessionTarget(),
        authMode: 'HMAC_SHA256',
      }),
    );
    const bearer = await runWithWorkspace(context(), () =>
      service.update(userId, created.trigger.id, { authMode: 'BEARER_TOKEN' }),
    );
    expect(bearer.authMode).toBe('BEARER_TOKEN');
    expect(bearer.signatureHeader).toBe('Authorization');
    expect(bearer.signatureFormat).toBeNull();

    const hmac = await runWithWorkspace(context(), () =>
      service.update(userId, created.trigger.id, { authMode: 'HMAC_SHA256' }),
    );
    expect(hmac.signatureHeader).toBe('X-ZAG-Signature-256');
    expect(hmac.signatureFormat).toBe('SHA256_HEX_PREFIXED');

    const cron = await runWithWorkspace(context(), () =>
      service.create(userId, {
        name: 'cron-rotate',
        kind: 'CRON',
        targetKind: 'SESSION',
        targetConfig: sessionTarget(),
        cronExpr: '*/15 * * * *',
        timezone: 'UTC',
      }),
    );
    await expect(
      runWithWorkspace(context(), () => service.rotateSecret(userId, cron.trigger.id)),
    ).rejects.toMatchObject({ code: 'AUTOMATION_WEBHOOK_ONLY' });
  });

  it('非法 Cron / 时区 / 短周期 / 模板 / Header 错误码', async () => {
    const base = {
      name: 'bad',
      kind: 'WEBHOOK' as const,
      targetKind: 'SESSION' as const,
      targetConfig: sessionTarget(),
    };
    await expect(
      runWithWorkspace(context(), () => service.create(userId, { ...base, signatureHeader: 'Host' })),
    ).rejects.toMatchObject({ code: 'AUTOMATION_INVALID_HEADER_NAME' });
    await expect(
      runWithWorkspace(context(), () =>
        service.create(userId, { ...base, payloadTemplate: '{{payload.__proto__.x}}' }),
      ),
    ).rejects.toMatchObject({ code: 'AUTOMATION_INVALID_TEMPLATE' });
    await expect(
      runWithWorkspace(context(), () =>
        service.create(userId, {
          ...base,
          kind: 'CRON',
          cronExpr: '*/5 * * * * *',
          timezone: 'UTC',
        }),
      ),
    ).rejects.toMatchObject({ code: 'AUTOMATION_INVALID_CRON' });
    await expect(
      runWithWorkspace(context(), () =>
        service.create(userId, {
          ...base,
          kind: 'CRON',
          cronExpr: '0 9 * * *',
          timezone: 'Mars/Olympus',
        }),
      ),
    ).rejects.toMatchObject({ code: 'AUTOMATION_INVALID_TIMEZONE' });
    await expect(
      runWithWorkspace(context(), () =>
        service.create(userId, {
          ...base,
          kind: 'CRON',
          cronExpr: '*/2 * * * *',
          timezone: 'UTC',
        }),
      ),
    ).rejects.toMatchObject({ code: 'AUTOMATION_CRON_INTERVAL_TOO_SHORT' });
  });

  it('全局工作区只读 developer 所有写操作拒绝 WORKSPACE_READ_ONLY；跨工作区不可见', async () => {
    const created = await runWithWorkspace(context(), () =>
      service.create(userId, {
        name: 'isolated',
        kind: 'WEBHOOK',
        targetKind: 'SESSION',
        targetConfig: sessionTarget(),
      }),
    );
    const readonlyContext = context({ type: 'global', role: 'developer', readOnly: true });
    const err = await runWithWorkspace(readonlyContext, () =>
      service.create(userId, {
        name: 'blocked',
        kind: 'WEBHOOK',
        targetKind: 'SESSION',
        targetConfig: sessionTarget(),
      }),
    ).catch((e) => e);
    expect(err.message).toBe('global workspace is read-only');
    expect(toGraphQLError(err).extensions?.code).toBe('WORKSPACE_READ_ONLY');

    await expect(
      runWithWorkspace(readonlyContext, () => service.test(userId, created.trigger.id, { dryRun: true })),
    ).rejects.toThrow('global workspace is read-only');

    const otherWorkspace = context({ id: new mongoose.Types.ObjectId().toString() });
    expect(await runWithWorkspace(otherWorkspace, () => service.get(created.trigger.id, userId))).toBeNull();
    expect(await runWithWorkspace(otherWorkspace, () => service.list(userId))).toEqual([]);
    await expect(
      runWithWorkspace(otherWorkspace, () => service.update(userId, created.trigger.id, { name: 'x' })),
    ).rejects.toMatchObject({ code: 'AUTOMATION_TRIGGER_NOT_FOUND' });
  });

  it('自定义 signatureHeader：testAutomationTrigger 渲染与去重键均不泄露请求头明文密钥（BEARER/HMAC）', async () => {
    for (const spec of [
      { authMode: 'BEARER_TOKEN' as const, signatureHeader: 'X-My-Token' },
      {
        authMode: 'HMAC_SHA256' as const,
        signatureHeader: 'X-My-Signature',
        signatureFormat: 'HEX' as const,
      },
    ]) {
      const created = await runWithWorkspace(context(), () =>
        service.create(userId, {
          name: 'custom-header',
          kind: 'WEBHOOK',
          targetKind: 'SESSION',
          targetConfig: sessionTarget(),
          authMode: spec.authMode,
          signatureHeader: spec.signatureHeader,
          ...(spec.signatureFormat ? { signatureFormat: spec.signatureFormat } : {}),
          payloadTemplate: '{{headers.' + spec.signatureHeader.toLowerCase() + '}}|{{payload.ok}}',
          dedupeKeyExpr: 'k:{{headers.' + spec.signatureHeader.toLowerCase() + '}}',
        }),
      );
      const result = await runWithWorkspace(context(), () =>
        service.test(userId, created.trigger.id, {
          dryRun: true,
          samplePayloadJson: JSON.stringify({ ok: true }),
          sampleHeaders: { [spec.signatureHeader]: 'super-secret-token' },
        }),
      );
      expect(result.renderedPrompt).toBe('|true');
      expect(result.renderedPrompt).not.toContain('super-secret-token');
      expect(result.extractedDedupeKey).toBeNull();
    }
  });

  it('testAutomationTrigger：dryRun 仅预览渲染与去重键，不写 AutomationRun', async () => {
    const created = await runWithWorkspace(context(), () =>
      service.create(userId, {
        name: 'preview',
        kind: 'WEBHOOK',
        targetKind: 'SESSION',
        targetConfig: sessionTarget(),
        payloadTemplate: '标题={{payload.title}} 环境={{json:payload.meta}}',
        dedupeKeyExpr: 'bug:{{payload.id}}',
      }),
    );
    const result = await runWithWorkspace(context(), () =>
      service.test(userId, created.trigger.id, {
        dryRun: true,
        samplePayloadJson: JSON.stringify({ id: 9, title: '登录失败', meta: { env: 'prod' } }),
        sampleHeaders: { 'X-Custom-Event': 'push', Authorization: 'Bearer hidden' },
      }),
    );
    expect(result.dryRun).toBe(true);
    expect(result.run).toBeNull();
    expect(result.renderedPrompt).toBe('标题=登录失败 环境={"env":"prod"}');
    expect(result.extractedDedupeKey).toBe('bug:9');
    expect(await db().collection('automationruns').countDocuments({})).toBe(0);
  });
});
