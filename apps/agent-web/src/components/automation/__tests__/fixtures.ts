import type {
  AutomationRunFieldsFragment,
  AutomationTriggerFieldsFragment,
} from '@/graphql/automation';
import type {
  AutomationCreatedResourceType,
  AutomationRunSource,
  AutomationRunStatus,
  AutomationWebhookPreset,
} from '@/graphql/generated/schema';

export function makeWorkflowTargetConfig(
  overrides: Partial<NonNullable<AutomationTriggerFieldsFragment['targetConfig']['workflow']>> = {},
): NonNullable<AutomationTriggerFieldsFragment['targetConfig']['workflow']> {
  return {
    configuredWorkflowId: 'wf-1',
    workingDirectoryId: 'wd-1',
    configuredWorkflowName: '发布流水线',
    workingDirectoryName: '主仓库',
    instanceNameTemplate: null,
    createWorkflowWorktree: false,
    autoCompleteFirstHumanNode: true,
    ...overrides,
  };
}

export function makeSessionTargetConfig(
  overrides: Partial<NonNullable<AutomationTriggerFieldsFragment['targetConfig']['session']>> = {},
): NonNullable<AutomationTriggerFieldsFragment['targetConfig']['session']> {
  return {
    controllerId: 'ctrl-1',
    workingDirectoryId: 'wd-1',
    controllerName: '开发机',
    workingDirectoryName: '主仓库',
    acpServerType: 'opencode',
    modelId: null,
    modeId: null,
    titleTemplate: null,
    initNewWorktree: false,
    systemPrompt: null,
    ...overrides,
  };
}

export function makeTrigger(
  overrides: Partial<AutomationTriggerFieldsFragment> = {},
): AutomationTriggerFieldsFragment {
  const base: AutomationTriggerFieldsFragment = {
    id: 'trigger-1',
    workspaceId: 'ws-1',
    name: '每日巡检',
    description: '工作日早九点启动安全巡检',
    kind: 'CRON',
    enabled: true,
    targetKind: 'WORKFLOW',
    targetConfig: {
      workflow: makeWorkflowTargetConfig(),
      session: null,
      workgroup: null,
      bot: null,
    },
    cronExpr: '0 9 * * 1-5',
    timezone: 'Asia/Shanghai',
    authMode: null,
    signatureHeader: null,
    signatureFormat: null,
    webhookUrl: null,
    webhookSecretSet: false,
    webhookSecretHint: null,
    rateLimitPerMinute: null,
    payloadTemplate: '执行巡检：{{trigger.name}}',
    dedupeKeyExpr: null,
    dedupeWindowSec: 0,
    cooldownSec: 0,
    lastTriggeredAt: '2026-12-25T01:00:00.000Z',
    lastRunStatus: 'SUCCEEDED',
    nextRunAt: '2026-12-26T01:00:00.000Z',
    createdByUserId: 'user-1',
    createdAt: '2026-12-25T00:00:00.000Z',
    updatedAt: '2026-12-25T01:00:00.000Z',
  };
  return { ...base, ...overrides };
}

export function makeWebhookTrigger(
  overrides: Partial<AutomationTriggerFieldsFragment> = {},
): AutomationTriggerFieldsFragment {
  const base = makeTrigger({
    id: 'webhook-1',
    name: '告警自动分诊',
    description: '接收监控告警并创建排查会话',
    kind: 'WEBHOOK',
    targetKind: 'SESSION',
    targetConfig: {
      workflow: null,
      session: makeSessionTargetConfig(),
      workgroup: null,
      bot: null,
    },
    cronExpr: null,
    timezone: null,
    authMode: 'HMAC_SHA256',
    signatureHeader: 'X-ZAG-Signature-256',
    signatureFormat: 'SHA256_HEX_PREFIXED',
    webhookUrl: 'https://example.com/api/webhooks/inbound/webhook-1',
    webhookSecretSet: true,
    webhookSecretHint: '...a9f2',
    rateLimitPerMinute: 30,
    payloadTemplate: '处理告警：{{payload.alerts[0].labels.alertname}}',
    dedupeKeyExpr: 'alert:{{payload.ruleId}}',
    dedupeWindowSec: 300,
    cooldownSec: 60,
    nextRunAt: null,
    lastTriggeredAt: null,
    lastRunStatus: null,
  });
  return { ...base, ...overrides };
}

