import type {
  AutomationSignatureFormat,
  AutomationWebhookAuthMode,
} from '../../models/automation-trigger.js';

export interface AutomationWebhookPreset {
  key: string;
  label: string;
  description: string;
  authMode: AutomationWebhookAuthMode;
  signatureHeader: string;
  signatureFormat: AutomationSignatureFormat | null;
  dedupeKeyExpr: string | null;
  dedupeWindowSec: number;
  cooldownSec: number;
  payloadTemplate: string;
  samplePayloadJson: string;
}

/** 内置外部系统预设（服务端单一真相源，前后端经 GraphQL `automationWebhookPresets` 共用）。 */
export const AUTOMATION_WEBHOOK_PRESETS: readonly AutomationWebhookPreset[] = [
  {
    key: 'gitlab-mr-issue',
    label: 'GitLab MR / Issue',
    description: '接收 GitLab Merge Request 或 Issue 事件，兼容 X-Gitlab-Token 令牌校验。',
    authMode: 'BEARER_TOKEN',
    signatureHeader: 'X-Gitlab-Token',
    signatureFormat: null,
    dedupeKeyExpr:
      'gitlab:{{payload.object_kind}}:{{payload.project.id}}:{{payload.object_attributes.iid}}:{{payload.object_attributes.action}}',
    dedupeWindowSec: 300,
    cooldownSec: 0,
    payloadTemplate:
      'GitLab {{payload.object_kind}} !{{payload.object_attributes.iid}}（{{payload.object_attributes.action}}）：{{payload.object_attributes.title}}\n{{payload.object_attributes.url}}\n请评审并给出处理建议。',
    samplePayloadJson: JSON.stringify(
      {
        object_kind: 'merge_request',
        project: { id: 42, name: 'demo-project' },
        object_attributes: {
          iid: 7,
          action: 'open',
          title: 'Fix login timeout',
          url: 'https://gitlab.example.com/demo-project/-/merge_requests/7',
        },
      },
      null,
      2,
    ),
  },
  {
    key: 'linear-issue',
    label: 'Linear Issue',
    description: '接收 Linear Issue 事件，使用 HMAC-SHA256（Linear-Signature 原始十六进制）验签。',
    authMode: 'HMAC_SHA256',
    signatureHeader: 'Linear-Signature',
    signatureFormat: 'HEX',
    dedupeKeyExpr: 'linear:{{payload.action}}:{{payload.data.id}}',
    dedupeWindowSec: 300,
    cooldownSec: 0,
    payloadTemplate:
      'Linear Issue {{payload.data.identifier}}（{{payload.action}}）：{{payload.data.title}}\n{{payload.data.description}}\n{{payload.data.url}}',
    samplePayloadJson: JSON.stringify(
      {
        action: 'update',
        type: 'Issue',
        data: {
          id: 'lin-issue-1',
          identifier: 'ENG-101',
          title: 'Improve sync stability',
          description: 'Investigate flaky sync in workspace',
          url: 'https://linear.app/demo/issue/ENG-101',
        },
      },
      null,
      2,
    ),
  },
  {
    key: 'jira-issue',
    label: 'Jira Issue',
    description: '接收 Jira Issue Webhook，使用 X-Hub-Signature 的 sha256=<hex> 验签格式。',
    authMode: 'HMAC_SHA256',
    signatureHeader: 'X-Hub-Signature',
    signatureFormat: 'SHA256_HEX_PREFIXED',
    dedupeKeyExpr: 'jira:{{payload.webhookEvent}}:{{payload.issue.id}}',
    dedupeWindowSec: 300,
    cooldownSec: 0,
    payloadTemplate:
      'Jira {{payload.issue.key}}（{{payload.webhookEvent}}）：{{payload.issue.fields.summary}}\n{{payload.issue.fields.description}}',
    samplePayloadJson: JSON.stringify(
      {
        webhookEvent: 'jira:issue_updated',
        issue: {
          id: '10001',
          key: 'DEMO-12',
          fields: {
            summary: 'Fix billing export',
            description: 'Billing export misses refund rows',
          },
        },
      },
      null,
      2,
    ),
  },
  {
    key: 'monitoring-alert',
    label: '监控告警（Grafana / Alertmanager / Sentry）',
    description: '接收监控告警事件，兼容 Authorization: Bearer 令牌，建议 60s 冷却防抖。',
    authMode: 'BEARER_TOKEN',
    signatureHeader: 'Authorization',
    signatureFormat: null,
    dedupeKeyExpr: 'alert:{{payload.alerts[0].fingerprint}}{{payload.ruleId}}{{payload.data.issue.id}}',
    dedupeWindowSec: 300,
    cooldownSec: 60,
    payloadTemplate:
      '监控告警：{{payload.alerts[0].labels.alertname}}（{{payload.status}}）\n{{payload.alerts[0].annotations.summary}}\n请排查故障并给出处置结论。',
    samplePayloadJson: JSON.stringify(
      {
        status: 'firing',
        ruleId: 'high-cpu',
        alerts: [
          {
            fingerprint: 'abc123',
            labels: { alertname: 'HighCPU' },
            annotations: { summary: 'CPU usage above 90% on worker-1' },
          },
        ],
        data: { issue: { id: 'sentry-1' } },
      },
      null,
      2,
    ),
  },
];

export function listAutomationWebhookPresets(): AutomationWebhookPreset[] {
  return AUTOMATION_WEBHOOK_PRESETS.map((preset) => ({ ...preset }));
}
