/** Internal type. DO NOT USE DIRECTLY. */
type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
/** Internal type. DO NOT USE DIRECTLY. */
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
export type AcpMessageDirection =
  | 'input'
  | 'output';

export type AcpMessageType =
  | 'compaction'
  | 'error'
  | 'image'
  | 'notice'
  | 'permission_request'
  | 'plan'
  | 'text'
  | 'tool_call'
  | 'tool_result';

export type AgentFeatureStatus =
  | 'partial'
  | 'supported'
  | 'unsupported';

export type AgentModelSource =
  | 'agent'
  | 'custom'
  | 'platform'
  | 'unknown';

export type AgentNodeConfigInput = {
  acpServerType: string;
  initNewWorktree: boolean;
  modeId?: string | null | undefined;
  modelId?: string | null | undefined;
};

export type AuthMethodKind =
  | 'agent'
  | 'env_var'
  | 'terminal';

export type AuthProviderType =
  | 'github_oauth'
  | 'oidc';

export type AutomationBotSessionStrategy =
  | 'ALWAYS_NEW'
  | 'REUSE_LATEST';

export type AutomationBotTargetConfigInput = {
  botId: string | number;
  sessionStrategy?: AutomationBotSessionStrategy | null | undefined;
};

export type AutomationCreatedResourceType =
  | 'BOT_SESSION'
  | 'SESSION'
  | 'WORKFLOW_INSTANCE'
  | 'WORKGROUP';

export type AutomationRunSource =
  | 'CRON'
  | 'MANUAL_TEST'
  | 'WEBHOOK';

export type AutomationRunStatus =
  | 'FAILED'
  | 'SKIPPED_COOLDOWN'
  | 'SKIPPED_DEDUPE'
  | 'SKIPPED_DISABLED'
  | 'SKIPPED_RATE_LIMITED'
  | 'SUCCEEDED';

export type AutomationSessionTargetConfigInput = {
  acpServerType: string;
  controllerId: string | number;
  initNewWorktree?: boolean | null | undefined;
  modeId?: string | null | undefined;
  modelId?: string | null | undefined;
  systemPrompt?: string | null | undefined;
  titleTemplate?: string | null | undefined;
  workingDirectoryId: string | number;
};

export type AutomationSignatureFormat =
  | 'BASE64'
  | 'HEX'
  | 'SHA256_HEX_PREFIXED';

export type AutomationTargetConfigInput = {
  bot?: AutomationBotTargetConfigInput | null | undefined;
  session?: AutomationSessionTargetConfigInput | null | undefined;
  workflow?: AutomationWorkflowTargetConfigInput | null | undefined;
  workgroup?: AutomationWorkgroupTargetConfigInput | null | undefined;
};

export type AutomationTargetKind =
  | 'BOT'
  | 'SESSION'
  | 'WORKFLOW'
  | 'WORKGROUP';

export type AutomationTriggerKind =
  | 'CRON'
  | 'WEBHOOK';

export type AutomationWebhookAuthMode =
  | 'BEARER_TOKEN'
  | 'HMAC_SHA256';

export type AutomationWorkflowTargetConfigInput = {
  autoCompleteFirstHumanNode?: boolean | null | undefined;
  configuredWorkflowId: string | number;
  createWorkflowWorktree?: boolean | null | undefined;
  instanceNameTemplate?: string | null | undefined;
  workingDirectoryId: string | number;
};

export type AutomationWorkgroupDelivery =
  | 'INTERRUPT'
  | 'QUEUE';

export type AutomationWorkgroupTargetConfigInput = {
  delivery?: AutomationWorkgroupDelivery | null | undefined;
  receiverSlugs?: Array<string> | null | undefined;
  subjectTemplate?: string | null | undefined;
  workgroupId: string | number;
};

export type BillingCategory =
  | 'container'
  | 'manual'
  | 'model'
  | 'storage';

export type BillingLedgerType =
  | 'adjust'
  | 'charge'
  | 'recharge';

export type BillingOwnerType =
  | 'admin_user'
  | 'front_user'
  | 'tenant';

export type BillingRollupGranularity =
  | 'day'
  | 'hour'
  | 'minute';

export type BotOpenSessionErrorCode =
  | 'CLOUD_HOST_WAKE_FAILED'
  | 'CLOUD_HOST_WAKE_IN_PROGRESS'
  | 'CONTROLLER_NOT_FOUND'
  | 'CONTROLLER_OFFLINE'
  | 'HARNESS_NOT_AVAILABLE'
  | 'WORKING_DIRECTORY_NOT_FOUND'
  | 'WORKSPACE_READ_ONLY';

export type BotRuntimeMode =
  | 'CONTROLLER'
  | 'HOSTED';

export type BotScope =
  | 'PROJECT'
  | 'WORKSPACE';

export type CheckpointFileChangeType =
  | 'added'
  | 'deleted'
  | 'modified';

export type CheckpointRevertMode =
  | 'CODE_AND_CONVERSATION'
  | 'CODE_ONLY';

export type CloudHostIssuesLinkageInput = {
  configuredWorkflowId: string | number;
  controllerId: string | number;
  /** @deprecated use workingDirectoryId */
  controllerWorkspaceId?: string | number | null | undefined;
  labelName: string;
  repoFullNames: Array<string>;
  workingDirectoryId?: string | number | null | undefined;
};

export type CloudHostSetupKind =
  | 'GITHUB_SETUP'
  | 'INSTALL_WORKLOAD';

export type CloudHostSetupStatus =
  | 'FAILED'
  | 'RUNNING'
  | 'SUCCEEDED';

export type CloudHostSetupStepStatus =
  | 'FAILED'
  | 'PENDING'
  | 'RUNNING'
  | 'SKIPPED'
  | 'SUCCEEDED';

export type CloudHostStatus =
  | 'FAILED'
  | 'RUNNING'
  | 'STARTING'
  | 'STOPPED'
  | 'STOPPING';

export type CloudStorageArchiveStatus =
  | 'FAILED'
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED';

export type CloudStorageRestoreStatus =
  | 'FAILED'
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED';

export type CloudStorageStatus =
  | 'ARCHIVED'
  | 'ARCHIVING'
  | 'ATTACHED'
  | 'ATTACHING'
  | 'CREATE_FAILED'
  | 'CREATING'
  | 'DESTROYED'
  | 'DESTROYING'
  | 'IDLE'
  | 'RESTORING';

export type CloudWorkloadKind =
  | 'CONTAINER'
  | 'HARNESS'
  | 'STANDARD';

export type CommitSettingsInput = {
  commitWithBot?: boolean | null | undefined;
  committerType: CommitterType;
  customEmail?: string | null | undefined;
  customName?: string | null | undefined;
};

export type CommitterType =
  | 'CUSTOM'
  | 'UNSET';

export type ConfigScope =
  | 'global'
  | 'user';

export type ConfigureRepoWorkflowInput = {
  fileName: string;
  name: string;
  nodes: Array<ConfiguredWorkflowNodeInput>;
  preferredIsolationMode?: WorkflowIsolationPreference | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
  /** @deprecated use workingDirectoryId */
  workspaceId?: string | number | null | undefined;
};

export type ConfigureWorkflowInput = {
  controllerId: string | number;
  name: string;
  nodes: Array<ConfiguredWorkflowNodeInput>;
  preferredIsolationMode?: WorkflowIsolationPreference | null | undefined;
};

export type ConfiguredWorkflowNodeInput = {
  agentConfig?: AgentNodeConfigInput | null | undefined;
  artifactTitles?: Array<string> | null | undefined;
  dependsOn: Array<string>;
  description?: string | null | undefined;
  linkUpstreamPullRequest?: boolean | null | undefined;
  name: string;
  nodeKey: string;
  prompts?: Array<string> | null | undefined;
  requiresWorktree: boolean;
  resumeCompactOriginalContext?: boolean | null | undefined;
  resumeSessionBehavior?: WorkflowNodeSessionBehavior | null | undefined;
  reworkCompactOriginalContext?: boolean | null | undefined;
  reworkSessionBehavior?: WorkflowNodeSessionBehavior | null | undefined;
  sortOrder?: number | null | undefined;
  stage: string;
  type: WorkflowNodeType;
};

export type ConfiguredWorkflowSourceKind =
  | 'PLATFORM'
  | 'REPO';

export type ContinueWorkflowInstanceInput = {
  controllerId: string | number;
  createWorkflowWorktree?: boolean | null | undefined;
  harnessMappings: Array<NodeHarnessMappingInput>;
  workingDirectoryId?: string | number | null | undefined;
  /** @deprecated use workingDirectoryId */
  workspaceId?: string | number | null | undefined;
};

export type ControllerKeyStatus =
  | 'active'
  | 'expired'
  | 'revoked';

export type ControllerStatus =
  | 'offline'
  | 'online'
  | 'registering'
  | 'unbound';

export type ControllerType =
  | 'cloud'
  | 'github'
  | 'local';

export type CreateAutomationTriggerInput = {
  authMode?: AutomationWebhookAuthMode | null | undefined;
  cooldownSec?: number | null | undefined;
  cronExpr?: string | null | undefined;
  dedupeKeyExpr?: string | null | undefined;
  dedupeWindowSec?: number | null | undefined;
  description?: string | null | undefined;
  enabled?: boolean | null | undefined;
  kind: AutomationTriggerKind;
  name: string;
  payloadTemplate?: string | null | undefined;
  rateLimitPerMinute?: number | null | undefined;
  signatureFormat?: AutomationSignatureFormat | null | undefined;
  signatureHeader?: string | null | undefined;
  targetConfig: AutomationTargetConfigInput;
  targetKind: AutomationTargetKind;
  timezone?: string | null | undefined;
};

export type CreateBotImChannelBindingInput = {
  appConnectionId: string | number;
  channelId: string;
  channelName?: string | null | undefined;
  enabled?: boolean | null | undefined;
  redactSensitiveContent?: boolean | null | undefined;
  routeType: ImChannelRouteType;
};

export type CreateBotInput = {
  autoDistillMemory?: boolean | null | undefined;
  autoWakeCloudHost?: boolean | null | undefined;
  avatar?: string | null | undefined;
  controllerId?: string | number | null | undefined;
  defaultHarnessKey?: string | null | undefined;
  defaultModeId?: string | null | undefined;
  defaultModelId?: string | number | null | undefined;
  description?: string | null | undefined;
  enabledToolGroups?: Array<string> | null | undefined;
  name: string;
  repoWriteAcknowledged?: boolean | null | undefined;
  runtimeMode?: BotRuntimeMode | null | undefined;
  scope: BotScope;
  slug: string;
  soulMarkdown?: string | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
};

export type CreateCloudHostInput = {
  containerKey?: string | null | undefined;
  createDefaultSession?: boolean | null | undefined;
  githubAccountId?: string | number | null | undefined;
  harnessKeys?: Array<string> | null | undefined;
  /** @deprecated use harnessKeys */
  harnessTypes?: Array<HarnessType> | null | undefined;
  name: string;
  specId: string | number;
  storageId?: string | number | null | undefined;
  workloadIds?: Array<string | number> | null | undefined;
};

export type CreateCloudStorageInput = {
  name: string;
  sizeGi: number;
};

export type CreateCustomMcpServerInput = {
  auth: CustomMcpAuthInput;
  customHeaders?: Array<CustomMcpHeaderInput> | null | undefined;
  description?: string | null | undefined;
  endpoint: string;
  name: string;
};

export type CreateCustomToolInput = {
  args: Array<CustomToolArgInput>;
  description?: string | null | undefined;
  http?: CustomToolHttpConfigInput | null | undefined;
  name: string;
  prompt?: Array<FragmentInput> | null | undefined;
  type: CustomToolType;
};

export type CreateImAppConnectionInput = {
  credentials: Array<ImCredentialInput>;
  enabled?: boolean | null | undefined;
  mode: ImConnectionMode;
  name: string;
  platform: ImPlatform;
  publicConfig?: unknown;
};

export type CreateKeyInput = {
  name: string;
  type?: ControllerType;
};

export type CreatePersonalAccessTokenInput = {
  expiresAt: string;
  name: string;
  scopes: Array<PatScope>;
  workspaceIds: Array<string | number>;
};

export type CreateSessionFromIssueInput = {
  acpServerType?: string;
  controllerId: string | number;
  issueNumber: number;
  modeId?: string | number | null | undefined;
  modelId?: string | number | null | undefined;
  repoFullName: string;
  workingDirectoryId: string | number;
};

export type CreateSessionInput = {
  acpServerType: string;
  additionalDirectories?: Array<string> | null | undefined;
  controllerId: string | number;
  customMcpServerIds?: Array<string | number> | null | undefined;
  enableWorktree?: boolean | null | undefined;
  existingWorktreePath?: string | null | undefined;
  mcpServerIds?: Array<string | number> | null | undefined;
  modeId?: string | number | null | undefined;
  modelId?: string | number | null | undefined;
  systemPrompt?: string | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
  /** @deprecated use workingDirectoryId */
  workspaceId?: string | number | null | undefined;
  worktreeBranchSuffix?: string | null | undefined;
};

export type CreateValutEntryInput = {
  key: string;
  value: string;
};

export type CreateWebhookEndpointInput = {
  eventCategories: Array<NotificationCategory>;
  name: string;
  scope: WebhookScope;
  secret: string;
  url: string;
};

export type CreateWorkflowFromIssueInput = {
  configuredWorkflowId?: string | number | null | undefined;
  controllerId: string | number;
  createWorkflowWorktree?: boolean | null | undefined;
  isolationMode?: ResourceScopeIsolationMode | null | undefined;
  issueNumber: number;
  name?: string | null | undefined;
  nodes: Array<ConfiguredWorkflowNodeInput>;
  repoFullName: string;
  source: InstantiateSource;
  templateId?: string | number | null | undefined;
  workingDirectoryId: string | number;
};

export type CreateWorkgroupInput = {
  acpServerType: string;
  controllerId: string | number;
  /** @deprecated use workingDirectoryId */
  controllerWorkspaceId?: string | number | null | undefined;
  goal: string;
  initNewWorktree?: boolean | null | undefined;
  isolationMode?: ResourceScopeIsolationMode | null | undefined;
  modeId?: string | null | undefined;
  modelId?: string | null | undefined;
  name: string;
  workingDirectoryId?: string | number | null | undefined;
  worktreeMode?: WorktreeMode | null | undefined;
};

export type CreateWorkingDirectoryInput = {
  controllerId: string | number;
  path: string;
};

export type CredentialType =
  | 'api_key';

export type CustomMcpAuthInput = {
  existingEntryId?: string | number | null | undefined;
  newToken?: string | null | undefined;
  type: CustomMcpAuthType;
};

export type CustomMcpAuthType =
  | 'bearer'
  | 'none';

export type CustomMcpHeaderInput = {
  key: string;
  values: Array<string>;
};

export type CustomModelInput = {
  contextLength?: number | null | undefined;
  name: string;
  providerId: string | number;
};

export type CustomToolArgInput = {
  description?: string | null | undefined;
  key: string;
  name: string;
};

export type CustomToolBodyType =
  | 'form'
  | 'json'
  | 'text';

export type CustomToolFormFieldInput = {
  key: string;
  type: CustomToolFormFieldType;
  value: Array<FragmentInput>;
};

export type CustomToolFormFieldType =
  | 'file'
  | 'text';

export type CustomToolHttpConfigInput = {
  body?: Array<FragmentInput> | null | undefined;
  bodyType?: CustomToolBodyType | null | undefined;
  endpoint: Array<FragmentInput>;
  form?: Array<CustomToolFormFieldInput> | null | undefined;
  headers?: Array<CustomToolKeyValueInput> | null | undefined;
  insecure?: boolean | null | undefined;
  method: string;
  queries?: Array<CustomToolKeyValueInput> | null | undefined;
};

export type CustomToolKeyValueInput = {
  key: string;
  value: Array<FragmentInput>;
};

export type CustomToolType =
  | 'http'
  | 'prompt';

export type DispatchPrFeedbackInput = {
  checkRunIds?: Array<string | number> | null | undefined;
  customInstruction?: string | null | undefined;
  deliveryMode?: PrFeedbackDeliveryMode | null | undefined;
  pullRequestNumber: number;
  repoFullName: string;
  reviewThreadIds?: Array<string | number> | null | undefined;
};

export type ElicitationAction =
  | 'accept'
  | 'cancel'
  | 'decline';

export type ElicitationMode =
  | 'form'
  | 'url';

export type ElicitationResolution =
  | 'accepted'
  | 'cancelled'
  | 'declined'
  | 'expired'
  | 'failed';

export type ForkCloudStorageInput = {
  name: string;
};

export type ForkSessionInput = {
  sessionId: string | number;
};

export type FragmentFormat =
  | 'Generic'
  | 'Json'
  | 'Uri';

export type FragmentInput = {
  format: FragmentFormat;
  type: FragmentType;
  value: string;
};

export type FragmentType =
  | 'Parameter'
  | 'Plain'
  | 'Valut';

export type GitDiffScope =
  | 'CHECKPOINT_RANGE'
  | 'VS_BASE'
  | 'WORKING_TREE';

export type GitErrorCode =
  | 'BASE_REF_NOT_FOUND'
  | 'CHECKPOINT_NOT_FOUND'
  | 'CONTROLLER_UNAVAILABLE'
  | 'DIFF_UNAVAILABLE'
  | 'GH_UNAVAILABLE'
  | 'GITHUB_NOT_BOUND'
  | 'GIT_NOT_A_REPO'
  | 'INSUFFICIENT_BALANCE'
  | 'MODEL_UNAVAILABLE'
  | 'NOTHING_TO_COMMIT'
  | 'NOTHING_TO_PUSH'
  | 'PATH_OUT_OF_BOUNDS'
  | 'PR_DETACHED_HEAD'
  | 'PR_HEAD_EQUALS_BASE'
  | 'PR_HEAD_NOT_PUSHED'
  | 'PUSH_DEFAULT_BRANCH_BLOCKED'
  | 'PUSH_REJECTED_NON_FAST_FORWARD'
  | 'UNKNOWN'
  | 'VALIDATION_ERROR'
  | 'WORKSPACE_SHARED';

export type GitFileChangeType =
  | 'added'
  | 'deleted'
  | 'modified'
  | 'renamed'
  | 'untracked';

export type GitHubTrackerErrorCode =
  | 'CONTROLLER_UNAVAILABLE'
  | 'GITHUB_FEEDBACK_EMPTY'
  | 'GITHUB_FEEDBACK_STALE'
  | 'GITHUB_GH_UNAVAILABLE'
  | 'GITHUB_ISSUE_CONTEXT_QUEUE_FAILED'
  | 'GITHUB_ISSUE_NOT_FOUND'
  | 'GITHUB_NOT_BOUND'
  | 'GITHUB_PR_NOT_FOUND'
  | 'GITHUB_RATE_LIMITED'
  | 'GITHUB_REPO_NOT_AUTHORIZED'
  | 'GITHUB_SCOPE_INSUFFICIENT'
  | 'GITHUB_UPSTREAM_ERROR'
  | 'GITHUB_VALIDATION_ERROR'
  | 'PR_SESSION_MISMATCH'
  | 'SESSION_NOT_WRITABLE';

export type GitHubTrackerSource =
  | 'GH_CLI'
  | 'GITHUB_APP';

export type GlobalPermissionTimeoutAction =
  | 'allow_once'
  | 'cancel'
  | 'reject';

export type HandoffContextStrategy =
  | 'HYBRID'
  | 'RECENT_TURNS'
  | 'SUMMARY';

export type HandoffSessionInput = {
  customNote?: string | null | undefined;
  includeGitDiff?: boolean | null | undefined;
  recentTurnsCount?: number | null | undefined;
  sourceSessionId: string | number;
  strategy?: HandoffContextStrategy | null | undefined;
  targetAcpServerType: string;
  targetModeId?: string | number | null | undefined;
  targetModelId?: string | number | null | undefined;
};

export type HarnessConfigSource =
  | 'BUILTIN'
  | 'CUSTOM';

export type HarnessLoginAction =
  | 'cancel';

export type HarnessLoginStatus =
  | 'LOGGED_IN'
  | 'LOGGED_OUT'
  | 'UNKNOWN';

export type HarnessProtocolMode =
  | 'ACP'
  | 'PTY_CLI';

export type HarnessType =
  | 'DEEPSEEK_HARNESS'
  | 'KIMI_CODE'
  | 'OPENCODE';

export type ImBindingMethod =
  | 'LINK_CODE'
  | 'OAUTH'
  | 'QR';

export type ImChannelRouteType =
  | 'CHANNEL'
  | 'DM'
  | 'GROUP';

export type ImConnectionMode =
  | 'EVENTS_API'
  | 'ILINK_POLLING'
  | 'LONG_CONNECTION'
  | 'SOCKET_MODE'
  | 'WEBHOOK'
  | 'WEBSOCKET'
  | 'WECOM_WS';

export type ImConnectionStatus =
  | 'CONNECTED'
  | 'CONNECTING'
  | 'DISABLED'
  | 'DISCONNECTED'
  | 'ERROR';

export type ImCredentialInput = {
  key: string;
  secret: string;
};

export type ImPlatform =
  | 'FEISHU'
  | 'QQ'
  | 'SLACK'
  | 'WECHAT'
  | 'WECOM';

export type ImUserBindingStatus =
  | 'ACTIVE'
  | 'REVOKED';

export type InstallCloudHostWorkloadInput = {
  controllerId: string | number;
  params?: unknown;
  workloadId: string | number;
};

export type InstantiateSource =
  | 'BLANK'
  | 'CONFIGURED'
  | 'TEMPLATE';

export type InstantiateWorkflowInput = {
  configuredWorkflowId?: string | number | null | undefined;
  controllerId: string | number;
  createWorkflowWorktree?: boolean | null | undefined;
  isolationMode?: ResourceScopeIsolationMode | null | undefined;
  name: string;
  nodes: Array<ConfiguredWorkflowNodeInput>;
  source: InstantiateSource;
  templateId?: string | number | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
  /** @deprecated use workingDirectoryId */
  workspaceId?: string | number | null | undefined;
};

export type KnowledgeBaseDocumentInput = {
  content: string;
  description: string;
  tags: Array<string>;
  title: string;
};

export type KnowledgeBaseEventOp =
  | 'CREATE'
  | 'DELETE'
  | 'MOVE'
  | 'UPDATE';

export type KnowledgeBasePermissionMode =
  | 'FULL_ACCESS'
  | 'NONE'
  | 'READ_ONLY'
  | 'UPDATE_ONLY';

export type LogoutHarnessInput = {
  controllerId: string | number;
  serverType: string;
};

export type McpServerSource =
  | 'manual'
  | 'platform'
  | 'proxy';

export type McpServerStatus =
  | 'active'
  | 'disabled'
  | 'offline';

export type McpServerTransport =
  | 'http'
  | 'platform'
  | 'registered_proxy';

export type MessageAttachmentInput = {
  data?: string | null | undefined;
  description?: string | null | undefined;
  mimeType?: string | null | undefined;
  name?: string | null | undefined;
  size?: number | null | undefined;
  text?: string | null | undefined;
  title?: string | null | undefined;
  type: string;
  uri?: string | null | undefined;
};

export type ModelAccessMode =
  | 'FALLBACK'
  | 'FILE_SYNC'
  | 'PROTOCOL';

export type NeedsYouKind =
  | 'ELICITATION'
  | 'PERMISSION'
  | 'SESSION_REVIEW'
  | 'WORKFLOW_HUMAN_NODE'
  | 'WORKGROUP_STALLED';

export type NodeHarnessMappingInput = {
  acpServerType: string;
  modeId?: string | null | undefined;
  modelId?: string | null | undefined;
  nodeId: string | number;
};

export type NotificationCategory =
  | 'AUTOMATION_FAILED'
  | 'CLI_ATTENTION_REQUEST'
  | 'ELICITATION_REQUEST'
  | 'HARNESS_LOGIN_REQUEST'
  | 'PERMISSION_REQUEST'
  | 'SESSION_COMPLETED'
  | 'SESSION_DISCONNECTED'
  | 'SESSION_FAILED'
  | 'SESSION_REVIEW_REQUESTED'
  | 'WORKFLOW_INTERVENTION'
  | 'WORKGROUP_INTERVENTION';

export type NotificationCategorySettingInput = {
  category: NotificationCategory;
  enabled: boolean;
};

export type NotificationPreferencesInput = {
  categories: Array<NotificationCategorySettingInput>;
  quietHours: QuietHoursInput;
  webActiveSuppression: WebActiveSuppressionInput;
};

export type PatScope =
  | 'SESSIONS_READ'
  | 'SESSIONS_WRITE'
  | 'WORKFLOWS_READ'
  | 'WORKFLOWS_TRIGGER'
  | 'WORKGROUPS_DISPATCH';

export type PatStatus =
  | 'ACTIVE'
  | 'EXPIRED'
  | 'REVOKED';

export type PermissionOptionKind =
  | 'allow_always'
  | 'allow_once'
  | 'reject_always'
  | 'reject_once';

export type PermissionTimeoutAction =
  | 'allow_once'
  | 'cancel'
  | 'reject'
  | 'use_global';

export type PrFeedbackDeliveryMode =
  | 'QUEUE'
  | 'STEER';

export type PromptPartInput = {
  data?: string | null | undefined;
  mimeType?: string | null | undefined;
  name?: string | null | undefined;
  text?: string | null | undefined;
  type: PromptPartType;
};

export type PromptPartType =
  | 'image'
  | 'text';

export type ProviderInput = {
  credentialType?: CredentialType;
  credentialValue: string;
  endpoint: string;
  name: string;
  type: ProviderType;
};

export type ProviderType =
  | 'Anthropic'
  | 'OpenAI';

export type PushSubscriptionKeysInput = {
  auth: string;
  p256dh: string;
};

export type QueuedPromptMode =
  | 'QUEUE'
  | 'STEER';

export type QueuedPromptStatus =
  | 'CANCELLED'
  | 'DISPATCHING'
  | 'PENDING';

export type QuickJumpKind =
  | 'BOT'
  | 'CONTROLLER'
  | 'KNOWLEDGE_BASE_DOCUMENT'
  | 'SESSION'
  | 'WORKFLOW_INSTANCE'
  | 'WORKGROUP'
  | 'WORKING_DIRECTORY';

export type QuietHoursInput = {
  enabled: boolean;
  endTime: string;
  startTime: string;
  timezone: string;
};

export type RegenerateControllerKeyInput = {
  controllerId: string | number;
};

export type RegisterPushSubscriptionInput = {
  endpoint: string;
  expirationTime?: string | null | undefined;
  keys: PushSubscriptionKeysInput;
};

export type RenameInput = {
  id: string | number;
  name: string;
};

export type RepoCheckConclusion =
  | 'ACTION_REQUIRED'
  | 'CANCELLED'
  | 'FAILURE'
  | 'NEUTRAL'
  | 'SKIPPED'
  | 'STALE'
  | 'STARTUP_FAILURE'
  | 'SUCCESS'
  | 'TIMED_OUT';

export type RepoCheckStatus =
  | 'COMPLETED'
  | 'IN_PROGRESS'
  | 'QUEUED';

export type RepoIssueState =
  | 'CLOSED'
  | 'OPEN';

export type RepoKnowledgeBaseNodeKind =
  | 'DOCUMENT'
  | 'FOLDER';

