import { gql } from '@apollo/client';

/**
 * 自动化触发器域 GraphQL 文档（契约 `contracts/automation.graphql`，Issue #890）。
 *
 * 选择集与契约字段逐字一致；复用字段集一律使用标准 fragment，禁止字符串拼接。
 * 操作类型由 `graphql:codegen` 生成至 `src/graphql/generated/operations.ts`。
 */

export const AUTOMATION_TARGET_CONFIG_FIELDS = gql`
  fragment AutomationTargetConfigFields on AutomationTargetConfig {
    workflow {
      configuredWorkflowId
      workingDirectoryId
      configuredWorkflowName
      workingDirectoryName
      instanceNameTemplate
      createWorkflowWorktree
      autoCompleteFirstHumanNode
    }
    session {
      controllerId
      workingDirectoryId
      controllerName
      workingDirectoryName
      acpServerType
      modelId
      modeId
      titleTemplate
      initNewWorktree
      systemPrompt
    }
    workgroup {
      workgroupId
      workgroupName
      subjectTemplate
      receiverSlugs
      delivery
    }
    bot {
      botId
      botName
      sessionStrategy
    }
  }
`;

export const AUTOMATION_TRIGGER_FIELDS = gql`
  fragment AutomationTriggerFields on AutomationTrigger {
    id
    workspaceId
    name
    description
    kind
    enabled
    targetKind
    targetConfig {
      ...AutomationTargetConfigFields
    }
    cronExpr
    timezone
    authMode
    signatureHeader
    signatureFormat
    webhookUrl
    webhookSecretSet
    webhookSecretHint
    rateLimitPerMinute
    payloadTemplate
    dedupeKeyExpr
    dedupeWindowSec
    cooldownSec
    lastTriggeredAt
    lastRunStatus
    nextRunAt
    createdByUserId
    createdAt
    updatedAt
  }
  ${AUTOMATION_TARGET_CONFIG_FIELDS}
`;

export const AUTOMATION_RUN_FIELDS = gql`
  fragment AutomationRunFields on AutomationRun {
    id
    triggerId
    workspaceId
    source
    status
    sourceSummary
    dedupeKey
    createdResourceType
    createdResourceId
    errorCode
    error
    durationMs
    createdAt
  }
`;

export const GET_AUTOMATION_TRIGGERS = gql`
  query GetAutomationTriggers($kind: AutomationTriggerKind, $enabled: Boolean) {
    automationTriggers(kind: $kind, enabled: $enabled) {
      ...AutomationTriggerFields
    }
  }
  ${AUTOMATION_TRIGGER_FIELDS}
`;

export const GET_AUTOMATION_TRIGGER = gql`
  query GetAutomationTrigger($id: ID!) {
    automationTrigger(id: $id) {
      ...AutomationTriggerFields
    }
  }
  ${AUTOMATION_TRIGGER_FIELDS}
`;

export const GET_AUTOMATION_RUNS = gql`
  query GetAutomationRuns($triggerId: ID!, $first: Int, $after: String) {
    automationRuns(triggerId: $triggerId, first: $first, after: $after) {
      items {
        ...AutomationRunFields
      }
      nextCursor
      hasNextPage
    }
  }
  ${AUTOMATION_RUN_FIELDS}
`;

export const GET_AUTOMATION_WEBHOOK_PRESETS = gql`
  query GetAutomationWebhookPresets {
    automationWebhookPresets {
      key
      label
      description
      authMode
      signatureHeader
      signatureFormat
      dedupeKeyExpr
      dedupeWindowSec
      cooldownSec
      payloadTemplate
      samplePayloadJson
    }
  }
`;

export const PREVIEW_CRON_SCHEDULE = gql`
  query PreviewCronSchedule($cronExpr: String!, $timezone: String!, $count: Int) {
    previewCronSchedule(cronExpr: $cronExpr, timezone: $timezone, count: $count) {
      valid
      error
      nextRuns
      minIntervalSeconds
    }
  }
`;

export const CREATE_AUTOMATION_TRIGGER = gql`
  mutation CreateAutomationTrigger($input: CreateAutomationTriggerInput!) {
    createAutomationTrigger(input: $input) {
      trigger {
        ...AutomationTriggerFields
      }
      webhookSecret
    }
  }
  ${AUTOMATION_TRIGGER_FIELDS}
`;

export const UPDATE_AUTOMATION_TRIGGER = gql`
  mutation UpdateAutomationTrigger($id: ID!, $input: UpdateAutomationTriggerInput!) {
    updateAutomationTrigger(id: $id, input: $input) {
      ...AutomationTriggerFields
    }
  }
  ${AUTOMATION_TRIGGER_FIELDS}
`;

export const DELETE_AUTOMATION_TRIGGER = gql`
  mutation DeleteAutomationTrigger($id: ID!) {
    deleteAutomationTrigger(id: $id)
  }
`;

export const ROTATE_AUTOMATION_WEBHOOK_SECRET = gql`
  mutation RotateAutomationWebhookSecret($id: ID!) {
    rotateAutomationWebhookSecret(id: $id) {
      trigger {
        ...AutomationTriggerFields
      }
      webhookSecret
    }
  }
  ${AUTOMATION_TRIGGER_FIELDS}
`;

export const TEST_AUTOMATION_TRIGGER = gql`
  mutation TestAutomationTrigger($id: ID!, $input: TestAutomationTriggerInput) {
    testAutomationTrigger(id: $id, input: $input) {
      dryRun
      renderedPrompt
      truncated
      extractedDedupeKey
      run {
        ...AutomationRunFields
      }
    }
  }
  ${AUTOMATION_RUN_FIELDS}
`;

export type {
  AutomationRunFieldsFragment,
  AutomationTargetConfigFieldsFragment,
  AutomationTriggerFieldsFragment,
  CreateAutomationTriggerMutation,
  CreateAutomationTriggerMutationVariables,
  DeleteAutomationTriggerMutation,
  DeleteAutomationTriggerMutationVariables,
  GetAutomationRunsQuery,
  GetAutomationRunsQueryVariables,
  GetAutomationTriggersQuery,
  GetAutomationTriggersQueryVariables,
  GetAutomationWebhookPresetsQuery,
  GetAutomationWebhookPresetsQueryVariables,
  PreviewCronScheduleQuery,
  PreviewCronScheduleQueryVariables,
  RotateAutomationWebhookSecretMutation,
  RotateAutomationWebhookSecretMutationVariables,
  TestAutomationTriggerMutation,
  TestAutomationTriggerMutationVariables,
  UpdateAutomationTriggerMutation,
  UpdateAutomationTriggerMutationVariables,
} from '@/graphql/generated/operations';

