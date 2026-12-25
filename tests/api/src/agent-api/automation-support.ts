/**
 * 自动化触发器 API 集成测试公共夹具（Issue #890 / API-AUTO-01~32）。
 *
 * 仅经 Aspire 编排运行；缺环境变量时在 beforeAll 显式失败（禁止整套 skipIf 假绿）。
 */
import crypto from 'node:crypto';
import { expect } from 'vitest';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import { personalGlobalWorkspaceId } from '../support/workspace-fixtures.js';
import { createTeamTenantWorkspace, startWebhookReceiver, verifySignature } from './notification-support.js';
import {
  AGENT_API_BASE,
  API_URL,
  REDIS_URL,
  gql,
  gqlRaw,
  getDb,
  getRedis,
  closeRedis,
  waitFor,
  sleep,
  oid,
  registerFakeController,
  createWorkspace,
  setControllerStatus,
  createWorkgroupAndWait,
  archiveWorkgroup,
  type FakeController,
} from './workflow-resource-scope-support.js';

export {
  AGENT_API_BASE,
  API_URL,
  REDIS_URL,
  gql,
  gqlRaw,
  getDb,
  getRedis,
  closeRedis,
  waitFor,
  sleep,
  oid,
  registerFakeController,
  createWorkspace,
  setControllerStatus,
  createWorkgroupAndWait,
  archiveWorkgroup,
  createFrontUser,
  createTeamTenantWorkspace,
  startWebhookReceiver,
  verifySignature,
  personalGlobalWorkspaceId,
  type FrontUser,
  type FakeController,
};

export const HAS_AUTOMATION_ENV = Boolean(
  process.env.API_URL &&
    process.env.INTERNAL_API_TOKEN &&
    process.env.MONGODB_URI &&
    process.env.REDIS_URL,
);

export function assertAutomationEnv(): void {
  const missing: string[] = [];
  for (const key of ['API_URL', 'INTERNAL_API_TOKEN', 'MONGODB_URI', 'REDIS_URL']) {
    if (!process.env[key]) missing.push(key);
  }
  if (process.env.CONTROLLER_API_URL === undefined) missing.push('CONTROLLER_API_URL');
  if (missing.length > 0) {
    throw new Error(
      `automation API suite requires env: ${missing.join(', ')} (start Aspire and inject service endpoints)`,
    );
  }
}

export async function connectAutomationDb(): Promise<void> {
  assertAutomationEnv();
  const { default: mongoose } = await import('mongoose');
  if (mongoose.connection.readyState !== 1) {
    await mongoose.connect(process.env.MONGODB_URI!, { tlsAllowInvalidCertificates: true } as never);
  }
}

export async function personalWorkspaceId(userId: string): Promise<string> {
  const db = await getDb();
  return String(await personalGlobalWorkspaceId(db, userId));
}

const TARGET_CONFIG_FIELDS = `
  workflow {
    configuredWorkflowId workingDirectoryId configuredWorkflowName workingDirectoryName
    instanceNameTemplate createWorkflowWorktree autoCompleteFirstHumanNode
  }
  session {
    controllerId workingDirectoryId controllerName workingDirectoryName
    acpServerType modelId modeId titleTemplate initNewWorktree systemPrompt
  }
  workgroup {
    workgroupId workgroupName subjectTemplate receiverSlugs delivery
  }
  bot { botId botName sessionStrategy }
`;

export const AUTOMATION_TRIGGER_FIELDS = `
  id workspaceId name description kind enabled targetKind
  targetConfig { ${TARGET_CONFIG_FIELDS} }
  cronExpr timezone authMode signatureHeader signatureFormat webhookUrl
  webhookSecretSet webhookSecretHint rateLimitPerMinute
  payloadTemplate dedupeKeyExpr dedupeWindowSec cooldownSec
  lastTriggeredAt lastRunStatus nextRunAt createdByUserId createdAt updatedAt
`;

export const AUTOMATION_RUN_FIELDS = `
  id triggerId workspaceId source status sourceSummary dedupeKey
  createdResourceType createdResourceId errorCode error durationMs createdAt
`;