export type RepoKnowledgeBaseSource =
  | 'DOCS'
  | 'DOCS_ROOT'
  | 'ZAG'
  | 'ZAG_BOTS';

export type RepoListState =
  | 'ALL'
  | 'CLOSED'
  | 'OPEN';

export type RepoPullRequestState =
  | 'CLOSED'
  | 'MERGED'
  | 'OPEN';

export type ResourceCreatedBy =
  | 'AI'
  | 'HUMAN';

export type ResourceScopeIsolationMode =
  | 'SHARED'
  | 'SUB_WORKER';

export type ResourceScopeRelation =
  | 'INHERITED'
  | 'OWNED';

export type ResourceScopeRootKind =
  | 'WORKFLOW'
  | 'WORKGROUP';

export type ResourceScopeStaleBindingStatus =
  | 'RELEASED'
  | 'RELEASE_FAILED';

export type ResourceScopeStatus =
  | 'ACTIVE'
  | 'DEGRADED'
  | 'NONE'
  | 'PROVISIONING'
  | 'RELEASED'
  | 'RELEASE_FAILED'
  | 'RELEASING';

export type SessionInteractionKind =
  | 'ELICITATION'
  | 'PERMISSION';

export type SessionInteractionStatus =
  | 'ACCEPTED'
  | 'CANCELLED'
  | 'DECLINED'
  | 'EXPIRED'
  | 'FAILED'
  | 'PENDING';

export type SessionPlanType =
  | 'ITEMS'
  | 'MARKDOWN'
  | 'UNKNOWN';

export type SessionPtyLaunchMode =
  | 'PTY_CLI'
  | 'SHELL'
  | 'TUI_ATTACH';

export type SessionReadOnlyReason =
  | 'CLOUD_HOST_DESTROYED'
  | 'CONTROLLER_MISSING'
  | 'WORKGROUP_ARCHIVED'
  | 'WORKGROUP_MEMBER_DESTROYED'
  | 'WORKGROUP_MEMBER_FAILED'
  | 'WORKSPACE_MISSING';

export type SessionReviewAction =
  | 'approve'
  | 'comment'
  | 'reject';

export type SessionReviewStatus =
  | 'APPROVED'
  | 'CANCELLED'
  | 'COMMENTED'
  | 'PENDING'
  | 'REJECTED';

export type SessionRuntimeKind =
  | 'ACP_CONTROLLER'
  | 'HOSTED_TOOL_LOOP';

export type SessionStatus =
  | 'connecting'
  | 'creating'
  | 'disconnected'
  | 'ended'
  | 'idling'
  | 'running';

export type SessionTerminalCancelErrorCode =
  | 'CANCEL_TIMEOUT'
  | 'CONTROLLER_UNAVAILABLE'
  | 'TERMINAL_ALREADY_EXITED'
  | 'TERMINAL_CANCEL_REJECTED'
  | 'TERMINAL_NOT_CANCELLABLE'
  | 'TERMINAL_NOT_FOUND';

export type SessionTerminalCancelState =
  | 'ACCEPTED'
  | 'FAILED'
  | 'NONE'
  | 'PENDING';

export type SessionTerminalStatus =
  | 'EXITED'
  | 'RUNNING';

export type SetupCloudHostGithubProjectInput = {
  accountId: string | number;
  controllerId: string | number;
  createSession?: boolean | null | undefined;
  repoFullName: string;
  targetPath: string;
  workloadIds?: Array<string | number> | null | undefined;
};

export type StartHarnessLoginInput = {
  controllerId: string | number;
  serverType: string;
};

export type SubagentState =
  | 'idle'
  | 'requires_action'
  | 'running';

export type SubmitSessionReviewInput = {
  comment?: string | null | undefined;
  fileReviews: unknown;
  status: SessionReviewAction;
};

export type SuppressionMode =
  | 'DELAY'
  | 'OFF'
  | 'SUPPRESS';

export type TenantRole =
  | 'admin'
  | 'developer';

export type TenantType =
  | 'personal'
  | 'team';

export type TestAutomationTriggerInput = {
  dryRun?: boolean | null | undefined;
  sampleHeaders?: unknown;
  samplePayloadJson?: string | null | undefined;
};

export type TodoPriority =
  | 'immediate'
  | 'low'
  | 'medium'
  | 'urgent';

export type TodoType =
  | 'cli_attention_request'
  | 'elicitation_request'
  | 'harness_login_request'
  | 'permission_request'
  | 'workflow_intervention';

export type UpdateAutomationTriggerInput = {
  authMode?: AutomationWebhookAuthMode | null | undefined;
  cooldownSec?: number | null | undefined;
  cronExpr?: string | null | undefined;
  dedupeKeyExpr?: string | null | undefined;
  dedupeWindowSec?: number | null | undefined;
  description?: string | null | undefined;
  enabled?: boolean | null | undefined;
  name?: string | null | undefined;
  payloadTemplate?: string | null | undefined;
  rateLimitPerMinute?: number | null | undefined;
  signatureFormat?: AutomationSignatureFormat | null | undefined;
  signatureHeader?: string | null | undefined;
  targetConfig?: AutomationTargetConfigInput | null | undefined;
  targetKind?: AutomationTargetKind | null | undefined;
  timezone?: string | null | undefined;
};

export type UpdateBotImChannelBindingInput = {
  channelName?: string | null | undefined;
  enabled?: boolean | null | undefined;
  redactSensitiveContent?: boolean | null | undefined;
};

export type UpdateBotInput = {
  autoDistillMemory?: boolean | null | undefined;
  autoWakeCloudHost?: boolean | null | undefined;
  avatar?: string | null | undefined;
  controllerId?: string | number | null | undefined;
  defaultHarnessKey?: string | null | undefined;
  defaultModeId?: string | null | undefined;
  defaultModelId?: string | number | null | undefined;
  description?: string | null | undefined;
  enabledToolGroups?: Array<string> | null | undefined;
  name?: string | null | undefined;
  repoWriteAcknowledged?: boolean | null | undefined;
  runtimeMode?: BotRuntimeMode | null | undefined;
  soulMarkdown?: string | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
};

export type UpdateCustomMcpServerInput = {
  auth?: CustomMcpAuthInput | null | undefined;
  customHeaders?: Array<CustomMcpHeaderInput> | null | undefined;
  description?: string | null | undefined;
  endpoint?: string | null | undefined;
  name?: string | null | undefined;
};

export type UpdateCustomToolInput = {
  args?: Array<CustomToolArgInput> | null | undefined;
  description?: string | null | undefined;
  http?: CustomToolHttpConfigInput | null | undefined;
  name?: string | null | undefined;
  prompt?: Array<FragmentInput> | null | undefined;
  type?: CustomToolType | null | undefined;
};

export type UpdateImAppConnectionInput = {
  credentials?: Array<ImCredentialInput> | null | undefined;
  enabled?: boolean | null | undefined;
  mode?: ImConnectionMode | null | undefined;
  name?: string | null | undefined;
  publicConfig?: unknown;
};

export type UpdateSessionTitleInput = {
  sessionId: string | number;
  title: string;
};

export type UpdateWebhookEndpointInput = {
  enabled?: boolean | null | undefined;
  eventCategories?: Array<NotificationCategory> | null | undefined;
  name?: string | null | undefined;
  secret?: string | null | undefined;
  url?: string | null | undefined;
};

export type WebActiveSuppressionInput = {
  delaySeconds: number;
  mode: SuppressionMode;
};

export type WebhookDeliveryStatus =
  | 'DEAD_LETTER'
  | 'DELIVERED'
  | 'FAILED'
  | 'PENDING'
  | 'SKIPPED';

export type WebhookScope =
  | 'USER'
  | 'WORKSPACE';

export type WechatQrAuthStatus =
  | 'CONFIRMED'
  | 'EXPIRED'
  | 'FAILED'
  | 'PENDING'
  | 'SCANNED';

export type WorkflowInstanceUnavailableReason =
  | 'CONTROLLER_DELETED'
  | 'CONTROLLER_OFFLINE';

export type WorkflowIsolationPreference =
  | 'SHARED'
  | 'SUB_WORKER_PREFERRED';

export type WorkflowNodeSessionBehavior =
  | 'NEW_SESSION'
  | 'ORIGINAL_SESSION';

export type WorkflowNodeStatus =
  | 'DONE'
  | 'FAILED'
  | 'INITIALIZING'
  | 'QUEUED'
  | 'READY'
  | 'REJECT'
  | 'RETRY_FAILED'
  | 'REWORK'
  | 'RUNNING';

export type WorkflowNodeType =
  | 'AI'
  | 'FLAG'
  | 'HUMAN';

export type WorkflowNodeUpdateInput = {
  agentConfig?: AgentNodeConfigInput | null | undefined;
  artifactTitles?: Array<string> | null | undefined;
  description?: string | null | undefined;
  linkUpstreamPullRequest?: boolean | null | undefined;
  name?: string | null | undefined;
  prompts?: Array<string> | null | undefined;
  requiresWorktree?: boolean | null | undefined;
  resumeCompactOriginalContext?: boolean | null | undefined;
  resumeSessionBehavior?: WorkflowNodeSessionBehavior | null | undefined;
  reworkCompactOriginalContext?: boolean | null | undefined;
  reworkSessionBehavior?: WorkflowNodeSessionBehavior | null | undefined;
  sortOrder?: number | null | undefined;
  stage?: string | null | undefined;
};

export type WorkflowTemplateInput = {
  description?: string | null | undefined;
  name: string;
  nodes: Array<WorkflowTemplateNodeInput>;
};

export type WorkflowTemplateNodeInput = {
  artifactTitles?: Array<string> | null | undefined;
  dependsOn: Array<string>;
  description?: string | null | undefined;
  linkUpstreamPullRequest?: boolean | null | undefined;
  name: string;
  nodeKey: string;
  prompts?: Array<string> | null | undefined;
  requiresWorktree: boolean;
  resumeCompactOriginalContext?: boolean | null | undefined;
  resumeSessionBehavior?: WorkflowNodeSessionBehavior | null | undefined;
  reworkCompactOriginalContext?: boolean | null | undefined;
  reworkSessionBehavior?: WorkflowNodeSessionBehavior | null | undefined;
  sortOrder?: number | null | undefined;
  stage: string;
  type: WorkflowNodeType;
};

export type WorkgroupMemberKind =
  | 'HUMAN'
  | 'MEMBER'
  | 'ORCHESTRATOR';

export type WorkgroupMemberState =
  | 'ACTIVE'
  | 'CREATING'
  | 'DESTROYED'
  | 'FAILED';

export type WorkgroupMemberWorktreeMode =
  | 'INHERIT'
  | 'ISOLATED'
  | 'WORKING_DIRECTORY'
  | 'WORKSPACE';

export type WorkgroupMessageDelivery =
  | 'INTERRUPT'
  | 'QUEUE';

export type WorkgroupMessageInput = {
  body: string;
  delivery?: WorkgroupMessageDelivery | null | undefined;
  description?: string | null | undefined;
  receivers?: Array<string> | null | undefined;
  slug?: string | null | undefined;
  subject?: string | null | undefined;
};

export type WorkgroupStatus =
  | 'ACTIVE'
  | 'ARCHIVED';

export type WorkgroupWorktreeCleanupState =
  | 'FAILED'
  | 'NONE'
  | 'PENDING'
  | 'REMOVED';

export type WorkgroupWorktreeScope =
  | 'GROUP_SHARED'
  | 'MEMBER_ISOLATED';

export type WorkspaceBotMemoryEventAction =
  | 'APPEND'
  | 'CREATE'
  | 'DISTILL'
  | 'REVERT'
  | 'UPDATE';

export type WorkspaceType =
  | 'global'
  | 'normal';

export type WorktreeMode =
  | 'GROUP_SHARED'
  | 'NONE'
  | 'PER_MEMBER';

export type CreateControllerKeyMutationVariables = Exact<{
  input: CreateKeyInput;
}>;


export type CreateControllerKeyMutation = { createControllerKey: { rawKey: string, key: { id: string, name: string, type: ControllerType, keyPrefix: string, status: ControllerKeyStatus, createdAt: string } } };

export type UnbindControllerMutationVariables = Exact<{
  id: string | number;
}>;


export type UnbindControllerMutation = { unbindController: boolean };

export type RenameControllerMutationVariables = Exact<{
  input: RenameInput;
}>;


export type RenameControllerMutation = { renameController: { id: string, name: string } };

export type RegenerateControllerKeyMutationVariables = Exact<{
  input: RegenerateControllerKeyInput;
}>;


export type RegenerateControllerKeyMutation = { regenerateControllerKey: { rawKey: string, key: { id: string, name: string, type: ControllerType, keyPrefix: string, status: ControllerKeyStatus, rawKey: string | null, lastUsedAt: string | null, createdAt: string, updatedAt: string } } };

export type AutomationTargetConfigFieldsFragment = { workflow: { configuredWorkflowId: string, workingDirectoryId: string, configuredWorkflowName: string | null, workingDirectoryName: string | null, instanceNameTemplate: string | null, createWorkflowWorktree: boolean, autoCompleteFirstHumanNode: boolean } | null, session: { controllerId: string, workingDirectoryId: string, controllerName: string | null, workingDirectoryName: string | null, acpServerType: string, modelId: string | null, modeId: string | null, titleTemplate: string | null, initNewWorktree: boolean, systemPrompt: string | null } | null, workgroup: { workgroupId: string, workgroupName: string | null, subjectTemplate: string | null, receiverSlugs: Array<string> | null, delivery: AutomationWorkgroupDelivery } | null, bot: { botId: string, botName: string | null, sessionStrategy: AutomationBotSessionStrategy } | null };

export type AutomationTriggerFieldsFragment = { id: string, workspaceId: string, name: string, description: string | null, kind: AutomationTriggerKind, enabled: boolean, targetKind: AutomationTargetKind, cronExpr: string | null, timezone: string | null, authMode: AutomationWebhookAuthMode | null, signatureHeader: string | null, signatureFormat: AutomationSignatureFormat | null, webhookUrl: string | null, webhookSecretSet: boolean, webhookSecretHint: string | null, rateLimitPerMinute: number | null, payloadTemplate: string | null, dedupeKeyExpr: string | null, dedupeWindowSec: number, cooldownSec: number, lastTriggeredAt: string | null, lastRunStatus: AutomationRunStatus | null, nextRunAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, targetConfig: { workflow: { configuredWorkflowId: string, workingDirectoryId: string, configuredWorkflowName: string | null, workingDirectoryName: string | null, instanceNameTemplate: string | null, createWorkflowWorktree: boolean, autoCompleteFirstHumanNode: boolean } | null, session: { controllerId: string, workingDirectoryId: string, controllerName: string | null, workingDirectoryName: string | null, acpServerType: string, modelId: string | null, modeId: string | null, titleTemplate: string | null, initNewWorktree: boolean, systemPrompt: string | null } | null, workgroup: { workgroupId: string, workgroupName: string | null, subjectTemplate: string | null, receiverSlugs: Array<string> | null, delivery: AutomationWorkgroupDelivery } | null, bot: { botId: string, botName: string | null, sessionStrategy: AutomationBotSessionStrategy } | null } };

export type AutomationRunFieldsFragment = { id: string, triggerId: string, workspaceId: string, source: AutomationRunSource, status: AutomationRunStatus, sourceSummary: string, dedupeKey: string | null, createdResourceType: AutomationCreatedResourceType | null, createdResourceId: string | null, errorCode: string | null, error: string | null, durationMs: number | null, createdAt: string };

export type GetAutomationTriggersQueryVariables = Exact<{
  kind?: AutomationTriggerKind | null | undefined;
  enabled?: boolean | null | undefined;
}>;


export type GetAutomationTriggersQuery = { automationTriggers: Array<{ id: string, workspaceId: string, name: string, description: string | null, kind: AutomationTriggerKind, enabled: boolean, targetKind: AutomationTargetKind, cronExpr: string | null, timezone: string | null, authMode: AutomationWebhookAuthMode | null, signatureHeader: string | null, signatureFormat: AutomationSignatureFormat | null, webhookUrl: string | null, webhookSecretSet: boolean, webhookSecretHint: string | null, rateLimitPerMinute: number | null, payloadTemplate: string | null, dedupeKeyExpr: string | null, dedupeWindowSec: number, cooldownSec: number, lastTriggeredAt: string | null, lastRunStatus: AutomationRunStatus | null, nextRunAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, targetConfig: { workflow: { configuredWorkflowId: string, workingDirectoryId: string, configuredWorkflowName: string | null, workingDirectoryName: string | null, instanceNameTemplate: string | null, createWorkflowWorktree: boolean, autoCompleteFirstHumanNode: boolean } | null, session: { controllerId: string, workingDirectoryId: string, controllerName: string | null, workingDirectoryName: string | null, acpServerType: string, modelId: string | null, modeId: string | null, titleTemplate: string | null, initNewWorktree: boolean, systemPrompt: string | null } | null, workgroup: { workgroupId: string, workgroupName: string | null, subjectTemplate: string | null, receiverSlugs: Array<string> | null, delivery: AutomationWorkgroupDelivery } | null, bot: { botId: string, botName: string | null, sessionStrategy: AutomationBotSessionStrategy } | null } }> };

export type GetAutomationTriggerQueryVariables = Exact<{
  id: string | number;
}>;


export type GetAutomationTriggerQuery = { automationTrigger: { id: string, workspaceId: string, name: string, description: string | null, kind: AutomationTriggerKind, enabled: boolean, targetKind: AutomationTargetKind, cronExpr: string | null, timezone: string | null, authMode: AutomationWebhookAuthMode | null, signatureHeader: string | null, signatureFormat: AutomationSignatureFormat | null, webhookUrl: string | null, webhookSecretSet: boolean, webhookSecretHint: string | null, rateLimitPerMinute: number | null, payloadTemplate: string | null, dedupeKeyExpr: string | null, dedupeWindowSec: number, cooldownSec: number, lastTriggeredAt: string | null, lastRunStatus: AutomationRunStatus | null, nextRunAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, targetConfig: { workflow: { configuredWorkflowId: string, workingDirectoryId: string, configuredWorkflowName: string | null, workingDirectoryName: string | null, instanceNameTemplate: string | null, createWorkflowWorktree: boolean, autoCompleteFirstHumanNode: boolean } | null, session: { controllerId: string, workingDirectoryId: string, controllerName: string | null, workingDirectoryName: string | null, acpServerType: string, modelId: string | null, modeId: string | null, titleTemplate: string | null, initNewWorktree: boolean, systemPrompt: string | null } | null, workgroup: { workgroupId: string, workgroupName: string | null, subjectTemplate: string | null, receiverSlugs: Array<string> | null, delivery: AutomationWorkgroupDelivery } | null, bot: { botId: string, botName: string | null, sessionStrategy: AutomationBotSessionStrategy } | null } } | null };

export type GetAutomationRunsQueryVariables = Exact<{
  triggerId: string | number;
  first?: number | null | undefined;
  after?: string | null | undefined;
}>;


export type GetAutomationRunsQuery = { automationRuns: { nextCursor: string | null, hasNextPage: boolean, items: Array<{ id: string, triggerId: string, workspaceId: string, source: AutomationRunSource, status: AutomationRunStatus, sourceSummary: string, dedupeKey: string | null, createdResourceType: AutomationCreatedResourceType | null, createdResourceId: string | null, errorCode: string | null, error: string | null, durationMs: number | null, createdAt: string }> } };

export type GetAutomationWebhookPresetsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetAutomationWebhookPresetsQuery = { automationWebhookPresets: Array<{ key: string, label: string, description: string, authMode: AutomationWebhookAuthMode, signatureHeader: string, signatureFormat: AutomationSignatureFormat | null, dedupeKeyExpr: string | null, dedupeWindowSec: number, cooldownSec: number, payloadTemplate: string, samplePayloadJson: string }> };

export type PreviewCronScheduleQueryVariables = Exact<{
  cronExpr: string;
  timezone: string;
  count?: number | null | undefined;
}>;


export type PreviewCronScheduleQuery = { previewCronSchedule: { valid: boolean, error: string | null, nextRuns: Array<string>, minIntervalSeconds: number | null } };

export type CreateAutomationTriggerMutationVariables = Exact<{
  input: CreateAutomationTriggerInput;
}>;


export type CreateAutomationTriggerMutation = { createAutomationTrigger: { webhookSecret: string | null, trigger: { id: string, workspaceId: string, name: string, description: string | null, kind: AutomationTriggerKind, enabled: boolean, targetKind: AutomationTargetKind, cronExpr: string | null, timezone: string | null, authMode: AutomationWebhookAuthMode | null, signatureHeader: string | null, signatureFormat: AutomationSignatureFormat | null, webhookUrl: string | null, webhookSecretSet: boolean, webhookSecretHint: string | null, rateLimitPerMinute: number | null, payloadTemplate: string | null, dedupeKeyExpr: string | null, dedupeWindowSec: number, cooldownSec: number, lastTriggeredAt: string | null, lastRunStatus: AutomationRunStatus | null, nextRunAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, targetConfig: { workflow: { configuredWorkflowId: string, workingDirectoryId: string, configuredWorkflowName: string | null, workingDirectoryName: string | null, instanceNameTemplate: string | null, createWorkflowWorktree: boolean, autoCompleteFirstHumanNode: boolean } | null, session: { controllerId: string, workingDirectoryId: string, controllerName: string | null, workingDirectoryName: string | null, acpServerType: string, modelId: string | null, modeId: string | null, titleTemplate: string | null, initNewWorktree: boolean, systemPrompt: string | null } | null, workgroup: { workgroupId: string, workgroupName: string | null, subjectTemplate: string | null, receiverSlugs: Array<string> | null, delivery: AutomationWorkgroupDelivery } | null, bot: { botId: string, botName: string | null, sessionStrategy: AutomationBotSessionStrategy } | null } } } };

export type UpdateAutomationTriggerMutationVariables = Exact<{
  id: string | number;
  input: UpdateAutomationTriggerInput;
}>;


export type UpdateAutomationTriggerMutation = { updateAutomationTrigger: { id: string, workspaceId: string, name: string, description: string | null, kind: AutomationTriggerKind, enabled: boolean, targetKind: AutomationTargetKind, cronExpr: string | null, timezone: string | null, authMode: AutomationWebhookAuthMode | null, signatureHeader: string | null, signatureFormat: AutomationSignatureFormat | null, webhookUrl: string | null, webhookSecretSet: boolean, webhookSecretHint: string | null, rateLimitPerMinute: number | null, payloadTemplate: string | null, dedupeKeyExpr: string | null, dedupeWindowSec: number, cooldownSec: number, lastTriggeredAt: string | null, lastRunStatus: AutomationRunStatus | null, nextRunAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, targetConfig: { workflow: { configuredWorkflowId: string, workingDirectoryId: string, configuredWorkflowName: string | null, workingDirectoryName: string | null, instanceNameTemplate: string | null, createWorkflowWorktree: boolean, autoCompleteFirstHumanNode: boolean } | null, session: { controllerId: string, workingDirectoryId: string, controllerName: string | null, workingDirectoryName: string | null, acpServerType: string, modelId: string | null, modeId: string | null, titleTemplate: string | null, initNewWorktree: boolean, systemPrompt: string | null } | null, workgroup: { workgroupId: string, workgroupName: string | null, subjectTemplate: string | null, receiverSlugs: Array<string> | null, delivery: AutomationWorkgroupDelivery } | null, bot: { botId: string, botName: string | null, sessionStrategy: AutomationBotSessionStrategy } | null } } };

export type DeleteAutomationTriggerMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteAutomationTriggerMutation = { deleteAutomationTrigger: boolean };

export type RotateAutomationWebhookSecretMutationVariables = Exact<{
  id: string | number;
}>;


export type RotateAutomationWebhookSecretMutation = { rotateAutomationWebhookSecret: { webhookSecret: string, trigger: { id: string, workspaceId: string, name: string, description: string | null, kind: AutomationTriggerKind, enabled: boolean, targetKind: AutomationTargetKind, cronExpr: string | null, timezone: string | null, authMode: AutomationWebhookAuthMode | null, signatureHeader: string | null, signatureFormat: AutomationSignatureFormat | null, webhookUrl: string | null, webhookSecretSet: boolean, webhookSecretHint: string | null, rateLimitPerMinute: number | null, payloadTemplate: string | null, dedupeKeyExpr: string | null, dedupeWindowSec: number, cooldownSec: number, lastTriggeredAt: string | null, lastRunStatus: AutomationRunStatus | null, nextRunAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, targetConfig: { workflow: { configuredWorkflowId: string, workingDirectoryId: string, configuredWorkflowName: string | null, workingDirectoryName: string | null, instanceNameTemplate: string | null, createWorkflowWorktree: boolean, autoCompleteFirstHumanNode: boolean } | null, session: { controllerId: string, workingDirectoryId: string, controllerName: string | null, workingDirectoryName: string | null, acpServerType: string, modelId: string | null, modeId: string | null, titleTemplate: string | null, initNewWorktree: boolean, systemPrompt: string | null } | null, workgroup: { workgroupId: string, workgroupName: string | null, subjectTemplate: string | null, receiverSlugs: Array<string> | null, delivery: AutomationWorkgroupDelivery } | null, bot: { botId: string, botName: string | null, sessionStrategy: AutomationBotSessionStrategy } | null } } } };

export type TestAutomationTriggerMutationVariables = Exact<{
  id: string | number;
  input?: TestAutomationTriggerInput | null | undefined;
}>;


export type TestAutomationTriggerMutation = { testAutomationTrigger: { dryRun: boolean, renderedPrompt: string, truncated: boolean, extractedDedupeKey: string | null, run: { id: string, triggerId: string, workspaceId: string, source: AutomationRunSource, status: AutomationRunStatus, sourceSummary: string, dedupeKey: string | null, createdResourceType: AutomationCreatedResourceType | null, createdResourceId: string | null, errorCode: string | null, error: string | null, durationMs: number | null, createdAt: string } | null } };

export type BotFieldsFragment = { id: string, workspaceId: string, scope: BotScope, slug: string, name: string, description: string | null, avatar: string | null, soulMarkdown: string, runtimeMode: BotRuntimeMode, controllerId: string | null, workingDirectoryId: string | null, controllerName: string | null, workingDirectoryName: string | null, controllerOnline: boolean | null, soulSyncedAt: string | null, memorySyncedAt: string | null, defaultHarnessKey: string | null, defaultModelId: string | null, defaultModeId: string | null, enabledToolGroups: Array<string>, autoDistillMemory: boolean, autoWakeCloudHost: boolean, createdAt: string, updatedAt: string };

export type GetBotsQueryVariables = Exact<{
  scope?: BotScope | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
}>;


export type GetBotsQuery = { bots: Array<{ id: string, workspaceId: string, scope: BotScope, slug: string, name: string, description: string | null, avatar: string | null, soulMarkdown: string, runtimeMode: BotRuntimeMode, controllerId: string | null, workingDirectoryId: string | null, controllerName: string | null, workingDirectoryName: string | null, controllerOnline: boolean | null, soulSyncedAt: string | null, memorySyncedAt: string | null, defaultHarnessKey: string | null, defaultModelId: string | null, defaultModeId: string | null, enabledToolGroups: Array<string>, autoDistillMemory: boolean, autoWakeCloudHost: boolean, createdAt: string, updatedAt: string }> };