export function makeRun(
  overrides: Partial<AutomationRunFieldsFragment> = {},
): AutomationRunFieldsFragment {
  const base: AutomationRunFieldsFragment = {
    id: 'run-1',
    triggerId: 'webhook-1',
    workspaceId: 'ws-1',
    source: 'WEBHOOK' as AutomationRunSource,
    status: 'SUCCEEDED' as AutomationRunStatus,
    sourceSummary: 'Webhook 事件：X-Gitlab-Event · merge_request',
    dedupeKey: 'gitlab:merge_request:42:7:open',
    createdResourceType: 'SESSION' as AutomationCreatedResourceType,
    createdResourceId: 'session-1',
    errorCode: null,
    error: null,
    durationMs: 420,
    createdAt: '2026-12-25T02:00:00.000Z',
  };
  return { ...base, ...overrides };
}

export function makePreset(
  overrides: Partial<AutomationWebhookPreset> = {},
): AutomationWebhookPreset {
  const base: AutomationWebhookPreset = {
    key: 'gitlab-mr-issue',
    label: 'GitLab MR / Issue',
    description: '接收 GitLab Merge Request 或 Issue 事件，兼容 X-Gitlab-Token 令牌校验。',
    authMode: 'BEARER_TOKEN',
    signatureHeader: 'X-Gitlab-Token',
    signatureFormat: null,
    dedupeKeyExpr:
      'gitlab:{{payload.object_kind}}:{{payload.project.id}}:{{payload.object_attributes.iid}}',
    dedupeWindowSec: 300,
    cooldownSec: 0,
    payloadTemplate: 'GitLab {{payload.object_kind}}：{{payload.object_attributes.title}}',
    samplePayloadJson: JSON.stringify({ object_kind: 'merge_request' }, null, 2),
  };
  return { ...base, ...overrides };
}

export const DEFAULT_PRESETS: AutomationWebhookPreset[] = [
  makePreset(),
  makePreset({
    key: 'linear-issue',
    label: 'Linear Issue',
    description: '接收 Linear Issue 事件，使用 HMAC-SHA256（Linear-Signature 原始十六进制）验签。',
    authMode: 'HMAC_SHA256',
    signatureHeader: 'Linear-Signature',
    signatureFormat: 'HEX',
    dedupeKeyExpr: 'linear:{{payload.action}}:{{payload.data.id}}',
    payloadTemplate: 'Linear Issue {{payload.data.identifier}}：{{payload.data.title}}',
    samplePayloadJson: JSON.stringify({ action: 'update', data: { identifier: 'ENG-101' } }, null, 2),
  }),
  makePreset({
    key: 'jira-issue',
    label: 'Jira Issue',
    description: '接收 Jira Issue Webhook，使用 X-Hub-Signature 的 sha256=<hex> 验签格式。',
    authMode: 'HMAC_SHA256',
    signatureHeader: 'X-Hub-Signature',
    signatureFormat: 'SHA256_HEX_PREFIXED',
    dedupeKeyExpr: 'jira:{{payload.webhookEvent}}:{{payload.issue.id}}',
    payloadTemplate: 'Jira {{payload.issue.key}}：{{payload.issue.fields.summary}}',
    samplePayloadJson: JSON.stringify({ webhookEvent: 'jira:issue_updated' }, null, 2),
  }),
  makePreset({
    key: 'monitoring-alert',
    label: '监控告警（Grafana / Alertmanager / Sentry）',
    description: '接收监控告警事件，兼容 Authorization: Bearer 令牌，建议 60s 冷却防抖。',
    authMode: 'BEARER_TOKEN',
    signatureHeader: 'Authorization',
    signatureFormat: null,
    dedupeKeyExpr: 'alert:{{payload.alerts[0].fingerprint}}',
    dedupeWindowSec: 300,
    cooldownSec: 60,
    payloadTemplate: '监控告警：{{payload.alerts[0].labels.alertname}}',
    samplePayloadJson: JSON.stringify({ status: 'firing', alerts: [{ fingerprint: 'abc123' }] }, null, 2),
  }),
];