const LIST_TRIGGERS = `
  query AutomationTriggers($kind: AutomationTriggerKind, $enabled: Boolean) {
    automationTriggers(kind: $kind, enabled: $enabled) { ${AUTOMATION_TRIGGER_FIELDS} }
  }
`;
const GET_TRIGGER = `
  query AutomationTrigger($id: ID!) {
    automationTrigger(id: $id) { ${AUTOMATION_TRIGGER_FIELDS} }
  }
`;
const GET_RUNS = `
  query AutomationRuns($triggerId: ID!, $first: Int, $after: String) {
    automationRuns(triggerId: $triggerId, first: $first, after: $after) {
      items { ${AUTOMATION_RUN_FIELDS} }
      nextCursor
      hasNextPage
    }
  }
`;
const GET_PRESETS = `
  query AutomationWebhookPresets {
    automationWebhookPresets {
      key label description authMode signatureHeader signatureFormat
      dedupeKeyExpr dedupeWindowSec cooldownSec payloadTemplate samplePayloadJson
    }
  }
`;
const PREVIEW_CRON = `
  query PreviewCronSchedule($cronExpr: String!, $timezone: String!, $count: Int) {
    previewCronSchedule(cronExpr: $cronExpr, timezone: $timezone, count: $count) {
      valid error nextRuns minIntervalSeconds
    }
  }
`;
const CREATE_TRIGGER = `
  mutation CreateAutomationTrigger($input: CreateAutomationTriggerInput!) {
    createAutomationTrigger(input: $input) {
      trigger { ${AUTOMATION_TRIGGER_FIELDS} }
      webhookSecret
    }
  }
`;
const UPDATE_TRIGGER = `
  mutation UpdateAutomationTrigger($id: ID!, $input: UpdateAutomationTriggerInput!) {
    updateAutomationTrigger(id: $id, input: $input) { ${AUTOMATION_TRIGGER_FIELDS} }
  }
`;
const DELETE_TRIGGER = `
  mutation DeleteAutomationTrigger($id: ID!) {
    deleteAutomationTrigger(id: $id)
  }
`;
const ROTATE_SECRET = `
  mutation RotateAutomationWebhookSecret($id: ID!) {
    rotateAutomationWebhookSecret(id: $id) {
      trigger { ${AUTOMATION_TRIGGER_FIELDS} }
      webhookSecret
    }
  }
`;
const TEST_TRIGGER = `
  mutation TestAutomationTrigger($id: ID!, $input: TestAutomationTriggerInput) {
    testAutomationTrigger(id: $id, input: $input) {
      dryRun renderedPrompt truncated extractedDedupeKey
      run { ${AUTOMATION_RUN_FIELDS} }
    }
  }
`;

export async function listTriggers(
  token: string,
  args: { kind?: string; enabled?: boolean } = {},
  headers?: Record<string, string>,
): Promise<any[]> {
  const data = await gql<{ automationTriggers: any[] }>(LIST_TRIGGERS, args, token, headers);
  return data.automationTriggers;
}

export async function getTrigger(
  token: string,
  id: string,
  headers?: Record<string, string>,
): Promise<any | null> {
  const data = await gql<{ automationTrigger: any | null }>(GET_TRIGGER, { id }, token, headers);
  return data.automationTrigger;
}

export async function listRuns(
  token: string,
  triggerId: string,
  options: { first?: number; after?: string | null } = {},
  headers?: Record<string, string>,
): Promise<{ items: any[]; nextCursor: string | null; hasNextPage: boolean }> {
  const data = await gql<{ automationRuns: any }>(
    GET_RUNS,
    { triggerId, first: options.first, after: options.after },
    token,
    headers,
  );
  return data.automationRuns;
}

export async function getWebhookPresets(token: string, headers?: Record<string, string>): Promise<any[]> {
  const data = await gql<{ automationWebhookPresets: any[] }>(GET_PRESETS, {}, token, headers);
  return data.automationWebhookPresets;
}

export async function previewCron(
  token: string,
  cronExpr: string,
  timezone: string,
  count = 5,
  headers?: Record<string, string>,
): Promise<{ valid: boolean; error: string | null; nextRuns: string[]; minIntervalSeconds: number | null }> {
  const data = await gql<{ previewCronSchedule: any }>(
    PREVIEW_CRON,
    { cronExpr, timezone, count },
    token,
    headers,
  );
  return data.previewCronSchedule;
}

export async function createTrigger(
  token: string,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<{ trigger: any; webhookSecret: string | null }> {
  const data = await gql<{ createAutomationTrigger: any }>(CREATE_TRIGGER, { input }, token, headers);
  return data.createAutomationTrigger;
}

export async function updateTrigger(
  token: string,
  id: string,
  input: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ updateAutomationTrigger: any }>(
    UPDATE_TRIGGER,
    { id, input },
    token,
    headers,
  );
  return data.updateAutomationTrigger;
}