export type GetBotQueryVariables = Exact<{
  id: string | number;
}>;


export type GetBotQuery = { bot: { id: string, workspaceId: string, scope: BotScope, slug: string, name: string, description: string | null, avatar: string | null, soulMarkdown: string, runtimeMode: BotRuntimeMode, controllerId: string | null, workingDirectoryId: string | null, controllerName: string | null, workingDirectoryName: string | null, controllerOnline: boolean | null, soulSyncedAt: string | null, memorySyncedAt: string | null, defaultHarnessKey: string | null, defaultModelId: string | null, defaultModeId: string | null, enabledToolGroups: Array<string>, autoDistillMemory: boolean, autoWakeCloudHost: boolean, createdAt: string, updatedAt: string } | null };

export type GetBotModelCandidatesQueryVariables = Exact<{ [key: string]: never; }>;


export type GetBotModelCandidatesQuery = { botModelCandidates: Array<{ id: string, providerId: string | null, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, contextLength: number | null, scope: ConfigScope, workspaceId: string | null, createdAt: string, updatedAt: string, provider: { id: string, name: string, type: ProviderType, isEnabled: boolean } | null }> };

export type GetBotToolGroupsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetBotToolGroupsQuery = { botToolGroups: Array<{ key: string, label: string, description: string, defaultEnabled: boolean, reserved: boolean }> };

export type GetWorkspaceBotMemoryQueryVariables = Exact<{
  botId: string | number;
}>;


export type GetWorkspaceBotMemoryQuery = { workspaceBotMemory: { botId: string, contentMarkdown: string, version: number, updatedAt: string } | null };

export type GetWorkspaceBotMemoryEventsQueryVariables = Exact<{
  botId: string | number;
  limit?: number | null | undefined;
  before?: string | number | null | undefined;
}>;


export type GetWorkspaceBotMemoryEventsQuery = { workspaceBotMemoryEvents: Array<{ id: string, botId: string, version: number, action: WorkspaceBotMemoryEventAction, contentMarkdown: string, actorName: string, summary: string | null, sourceSessionId: string | null, createdAt: string }> };

export type GetProjectBotMemoryQueryVariables = Exact<{
  botId: string | number;
}>;


export type GetProjectBotMemoryQuery = { projectBotMemory: { botId: string, contentMarkdown: string, sha256: string | null, syncedAt: string | null, isOfflineSnapshot: boolean, notice: string | null } };

export type CreateBotMutationVariables = Exact<{
  input: CreateBotInput;
}>;


export type CreateBotMutation = { createBot: { id: string, workspaceId: string, scope: BotScope, slug: string, name: string, description: string | null, avatar: string | null, soulMarkdown: string, runtimeMode: BotRuntimeMode, controllerId: string | null, workingDirectoryId: string | null, controllerName: string | null, workingDirectoryName: string | null, controllerOnline: boolean | null, soulSyncedAt: string | null, memorySyncedAt: string | null, defaultHarnessKey: string | null, defaultModelId: string | null, defaultModeId: string | null, enabledToolGroups: Array<string>, autoDistillMemory: boolean, autoWakeCloudHost: boolean, createdAt: string, updatedAt: string } };

export type UpdateBotMutationVariables = Exact<{
  id: string | number;
  input: UpdateBotInput;
}>;


export type UpdateBotMutation = { updateBot: { id: string, workspaceId: string, scope: BotScope, slug: string, name: string, description: string | null, avatar: string | null, soulMarkdown: string, runtimeMode: BotRuntimeMode, controllerId: string | null, workingDirectoryId: string | null, controllerName: string | null, workingDirectoryName: string | null, controllerOnline: boolean | null, soulSyncedAt: string | null, memorySyncedAt: string | null, defaultHarnessKey: string | null, defaultModelId: string | null, defaultModeId: string | null, enabledToolGroups: Array<string>, autoDistillMemory: boolean, autoWakeCloudHost: boolean, createdAt: string, updatedAt: string } };

export type DeleteBotMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteBotMutation = { deleteBot: boolean };

export type BotSessionFieldsFragment = { id: string, title: string | null, status: SessionStatus, runtimeKind: SessionRuntimeKind, botId: string | null, controllerId: string | null, controllerName: string | null, acpServerType: string | null, archived: boolean, createdAt: string, updatedAt: string, endedAt: string | null };

export type OpenBotSessionMutationVariables = Exact<{
  botId: string | number;
  forceNew?: boolean | null | undefined;
}>;


export type OpenBotSessionMutation = { openBotSession: { reused: boolean, errorCode: BotOpenSessionErrorCode | null, errorMessage: string | null, session: { id: string, title: string | null, status: SessionStatus, runtimeKind: SessionRuntimeKind, botId: string | null, controllerId: string | null, controllerName: string | null, acpServerType: string | null, archived: boolean, createdAt: string, updatedAt: string, endedAt: string | null } | null } };

export type UpdateWorkspaceBotMemoryMutationVariables = Exact<{
  botId: string | number;
  contentMarkdown: string;
  summary?: string | null | undefined;
  expectedVersion?: number | null | undefined;
}>;


export type UpdateWorkspaceBotMemoryMutation = { updateWorkspaceBotMemory: { botId: string, contentMarkdown: string, version: number, updatedAt: string } };

export type RevertWorkspaceBotMemoryMutationVariables = Exact<{
  botId: string | number;
  targetVersion: number;
}>;


export type RevertWorkspaceBotMemoryMutation = { revertWorkspaceBotMemory: { botId: string, contentMarkdown: string, version: number, updatedAt: string } };

export type UpdateProjectBotMemoryMutationVariables = Exact<{
  botId: string | number;
  contentMarkdown: string;
  expectedSha256?: string | null | undefined;
}>;


export type UpdateProjectBotMemoryMutation = { updateProjectBotMemory: { botId: string, contentMarkdown: string, sha256: string | null, syncedAt: string | null, isOfflineSnapshot: boolean, notice: string | null } };

export type DistillBotMemoryMutationVariables = Exact<{
  sessionId: string | number;
  botId: string | number;
  previewOnly?: boolean | null | undefined;
  proposalId?: string | number | null | undefined;
  summary?: string | null | undefined;
}>;


export type DistillBotMemoryMutation = { distillBotMemory: { proposalId: string | null, previewOnly: boolean, applied: boolean, target: BotScope, baseVersion: number | null, proposedContentMarkdown: string | null, diff: string | null, notice: string | null } };

export type FragmentFieldsFragment = { type: FragmentType, value: string, format: FragmentFormat };

export type CustomToolKeyValueFieldsFragment = { key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> };

export type CustomToolHttpFieldsFragment = { method: string, insecure: boolean, bodyType: CustomToolBodyType | null, endpoint: Array<{ type: FragmentType, value: string, format: FragmentFormat }>, body: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, form: Array<{ key: string, type: CustomToolFormFieldType, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> | null, headers: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }>, queries: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> };

export type CustomToolFieldsFragment = { id: string, name: string, description: string | null, type: CustomToolType, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, args: Array<{ key: string, name: string, description: string | null }>, prompt: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, http: { method: string, insecure: boolean, bodyType: CustomToolBodyType | null, endpoint: Array<{ type: FragmentType, value: string, format: FragmentFormat }>, body: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, form: Array<{ key: string, type: CustomToolFormFieldType, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> | null, headers: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }>, queries: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> } | null };

export type GetCustomToolsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetCustomToolsQuery = { customTools: Array<{ id: string, name: string, description: string | null, type: CustomToolType, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, args: Array<{ key: string, name: string, description: string | null }>, prompt: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, http: { method: string, insecure: boolean, bodyType: CustomToolBodyType | null, endpoint: Array<{ type: FragmentType, value: string, format: FragmentFormat }>, body: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, form: Array<{ key: string, type: CustomToolFormFieldType, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> | null, headers: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }>, queries: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> } | null }> };

export type GetCustomToolQueryVariables = Exact<{
  id: string | number;
}>;


export type GetCustomToolQuery = { customTool: { id: string, name: string, description: string | null, type: CustomToolType, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, args: Array<{ key: string, name: string, description: string | null }>, prompt: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, http: { method: string, insecure: boolean, bodyType: CustomToolBodyType | null, endpoint: Array<{ type: FragmentType, value: string, format: FragmentFormat }>, body: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, form: Array<{ key: string, type: CustomToolFormFieldType, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> | null, headers: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }>, queries: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> } | null } | null };

export type CreateCustomToolMutationVariables = Exact<{
  input: CreateCustomToolInput;
}>;


export type CreateCustomToolMutation = { createCustomTool: { id: string, name: string, description: string | null, type: CustomToolType, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, args: Array<{ key: string, name: string, description: string | null }>, prompt: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, http: { method: string, insecure: boolean, bodyType: CustomToolBodyType | null, endpoint: Array<{ type: FragmentType, value: string, format: FragmentFormat }>, body: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, form: Array<{ key: string, type: CustomToolFormFieldType, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> | null, headers: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }>, queries: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> } | null } };

export type UpdateCustomToolMutationVariables = Exact<{
  id: string | number;
  input: UpdateCustomToolInput;
}>;


export type UpdateCustomToolMutation = { updateCustomTool: { id: string, name: string, description: string | null, type: CustomToolType, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, args: Array<{ key: string, name: string, description: string | null }>, prompt: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, http: { method: string, insecure: boolean, bodyType: CustomToolBodyType | null, endpoint: Array<{ type: FragmentType, value: string, format: FragmentFormat }>, body: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, form: Array<{ key: string, type: CustomToolFormFieldType, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> | null, headers: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }>, queries: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> } | null } };

export type DeleteCustomToolMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteCustomToolMutation = { deleteCustomTool: boolean };

export type GitFileEntryFieldsFragment = { path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null };

export type SessionGitStatusFieldsFragment = { isGitRepo: boolean, currentBranch: string | null, baseBranch: string | null, ahead: number, behind: number, totalCount: number, staged: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }>, unstaged: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }>, untracked: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }> };

export type RepoIssueLabelFieldsFragment = { name: string, color: string | null, description: string | null };

export type RepoIssueSummaryFieldsFragment = { id: string, repoFullName: string, number: number, title: string, state: RepoIssueState, authorLogin: string | null, authorAvatarUrl: string | null, commentCount: number, createdAt: string, updatedAt: string, url: string, labels: Array<{ name: string, color: string | null, description: string | null }> };

export type RepoIssueCommentFieldsFragment = { id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, updatedAt: string, url: string | null };

export type RepoIssueDetailFieldsFragment = { repoFullName: string, source: GitHubTrackerSource, fetchedAt: string, body: string, commentsTruncated: boolean, issue: { id: string, repoFullName: string, number: number, title: string, state: RepoIssueState, authorLogin: string | null, authorAvatarUrl: string | null, commentCount: number, createdAt: string, updatedAt: string, url: string, labels: Array<{ name: string, color: string | null, description: string | null }> }, comments: Array<{ id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, updatedAt: string, url: string | null }> };

export type RepoIssueConnectionFieldsFragment = { page: number, perPage: number, hasMore: boolean, source: GitHubTrackerSource, fetchedAt: string, items: Array<{ id: string, repoFullName: string, number: number, title: string, state: RepoIssueState, authorLogin: string | null, authorAvatarUrl: string | null, commentCount: number, createdAt: string, updatedAt: string, url: string, labels: Array<{ name: string, color: string | null, description: string | null }> }> };

export type RepoPullRequestSummaryFieldsFragment = { id: string, repoFullName: string, number: number, title: string, state: RepoPullRequestState, draft: boolean, authorLogin: string | null, authorAvatarUrl: string | null, headBranch: string, baseBranch: string, createdAt: string, updatedAt: string, url: string };

export type RepoCheckRunFieldsFragment = { id: string, name: string, status: RepoCheckStatus, conclusion: RepoCheckConclusion | null, summary: string | null, failureExcerpt: string | null, url: string | null, startedAt: string | null, completedAt: string | null };

export type RepoReviewCommentFieldsFragment = { id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, url: string | null };

export type RepoReviewThreadFieldsFragment = { id: string, path: string, line: number | null, side: string | null, diffHunk: string, body: string, authorLogin: string | null, isResolved: boolean, isOutdated: boolean, url: string | null, comments: Array<{ id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, url: string | null }> };

export type RepoPullRequestDetailFieldsFragment = { repoFullName: string, source: GitHubTrackerSource, fetchedAt: string, body: string, additions: number, deletions: number, changedFiles: number, commits: number, reviewThreadsTruncated: boolean, checkRunsTruncated: boolean, pullRequest: { id: string, repoFullName: string, number: number, title: string, state: RepoPullRequestState, draft: boolean, authorLogin: string | null, authorAvatarUrl: string | null, headBranch: string, baseBranch: string, createdAt: string, updatedAt: string, url: string }, comments: Array<{ id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, updatedAt: string, url: string | null }>, reviewThreads: Array<{ id: string, path: string, line: number | null, side: string | null, diffHunk: string, body: string, authorLogin: string | null, isResolved: boolean, isOutdated: boolean, url: string | null, comments: Array<{ id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, url: string | null }> }>, checkRuns: Array<{ id: string, name: string, status: RepoCheckStatus, conclusion: RepoCheckConclusion | null, summary: string | null, failureExcerpt: string | null, url: string | null, startedAt: string | null, completedAt: string | null }> };

export type RepoPullRequestConnectionFieldsFragment = { page: number, perPage: number, hasMore: boolean, source: GitHubTrackerSource, fetchedAt: string, items: Array<{ id: string, repoFullName: string, number: number, title: string, state: RepoPullRequestState, draft: boolean, authorLogin: string | null, authorAvatarUrl: string | null, headBranch: string, baseBranch: string, createdAt: string, updatedAt: string, url: string }> };

export type GitHubQueuedPromptFieldsFragment = { id: string, sessionId: string, content: string, mode: QueuedPromptMode, status: QueuedPromptStatus, error: string | null, createdAt: string, updatedAt: string, parts: Array<{ type: string, text: string | null, data: string | null, mimeType: string | null, name: string | null, uri: string | null, description: string | null, size: number | null, title: string | null }> };

export type GitHubCreateSessionPayloadFieldsFragment = { contextAccepted: boolean | null, code: GitHubTrackerErrorCode | null, error: string | null, session: { id: string, userId: string, controllerId: string | null, controllerName: string | null, acpServerType: string | null, status: SessionStatus, title: string | null, externalSessionId: string | null, cwd: string | null, worktreePath: string | null, worktreeBranch: string | null, workingDirectoryId: string | null, createdAt: string, updatedAt: string, endedAt: string | null }, queuedPrompt: { id: string, sessionId: string, content: string, mode: QueuedPromptMode, status: QueuedPromptStatus, error: string | null, createdAt: string, updatedAt: string, parts: Array<{ type: string, text: string | null, data: string | null, mimeType: string | null, name: string | null, uri: string | null, description: string | null, size: number | null, title: string | null }> } | null };

export type WorkingDirectoryGitHubRepoQueryVariables = Exact<{
  controllerId: string | number;
  workingDirectoryId: string | number;
}>;


export type WorkingDirectoryGitHubRepoQuery = { workingDirectoryGitHubRepo: { repoFullName: string | null, source: GitHubTrackerSource | null, canBrowse: boolean, code: GitHubTrackerErrorCode | null } };

export type RepoIssuesQueryVariables = Exact<{
  repoFullName: string;
  state?: RepoListState | null | undefined;
  labels?: Array<string> | string | null | undefined;
  page?: number | null | undefined;
  perPage?: number | null | undefined;
  refresh?: boolean | null | undefined;
  controllerId?: string | number | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
}>;


export type RepoIssuesQuery = { repoIssues: { page: number, perPage: number, hasMore: boolean, source: GitHubTrackerSource, fetchedAt: string, items: Array<{ id: string, repoFullName: string, number: number, title: string, state: RepoIssueState, authorLogin: string | null, authorAvatarUrl: string | null, commentCount: number, createdAt: string, updatedAt: string, url: string, labels: Array<{ name: string, color: string | null, description: string | null }> }> } };

export type RepoLabelsQueryVariables = Exact<{
  repoFullName: string;
  refresh?: boolean | null | undefined;
  controllerId?: string | number | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
}>;


export type RepoLabelsQuery = { repoLabels: { source: GitHubTrackerSource, fetchedAt: string, truncated: boolean, items: Array<{ name: string, color: string | null, description: string | null }> } };

export type RepoIssueDetailQueryVariables = Exact<{
  repoFullName: string;
  number: number;
  refresh?: boolean | null | undefined;
  controllerId?: string | number | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
}>;


export type RepoIssueDetailQuery = { repoIssueDetail: { repoFullName: string, source: GitHubTrackerSource, fetchedAt: string, body: string, commentsTruncated: boolean, issue: { id: string, repoFullName: string, number: number, title: string, state: RepoIssueState, authorLogin: string | null, authorAvatarUrl: string | null, commentCount: number, createdAt: string, updatedAt: string, url: string, labels: Array<{ name: string, color: string | null, description: string | null }> }, comments: Array<{ id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, updatedAt: string, url: string | null }> } };

export type RepoPullRequestsQueryVariables = Exact<{
  repoFullName: string;
  state?: RepoListState | null | undefined;
  page?: number | null | undefined;
  perPage?: number | null | undefined;
  refresh?: boolean | null | undefined;
  controllerId?: string | number | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
}>;


export type RepoPullRequestsQuery = { repoPullRequests: { page: number, perPage: number, hasMore: boolean, source: GitHubTrackerSource, fetchedAt: string, items: Array<{ id: string, repoFullName: string, number: number, title: string, state: RepoPullRequestState, draft: boolean, authorLogin: string | null, authorAvatarUrl: string | null, headBranch: string, baseBranch: string, createdAt: string, updatedAt: string, url: string }> } };

export type RepoPullRequestDetailQueryVariables = Exact<{
  repoFullName: string;
  number: number;
  refresh?: boolean | null | undefined;
  controllerId?: string | number | null | undefined;
  workingDirectoryId?: string | number | null | undefined;
}>;


export type RepoPullRequestDetailQuery = { repoPullRequestDetail: { repoFullName: string, source: GitHubTrackerSource, fetchedAt: string, body: string, additions: number, deletions: number, changedFiles: number, commits: number, reviewThreadsTruncated: boolean, checkRunsTruncated: boolean, pullRequest: { id: string, repoFullName: string, number: number, title: string, state: RepoPullRequestState, draft: boolean, authorLogin: string | null, authorAvatarUrl: string | null, headBranch: string, baseBranch: string, createdAt: string, updatedAt: string, url: string }, comments: Array<{ id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, updatedAt: string, url: string | null }>, reviewThreads: Array<{ id: string, path: string, line: number | null, side: string | null, diffHunk: string, body: string, authorLogin: string | null, isResolved: boolean, isOutdated: boolean, url: string | null, comments: Array<{ id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, url: string | null }> }>, checkRuns: Array<{ id: string, name: string, status: RepoCheckStatus, conclusion: RepoCheckConclusion | null, summary: string | null, failureExcerpt: string | null, url: string | null, startedAt: string | null, completedAt: string | null }> } };

export type SessionPullRequestDetailsQueryVariables = Exact<{
  sessionId: string | number;
}>;


export type SessionPullRequestDetailsQuery = { sessionPullRequestDetails: { repoFullName: string, source: GitHubTrackerSource, fetchedAt: string, body: string, additions: number, deletions: number, changedFiles: number, commits: number, reviewThreadsTruncated: boolean, checkRunsTruncated: boolean, pullRequest: { id: string, repoFullName: string, number: number, title: string, state: RepoPullRequestState, draft: boolean, authorLogin: string | null, authorAvatarUrl: string | null, headBranch: string, baseBranch: string, createdAt: string, updatedAt: string, url: string }, comments: Array<{ id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, updatedAt: string, url: string | null }>, reviewThreads: Array<{ id: string, path: string, line: number | null, side: string | null, diffHunk: string, body: string, authorLogin: string | null, isResolved: boolean, isOutdated: boolean, url: string | null, comments: Array<{ id: string, authorLogin: string | null, authorAvatarUrl: string | null, body: string, createdAt: string, url: string | null }> }>, checkRuns: Array<{ id: string, name: string, status: RepoCheckStatus, conclusion: RepoCheckConclusion | null, summary: string | null, failureExcerpt: string | null, url: string | null, startedAt: string | null, completedAt: string | null }> } | null };

export type PrFeedbackTargetSessionsQueryVariables = Exact<{ [key: string]: never; }>;


export type PrFeedbackTargetSessionsQuery = { sessions: Array<{ id: string, title: string | null, status: SessionStatus, controllerId: string | null, controllerName: string | null, workingDirectoryId: string | null, worktreeBranch: string | null, archived: boolean, readOnlyReason: SessionReadOnlyReason | null }> };

export type CreateSessionFromIssueMutationVariables = Exact<{
  input: CreateSessionFromIssueInput;
}>;


export type CreateSessionFromIssueMutation = { createSessionFromIssue: { contextAccepted: boolean | null, code: GitHubTrackerErrorCode | null, error: string | null, session: { id: string, userId: string, controllerId: string | null, controllerName: string | null, acpServerType: string | null, status: SessionStatus, title: string | null, externalSessionId: string | null, cwd: string | null, worktreePath: string | null, worktreeBranch: string | null, workingDirectoryId: string | null, createdAt: string, updatedAt: string, endedAt: string | null }, queuedPrompt: { id: string, sessionId: string, content: string, mode: QueuedPromptMode, status: QueuedPromptStatus, error: string | null, createdAt: string, updatedAt: string, parts: Array<{ type: string, text: string | null, data: string | null, mimeType: string | null, name: string | null, uri: string | null, description: string | null, size: number | null, title: string | null }> } | null } };

export type DispatchPrFeedbackToSessionMutationVariables = Exact<{
  sessionId: string | number;
  input: DispatchPrFeedbackInput;
}>;


export type DispatchPrFeedbackToSessionMutation = { dispatchPrFeedbackToSession: { id: string, sessionId: string, content: string, mode: QueuedPromptMode, status: QueuedPromptStatus, error: string | null, createdAt: string, updatedAt: string, parts: Array<{ type: string, text: string | null, data: string | null, mimeType: string | null, name: string | null, uri: string | null, description: string | null, size: number | null, title: string | null }> } };

export type HomeWorkflowInstanceFieldsFragment = { id: string, configuredWorkflowId: string | null, controllerId: string, workingDirectoryId: string, resourceWorkspaceId: string, name: string, currentNodeNames: Array<string>, lastNodeName: string | null, lastNodeStatus: string | null, archived: boolean, unavailableReason: WorkflowInstanceUnavailableReason | null, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, createdAt: string, updatedAt: string, nodes: Array<{ id: string, name: string, type: WorkflowNodeType, status: WorkflowNodeStatus }>, workingDirectory: { id: string, name: string } | null, controller: { id: string, name: string } | null };

export type HomeOverviewQueryVariables = Exact<{ [key: string]: never; }>;


export type HomeOverviewQuery = { homeOverview: { sessionTotalCount: number, needsYouCount: number, unreadTodoCount: number, controllers: Array<{ id: string, name: string, hostname: string, type: ControllerType, status: ControllerStatus, keyId: string, version: string, lastHeartbeatAt: string | null, ptyAvailable: boolean, createdAt: string, updatedAt: string, ptyFeatures: { tuiAttach: boolean, ptyCliHook: boolean }, resourceScopeCapabilities: { supported: boolean, cgroupV2: boolean, dockerProxy: boolean, platform: string | null } | null, defaultMcp: { useAllEnabled: boolean, serverIds: Array<string>, customMcpServerIds: Array<string> }, gateways: { total: number, limit: number, gateways: Array<{ id: string, controllerId: string, name: string, port: number, status: string, createdAt: string, endpoint: string }> }, cloudHost: { id: string, name: string, status: CloudHostStatus, harnessTypes: Array<HarnessType>, harnessKeys: Array<string>, defaultSessionId: string | null, activeSessionCount: number, failureReason: string | null, deletedAt: string | null, defaultWorkingDirectory: string, hasDefaultWorkingDirectory: boolean, workloadInstalling: string | null, githubAccountId: string | null, workingDirectoryId: string | null, storageRestoring: boolean, containerKey: string, containerDisplayName: string, storage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, hourlyCredits: number } | null, spec: { id: string, name: string, cpu: number, memoryGi: number, ephemeralStorageGi: number, unlimited: boolean, isPreset: boolean, hourlyCredits: number } | null, agentGearVersion: { currentVersion: string | null, latestVersion: string | null, upgradeAvailable: boolean, autoUpdateIntervalMinutes: number } } | null }>, sessions: Array<{ id: string, userId: string, controllerId: string | null, controllerName: string | null, acpServerType: string | null, runtimeKind: SessionRuntimeKind, botId: string | null, protocolMode: HarnessProtocolMode, terminalTakeoverActive: boolean, tuiAttachAvailable: boolean, cliAttentionActive: boolean, cliAttentionMessage: string | null, status: SessionStatus, title: string | null, workingDirectoryId: string | null, externalSessionId: string | null, cwd: string | null, worktreePath: string | null, worktreeBranch: string | null, workflowInstanceId: string | null, workflowNodeId: string | null, archived: boolean, createdAt: string, updatedAt: string, endedAt: string | null }>, workingDirectories: Array<{ id: string, userId: string, controllerId: string, name: string, path: string, isEnabled: boolean, isGitRepo: boolean | null, defaultBranch: string | null, createdAt: string, updatedAt: string, worktrees: Array<{ path: string, branch: string | null, sessionCount: number, sessions: Array<{ id: string, title: string | null, status: SessionStatus, worktreePath: string | null, protocolMode: HarnessProtocolMode, cliAttentionActive: boolean, cliAttentionMessage: string | null }> }> }>, workflowInstances: Array<{ id: string, configuredWorkflowId: string | null, controllerId: string, workingDirectoryId: string, resourceWorkspaceId: string, name: string, currentNodeNames: Array<string>, lastNodeName: string | null, lastNodeStatus: string | null, archived: boolean, unavailableReason: WorkflowInstanceUnavailableReason | null, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, createdAt: string, updatedAt: string, nodes: Array<{ id: string, name: string, type: WorkflowNodeType, status: WorkflowNodeStatus }>, workingDirectory: { id: string, name: string } | null, controller: { id: string, name: string } | null }>, todos: Array<{ id: string, type: TodoType, priority: TodoPriority, title: string, description: string | null, isRead: boolean, resolution: ElicitationResolution | null, resolvedAt: string | null, expiresAt: string | null, createdAt: string, data: { requestId: string, sessionId: string, toolCallId: string, toolCall: { toolCallId: string, title: string | null, kind: string | null, rawInput: unknown, locations: unknown } | null, options: Array<{ optionId: string, name: string, kind: PermissionOptionKind }> } | null, elicitationData: { requestId: string, sessionId: string, toolCallId: string | null, mode: ElicitationMode, message: string, requestedSchema: unknown, elicitationId: string | null, url: string | null } | null, harnessLoginData: { requestId: string, controllerId: string, serverType: string, trigger: string, url: string, userCode: string, expiresAt: string } | null, cliAttentionData: { sessionId: string, attentionSeq: number, message: string } | null }>, sessionReviews: Array<{ id: string, sessionId: string, sessionTitle: string | null, files: Array<string>, status: SessionReviewStatus, fileReviews: unknown, comment: string | null, cancelReason: string | null, createdAt: string, resolvedAt: string | null }>, configuredWorkflows: Array<{ id: string, name: string, controllerId: string, preferredIsolationMode: WorkflowIsolationPreference, sourceTemplateId: string | null, sourceTemplateVersion: number | null, sourceKind: ConfiguredWorkflowSourceKind, sourceRepoPath: string | null, sourceWorkingDirectoryId: string | null, createdBy: ResourceCreatedBy, resourceWorkspaceId: string, createdAt: string, updatedAt: string, nodes: Array<{ nodeKey: string, type: WorkflowNodeType, name: string, description: string | null, stage: string, prompts: Array<string> | null, artifactTitles: Array<string> | null, dependsOn: Array<string>, requiresWorktree: boolean, linkUpstreamPullRequest: boolean, reworkSessionBehavior: WorkflowNodeSessionBehavior | null, reworkCompactOriginalContext: boolean | null, resumeSessionBehavior: WorkflowNodeSessionBehavior | null, resumeCompactOriginalContext: boolean | null, sortOrder: number | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null, initNewWorktree: boolean } | null }> }>, workflowTemplates: Array<{ id: string, name: string, description: string | null, version: number, isBuiltin: boolean, createdBy: ResourceCreatedBy, resourceWorkspaceId: string | null, createdAt: string, updatedAt: string, nodes: Array<{ nodeKey: string, type: WorkflowNodeType, name: string, description: string | null, stage: string, prompts: Array<string> | null, artifactTitles: Array<string> | null, dependsOn: Array<string>, requiresWorktree: boolean, linkUpstreamPullRequest: boolean, reworkSessionBehavior: WorkflowNodeSessionBehavior | null, reworkCompactOriginalContext: boolean | null, resumeSessionBehavior: WorkflowNodeSessionBehavior | null, resumeCompactOriginalContext: boolean | null, sortOrder: number | null }> }>, workspaceContext: { myWorkspaces: Array<{ id: string, name: string, type: WorkspaceType, memberCount: number, myRole: TenantRole, readOnly: boolean, createdAt: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } }>, myTenants: Array<{ role: TenantRole, tenant: { id: string, name: string, type: TenantType, memberCount: number } }> } } };

export type QuickJumpSearchQueryVariables = Exact<{
  query: string;
  limit?: number | null | undefined;
}>;


export type QuickJumpSearchQuery = { quickJumpSearch: { truncated: boolean, partial: boolean, items: Array<{ id: string, kind: QuickJumpKind, title: string, subtitle: string | null, route: string, workspaceId: string | null, updatedAt: string | null }> } };

export type NeedsYouItemFieldsFragment = { key: string, kind: NeedsYouKind, sourceId: string, title: string, subtitle: string | null, route: string, createdAt: string, expiresAt: string | null, sessionId: string | null, permission: { requestId: string, toolCall: { toolCallId: string, title: string | null, kind: string | null, rawInput: unknown, locations: unknown } | null, options: Array<{ optionId: string, name: string, kind: PermissionOptionKind }> } | null, elicitation: { requestId: string, mode: string | null, message: string | null, requestedSchema: unknown, url: string | null } | null, review: { reviewId: string, files: Array<string>, summary: string | null } | null, workflowHumanNode: { instanceId: string, nodeId: string, instanceName: string, nodeName: string, nodeDescription: string | null, nodeStatus: WorkflowNodeStatus, canReject: boolean, unavailableReason: WorkflowInstanceUnavailableReason | null } | null, workgroupStalled: { workgroupId: string, workgroupName: string, memberId: string, memberSlug: string, memberSubject: string | null, statusSubject: string | null, statusDescription: string | null, lastSessionActivityAt: string | null, idleActionAt: string | null } | null };

export type NeedsYouInboxQueryVariables = Exact<{
  limit?: number | null | undefined;
}>;


export type NeedsYouInboxQuery = { needsYouInbox: { totalCount: number, truncated: boolean, partial: boolean, items: Array<{ key: string, kind: NeedsYouKind, sourceId: string, title: string, subtitle: string | null, route: string, createdAt: string, expiresAt: string | null, sessionId: string | null, permission: { requestId: string, toolCall: { toolCallId: string, title: string | null, kind: string | null, rawInput: unknown, locations: unknown } | null, options: Array<{ optionId: string, name: string, kind: PermissionOptionKind }> } | null, elicitation: { requestId: string, mode: string | null, message: string | null, requestedSchema: unknown, url: string | null } | null, review: { reviewId: string, files: Array<string>, summary: string | null } | null, workflowHumanNode: { instanceId: string, nodeId: string, instanceName: string, nodeName: string, nodeDescription: string | null, nodeStatus: WorkflowNodeStatus, canReject: boolean, unavailableReason: WorkflowInstanceUnavailableReason | null } | null, workgroupStalled: { workgroupId: string, workgroupName: string, memberId: string, memberSlug: string, memberSubject: string | null, statusSubject: string | null, statusDescription: string | null, lastSessionActivityAt: string | null, idleActionAt: string | null } | null }> } };

export type ImCallbackEndpointFieldsFragment = { purpose: string, url: string };

export type ImAppConnectionFieldsFragment = { id: string, platform: ImPlatform, name: string, mode: ImConnectionMode, enabled: boolean, publicConfig: unknown, configuredCredentials: Array<string>, status: ImConnectionStatus, lastEventAt: string | null, lastErrorCode: string | null, healthUpdatedAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, callbackEndpoints: Array<{ purpose: string, url: string }> };

export type ImBindableAppFieldsFragment = { appConnectionId: string, platform: ImPlatform, name: string, mode: ImConnectionMode, bindMethods: Array<ImBindingMethod> };

export type ImUserBindingFieldsFragment = { id: string, platform: ImPlatform, appConnectionId: string, appName: string, externalUserId: string, displayName: string | null, bindMethod: ImBindingMethod, status: ImUserBindingStatus, credentialSet: boolean, boundAt: string, lastUsedAt: string | null, revokedAt: string | null };

export type ImLinkCodePayloadFieldsFragment = { code: string, expiresAt: string, instruction: string, platform: ImPlatform, appConnectionId: string };

export type WechatQrAuthPayloadFieldsFragment = { qrId: string, status: WechatQrAuthStatus, qrContent: string | null, qrImageDataUrl: string | null, expiresAt: string, errorCode: string | null };

export type ImOAuthStartPayloadFieldsFragment = { authorizeUrl: string, expiresAt: string };

export type ImConnectivityTestResultFieldsFragment = { success: boolean, errorCode: string | null, errorMessage: string | null, durationMs: number };

export type ImChannelTestResultFieldsFragment = { success: boolean, errorCode: string | null, errorMessage: string | null, durationMs: number };

export type BotImChannelBindingFieldsFragment = { id: string, botId: string, workspaceId: string, appConnectionId: string, platform: ImPlatform, appName: string, routeType: ImChannelRouteType, channelId: string, channelName: string | null, enabled: boolean, redactSensitiveContent: boolean, lastMessageAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string };

export type GetImAppConnectionsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetImAppConnectionsQuery = { imAppConnections: Array<{ id: string, platform: ImPlatform, name: string, mode: ImConnectionMode, enabled: boolean, publicConfig: unknown, configuredCredentials: Array<string>, status: ImConnectionStatus, lastEventAt: string | null, lastErrorCode: string | null, healthUpdatedAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, callbackEndpoints: Array<{ purpose: string, url: string }> }> };

export type GetImAppConnectionQueryVariables = Exact<{
  id: string | number;
}>;


export type GetImAppConnectionQuery = { imAppConnection: { id: string, platform: ImPlatform, name: string, mode: ImConnectionMode, enabled: boolean, publicConfig: unknown, configuredCredentials: Array<string>, status: ImConnectionStatus, lastEventAt: string | null, lastErrorCode: string | null, healthUpdatedAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, callbackEndpoints: Array<{ purpose: string, url: string }> } | null };

export type GetImBindableAppsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetImBindableAppsQuery = { imBindableApps: Array<{ appConnectionId: string, platform: ImPlatform, name: string, mode: ImConnectionMode, bindMethods: Array<ImBindingMethod> }> };

export type GetImUserBindingsQueryVariables = Exact<{
  platform?: ImPlatform | null | undefined;
}>;


export type GetImUserBindingsQuery = { imUserBindings: Array<{ id: string, platform: ImPlatform, appConnectionId: string, appName: string, externalUserId: string, displayName: string | null, bindMethod: ImBindingMethod, status: ImUserBindingStatus, credentialSet: boolean, boundAt: string, lastUsedAt: string | null, revokedAt: string | null }> };

export type GetBotImChannelBindingsQueryVariables = Exact<{
  botId: string | number;
}>;


export type GetBotImChannelBindingsQuery = { botImChannelBindings: Array<{ id: string, botId: string, workspaceId: string, appConnectionId: string, platform: ImPlatform, appName: string, routeType: ImChannelRouteType, channelId: string, channelName: string | null, enabled: boolean, redactSensitiveContent: boolean, lastMessageAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string }> };

export type GetWechatQrAuthSessionQueryVariables = Exact<{
  qrId: string | number;
}>;


export type GetWechatQrAuthSessionQuery = { wechatQrAuthSession: { qrId: string, status: WechatQrAuthStatus, qrContent: string | null, qrImageDataUrl: string | null, expiresAt: string, errorCode: string | null } };

export type CreateImAppConnectionMutationVariables = Exact<{
  input: CreateImAppConnectionInput;
}>;


export type CreateImAppConnectionMutation = { createImAppConnection: { id: string, platform: ImPlatform, name: string, mode: ImConnectionMode, enabled: boolean, publicConfig: unknown, configuredCredentials: Array<string>, status: ImConnectionStatus, lastEventAt: string | null, lastErrorCode: string | null, healthUpdatedAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, callbackEndpoints: Array<{ purpose: string, url: string }> } };

export type UpdateImAppConnectionMutationVariables = Exact<{
  id: string | number;
  input: UpdateImAppConnectionInput;
}>;


export type UpdateImAppConnectionMutation = { updateImAppConnection: { id: string, platform: ImPlatform, name: string, mode: ImConnectionMode, enabled: boolean, publicConfig: unknown, configuredCredentials: Array<string>, status: ImConnectionStatus, lastEventAt: string | null, lastErrorCode: string | null, healthUpdatedAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string, callbackEndpoints: Array<{ purpose: string, url: string }> } };

export type DeleteImAppConnectionMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteImAppConnectionMutation = { deleteImAppConnection: boolean };

export type TestImAppConnectionMutationVariables = Exact<{
  id: string | number;
  testUserBindingId?: string | number | null | undefined;
}>;


export type TestImAppConnectionMutation = { testImAppConnection: { success: boolean, errorCode: string | null, errorMessage: string | null, durationMs: number } };

export type GenerateImUserLinkCodeMutationVariables = Exact<{
  appConnectionId: string | number;
}>;


export type GenerateImUserLinkCodeMutation = { generateImUserLinkCode: { code: string, expiresAt: string, instruction: string, platform: ImPlatform, appConnectionId: string } };

export type RevokeImUserBindingMutationVariables = Exact<{
  id: string | number;
}>;


export type RevokeImUserBindingMutation = { revokeImUserBinding: boolean };

export type StartWechatQrAuthMutationVariables = Exact<{
  appConnectionId: string | number;
}>;


export type StartWechatQrAuthMutation = { startWechatQrAuth: { qrId: string, status: WechatQrAuthStatus, qrContent: string | null, qrImageDataUrl: string | null, expiresAt: string, errorCode: string | null } };

export type StartImOAuthBindingMutationVariables = Exact<{
  appConnectionId: string | number;
}>;


export type StartImOAuthBindingMutation = { startImOAuthBinding: { authorizeUrl: string, expiresAt: string } };

export type CreateBotImChannelBindingMutationVariables = Exact<{
  botId: string | number;
  input: CreateBotImChannelBindingInput;
}>;


export type CreateBotImChannelBindingMutation = { createBotImChannelBinding: { id: string, botId: string, workspaceId: string, appConnectionId: string, platform: ImPlatform, appName: string, routeType: ImChannelRouteType, channelId: string, channelName: string | null, enabled: boolean, redactSensitiveContent: boolean, lastMessageAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string } };

export type UpdateBotImChannelBindingMutationVariables = Exact<{
  id: string | number;
  input: UpdateBotImChannelBindingInput;
}>;


export type UpdateBotImChannelBindingMutation = { updateBotImChannelBinding: { id: string, botId: string, workspaceId: string, appConnectionId: string, platform: ImPlatform, appName: string, routeType: ImChannelRouteType, channelId: string, channelName: string | null, enabled: boolean, redactSensitiveContent: boolean, lastMessageAt: string | null, createdByUserId: string, createdAt: string, updatedAt: string } };

export type DeleteBotImChannelBindingMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteBotImChannelBindingMutation = { deleteBotImChannelBinding: boolean };

export type TestBotImChannelBindingMutationVariables = Exact<{
  id: string | number;
}>;


export type TestBotImChannelBindingMutation = { testBotImChannelBinding: { success: boolean, errorCode: string | null, errorMessage: string | null, durationMs: number } };

export type KnowledgeBaseAccessFieldsFragment = { canRead: boolean, canCreate: boolean, canUpdate: boolean, canDelete: boolean, canManage: boolean };

export type KnowledgeBaseFieldsFragment = { id: string, name: string, permissionMode: KnowledgeBasePermissionMode, global: boolean, createdAt: string, updatedAt: string, myAccess: { canRead: boolean, canCreate: boolean, canUpdate: boolean, canDelete: boolean, canManage: boolean } };

export type KnowledgeBaseDocumentMetaFieldsFragment = { path: string, title: string, tags: Array<string>, description: string, updatedAt: string };

export type KnowledgeBaseDocumentFieldsFragment = { path: string, title: string, tags: Array<string>, description: string, content: string, createdByName: string, updatedByName: string, createdAt: string, updatedAt: string };

export type KnowledgeBaseEventFieldsFragment = { id: string, path: string, op: KnowledgeBaseEventOp, fromPath: string | null, title: string, tags: Array<string>, description: string, content: string, actorName: string, createdAt: string };

export type GetKnowledgeBasesQueryVariables = Exact<{ [key: string]: never; }>;


export type GetKnowledgeBasesQuery = { knowledgeBases: Array<{ id: string, name: string, permissionMode: KnowledgeBasePermissionMode, global: boolean, createdAt: string, updatedAt: string, myAccess: { canRead: boolean, canCreate: boolean, canUpdate: boolean, canDelete: boolean, canManage: boolean } }> };

export type GetKnowledgeBaseTreeQueryVariables = Exact<{ [key: string]: never; }>;


export type GetKnowledgeBaseTreeQuery = { knowledgeBaseTree: Array<{ knowledgeBase: { id: string, name: string, permissionMode: KnowledgeBasePermissionMode, global: boolean, createdAt: string, updatedAt: string, myAccess: { canRead: boolean, canCreate: boolean, canUpdate: boolean, canDelete: boolean, canManage: boolean } }, documents: Array<{ path: string, title: string, tags: Array<string>, description: string, updatedAt: string }> }> };

export type GetKnowledgeBaseDocumentQueryVariables = Exact<{
  knowledgeBaseId: string | number;
  path: string;
}>;


export type GetKnowledgeBaseDocumentQuery = { knowledgeBaseDocument: { path: string, title: string, tags: Array<string>, description: string, content: string, createdByName: string, updatedByName: string, createdAt: string, updatedAt: string } | null };

export type GetKnowledgeBaseEventsQueryVariables = Exact<{
  knowledgeBaseId: string | number;
  path?: string | null | undefined;
  limit?: number | null | undefined;
  before?: string | null | undefined;
}>;


export type GetKnowledgeBaseEventsQuery = { knowledgeBaseEvents: Array<{ id: string, path: string, op: KnowledgeBaseEventOp, fromPath: string | null, title: string, tags: Array<string>, description: string, content: string, actorName: string, createdAt: string }> };

export type CreateKnowledgeBaseMutationVariables = Exact<{
  name: string;
}>;


export type CreateKnowledgeBaseMutation = { createKnowledgeBase: { id: string, name: string, permissionMode: KnowledgeBasePermissionMode, global: boolean, createdAt: string, updatedAt: string, myAccess: { canRead: boolean, canCreate: boolean, canUpdate: boolean, canDelete: boolean, canManage: boolean } } };

export type RenameKnowledgeBaseMutationVariables = Exact<{
  id: string | number;
  name: string;
}>;


export type RenameKnowledgeBaseMutation = { renameKnowledgeBase: { id: string, name: string, permissionMode: KnowledgeBasePermissionMode, global: boolean, createdAt: string, updatedAt: string, myAccess: { canRead: boolean, canCreate: boolean, canUpdate: boolean, canDelete: boolean, canManage: boolean } } };

export type UpdateKnowledgeBasePermissionMutationVariables = Exact<{
  id: string | number;
  permissionMode: KnowledgeBasePermissionMode;
}>;


export type UpdateKnowledgeBasePermissionMutation = { updateKnowledgeBasePermission: { id: string, name: string, permissionMode: KnowledgeBasePermissionMode, global: boolean, createdAt: string, updatedAt: string, myAccess: { canRead: boolean, canCreate: boolean, canUpdate: boolean, canDelete: boolean, canManage: boolean } } };

export type DeleteKnowledgeBaseMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteKnowledgeBaseMutation = { deleteKnowledgeBase: boolean };

export type CreateKnowledgeBaseDocumentMutationVariables = Exact<{
  knowledgeBaseId: string | number;
  path: string;
  input: KnowledgeBaseDocumentInput;
}>;


export type CreateKnowledgeBaseDocumentMutation = { createKnowledgeBaseDocument: { path: string, title: string, tags: Array<string>, description: string, content: string, createdByName: string, updatedByName: string, createdAt: string, updatedAt: string } };

export type UpdateKnowledgeBaseDocumentMutationVariables = Exact<{
  knowledgeBaseId: string | number;
  path: string;
  input: KnowledgeBaseDocumentInput;
  newPath?: string | null | undefined;
}>;


export type UpdateKnowledgeBaseDocumentMutation = { updateKnowledgeBaseDocument: { path: string, title: string, tags: Array<string>, description: string, content: string, createdByName: string, updatedByName: string, createdAt: string, updatedAt: string } };

export type DeleteKnowledgeBaseDocumentMutationVariables = Exact<{
  knowledgeBaseId: string | number;
  path: string;
}>;


export type DeleteKnowledgeBaseDocumentMutation = { deleteKnowledgeBaseDocument: boolean };

export type GetRepoKnowledgeBaseHostsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetRepoKnowledgeBaseHostsQuery = { repoKnowledgeBaseHosts: Array<{ controllerId: string, controllerName: string, controllerType: ControllerType, cloudHostId: string, cloudHostName: string, workingDirectoryId: string, workingDirectoryName: string, scanSupported: boolean }> };

export type GetRepoKnowledgeBasesQueryVariables = Exact<{
  workingDirectoryId: string | number;
  refresh?: boolean | null | undefined;
}>;


export type GetRepoKnowledgeBasesQuery = { repoKnowledgeBases: Array<{ id: string, name: string, description: string, source: RepoKnowledgeBaseSource, folder: string, workingDirectoryId: string, controllerId: string, controllerName: string, cloudHostId: string, cloudHostName: string, valid: boolean, errors: Array<string>, documentCount: number, truncated: boolean }> };

export type GetRepoKnowledgeBaseChildrenQueryVariables = Exact<{
  id: string | number;
  path?: string | null | undefined;
}>;


export type GetRepoKnowledgeBaseChildrenQuery = { repoKnowledgeBaseDocumentChildren: Array<{ kind: RepoKnowledgeBaseNodeKind, name: string, path: string, error: string | null }> };

export type GetRepoKnowledgeBaseDocumentQueryVariables = Exact<{
  id: string | number;
  path: string;
}>;


export type GetRepoKnowledgeBaseDocumentQuery = { repoKnowledgeBaseDocument: { path: string, title: string, content: string } | null };

export type CreateProviderMutationVariables = Exact<{
  input: ProviderInput;
}>;


export type CreateProviderMutation = { createProvider: { id: string, name: string, type: ProviderType, endpoint: string, credentialType: CredentialType, credentialValue: string, isEnabled: boolean, createdAt: string, updatedAt: string, models: Array<{ id: string, name: string, isEnabled: boolean, sortOrder: number }> } };

export type UpdateProviderMutationVariables = Exact<{
  id: string | number;
  input: ProviderInput;
}>;


export type UpdateProviderMutation = { updateProvider: { id: string, name: string, type: ProviderType, endpoint: string, credentialType: CredentialType, credentialValue: string, isEnabled: boolean, createdAt: string, updatedAt: string, models: Array<{ id: string, name: string, isEnabled: boolean, sortOrder: number }> } };

export type DeleteProviderMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteProviderMutation = { deleteProvider: boolean };

export type ToggleProviderMutationVariables = Exact<{
  id: string | number;
}>;


export type ToggleProviderMutation = { toggleProvider: { id: string, isEnabled: boolean, models: Array<{ id: string, isEnabled: boolean }> } };

export type BatchEnableProvidersMutationVariables = Exact<{
  ids: Array<string | number> | string | number;
}>;


export type BatchEnableProvidersMutation = { batchEnableProviders: { successCount: number } };

export type BatchDisableProvidersMutationVariables = Exact<{
  ids: Array<string | number> | string | number;
}>;


export type BatchDisableProvidersMutation = { batchDisableProviders: { successCount: number } };

export type BatchDeleteProvidersMutationVariables = Exact<{
  ids: Array<string | number> | string | number;
}>;


export type BatchDeleteProvidersMutation = { batchDeleteProviders: { successCount: number } };

export type CreateCustomModelMutationVariables = Exact<{
  input: CustomModelInput;
}>;


export type CreateCustomModelMutation = { createCustomModel: { id: string, providerId: string | null, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, contextLength: number | null } };

export type UpdateModelContextLengthMutationVariables = Exact<{
  modelId: string | number;
  contextLength?: number | null | undefined;
}>;


export type UpdateModelContextLengthMutation = { updateModelContextLength: { id: string, contextLength: number | null } };

export type DeleteCustomModelMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteCustomModelMutation = { deleteCustomModel: { id: string } };

export type ToggleModelMutationVariables = Exact<{
  id: string | number;
}>;


export type ToggleModelMutation = { toggleModel: { id: string, isEnabled: boolean } };

export type UpdateModelSortOrderMutationVariables = Exact<{
  ids: Array<string | number> | string | number;
}>;


export type UpdateModelSortOrderMutation = { updateModelSortOrder: Array<{ id: string, sortOrder: number }> };

export type CreateSessionMutationVariables = Exact<{
  input: CreateSessionInput;
}>;


export type CreateSessionMutation = { createSession: { session: { id: string, userId: string, controllerId: string | null, controllerName: string | null, acpServerType: string | null, status: SessionStatus, protocolMode: HarnessProtocolMode, terminalTakeoverActive: boolean, tuiAttachAvailable: boolean, cliAttentionActive: boolean, cliAttentionMessage: string | null, externalSessionId: string | null, cwd: string | null, archived: boolean, createdAt: string, updatedAt: string, endedAt: string | null } } };

export type ForkSessionMutationVariables = Exact<{
  input: ForkSessionInput;
}>;


export type ForkSessionMutation = { forkSession: { session: { id: string, title: string | null, status: SessionStatus, controllerId: string | null, acpServerType: string | null, forkedFromSessionId: string | null } } };

export type HandoffSessionMutationVariables = Exact<{
  input: HandoffSessionInput;
}>;


export type HandoffSessionMutation = { handoffSession: { session: { id: string, title: string | null, status: SessionStatus, controllerId: string | null, acpServerType: string | null, cwd: string | null, worktreePath: string | null, handedOffFromSessionId: string | null } } };

export type UpdateSessionTitleMutationVariables = Exact<{
  input: UpdateSessionTitleInput;
}>;


export type UpdateSessionTitleMutation = { updateSessionTitle: { syncedToAgent: boolean, session: { id: string, title: string | null } } };

export type CreateWorkingDirectoryMutationVariables = Exact<{
  input: CreateWorkingDirectoryInput;
}>;


export type CreateWorkingDirectoryMutation = { createWorkingDirectory: { id: string, userId: string, controllerId: string, name: string, path: string, isEnabled: boolean, createdAt: string, updatedAt: string } };

export type DeleteWorkingDirectoryMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteWorkingDirectoryMutation = { deleteWorkingDirectory: boolean };

export type ClearWorkingDirectoriesMutationVariables = Exact<{
  controllerId: string | number;
}>;


export type ClearWorkingDirectoriesMutation = { clearWorkingDirectories: boolean };

export type ToggleWorkingDirectoryMutationVariables = Exact<{
  id: string | number;
}>;


export type ToggleWorkingDirectoryMutation = { toggleWorkingDirectory: { id: string, isEnabled: boolean } };

export type CloseSessionMutationVariables = Exact<{
  id: string | number;
}>;


export type CloseSessionMutation = { closeSession: boolean };

export type DeleteSessionMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteSessionMutation = { deleteSession: boolean };

export type ArchiveSessionMutationVariables = Exact<{
  id: string | number;
  archived: boolean;
}>;


export type ArchiveSessionMutation = { archiveSession: boolean };

export type AuthenticateAcpSessionMutationVariables = Exact<{
  sessionId: string | number;
  methodId: string;
  input?: unknown;
}>;


export type AuthenticateAcpSessionMutation = { authenticateAcpSession: { success: boolean, authRequired: boolean | null, error: string | null } };

export type LogoutAcpSessionMutationVariables = Exact<{
  sessionId: string | number;
}>;


export type LogoutAcpSessionMutation = { logoutAcpSession: boolean };

export type WorkingDirectoryArchiveImpactMutationVariables = Exact<{
  id: string | number;
}>;


export type WorkingDirectoryArchiveImpactMutation = { workingDirectoryArchiveImpact: { sessionCount: number } };

export type DeleteHistorySessionMutationVariables = Exact<{
  sessionId: string | number;
  syncAgent?: boolean | null | undefined;
}>;


export type DeleteHistorySessionMutation = { deleteHistorySession: { success: boolean, syncedToAgent: boolean, error: string | null } };

export type SendSessionMessageMutationVariables = Exact<{
  sessionId: string | number;
  content: string;
  type?: AcpMessageType | null | undefined;
  parts?: Array<PromptPartInput> | PromptPartInput | null | undefined;
  attachments?: Array<MessageAttachmentInput> | MessageAttachmentInput | null | undefined;
}>;


export type SendSessionMessageMutation = { sendSessionMessage: { id: string, sessionId: string, direction: AcpMessageDirection, type: AcpMessageType, content: unknown, metadata: string | null, createdAt: string } };

export type CreateSessionPtyTokenMutationVariables = Exact<{
  sessionId: string | number;
}>;


export type CreateSessionPtyTokenMutation = { createSessionPtyToken: { token: string, endpoint: string, ptyId: string, sessionId: string, controllerId: string, cwd: string, expiresAt: string, launchMode: SessionPtyLaunchMode, attach: boolean } };

export type BeginSessionTerminalTakeoverMutationVariables = Exact<{
  sessionId: string | number;
}>;