export async function deleteTrigger(
  token: string,
  id: string,
  headers?: Record<string, string>,
): Promise<boolean> {
  const data = await gql<{ deleteAutomationTrigger: boolean }>(
    DELETE_TRIGGER,
    { id },
    token,
    headers,
  );
  return data.deleteAutomationTrigger;
}

export async function rotateSecret(
  token: string,
  id: string,
  headers?: Record<string, string>,
): Promise<{ trigger: any; webhookSecret: string }> {
  const data = await gql<{ rotateAutomationWebhookSecret: any }>(
    ROTATE_SECRET,
    { id },
    token,
    headers,
  );
  return data.rotateAutomationWebhookSecret;
}

export async function testTrigger(
  token: string,
  id: string,
  input?: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<any> {
  const data = await gql<{ testAutomationTrigger: any }>(
    TEST_TRIGGER,
    { id, input: input ?? null },
    token,
    headers,
  );
  return data.testAutomationTrigger;
}

export async function expectAutomationError(
  query: string,
  variables: Record<string, unknown>,
  token: string,
  code: string,
  headers?: Record<string, string>,
): Promise<{ message: string; code?: string }> {
  const body = await gqlRaw(query, variables, token, headers);
  const first = body.errors?.[0];
  if (!first) throw new Error(`expected GraphQL error ${code}, got data`);
  expect(first.extensions?.code).toBe(code);
  return { message: first.message, code: first.extensions?.code as string };
}

export const CREATE_TRIGGER_DOCUMENT = CREATE_TRIGGER;
export const UPDATE_TRIGGER_DOCUMENT = UPDATE_TRIGGER;
export const ROTATE_SECRET_DOCUMENT = ROTATE_SECRET;
export const TEST_TRIGGER_DOCUMENT = TEST_TRIGGER;
export const GET_RUNS_DOCUMENT = GET_RUNS;

export function signRawBody(
  secret: string,
  rawBody: Buffer | string,
  format: 'SHA256_HEX_PREFIXED' | 'HEX' | 'BASE64' = 'SHA256_HEX_PREFIXED',
): string {
  const bytes = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
  const digest = crypto.createHmac('sha256', secret).update(bytes).digest();
  if (format === 'SHA256_HEX_PREFIXED') return `sha256=${digest.toString('hex')}`;
  if (format === 'HEX') return digest.toString('hex');
  return digest.toString('base64');
}

export async function postInboundWebhook(
  triggerId: string,
  rawBody: Buffer | string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${AGENT_API_BASE}/api/webhooks/inbound/${triggerId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: new Uint8Array(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8')),
  });
}

export function botTargetConfig(botId = oid()): Record<string, unknown> {
  return { bot: { botId, sessionStrategy: 'ALWAYS_NEW' } };
}

export function sessionTargetConfig(
  controllerId: string,
  workingDirectoryId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    session: {
      controllerId,
      workingDirectoryId,
      acpServerType: 'opencode',
      initNewWorktree: false,
      ...overrides,
    },
  };
}

export function workflowTargetConfig(
  configuredWorkflowId: string,
  workingDirectoryId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    workflow: {
      configuredWorkflowId,
      workingDirectoryId,
      createWorkflowWorktree: false,
      autoCompleteFirstHumanNode: true,
      ...overrides,
    },
  };
}

export function workgroupTargetConfig(
  workgroupId: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    workgroup: {
      workgroupId,
      delivery: 'QUEUE',
      ...overrides,
    },
  };
}