export type BeginSessionTerminalTakeoverMutation = { beginSessionTerminalTakeover: { session: { id: string, protocolMode: HarnessProtocolMode, terminalTakeoverActive: boolean, tuiAttachAvailable: boolean, cliAttentionActive: boolean, cliAttentionMessage: string | null, status: SessionStatus }, ptyToken: { token: string, endpoint: string, ptyId: string, sessionId: string, controllerId: string, cwd: string, expiresAt: string, launchMode: SessionPtyLaunchMode, attach: boolean } } };

export type EndSessionTerminalTakeoverMutationVariables = Exact<{
  sessionId: string | number;
}>;


export type EndSessionTerminalTakeoverMutation = { endSessionTerminalTakeover: { success: boolean, resumed: boolean, error: string | null, session: { id: string, protocolMode: HarnessProtocolMode, terminalTakeoverActive: boolean, tuiAttachAvailable: boolean, cliAttentionActive: boolean, cliAttentionMessage: string | null, status: SessionStatus } | null } };

export type CancelGenerationMutationVariables = Exact<{
  sessionId: string | number;
}>;


export type CancelGenerationMutation = { cancelGeneration: boolean };

export type EnqueueSessionPromptMutationVariables = Exact<{
  sessionId: string | number;
  content: string;
  parts?: Array<PromptPartInput> | PromptPartInput | null | undefined;
}>;


export type EnqueueSessionPromptMutation = { enqueueSessionPrompt: { id: string, sessionId: string, content: string, mode: QueuedPromptMode, status: QueuedPromptStatus, error: string | null, createdAt: string, updatedAt: string, parts: Array<{ type: string, text: string | null, data: string | null, mimeType: string | null, name: string | null, uri: string | null, description: string | null, size: number | null, title: string | null }> } };

export type UpdateQueuedPromptMutationVariables = Exact<{
  sessionId: string | number;
  queuedPromptId: string | number;
  content: string;
  parts?: Array<PromptPartInput> | PromptPartInput | null | undefined;
}>;


export type UpdateQueuedPromptMutation = { updateQueuedPrompt: { id: string, sessionId: string, content: string, mode: QueuedPromptMode, status: QueuedPromptStatus, error: string | null, createdAt: string, updatedAt: string, parts: Array<{ type: string, text: string | null, data: string | null, mimeType: string | null, name: string | null, uri: string | null, description: string | null, size: number | null, title: string | null }> } };

export type RemoveQueuedPromptMutationVariables = Exact<{
  sessionId: string | number;
  queuedPromptId: string | number;
}>;


export type RemoveQueuedPromptMutation = { removeQueuedPrompt: boolean };

export type SteerSessionMutationVariables = Exact<{
  sessionId: string | number;
  content?: string | null | undefined;
  parts?: Array<PromptPartInput> | PromptPartInput | null | undefined;
  queuedPromptId?: string | number | null | undefined;
}>;


export type SteerSessionMutation = { steerSession: { id: string, sessionId: string, content: string, mode: QueuedPromptMode, status: QueuedPromptStatus, error: string | null, createdAt: string, updatedAt: string, parts: Array<{ type: string, text: string | null, data: string | null, mimeType: string | null, name: string | null, uri: string | null, description: string | null, size: number | null, title: string | null }> } };

export type DispatchQueuedPromptMutationVariables = Exact<{
  sessionId: string | number;
}>;


export type DispatchQueuedPromptMutation = { dispatchQueuedPrompt: { id: string, sessionId: string, content: string, mode: QueuedPromptMode, status: QueuedPromptStatus, error: string | null, createdAt: string, updatedAt: string, parts: Array<{ type: string, text: string | null, data: string | null, mimeType: string | null, name: string | null, uri: string | null, description: string | null, size: number | null, title: string | null }> } | null };

export type CancelSessionTerminalMutationVariables = Exact<{
  sessionId: string | number;
  terminalId: string;
}>;


export type CancelSessionTerminalMutation = { cancelSessionTerminal: { success: boolean, errorCode: SessionTerminalCancelErrorCode | null, message: string | null, terminal: { id: string, sessionId: string, terminalId: string, toolCallId: string | null, command: string | null, cwd: string | null, cols: number | null, rows: number | null, status: SessionTerminalStatus, exitCode: number | null, signal: string | null, cancelState: SessionTerminalCancelState, cancelable: boolean, output: string, outputTruncated: boolean, outputBytes: number, seq: number, createdAt: string, updatedAt: string } | null } };

export type ResumeSessionMutationVariables = Exact<{
  id: string | number;
}>;


export type ResumeSessionMutation = { resumeSession: { success: boolean, status: SessionStatus, error: string | null } };

export type SetSessionModeMutationVariables = Exact<{
  sessionId: string | number;
  modeId: string;
}>;


export type SetSessionModeMutation = { setSessionMode: boolean };

export type SetSessionModelMutationVariables = Exact<{
  sessionId: string | number;
  modelId: string;
}>;


export type SetSessionModelMutation = { setSessionModel: boolean };

export type SetSessionConfigOptionMutationVariables = Exact<{
  sessionId: string | number;
  configId: string;
  value: string;
}>;


export type SetSessionConfigOptionMutation = { setSessionConfigOption: boolean };

export type ImportHistorySessionsMutationVariables = Exact<{
  controllerId: string | number;
  workingDirectoryId: string | number;
  acpServerType?: string | null | undefined;
  sessionIds: Array<string> | string;
}>;


export type ImportHistorySessionsMutation = { importHistorySessions: Array<{ sessionId: string, acpSessionId: string, title: string | null, success: boolean, error: string | null, messageCount: number | null }> };

export type RefreshAcpCapabilitiesMutationVariables = Exact<{
  controllerId: string | number;
}>;


export type RefreshAcpCapabilitiesMutation = { refreshAcpCapabilities: Array<{ type: string, available: boolean, version: string | null, checkedAt: string | null }> };

export type InitGitRepoMutationVariables = Exact<{
  controllerId: string | number;
  workingDirectoryId: string | number;
}>;


export type InitGitRepoMutation = { initGitRepo: boolean };

export type SetWorkingDirectoryDefaultBranchMutationVariables = Exact<{
  id: string | number;
  defaultBranch: string;
}>;


export type SetWorkingDirectoryDefaultBranchMutation = { setWorkingDirectoryDefaultBranch: { id: string, defaultBranch: string | null } };

export type SetControllerWorktreeDirMutationVariables = Exact<{
  controllerId: string | number;
  worktreeDir: string;
}>;


export type SetControllerWorktreeDirMutation = { setControllerWorktreeDir: { id: string, worktreeDir: string | null } };

export type CreateFolderMutationVariables = Exact<{
  controllerId: string | number;
  parentPath: string;
  folderName: string;
}>;


export type CreateFolderMutation = { createFolder: { name: string, path: string } };

export type CreateGatewayMutationVariables = Exact<{
  controllerId: string | number;
  name: string;
  port: number;
}>;


export type CreateGatewayMutation = { createGateway: { id: string, controllerId: string, name: string, port: number, status: string, createdAt: string, endpoint: string } };

export type CreateGatewayPreviewTokenMutationVariables = Exact<{
  sessionId?: string | number | null | undefined;
  controllerId: string | number;
  gatewayName: string;
}>;


export type CreateGatewayPreviewTokenMutation = { createGatewayPreviewToken: { token: string, previewNonce: string, basePath: string, endpoint: string, expiresAt: string } };

export type DeleteGatewayMutationVariables = Exact<{
  controllerId: string | number;
  name: string;
}>;


export type DeleteGatewayMutation = { deleteGateway: boolean };

export type RespondPermissionMutationVariables = Exact<{
  requestId: string;
  outcome: string;
  optionId?: string | null | undefined;
}>;


export type RespondPermissionMutation = { respondPermission: boolean };

export type RespondElicitationMutationVariables = Exact<{
  requestId: string;
  action: ElicitationAction;
  values?: unknown;
}>;


export type RespondElicitationMutation = { respondElicitation: boolean };

export type RespondHarnessLoginMutationVariables = Exact<{
  requestId: string;
  action: HarnessLoginAction;
}>;


export type RespondHarnessLoginMutation = { respondHarnessLogin: boolean };

export type MarkTodoReadMutationVariables = Exact<{
  todoId: string | number;
}>;


export type MarkTodoReadMutation = { markTodoRead: boolean };

export type MarkAllTodoReadMutationVariables = Exact<{ [key: string]: never; }>;


export type MarkAllTodoReadMutation = { markAllTodoRead: boolean };

export type UpdatePermissionTimeoutMutationVariables = Exact<{
  sessionId?: string | number | null | undefined;
  timeoutAction: PermissionTimeoutAction;
}>;


export type UpdatePermissionTimeoutMutation = { updatePermissionTimeout: boolean };

export type UnbindGitHubAccountMutationVariables = Exact<{
  accountId: string | number;
}>;


export type UnbindGitHubAccountMutation = { unbindGitHubAccount: boolean };

export type UpdateCommitSettingsMutationVariables = Exact<{
  input: CommitSettingsInput;
}>;


export type UpdateCommitSettingsMutation = { updateCommitSettings: { committerType: CommitterType, customName: string | null, customEmail: string | null, commitWithBot: boolean } };

export type RefreshGitHubInstallationsMutationVariables = Exact<{
  accountId: string | number;
}>;


export type RefreshGitHubInstallationsMutation = { refreshGitHubInstallations: { id: string, installations: Array<{ id: string, repos: Array<{ id: string, repoName: string, fullName: string, permissions: { read: boolean, write: boolean } }> | null }> | null } };

export type UpdateGlobalPermissionTimeoutMutationVariables = Exact<{
  timeoutAction: GlobalPermissionTimeoutAction;
}>;


export type UpdateGlobalPermissionTimeoutMutation = { updateGlobalPermissionTimeout: boolean };

export type DeleteWorktreeMutationVariables = Exact<{
  controllerId: string | number;
  workingDirectoryId: string | number;
  worktreePath: string;
}>;


export type DeleteWorktreeMutation = { deleteWorktree: { success: boolean, closedSessionIds: Array<string>, error: string | null, failures: Array<{ sessionId: string, error: string }> } };

export type SetMcpServerEnabledMutationVariables = Exact<{
  id: string | number;
  enabled: boolean;
}>;


export type SetMcpServerEnabledMutation = { setMcpServerEnabled: { id: string, name: string, enabled: boolean, status: McpServerStatus } };

export type CreateCloudHostMutationVariables = Exact<{
  input: CreateCloudHostInput;
}>;


export type CreateCloudHostMutation = { createCloudHost: { id: string, name: string, controllerId: string, status: CloudHostStatus, containerKey: string, containerDisplayName: string, harnessTypes: Array<HarnessType>, defaultSessionId: string | null, activeSessionCount: number, failureReason: string | null, deletedAt: string | null, hasDefaultWorkingDirectory: boolean } };

export type StopCloudHostMutationVariables = Exact<{
  id: string | number;
  force?: boolean | null | undefined;
  archiveStorage?: boolean | null | undefined;
}>;


export type StopCloudHostMutation = { stopCloudHost: { id: string, name: string, controllerId: string, status: CloudHostStatus, harnessTypes: Array<HarnessType>, defaultSessionId: string | null, activeSessionCount: number, failureReason: string | null, deletedAt: string | null } };

export type DeleteCloudHostMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteCloudHostMutation = { deleteCloudHost: boolean };

export type UpgradeCloudHostAgentGearMutationVariables = Exact<{
  controllerId: string | number;
}>;


export type UpgradeCloudHostAgentGearMutation = { upgradeCloudHostAgentGear: { accepted: boolean } };

export type InstallCloudHostWorkloadMutationVariables = Exact<{
  input: InstallCloudHostWorkloadInput;
}>;


export type InstallCloudHostWorkloadMutation = { installCloudHostWorkload: { id: string, kind: CloudHostSetupKind, status: CloudHostSetupStatus, sessionId: string | null, error: string | null, createdAt: string, updatedAt: string, steps: Array<{ key: string, status: CloudHostSetupStepStatus, detail: string | null }> } };

export type SetupCloudHostGithubProjectMutationVariables = Exact<{
  input: SetupCloudHostGithubProjectInput;
}>;


export type SetupCloudHostGithubProjectMutation = { setupCloudHostGithubProject: { id: string, kind: CloudHostSetupKind, status: CloudHostSetupStatus, sessionId: string | null, error: string | null, createdAt: string, updatedAt: string, steps: Array<{ key: string, status: CloudHostSetupStepStatus, detail: string | null }> } };

export type RetryCloudHostSetupOperationMutationVariables = Exact<{
  id: string | number;
}>;


export type RetryCloudHostSetupOperationMutation = { retryCloudHostSetupOperation: { id: string, kind: CloudHostSetupKind, status: CloudHostSetupStatus, sessionId: string | null, error: string | null, createdAt: string, updatedAt: string, steps: Array<{ key: string, status: CloudHostSetupStepStatus, detail: string | null }> } };

export type CreateCloudStorageMutationVariables = Exact<{
  input: CreateCloudStorageInput;
}>;


export type CreateCloudStorageMutation = { createCloudStorage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } } };

export type DestroyCloudStorageMutationVariables = Exact<{
  id: string | number;
}>;


export type DestroyCloudStorageMutation = { destroyCloudStorage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } } };

export type RetryCloudStorageArchiveMutationVariables = Exact<{
  id: string | number;
}>;


export type RetryCloudStorageArchiveMutation = { retryCloudStorageArchive: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } } };

export type RefreshCloudStorageUsageMutationVariables = Exact<{
  id: string | number;
}>;


export type RefreshCloudStorageUsageMutation = { refreshCloudStorageUsage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } } };

export type ArchiveCloudStorageMutationVariables = Exact<{
  id: string | number;
}>;


export type ArchiveCloudStorageMutation = { archiveCloudStorage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } } };

export type RestoreCloudStorageToArchiveMutationVariables = Exact<{
  id: string | number;
}>;


export type RestoreCloudStorageToArchiveMutation = { restoreCloudStorageToArchive: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } } };

export type ForkCloudStorageMutationVariables = Exact<{
  id: string | number;
  input: ForkCloudStorageInput;
}>;


export type ForkCloudStorageMutation = { forkCloudStorage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } } };

export type SetControllerDefaultMcpMutationVariables = Exact<{
  controllerId: string | number;
  useAllEnabled: boolean;
  serverIds?: Array<string | number> | string | number | null | undefined;
  customMcpServerIds?: Array<string | number> | string | number | null | undefined;
}>;


export type SetControllerDefaultMcpMutation = { setControllerDefaultMcp: { id: string, defaultMcp: { useAllEnabled: boolean, serverIds: Array<string>, customMcpServerIds: Array<string> } } };

export type RefreshAcpServerOptionsMutationVariables = Exact<{
  controllerId: string | number;
  acpServerType: string;
}>;


export type RefreshAcpServerOptionsMutation = { refreshAcpServerOptions: { currentModeId: string | null, currentModelId: string | null, probedAt: string | null, modes: Array<{ id: string, name: string, description: string | null }>, models: Array<{ id: string, name: string, provider: string | null }> } };

export type CreateMyBillingApiKeyMutationVariables = Exact<{
  name: string;
}>;


export type CreateMyBillingApiKeyMutation = { createMyBillingApiKey: { secret: string, apiKey: { id: string, name: string, keyPrefix: string, status: string, lastUsedAt: string | null, createdAt: string } } };

export type RevokeMyBillingApiKeyMutationVariables = Exact<{
  id: string | number;
}>;


export type RevokeMyBillingApiKeyMutation = { revokeMyBillingApiKey: { id: string, name: string, keyPrefix: string, status: string, lastUsedAt: string | null, createdAt: string } };

export type CreateCloudHostIssuesLinkageMutationVariables = Exact<{
  input: CloudHostIssuesLinkageInput;
}>;


export type CreateCloudHostIssuesLinkageMutation = { createCloudHostIssuesLinkage: { id: string, controllerId: string, workingDirectoryId: string | null, configuredWorkflowId: string, configuredWorkflowName: string, labelName: string, repoFullNames: Array<string>, createdAt: string, updatedAt: string } };

export type UpdateCloudHostIssuesLinkageMutationVariables = Exact<{
  id: string | number;
  input: CloudHostIssuesLinkageInput;
}>;


export type UpdateCloudHostIssuesLinkageMutation = { updateCloudHostIssuesLinkage: { id: string, controllerId: string, workingDirectoryId: string | null, configuredWorkflowId: string, configuredWorkflowName: string, labelName: string, repoFullNames: Array<string>, createdAt: string, updatedAt: string } };

export type DeleteCloudHostIssuesLinkageMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteCloudHostIssuesLinkageMutation = { deleteCloudHostIssuesLinkage: boolean };

export type CleanupCloudHostIssuesLabelsMutationVariables = Exact<{
  controllerId: string | number;
}>;


export type CleanupCloudHostIssuesLabelsMutation = { cleanupCloudHostIssuesLabels: { deleted: Array<string>, failed: Array<string> } };

export type WorkspaceFieldsFragment = { id: string, name: string, type: WorkspaceType, memberCount: number, myRole: TenantRole, readOnly: boolean, createdAt: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } };

export type CreateTenantWorkspaceMutationVariables = Exact<{
  name: string;
}>;


export type CreateTenantWorkspaceMutation = { createTenantWorkspace: { id: string, name: string, type: WorkspaceType, memberCount: number, myRole: TenantRole, readOnly: boolean, createdAt: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } } };

export type RenameTenantWorkspaceMutationVariables = Exact<{
  id: string | number;
  name: string;
}>;


export type RenameTenantWorkspaceMutation = { renameTenantWorkspace: { id: string, name: string, type: WorkspaceType, memberCount: number, myRole: TenantRole, readOnly: boolean, createdAt: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } } };

export type DeleteTenantWorkspaceMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteTenantWorkspaceMutation = { deleteTenantWorkspace: boolean };

export type AddWorkspaceMemberMutationVariables = Exact<{
  workspaceId: string | number;
  userId: string | number;
}>;


export type AddWorkspaceMemberMutation = { addTenantWorkspaceMember: { id: string, name: string, type: WorkspaceType, memberCount: number, myRole: TenantRole, readOnly: boolean, createdAt: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } } };

export type RemoveWorkspaceMemberMutationVariables = Exact<{
  workspaceId: string | number;
  userId: string | number;
}>;


export type RemoveWorkspaceMemberMutation = { removeTenantWorkspaceMember: { id: string, name: string, type: WorkspaceType, memberCount: number, myRole: TenantRole, readOnly: boolean, createdAt: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } } };

export type AddTenantMemberMutationVariables = Exact<{
  tenantId: string | number;
  username: string;
  role?: TenantRole | null | undefined;
}>;


export type AddTenantMemberMutation = { addTenantMember: { id: string, name: string, username: string, role: TenantRole | null, createdAt: string } };

export type RemoveTenantMemberMutationVariables = Exact<{
  tenantId: string | number;
  userId: string | number;
}>;


export type RemoveTenantMemberMutation = { removeTenantMember: boolean };

export type ChangeTenantMemberRoleMutationVariables = Exact<{
  tenantId: string | number;
  userId: string | number;
  role: TenantRole;
}>;


export type ChangeTenantMemberRoleMutation = { changeTenantMemberRole: { id: string, name: string, username: string, role: TenantRole | null, createdAt: string } };

export type ValutEntryFieldsFragment = { id: string, namespace: string, namespaceDisplayName: string, key: string, editable: boolean, deletable: boolean, createdBy: string, createdAt: string, updatedAt: string, refs: Array<{ feature: string, refId: string, refLabel: string | null, createdAt: string }> };

export type CreateValutEntryMutationVariables = Exact<{
  input: CreateValutEntryInput;
}>;


export type CreateValutEntryMutation = { createValutEntry: { id: string, namespace: string, namespaceDisplayName: string, key: string, editable: boolean, deletable: boolean, createdBy: string, createdAt: string, updatedAt: string, refs: Array<{ feature: string, refId: string, refLabel: string | null, createdAt: string }> } };

export type UpdateValutEntryMutationVariables = Exact<{
  id: string | number;
  value: string;
}>;


export type UpdateValutEntryMutation = { updateValutEntry: { id: string, namespace: string, namespaceDisplayName: string, key: string, editable: boolean, deletable: boolean, createdBy: string, createdAt: string, updatedAt: string, refs: Array<{ feature: string, refId: string, refLabel: string | null, createdAt: string }> } };

export type DeleteValutEntryMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteValutEntryMutation = { deleteValutEntry: boolean };

export type CustomMcpServerFieldsFragment = { id: string, name: string, description: string | null, endpoint: string, authType: CustomMcpAuthType, bearerEntryId: string | null, bearerEntryManaged: boolean | null, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, customHeaders: Array<{ key: string, values: Array<string> }> };

export type CreateCustomMcpServerMutationVariables = Exact<{
  input: CreateCustomMcpServerInput;
}>;


export type CreateCustomMcpServerMutation = { createCustomMcpServer: { id: string, name: string, description: string | null, endpoint: string, authType: CustomMcpAuthType, bearerEntryId: string | null, bearerEntryManaged: boolean | null, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, customHeaders: Array<{ key: string, values: Array<string> }> } };

export type UpdateCustomMcpServerMutationVariables = Exact<{
  id: string | number;
  input: UpdateCustomMcpServerInput;
}>;


export type UpdateCustomMcpServerMutation = { updateCustomMcpServer: { id: string, name: string, description: string | null, endpoint: string, authType: CustomMcpAuthType, bearerEntryId: string | null, bearerEntryManaged: boolean | null, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, customHeaders: Array<{ key: string, values: Array<string> }> } };

export type DeleteCustomMcpServerMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteCustomMcpServerMutation = { deleteCustomMcpServer: boolean };

export type AuthPayloadFieldsFragment = { token: string, user: { id: string, name: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } } };

export type BindExternalLoginWithPasswordMutationVariables = Exact<{
  pendingToken: string;
  username: string;
  password: string;
}>;


export type BindExternalLoginWithPasswordMutation = { bindExternalLoginWithPassword: { token: string, user: { id: string, name: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } } } };

export type ProvisionExternalLoginMutationVariables = Exact<{
  pendingToken: string;
}>;


export type ProvisionExternalLoginMutation = { provisionExternalLogin: { token: string, user: { id: string, name: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } } } };

export type CreateFrontBindTicketMutationVariables = Exact<{
  providerId: string | number;
}>;


export type CreateFrontBindTicketMutation = { createFrontBindTicket: string };

export type UnbindExternalLoginMutationVariables = Exact<{
  id: string | number;
}>;


export type UnbindExternalLoginMutation = { unbindExternalLogin: boolean };

export type StartHarnessLoginMutationVariables = Exact<{
  input: StartHarnessLoginInput;
}>;


export type StartHarnessLoginMutation = { startHarnessLogin: { requestId: string, dispatched: boolean } };

export type LogoutHarnessMutationVariables = Exact<{
  input: LogoutHarnessInput;
}>;


export type LogoutHarnessMutation = { logoutHarness: { requestId: string, success: boolean } };

export type RevertSessionToCheckpointMutationVariables = Exact<{
  sessionId: string | number;
  checkpointId: string | number;
  mode: CheckpointRevertMode;
}>;


export type RevertSessionToCheckpointMutation = { revertSessionToCheckpoint: { success: boolean, preRevertCheckpointId: string | null, restoredPromptText: string | null, error: string | null } };

export type UndoCheckpointRevertMutationVariables = Exact<{
  sessionId: string | number;
  preRevertCheckpointId: string | number;
}>;


export type UndoCheckpointRevertMutation = { undoCheckpointRevert: boolean };

export type GenerateSessionCommitMessageMutationVariables = Exact<{
  sessionId: string | number;
  scope?: GitDiffScope | null | undefined;
}>;


export type GenerateSessionCommitMessageMutation = { generateSessionCommitMessage: { message: string, model: string | null, truncatedInput: boolean } };

export type StageSessionGitFilesMutationVariables = Exact<{
  sessionId: string | number;
  paths: Array<string> | string;
  staged: boolean;
}>;


export type StageSessionGitFilesMutation = { stageSessionGitFiles: { success: boolean, code: GitErrorCode | null, error: string | null, status: { isGitRepo: boolean, currentBranch: string | null, baseBranch: string | null, ahead: number, behind: number, totalCount: number, staged: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }>, unstaged: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }>, untracked: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }> } | null } };

export type CommitSessionChangesMutationVariables = Exact<{
  sessionId: string | number;
  message: string;
  stageAll?: boolean | null | undefined;
}>;


export type CommitSessionChangesMutation = { commitSessionChanges: { success: boolean, commitSha: string | null, code: GitErrorCode | null, error: string | null, status: { isGitRepo: boolean, currentBranch: string | null, baseBranch: string | null, ahead: number, behind: number, totalCount: number, staged: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }>, unstaged: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }>, untracked: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }> } | null } };

export type PushSessionBranchMutationVariables = Exact<{
  sessionId: string | number;
}>;


export type PushSessionBranchMutation = { pushSessionBranch: { success: boolean, branch: string | null, remote: string | null, ahead: number | null, behind: number | null, code: GitErrorCode | null, error: string | null } };

export type CreateSessionPullRequestMutationVariables = Exact<{
  sessionId: string | number;
  title: string;
  body?: string | null | undefined;
  baseBranch?: string | null | undefined;
  draft?: boolean | null | undefined;
}>;


export type CreateSessionPullRequestMutation = { createSessionPullRequest: { success: boolean, created: boolean, code: GitErrorCode | null, error: string | null, pullRequest: { number: number, url: string, title: string, state: string, draft: boolean, baseBranch: string, headBranch: string, source: string } | null } };

export type RegisterPushSubscriptionMutationVariables = Exact<{
  input: RegisterPushSubscriptionInput;
}>;


export type RegisterPushSubscriptionMutation = { registerPushSubscription: { id: string, userAgent: string | null, createdAt: string, lastUsedAt: string | null } };

export type UnregisterPushSubscriptionMutationVariables = Exact<{
  endpoint: string;
}>;


export type UnregisterPushSubscriptionMutation = { unregisterPushSubscription: boolean };

export type TestPushNotificationMutationVariables = Exact<{ [key: string]: never; }>;


export type TestPushNotificationMutation = { testPushNotification: boolean };

export type UpdateNotificationPreferencesMutationVariables = Exact<{
  input: NotificationPreferencesInput;
}>;


export type UpdateNotificationPreferencesMutation = { updateNotificationPreferences: { categories: Array<{ category: NotificationCategory, enabled: boolean }>, quietHours: { enabled: boolean, startTime: string, endTime: string, timezone: string }, webActiveSuppression: { mode: SuppressionMode, delaySeconds: number } } };

export type TouchNotificationActivityMutationVariables = Exact<{
  visible: boolean;
}>;


export type TouchNotificationActivityMutation = { touchNotificationActivity: boolean };

export type CreateWebhookEndpointMutationVariables = Exact<{
  input: CreateWebhookEndpointInput;
}>;


export type CreateWebhookEndpointMutation = { createWebhookEndpoint: { id: string, scope: WebhookScope, name: string, url: string, eventCategories: Array<NotificationCategory>, enabled: boolean, createdAt: string, lastDeliveryAt: string | null, lastDeliveryStatus: WebhookDeliveryStatus | null, secretSet: boolean } };

export type UpdateWebhookEndpointMutationVariables = Exact<{
  id: string | number;
  input: UpdateWebhookEndpointInput;
}>;


export type UpdateWebhookEndpointMutation = { updateWebhookEndpoint: { id: string, scope: WebhookScope, name: string, url: string, eventCategories: Array<NotificationCategory>, enabled: boolean, createdAt: string, lastDeliveryAt: string | null, lastDeliveryStatus: WebhookDeliveryStatus | null, secretSet: boolean } };

export type DeleteWebhookEndpointMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteWebhookEndpointMutation = { deleteWebhookEndpoint: boolean };

export type TestWebhookEndpointMutationVariables = Exact<{
  id: string | number;
}>;


export type TestWebhookEndpointMutation = { testWebhookEndpoint: { success: boolean, statusCode: number | null, error: string | null, durationMs: number } };

export type SetControllerMaxConcurrentWorkflowsMutationVariables = Exact<{
  controllerId: string | number;
  maxConcurrentWorkflows: number;
}>;


export type SetControllerMaxConcurrentWorkflowsMutation = { setControllerMaxConcurrentWorkflows: { id: string, status: ControllerStatus, maxConcurrentWorkflows: number, workflowConcurrency: { maxConcurrentWorkflows: number, activeWorkflowCount: number, queuedWorkflowCount: number, slotsAvailable: number, queue: Array<{ workflowInstanceId: string, workflowInstanceName: string, queuedAt: string, position: number }> } } };

export type PersonalAccessTokenFieldsFragment = { id: string, name: string, tokenPrefix: string, workspaceIds: Array<string>, scopes: Array<PatScope>, status: PatStatus, expiresAt: string, revokedAt: string | null, lastUsedAt: string | null, createdAt: string };

export type CreatePersonalAccessTokenMutationVariables = Exact<{
  input: CreatePersonalAccessTokenInput;
}>;


export type CreatePersonalAccessTokenMutation = { createPersonalAccessToken: { rawToken: string, token: { id: string, name: string, tokenPrefix: string, workspaceIds: Array<string>, scopes: Array<PatScope>, status: PatStatus, expiresAt: string, revokedAt: string | null, lastUsedAt: string | null, createdAt: string } } };

export type RevokePersonalAccessTokenMutationVariables = Exact<{
  id: string | number;
}>;


export type RevokePersonalAccessTokenMutation = { revokePersonalAccessToken: { id: string, name: string, tokenPrefix: string, workspaceIds: Array<string>, scopes: Array<PatScope>, status: PatStatus, expiresAt: string, revokedAt: string | null, lastUsedAt: string | null, createdAt: string } };

export type GetSessionFileContentQueryVariables = Exact<{
  sessionId: string | number;
  path: string;
}>;


export type GetSessionFileContentQuery = { sessionFileContent: { path: string, content: string, truncated: boolean, sizeBytes: number } };

export type GetSessionReviewQueryVariables = Exact<{
  id: string | number;
}>;


export type GetSessionReviewQuery = { sessionReview: { id: string, sessionId: string, files: Array<string>, summary: string | null, status: SessionReviewStatus, fileReviews: unknown, comment: string | null, cancelReason: string | null, createdAt: string, resolvedAt: string | null } | null };

export type GetSessionReviewsQueryVariables = Exact<{
  sessionId?: string | number | null | undefined;
}>;


export type GetSessionReviewsQuery = { sessionReviews: Array<{ id: string, sessionId: string, files: Array<string>, summary: string | null, status: SessionReviewStatus }> };

export type GetSessionReviewRecordsQueryVariables = Exact<{
  sessionId: string | number;
}>;


export type GetSessionReviewRecordsQuery = { pending: Array<{ id: string, sessionId: string, sessionTitle: string | null, files: Array<string>, status: SessionReviewStatus, createdAt: string }>, history: Array<{ id: string, sessionId: string, sessionTitle: string | null, files: Array<string>, status: SessionReviewStatus, createdAt: string, resolvedAt: string | null, cancelReason: string | null }> };

export type GetSidebarSessionReviewsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetSidebarSessionReviewsQuery = { pending: Array<{ id: string, sessionId: string, sessionTitle: string | null, files: Array<string>, status: SessionReviewStatus, createdAt: string }>, history: Array<{ id: string, sessionId: string, sessionTitle: string | null, files: Array<string>, status: SessionReviewStatus, cancelReason: string | null, resolvedAt: string | null }> };

export type SubmitSessionReviewMutationVariables = Exact<{
  id: string | number;
  input: SubmitSessionReviewInput;
}>;


export type SubmitSessionReviewMutation = { submitSessionReview: { id: string, sessionId: string, files: Array<string>, summary: string | null, status: SessionReviewStatus, fileReviews: unknown, comment: string | null, cancelReason: string | null, createdAt: string, resolvedAt: string | null } };

export type CancelSessionReviewMutationVariables = Exact<{
  id: string | number;
}>;


export type CancelSessionReviewMutation = { cancelSessionReview: { id: string, sessionId: string, files: Array<string>, summary: string | null, status: SessionReviewStatus, fileReviews: unknown, comment: string | null, cancelReason: string | null, createdAt: string, resolvedAt: string | null } };

export type GetProvidersQueryVariables = Exact<{ [key: string]: never; }>;


export type GetProvidersQuery = { providers: Array<{ id: string, name: string, type: ProviderType, endpoint: string, credentialType: CredentialType, credentialValue: string, isEnabled: boolean, scope: ConfigScope, workspaceId: string | null, createdAt: string, updatedAt: string, models: Array<{ id: string, providerId: string | null, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number }> }> };

export type GetModelsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetModelsQuery = { models: Array<{ id: string, providerId: string | null, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, contextLength: number | null, scope: ConfigScope, workspaceId: string | null, createdAt: string, updatedAt: string, provider: { id: string, name: string, type: ProviderType, isEnabled: boolean } | null }> };

export type ProviderModelOptionsQueryVariables = Exact<{
  providerId: string | number;
}>;


export type ProviderModelOptionsQuery = { providerModelOptions: Array<{ name: string, contextLength: number | null }> };

export type GetModelsByProviderQueryVariables = Exact<{
  providerId: string | number;
}>;


export type GetModelsByProviderQuery = { modelsByProvider: Array<{ id: string, providerId: string | null, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number }> };

export type GetSessionCapabilitySnapshotsQueryVariables = Exact<{
  controllerId?: string | number | null | undefined;
}>;


export type GetSessionCapabilitySnapshotsQuery = { sessions: Array<{ id: string, controllerId: string | null, acpServerType: string | null, updatedAt: string, features: Array<{ id: string, status: AgentFeatureStatus, detail: string | null }>, agentCapabilities: { protocolVersion: number | null, features: Array<{ id: string, status: AgentFeatureStatus, detail: string | null }> } | null }> };

export type GetSessionsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetSessionsQuery = { sessions: Array<{ id: string, userId: string, controllerId: string | null, controllerName: string | null, acpServerType: string | null, runtimeKind: SessionRuntimeKind, botId: string | null, protocolMode: HarnessProtocolMode, terminalTakeoverActive: boolean, tuiAttachAvailable: boolean, cliAttentionActive: boolean, cliAttentionMessage: string | null, status: SessionStatus, title: string | null, externalSessionId: string | null, cwd: string | null, worktreePath: string | null, worktreeBranch: string | null, archived: boolean, createdAt: string, updatedAt: string, endedAt: string | null }> };

export type GetArchivedSessionsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetArchivedSessionsQuery = { sessions: Array<{ id: string, userId: string, controllerId: string | null, controllerName: string | null, acpServerType: string | null, runtimeKind: SessionRuntimeKind, botId: string | null, protocolMode: HarnessProtocolMode, terminalTakeoverActive: boolean, tuiAttachAvailable: boolean, cliAttentionActive: boolean, cliAttentionMessage: string | null, status: SessionStatus, title: string | null, externalSessionId: string | null, cwd: string | null, worktreePath: string | null, worktreeBranch: string | null, archived: boolean, createdAt: string, updatedAt: string, endedAt: string | null }> };

export type GetSessionQueryVariables = Exact<{
  id: string | number;
}>;


export type GetSessionQuery = { session: { id: string, userId: string, controllerId: string | null, controllerName: string | null, controllerType: ControllerType | null, acpServerType: string | null, runtimeKind: SessionRuntimeKind, botId: string | null, status: SessionStatus, title: string | null, externalSessionId: string | null, cwd: string | null, worktreePath: string | null, worktreeBranch: string | null, currentModeId: string | null, currentModelId: string | null, modelAccessMode: ModelAccessMode | null, forkedFromSessionId: string | null, handedOffFromSessionId: string | null, systemPrompt: string | null, authRequired: boolean, supportsAdditionalDirectories: boolean, workflowInstanceId: string | null, workflowNodeId: string | null, workgroupInstanceId: string | null, workgroupMemberId: string | null, workingDirectoryId: string | null, archived: boolean, readOnlyReason: SessionReadOnlyReason | null, ptyAvailable: boolean, protocolMode: HarnessProtocolMode, terminalTakeoverActive: boolean, tuiAttachAvailable: boolean, cliAttentionActive: boolean, cliAttentionMessage: string | null, createdAt: string, updatedAt: string, endedAt: string | null, cloudHost: { id: string, name: string, status: CloudHostStatus, harnessTypes: Array<HarnessType>, defaultSessionId: string | null, activeSessionCount: number, failureReason: string | null, deletedAt: string | null } | null, modes: Array<{ id: string, name: string, description: string | null }> | null, currentModel: { id: string, name: string, provider: string | null } | null, availableModels: Array<{ id: string, name: string, provider: string | null, source: AgentModelSource | null, sourceProvider: string | null, group: string | null, basis: string | null }> | null, configOptions: Array<{ id: string, name: string, description: string | null, category: string | null, type: string, currentValue: string | null, options: Array<{ value: string, name: string | null }> | null }> | null, agentCapabilities: { protocolVersion: number | null, agentInfo: { name: string, version: string | null } | null, features: Array<{ id: string, status: AgentFeatureStatus, detail: string | null }> } | null, features: Array<{ id: string, status: AgentFeatureStatus, detail: string | null }>, plans: Array<{ planId: string, planType: SessionPlanType, content: string | null, path: string | null, updatedAt: string, entries: Array<{ content: string, priority: string, status: string }> }>, queuedPrompts: Array<{ id: string, sessionId: string, content: string, mode: QueuedPromptMode, status: QueuedPromptStatus, error: string | null, createdAt: string, updatedAt: string, parts: Array<{ type: string, text: string | null, data: string | null, mimeType: string | null, name: string | null, uri: string | null, description: string | null, size: number | null, title: string | null }> }>, promptCapabilities: { image: boolean, audio: boolean, embeddedContext: boolean } | null, agentInfo: { name: string, version: string | null } | null, authMethods: Array<{ id: string, kind: AuthMethodKind | null, name: string | null, description: string | null, url: string | null }> | null } | null };

export type GetQueuedPromptQueryVariables = Exact<{
  sessionId: string | number;
  queuedPromptId: string | number;
}>;


export type GetQueuedPromptQuery = { queuedPrompt: { id: string, sessionId: string, content: string, mode: QueuedPromptMode, status: QueuedPromptStatus, error: string | null, createdAt: string, updatedAt: string, parts: Array<{ type: string, text: string | null, data: string | null, mimeType: string | null, name: string | null, uri: string | null, description: string | null, size: number | null, title: string | null }> } | null };

export type GetSessionMessagesQueryVariables = Exact<{
  sessionId: string | number;
  before?: string | number | null | undefined;
  limit?: number | null | undefined;
  subagentId?: string | null | undefined;
}>;


export type GetSessionMessagesQuery = { sessionMessages: Array<{ id: string, sessionId: string, direction: AcpMessageDirection, type: AcpMessageType, content: unknown, metadata: string | null, subagentId: string | null, subagentPath: Array<string>, checkpointId: string | null, reverted: boolean, createdAt: string }> };

export type PreviewCheckpointRevertQueryVariables = Exact<{
  sessionId: string | number;
  checkpointId: string | number;
}>;


export type PreviewCheckpointRevertQuery = { previewCheckpointRevert: { modifiedCount: number, addedCount: number, deletedCount: number, partial: boolean, skippedPaths: Array<string>, headAdvanced: boolean, commitsSince: number, files: Array<{ path: string, changeType: CheckpointFileChangeType }> } };

export type GetSessionSubagentsQueryVariables = Exact<{
  sessionId: string | number;
}>;


export type GetSessionSubagentsQuery = { sessionSubagents: Array<{ id: string, sessionId: string, subagentId: string, parentSubagentId: string | null, path: Array<string>, title: string | null, description: string | null, state: SubagentState | null, stopReason: string | null, cancelSupported: boolean, toolCallId: string | null, startedAt: string, endedAt: string | null, updatedAt: string }> };

export type GetSessionTerminalsQueryVariables = Exact<{
  sessionId: string | number;
}>;


export type GetSessionTerminalsQuery = { sessionTerminals: Array<{ id: string, sessionId: string, terminalId: string, toolCallId: string | null, command: string | null, cwd: string | null, cols: number | null, rows: number | null, status: SessionTerminalStatus, exitCode: number | null, signal: string | null, cancelState: SessionTerminalCancelState, cancelable: boolean, output: string, outputTruncated: boolean, outputBytes: number, seq: number, createdAt: string, updatedAt: string }> };

export type GetSessionInteractionsQueryVariables = Exact<{
  sessionId: string | number;
}>;


export type GetSessionInteractionsQuery = { sessionInteractions: Array<{ id: string, sessionId: string, interactionId: string, kind: SessionInteractionKind, status: SessionInteractionStatus, mode: string | null, message: string | null, requestedSchema: unknown, url: string | null, elicitationId: string | null, toolCallId: string | null, subagentId: string | null, toolCall: unknown, options: unknown, expiresAt: string | null, createdAt: string, respondedAt: string | null, resolvedAt: string | null, response: { action: string | null, outcome: string | null, optionId: string | null, values: unknown } | null, history: Array<{ state: SessionInteractionStatus, at: string, actor: string, detail: string | null }> }> };

export type GetAcpCapabilitiesQueryVariables = Exact<{
  controllerId: string | number;
}>;


export type GetAcpCapabilitiesQuery = { acpCapabilities: Array<{ type: string, available: boolean, version: string | null, checkedAt: string | null, protocolMode: HarnessProtocolMode, displayName: string, tuiAttachAvailable: boolean }> };

export type GetAcpServerOptionsQueryVariables = Exact<{
  controllerId: string | number;
  acpServerType: string;
}>;


export type GetAcpServerOptionsQuery = { acpServerOptions: { currentModeId: string | null, currentModelId: string | null, probedAt: string | null, modes: Array<{ id: string, name: string, description: string | null }>, models: Array<{ id: string, name: string, provider: string | null }> } };

export type CloudHostFieldsFragment = { id: string, name: string, status: CloudHostStatus, harnessTypes: Array<HarnessType>, harnessKeys: Array<string>, defaultSessionId: string | null, activeSessionCount: number, failureReason: string | null, deletedAt: string | null, defaultWorkingDirectory: string, hasDefaultWorkingDirectory: boolean, workloadInstalling: string | null, githubAccountId: string | null, workingDirectoryId: string | null, storageRestoring: boolean, containerKey: string, containerDisplayName: string, storage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, hourlyCredits: number } | null, spec: { id: string, name: string, cpu: number, memoryGi: number, ephemeralStorageGi: number, unlimited: boolean, isPreset: boolean, hourlyCredits: number } | null, agentGearVersion: { currentVersion: string | null, latestVersion: string | null, upgradeAvailable: boolean, autoUpdateIntervalMinutes: number } };

export type GetControllersQueryVariables = Exact<{ [key: string]: never; }>;


export type GetControllersQuery = { controllers: Array<{ id: string, name: string, hostname: string, type: ControllerType, status: ControllerStatus, keyId: string, version: string, lastHeartbeatAt: string | null, ptyAvailable: boolean, createdAt: string, updatedAt: string, ptyFeatures: { tuiAttach: boolean, ptyCliHook: boolean }, resourceScopeCapabilities: { supported: boolean, cgroupV2: boolean, dockerProxy: boolean, platform: string | null } | null, defaultMcp: { useAllEnabled: boolean, serverIds: Array<string>, customMcpServerIds: Array<string> }, agentGearVersion: { currentVersion: string | null, latestVersion: string | null, upgradeAvailable: boolean } | null, cloudHost: { id: string, name: string, status: CloudHostStatus, harnessTypes: Array<HarnessType>, harnessKeys: Array<string>, defaultSessionId: string | null, activeSessionCount: number, failureReason: string | null, deletedAt: string | null, defaultWorkingDirectory: string, hasDefaultWorkingDirectory: boolean, workloadInstalling: string | null, githubAccountId: string | null, workingDirectoryId: string | null, storageRestoring: boolean, containerKey: string, containerDisplayName: string, storage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, hourlyCredits: number } | null, spec: { id: string, name: string, cpu: number, memoryGi: number, ephemeralStorageGi: number, unlimited: boolean, isPreset: boolean, hourlyCredits: number } | null, agentGearVersion: { currentVersion: string | null, latestVersion: string | null, upgradeAvailable: boolean, autoUpdateIntervalMinutes: number } } | null }> };

export type CloudHostCapabilitiesQueryVariables = Exact<{ [key: string]: never; }>;


export type CloudHostCapabilitiesQuery = { cloudHostCapabilities: { enabled: boolean, supportedHarnesses: Array<string>, harnessOptions: Array<{ harnessKey: string, displayName: string, source: HarnessConfigSource, available: boolean, containerKey: string | null }>, containerOptions: Array<{ workloadId: string, containerKey: string, displayName: string, isPreset: boolean, isDefault: boolean }> } };

export type CloudHostBillingQuoteQueryVariables = Exact<{ [key: string]: never; }>;


export type CloudHostBillingQuoteQuery = { cloudHostBillingQuote: { createCredits: number, perMinuteCredits: number, availableBalance: number | null } };

export type CloudHostSpecsQueryVariables = Exact<{ [key: string]: never; }>;


export type CloudHostSpecsQuery = { cloudHostSpecs: Array<{ id: string, name: string, cpu: number, memoryGi: number, ephemeralStorageGi: number, unlimited: boolean, isPreset: boolean, hourlyCredits: number }> };

export type CloudHostSpecBillingQuoteQueryVariables = Exact<{
  specId: string | number;
}>;


export type CloudHostSpecBillingQuoteQuery = { cloudHostSpecBillingQuote: { hourlyCredits: number, availableBalance: number | null, tiers: Array<{ label: string, amountCredits: number }> } };

export type CloudHostQueryVariables = Exact<{
  id: string | number;
}>;


export type CloudHostQuery = { cloudHost: { controllerId: string, id: string, name: string, status: CloudHostStatus, harnessTypes: Array<HarnessType>, harnessKeys: Array<string>, defaultSessionId: string | null, activeSessionCount: number, failureReason: string | null, deletedAt: string | null, defaultWorkingDirectory: string, hasDefaultWorkingDirectory: boolean, workloadInstalling: string | null, githubAccountId: string | null, workingDirectoryId: string | null, storageRestoring: boolean, containerKey: string, containerDisplayName: string, storage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, hourlyCredits: number } | null, spec: { id: string, name: string, cpu: number, memoryGi: number, ephemeralStorageGi: number, unlimited: boolean, isPreset: boolean, hourlyCredits: number } | null, agentGearVersion: { currentVersion: string | null, latestVersion: string | null, upgradeAvailable: boolean, autoUpdateIntervalMinutes: number } } | null };

export type MyCloudHostsQueryVariables = Exact<{ [key: string]: never; }>;


export type MyCloudHostsQuery = { myCloudHosts: Array<{ id: string, name: string, status: CloudHostStatus, harnessTypes: Array<HarnessType>, harnessKeys: Array<string>, defaultSessionId: string | null, activeSessionCount: number, failureReason: string | null, deletedAt: string | null, defaultWorkingDirectory: string, hasDefaultWorkingDirectory: boolean, workloadInstalling: string | null, githubAccountId: string | null, workingDirectoryId: string | null, storageRestoring: boolean, containerKey: string, containerDisplayName: string, storage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, hourlyCredits: number } | null, spec: { id: string, name: string, cpu: number, memoryGi: number, ephemeralStorageGi: number, unlimited: boolean, isPreset: boolean, hourlyCredits: number } | null, agentGearVersion: { currentVersion: string | null, latestVersion: string | null, upgradeAvailable: boolean, autoUpdateIntervalMinutes: number } }> };

export type CloudHostStopImpactQueryVariables = Exact<{
  id: string | number;
}>;


export type CloudHostStopImpactQuery = { cloudHostStopImpact: { activeSessionCount: number, sessionsWillBeLost: boolean, sessions: Array<{ id: string, title: string, status: string, acpServerType: string }>, storage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, hourlyCredits: number } | null } };

export type CloudHostWorkloadsQueryVariables = Exact<{
  controllerId: string | number;
}>;


export type CloudHostWorkloadsQuery = { cloudHostWorkloads: Array<{ workloadId: string, name: string, displayName: string, workloadKind: CloudWorkloadKind, harnessKey: string | null, containerKey: string | null, paramSchema: unknown, dependsOnWorkloadIds: Array<string>, isPreset: boolean, installed: boolean, installedAt: string | null, source: string | null, presetKey: string | null, dependsOnWorkloads: Array<{ workloadId: string, name: string, displayName: string, workloadKind: CloudWorkloadKind }> }> };

export type CloudHostWorkloadCatalogQueryVariables = Exact<{
  containerKey?: string | null | undefined;
}>;


export type CloudHostWorkloadCatalogQuery = { cloudHostWorkloadCatalog: Array<{ workloadId: string, name: string, displayName: string, workloadKind: CloudWorkloadKind, harnessKey: string | null, containerKey: string | null, paramSchema: unknown, dependsOnWorkloadIds: Array<string>, isPreset: boolean, installed: boolean, installedAt: string | null, source: string | null, presetKey: string | null, dependsOnWorkloads: Array<{ workloadId: string, name: string, displayName: string, workloadKind: CloudWorkloadKind }> }> };

export type CloudStorageFieldsFragment = { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } };

export type CloudStoragesQueryVariables = Exact<{
  onlyAttachable?: boolean | null | undefined;
  includeDestroyed?: boolean | null | undefined;
}>;


export type CloudStoragesQuery = { cloudStorages: Array<{ id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } }> };

export type CloudStorageQueryVariables = Exact<{
  id: string | number;
}>;


export type CloudStorageQuery = { cloudStorage: { id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } } | null };

export type CloudStorageBillingQuoteQueryVariables = Exact<{
  sizeGi?: number | null | undefined;
}>;


export type CloudStorageBillingQuoteQuery = { cloudStorageBillingQuote: { sizeGi: number, availableBalance: number | null, full: { hourlyCredits: number, tiers: Array<{ label: string, amountCredits: number }> }, archived: { hourlyCredits: number, tiers: Array<{ label: string, amountCredits: number }> } } };

export type CloudStorageCapabilitiesQueryVariables = Exact<{ [key: string]: never; }>;


export type CloudStorageCapabilitiesQuery = { cloudStorageCapabilities: { enabled: boolean } };

export type CloudHostSetupOperationFieldsFragment = { id: string, kind: CloudHostSetupKind, status: CloudHostSetupStatus, sessionId: string | null, error: string | null, createdAt: string, updatedAt: string, steps: Array<{ key: string, status: CloudHostSetupStepStatus, detail: string | null }> };

export type CloudHostSetupOperationQueryVariables = Exact<{
  id: string | number;
}>;


export type CloudHostSetupOperationQuery = { cloudHostSetupOperation: { id: string, kind: CloudHostSetupKind, status: CloudHostSetupStatus, sessionId: string | null, error: string | null, createdAt: string, updatedAt: string, steps: Array<{ key: string, status: CloudHostSetupStepStatus, detail: string | null }> } | null };

export type GetWorkingDirectoriesQueryVariables = Exact<{
  controllerId: string | number;
}>;


export type GetWorkingDirectoriesQuery = { workingDirectories: Array<{ id: string, userId: string, controllerId: string, name: string, path: string, isEnabled: boolean, createdAt: string, updatedAt: string }> };

export type GetEnabledWorkingDirectoriesQueryVariables = Exact<{
  controllerId: string | number;
}>;


export type GetEnabledWorkingDirectoriesQuery = { workingDirectories: Array<{ id: string, name: string, path: string, isEnabled: boolean, isGitRepo: boolean | null }> };

export type GetVisibleWorkingDirectoriesQueryVariables = Exact<{ [key: string]: never; }>;


export type GetVisibleWorkingDirectoriesQuery = { visibleWorkingDirectories: Array<{ id: string, controllerId: string, name: string, path: string, isEnabled: boolean, isGitRepo: boolean | null }> };

export type BrowseFolderQueryVariables = Exact<{
  controllerId: string | number;
  path?: string | null | undefined;
}>;


export type BrowseFolderQuery = { browseFolder: Array<{ name: string, path: string, isDirectory: boolean }> };

export type GetHomeDirectoryQueryVariables = Exact<{
  controllerId: string | number;
}>;


export type GetHomeDirectoryQuery = { getHomeDirectory: string | null };

export type ListHistorySessionsQueryVariables = Exact<{
  controllerId: string | number;
  workingDirectoryId: string | number;
  acpServerType?: string | null | undefined;
  cursor?: string | null | undefined;
}>;


export type ListHistorySessionsQuery = { listHistorySessions: { nextCursor: string | null, sessions: Array<{ sessionId: string, title: string | null, cwd: string, updatedAt: string | null }> } };

export type DetectGitRepoQueryVariables = Exact<{
  controllerId: string | number;
  workingDirectoryId: string | number;
}>;


export type DetectGitRepoQuery = { detectGitRepo: { isGitRepo: boolean, currentBranch: string | null, branches: Array<string> | null, defaultBranch: string | null } };

export type GetGatewaysQueryVariables = Exact<{
  controllerId: string | number;
}>;


export type GetGatewaysQuery = { gateways: { total: number, limit: number, gateways: Array<{ id: string, controllerId: string, name: string, port: number, status: string, createdAt: string, endpoint: string }> } };

export type GetTodoListQueryVariables = Exact<{ [key: string]: never; }>;


export type GetTodoListQuery = { getTodoList: Array<{ id: string, type: TodoType, priority: TodoPriority, title: string, description: string | null, isRead: boolean, createdAt: string, data: { requestId: string, sessionId: string, toolCallId: string, toolCall: { toolCallId: string, title: string | null, kind: string | null, rawInput: unknown, locations: unknown } | null, options: Array<{ optionId: string, name: string, kind: PermissionOptionKind }> } | null, elicitationData: { requestId: string, sessionId: string, toolCallId: string | null, mode: ElicitationMode, message: string, requestedSchema: unknown, elicitationId: string | null, url: string | null } | null, cliAttentionData: { sessionId: string, attentionSeq: number, message: string } | null }> };

export type GetUnreadTodoCountQueryVariables = Exact<{ [key: string]: never; }>;


export type GetUnreadTodoCountQuery = { getUnreadTodoCount: number };

export type GetMcpServersQueryVariables = Exact<{ [key: string]: never; }>;


export type GetMcpServersQuery = { mcpServers: Array<{ id: string, name: string, transport: McpServerTransport, source: McpServerSource, enabled: boolean, systemAutoInjected: boolean, command: string | null, url: string | null, hostname: string | null, status: McpServerStatus, toolsSyncedAt: string | null, lastHeartbeatAt: string | null, createdAt: string, updatedAt: string, tools: Array<{ name: string, description: string | null }> }> };