/** 标准已配置工作流夹具（唯一入口 HUMAN `input` → 下游 AI `run`，满足图不变量 #8/#9）。 */
export async function createConfiguredWorkflowFixture(
  token: string,
  controllerId: string,
  tag: string,
): Promise<{ configuredWorkflowId: string; nodes: Record<string, unknown>[] }> {
  const templateNodes = [
    {
      nodeKey: 'input',
      type: 'HUMAN',
      name: '需求输入',
      stage: '阶段一',
      dependsOn: [],
      requiresWorktree: false,
    },
    {
      nodeKey: 'run',
      type: 'AI',
      name: 'AI执行',
      stage: '阶段一',
      prompts: ['阅读上游产物并完成执行'],
      artifactTitles: ['执行结果'],
      dependsOn: ['input'],
      requiresWorktree: false,
    },
  ];
  const template = await gql<{ createWorkflowTemplate: { id: string } }>(
    `mutation CreateWorkflowTemplate($input: WorkflowTemplateInput!) {
      createWorkflowTemplate(input: $input) { id }
    }`,
    { input: { name: `${tag}-tpl-${Date.now()}`, description: tag, nodes: templateNodes } },
    token,
  );
  const nodes = [
    {
      nodeKey: 'input',
      type: 'HUMAN',
      name: '需求输入',
      stage: '阶段一',
      dependsOn: [],
      requiresWorktree: false,
      linkUpstreamPullRequest: false,
    },
    {
      nodeKey: 'run',
      type: 'AI',
      name: 'AI执行',
      stage: '阶段一',
      prompts: ['阅读上游产物并完成执行'],
      artifactTitles: ['执行结果'],
      dependsOn: ['input'],
      requiresWorktree: false,
      linkUpstreamPullRequest: false,
      reworkSessionBehavior: 'ORIGINAL_SESSION',
      reworkCompactOriginalContext: true,
      resumeSessionBehavior: 'NEW_SESSION',
      resumeCompactOriginalContext: false,
      agentConfig: {
        acpServerType: 'opencode',
        modeId: null,
        modelId: null,
        initNewWorktree: false,
      },
    },
  ];
  const configured = await gql<{ configureWorkflow: { id: string } }>(
    `mutation ConfigureWorkflow($templateId: ID!, $input: ConfigureWorkflowInput!) {
      configureWorkflow(templateId: $templateId, input: $input) { id }
    }`,
    { templateId: template.createWorkflowTemplate.id, input: { name: `${tag}-cfg`, controllerId, nodes } },
    token,
  );
  return { configuredWorkflowId: configured.configureWorkflow.id, nodes };
}

export async function createSessionFixture(
  token: string,
  tag: string,
  options: { workspaceIdHeader?: string; workspaceName?: string } = {},
): Promise<{ fake: FakeController; controllerId: string; workingDirectoryId: string }> {
  const fake = await registerFakeController(token, tag, {
    type: 'local',
    workspaceIdHeader: options.workspaceIdHeader,
  });
  const workingDirectoryId = await createWorkspace(token, fake.controllerId, {
    workspaceIdHeader: options.workspaceIdHeader,
  });
  return { fake, controllerId: fake.controllerId, workingDirectoryId };
}

export async function findTriggerDoc(id: string): Promise<Record<string, any> | null> {
  const db = await getDb();
  return db.collection('automationtriggers').findOne({ _id: oid(id) }) as Promise<any>;
}

export async function findRunDoc(id: string): Promise<Record<string, any> | null> {
  const db = await getDb();
  return db.collection('automationruns').findOne({ _id: oid(id) }) as Promise<any>;
}

export async function findRunsByTrigger(triggerId: string): Promise<Record<string, any>[]> {
  const db = await getDb();
  return db
    .collection('automationruns')
    .find({ triggerId: oid(triggerId) })
    .sort({ createdAt: -1, _id: -1 })
    .toArray() as Promise<any[]>;
}

export async function findAutomationOutbox(filters: Record<string, unknown>): Promise<Record<string, any>[]> {
  const db = await getDb();
  const filter = Object.fromEntries(
    Object.entries(filters).map(([key, value]) => [
      key,
      typeof value === 'string' && key.endsWith('Id') && /^[a-f\d]{24}$/i.test(value) ? oid(value) : value,
    ]),
  );
  return db.collection('notificationoutbox').find(filter).toArray() as Promise<any[]>;
}

export async function findSessionDoc(id: string): Promise<Record<string, any> | null> {
  const db = await getDb();
  return db.collection('sessions').findOne({ _id: oid(id) }) as Promise<any>;
}

export async function findWorkflowInstanceDoc(id: string): Promise<Record<string, any> | null> {
  const db = await getDb();
  return db.collection('workflowinstances').findOne({ _id: oid(id) }) as Promise<any>;
}

export async function findWorkgroupDoc(id: string): Promise<Record<string, any> | null> {
  const db = await getDb();
  return db.collection('workgroups').findOne({ _id: oid(id) }) as Promise<any>;
}

export async function cleanupTriggerRedis(triggerId: string): Promise<void> {
  const redis = getRedis();
  const keys = await redis.keys(`automation:*:${triggerId}*`);
  if (keys.length > 0) await redis.del(...keys);
}

export function uniqueName(prefix = 'auto'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}