export type GetGithubAccountsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetGithubAccountsQuery = { githubAccounts: Array<{ id: string, githubUserId: number, githubLogin: string, githubAvatarUrl: string | null, workspaceId: string, createdAt: string, installations: Array<{ id: string, installationId: number, managementUrl: string, repos: Array<{ id: string, repoId: number, repoName: string, fullName: string, private: boolean, permissions: { read: boolean, write: boolean } }> | null }> | null }> };

export type GetGithubAppUrlQueryVariables = Exact<{ [key: string]: never; }>;


export type GetGithubAppUrlQuery = { githubAppUrl: { url: string, state: string } };

export type GetCommitSettingsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetCommitSettingsQuery = { commitSettings: { committerType: CommitterType, customName: string | null, customEmail: string | null, commitWithBot: boolean } };

export type GetPersonalGithubAccountsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetPersonalGithubAccountsQuery = { personalGithubAccounts: Array<{ id: string, githubUserId: number, githubLogin: string, githubAvatarUrl: string | null }> };

export type WorkingDirectoryWorktreesQueryVariables = Exact<{
  controllerId: string | number;
  workingDirectoryId: string | number;
}>;


export type WorkingDirectoryWorktreesQuery = { workingDirectoryWorktrees: Array<{ path: string, branch: string | null, sessionCount: number, sessions: Array<{ id: string, title: string | null, status: SessionStatus, worktreePath: string | null }> }> };

export type GetMcpServerQueryVariables = Exact<{
  id: string | number;
}>;


export type GetMcpServerQuery = { mcpServer: { id: string, name: string, transport: McpServerTransport, source: McpServerSource, enabled: boolean, command: string | null, url: string | null, hostname: string | null, status: McpServerStatus, toolsSyncedAt: string | null, lastHeartbeatAt: string | null, createdAt: string, updatedAt: string, tools: Array<{ name: string, description: string | null }> } | null };

export type MyBillingAccountQueryVariables = Exact<{ [key: string]: never; }>;


export type MyBillingAccountQuery = { myBillingAccount: { id: string, ownerType: BillingOwnerType, ownerId: string, ownerName: string, cashBalance: number, giftBalance: number, creditLimit: number, frozenAmount: number, availableBalance: number, status: string, insufficientSince: string | null, ledgerCount: number, createdAt: string, updatedAt: string } };

export type MyBillingInvoicesQueryVariables = Exact<{
  from?: string | null | undefined;
  to?: string | null | undefined;
  type?: BillingLedgerType | null | undefined;
  category?: BillingCategory | null | undefined;
  page?: number | null | undefined;
  pageSize?: number | null | undefined;
}>;


export type MyBillingInvoicesQuery = { myBillingInvoices: Array<{ id: string, accountId: string, seq: number, type: BillingLedgerType, category: BillingCategory, amount: number, balanceAfter: number, refType: string | null, refId: string | null, description: string, receiptId: string | null, createdAt: string, items: Array<{ productId: string, quantity: number, unitPrice: number, amount: number, meteringRef: string | null, segment: string | null }> }> };

export type MyBillingReceiptsQueryVariables = Exact<{
  page?: number | null | undefined;
  pageSize?: number | null | undefined;
}>;


export type MyBillingReceiptsQuery = { myBillingReceipts: Array<{ id: string, receiptNo: string, invoiceId: string, accountId: string, amount: number, balanceAfter: number, issuedAt: string }> };

export type MyBillingReceiptQueryVariables = Exact<{
  invoiceId: string | number;
}>;


export type MyBillingReceiptQuery = { myBillingReceipt: { id: string, receiptNo: string, invoiceId: string, accountId: string, amount: number, balanceAfter: number, issuedAt: string } | null };

export type MyBillingRollupsQueryVariables = Exact<{
  granularity: BillingRollupGranularity;
  from: string;
  to: string;
}>;


export type MyBillingRollupsQuery = { myBillingRollups: Array<{ bucketStart: string, chargeTotal: number, rechargeTotal: number, chargeCount: number }> };

export type MyBillingApiKeysQueryVariables = Exact<{ [key: string]: never; }>;


export type MyBillingApiKeysQuery = { myBillingApiKeys: Array<{ id: string, name: string, keyPrefix: string, status: string, lastUsedAt: string | null, createdAt: string }> };

export type MyBillingApiCallsQueryVariables = Exact<{
  status?: string | null | undefined;
  page?: number | null | undefined;
  pageSize?: number | null | undefined;
}>;


export type MyBillingApiCallsQuery = { myBillingApiCalls: Array<{ id: string, requestId: string, modelId: string, modelName: string, inputTokens: number, cachedInputTokens: number, outputTokens: number, cost: number, status: string, estimated: boolean, invoiceSeq: number | null, startedAt: string, finishedAt: string | null }> };

export type CloudHostIssuesLinkagesQueryVariables = Exact<{
  controllerId: string | number;
}>;


export type CloudHostIssuesLinkagesQuery = { cloudHostIssuesLinkages: Array<{ id: string, controllerId: string, workingDirectoryId: string | null, configuredWorkflowId: string, configuredWorkflowName: string, labelName: string, repoFullNames: Array<string>, createdAt: string, updatedAt: string }> };

export type SettingsOverviewQueryVariables = Exact<{ [key: string]: never; }>;


export type SettingsOverviewQuery = { settingsOverview: { harnessLoginStatus: HarnessLoginStatus, commitSettings: { committerType: CommitterType, customName: string | null, customEmail: string | null, commitWithBot: boolean }, providers: Array<{ id: string, name: string, type: ProviderType, endpoint: string, credentialType: CredentialType, credentialValue: string, isEnabled: boolean, scope: ConfigScope, workspaceId: string | null, createdAt: string, updatedAt: string, models: Array<{ id: string, providerId: string | null, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number }> }>, models: Array<{ id: string, providerId: string | null, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, contextLength: number | null, scope: ConfigScope, workspaceId: string | null, createdAt: string, updatedAt: string, provider: { id: string, name: string, type: ProviderType, isEnabled: boolean } | null }>, controllerKeys: Array<{ id: string, name: string, type: ControllerType, keyPrefix: string, status: ControllerKeyStatus, rawKey: string | null, lastUsedAt: string | null, createdAt: string, updatedAt: string }>, mcpServers: Array<{ id: string, name: string, transport: McpServerTransport, source: McpServerSource, enabled: boolean, systemAutoInjected: boolean, command: string | null, url: string | null, hostname: string | null, status: McpServerStatus, toolsSyncedAt: string | null, lastHeartbeatAt: string | null, createdAt: string, updatedAt: string, tools: Array<{ name: string, description: string | null }> }>, valutEntries: Array<{ namespace: { name: string, displayName: string, managed: boolean }, entries: Array<{ id: string, namespace: string, namespaceDisplayName: string, key: string, editable: boolean, deletable: boolean, createdBy: string, createdAt: string, updatedAt: string, refs: Array<{ feature: string, refId: string, refLabel: string | null, createdAt: string }> }> }>, customMcpServers: Array<{ id: string, name: string, description: string | null, endpoint: string, authType: CustomMcpAuthType, bearerEntryId: string | null, bearerEntryManaged: boolean | null, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, customHeaders: Array<{ key: string, values: Array<string> }> }>, customTools: Array<{ id: string, name: string, description: string | null, type: CustomToolType, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, args: Array<{ key: string, name: string, description: string | null }>, prompt: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, http: { method: string, insecure: boolean, bodyType: CustomToolBodyType | null, endpoint: Array<{ type: FragmentType, value: string, format: FragmentFormat }>, body: Array<{ type: FragmentType, value: string, format: FragmentFormat }> | null, form: Array<{ key: string, type: CustomToolFormFieldType, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> | null, headers: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }>, queries: Array<{ key: string, value: Array<{ type: FragmentType, value: string, format: FragmentFormat }> }> } | null }>, githubAccounts: Array<{ id: string, githubUserId: number, githubLogin: string, githubAvatarUrl: string | null, workspaceId: string, createdAt: string, installations: Array<{ id: string, installationId: number, managementUrl: string, repos: Array<{ id: string, repoId: number, repoName: string, fullName: string, private: boolean, permissions: { read: boolean, write: boolean } }> | null }> | null }>, githubAppUrl: { url: string, state: string }, myExternalLogins: Array<{ id: string, providerId: string, providerType: AuthProviderType, providerDisplayName: string, providerEnabled: boolean, externalUsername: string, displayName: string | null, createdAt: string, lastLoginAt: string | null }>, authProviders: Array<{ id: string, type: AuthProviderType, displayName: string }>, cloudStorageCapabilities: { enabled: boolean }, cloudStorages: Array<{ id: string, name: string, sizeGi: number, status: CloudStorageStatus, usageBytes: number | null, usageUpdatedAt: string | null, hourlyCredits: number, hourlyCreditsFull: number, hourlyCreditsArchived: number, createdAt: string, attachedCloudHostId: string | null, attachedCloudHostName: string | null, attachedAt: string | null, forkedFromStorageId: string | null, failureReason: string | null, destroyedAt: string | null, createdBy: { id: string, name: string }, currentArchive: { id: string, fileName: string, status: CloudStorageArchiveStatus, cloudHostId: string | null, cloudHostName: string | null, usageBytes: number | null, startedAt: string | null, finishedAt: string | null, failureReason: string | null, sourcePvcReleased: boolean | null } | null, currentRestore: { id: string, status: CloudStorageRestoreStatus, startedAt: string | null, finishedAt: string | null, failureReason: string | null } | null, archiveSpace: { capacityGi: number, usedGi: number | null } }>, personalAccessTokens: Array<{ id: string, name: string, tokenPrefix: string, workspaceIds: Array<string>, scopes: Array<PatScope>, status: PatStatus, expiresAt: string, revokedAt: string | null, lastUsedAt: string | null, createdAt: string }> } };

export type HarnessLoginStatusQueryVariables = Exact<{
  controllerId: string | number;
}>;


export type HarnessLoginStatusQuery = { harnessLoginStatus: HarnessLoginStatus };

export type GetWorkspaceMembersQueryVariables = Exact<{
  workspaceId: string | number;
}>;


export type GetWorkspaceMembersQuery = { workspaceMembers: Array<{ id: string, name: string, username: string, role: TenantRole | null, createdAt: string }> };

export type GetTenantMembersQueryVariables = Exact<{
  tenantId: string | number;
}>;


export type GetTenantMembersQuery = { tenantMembers: Array<{ id: string, name: string, username: string, role: TenantRole | null, createdAt: string }> };

export type SearchAccountsQueryVariables = Exact<{
  keyword: string;
}>;


export type SearchAccountsQuery = { searchAccounts: Array<{ username: string, name: string, userId: string }> };

export type GetValutEntriesQueryVariables = Exact<{ [key: string]: never; }>;


export type GetValutEntriesQuery = { valutEntries: Array<{ namespace: { name: string, displayName: string, managed: boolean }, entries: Array<{ id: string, namespace: string, namespaceDisplayName: string, key: string, editable: boolean, deletable: boolean, createdBy: string, createdAt: string, updatedAt: string, refs: Array<{ feature: string, refId: string, refLabel: string | null, createdAt: string }> }> }> };

export type GetValutManualOptionsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetValutManualOptionsQuery = { valutManualOptions: Array<{ id: string, namespace: string, namespaceDisplayName: string, key: string, editable: boolean, deletable: boolean, createdBy: string, createdAt: string, updatedAt: string, refs: Array<{ feature: string, refId: string, refLabel: string | null, createdAt: string }> }> };

export type GetCustomMcpServersQueryVariables = Exact<{ [key: string]: never; }>;


export type GetCustomMcpServersQuery = { customMcpServers: Array<{ id: string, name: string, description: string | null, endpoint: string, authType: CustomMcpAuthType, bearerEntryId: string | null, bearerEntryManaged: boolean | null, workspaceId: string, createdBy: string, createdAt: string, updatedAt: string, customHeaders: Array<{ key: string, values: Array<string> }> }> };

export type GetMyExternalLoginsQueryVariables = Exact<{ [key: string]: never; }>;


export type GetMyExternalLoginsQuery = { myExternalLogins: Array<{ id: string, providerId: string, providerType: AuthProviderType, providerDisplayName: string, providerEnabled: boolean, externalUsername: string, displayName: string | null, createdAt: string, lastLoginAt: string | null }> };

export type PendingExternalLoginInfoQueryVariables = Exact<{
  pendingToken: string;
}>;


export type PendingExternalLoginInfoQuery = { pendingExternalLoginInfo: { providerDisplayName: string, externalUsername: string } | null };

export type AuthProvidersQueryVariables = Exact<{ [key: string]: never; }>;


export type AuthProvidersQuery = { authProviders: Array<{ id: string, type: AuthProviderType, displayName: string }> };

export type SessionGitStatusQueryVariables = Exact<{
  sessionId: string | number;
}>;


export type SessionGitStatusQuery = { sessionGitStatus: { isGitRepo: boolean, currentBranch: string | null, baseBranch: string | null, ahead: number, behind: number, totalCount: number, staged: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }>, unstaged: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }>, untracked: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }> } };

export type SessionGitDiffQueryVariables = Exact<{
  sessionId: string | number;
  scope: GitDiffScope;
  filePath?: string | null | undefined;
  staged?: boolean | null | undefined;
  baseBranch?: string | null | undefined;
  fromCheckpointId?: string | number | null | undefined;
  toCheckpointId?: string | number | null | undefined;
}>;


export type SessionGitDiffQuery = { sessionGitDiff: { scope: GitDiffScope, baseBranch: string | null, fromRef: string | null, toRef: string | null, filePath: string | null, patch: string | null, truncated: boolean, sizeBytes: number, generatedAt: string, files: Array<{ path: string, oldPath: string | null, changeType: GitFileChangeType, binary: boolean, additions: number | null, deletions: number | null }> } };

export type SessionPullRequestQueryVariables = Exact<{
  sessionId: string | number;
}>;


export type SessionPullRequestQuery = { sessionPullRequest: { number: number, url: string, title: string, state: string, draft: boolean, baseBranch: string, headBranch: string, source: string } | null };

export type SessionCheckpointsQueryVariables = Exact<{
  sessionId: string | number;
}>;


export type SessionCheckpointsQuery = { sessionCheckpoints: Array<{ id: string, sessionId: string, turnSeq: number, commitSha: string, changedFilesCount: number, isPreRevert: boolean, createdAt: string }> };

export type NotificationSettingsQueryVariables = Exact<{ [key: string]: never; }>;


export type NotificationSettingsQuery = { notificationSettings: { preferences: { categories: Array<{ category: NotificationCategory, enabled: boolean }>, quietHours: { enabled: boolean, startTime: string, endTime: string, timezone: string }, webActiveSuppression: { mode: SuppressionMode, delaySeconds: number } }, push: { enabled: boolean, vapidPublicKey: string | null, subscriptions: Array<{ id: string, userAgent: string | null, createdAt: string, lastUsedAt: string | null }> }, webhooks: Array<{ id: string, scope: WebhookScope, name: string, url: string, eventCategories: Array<NotificationCategory>, enabled: boolean, createdAt: string, lastDeliveryAt: string | null, lastDeliveryStatus: WebhookDeliveryStatus | null, secretSet: boolean }> } };

export type ControllerWorkflowConcurrencyFieldsFragment = { id: string, status: ControllerStatus, maxConcurrentWorkflows: number, workflowConcurrency: { maxConcurrentWorkflows: number, activeWorkflowCount: number, queuedWorkflowCount: number, slotsAvailable: number, queue: Array<{ workflowInstanceId: string, workflowInstanceName: string, queuedAt: string, position: number }> } };

export type GetControllerWorkflowConcurrencyQueryVariables = Exact<{
  controllerId: string | number;
}>;


export type GetControllerWorkflowConcurrencyQuery = { controller: { id: string, status: ControllerStatus, maxConcurrentWorkflows: number, workflowConcurrency: { maxConcurrentWorkflows: number, activeWorkflowCount: number, queuedWorkflowCount: number, slotsAvailable: number, queue: Array<{ workflowInstanceId: string, workflowInstanceName: string, queuedAt: string, position: number }> } } | null };

export type ResourceScopeFieldsFragment = { id: string, rootKind: ResourceScopeRootKind, rootId: string, rootName: string, controllerId: string, isolationMode: ResourceScopeIsolationMode, status: ResourceScopeStatus, degradeReason: string | null, releaseError: string | null, activeSessionCount: number, canRelease: boolean, canRetryRelease: boolean, resourceUnreleased: boolean, releasedAt: string | null, createdAt: string, updatedAt: string, children: Array<{ kind: ResourceScopeRootKind, id: string, name: string }>, gateways: Array<{ id: string, controllerId: string, name: string, port: number, status: string, createdAt: string, endpoint: string, resourceScopeId: string | null }>, staleBindings: Array<{ controllerId: string, controllerName: string | null, status: ResourceScopeStaleBindingStatus, error: string | null, recordedAt: string }>, runtime: { cgroupV2: boolean, dockerProxy: boolean } | null };

export type ReleaseResourceScopeMutationVariables = Exact<{
  rootKind: ResourceScopeRootKind;
  rootId: string | number;
}>;


export type ReleaseResourceScopeMutation = { releaseResourceScope: { id: string, rootKind: ResourceScopeRootKind, rootId: string, rootName: string, controllerId: string, isolationMode: ResourceScopeIsolationMode, status: ResourceScopeStatus, degradeReason: string | null, releaseError: string | null, activeSessionCount: number, canRelease: boolean, canRetryRelease: boolean, resourceUnreleased: boolean, releasedAt: string | null, createdAt: string, updatedAt: string, children: Array<{ kind: ResourceScopeRootKind, id: string, name: string }>, gateways: Array<{ id: string, controllerId: string, name: string, port: number, status: string, createdAt: string, endpoint: string, resourceScopeId: string | null }>, staleBindings: Array<{ controllerId: string, controllerName: string | null, status: ResourceScopeStaleBindingStatus, error: string | null, recordedAt: string }>, runtime: { cgroupV2: boolean, dockerProxy: boolean } | null } };

export type RetryReleaseResourceScopeMutationVariables = Exact<{
  rootKind: ResourceScopeRootKind;
  rootId: string | number;
}>;


export type RetryReleaseResourceScopeMutation = { retryReleaseResourceScope: { id: string, rootKind: ResourceScopeRootKind, rootId: string, rootName: string, controllerId: string, isolationMode: ResourceScopeIsolationMode, status: ResourceScopeStatus, degradeReason: string | null, releaseError: string | null, activeSessionCount: number, canRelease: boolean, canRetryRelease: boolean, resourceUnreleased: boolean, releasedAt: string | null, createdAt: string, updatedAt: string, children: Array<{ kind: ResourceScopeRootKind, id: string, name: string }>, gateways: Array<{ id: string, controllerId: string, name: string, port: number, status: string, createdAt: string, endpoint: string, resourceScopeId: string | null }>, staleBindings: Array<{ controllerId: string, controllerName: string | null, status: ResourceScopeStaleBindingStatus, error: string | null, recordedAt: string }>, runtime: { cgroupV2: boolean, dockerProxy: boolean } | null } };

export type TemplateNodeFieldsFragment = { nodeKey: string, type: WorkflowNodeType, name: string, description: string | null, stage: string, prompts: Array<string> | null, artifactTitles: Array<string> | null, dependsOn: Array<string>, requiresWorktree: boolean, linkUpstreamPullRequest: boolean, reworkSessionBehavior: WorkflowNodeSessionBehavior | null, reworkCompactOriginalContext: boolean | null, resumeSessionBehavior: WorkflowNodeSessionBehavior | null, resumeCompactOriginalContext: boolean | null, sortOrder: number | null };

export type GetWorkflowTemplatesQueryVariables = Exact<{ [key: string]: never; }>;


export type GetWorkflowTemplatesQuery = { workflowTemplates: Array<{ id: string, name: string, description: string | null, version: number, isBuiltin: boolean, createdBy: ResourceCreatedBy, resourceWorkspaceId: string | null, createdAt: string, updatedAt: string, nodes: Array<{ nodeKey: string, type: WorkflowNodeType, name: string, description: string | null, stage: string, prompts: Array<string> | null, artifactTitles: Array<string> | null, dependsOn: Array<string>, requiresWorktree: boolean, linkUpstreamPullRequest: boolean, reworkSessionBehavior: WorkflowNodeSessionBehavior | null, reworkCompactOriginalContext: boolean | null, resumeSessionBehavior: WorkflowNodeSessionBehavior | null, resumeCompactOriginalContext: boolean | null, sortOrder: number | null }> }> };

export type ConfiguredNodeFieldsFragment = { nodeKey: string, type: WorkflowNodeType, name: string, description: string | null, stage: string, prompts: Array<string> | null, artifactTitles: Array<string> | null, dependsOn: Array<string>, requiresWorktree: boolean, linkUpstreamPullRequest: boolean, reworkSessionBehavior: WorkflowNodeSessionBehavior | null, reworkCompactOriginalContext: boolean | null, resumeSessionBehavior: WorkflowNodeSessionBehavior | null, resumeCompactOriginalContext: boolean | null, sortOrder: number | null };

export type GetConfiguredWorkflowsQueryVariables = Exact<{
  controllerId?: string | number | null | undefined;
}>;


export type GetConfiguredWorkflowsQuery = { configuredWorkflows: Array<{ id: string, name: string, controllerId: string, preferredIsolationMode: WorkflowIsolationPreference, sourceTemplateId: string | null, sourceTemplateVersion: number | null, sourceKind: ConfiguredWorkflowSourceKind, sourceRepoPath: string | null, sourceWorkingDirectoryId: string | null, createdBy: ResourceCreatedBy, resourceWorkspaceId: string, createdAt: string, updatedAt: string, nodes: Array<{ nodeKey: string, type: WorkflowNodeType, name: string, description: string | null, stage: string, prompts: Array<string> | null, artifactTitles: Array<string> | null, dependsOn: Array<string>, requiresWorktree: boolean, linkUpstreamPullRequest: boolean, reworkSessionBehavior: WorkflowNodeSessionBehavior | null, reworkCompactOriginalContext: boolean | null, resumeSessionBehavior: WorkflowNodeSessionBehavior | null, resumeCompactOriginalContext: boolean | null, sortOrder: number | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null, initNewWorktree: boolean } | null }> }> };

export type RepoWorkflowTemplatesQueryVariables = Exact<{
  workingDirectoryId: string | number;
}>;


export type RepoWorkflowTemplatesQuery = { repoWorkflowTemplates: Array<{ fileName: string, name: string | null, description: string | null, nodeCount: number | null, valid: boolean, errors: Array<string>, nodes: Array<{ nodeKey: string, type: WorkflowNodeType, name: string, description: string | null, stage: string, prompts: Array<string> | null, artifactTitles: Array<string> | null, dependsOn: Array<string>, requiresWorktree: boolean, linkUpstreamPullRequest: boolean, reworkSessionBehavior: WorkflowNodeSessionBehavior | null, reworkCompactOriginalContext: boolean | null, resumeSessionBehavior: WorkflowNodeSessionBehavior | null, resumeCompactOriginalContext: boolean | null, sortOrder: number | null }> }> };

export type WorkflowInstanceListFieldsFragment = { id: string, configuredWorkflowId: string | null, controllerId: string, workingDirectoryId: string, resourceWorkspaceId: string, name: string, currentNodeNames: Array<string>, lastNodeName: string | null, lastNodeStatus: string | null, archived: boolean, unavailableReason: WorkflowInstanceUnavailableReason | null, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, createdAt: string, updatedAt: string, workingDirectory: { id: string, name: string } | null, controller: { id: string, name: string } | null, nodes: Array<{ id: string, type: WorkflowNodeType, status: WorkflowNodeStatus }> };

export type GetWorkflowInstancesQueryVariables = Exact<{
  workingDirectoryId?: string | number | null | undefined;
  controllerId?: string | number | null | undefined;
  archived?: boolean | null | undefined;
  first?: number | null | undefined;
  after?: string | null | undefined;
}>;


export type GetWorkflowInstancesQuery = { workflowInstances: { nextCursor: string | null, hasNextPage: boolean, items: Array<{ id: string, configuredWorkflowId: string | null, controllerId: string, workingDirectoryId: string, resourceWorkspaceId: string, name: string, currentNodeNames: Array<string>, lastNodeName: string | null, lastNodeStatus: string | null, archived: boolean, unavailableReason: WorkflowInstanceUnavailableReason | null, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, createdAt: string, updatedAt: string, workingDirectory: { id: string, name: string } | null, controller: { id: string, name: string } | null, nodes: Array<{ id: string, type: WorkflowNodeType, status: WorkflowNodeStatus }> }> } };

export type GetWorkflowInstanceQueryVariables = Exact<{
  id: string | number;
}>;


export type GetWorkflowInstanceQuery = { workflowInstance: { id: string, configuredWorkflowId: string | null, controllerId: string, workingDirectoryId: string, resourceWorkspaceId: string, name: string, currentNodeNames: Array<string>, lastNodeName: string | null, lastNodeStatus: string | null, archived: boolean, unavailableReason: WorkflowInstanceUnavailableReason | null, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, workflowWorktreePath: string | null, workflowWorktreeBranch: string | null, pendingInteractionSessionIds: Array<string>, createdAt: string, updatedAt: string, resourceScope: { id: string, rootKind: ResourceScopeRootKind, rootId: string, rootName: string, controllerId: string, isolationMode: ResourceScopeIsolationMode, status: ResourceScopeStatus, degradeReason: string | null, releaseError: string | null, activeSessionCount: number, canRelease: boolean, canRetryRelease: boolean, resourceUnreleased: boolean, releasedAt: string | null, createdAt: string, updatedAt: string, children: Array<{ kind: ResourceScopeRootKind, id: string, name: string }>, gateways: Array<{ id: string, controllerId: string, name: string, port: number, status: string, createdAt: string, endpoint: string, resourceScopeId: string | null }>, staleBindings: Array<{ controllerId: string, controllerName: string | null, status: ResourceScopeStaleBindingStatus, error: string | null, recordedAt: string }>, runtime: { cgroupV2: boolean, dockerProxy: boolean } | null } | null, workingDirectory: { id: string, name: string } | null, controller: { id: string, name: string } | null, nodes: Array<{ id: string, nodeKey: string, type: WorkflowNodeType, name: string, description: string | null, status: WorkflowNodeStatus, stage: string, sessionId: string | null, prefilledInput: string | null, prompts: Array<string> | null, artifactTitles: Array<string> | null, requiresWorktree: boolean | null, sortOrder: number | null, dependsOn: Array<string> | null, linkUpstreamPullRequest: boolean, reworkSessionBehavior: WorkflowNodeSessionBehavior | null, reworkCompactOriginalContext: boolean | null, resumeSessionBehavior: WorkflowNodeSessionBehavior | null, resumeCompactOriginalContext: boolean | null, createdAt: string, startedAt: string | null, reworkedAt: string | null, reworkCount: number, retryCount: number, nextRetryAt: string | null, tokenUsage: number | null, queuedAt: string | null, queuePosition: number | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null, initNewWorktree: boolean } | null, rejectInfo: { reason: string, fromNodeId: string | null, at: string } | null, failInfo: { reason: string, source: string, at: string } | null }>, blackboard: Array<{ key: string, value: string, updatedAt: string }>, blackboardTrash: Array<{ key: string, value: string, updatedAt: string }>, additionalPrompts: Array<{ key: string, value: string }>, continuationHistory: Array<{ fromControllerId: string, fromWorkingDirectoryId: string, toControllerId: string, toWorkingDirectoryId: string, at: string }>, pullRequestLinks: Array<{ pullRequestId: string, prUrl: string | null, nodeId: string, nodeName: string | null, registeredAt: string, checkRunUrl: string | null, lastSyncedCommitSha: string | null, lastSyncAt: string | null, lastSyncError: string | null }> } | null };

export type CreateWorkflowTemplateMutationVariables = Exact<{
  input: WorkflowTemplateInput;
}>;


export type CreateWorkflowTemplateMutation = { createWorkflowTemplate: { id: string, name: string, version: number, isBuiltin: boolean } };

export type UpdateWorkflowTemplateMutationVariables = Exact<{
  id: string | number;
  input: WorkflowTemplateInput;
}>;


export type UpdateWorkflowTemplateMutation = { updateWorkflowTemplate: { id: string, name: string, version: number } };

export type DeleteWorkflowTemplateMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteWorkflowTemplateMutation = { deleteWorkflowTemplate: boolean };

export type ConfigureWorkflowMutationVariables = Exact<{
  templateId: string | number;
  input: ConfigureWorkflowInput;
}>;


export type ConfigureWorkflowMutation = { configureWorkflow: { id: string, name: string, controllerId: string, preferredIsolationMode: WorkflowIsolationPreference, sourceKind: ConfiguredWorkflowSourceKind, sourceTemplateId: string | null, sourceTemplateVersion: number | null } };

export type ConfigureRepoWorkflowMutationVariables = Exact<{
  input: ConfigureRepoWorkflowInput;
}>;


export type ConfigureRepoWorkflowMutation = { configureRepoWorkflow: { id: string, name: string, controllerId: string, preferredIsolationMode: WorkflowIsolationPreference, sourceKind: ConfiguredWorkflowSourceKind, sourceRepoPath: string | null, sourceWorkingDirectoryId: string | null } };

export type UpdateConfiguredWorkflowMutationVariables = Exact<{
  id: string | number;
  input: ConfigureWorkflowInput;
}>;


export type UpdateConfiguredWorkflowMutation = { updateConfiguredWorkflow: { id: string, name: string, controllerId: string, preferredIsolationMode: WorkflowIsolationPreference, sourceKind: ConfiguredWorkflowSourceKind, sourceRepoPath: string | null, sourceWorkingDirectoryId: string | null, sourceTemplateId: string | null, sourceTemplateVersion: number | null } };

export type DeleteConfiguredWorkflowMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteConfiguredWorkflowMutation = { deleteConfiguredWorkflow: boolean };

export type DeleteWorkflowInstanceMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteWorkflowInstanceMutation = { deleteWorkflowInstance: boolean };

export type ArchiveWorkflowInstanceMutationVariables = Exact<{
  id: string | number;
  archived: boolean;
}>;


export type ArchiveWorkflowInstanceMutation = { archiveWorkflowInstance: boolean };

export type RenameWorkflowInstanceMutationVariables = Exact<{
  id: string | number;
  name: string;
}>;


export type RenameWorkflowInstanceMutation = { renameWorkflowInstance: { id: string, name: string } };

export type ContinueWorkflowInstanceMutationVariables = Exact<{
  id: string | number;
  input: ContinueWorkflowInstanceInput;
}>;


export type ContinueWorkflowInstanceMutation = { continueWorkflowInstance: { id: string, unavailableReason: WorkflowInstanceUnavailableReason | null } };

export type InstantiateWorkflowMutationVariables = Exact<{
  input: InstantiateWorkflowInput;
}>;


export type InstantiateWorkflowMutation = { instantiateWorkflow: { id: string, name: string, workingDirectoryId: string, currentNodeNames: Array<string> } };

export type CreateWorkflowFromIssueMutationVariables = Exact<{
  input: CreateWorkflowFromIssueInput;
}>;


export type CreateWorkflowFromIssueMutation = { createWorkflowFromIssue: { id: string, name: string, workingDirectoryId: string, currentNodeNames: Array<string> } };

export type UpdateWorkflowNodeMutationVariables = Exact<{
  instanceId: string | number;
  nodeId: string | number;
  input: WorkflowNodeUpdateInput;
}>;


export type UpdateWorkflowNodeMutation = { updateWorkflowNode: { id: string, status: WorkflowNodeStatus, queuedAt: string | null, queuePosition: number | null } };

export type CompleteHumanNodeMutationVariables = Exact<{
  instanceId: string | number;
  nodeId: string | number;
  input?: string | null | undefined;
}>;


export type CompleteHumanNodeMutation = { completeHumanNode: { id: string, status: WorkflowNodeStatus, queuedAt: string | null, queuePosition: number | null } };

export type RejectNodeMutationVariables = Exact<{
  instanceId: string | number;
  nodeId: string | number;
  reason: string;
}>;


export type RejectNodeMutation = { rejectNode: { id: string, status: WorkflowNodeStatus, queuedAt: string | null, queuePosition: number | null } };

export type FailWorkflowNodeMutationVariables = Exact<{
  instanceId: string | number;
  nodeId: string | number;
  reason?: string | null | undefined;
}>;


export type FailWorkflowNodeMutation = { failNode: { id: string, status: WorkflowNodeStatus, queuedAt: string | null, queuePosition: number | null, failInfo: { reason: string, source: string, at: string } | null } };

export type RestartNodeMutationVariables = Exact<{
  instanceId: string | number;
  nodeId: string | number;
  agentConfig?: AgentNodeConfigInput | null | undefined;
}>;


export type RestartNodeMutation = { restartNode: { id: string, status: WorkflowNodeStatus, queuedAt: string | null, queuePosition: number | null } };

export type SetWorkflowAdditionalPromptMutationVariables = Exact<{
  instanceId: string | number;
  key: string;
  value: string;
}>;


export type SetWorkflowAdditionalPromptMutation = { setWorkflowAdditionalPrompt: { id: string, additionalPrompts: Array<{ key: string, value: string }> } };

export type RemoveWorkflowAdditionalPromptMutationVariables = Exact<{
  instanceId: string | number;
  key: string;
}>;


export type RemoveWorkflowAdditionalPromptMutation = { removeWorkflowAdditionalPrompt: { id: string, additionalPrompts: Array<{ key: string, value: string }> } };

export type WorkgroupMemberFieldsFragment = { id: string, slug: string, kind: WorkgroupMemberKind, subject: string, statusSubject: string | null, statusDescription: string | null, state: WorkgroupMemberState, sessionId: string | null, failReason: string | null, worktreeMode: WorkgroupMemberWorktreeMode, worktreeScope: WorkgroupWorktreeScope | null, worktreePath: string | null, worktreeBranch: string | null, createdAt: string, destroyedAt: string | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null };

export type WorkgroupMemberRuntimeFieldsFragment = { statusUpdatedAt: string | null, sessionStatus: string | null, lastSessionActivityAt: string | null, idleActionCount: number, idleActionAt: string | null, idleStalled: boolean };

export type WorkgroupMemberModelFieldsFragment = { effectiveModelId: string | null, effectiveModeId: string | null, availableModels: Array<{ id: string, name: string, provider: string | null }> | null, availableModes: Array<{ id: string, name: string, description: string | null }> | null };

export type WorkgroupMessageFieldsFragment = { id: string, slug: string, subject: string, description: string, sender: string, receivers: Array<string>, unreadForHuman: boolean, delivery: WorkgroupMessageDelivery, createdAt: string };

export type WorkgroupSummaryFieldsFragment = { id: string, name: string, status: WorkgroupStatus, createdAt: string, unreadForHuman: number, memberCount: number, resourceUnreleased: boolean };

export type WorkgroupFieldsFragment = { id: string, name: string, status: WorkgroupStatus, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, controllerId: string, workspaceId: string, worktreeMode: WorktreeMode, initNewWorktree: boolean, worktreePath: string | null, worktreeBranch: string | null, worktreeCleanupState: WorkgroupWorktreeCleanupState, worktreeCleanupError: string | null, worktreeCleanupAttemptedAt: string | null, worktreeRemovedAt: string | null, createdAt: string, unreadForHuman: number, members: Array<{ id: string, slug: string, kind: WorkgroupMemberKind, subject: string, statusSubject: string | null, statusDescription: string | null, state: WorkgroupMemberState, sessionId: string | null, failReason: string | null, worktreeMode: WorkgroupMemberWorktreeMode, worktreeScope: WorkgroupWorktreeScope | null, worktreePath: string | null, worktreeBranch: string | null, createdAt: string, destroyedAt: string | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null }>, messages: Array<{ id: string, slug: string, subject: string, description: string, sender: string, receivers: Array<string>, unreadForHuman: boolean, delivery: WorkgroupMessageDelivery, createdAt: string }> };

export type WorkgroupDetailFieldsFragment = { goal: string, id: string, name: string, status: WorkgroupStatus, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, controllerId: string, workspaceId: string, worktreeMode: WorktreeMode, initNewWorktree: boolean, worktreePath: string | null, worktreeBranch: string | null, worktreeCleanupState: WorkgroupWorktreeCleanupState, worktreeCleanupError: string | null, worktreeCleanupAttemptedAt: string | null, worktreeRemovedAt: string | null, createdAt: string, unreadForHuman: number, resourceScope: { id: string, rootKind: ResourceScopeRootKind, rootId: string, rootName: string, controllerId: string, isolationMode: ResourceScopeIsolationMode, status: ResourceScopeStatus, degradeReason: string | null, releaseError: string | null, activeSessionCount: number, canRelease: boolean, canRetryRelease: boolean, resourceUnreleased: boolean, releasedAt: string | null, createdAt: string, updatedAt: string, children: Array<{ kind: ResourceScopeRootKind, id: string, name: string }>, gateways: Array<{ id: string, controllerId: string, name: string, port: number, status: string, createdAt: string, endpoint: string, resourceScopeId: string | null }>, staleBindings: Array<{ controllerId: string, controllerName: string | null, status: ResourceScopeStaleBindingStatus, error: string | null, recordedAt: string }>, runtime: { cgroupV2: boolean, dockerProxy: boolean } | null } | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null, workingDirectory: { id: string, name: string, path: string, controllerName: string | null } | null, members: Array<{ statusUpdatedAt: string | null, sessionStatus: string | null, lastSessionActivityAt: string | null, idleActionCount: number, idleActionAt: string | null, idleStalled: boolean, effectiveModelId: string | null, effectiveModeId: string | null, id: string, slug: string, kind: WorkgroupMemberKind, subject: string, statusSubject: string | null, statusDescription: string | null, state: WorkgroupMemberState, sessionId: string | null, failReason: string | null, worktreeMode: WorkgroupMemberWorktreeMode, worktreeScope: WorkgroupWorktreeScope | null, worktreePath: string | null, worktreeBranch: string | null, createdAt: string, destroyedAt: string | null, availableModels: Array<{ id: string, name: string, provider: string | null }> | null, availableModes: Array<{ id: string, name: string, description: string | null }> | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null }>, messages: Array<{ id: string, slug: string, subject: string, description: string, sender: string, receivers: Array<string>, unreadForHuman: boolean, delivery: WorkgroupMessageDelivery, createdAt: string }> };

export type WorkgroupWorktreeFieldsFragment = { id: string, memberSlug: string, subject: string, kind: WorkgroupMemberKind, memberState: WorkgroupMemberState, sessionId: string | null, sessionStatus: string | null, acpServerType: string, worktreeBranch: string | null, worktreePath: string | null, activeSessionCount: number, cleanupState: WorkgroupWorktreeCleanupState, cleanupError: string | null, cleanupAttemptedAt: string | null, removedAt: string | null, cleanupRetryable: boolean };

export type WorkgroupSharedWorktreeFieldsFragment = { worktreePath: string | null, worktreeBranch: string | null, activeSessionCount: number, cleanupState: WorkgroupWorktreeCleanupState, cleanupError: string | null, cleanupAttemptedAt: string | null, removedAt: string | null, cleanupRetryable: boolean };

export type WorkgroupSharedWorktreeDestroyResultFieldsFragment = { success: boolean, skipped: boolean, rejected: boolean, error: string | null };

export type WorkgroupWorktreeDestroyResultFieldsFragment = { destroyed: number, failed: number, skipped: number, rejected: number, results: Array<{ id: string, memberSlug: string, success: boolean, skipped: boolean, rejected: boolean, error: string | null }>, shared: { success: boolean, skipped: boolean, rejected: boolean, error: string | null } | null };

export type GetWorkgroupsQueryVariables = Exact<{
  archived?: boolean | null | undefined;
}>;


export type GetWorkgroupsQuery = { workgroups: Array<{ id: string, name: string, status: WorkgroupStatus, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, controllerId: string, workspaceId: string, worktreeMode: WorktreeMode, initNewWorktree: boolean, worktreePath: string | null, worktreeBranch: string | null, worktreeCleanupState: WorkgroupWorktreeCleanupState, worktreeCleanupError: string | null, worktreeCleanupAttemptedAt: string | null, worktreeRemovedAt: string | null, createdAt: string, unreadForHuman: number, members: Array<{ id: string, slug: string, kind: WorkgroupMemberKind, subject: string, statusSubject: string | null, statusDescription: string | null, state: WorkgroupMemberState, sessionId: string | null, failReason: string | null, worktreeMode: WorkgroupMemberWorktreeMode, worktreeScope: WorkgroupWorktreeScope | null, worktreePath: string | null, worktreeBranch: string | null, createdAt: string, destroyedAt: string | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null }>, messages: Array<{ id: string, slug: string, subject: string, description: string, sender: string, receivers: Array<string>, unreadForHuman: boolean, delivery: WorkgroupMessageDelivery, createdAt: string }> }> };

export type GetWorkgroupSummariesQueryVariables = Exact<{
  archived?: boolean | null | undefined;
}>;


export type GetWorkgroupSummariesQuery = { workgroupSummaries: Array<{ id: string, name: string, status: WorkgroupStatus, createdAt: string, unreadForHuman: number, memberCount: number, resourceUnreleased: boolean }> };

export type GetWorkgroupQueryVariables = Exact<{
  id: string | number;
}>;


export type GetWorkgroupQuery = { workgroup: { goal: string, id: string, name: string, status: WorkgroupStatus, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, controllerId: string, workspaceId: string, worktreeMode: WorktreeMode, initNewWorktree: boolean, worktreePath: string | null, worktreeBranch: string | null, worktreeCleanupState: WorkgroupWorktreeCleanupState, worktreeCleanupError: string | null, worktreeCleanupAttemptedAt: string | null, worktreeRemovedAt: string | null, createdAt: string, unreadForHuman: number, resourceScope: { id: string, rootKind: ResourceScopeRootKind, rootId: string, rootName: string, controllerId: string, isolationMode: ResourceScopeIsolationMode, status: ResourceScopeStatus, degradeReason: string | null, releaseError: string | null, activeSessionCount: number, canRelease: boolean, canRetryRelease: boolean, resourceUnreleased: boolean, releasedAt: string | null, createdAt: string, updatedAt: string, children: Array<{ kind: ResourceScopeRootKind, id: string, name: string }>, gateways: Array<{ id: string, controllerId: string, name: string, port: number, status: string, createdAt: string, endpoint: string, resourceScopeId: string | null }>, staleBindings: Array<{ controllerId: string, controllerName: string | null, status: ResourceScopeStaleBindingStatus, error: string | null, recordedAt: string }>, runtime: { cgroupV2: boolean, dockerProxy: boolean } | null } | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null, workingDirectory: { id: string, name: string, path: string, controllerName: string | null } | null, members: Array<{ statusUpdatedAt: string | null, sessionStatus: string | null, lastSessionActivityAt: string | null, idleActionCount: number, idleActionAt: string | null, idleStalled: boolean, effectiveModelId: string | null, effectiveModeId: string | null, id: string, slug: string, kind: WorkgroupMemberKind, subject: string, statusSubject: string | null, statusDescription: string | null, state: WorkgroupMemberState, sessionId: string | null, failReason: string | null, worktreeMode: WorkgroupMemberWorktreeMode, worktreeScope: WorkgroupWorktreeScope | null, worktreePath: string | null, worktreeBranch: string | null, createdAt: string, destroyedAt: string | null, availableModels: Array<{ id: string, name: string, provider: string | null }> | null, availableModes: Array<{ id: string, name: string, description: string | null }> | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null }>, messages: Array<{ id: string, slug: string, subject: string, description: string, sender: string, receivers: Array<string>, unreadForHuman: boolean, delivery: WorkgroupMessageDelivery, createdAt: string }> } | null };

export type GetWorkgroupMessageBodyQueryVariables = Exact<{
  id: string | number;
}>;


export type GetWorkgroupMessageBodyQuery = { workgroupMessageBody: { id: string, body: string } | null };

export type GetWorkgroupWorktreesQueryVariables = Exact<{
  id: string | number;
}>;


export type GetWorkgroupWorktreesQuery = { workgroupWorktrees: Array<{ id: string, memberSlug: string, subject: string, kind: WorkgroupMemberKind, memberState: WorkgroupMemberState, sessionId: string | null, sessionStatus: string | null, acpServerType: string, worktreeBranch: string | null, worktreePath: string | null, activeSessionCount: number, cleanupState: WorkgroupWorktreeCleanupState, cleanupError: string | null, cleanupAttemptedAt: string | null, removedAt: string | null, cleanupRetryable: boolean }> };

export type GetWorkgroupWorktreesOverviewQueryVariables = Exact<{
  id: string | number;
}>;


export type GetWorkgroupWorktreesOverviewQuery = { workgroupWorktrees: Array<{ id: string, memberSlug: string, subject: string, kind: WorkgroupMemberKind, memberState: WorkgroupMemberState, sessionId: string | null, sessionStatus: string | null, acpServerType: string, worktreeBranch: string | null, worktreePath: string | null, activeSessionCount: number, cleanupState: WorkgroupWorktreeCleanupState, cleanupError: string | null, cleanupAttemptedAt: string | null, removedAt: string | null, cleanupRetryable: boolean }>, workgroupSharedWorktree: { worktreePath: string | null, worktreeBranch: string | null, activeSessionCount: number, cleanupState: WorkgroupWorktreeCleanupState, cleanupError: string | null, cleanupAttemptedAt: string | null, removedAt: string | null, cleanupRetryable: boolean } | null };

export type GetWorkgroupSharedWorktreeQueryVariables = Exact<{
  id: string | number;
}>;


export type GetWorkgroupSharedWorktreeQuery = { workgroupSharedWorktree: { worktreePath: string | null, worktreeBranch: string | null, activeSessionCount: number, cleanupState: WorkgroupWorktreeCleanupState, cleanupError: string | null, cleanupAttemptedAt: string | null, removedAt: string | null, cleanupRetryable: boolean } | null };

export type ArchiveWorkgroupMutationVariables = Exact<{
  id: string | number;
  destroyWorktrees?: boolean | null | undefined;
}>;


export type ArchiveWorkgroupMutation = { archiveWorkgroup: { id: string, name: string, status: WorkgroupStatus, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, controllerId: string, workspaceId: string, worktreeMode: WorktreeMode, initNewWorktree: boolean, worktreePath: string | null, worktreeBranch: string | null, worktreeCleanupState: WorkgroupWorktreeCleanupState, worktreeCleanupError: string | null, worktreeCleanupAttemptedAt: string | null, worktreeRemovedAt: string | null, createdAt: string, unreadForHuman: number, members: Array<{ id: string, slug: string, kind: WorkgroupMemberKind, subject: string, statusSubject: string | null, statusDescription: string | null, state: WorkgroupMemberState, sessionId: string | null, failReason: string | null, worktreeMode: WorkgroupMemberWorktreeMode, worktreeScope: WorkgroupWorktreeScope | null, worktreePath: string | null, worktreeBranch: string | null, createdAt: string, destroyedAt: string | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null }>, messages: Array<{ id: string, slug: string, subject: string, description: string, sender: string, receivers: Array<string>, unreadForHuman: boolean, delivery: WorkgroupMessageDelivery, createdAt: string }> } };

export type DeleteWorkgroupMutationVariables = Exact<{
  id: string | number;
  destroyWorktrees?: boolean | null | undefined;
}>;


export type DeleteWorkgroupMutation = { deleteWorkgroup: boolean };

export type DestroyWorkgroupWorktreeMutationVariables = Exact<{
  id: string | number;
  memberId: string | number;
}>;


export type DestroyWorkgroupWorktreeMutation = { destroyWorkgroupWorktree: { destroyed: number, failed: number, skipped: number, rejected: number, results: Array<{ id: string, memberSlug: string, success: boolean, skipped: boolean, rejected: boolean, error: string | null }>, shared: { success: boolean, skipped: boolean, rejected: boolean, error: string | null } | null } };

export type DestroyWorkgroupWorktreesMutationVariables = Exact<{
  id: string | number;
}>;


export type DestroyWorkgroupWorktreesMutation = { destroyWorkgroupWorktrees: { destroyed: number, failed: number, skipped: number, rejected: number, results: Array<{ id: string, memberSlug: string, success: boolean, skipped: boolean, rejected: boolean, error: string | null }>, shared: { success: boolean, skipped: boolean, rejected: boolean, error: string | null } | null } };

export type DestroyWorkgroupSharedWorktreeMutationVariables = Exact<{
  id: string | number;
}>;


export type DestroyWorkgroupSharedWorktreeMutation = { destroyWorkgroupSharedWorktree: { success: boolean, skipped: boolean, rejected: boolean, error: string | null } };

export type CreateWorkgroupMutationVariables = Exact<{
  input: CreateWorkgroupInput;
}>;


export type CreateWorkgroupMutation = { createWorkgroup: { id: string, name: string, status: WorkgroupStatus, resourceScopeRelation: ResourceScopeRelation | null, isolationMode: ResourceScopeIsolationMode | null, resourceUnreleased: boolean, controllerId: string, workspaceId: string, worktreeMode: WorktreeMode, initNewWorktree: boolean, worktreePath: string | null, worktreeBranch: string | null, worktreeCleanupState: WorkgroupWorktreeCleanupState, worktreeCleanupError: string | null, worktreeCleanupAttemptedAt: string | null, worktreeRemovedAt: string | null, createdAt: string, unreadForHuman: number, members: Array<{ id: string, slug: string, kind: WorkgroupMemberKind, subject: string, statusSubject: string | null, statusDescription: string | null, state: WorkgroupMemberState, sessionId: string | null, failReason: string | null, worktreeMode: WorkgroupMemberWorktreeMode, worktreeScope: WorkgroupWorktreeScope | null, worktreePath: string | null, worktreeBranch: string | null, createdAt: string, destroyedAt: string | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null }>, messages: Array<{ id: string, slug: string, subject: string, description: string, sender: string, receivers: Array<string>, unreadForHuman: boolean, delivery: WorkgroupMessageDelivery, createdAt: string }> } };

export type SendWorkgroupMessageMutationVariables = Exact<{
  id: string | number;
  input: WorkgroupMessageInput;
}>;


export type SendWorkgroupMessageMutation = { sendWorkgroupMessage: { id: string, slug: string, subject: string, description: string, sender: string, receivers: Array<string>, unreadForHuman: boolean, delivery: WorkgroupMessageDelivery, createdAt: string } };

export type NudgeWorkgroupMemberMutationVariables = Exact<{
  id: string | number;
  memberId: string | number;
  note?: string | null | undefined;
}>;


export type NudgeWorkgroupMemberMutation = { nudgeWorkgroupMember: { id: string, slug: string, subject: string, description: string, sender: string, receivers: Array<string>, unreadForHuman: boolean, delivery: WorkgroupMessageDelivery, createdAt: string } };

export type SwitchWorkgroupMemberModelMutationVariables = Exact<{
  id: string | number;
  memberId: string | number;
  modelId: string;
  modeId?: string | null | undefined;
  continuePrompt?: string | null | undefined;
}>;


export type SwitchWorkgroupMemberModelMutation = { switchWorkgroupMemberModel: { id: string, slug: string, kind: WorkgroupMemberKind, subject: string, statusSubject: string | null, statusDescription: string | null, state: WorkgroupMemberState, sessionId: string | null, failReason: string | null, worktreeMode: WorkgroupMemberWorktreeMode, worktreeScope: WorkgroupWorktreeScope | null, worktreePath: string | null, worktreeBranch: string | null, createdAt: string, destroyedAt: string | null, statusUpdatedAt: string | null, sessionStatus: string | null, lastSessionActivityAt: string | null, idleActionCount: number, idleActionAt: string | null, idleStalled: boolean, effectiveModelId: string | null, effectiveModeId: string | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null, availableModels: Array<{ id: string, name: string, provider: string | null }> | null, availableModes: Array<{ id: string, name: string, description: string | null }> | null } };

export type MarkWorkgroupMessagesReadMutationVariables = Exact<{
  id: string | number;
}>;


export type MarkWorkgroupMessagesReadMutation = { markWorkgroupMessagesRead: { markedCount: number, unreadForHuman: number } };

export type DestroyWorkgroupMemberMutationVariables = Exact<{
  id: string | number;
  memberId: string | number;
}>;


export type DestroyWorkgroupMemberMutation = { destroyWorkgroupMember: { id: string, slug: string, kind: WorkgroupMemberKind, subject: string, statusSubject: string | null, statusDescription: string | null, state: WorkgroupMemberState, sessionId: string | null, failReason: string | null, worktreeMode: WorkgroupMemberWorktreeMode, worktreeScope: WorkgroupWorktreeScope | null, worktreePath: string | null, worktreeBranch: string | null, createdAt: string, destroyedAt: string | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null } };

export type RetryWorkgroupMemberMutationVariables = Exact<{
  id: string | number;
  memberId: string | number;
}>;


export type RetryWorkgroupMemberMutation = { retryWorkgroupMember: { id: string, slug: string, kind: WorkgroupMemberKind, subject: string, statusSubject: string | null, statusDescription: string | null, state: WorkgroupMemberState, sessionId: string | null, failReason: string | null, worktreeMode: WorkgroupMemberWorktreeMode, worktreeScope: WorkgroupWorktreeScope | null, worktreePath: string | null, worktreeBranch: string | null, createdAt: string, destroyedAt: string | null, statusUpdatedAt: string | null, sessionStatus: string | null, lastSessionActivityAt: string | null, idleActionCount: number, idleActionAt: string | null, idleStalled: boolean, effectiveModelId: string | null, effectiveModeId: string | null, agentConfig: { acpServerType: string, modeId: string | null, modelId: string | null } | null, availableModels: Array<{ id: string, name: string, provider: string | null }> | null, availableModes: Array<{ id: string, name: string, description: string | null }> | null } };

export type ExchangeLoginTicketMutationVariables = Exact<{
  ticket: string;
}>;


export type ExchangeLoginTicketMutation = { exchangeLoginTicket: { token: string, user: { id: string, name: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } } } };

export type LoginMutationVariables = Exact<{
  username: string;
  password: string;
}>;


export type LoginMutation = { login: { token: string, user: { id: string, name: string, tenant: { id: string, name: string, type: TenantType, memberCount: number } } } };
