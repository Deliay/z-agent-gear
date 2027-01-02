export type Maybe<T> = T | null;
export type InputMaybe<T> = Maybe<T>;
/** All built-in and custom scalars, mapped to their actual values */
export type Scalars = {
  ID: { input: string; output: string; }
  String: { input: string; output: string; }
  Boolean: { input: boolean; output: boolean; }
  Int: { input: number; output: number; }
  Float: { input: number; output: number; }
  JSON: { input: unknown; output: unknown; }
};

export type AccountSummary = {
  __typename?: 'AccountSummary';
  name: Scalars['String']['output'];
  userId: Scalars['ID']['output'];
  username: Scalars['String']['output'];
};

export type AcpCapability = {
  __typename?: 'AcpCapability';
  available: Scalars['Boolean']['output'];
  checkedAt?: Maybe<Scalars['String']['output']>;
  displayName: Scalars['String']['output'];
  protocolMode: HarnessProtocolMode;
  tuiAttachAvailable: Scalars['Boolean']['output'];
  type: Scalars['String']['output'];
  version?: Maybe<Scalars['String']['output']>;
};

export type AcpMessage = {
  __typename?: 'AcpMessage';
  checkpointId?: Maybe<Scalars['ID']['output']>;
  content: Scalars['JSON']['output'];
  createdAt: Scalars['String']['output'];
  direction: AcpMessageDirection;
  id: Scalars['ID']['output'];
  messageId?: Maybe<Scalars['String']['output']>;
  metadata?: Maybe<Scalars['String']['output']>;
  reverted: Scalars['Boolean']['output'];
  sessionId: Scalars['ID']['output'];
  subagentId?: Maybe<Scalars['String']['output']>;
  subagentPath: Array<Scalars['String']['output']>;
  type: AcpMessageType;
};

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

export type AcpModeOption = {
  __typename?: 'AcpModeOption';
  description?: Maybe<Scalars['String']['output']>;
  id: Scalars['String']['output'];
  name: Scalars['String']['output'];
};

export type AcpModelOption = {
  __typename?: 'AcpModelOption';
  id: Scalars['String']['output'];
  name: Scalars['String']['output'];
  provider?: Maybe<Scalars['String']['output']>;
};

export type AcpServerOptions = {
  __typename?: 'AcpServerOptions';
  currentModeId?: Maybe<Scalars['String']['output']>;
  currentModelId?: Maybe<Scalars['String']['output']>;
  models: Array<AcpModelOption>;
  modes: Array<AcpModeOption>;
  probedAt?: Maybe<Scalars['String']['output']>;
};

export type AcpServerType =
  | 'claude_code'
  | 'codex'
  | 'deepseek_harness'
  | 'gemini_cli'
  | 'github_copilot'
  | 'kimi_code'
  | 'mimo_code'
  | 'opencode';

export type AgentCapabilitySnapshot = {
  __typename?: 'AgentCapabilitySnapshot';
  agentInfo?: Maybe<AgentInfo>;
  features: Array<AgentFeatureSupport>;
  protocolVersion?: Maybe<Scalars['Int']['output']>;
  raw?: Maybe<Scalars['JSON']['output']>;
};

export type AgentFeatureStatus =
  | 'partial'
  | 'supported'
  | 'unsupported';

export type AgentFeatureSupport = {
  __typename?: 'AgentFeatureSupport';
  detail?: Maybe<Scalars['String']['output']>;
  id: Scalars['String']['output'];
  status: AgentFeatureStatus;
};

export type AgentGearVersion = {
  __typename?: 'AgentGearVersion';
  currentVersion?: Maybe<Scalars['String']['output']>;
  latestVersion?: Maybe<Scalars['String']['output']>;
  upgradeAvailable: Scalars['Boolean']['output'];
};

export type AgentInfo = {
  __typename?: 'AgentInfo';
  name: Scalars['String']['output'];
  version?: Maybe<Scalars['String']['output']>;
};

export type AgentMode = {
  __typename?: 'AgentMode';
  description?: Maybe<Scalars['String']['output']>;
  id: Scalars['String']['output'];
  name: Scalars['String']['output'];
};

export type AgentModel = {
  __typename?: 'AgentModel';
  id: Scalars['String']['output'];
  name: Scalars['String']['output'];
  provider?: Maybe<Scalars['String']['output']>;
};

export type AgentModelInfo = {
  __typename?: 'AgentModelInfo';
  basis?: Maybe<Scalars['String']['output']>;
  group?: Maybe<Scalars['String']['output']>;
  id: Scalars['String']['output'];
  name: Scalars['String']['output'];
  provider?: Maybe<Scalars['String']['output']>;
  source?: Maybe<AgentModelSource>;
  sourceProvider?: Maybe<Scalars['String']['output']>;
};

export type AgentModelSource =
  | 'agent'
  | 'custom'
  | 'platform'
  | 'unknown';

export type AgentNodeConfig = {
  __typename?: 'AgentNodeConfig';
  acpServerType: Scalars['String']['output'];
  initNewWorktree: Scalars['Boolean']['output'];
  modeId?: Maybe<Scalars['String']['output']>;
  modelId?: Maybe<Scalars['String']['output']>;
};

export type AgentNodeConfigInput = {
  acpServerType: Scalars['String']['input'];
  initNewWorktree: Scalars['Boolean']['input'];
  modeId?: InputMaybe<Scalars['String']['input']>;
  modelId?: InputMaybe<Scalars['String']['input']>;
};

export type AuthMethodInfo = {
  __typename?: 'AuthMethodInfo';
  description?: Maybe<Scalars['String']['output']>;
  id: Scalars['String']['output'];
  kind?: Maybe<AuthMethodKind>;
  name?: Maybe<Scalars['String']['output']>;
  url?: Maybe<Scalars['String']['output']>;
};

export type AuthMethodKind =
  | 'agent'
  | 'env_var'
  | 'terminal';

export type AuthPayload = {
  __typename?: 'AuthPayload';
  token: Scalars['String']['output'];
  user: User;
};

export type AuthProviderInfo = {
  __typename?: 'AuthProviderInfo';
  displayName: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  type: AuthProviderType;
};

export type AuthProviderType =
  | 'github_oauth'
  | 'oidc';

export type AuthenticateSessionPayload = {
  __typename?: 'AuthenticateSessionPayload';
  authRequired?: Maybe<Scalars['Boolean']['output']>;
  error?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type AutomationBotSessionStrategy =
  | 'ALWAYS_NEW'
  | 'REUSE_LATEST';

export type AutomationBotTargetConfig = {
  __typename?: 'AutomationBotTargetConfig';
  botId: Scalars['ID']['output'];
  botName?: Maybe<Scalars['String']['output']>;
  sessionStrategy: AutomationBotSessionStrategy;
};

export type AutomationBotTargetConfigInput = {
  botId: Scalars['ID']['input'];
  sessionStrategy?: InputMaybe<AutomationBotSessionStrategy>;
};

export type AutomationCreatedResourceType =
  | 'BOT_SESSION'
  | 'SESSION'
  | 'WORKFLOW_INSTANCE'
  | 'WORKGROUP';

export type AutomationRun = {
  __typename?: 'AutomationRun';
  createdAt: Scalars['String']['output'];
  createdResourceId?: Maybe<Scalars['ID']['output']>;
  createdResourceType?: Maybe<AutomationCreatedResourceType>;
  dedupeKey?: Maybe<Scalars['String']['output']>;
  durationMs?: Maybe<Scalars['Int']['output']>;
  error?: Maybe<Scalars['String']['output']>;
  errorCode?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  source: AutomationRunSource;
  sourceSummary: Scalars['String']['output'];
  status: AutomationRunStatus;
  triggerId: Scalars['ID']['output'];
  workspaceId: Scalars['ID']['output'];
};

export type AutomationRunConnection = {
  __typename?: 'AutomationRunConnection';
  hasNextPage: Scalars['Boolean']['output'];
  items: Array<AutomationRun>;
  nextCursor?: Maybe<Scalars['String']['output']>;
};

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

export type AutomationSessionTargetConfig = {
  __typename?: 'AutomationSessionTargetConfig';
  acpServerType: Scalars['String']['output'];
  controllerId: Scalars['ID']['output'];
  controllerName?: Maybe<Scalars['String']['output']>;
  initNewWorktree: Scalars['Boolean']['output'];
  modeId?: Maybe<Scalars['String']['output']>;
  modelId?: Maybe<Scalars['String']['output']>;
  systemPrompt?: Maybe<Scalars['String']['output']>;
  titleTemplate?: Maybe<Scalars['String']['output']>;
  workingDirectoryId: Scalars['ID']['output'];
  workingDirectoryName?: Maybe<Scalars['String']['output']>;
};

export type AutomationSessionTargetConfigInput = {
  acpServerType: Scalars['String']['input'];
  controllerId: Scalars['ID']['input'];
  initNewWorktree?: InputMaybe<Scalars['Boolean']['input']>;
  modeId?: InputMaybe<Scalars['String']['input']>;
  modelId?: InputMaybe<Scalars['String']['input']>;
  systemPrompt?: InputMaybe<Scalars['String']['input']>;
  titleTemplate?: InputMaybe<Scalars['String']['input']>;
  workingDirectoryId: Scalars['ID']['input'];
};

export type AutomationSignatureFormat =
  | 'BASE64'
  | 'HEX'
  | 'SHA256_HEX_PREFIXED';

export type AutomationTargetConfig = {
  __typename?: 'AutomationTargetConfig';
  bot?: Maybe<AutomationBotTargetConfig>;
  session?: Maybe<AutomationSessionTargetConfig>;
  workflow?: Maybe<AutomationWorkflowTargetConfig>;
  workgroup?: Maybe<AutomationWorkgroupTargetConfig>;
};

export type AutomationTargetConfigInput = {
  bot?: InputMaybe<AutomationBotTargetConfigInput>;
  session?: InputMaybe<AutomationSessionTargetConfigInput>;
  workflow?: InputMaybe<AutomationWorkflowTargetConfigInput>;
  workgroup?: InputMaybe<AutomationWorkgroupTargetConfigInput>;
};

export type AutomationTargetKind =
  | 'BOT'
  | 'SESSION'
  | 'WORKFLOW'
  | 'WORKGROUP';

export type AutomationTrigger = {
  __typename?: 'AutomationTrigger';
  authMode?: Maybe<AutomationWebhookAuthMode>;
  cooldownSec: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  createdByUserId: Scalars['ID']['output'];
  cronExpr?: Maybe<Scalars['String']['output']>;
  dedupeKeyExpr?: Maybe<Scalars['String']['output']>;
  dedupeWindowSec: Scalars['Int']['output'];
  description?: Maybe<Scalars['String']['output']>;
  enabled: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  kind: AutomationTriggerKind;
  lastRunStatus?: Maybe<AutomationRunStatus>;
  lastTriggeredAt?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  nextRunAt?: Maybe<Scalars['String']['output']>;
  payloadTemplate?: Maybe<Scalars['String']['output']>;
  rateLimitPerMinute?: Maybe<Scalars['Int']['output']>;
  signatureFormat?: Maybe<AutomationSignatureFormat>;
  signatureHeader?: Maybe<Scalars['String']['output']>;
  targetConfig: AutomationTargetConfig;
  targetKind: AutomationTargetKind;
  timezone?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['String']['output'];
  webhookSecretHint?: Maybe<Scalars['String']['output']>;
  webhookSecretSet: Scalars['Boolean']['output'];
  webhookUrl?: Maybe<Scalars['String']['output']>;
  workspaceId: Scalars['ID']['output'];
};

export type AutomationTriggerKind =
  | 'CRON'
  | 'WEBHOOK';

export type AutomationWebhookAuthMode =
  | 'BEARER_TOKEN'
  | 'HMAC_SHA256';

export type AutomationWebhookPreset = {
  __typename?: 'AutomationWebhookPreset';
  authMode: AutomationWebhookAuthMode;
  cooldownSec: Scalars['Int']['output'];
  dedupeKeyExpr?: Maybe<Scalars['String']['output']>;
  dedupeWindowSec: Scalars['Int']['output'];
  description: Scalars['String']['output'];
  key: Scalars['String']['output'];
  label: Scalars['String']['output'];
  payloadTemplate: Scalars['String']['output'];
  samplePayloadJson: Scalars['String']['output'];
  signatureFormat?: Maybe<AutomationSignatureFormat>;
  signatureHeader: Scalars['String']['output'];
};

export type AutomationWorkflowTargetConfig = {
  __typename?: 'AutomationWorkflowTargetConfig';
  autoCompleteFirstHumanNode: Scalars['Boolean']['output'];
  configuredWorkflowId: Scalars['ID']['output'];
  configuredWorkflowName?: Maybe<Scalars['String']['output']>;
  createWorkflowWorktree: Scalars['Boolean']['output'];
  instanceNameTemplate?: Maybe<Scalars['String']['output']>;
  workingDirectoryId: Scalars['ID']['output'];
  workingDirectoryName?: Maybe<Scalars['String']['output']>;
};

export type AutomationWorkflowTargetConfigInput = {
  autoCompleteFirstHumanNode?: InputMaybe<Scalars['Boolean']['input']>;
  configuredWorkflowId: Scalars['ID']['input'];
  createWorkflowWorktree?: InputMaybe<Scalars['Boolean']['input']>;
  instanceNameTemplate?: InputMaybe<Scalars['String']['input']>;
  workingDirectoryId: Scalars['ID']['input'];
};

export type AutomationWorkgroupDelivery =
  | 'INTERRUPT'
  | 'QUEUE';

export type AutomationWorkgroupTargetConfig = {
  __typename?: 'AutomationWorkgroupTargetConfig';
  delivery: AutomationWorkgroupDelivery;
  receiverSlugs?: Maybe<Array<Scalars['String']['output']>>;
  subjectTemplate?: Maybe<Scalars['String']['output']>;
  workgroupId: Scalars['ID']['output'];
  workgroupName?: Maybe<Scalars['String']['output']>;
};

export type AutomationWorkgroupTargetConfigInput = {
  delivery?: InputMaybe<AutomationWorkgroupDelivery>;
  receiverSlugs?: InputMaybe<Array<Scalars['String']['input']>>;
  subjectTemplate?: InputMaybe<Scalars['String']['input']>;
  workgroupId: Scalars['ID']['input'];
};

export type BillingAccount = {
  __typename?: 'BillingAccount';
  availableBalance: Scalars['Float']['output'];
  cashBalance: Scalars['Float']['output'];
  createdAt: Scalars['String']['output'];
  creditLimit: Scalars['Float']['output'];
  frozenAmount: Scalars['Float']['output'];
  giftBalance: Scalars['Float']['output'];
  id: Scalars['ID']['output'];
  insufficientSince?: Maybe<Scalars['String']['output']>;
  ledgerCount: Scalars['Int']['output'];
  ownerId: Scalars['ID']['output'];
  ownerName: Scalars['String']['output'];
  ownerType: BillingOwnerType;
  status: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
};

export type BillingApiCall = {
  __typename?: 'BillingApiCall';
  accountId: Scalars['ID']['output'];
  cachedInputTokens: Scalars['Int']['output'];
  cost: Scalars['Float']['output'];
  estimated: Scalars['Boolean']['output'];
  finishedAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  inputTokens: Scalars['Int']['output'];
  invoiceSeq?: Maybe<Scalars['Int']['output']>;
  modelId: Scalars['String']['output'];
  modelName: Scalars['String']['output'];
  outputTokens: Scalars['Int']['output'];
  requestId: Scalars['String']['output'];
  startedAt: Scalars['String']['output'];
  status: Scalars['String']['output'];
};

export type BillingApiKey = {
  __typename?: 'BillingApiKey';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  keyPrefix: Scalars['String']['output'];
  lastUsedAt?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  status: Scalars['String']['output'];
};

export type BillingApiKeyPayload = {
  __typename?: 'BillingApiKeyPayload';
  apiKey: BillingApiKey;
  secret: Scalars['String']['output'];
};

export type BillingCategory =
  | 'container'
  | 'manual'
  | 'model'
  | 'storage';

export type BillingInvoice = {
  __typename?: 'BillingInvoice';
  accountId: Scalars['ID']['output'];
  amount: Scalars['Float']['output'];
  balanceAfter: Scalars['Float']['output'];
  category: BillingCategory;
  createdAt: Scalars['String']['output'];
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  items: Array<InvoiceItem>;
  receiptId?: Maybe<Scalars['ID']['output']>;
  refId?: Maybe<Scalars['String']['output']>;
  refType?: Maybe<Scalars['String']['output']>;
  seq: Scalars['Int']['output'];
  type: BillingLedgerType;
};

export type BillingLedgerType =
  | 'adjust'
  | 'charge'
  | 'recharge';

export type BillingOwnerType =
  | 'admin_user'
  | 'front_user'
  | 'tenant';

export type BillingReceipt = {
  __typename?: 'BillingReceipt';
  accountId: Scalars['ID']['output'];
  amount: Scalars['Float']['output'];
  balanceAfter: Scalars['Float']['output'];
  id: Scalars['ID']['output'];
  invoiceId: Scalars['ID']['output'];
  issuedAt: Scalars['String']['output'];
  receiptNo: Scalars['String']['output'];
};

export type BillingRollup = {
  __typename?: 'BillingRollup';
  bucketStart: Scalars['String']['output'];
  chargeCount: Scalars['Int']['output'];
  chargeTotal: Scalars['Float']['output'];
  rechargeTotal: Scalars['Float']['output'];
};

export type BillingRollupGranularity =
  | 'day'
  | 'hour'
  | 'minute';

export type BindRemoteMcpServerInput = {
  headers?: InputMaybe<Array<HeaderInput>>;
  name: Scalars['String']['input'];
  url: Scalars['String']['input'];
};

export type BindRemoteMcpServerResult = {
  __typename?: 'BindRemoteMcpServerResult';
  server: McpServer;
};

export type BlackboardEntry = {
  __typename?: 'BlackboardEntry';
  key: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
  value: Scalars['String']['output'];
};

export type Bot = {
  __typename?: 'Bot';
  autoDistillMemory: Scalars['Boolean']['output'];
  autoWakeCloudHost: Scalars['Boolean']['output'];
  avatar?: Maybe<Scalars['String']['output']>;
  controllerId?: Maybe<Scalars['ID']['output']>;
  controllerName?: Maybe<Scalars['String']['output']>;
  controllerOnline?: Maybe<Scalars['Boolean']['output']>;
  createdAt: Scalars['String']['output'];
  defaultHarnessKey?: Maybe<Scalars['String']['output']>;
  defaultModeId?: Maybe<Scalars['String']['output']>;
  defaultModelId?: Maybe<Scalars['ID']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  enabledToolGroups: Array<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  memorySyncedAt?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  runtimeMode: BotRuntimeMode;
  scope: BotScope;
  slug: Scalars['String']['output'];
  soulMarkdown: Scalars['String']['output'];
  soulSyncedAt?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['String']['output'];
  workingDirectoryId?: Maybe<Scalars['ID']['output']>;
  workingDirectoryName?: Maybe<Scalars['String']['output']>;
  workspaceId: Scalars['ID']['output'];
};

export type BotImChannelBinding = {
  __typename?: 'BotImChannelBinding';
  appConnectionId: Scalars['ID']['output'];
  appName: Scalars['String']['output'];
  botId: Scalars['ID']['output'];
  channelId: Scalars['String']['output'];
  channelName?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  createdByUserId: Scalars['ID']['output'];
  enabled: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  lastMessageAt?: Maybe<Scalars['String']['output']>;
  platform: ImPlatform;
  redactSensitiveContent: Scalars['Boolean']['output'];
  routeType: ImChannelRouteType;
  updatedAt: Scalars['String']['output'];
  workspaceId: Scalars['ID']['output'];
};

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

export type BotToolGroupMeta = {
  __typename?: 'BotToolGroupMeta';
  defaultEnabled: Scalars['Boolean']['output'];
  description: Scalars['String']['output'];
  key: Scalars['String']['output'];
  label: Scalars['String']['output'];
  reserved: Scalars['Boolean']['output'];
};

export type CancelSessionTerminalPayload = {
  __typename?: 'CancelSessionTerminalPayload';
  errorCode?: Maybe<SessionTerminalCancelErrorCode>;
  message?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  terminal?: Maybe<SessionTerminal>;
};

export type CheckpointFileChangeType =
  | 'added'
  | 'deleted'
  | 'modified';

export type CheckpointRevertFile = {
  __typename?: 'CheckpointRevertFile';
  changeType: CheckpointFileChangeType;
  path: Scalars['String']['output'];
};

export type CheckpointRevertMode =
  | 'CODE_AND_CONVERSATION'
  | 'CODE_ONLY';

export type CheckpointRevertPreview = {
  __typename?: 'CheckpointRevertPreview';
  addedCount: Scalars['Int']['output'];
  commitsSince: Scalars['Int']['output'];
  deletedCount: Scalars['Int']['output'];
  files: Array<CheckpointRevertFile>;
  headAdvanced: Scalars['Boolean']['output'];
  modifiedCount: Scalars['Int']['output'];
  partial: Scalars['Boolean']['output'];
  skippedPaths: Array<Scalars['String']['output']>;
};

export type CliAttentionRequestData = {
  __typename?: 'CliAttentionRequestData';
  attentionSeq: Scalars['Int']['output'];
  message: Scalars['String']['output'];
  sessionId: Scalars['ID']['output'];
};

export type CloudHost = {
  __typename?: 'CloudHost';
  activeSessionCount: Scalars['Int']['output'];
  agentGearVersion: CloudHostAgentGearVersion;
  containerDisplayName: Scalars['String']['output'];
  containerId?: Maybe<Scalars['String']['output']>;
  containerKey: Scalars['String']['output'];
  controllerId: Scalars['ID']['output'];
  createdAt: Scalars['String']['output'];
  defaultSessionId?: Maybe<Scalars['ID']['output']>;
  defaultWorkingDirectory: Scalars['String']['output'];
  /** @deprecated use defaultWorkingDirectory */
  defaultWorkspace: Scalars['String']['output'];
  deletedAt?: Maybe<Scalars['String']['output']>;
  failureReason?: Maybe<Scalars['String']['output']>;
  githubAccountId?: Maybe<Scalars['ID']['output']>;
  harnessKeys: Array<Scalars['String']['output']>;
  /** @deprecated use harnessKeys */
  harnessTypes: Array<HarnessType>;
  hasDefaultWorkingDirectory: Scalars['Boolean']['output'];
  /** @deprecated use hasDefaultWorkingDirectory */
  hasDefaultWorkspace: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  readyAt?: Maybe<Scalars['String']['output']>;
  spec?: Maybe<CloudHostSpec>;
  status: CloudHostStatus;
  stoppedAt?: Maybe<Scalars['String']['output']>;
  storage?: Maybe<CloudStorageSummary>;
  storageRestoring: Scalars['Boolean']['output'];
  workingDirectoryId?: Maybe<Scalars['ID']['output']>;
  workloadInstalling?: Maybe<Scalars['String']['output']>;
  workspaceId: Scalars['ID']['output'];
};

export type CloudHostAgentGearUpgradeResult = {
  __typename?: 'CloudHostAgentGearUpgradeResult';
  accepted: Scalars['Boolean']['output'];
};

export type CloudHostAgentGearVersion = {
  __typename?: 'CloudHostAgentGearVersion';
  autoUpdateIntervalMinutes: Scalars['Int']['output'];
  currentVersion?: Maybe<Scalars['String']['output']>;
  latestVersion?: Maybe<Scalars['String']['output']>;
  upgradeAvailable: Scalars['Boolean']['output'];
};

export type CloudHostBillingQuote = {
  __typename?: 'CloudHostBillingQuote';
  availableBalance?: Maybe<Scalars['Float']['output']>;
  createCredits: Scalars['Float']['output'];
  /** @deprecated 新版云容器按规格小时计费，仅旧版云容器详情保留展示 */
  perMinuteCredits: Scalars['Float']['output'];
};

export type CloudHostCapabilities = {
  __typename?: 'CloudHostCapabilities';
  containerOptions: Array<CloudHostContainerOption>;
  enabled: Scalars['Boolean']['output'];
  harnessOptions: Array<CloudHostHarnessOption>;
  /** @deprecated use harnessOptions */
  supportedHarnesses: Array<Scalars['String']['output']>;
};

export type CloudHostContainerOption = {
  __typename?: 'CloudHostContainerOption';
  containerKey: Scalars['String']['output'];
  displayName: Scalars['String']['output'];
  isDefault: Scalars['Boolean']['output'];
  isPreset: Scalars['Boolean']['output'];
  workloadId: Scalars['ID']['output'];
};

export type CloudHostHarnessOption = {
  __typename?: 'CloudHostHarnessOption';
  available: Scalars['Boolean']['output'];
  containerKey?: Maybe<Scalars['String']['output']>;
  displayName: Scalars['String']['output'];
  harnessKey: Scalars['String']['output'];
  source: HarnessConfigSource;
};

export type CloudHostIssuesLabelCleanupResult = {
  __typename?: 'CloudHostIssuesLabelCleanupResult';
  deleted: Array<Scalars['String']['output']>;
  failed: Array<Scalars['String']['output']>;
};

export type CloudHostIssuesLinkage = {
  __typename?: 'CloudHostIssuesLinkage';
  configuredWorkflowId: Scalars['ID']['output'];
  configuredWorkflowName: Scalars['String']['output'];
  controllerId: Scalars['ID']['output'];
  /** @deprecated use workingDirectoryId */
  controllerWorkspaceId?: Maybe<Scalars['ID']['output']>;
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  labelName: Scalars['String']['output'];
  repoFullNames: Array<Scalars['String']['output']>;
  updatedAt: Scalars['String']['output'];
  workingDirectoryId?: Maybe<Scalars['ID']['output']>;
};

export type CloudHostIssuesLinkageInput = {
  configuredWorkflowId: Scalars['ID']['input'];
  controllerId: Scalars['ID']['input'];
  /** @deprecated use workingDirectoryId */
  controllerWorkspaceId?: InputMaybe<Scalars['ID']['input']>;
  labelName: Scalars['String']['input'];
  repoFullNames: Array<Scalars['String']['input']>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
};

export type CloudHostSessionSummary = {
  __typename?: 'CloudHostSessionSummary';
  acpServerType: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  status: Scalars['String']['output'];
  title: Scalars['String']['output'];
};

export type CloudHostSetupKind =
  | 'GITHUB_SETUP'
  | 'INSTALL_WORKLOAD';

export type CloudHostSetupOperation = {
  __typename?: 'CloudHostSetupOperation';
  createdAt: Scalars['String']['output'];
  error?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  kind: CloudHostSetupKind;
  sessionId?: Maybe<Scalars['ID']['output']>;
  status: CloudHostSetupStatus;
  steps: Array<CloudHostSetupStep>;
  updatedAt: Scalars['String']['output'];
};

export type CloudHostSetupStatus =
  | 'FAILED'
  | 'RUNNING'
  | 'SUCCEEDED';

export type CloudHostSetupStep = {
  __typename?: 'CloudHostSetupStep';
  detail?: Maybe<Scalars['String']['output']>;
  key: Scalars['String']['output'];
  status: CloudHostSetupStepStatus;
};

export type CloudHostSetupStepStatus =
  | 'FAILED'
  | 'PENDING'
  | 'RUNNING'
  | 'SKIPPED'
  | 'SUCCEEDED';

export type CloudHostSpec = {
  __typename?: 'CloudHostSpec';
  cpu: Scalars['Int']['output'];
  ephemeralStorageGi: Scalars['Int']['output'];
  hourlyCredits: Scalars['Float']['output'];
  id: Scalars['ID']['output'];
  isPreset: Scalars['Boolean']['output'];
  memoryGi: Scalars['Int']['output'];
  name: Scalars['String']['output'];
  unlimited: Scalars['Boolean']['output'];
};

export type CloudHostSpecBillingQuote = {
  __typename?: 'CloudHostSpecBillingQuote';
  availableBalance?: Maybe<Scalars['Float']['output']>;
  hourlyCredits: Scalars['Float']['output'];
  tiers: Array<CloudHostSpecQuoteTier>;
};

export type CloudHostSpecQuoteTier = {
  __typename?: 'CloudHostSpecQuoteTier';
  amountCredits: Scalars['Float']['output'];
  label: Scalars['String']['output'];
};

export type CloudHostStatus =
  | 'FAILED'
  | 'RUNNING'
  | 'STARTING'
  | 'STOPPED'
  | 'STOPPING';

export type CloudHostStopImpact = {
  __typename?: 'CloudHostStopImpact';
  activeSessionCount: Scalars['Int']['output'];
  sessions: Array<CloudHostSessionSummary>;
  sessionsWillBeLost: Scalars['Boolean']['output'];
  storage?: Maybe<CloudStorageSummary>;
};

export type CloudHostWorkloadDependency = {
  __typename?: 'CloudHostWorkloadDependency';
  displayName: Scalars['String']['output'];
  name: Scalars['String']['output'];
  workloadId: Scalars['ID']['output'];
  workloadKind: CloudWorkloadKind;
};

export type CloudHostWorkloadItem = {
  __typename?: 'CloudHostWorkloadItem';
  containerKey?: Maybe<Scalars['String']['output']>;
  dependsOnWorkloadIds: Array<Scalars['ID']['output']>;
  dependsOnWorkloads: Array<CloudHostWorkloadDependency>;
  displayName: Scalars['String']['output'];
  harnessKey?: Maybe<Scalars['String']['output']>;
  installed: Scalars['Boolean']['output'];
  installedAt?: Maybe<Scalars['String']['output']>;
  isPreset: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  paramSchema: Scalars['JSON']['output'];
  presetKey?: Maybe<Scalars['String']['output']>;
  source?: Maybe<Scalars['String']['output']>;
  workloadId: Scalars['ID']['output'];
  workloadKind: CloudWorkloadKind;
};

export type CloudStorage = {
  __typename?: 'CloudStorage';
  archiveSpace: CloudStorageArchiveSpace;
  attachedAt?: Maybe<Scalars['String']['output']>;
  attachedCloudHostId?: Maybe<Scalars['ID']['output']>;
  attachedCloudHostName?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  createdBy: CloudStorageCreator;
  currentArchive?: Maybe<CloudStorageArchive>;
  currentRestore?: Maybe<CloudStorageRestore>;
  destroyedAt?: Maybe<Scalars['String']['output']>;
  failureReason?: Maybe<Scalars['String']['output']>;
  forkedFromStorageId?: Maybe<Scalars['ID']['output']>;
  hourlyCredits: Scalars['Float']['output'];
  hourlyCreditsArchived: Scalars['Float']['output'];
  hourlyCreditsFull: Scalars['Float']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  sizeGi: Scalars['Int']['output'];
  status: CloudStorageStatus;
  usageBytes?: Maybe<Scalars['Float']['output']>;
  usageUpdatedAt?: Maybe<Scalars['String']['output']>;
};

export type CloudStorageArchive = {
  __typename?: 'CloudStorageArchive';
  cloudHostId?: Maybe<Scalars['ID']['output']>;
  cloudHostName?: Maybe<Scalars['String']['output']>;
  failureReason?: Maybe<Scalars['String']['output']>;
  fileName: Scalars['String']['output'];
  finishedAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  sourcePvcReleased?: Maybe<Scalars['Boolean']['output']>;
  startedAt?: Maybe<Scalars['String']['output']>;
  status: CloudStorageArchiveStatus;
  usageBytes?: Maybe<Scalars['Float']['output']>;
};

export type CloudStorageArchiveSpace = {
  __typename?: 'CloudStorageArchiveSpace';
  capacityGi: Scalars['Int']['output'];
  usedGi?: Maybe<Scalars['Float']['output']>;
};

export type CloudStorageArchiveStatus =
  | 'FAILED'
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCEEDED';

export type CloudStorageBillingQuote = {
  __typename?: 'CloudStorageBillingQuote';
  archived: CloudStorageRateQuote;
  availableBalance?: Maybe<Scalars['Float']['output']>;
  full: CloudStorageRateQuote;
  sizeGi: Scalars['Int']['output'];
};

export type CloudStorageCapabilities = {
  __typename?: 'CloudStorageCapabilities';
  enabled: Scalars['Boolean']['output'];
};

export type CloudStorageCreator = {
  __typename?: 'CloudStorageCreator';
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
};

export type CloudStoragePriceTier = {
  __typename?: 'CloudStoragePriceTier';
  amountCredits: Scalars['Float']['output'];
  label: Scalars['String']['output'];
};

export type CloudStorageRateQuote = {
  __typename?: 'CloudStorageRateQuote';
  hourlyCredits: Scalars['Float']['output'];
  tiers: Array<CloudStoragePriceTier>;
};

export type CloudStorageRestore = {
  __typename?: 'CloudStorageRestore';
  failureReason?: Maybe<Scalars['String']['output']>;
  finishedAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  startedAt?: Maybe<Scalars['String']['output']>;
  status: CloudStorageRestoreStatus;
};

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

export type CloudStorageSummary = {
  __typename?: 'CloudStorageSummary';
  hourlyCredits: Scalars['Float']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  sizeGi: Scalars['Int']['output'];
  status: CloudStorageStatus;
  usageBytes?: Maybe<Scalars['Float']['output']>;
};

export type CloudWorkloadKind =
  | 'CONTAINER'
  | 'HARNESS'
  | 'STANDARD';

export type CommitChangesPayload = {
  __typename?: 'CommitChangesPayload';
  code?: Maybe<GitErrorCode>;
  commitSha?: Maybe<Scalars['String']['output']>;
  error?: Maybe<Scalars['String']['output']>;
  status?: Maybe<SessionGitStatus>;
  success: Scalars['Boolean']['output'];
};

/** 成员级提交人设置 */
export type CommitSettings = {
  __typename?: 'CommitSettings';
  commitWithBot: Scalars['Boolean']['output'];
  committerType: CommitterType;
  customEmail?: Maybe<Scalars['String']['output']>;
  customName?: Maybe<Scalars['String']['output']>;
};

export type CommitSettingsInput = {
  commitWithBot?: InputMaybe<Scalars['Boolean']['input']>;
  committerType: CommitterType;
  customEmail?: InputMaybe<Scalars['String']['input']>;
  customName?: InputMaybe<Scalars['String']['input']>;
};

export type CommitterType =
  | 'CUSTOM'
  | 'UNSET';

export type ConfigScope =
  | 'global'
  | 'user';

export type ConfigureRepoWorkflowInput = {
  fileName: Scalars['String']['input'];
  name: Scalars['String']['input'];
  nodes: Array<ConfiguredWorkflowNodeInput>;
  preferredIsolationMode?: InputMaybe<WorkflowIsolationPreference>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  /** @deprecated use workingDirectoryId */
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};

export type ConfigureWorkflowInput = {
  controllerId: Scalars['ID']['input'];
  name: Scalars['String']['input'];
  nodes: Array<ConfiguredWorkflowNodeInput>;
  preferredIsolationMode?: InputMaybe<WorkflowIsolationPreference>;
};

export type ConfiguredWorkflow = {
  __typename?: 'ConfiguredWorkflow';
  controllerId: Scalars['ID']['output'];
  createdAt: Scalars['String']['output'];
  createdBy: ResourceCreatedBy;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  nodes: Array<ConfiguredWorkflowNode>;
  preferredIsolationMode: WorkflowIsolationPreference;
  resourceWorkspaceId: Scalars['ID']['output'];
  sourceKind: ConfiguredWorkflowSourceKind;
  sourceRepoPath?: Maybe<Scalars['String']['output']>;
  sourceTemplateId?: Maybe<Scalars['ID']['output']>;
  sourceTemplateVersion?: Maybe<Scalars['Int']['output']>;
  sourceWorkingDirectoryId?: Maybe<Scalars['ID']['output']>;
  /** @deprecated use sourceWorkingDirectoryId */
  sourceWorkspaceId?: Maybe<Scalars['ID']['output']>;
  updatedAt: Scalars['String']['output'];
};

export type ConfiguredWorkflowNode = {
  __typename?: 'ConfiguredWorkflowNode';
  agentConfig?: Maybe<AgentNodeConfig>;
  artifactTitles?: Maybe<Array<Scalars['String']['output']>>;
  dependsOn: Array<Scalars['String']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  linkUpstreamPullRequest: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nodeKey: Scalars['String']['output'];
  prompts?: Maybe<Array<Scalars['String']['output']>>;
  requiresWorktree: Scalars['Boolean']['output'];
  resumeCompactOriginalContext?: Maybe<Scalars['Boolean']['output']>;
  resumeSessionBehavior?: Maybe<WorkflowNodeSessionBehavior>;
  reworkCompactOriginalContext?: Maybe<Scalars['Boolean']['output']>;
  reworkSessionBehavior?: Maybe<WorkflowNodeSessionBehavior>;
  sortOrder?: Maybe<Scalars['Int']['output']>;
  stage: Scalars['String']['output'];
  type: WorkflowNodeType;
};

export type ConfiguredWorkflowNodeInput = {
  agentConfig?: InputMaybe<AgentNodeConfigInput>;
  artifactTitles?: InputMaybe<Array<Scalars['String']['input']>>;
  dependsOn: Array<Scalars['String']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  linkUpstreamPullRequest?: InputMaybe<Scalars['Boolean']['input']>;
  name: Scalars['String']['input'];
  nodeKey: Scalars['String']['input'];
  prompts?: InputMaybe<Array<Scalars['String']['input']>>;
  requiresWorktree: Scalars['Boolean']['input'];
  resumeCompactOriginalContext?: InputMaybe<Scalars['Boolean']['input']>;
  resumeSessionBehavior?: InputMaybe<WorkflowNodeSessionBehavior>;
  reworkCompactOriginalContext?: InputMaybe<Scalars['Boolean']['input']>;
  reworkSessionBehavior?: InputMaybe<WorkflowNodeSessionBehavior>;
  sortOrder?: InputMaybe<Scalars['Int']['input']>;
  stage: Scalars['String']['input'];
  type: WorkflowNodeType;
};

export type ConfiguredWorkflowSourceKind =
  | 'PLATFORM'
  | 'REPO';

export type ContinueWorkflowInstanceInput = {
  controllerId: Scalars['ID']['input'];
  createWorkflowWorktree?: InputMaybe<Scalars['Boolean']['input']>;
  harnessMappings: Array<NodeHarnessMappingInput>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  /** @deprecated use workingDirectoryId */
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};

export type Controller = {
  __typename?: 'Controller';
  agentGearVersion?: Maybe<AgentGearVersion>;
  cloudHost?: Maybe<CloudHost>;
  createdAt: Scalars['String']['output'];
  defaultMcp: ControllerDefaultMcp;
  gateways: GatewayList;
  hostname: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  keyId: Scalars['ID']['output'];
  lastHeartbeatAt?: Maybe<Scalars['String']['output']>;
  maxConcurrentWorkflows: Scalars['Int']['output'];
  name: Scalars['String']['output'];
  ptyAvailable: Scalars['Boolean']['output'];
  ptyFeatures: ControllerPtyFeatures;
  resourceScopeCapabilities?: Maybe<ControllerResourceScopeCapabilities>;
  status: ControllerStatus;
  type: ControllerType;
  updatedAt: Scalars['String']['output'];
  version: Scalars['String']['output'];
  workflowConcurrency: ControllerWorkflowConcurrency;
  worktreeDir?: Maybe<Scalars['String']['output']>;
};

export type ControllerDefaultMcp = {
  __typename?: 'ControllerDefaultMcp';
  customMcpServerIds: Array<Scalars['ID']['output']>;
  serverIds: Array<Scalars['ID']['output']>;
  useAllEnabled: Scalars['Boolean']['output'];
};

export type ControllerKey = {
  __typename?: 'ControllerKey';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  keyPrefix: Scalars['String']['output'];
  lastUsedAt?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  rawKey?: Maybe<Scalars['String']['output']>;
  status: ControllerKeyStatus;
  type: ControllerType;
  updatedAt: Scalars['String']['output'];
};

export type ControllerKeyStatus =
  | 'active'
  | 'expired'
  | 'revoked';

export type ControllerPtyFeatures = {
  __typename?: 'ControllerPtyFeatures';
  ptyCliHook: Scalars['Boolean']['output'];
  tuiAttach: Scalars['Boolean']['output'];
};

export type ControllerResourceScopeCapabilities = {
  __typename?: 'ControllerResourceScopeCapabilities';
  cgroupV2: Scalars['Boolean']['output'];
  dockerProxy: Scalars['Boolean']['output'];
  platform?: Maybe<Scalars['String']['output']>;
  supported: Scalars['Boolean']['output'];
};

export type ControllerStatus =
  | 'offline'
  | 'online'
  | 'registering'
  | 'unbound';

export type ControllerType =
  | 'cloud'
  | 'github'
  | 'local';

export type ControllerWorkflowConcurrency = {
  __typename?: 'ControllerWorkflowConcurrency';
  activeWorkflowCount: Scalars['Int']['output'];
  maxConcurrentWorkflows: Scalars['Int']['output'];
  queue: Array<ControllerWorkflowQueueEntry>;
  queuedWorkflowCount: Scalars['Int']['output'];
  slotsAvailable: Scalars['Int']['output'];
};

export type ControllerWorkflowQueueEntry = {
  __typename?: 'ControllerWorkflowQueueEntry';
  position: Scalars['Int']['output'];
  queuedAt: Scalars['String']['output'];
  workflowInstanceId: Scalars['ID']['output'];
  workflowInstanceName: Scalars['String']['output'];
};

export type ControllerWorkspace = {
  __typename?: 'ControllerWorkspace';
  controllerId: Scalars['ID']['output'];
  createdAt: Scalars['String']['output'];
  defaultBranch?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  isEnabled: Scalars['Boolean']['output'];
  isGitRepo?: Maybe<Scalars['Boolean']['output']>;
  name: Scalars['String']['output'];
  path: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
  userId: Scalars['ID']['output'];
  worktrees: Array<WorkspaceWorktree>;
};

export type CreateAutomationTriggerInput = {
  authMode?: InputMaybe<AutomationWebhookAuthMode>;
  cooldownSec?: InputMaybe<Scalars['Int']['input']>;
  cronExpr?: InputMaybe<Scalars['String']['input']>;
  dedupeKeyExpr?: InputMaybe<Scalars['String']['input']>;
  dedupeWindowSec?: InputMaybe<Scalars['Int']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  kind: AutomationTriggerKind;
  name: Scalars['String']['input'];
  payloadTemplate?: InputMaybe<Scalars['String']['input']>;
  rateLimitPerMinute?: InputMaybe<Scalars['Int']['input']>;
  signatureFormat?: InputMaybe<AutomationSignatureFormat>;
  signatureHeader?: InputMaybe<Scalars['String']['input']>;
  targetConfig: AutomationTargetConfigInput;
  targetKind: AutomationTargetKind;
  timezone?: InputMaybe<Scalars['String']['input']>;
};

export type CreateAutomationTriggerPayload = {
  __typename?: 'CreateAutomationTriggerPayload';
  trigger: AutomationTrigger;
  webhookSecret?: Maybe<Scalars['String']['output']>;
};

export type CreateBotImChannelBindingInput = {
  appConnectionId: Scalars['ID']['input'];
  channelId: Scalars['String']['input'];
  channelName?: InputMaybe<Scalars['String']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  redactSensitiveContent?: InputMaybe<Scalars['Boolean']['input']>;
  routeType: ImChannelRouteType;
};

export type CreateBotInput = {
  autoDistillMemory?: InputMaybe<Scalars['Boolean']['input']>;
  autoWakeCloudHost?: InputMaybe<Scalars['Boolean']['input']>;
  avatar?: InputMaybe<Scalars['String']['input']>;
  controllerId?: InputMaybe<Scalars['ID']['input']>;
  defaultHarnessKey?: InputMaybe<Scalars['String']['input']>;
  defaultModeId?: InputMaybe<Scalars['String']['input']>;
  defaultModelId?: InputMaybe<Scalars['ID']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  enabledToolGroups?: InputMaybe<Array<Scalars['String']['input']>>;
  name: Scalars['String']['input'];
  repoWriteAcknowledged?: InputMaybe<Scalars['Boolean']['input']>;
  runtimeMode?: InputMaybe<BotRuntimeMode>;
  scope: BotScope;
  slug: Scalars['String']['input'];
  soulMarkdown?: InputMaybe<Scalars['String']['input']>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
};

export type CreateCloudHostInput = {
  containerKey?: InputMaybe<Scalars['String']['input']>;
  createDefaultSession?: InputMaybe<Scalars['Boolean']['input']>;
  githubAccountId?: InputMaybe<Scalars['ID']['input']>;
  harnessKeys?: InputMaybe<Array<Scalars['String']['input']>>;
  /** @deprecated use harnessKeys */
  harnessTypes?: InputMaybe<Array<HarnessType>>;
  name: Scalars['String']['input'];
  specId: Scalars['ID']['input'];
  storageId?: InputMaybe<Scalars['ID']['input']>;
  workloadIds?: InputMaybe<Array<Scalars['ID']['input']>>;
};

export type CreateCloudStorageInput = {
  name: Scalars['String']['input'];
  sizeGi: Scalars['Int']['input'];
};

export type CreateCustomMcpServerInput = {
  auth: CustomMcpAuthInput;
  customHeaders?: InputMaybe<Array<CustomMcpHeaderInput>>;
  description?: InputMaybe<Scalars['String']['input']>;
  endpoint: Scalars['String']['input'];
  name: Scalars['String']['input'];
};

export type CreateCustomToolInput = {
  args: Array<CustomToolArgInput>;
  description?: InputMaybe<Scalars['String']['input']>;
  http?: InputMaybe<CustomToolHttpConfigInput>;
  name: Scalars['String']['input'];
  prompt?: InputMaybe<Array<FragmentInput>>;
  type: CustomToolType;
};

export type CreateImAppConnectionInput = {
  credentials: Array<ImCredentialInput>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  mode: ImConnectionMode;
  name: Scalars['String']['input'];
  platform: ImPlatform;
  publicConfig?: InputMaybe<Scalars['JSON']['input']>;
};

export type CreateKeyInput = {
  name: Scalars['String']['input'];
  type?: ControllerType;
};

export type CreateKeyPayload = {
  __typename?: 'CreateKeyPayload';
  key: ControllerKey;
  rawKey: Scalars['String']['output'];
};

export type CreateMcpProxyKeyPayload = {
  __typename?: 'CreateMcpProxyKeyPayload';
  key: McpProxyKey;
  rawKey: Scalars['String']['output'];
};

export type CreatePersonalAccessTokenInput = {
  expiresAt: Scalars['String']['input'];
  name: Scalars['String']['input'];
  scopes: Array<PatScope>;
  workspaceIds: Array<Scalars['ID']['input']>;
};

export type CreatePersonalAccessTokenPayload = {
  __typename?: 'CreatePersonalAccessTokenPayload';
  rawToken: Scalars['String']['output'];
  token: PersonalAccessToken;
};

export type CreatePrPayload = {
  __typename?: 'CreatePrPayload';
  code?: Maybe<GitErrorCode>;
  created: Scalars['Boolean']['output'];
  error?: Maybe<Scalars['String']['output']>;
  pullRequest?: Maybe<SessionPullRequest>;
  success: Scalars['Boolean']['output'];
};

export type CreateSessionFromIssueInput = {
  acpServerType?: Scalars['String']['input'];
  controllerId: Scalars['ID']['input'];
  issueNumber: Scalars['Int']['input'];
  modeId?: InputMaybe<Scalars['ID']['input']>;
  modelId?: InputMaybe<Scalars['ID']['input']>;
  repoFullName: Scalars['String']['input'];
  workingDirectoryId: Scalars['ID']['input'];
};

export type CreateSessionInput = {
  acpServerType: Scalars['String']['input'];
  additionalDirectories?: InputMaybe<Array<Scalars['String']['input']>>;
  controllerId: Scalars['ID']['input'];
  customMcpServerIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  enableWorktree?: InputMaybe<Scalars['Boolean']['input']>;
  existingWorktreePath?: InputMaybe<Scalars['String']['input']>;
  mcpServerIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  modeId?: InputMaybe<Scalars['ID']['input']>;
  modelId?: InputMaybe<Scalars['ID']['input']>;
  systemPrompt?: InputMaybe<Scalars['String']['input']>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  /** @deprecated use workingDirectoryId */
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
  worktreeBranchSuffix?: InputMaybe<Scalars['String']['input']>;
};

export type CreateSessionPayload = {
  __typename?: 'CreateSessionPayload';
  code?: Maybe<GitHubTrackerErrorCode>;
  contextAccepted?: Maybe<Scalars['Boolean']['output']>;
  error?: Maybe<Scalars['String']['output']>;
  queuedPrompt?: Maybe<QueuedPrompt>;
  session: Session;
};

export type CreateValutEntryInput = {
  key: Scalars['String']['input'];
  value: Scalars['String']['input'];
};

export type CreateWebhookEndpointInput = {
  eventCategories: Array<NotificationCategory>;
  name: Scalars['String']['input'];
  scope: WebhookScope;
  secret: Scalars['String']['input'];
  url: Scalars['String']['input'];
};

export type CreateWorkflowFromIssueInput = {
  configuredWorkflowId?: InputMaybe<Scalars['ID']['input']>;
  controllerId: Scalars['ID']['input'];
  createWorkflowWorktree?: InputMaybe<Scalars['Boolean']['input']>;
  isolationMode?: InputMaybe<ResourceScopeIsolationMode>;
  issueNumber: Scalars['Int']['input'];
  name?: InputMaybe<Scalars['String']['input']>;
  nodes: Array<ConfiguredWorkflowNodeInput>;
  repoFullName: Scalars['String']['input'];
  source: InstantiateSource;
  templateId?: InputMaybe<Scalars['ID']['input']>;
  workingDirectoryId: Scalars['ID']['input'];
};

export type CreateWorkgroupInput = {
  acpServerType: Scalars['String']['input'];
  controllerId: Scalars['ID']['input'];
  /** @deprecated use workingDirectoryId */
  controllerWorkspaceId?: InputMaybe<Scalars['ID']['input']>;
  goal: Scalars['String']['input'];
  initNewWorktree?: InputMaybe<Scalars['Boolean']['input']>;
  isolationMode?: InputMaybe<ResourceScopeIsolationMode>;
  modeId?: InputMaybe<Scalars['String']['input']>;
  modelId?: InputMaybe<Scalars['String']['input']>;
  name: Scalars['String']['input'];
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  worktreeMode?: InputMaybe<WorktreeMode>;
};

export type CreateWorkingDirectoryInput = {
  controllerId: Scalars['ID']['input'];
  path: Scalars['String']['input'];
};

export type CreateWorkspaceInput = {
  controllerId: Scalars['ID']['input'];
  path: Scalars['String']['input'];
};

export type CredentialType =
  | 'api_key';

export type CronSchedulePreview = {
  __typename?: 'CronSchedulePreview';
  error?: Maybe<Scalars['String']['output']>;
  minIntervalSeconds?: Maybe<Scalars['Int']['output']>;
  nextRuns: Array<Scalars['String']['output']>;
  valid: Scalars['Boolean']['output'];
};

export type CustomMcpAuthInput = {
  existingEntryId?: InputMaybe<Scalars['ID']['input']>;
  newToken?: InputMaybe<Scalars['String']['input']>;
  type: CustomMcpAuthType;
};

export type CustomMcpAuthType =
  | 'bearer'
  | 'none';

export type CustomMcpHeader = {
  __typename?: 'CustomMcpHeader';
  key: Scalars['String']['output'];
  values: Array<Scalars['String']['output']>;
};

export type CustomMcpHeaderInput = {
  key: Scalars['String']['input'];
  values: Array<Scalars['String']['input']>;
};

export type CustomMcpServer = {
  __typename?: 'CustomMcpServer';
  authType: CustomMcpAuthType;
  bearerEntryId?: Maybe<Scalars['ID']['output']>;
  bearerEntryManaged?: Maybe<Scalars['Boolean']['output']>;
  createdAt: Scalars['String']['output'];
  createdBy: Scalars['String']['output'];
  customHeaders: Array<CustomMcpHeader>;
  description?: Maybe<Scalars['String']['output']>;
  endpoint: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
  workspaceId: Scalars['ID']['output'];
};

export type CustomModelInput = {
  contextLength?: InputMaybe<Scalars['Int']['input']>;
  name: Scalars['String']['input'];
  providerId: Scalars['ID']['input'];
};

export type CustomTool = {
  __typename?: 'CustomTool';
  args: Array<CustomToolArg>;
  createdAt: Scalars['String']['output'];
  createdBy: Scalars['String']['output'];
  description?: Maybe<Scalars['String']['output']>;
  http?: Maybe<CustomToolHttpConfig>;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  prompt?: Maybe<Array<Fragment>>;
  type: CustomToolType;
  updatedAt: Scalars['String']['output'];
  workspaceId: Scalars['ID']['output'];
};

export type CustomToolArg = {
  __typename?: 'CustomToolArg';
  description?: Maybe<Scalars['String']['output']>;
  key: Scalars['String']['output'];
  name: Scalars['String']['output'];
};

export type CustomToolArgInput = {
  description?: InputMaybe<Scalars['String']['input']>;
  key: Scalars['String']['input'];
  name: Scalars['String']['input'];
};

export type CustomToolBodyType =
  | 'form'
  | 'json'
  | 'text';

export type CustomToolFormField = {
  __typename?: 'CustomToolFormField';
  key: Scalars['String']['output'];
  type: CustomToolFormFieldType;
  value: Array<Fragment>;
};

export type CustomToolFormFieldInput = {
  key: Scalars['String']['input'];
  type: CustomToolFormFieldType;
  value: Array<FragmentInput>;
};

export type CustomToolFormFieldType =
  | 'file'
  | 'text';

export type CustomToolHttpConfig = {
  __typename?: 'CustomToolHttpConfig';
  body?: Maybe<Array<Fragment>>;
  bodyType?: Maybe<CustomToolBodyType>;
  endpoint: Array<Fragment>;
  form?: Maybe<Array<CustomToolFormField>>;
  headers: Array<CustomToolKeyValue>;
  insecure: Scalars['Boolean']['output'];
  method: Scalars['String']['output'];
  queries: Array<CustomToolKeyValue>;
};

export type CustomToolHttpConfigInput = {
  body?: InputMaybe<Array<FragmentInput>>;
  bodyType?: InputMaybe<CustomToolBodyType>;
  endpoint: Array<FragmentInput>;
  form?: InputMaybe<Array<CustomToolFormFieldInput>>;
  headers?: InputMaybe<Array<CustomToolKeyValueInput>>;
  insecure?: InputMaybe<Scalars['Boolean']['input']>;
  method: Scalars['String']['input'];
  queries?: InputMaybe<Array<CustomToolKeyValueInput>>;
};

export type CustomToolKeyValue = {
  __typename?: 'CustomToolKeyValue';
  key: Scalars['String']['output'];
  value: Array<Fragment>;
};

export type CustomToolKeyValueInput = {
  key: Scalars['String']['input'];
  value: Array<FragmentInput>;
};

export type CustomToolType =
  | 'http'
  | 'prompt';

export type DeleteHistorySessionPayload = {
  __typename?: 'DeleteHistorySessionPayload';
  error?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
  syncedToAgent: Scalars['Boolean']['output'];
};

export type DeleteWorktreeResult = {
  __typename?: 'DeleteWorktreeResult';
  closedSessionIds: Array<Scalars['ID']['output']>;
  error?: Maybe<Scalars['String']['output']>;
  failures: Array<WorktreeDeleteFailure>;
  success: Scalars['Boolean']['output'];
};

export type DispatchPrFeedbackInput = {
  checkRunIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  customInstruction?: InputMaybe<Scalars['String']['input']>;
  deliveryMode?: InputMaybe<PrFeedbackDeliveryMode>;
  pullRequestNumber: Scalars['Int']['input'];
  repoFullName: Scalars['String']['input'];
  reviewThreadIds?: InputMaybe<Array<Scalars['ID']['input']>>;
};

export type DistillBotMemoryPayload = {
  __typename?: 'DistillBotMemoryPayload';
  applied: Scalars['Boolean']['output'];
  baseVersion?: Maybe<Scalars['Int']['output']>;
  diff?: Maybe<Scalars['String']['output']>;
  notice?: Maybe<Scalars['String']['output']>;
  previewOnly: Scalars['Boolean']['output'];
  proposalId?: Maybe<Scalars['ID']['output']>;
  proposedContentMarkdown?: Maybe<Scalars['String']['output']>;
  target: BotScope;
};

export type ElicitationAction =
  | 'accept'
  | 'cancel'
  | 'decline';

export type ElicitationMode =
  | 'form'
  | 'url';

export type ElicitationRequestData = {
  __typename?: 'ElicitationRequestData';
  elicitationId?: Maybe<Scalars['String']['output']>;
  message: Scalars['String']['output'];
  mode: ElicitationMode;
  requestId: Scalars['String']['output'];
  requestedSchema?: Maybe<Scalars['JSON']['output']>;
  sessionId: Scalars['ID']['output'];
  toolCallId?: Maybe<Scalars['String']['output']>;
  url?: Maybe<Scalars['String']['output']>;
};

export type ElicitationResolution =
  | 'accepted'
  | 'cancelled'
  | 'declined'
  | 'expired'
  | 'failed';

export type EndSessionTerminalTakeoverPayload = {
  __typename?: 'EndSessionTerminalTakeoverPayload';
  error?: Maybe<Scalars['String']['output']>;
  resumed: Scalars['Boolean']['output'];
  session?: Maybe<Session>;
  success: Scalars['Boolean']['output'];
};

export type ExternalLoginInfo = {
  __typename?: 'ExternalLoginInfo';
  createdAt: Scalars['String']['output'];
  displayName?: Maybe<Scalars['String']['output']>;
  externalUsername: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  lastLoginAt?: Maybe<Scalars['String']['output']>;
  providerDisplayName: Scalars['String']['output'];
  providerEnabled: Scalars['Boolean']['output'];
  providerId: Scalars['ID']['output'];
  providerType: AuthProviderType;
};

export type FolderEntry = {
  __typename?: 'FolderEntry';
  isDirectory: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  path: Scalars['String']['output'];
};

export type ForkCloudStorageInput = {
  name: Scalars['String']['input'];
};

export type ForkSessionInput = {
  sessionId: Scalars['ID']['input'];
};

export type ForkSessionPayload = {
  __typename?: 'ForkSessionPayload';
  session: Session;
};

export type Fragment = {
  __typename?: 'Fragment';
  format: FragmentFormat;
  type: FragmentType;
  value: Scalars['String']['output'];
};

export type FragmentFormat =
  | 'Generic'
  | 'Json'
  | 'Uri';

export type FragmentInput = {
  format: FragmentFormat;
  type: FragmentType;
  value: Scalars['String']['input'];
};

export type FragmentType =
  | 'Parameter'
  | 'Plain'
  | 'Valut';

export type Gateway = {
  __typename?: 'Gateway';
  controllerId: Scalars['ID']['output'];
  createdAt: Scalars['String']['output'];
  endpoint: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  port: Scalars['Int']['output'];
  resourceScopeId?: Maybe<Scalars['ID']['output']>;
  status: Scalars['String']['output'];
};

export type GatewayList = {
  __typename?: 'GatewayList';
  gateways: Array<Gateway>;
  limit: Scalars['Int']['output'];
  total: Scalars['Int']['output'];
};

export type GatewayPreviewToken = {
  __typename?: 'GatewayPreviewToken';
  basePath: Scalars['String']['output'];
  endpoint: Scalars['String']['output'];
  expiresAt: Scalars['String']['output'];
  previewNonce: Scalars['String']['output'];
  token: Scalars['String']['output'];
};

export type GeneratedCommitMessage = {
  __typename?: 'GeneratedCommitMessage';
  message: Scalars['String']['output'];
  model?: Maybe<Scalars['String']['output']>;
  truncatedInput: Scalars['Boolean']['output'];
};

export type GitDiffFileSummary = {
  __typename?: 'GitDiffFileSummary';
  additions?: Maybe<Scalars['Int']['output']>;
  binary: Scalars['Boolean']['output'];
  changeType: GitFileChangeType;
  deletions?: Maybe<Scalars['Int']['output']>;
  oldPath?: Maybe<Scalars['String']['output']>;
  path: Scalars['String']['output'];
};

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

export type GitFileEntry = {
  __typename?: 'GitFileEntry';
  additions?: Maybe<Scalars['Int']['output']>;
  binary: Scalars['Boolean']['output'];
  changeType: GitFileChangeType;
  deletions?: Maybe<Scalars['Int']['output']>;
  oldPath?: Maybe<Scalars['String']['output']>;
  path: Scalars['String']['output'];
};

export type GitHubAccount = {
  __typename?: 'GitHubAccount';
  createdAt: Scalars['String']['output'];
  githubAvatarUrl?: Maybe<Scalars['String']['output']>;
  githubLogin: Scalars['String']['output'];
  githubUserId: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  installations?: Maybe<Array<GitHubInstallation>>;
  workspaceId: Scalars['ID']['output'];
};

export type GitHubAppUrl = {
  __typename?: 'GitHubAppUrl';
  state: Scalars['String']['output'];
  url: Scalars['String']['output'];
};

export type GitHubInstallation = {
  __typename?: 'GitHubInstallation';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  installationId: Scalars['Int']['output'];
  managementUrl: Scalars['String']['output'];
  repos?: Maybe<Array<GitHubRepo>>;
};

export type GitHubRepo = {
  __typename?: 'GitHubRepo';
  fullName: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  permissions: GitHubRepoPermissions;
  private: Scalars['Boolean']['output'];
  repoId: Scalars['Int']['output'];
  repoName: Scalars['String']['output'];
};

export type GitHubRepoPermissions = {
  __typename?: 'GitHubRepoPermissions';
  read: Scalars['Boolean']['output'];
  write: Scalars['Boolean']['output'];
};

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

export type GitRepoInfo = {
  __typename?: 'GitRepoInfo';
  branches?: Maybe<Array<Scalars['String']['output']>>;
  currentBranch?: Maybe<Scalars['String']['output']>;
  defaultBranch?: Maybe<Scalars['String']['output']>;
  isGitRepo: Scalars['Boolean']['output'];
};

export type GlobalPermissionTimeoutAction =
  | 'allow_once'
  | 'cancel'
  | 'reject';

export type HandoffContextStrategy =
  | 'HYBRID'
  | 'RECENT_TURNS'
  | 'SUMMARY';

export type HandoffSessionInput = {
  customNote?: InputMaybe<Scalars['String']['input']>;
  includeGitDiff?: InputMaybe<Scalars['Boolean']['input']>;
  recentTurnsCount?: InputMaybe<Scalars['Int']['input']>;
  sourceSessionId: Scalars['ID']['input'];
  strategy?: InputMaybe<HandoffContextStrategy>;
  targetAcpServerType: Scalars['String']['input'];
  targetModeId?: InputMaybe<Scalars['ID']['input']>;
  targetModelId?: InputMaybe<Scalars['ID']['input']>;
};

export type HarnessConfigSource =
  | 'BUILTIN'
  | 'CUSTOM';

export type HarnessLoginAction =
  | 'cancel';

export type HarnessLoginRequestData = {
  __typename?: 'HarnessLoginRequestData';
  controllerId: Scalars['ID']['output'];
  expiresAt: Scalars['String']['output'];
  requestId: Scalars['String']['output'];
  serverType: Scalars['String']['output'];
  trigger: Scalars['String']['output'];
  url: Scalars['String']['output'];
  userCode: Scalars['String']['output'];
};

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

export type HeaderInput = {
  key: Scalars['String']['input'];
  value: Scalars['String']['input'];
};

export type HistorySessionInfo = {
  __typename?: 'HistorySessionInfo';
  cwd: Scalars['String']['output'];
  sessionId: Scalars['String']['output'];
  title?: Maybe<Scalars['String']['output']>;
  updatedAt?: Maybe<Scalars['String']['output']>;
};

export type HistorySessionPage = {
  __typename?: 'HistorySessionPage';
  nextCursor?: Maybe<Scalars['String']['output']>;
  sessions: Array<HistorySessionInfo>;
};

export type HomeOverview = {
  __typename?: 'HomeOverview';
  configuredWorkflows: Array<ConfiguredWorkflow>;
  controllers: Array<Controller>;
  needsYouCount: Scalars['Int']['output'];
  sessionReviews: Array<SessionReview>;
  sessionTotalCount: Scalars['Int']['output'];
  sessions: Array<Session>;
  todos: Array<TodoItem>;
  unreadTodoCount: Scalars['Int']['output'];
  workflowInstances: Array<WorkflowInstance>;
  workflowTemplates: Array<WorkflowTemplate>;
  workingDirectories: Array<WorkingDirectory>;
  workspaceContext: WorkspaceContext;
  /** @deprecated use workingDirectories */
  workspaces: Array<ControllerWorkspace>;
};

export type ImAppConnection = {
  __typename?: 'ImAppConnection';
  callbackEndpoints: Array<ImCallbackEndpoint>;
  configuredCredentials: Array<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  createdByUserId: Scalars['ID']['output'];
  enabled: Scalars['Boolean']['output'];
  healthUpdatedAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  lastErrorCode?: Maybe<Scalars['String']['output']>;
  lastEventAt?: Maybe<Scalars['String']['output']>;
  mode: ImConnectionMode;
  name: Scalars['String']['output'];
  platform: ImPlatform;
  publicConfig?: Maybe<Scalars['JSON']['output']>;
  status: ImConnectionStatus;
  updatedAt: Scalars['String']['output'];
};

export type ImBindableApp = {
  __typename?: 'ImBindableApp';
  appConnectionId: Scalars['ID']['output'];
  bindMethods: Array<ImBindingMethod>;
  mode: ImConnectionMode;
  name: Scalars['String']['output'];
  platform: ImPlatform;
};

export type ImBindingMethod =
  | 'LINK_CODE'
  | 'OAUTH'
  | 'QR';

export type ImCallbackEndpoint = {
  __typename?: 'ImCallbackEndpoint';
  purpose: Scalars['String']['output'];
  url: Scalars['String']['output'];
};

export type ImChannelRouteType =
  | 'CHANNEL'
  | 'DM'
  | 'GROUP';

export type ImChannelTestResult = {
  __typename?: 'ImChannelTestResult';
  durationMs: Scalars['Int']['output'];
  errorCode?: Maybe<Scalars['String']['output']>;
  errorMessage?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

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

export type ImConnectivityTestResult = {
  __typename?: 'ImConnectivityTestResult';
  durationMs: Scalars['Int']['output'];
  errorCode?: Maybe<Scalars['String']['output']>;
  errorMessage?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type ImCredentialInput = {
  key: Scalars['String']['input'];
  secret: Scalars['String']['input'];
};

export type ImLinkCodePayload = {
  __typename?: 'ImLinkCodePayload';
  appConnectionId: Scalars['ID']['output'];
  code: Scalars['String']['output'];
  expiresAt: Scalars['String']['output'];
  instruction: Scalars['String']['output'];
  platform: ImPlatform;
};

export type ImOAuthStartPayload = {
  __typename?: 'ImOAuthStartPayload';
  authorizeUrl: Scalars['String']['output'];
  expiresAt: Scalars['String']['output'];
};

export type ImPlatform =
  | 'FEISHU'
  | 'QQ'
  | 'SLACK'
  | 'WECHAT'
  | 'WECOM';

export type ImUserBinding = {
  __typename?: 'ImUserBinding';
  appConnectionId: Scalars['ID']['output'];
  appName: Scalars['String']['output'];
  bindMethod: ImBindingMethod;
  boundAt: Scalars['String']['output'];
  credentialSet: Scalars['Boolean']['output'];
  displayName?: Maybe<Scalars['String']['output']>;
  externalUserId: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  lastUsedAt?: Maybe<Scalars['String']['output']>;
  platform: ImPlatform;
  revokedAt?: Maybe<Scalars['String']['output']>;
  status: ImUserBindingStatus;
};

export type ImUserBindingStatus =
  | 'ACTIVE'
  | 'REVOKED';

export type ImportSessionResult = {
  __typename?: 'ImportSessionResult';
  acpSessionId: Scalars['String']['output'];
  error?: Maybe<Scalars['String']['output']>;
  messageCount?: Maybe<Scalars['Int']['output']>;
  sessionId: Scalars['ID']['output'];
  success: Scalars['Boolean']['output'];
  title?: Maybe<Scalars['String']['output']>;
};

export type InstallCloudHostWorkloadInput = {
  controllerId: Scalars['ID']['input'];
  params?: InputMaybe<Scalars['JSON']['input']>;
  workloadId: Scalars['ID']['input'];
};

export type InstantiateSource =
  | 'BLANK'
  | 'CONFIGURED'
  | 'TEMPLATE';

export type InstantiateWorkflowInput = {
  configuredWorkflowId?: InputMaybe<Scalars['ID']['input']>;
  controllerId: Scalars['ID']['input'];
  createWorkflowWorktree?: InputMaybe<Scalars['Boolean']['input']>;
  isolationMode?: InputMaybe<ResourceScopeIsolationMode>;
  name: Scalars['String']['input'];
  nodes: Array<ConfiguredWorkflowNodeInput>;
  source: InstantiateSource;
  templateId?: InputMaybe<Scalars['ID']['input']>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  /** @deprecated use workingDirectoryId */
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};

export type InvoiceItem = {
  __typename?: 'InvoiceItem';
  amount: Scalars['Float']['output'];
  meteringRef?: Maybe<Scalars['ID']['output']>;
  productId: Scalars['String']['output'];
  quantity: Scalars['Float']['output'];
  segment?: Maybe<Scalars['String']['output']>;
  unitPrice: Scalars['Float']['output'];
};

export type KnowledgeBase = {
  __typename?: 'KnowledgeBase';
  createdAt: Scalars['String']['output'];
  global: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  myAccess: KnowledgeBaseAccess;
  name: Scalars['String']['output'];
  permissionMode: KnowledgeBasePermissionMode;
  updatedAt: Scalars['String']['output'];
};

export type KnowledgeBaseAccess = {
  __typename?: 'KnowledgeBaseAccess';
  canCreate: Scalars['Boolean']['output'];
  canDelete: Scalars['Boolean']['output'];
  canManage: Scalars['Boolean']['output'];
  canRead: Scalars['Boolean']['output'];
  canUpdate: Scalars['Boolean']['output'];
};

export type KnowledgeBaseDocument = {
  __typename?: 'KnowledgeBaseDocument';
  content: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  createdByName: Scalars['String']['output'];
  description: Scalars['String']['output'];
  path: Scalars['String']['output'];
  tags: Array<Scalars['String']['output']>;
  title: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
  updatedByName: Scalars['String']['output'];
};

export type KnowledgeBaseDocumentInput = {
  content: Scalars['String']['input'];
  description: Scalars['String']['input'];
  tags: Array<Scalars['String']['input']>;
  title: Scalars['String']['input'];
};

export type KnowledgeBaseDocumentMeta = {
  __typename?: 'KnowledgeBaseDocumentMeta';
  description: Scalars['String']['output'];
  path: Scalars['String']['output'];
  tags: Array<Scalars['String']['output']>;
  title: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
};

export type KnowledgeBaseEvent = {
  __typename?: 'KnowledgeBaseEvent';
  actorName: Scalars['String']['output'];
  content: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  description: Scalars['String']['output'];
  fromPath?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  op: KnowledgeBaseEventOp;
  path: Scalars['String']['output'];
  tags: Array<Scalars['String']['output']>;
  title: Scalars['String']['output'];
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

export type KnowledgeBaseTreeItem = {
  __typename?: 'KnowledgeBaseTreeItem';
  documents: Array<KnowledgeBaseDocumentMeta>;
  knowledgeBase: KnowledgeBase;
};

export type LogoutHarnessInput = {
  controllerId: Scalars['ID']['input'];
  serverType: Scalars['String']['input'];
};

export type LogoutHarnessPayload = {
  __typename?: 'LogoutHarnessPayload';
  requestId: Scalars['String']['output'];
  success: Scalars['Boolean']['output'];
};

export type McpProxyKey = {
  __typename?: 'McpProxyKey';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  keyPrefix: Scalars['String']['output'];
  lastUsedAt?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  status: McpProxyKeyStatus;
};

export type McpProxyKeyStatus =
  | 'active'
  | 'revoked';

export type McpServer = {
  __typename?: 'McpServer';
  command?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  enabled: Scalars['Boolean']['output'];
  hostname?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  lastHeartbeatAt?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  source: McpServerSource;
  status: McpServerStatus;
  systemAutoInjected: Scalars['Boolean']['output'];
  tools: Array<McpServerTool>;
  toolsSyncedAt?: Maybe<Scalars['String']['output']>;
  transport: McpServerTransport;
  updatedAt: Scalars['String']['output'];
  url?: Maybe<Scalars['String']['output']>;
};

export type McpServerSource =
  | 'manual'
  | 'platform'
  | 'proxy';

export type McpServerStatus =
  | 'active'
  | 'disabled'
  | 'offline';

export type McpServerTool = {
  __typename?: 'McpServerTool';
  description?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
};

export type McpServerTransport =
  | 'http'
  | 'platform'
  | 'registered_proxy';

export type MessageAttachmentInput = {
  data?: InputMaybe<Scalars['String']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  mimeType?: InputMaybe<Scalars['String']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
  size?: InputMaybe<Scalars['Int']['input']>;
  text?: InputMaybe<Scalars['String']['input']>;
  title?: InputMaybe<Scalars['String']['input']>;
  type: Scalars['String']['input'];
  uri?: InputMaybe<Scalars['String']['input']>;
};

export type Model = {
  __typename?: 'Model';
  contextLength?: Maybe<Scalars['Int']['output']>;
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  isCustom: Scalars['Boolean']['output'];
  isEnabled: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  pricing?: Maybe<ModelPricing>;
  provider?: Maybe<ProviderSummary>;
  providerId?: Maybe<Scalars['ID']['output']>;
  scope: ConfigScope;
  sortOrder: Scalars['Int']['output'];
  updatedAt: Scalars['String']['output'];
  workspaceId?: Maybe<Scalars['ID']['output']>;
};

export type ModelAccessMode =
  | 'FALLBACK'
  | 'FILE_SYNC'
  | 'PROTOCOL';

export type ModelPricing = {
  __typename?: 'ModelPricing';
  cachedInputPerMillion: Scalars['Float']['output'];
  inputPerMillion: Scalars['Float']['output'];
  isBillable: Scalars['Boolean']['output'];
  outputPerMillion: Scalars['Float']['output'];
};

export type Mutation = {
  __typename?: 'Mutation';
  addTenantMember: WorkspaceMember;
  addTenantWorkspaceMember: Workspace;
  archiveCloudStorage: CloudStorage;
  archiveSession: Scalars['Boolean']['output'];
  archiveWorkflowInstance: Scalars['Boolean']['output'];
  archiveWorkgroup: Workgroup;
  authenticateAcpSession: AuthenticateSessionPayload;
  batchDeleteProviders: ProviderBatchPayload;
  batchDisableProviders: ProviderBatchPayload;
  batchEnableProviders: ProviderBatchPayload;
  beginSessionTerminalTakeover: SessionTerminalTakeoverPayload;
  bindExternalLoginWithPassword: AuthPayload;
  bindRemoteMcpServer: BindRemoteMcpServerResult;
  cancelGeneration: Scalars['Boolean']['output'];
  cancelSessionReview: SessionReview;
  cancelSessionTerminal: CancelSessionTerminalPayload;
  changeTenantMemberRole: WorkspaceMember;
  cleanupCloudHostIssuesLabels: CloudHostIssuesLabelCleanupResult;
  clearWorkingDirectories: Scalars['Boolean']['output'];
  /** @deprecated use clearWorkingDirectories */
  clearWorkspaces: Scalars['Boolean']['output'];
  closeSession: Scalars['Boolean']['output'];
  commitSessionChanges: CommitChangesPayload;
  completeHumanNode: WorkflowNode;
  configureRepoWorkflow: ConfiguredWorkflow;
  configureWorkflow: ConfiguredWorkflow;
  continueWorkflowInstance: WorkflowInstance;
  /** 创建自动化触发器（工作区可写；WEBHOOK 类型一次性返回明文密钥） */
  createAutomationTrigger: CreateAutomationTriggerPayload;
  createBot: Bot;
  /** 为指定 Bot 创建 IM 频道路由绑定（Bot 所属工作区可写） */
  createBotImChannelBinding: BotImChannelBinding;
  createCloudHost: CloudHost;
  createCloudHostIssuesLinkage: CloudHostIssuesLinkage;
  createCloudStorage: CloudStorage;
  createControllerKey: CreateKeyPayload;
  createCustomMcpServer: CustomMcpServer;
  createCustomModel: Model;
  createCustomTool: CustomTool;
  createFolder: FolderEntry;
  createFrontBindTicket: Scalars['String']['output'];
  createGateway: Gateway;
  createGatewayPreviewToken: GatewayPreviewToken;
  /** 创建租户级 IM 应用接入（仅租户管理员；凭据加密落库） */
  createImAppConnection: ImAppConnection;
  createKnowledgeBase: KnowledgeBase;
  createKnowledgeBaseDocument: KnowledgeBaseDocument;
  createMcpProxyKey: CreateMcpProxyKeyPayload;
  createMyBillingApiKey: BillingApiKeyPayload;
  createPersonalAccessToken: CreatePersonalAccessTokenPayload;
  createProvider: Provider;
  createSession: CreateSessionPayload;
  createSessionFromIssue: CreateSessionPayload;
  createSessionPtyToken: SessionPtyToken;
  createSessionPullRequest: CreatePrPayload;
  createTenantWorkspace: Workspace;
  createValutEntry: ValutEntry;
  /** 创建 Webhook（用户级或工作区级；工作区级需当前工作区写权限） */
  createWebhookEndpoint: WebhookEndpoint;
  createWorkflowFromIssue: WorkflowInstance;
  createWorkflowTemplate: WorkflowTemplate;
  createWorkgroup: Workgroup;
  createWorkingDirectory: WorkingDirectory;
  /** @deprecated use createWorkingDirectory */
  createWorkspace: ControllerWorkspace;
  /** 软删除自动化触发器（工作区可写；立即停止调度与 Webhook 接收） */
  deleteAutomationTrigger: Scalars['Boolean']['output'];
  deleteBot: Scalars['Boolean']['output'];
  /** 删除 IM 频道路由绑定（Bot 所属工作区可写） */
  deleteBotImChannelBinding: Scalars['Boolean']['output'];
  deleteCloudHost: Scalars['Boolean']['output'];
  deleteCloudHostIssuesLinkage: Scalars['Boolean']['output'];
  deleteConfiguredWorkflow: Scalars['Boolean']['output'];
  deleteCustomMcpServer: Scalars['Boolean']['output'];
  deleteCustomModel: Model;
  deleteCustomTool: Scalars['Boolean']['output'];
  deleteGateway: Scalars['Boolean']['output'];
  deleteHistorySession: DeleteHistorySessionPayload;
  /** 删除接入配置（仅租户管理员；删除即停用并入站拒绝，既有频道绑定标记不可用） */
  deleteImAppConnection: Scalars['Boolean']['output'];
  deleteKnowledgeBase: Scalars['Boolean']['output'];
  deleteKnowledgeBaseDocument: Scalars['Boolean']['output'];
  deleteProvider: Scalars['Boolean']['output'];
  deleteSession: Scalars['Boolean']['output'];
  deleteTenantWorkspace: Scalars['Boolean']['output'];
  deleteValutEntry: Scalars['Boolean']['output'];
  deleteWebhookEndpoint: Scalars['Boolean']['output'];
  deleteWorkflowInstance: Scalars['Boolean']['output'];
  deleteWorkflowTemplate: Scalars['Boolean']['output'];
  deleteWorkgroup: Scalars['Boolean']['output'];
  deleteWorkingDirectory: Scalars['Boolean']['output'];
  /** @deprecated use deleteWorkingDirectory */
  deleteWorkspace: Scalars['Boolean']['output'];
  deleteWorktree: DeleteWorktreeResult;
  destroyCloudStorage: CloudStorage;
  destroyWorkgroupMember: WorkgroupMember;
  destroyWorkgroupSharedWorktree: WorkgroupSharedWorktreeDestroyResult;
  destroyWorkgroupWorktree: WorkgroupWorktreeDestroyResult;
  destroyWorkgroupWorktrees: WorkgroupWorktreeDestroyResult;
  dispatchPrFeedbackToSession: QueuedPrompt;
  dispatchQueuedPrompt?: Maybe<QueuedPrompt>;
  distillBotMemory: DistillBotMemoryPayload;
  endSessionTerminalTakeover: EndSessionTerminalTakeoverPayload;
  enqueueSessionPrompt: QueuedPrompt;
  exchangeLoginTicket: AuthPayload;
  failNode: WorkflowNode;
  forkCloudStorage: CloudStorage;
  forkSession: ForkSessionPayload;
  /** 生成一次性账号绑定码（当前用户；短时效，仅可用于目标接入平台） */
  generateImUserLinkCode: ImLinkCodePayload;
  generateSessionCommitMessage: GeneratedCommitMessage;
  handoffSession: CreateSessionPayload;
  importHistorySessions: Array<ImportSessionResult>;
  initGitRepo: Scalars['Boolean']['output'];
  installCloudHostWorkload: CloudHostSetupOperation;
  instantiateWorkflow: WorkflowInstance;
  login: AuthPayload;
  logoutAcpSession: Scalars['Boolean']['output'];
  logoutHarness: LogoutHarnessPayload;
  markAllTodoRead: Scalars['Boolean']['output'];
  markTodoRead: Scalars['Boolean']['output'];
  markWorkgroupMessagesRead: WorkgroupMessagesReadResult;
  nudgeWorkgroupMember: WorkgroupMessage;
  openBotSession: OpenBotSessionPayload;
  provisionExternalLogin: AuthPayload;
  pushSessionBranch: PushBranchPayload;
  refreshAcpCapabilities: Array<AcpCapability>;
  refreshAcpServerOptions: AcpServerOptions;
  refreshCloudStorageUsage: CloudStorage;
  refreshGitHubInstallations: GitHubAccount;
  regenerateControllerKey: CreateKeyPayload;
  /** 注册/更新浏览器推送订阅（endpoint 唯一；重复注册幂等覆盖；endpoint 已归属他人时归属迁移——同一浏览器端点仅属于当前登录并显式开启推送的用户） */
  registerPushSubscription: PushSubscriptionInfo;
  rejectNode: WorkflowNode;
  releaseResourceScope: ResourceScope;
  removeQueuedPrompt: Scalars['Boolean']['output'];
  removeTenantMember: Scalars['Boolean']['output'];
  removeTenantWorkspaceMember: Workspace;
  removeWorkflowAdditionalPrompt: WorkflowInstance;
  renameController: Controller;
  renameControllerKey: ControllerKey;
  renameKnowledgeBase: KnowledgeBase;
  renameTenantWorkspace: Workspace;
  renameWorkflowInstance: WorkflowInstance;
  respondElicitation: Scalars['Boolean']['output'];
  respondHarnessLogin: Scalars['Boolean']['output'];
  respondPermission: Scalars['Boolean']['output'];
  restartNode: WorkflowNode;
  restoreCloudStorageToArchive: CloudStorage;
  resumeSession: ResumeSessionPayload;
  retryCloudHostSetupOperation: CloudHostSetupOperation;
  retryCloudStorageArchive: CloudStorage;
  retryReleaseResourceScope: ResourceScope;
  retryWorkgroupMember: WorkgroupMember;
  revertSessionToCheckpoint: RevertCheckpointPayload;
  revertWorkspaceBotMemory: WorkspaceBotMemory;
  /** 解绑本人 IM 账号（仅本人绑定可解绑） */
  revokeImUserBinding: Scalars['Boolean']['output'];
  revokeMcpProxyKey: Scalars['Boolean']['output'];
  revokeMyBillingApiKey: BillingApiKey;
  revokePersonalAccessToken: PersonalAccessToken;
  /** 轮换 Webhook 触发器密钥（仅 kind=WEBHOOK；旧密钥即刻失效，新密钥仅返回一次） */
  rotateAutomationWebhookSecret: RotateAutomationWebhookSecretPayload;
  sendSessionMessage: AcpMessage;
  sendWorkgroupMessage: WorkgroupMessage;
  setControllerDefaultMcp: Controller;
  setControllerMaxConcurrentWorkflows: Controller;
  setControllerWorktreeDir: Controller;
  setMcpServerEnabled: McpServer;
  setSessionConfigOption: Scalars['Boolean']['output'];
  setSessionMode: Scalars['Boolean']['output'];
  setSessionModel: Scalars['Boolean']['output'];
  setWorkflowAdditionalPrompt: WorkflowInstance;
  setWorkingDirectoryDefaultBranch: WorkingDirectory;
  /** @deprecated use setWorkingDirectoryDefaultBranch */
  setWorkspaceDefaultBranch: ControllerWorkspace;
  setupCloudHostGithubProject: CloudHostSetupOperation;
  stageSessionGitFiles: StageGitFilesPayload;
  startHarnessLogin: StartHarnessLoginPayload;
  /** 开始平台 OAuth 绑定（平台支持时；返回授权地址，回调完成显式绑定） */
  startImOAuthBinding: ImOAuthStartPayload;
  /** 开始个人微信扫码授权绑定（仅当前用户；返回二维码与过期时间；确认后凭据加密写入该成员 ImUserBinding 并启动按 bindingId 的长轮询，不写租户级接入凭据） */
  startWechatQrAuth: WechatQrAuthPayload;
  steerSession: QueuedPrompt;
  stopCloudHost: CloudHost;
  submitSessionReview: SessionReview;
  switchWorkgroupMemberModel: WorkgroupMember;
  /** 测试自动化触发器：支持 dryRun 模板渲染预览或真实执行一次测试触发（工作区可写） */
  testAutomationTrigger: TestAutomationTriggerPayload;
  /** 向指定频道绑定发送测试卡片/文本消息（Bot 所属工作区可写） */
  testBotImChannelBinding: ImChannelTestResult;
  /** 接入连通性测试（仅租户管理员；按平台验证订阅/握手/发送测试消息，结果脱敏） */
  testImAppConnection: ImConnectivityTestResult;
  /** 向本人全部有效订阅发送测试推送 */
  testPushNotification: Scalars['Boolean']['output'];
  /** 发送测试事件（即时验证连通性与验签载荷） */
  testWebhookEndpoint: WebhookTestResult;
  toggleModel: Model;
  toggleProvider: Provider;
  toggleWorkingDirectory: WorkingDirectory;
  /** @deprecated use toggleWorkingDirectory */
  toggleWorkspace: ControllerWorkspace;
  /** 在线活跃心跳（页面可见 + SSE 连接时上报；visible=false 立即失效） */
  touchNotificationActivity: Scalars['Boolean']['output'];
  unbindController: Scalars['Boolean']['output'];
  unbindExternalLogin: Scalars['Boolean']['output'];
  unbindGitHubAccount: Scalars['Boolean']['output'];
  unbindMcpServer: Scalars['Boolean']['output'];
  undoCheckpointRevert: Scalars['Boolean']['output'];
  /** 注销推送订阅（按 endpoint 归属校验） */
  unregisterPushSubscription: Scalars['Boolean']['output'];
  /** 更新自动化触发器（工作区可写；kind 不可更改） */
  updateAutomationTrigger: AutomationTrigger;
  updateBot: Bot;
  /** 更新频道绑定启停/名称/脱敏策略（公开频道脱敏不可关闭；Bot 归属不可变） */
  updateBotImChannelBinding: BotImChannelBinding;
  updateCloudHostIssuesLinkage: CloudHostIssuesLinkage;
  /** 保存当前成员的提交人设置；非法输入返回白名单错误文案 */
  updateCommitSettings: CommitSettings;
  updateConfiguredWorkflow: ConfiguredWorkflow;
  updateCustomMcpServer: CustomMcpServer;
  updateCustomTool: CustomTool;
  updateGlobalPermissionTimeout: Scalars['Boolean']['output'];
  /** 更新接入配置/启停/轮换凭据（仅租户管理员；凭据永不回读） */
  updateImAppConnection: ImAppConnection;
  updateKnowledgeBaseDocument: KnowledgeBaseDocument;
  updateKnowledgeBasePermission: KnowledgeBase;
  updateModelContextLength: Model;
  updateModelSortOrder: Array<Model>;
  /** 全量更新通知偏好（事件开关 / 免打扰时段 / 在线抑制） */
  updateNotificationPreferences: NotificationPreferences;
  updatePermissionTimeout: Scalars['Boolean']['output'];
  updateProjectBotMemory: ProjectBotMemory;
  updateProvider: Provider;
  updateQueuedPrompt: QueuedPrompt;
  updateSessionTitle: UpdateSessionTitlePayload;
  updateValutEntry: ValutEntry;
  updateWebhookEndpoint: WebhookEndpoint;
  updateWorkflowNode: WorkflowNode;
  updateWorkflowTemplate: WorkflowTemplate;
  updateWorkspaceBotMemory: WorkspaceBotMemory;
  upgradeCloudHostAgentGear: CloudHostAgentGearUpgradeResult;
  workingDirectoryArchiveImpact: WorkingDirectoryArchiveImpact;
  /** @deprecated use workingDirectoryArchiveImpact */
  workspaceArchiveImpact: WorkspaceArchiveImpact;
};


export type MutationAddTenantMemberArgs = {
  role?: InputMaybe<TenantRole>;
  tenantId: Scalars['ID']['input'];
  username: Scalars['String']['input'];
};


export type MutationAddTenantWorkspaceMemberArgs = {
  userId: Scalars['ID']['input'];
  workspaceId: Scalars['ID']['input'];
};


export type MutationArchiveCloudStorageArgs = {
  id: Scalars['ID']['input'];
};


export type MutationArchiveSessionArgs = {
  archived: Scalars['Boolean']['input'];
  id: Scalars['ID']['input'];
};


export type MutationArchiveWorkflowInstanceArgs = {
  archived: Scalars['Boolean']['input'];
  id: Scalars['ID']['input'];
};


export type MutationArchiveWorkgroupArgs = {
  destroyWorktrees?: InputMaybe<Scalars['Boolean']['input']>;
  id: Scalars['ID']['input'];
};


export type MutationAuthenticateAcpSessionArgs = {
  input?: InputMaybe<Scalars['JSON']['input']>;
  methodId: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
};


export type MutationBatchDeleteProvidersArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationBatchDisableProvidersArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationBatchEnableProvidersArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationBeginSessionTerminalTakeoverArgs = {
  sessionId: Scalars['ID']['input'];
};


export type MutationBindExternalLoginWithPasswordArgs = {
  password: Scalars['String']['input'];
  pendingToken: Scalars['String']['input'];
  username: Scalars['String']['input'];
};


export type MutationBindRemoteMcpServerArgs = {
  input: BindRemoteMcpServerInput;
};


export type MutationCancelGenerationArgs = {
  sessionId: Scalars['ID']['input'];
};


export type MutationCancelSessionReviewArgs = {
  id: Scalars['ID']['input'];
};


export type MutationCancelSessionTerminalArgs = {
  sessionId: Scalars['ID']['input'];
  terminalId: Scalars['String']['input'];
};


export type MutationChangeTenantMemberRoleArgs = {
  role: TenantRole;
  tenantId: Scalars['ID']['input'];
  userId: Scalars['ID']['input'];
};


export type MutationCleanupCloudHostIssuesLabelsArgs = {
  controllerId: Scalars['ID']['input'];
};


export type MutationClearWorkingDirectoriesArgs = {
  controllerId: Scalars['ID']['input'];
};


export type MutationClearWorkspacesArgs = {
  controllerId: Scalars['ID']['input'];
};


export type MutationCloseSessionArgs = {
  id: Scalars['ID']['input'];
};


export type MutationCommitSessionChangesArgs = {
  message: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
  stageAll?: InputMaybe<Scalars['Boolean']['input']>;
};


export type MutationCompleteHumanNodeArgs = {
  input?: InputMaybe<Scalars['String']['input']>;
  instanceId: Scalars['ID']['input'];
  nodeId: Scalars['ID']['input'];
};


export type MutationConfigureRepoWorkflowArgs = {
  input: ConfigureRepoWorkflowInput;
};


export type MutationConfigureWorkflowArgs = {
  input: ConfigureWorkflowInput;
  templateId: Scalars['ID']['input'];
};


export type MutationContinueWorkflowInstanceArgs = {
  id: Scalars['ID']['input'];
  input: ContinueWorkflowInstanceInput;
};


export type MutationCreateAutomationTriggerArgs = {
  input: CreateAutomationTriggerInput;
};


export type MutationCreateBotArgs = {
  input: CreateBotInput;
};


export type MutationCreateBotImChannelBindingArgs = {
  botId: Scalars['ID']['input'];
  input: CreateBotImChannelBindingInput;
};


export type MutationCreateCloudHostArgs = {
  input: CreateCloudHostInput;
};


export type MutationCreateCloudHostIssuesLinkageArgs = {
  input: CloudHostIssuesLinkageInput;
};


export type MutationCreateCloudStorageArgs = {
  input: CreateCloudStorageInput;
};


export type MutationCreateControllerKeyArgs = {
  input: CreateKeyInput;
};


export type MutationCreateCustomMcpServerArgs = {
  input: CreateCustomMcpServerInput;
};


export type MutationCreateCustomModelArgs = {
  input: CustomModelInput;
};


export type MutationCreateCustomToolArgs = {
  input: CreateCustomToolInput;
};


export type MutationCreateFolderArgs = {
  controllerId: Scalars['ID']['input'];
  folderName: Scalars['String']['input'];
  parentPath: Scalars['String']['input'];
};


export type MutationCreateFrontBindTicketArgs = {
  providerId: Scalars['ID']['input'];
};


export type MutationCreateGatewayArgs = {
  controllerId: Scalars['ID']['input'];
  name: Scalars['String']['input'];
  port: Scalars['Int']['input'];
};


export type MutationCreateGatewayPreviewTokenArgs = {
  controllerId: Scalars['ID']['input'];
  gatewayName: Scalars['String']['input'];
  sessionId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationCreateImAppConnectionArgs = {
  input: CreateImAppConnectionInput;
};


export type MutationCreateKnowledgeBaseArgs = {
  name: Scalars['String']['input'];
};


export type MutationCreateKnowledgeBaseDocumentArgs = {
  input: KnowledgeBaseDocumentInput;
  knowledgeBaseId: Scalars['ID']['input'];
  path: Scalars['String']['input'];
};


export type MutationCreateMcpProxyKeyArgs = {
  name: Scalars['String']['input'];
};


export type MutationCreateMyBillingApiKeyArgs = {
  name: Scalars['String']['input'];
};


export type MutationCreatePersonalAccessTokenArgs = {
  input: CreatePersonalAccessTokenInput;
};


export type MutationCreateProviderArgs = {
  input: ProviderInput;
};


export type MutationCreateSessionArgs = {
  input: CreateSessionInput;
};


export type MutationCreateSessionFromIssueArgs = {
  input: CreateSessionFromIssueInput;
};


export type MutationCreateSessionPtyTokenArgs = {
  sessionId: Scalars['ID']['input'];
};


export type MutationCreateSessionPullRequestArgs = {
  baseBranch?: InputMaybe<Scalars['String']['input']>;
  body?: InputMaybe<Scalars['String']['input']>;
  draft?: InputMaybe<Scalars['Boolean']['input']>;
  sessionId: Scalars['ID']['input'];
  title: Scalars['String']['input'];
};


export type MutationCreateTenantWorkspaceArgs = {
  name: Scalars['String']['input'];
};


export type MutationCreateValutEntryArgs = {
  input: CreateValutEntryInput;
};


export type MutationCreateWebhookEndpointArgs = {
  input: CreateWebhookEndpointInput;
};


export type MutationCreateWorkflowFromIssueArgs = {
  input: CreateWorkflowFromIssueInput;
};


export type MutationCreateWorkflowTemplateArgs = {
  input: WorkflowTemplateInput;
};


export type MutationCreateWorkgroupArgs = {
  input: CreateWorkgroupInput;
};


export type MutationCreateWorkingDirectoryArgs = {
  input: CreateWorkingDirectoryInput;
};


export type MutationCreateWorkspaceArgs = {
  input: CreateWorkspaceInput;
};


export type MutationDeleteAutomationTriggerArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteBotArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteBotImChannelBindingArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCloudHostArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCloudHostIssuesLinkageArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteConfiguredWorkflowArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCustomMcpServerArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCustomModelArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteCustomToolArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteGatewayArgs = {
  controllerId: Scalars['ID']['input'];
  name: Scalars['String']['input'];
};


export type MutationDeleteHistorySessionArgs = {
  sessionId: Scalars['ID']['input'];
  syncAgent?: InputMaybe<Scalars['Boolean']['input']>;
};


export type MutationDeleteImAppConnectionArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteKnowledgeBaseArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteKnowledgeBaseDocumentArgs = {
  knowledgeBaseId: Scalars['ID']['input'];
  path: Scalars['String']['input'];
};


export type MutationDeleteProviderArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteSessionArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteTenantWorkspaceArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteValutEntryArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteWebhookEndpointArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteWorkflowInstanceArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteWorkflowTemplateArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteWorkgroupArgs = {
  destroyWorktrees?: InputMaybe<Scalars['Boolean']['input']>;
  id: Scalars['ID']['input'];
};


export type MutationDeleteWorkingDirectoryArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteWorkspaceArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteWorktreeArgs = {
  controllerId: Scalars['ID']['input'];
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
  worktreePath: Scalars['String']['input'];
};


export type MutationDestroyCloudStorageArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDestroyWorkgroupMemberArgs = {
  id: Scalars['ID']['input'];
  memberId: Scalars['ID']['input'];
};


export type MutationDestroyWorkgroupSharedWorktreeArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDestroyWorkgroupWorktreeArgs = {
  id: Scalars['ID']['input'];
  memberId: Scalars['ID']['input'];
};


export type MutationDestroyWorkgroupWorktreesArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDispatchPrFeedbackToSessionArgs = {
  input: DispatchPrFeedbackInput;
  sessionId: Scalars['ID']['input'];
};


export type MutationDispatchQueuedPromptArgs = {
  sessionId: Scalars['ID']['input'];
};


export type MutationDistillBotMemoryArgs = {
  botId: Scalars['ID']['input'];
  previewOnly?: InputMaybe<Scalars['Boolean']['input']>;
  proposalId?: InputMaybe<Scalars['ID']['input']>;
  sessionId: Scalars['ID']['input'];
  summary?: InputMaybe<Scalars['String']['input']>;
};


export type MutationEndSessionTerminalTakeoverArgs = {
  sessionId: Scalars['ID']['input'];
};


export type MutationEnqueueSessionPromptArgs = {
  attachments?: InputMaybe<Array<MessageAttachmentInput>>;
  content: Scalars['String']['input'];
  mode?: InputMaybe<QueuedPromptMode>;
  parts?: InputMaybe<Array<PromptPartInput>>;
  sessionId: Scalars['ID']['input'];
};


export type MutationExchangeLoginTicketArgs = {
  ticket: Scalars['String']['input'];
};


export type MutationFailNodeArgs = {
  instanceId: Scalars['ID']['input'];
  nodeId: Scalars['ID']['input'];
  reason?: InputMaybe<Scalars['String']['input']>;
};


export type MutationForkCloudStorageArgs = {
  id: Scalars['ID']['input'];
  input: ForkCloudStorageInput;
};


export type MutationForkSessionArgs = {
  input: ForkSessionInput;
};


export type MutationGenerateImUserLinkCodeArgs = {
  appConnectionId: Scalars['ID']['input'];
};


export type MutationGenerateSessionCommitMessageArgs = {
  scope?: InputMaybe<GitDiffScope>;
  sessionId: Scalars['ID']['input'];
};


export type MutationHandoffSessionArgs = {
  input: HandoffSessionInput;
};


export type MutationImportHistorySessionsArgs = {
  acpServerType?: InputMaybe<Scalars['String']['input']>;
  controllerId: Scalars['ID']['input'];
  sessionIds: Array<Scalars['String']['input']>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationInitGitRepoArgs = {
  controllerId: Scalars['ID']['input'];
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationInstallCloudHostWorkloadArgs = {
  input: InstallCloudHostWorkloadInput;
};


export type MutationInstantiateWorkflowArgs = {
  input: InstantiateWorkflowInput;
};


export type MutationLoginArgs = {
  password: Scalars['String']['input'];
  username: Scalars['String']['input'];
};


export type MutationLogoutAcpSessionArgs = {
  sessionId: Scalars['ID']['input'];
};


export type MutationLogoutHarnessArgs = {
  input: LogoutHarnessInput;
};


export type MutationMarkTodoReadArgs = {
  todoId: Scalars['ID']['input'];
};


export type MutationMarkWorkgroupMessagesReadArgs = {
  id: Scalars['ID']['input'];
};


export type MutationNudgeWorkgroupMemberArgs = {
  id: Scalars['ID']['input'];
  memberId: Scalars['ID']['input'];
  note?: InputMaybe<Scalars['String']['input']>;
};


export type MutationOpenBotSessionArgs = {
  botId: Scalars['ID']['input'];
  forceNew?: InputMaybe<Scalars['Boolean']['input']>;
};


export type MutationProvisionExternalLoginArgs = {
  pendingToken: Scalars['String']['input'];
};


export type MutationPushSessionBranchArgs = {
  sessionId: Scalars['ID']['input'];
};


export type MutationRefreshAcpCapabilitiesArgs = {
  controllerId: Scalars['ID']['input'];
};


export type MutationRefreshAcpServerOptionsArgs = {
  acpServerType: Scalars['String']['input'];
  controllerId: Scalars['ID']['input'];
};


export type MutationRefreshCloudStorageUsageArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRefreshGitHubInstallationsArgs = {
  accountId: Scalars['ID']['input'];
};


export type MutationRegenerateControllerKeyArgs = {
  input: RegenerateControllerKeyInput;
};


export type MutationRegisterPushSubscriptionArgs = {
  input: RegisterPushSubscriptionInput;
};


export type MutationRejectNodeArgs = {
  instanceId: Scalars['ID']['input'];
  nodeId: Scalars['ID']['input'];
  reason: Scalars['String']['input'];
};


export type MutationReleaseResourceScopeArgs = {
  rootId: Scalars['ID']['input'];
  rootKind: ResourceScopeRootKind;
};


export type MutationRemoveQueuedPromptArgs = {
  queuedPromptId: Scalars['ID']['input'];
  sessionId: Scalars['ID']['input'];
};


export type MutationRemoveTenantMemberArgs = {
  tenantId: Scalars['ID']['input'];
  userId: Scalars['ID']['input'];
};


export type MutationRemoveTenantWorkspaceMemberArgs = {
  userId: Scalars['ID']['input'];
  workspaceId: Scalars['ID']['input'];
};


export type MutationRemoveWorkflowAdditionalPromptArgs = {
  instanceId: Scalars['ID']['input'];
  key: Scalars['String']['input'];
};


export type MutationRenameControllerArgs = {
  input: RenameInput;
};


export type MutationRenameControllerKeyArgs = {
  input: RenameInput;
};


export type MutationRenameKnowledgeBaseArgs = {
  id: Scalars['ID']['input'];
  name: Scalars['String']['input'];
};


export type MutationRenameTenantWorkspaceArgs = {
  id: Scalars['ID']['input'];
  name: Scalars['String']['input'];
};


export type MutationRenameWorkflowInstanceArgs = {
  id: Scalars['ID']['input'];
  name: Scalars['String']['input'];
};


export type MutationRespondElicitationArgs = {
  action: ElicitationAction;
  requestId: Scalars['String']['input'];
  values?: InputMaybe<Scalars['JSON']['input']>;
};


export type MutationRespondHarnessLoginArgs = {
  action: HarnessLoginAction;
  requestId: Scalars['String']['input'];
};


export type MutationRespondPermissionArgs = {
  optionId?: InputMaybe<Scalars['String']['input']>;
  outcome: Scalars['String']['input'];
  requestId: Scalars['String']['input'];
};


export type MutationRestartNodeArgs = {
  agentConfig?: InputMaybe<AgentNodeConfigInput>;
  instanceId: Scalars['ID']['input'];
  nodeId: Scalars['ID']['input'];
};


export type MutationRestoreCloudStorageToArchiveArgs = {
  id: Scalars['ID']['input'];
};


export type MutationResumeSessionArgs = {
  additionalDirectories?: InputMaybe<Array<Scalars['String']['input']>>;
  id: Scalars['ID']['input'];
};


export type MutationRetryCloudHostSetupOperationArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRetryCloudStorageArchiveArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRetryReleaseResourceScopeArgs = {
  rootId: Scalars['ID']['input'];
  rootKind: ResourceScopeRootKind;
};


export type MutationRetryWorkgroupMemberArgs = {
  id: Scalars['ID']['input'];
  memberId: Scalars['ID']['input'];
};


export type MutationRevertSessionToCheckpointArgs = {
  checkpointId: Scalars['ID']['input'];
  mode: CheckpointRevertMode;
  sessionId: Scalars['ID']['input'];
};


export type MutationRevertWorkspaceBotMemoryArgs = {
  botId: Scalars['ID']['input'];
  targetVersion: Scalars['Int']['input'];
};


export type MutationRevokeImUserBindingArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRevokeMcpProxyKeyArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRevokeMyBillingApiKeyArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRevokePersonalAccessTokenArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRotateAutomationWebhookSecretArgs = {
  id: Scalars['ID']['input'];
};


export type MutationSendSessionMessageArgs = {
  attachments?: InputMaybe<Array<MessageAttachmentInput>>;
  content: Scalars['String']['input'];
  parts?: InputMaybe<Array<PromptPartInput>>;
  sessionId: Scalars['ID']['input'];
  type?: InputMaybe<AcpMessageType>;
};


export type MutationSendWorkgroupMessageArgs = {
  id: Scalars['ID']['input'];
  input: WorkgroupMessageInput;
};


export type MutationSetControllerDefaultMcpArgs = {
  controllerId: Scalars['ID']['input'];
  customMcpServerIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  serverIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  useAllEnabled: Scalars['Boolean']['input'];
};


export type MutationSetControllerMaxConcurrentWorkflowsArgs = {
  controllerId: Scalars['ID']['input'];
  maxConcurrentWorkflows: Scalars['Int']['input'];
};


export type MutationSetControllerWorktreeDirArgs = {
  controllerId: Scalars['ID']['input'];
  worktreeDir: Scalars['String']['input'];
};


export type MutationSetMcpServerEnabledArgs = {
  enabled: Scalars['Boolean']['input'];
  id: Scalars['ID']['input'];
};


export type MutationSetSessionConfigOptionArgs = {
  configId: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
  value: Scalars['String']['input'];
};


export type MutationSetSessionModeArgs = {
  modeId: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
};


export type MutationSetSessionModelArgs = {
  modelId: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
};


export type MutationSetWorkflowAdditionalPromptArgs = {
  instanceId: Scalars['ID']['input'];
  key: Scalars['String']['input'];
  value: Scalars['String']['input'];
};


export type MutationSetWorkingDirectoryDefaultBranchArgs = {
  defaultBranch: Scalars['String']['input'];
  id: Scalars['ID']['input'];
};


export type MutationSetWorkspaceDefaultBranchArgs = {
  defaultBranch: Scalars['String']['input'];
  id: Scalars['ID']['input'];
};


export type MutationSetupCloudHostGithubProjectArgs = {
  input: SetupCloudHostGithubProjectInput;
};


export type MutationStageSessionGitFilesArgs = {
  paths: Array<Scalars['String']['input']>;
  sessionId: Scalars['ID']['input'];
  staged: Scalars['Boolean']['input'];
};


export type MutationStartHarnessLoginArgs = {
  input: StartHarnessLoginInput;
};


export type MutationStartImOAuthBindingArgs = {
  appConnectionId: Scalars['ID']['input'];
};


export type MutationStartWechatQrAuthArgs = {
  appConnectionId: Scalars['ID']['input'];
};


export type MutationSteerSessionArgs = {
  attachments?: InputMaybe<Array<MessageAttachmentInput>>;
  content?: InputMaybe<Scalars['String']['input']>;
  parts?: InputMaybe<Array<PromptPartInput>>;
  queuedPromptId?: InputMaybe<Scalars['ID']['input']>;
  sessionId: Scalars['ID']['input'];
};


export type MutationStopCloudHostArgs = {
  archiveStorage?: InputMaybe<Scalars['Boolean']['input']>;
  force?: InputMaybe<Scalars['Boolean']['input']>;
  id: Scalars['ID']['input'];
};


export type MutationSubmitSessionReviewArgs = {
  id: Scalars['ID']['input'];
  input: SubmitSessionReviewInput;
};


export type MutationSwitchWorkgroupMemberModelArgs = {
  continuePrompt?: InputMaybe<Scalars['String']['input']>;
  memberId: Scalars['ID']['input'];
  modeId?: InputMaybe<Scalars['String']['input']>;
  modelId: Scalars['String']['input'];
  workgroupId: Scalars['ID']['input'];
};


export type MutationTestAutomationTriggerArgs = {
  id: Scalars['ID']['input'];
  input?: InputMaybe<TestAutomationTriggerInput>;
};


export type MutationTestBotImChannelBindingArgs = {
  id: Scalars['ID']['input'];
};


export type MutationTestImAppConnectionArgs = {
  id: Scalars['ID']['input'];
  testUserBindingId?: InputMaybe<Scalars['ID']['input']>;
};


export type MutationTestWebhookEndpointArgs = {
  id: Scalars['ID']['input'];
};


export type MutationToggleModelArgs = {
  id: Scalars['ID']['input'];
};


export type MutationToggleProviderArgs = {
  id: Scalars['ID']['input'];
};


export type MutationToggleWorkingDirectoryArgs = {
  id: Scalars['ID']['input'];
};


export type MutationToggleWorkspaceArgs = {
  id: Scalars['ID']['input'];
};


export type MutationTouchNotificationActivityArgs = {
  visible: Scalars['Boolean']['input'];
};


export type MutationUnbindControllerArgs = {
  id: Scalars['ID']['input'];
};


export type MutationUnbindExternalLoginArgs = {
  id: Scalars['ID']['input'];
};


export type MutationUnbindGitHubAccountArgs = {
  accountId: Scalars['ID']['input'];
};


export type MutationUnbindMcpServerArgs = {
  id: Scalars['ID']['input'];
};


export type MutationUndoCheckpointRevertArgs = {
  preRevertCheckpointId: Scalars['ID']['input'];
  sessionId: Scalars['ID']['input'];
};


export type MutationUnregisterPushSubscriptionArgs = {
  endpoint: Scalars['String']['input'];
};


export type MutationUpdateAutomationTriggerArgs = {
  id: Scalars['ID']['input'];
  input: UpdateAutomationTriggerInput;
};


export type MutationUpdateBotArgs = {
  id: Scalars['ID']['input'];
  input: UpdateBotInput;
};


export type MutationUpdateBotImChannelBindingArgs = {
  id: Scalars['ID']['input'];
  input: UpdateBotImChannelBindingInput;
};


export type MutationUpdateCloudHostIssuesLinkageArgs = {
  id: Scalars['ID']['input'];
  input: CloudHostIssuesLinkageInput;
};


export type MutationUpdateCommitSettingsArgs = {
  input: CommitSettingsInput;
};


export type MutationUpdateConfiguredWorkflowArgs = {
  id: Scalars['ID']['input'];
  input: ConfigureWorkflowInput;
};


export type MutationUpdateCustomMcpServerArgs = {
  id: Scalars['ID']['input'];
  input: UpdateCustomMcpServerInput;
};


export type MutationUpdateCustomToolArgs = {
  id: Scalars['ID']['input'];
  input: UpdateCustomToolInput;
};


export type MutationUpdateGlobalPermissionTimeoutArgs = {
  timeoutAction: GlobalPermissionTimeoutAction;
};


export type MutationUpdateImAppConnectionArgs = {
  id: Scalars['ID']['input'];
  input: UpdateImAppConnectionInput;
};


export type MutationUpdateKnowledgeBaseDocumentArgs = {
  input: KnowledgeBaseDocumentInput;
  knowledgeBaseId: Scalars['ID']['input'];
  newPath?: InputMaybe<Scalars['String']['input']>;
  path: Scalars['String']['input'];
};


export type MutationUpdateKnowledgeBasePermissionArgs = {
  id: Scalars['ID']['input'];
  permissionMode: KnowledgeBasePermissionMode;
};


export type MutationUpdateModelContextLengthArgs = {
  contextLength?: InputMaybe<Scalars['Int']['input']>;
  modelId: Scalars['ID']['input'];
};


export type MutationUpdateModelSortOrderArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationUpdateNotificationPreferencesArgs = {
  input: NotificationPreferencesInput;
};


export type MutationUpdatePermissionTimeoutArgs = {
  sessionId?: InputMaybe<Scalars['ID']['input']>;
  timeoutAction: PermissionTimeoutAction;
};


export type MutationUpdateProjectBotMemoryArgs = {
  botId: Scalars['ID']['input'];
  contentMarkdown: Scalars['String']['input'];
  expectedSha256?: InputMaybe<Scalars['String']['input']>;
};


export type MutationUpdateProviderArgs = {
  id: Scalars['ID']['input'];
  input: ProviderInput;
};


export type MutationUpdateQueuedPromptArgs = {
  content: Scalars['String']['input'];
  parts?: InputMaybe<Array<PromptPartInput>>;
  queuedPromptId: Scalars['ID']['input'];
  sessionId: Scalars['ID']['input'];
};


export type MutationUpdateSessionTitleArgs = {
  input: UpdateSessionTitleInput;
};


export type MutationUpdateValutEntryArgs = {
  id: Scalars['ID']['input'];
  value: Scalars['String']['input'];
};


export type MutationUpdateWebhookEndpointArgs = {
  id: Scalars['ID']['input'];
  input: UpdateWebhookEndpointInput;
};


export type MutationUpdateWorkflowNodeArgs = {
  input: WorkflowNodeUpdateInput;
  instanceId: Scalars['ID']['input'];
  nodeId: Scalars['ID']['input'];
};


export type MutationUpdateWorkflowTemplateArgs = {
  id: Scalars['ID']['input'];
  input: WorkflowTemplateInput;
};


export type MutationUpdateWorkspaceBotMemoryArgs = {
  botId: Scalars['ID']['input'];
  contentMarkdown: Scalars['String']['input'];
  expectedVersion?: InputMaybe<Scalars['Int']['input']>;
  summary?: InputMaybe<Scalars['String']['input']>;
};


export type MutationUpgradeCloudHostAgentGearArgs = {
  controllerId: Scalars['ID']['input'];
};


export type MutationWorkingDirectoryArchiveImpactArgs = {
  id: Scalars['ID']['input'];
};


export type MutationWorkspaceArchiveImpactArgs = {
  id: Scalars['ID']['input'];
};

export type NeedsYouElicitationPayload = {
  __typename?: 'NeedsYouElicitationPayload';
  message?: Maybe<Scalars['String']['output']>;
  mode?: Maybe<Scalars['String']['output']>;
  requestId: Scalars['String']['output'];
  requestedSchema?: Maybe<Scalars['JSON']['output']>;
  url?: Maybe<Scalars['String']['output']>;
};

export type NeedsYouInbox = {
  __typename?: 'NeedsYouInbox';
  items: Array<NeedsYouItem>;
  partial: Scalars['Boolean']['output'];
  totalCount: Scalars['Int']['output'];
  truncated: Scalars['Boolean']['output'];
};

export type NeedsYouItem = {
  __typename?: 'NeedsYouItem';
  createdAt: Scalars['String']['output'];
  elicitation?: Maybe<NeedsYouElicitationPayload>;
  expiresAt?: Maybe<Scalars['String']['output']>;
  key: Scalars['ID']['output'];
  kind: NeedsYouKind;
  permission?: Maybe<NeedsYouPermissionPayload>;
  review?: Maybe<NeedsYouReviewPayload>;
  route: Scalars['String']['output'];
  sessionId?: Maybe<Scalars['ID']['output']>;
  sourceId: Scalars['ID']['output'];
  subtitle?: Maybe<Scalars['String']['output']>;
  title: Scalars['String']['output'];
  workflowHumanNode?: Maybe<NeedsYouWorkflowHumanNodePayload>;
  workgroupStalled?: Maybe<NeedsYouWorkgroupStalledPayload>;
};

export type NeedsYouKind =
  | 'ELICITATION'
  | 'PERMISSION'
  | 'SESSION_REVIEW'
  | 'WORKFLOW_HUMAN_NODE'
  | 'WORKGROUP_STALLED';

export type NeedsYouPermissionPayload = {
  __typename?: 'NeedsYouPermissionPayload';
  options: Array<PermissionOption>;
  requestId: Scalars['String']['output'];
  toolCall?: Maybe<PermissionToolCall>;
};

export type NeedsYouReviewPayload = {
  __typename?: 'NeedsYouReviewPayload';
  files: Array<Scalars['String']['output']>;
  reviewId: Scalars['ID']['output'];
  summary?: Maybe<Scalars['String']['output']>;
};

export type NeedsYouWorkflowHumanNodePayload = {
  __typename?: 'NeedsYouWorkflowHumanNodePayload';
  canReject: Scalars['Boolean']['output'];
  instanceId: Scalars['ID']['output'];
  instanceName: Scalars['String']['output'];
  nodeDescription?: Maybe<Scalars['String']['output']>;
  nodeId: Scalars['ID']['output'];
  nodeName: Scalars['String']['output'];
  nodeStatus: WorkflowNodeStatus;
  unavailableReason?: Maybe<WorkflowInstanceUnavailableReason>;
};

export type NeedsYouWorkgroupStalledPayload = {
  __typename?: 'NeedsYouWorkgroupStalledPayload';
  idleActionAt?: Maybe<Scalars['String']['output']>;
  lastSessionActivityAt?: Maybe<Scalars['String']['output']>;
  memberId: Scalars['ID']['output'];
  memberSlug: Scalars['String']['output'];
  memberSubject?: Maybe<Scalars['String']['output']>;
  statusDescription?: Maybe<Scalars['String']['output']>;
  statusSubject?: Maybe<Scalars['String']['output']>;
  workgroupId: Scalars['ID']['output'];
  workgroupName: Scalars['String']['output'];
};

export type NodeHarnessMappingInput = {
  acpServerType: Scalars['String']['input'];
  modeId?: InputMaybe<Scalars['String']['input']>;
  modelId?: InputMaybe<Scalars['String']['input']>;
  nodeId: Scalars['ID']['input'];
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

export type NotificationCategorySetting = {
  __typename?: 'NotificationCategorySetting';
  category: NotificationCategory;
  enabled: Scalars['Boolean']['output'];
};

export type NotificationCategorySettingInput = {
  category: NotificationCategory;
  enabled: Scalars['Boolean']['input'];
};

export type NotificationChannelKind =
  | 'FEISHU'
  | 'QQ'
  | 'SLACK'
  | 'WEBHOOK'
  | 'WEB_PUSH'
  | 'WECHAT'
  | 'WECOM';

export type NotificationPreferences = {
  __typename?: 'NotificationPreferences';
  categories: Array<NotificationCategorySetting>;
  quietHours: QuietHours;
  webActiveSuppression: WebActiveSuppression;
};

export type NotificationPreferencesInput = {
  categories: Array<NotificationCategorySettingInput>;
  quietHours: QuietHoursInput;
  webActiveSuppression: WebActiveSuppressionInput;
};

export type NotificationSettings = {
  __typename?: 'NotificationSettings';
  preferences: NotificationPreferences;
  push: PushStatus;
  webhooks: Array<WebhookEndpoint>;
};

export type OpenBotSessionPayload = {
  __typename?: 'OpenBotSessionPayload';
  errorCode?: Maybe<BotOpenSessionErrorCode>;
  errorMessage?: Maybe<Scalars['String']['output']>;
  reused: Scalars['Boolean']['output'];
  session?: Maybe<Session>;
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

export type PendingExternalLoginInfo = {
  __typename?: 'PendingExternalLoginInfo';
  externalUsername: Scalars['String']['output'];
  providerDisplayName: Scalars['String']['output'];
};

export type PermissionOption = {
  __typename?: 'PermissionOption';
  kind: PermissionOptionKind;
  name: Scalars['String']['output'];
  optionId: Scalars['String']['output'];
};

export type PermissionOptionKind =
  | 'allow_always'
  | 'allow_once'
  | 'reject_always'
  | 'reject_once';

export type PermissionRequestData = {
  __typename?: 'PermissionRequestData';
  options: Array<PermissionOption>;
  requestId: Scalars['String']['output'];
  sessionId: Scalars['ID']['output'];
  toolCall?: Maybe<PermissionToolCall>;
  toolCallId: Scalars['String']['output'];
};

export type PermissionTimeoutAction =
  | 'allow_once'
  | 'cancel'
  | 'reject'
  | 'use_global';

export type PermissionToolCall = {
  __typename?: 'PermissionToolCall';
  kind?: Maybe<Scalars['String']['output']>;
  locations?: Maybe<Scalars['JSON']['output']>;
  rawInput?: Maybe<Scalars['JSON']['output']>;
  title?: Maybe<Scalars['String']['output']>;
  toolCallId: Scalars['String']['output'];
};

export type PersonalAccessToken = {
  __typename?: 'PersonalAccessToken';
  createdAt: Scalars['String']['output'];
  expiresAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  lastUsedAt?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  revokedAt?: Maybe<Scalars['String']['output']>;
  scopes: Array<PatScope>;
  status: PatStatus;
  tokenPrefix: Scalars['String']['output'];
  workspaceIds: Array<Scalars['ID']['output']>;
};

export type PrFeedbackDeliveryMode =
  | 'QUEUE'
  | 'STEER';

export type ProjectBotMemory = {
  __typename?: 'ProjectBotMemory';
  botId: Scalars['ID']['output'];
  contentMarkdown: Scalars['String']['output'];
  isOfflineSnapshot: Scalars['Boolean']['output'];
  notice?: Maybe<Scalars['String']['output']>;
  sha256?: Maybe<Scalars['String']['output']>;
  syncedAt?: Maybe<Scalars['String']['output']>;
};

export type PromptCapabilities = {
  __typename?: 'PromptCapabilities';
  audio: Scalars['Boolean']['output'];
  embeddedContext: Scalars['Boolean']['output'];
  image: Scalars['Boolean']['output'];
};

export type PromptPart = {
  __typename?: 'PromptPart';
  data?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  mimeType?: Maybe<Scalars['String']['output']>;
  name?: Maybe<Scalars['String']['output']>;
  size?: Maybe<Scalars['Int']['output']>;
  text?: Maybe<Scalars['String']['output']>;
  title?: Maybe<Scalars['String']['output']>;
  type: Scalars['String']['output'];
  uri?: Maybe<Scalars['String']['output']>;
};

export type PromptPartInput = {
  data?: InputMaybe<Scalars['String']['input']>;
  mimeType?: InputMaybe<Scalars['String']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
  text?: InputMaybe<Scalars['String']['input']>;
  type: PromptPartType;
};

export type PromptPartType =
  | 'image'
  | 'text';

export type Provider = {
  __typename?: 'Provider';
  createdAt: Scalars['String']['output'];
  credentialType: CredentialType;
  credentialValue: Scalars['String']['output'];
  endpoint: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  isEnabled: Scalars['Boolean']['output'];
  models: Array<Model>;
  name: Scalars['String']['output'];
  scope: ConfigScope;
  type: ProviderType;
  updatedAt: Scalars['String']['output'];
  workspaceId?: Maybe<Scalars['ID']['output']>;
};

export type ProviderBatchPayload = {
  __typename?: 'ProviderBatchPayload';
  successCount: Scalars['Int']['output'];
};

export type ProviderInput = {
  credentialType?: CredentialType;
  credentialValue: Scalars['String']['input'];
  endpoint: Scalars['String']['input'];
  name: Scalars['String']['input'];
  type: ProviderType;
};

export type ProviderModelOption = {
  __typename?: 'ProviderModelOption';
  contextLength?: Maybe<Scalars['Int']['output']>;
  name: Scalars['String']['output'];
};

export type ProviderSummary = {
  __typename?: 'ProviderSummary';
  id: Scalars['ID']['output'];
  isEnabled: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  scope: ConfigScope;
  type: ProviderType;
};

export type ProviderType =
  | 'Anthropic'
  | 'OpenAI';

export type PushBranchPayload = {
  __typename?: 'PushBranchPayload';
  ahead?: Maybe<Scalars['Int']['output']>;
  behind?: Maybe<Scalars['Int']['output']>;
  branch?: Maybe<Scalars['String']['output']>;
  code?: Maybe<GitErrorCode>;
  error?: Maybe<Scalars['String']['output']>;
  remote?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type PushStatus = {
  __typename?: 'PushStatus';
  enabled: Scalars['Boolean']['output'];
  subscriptions: Array<PushSubscriptionInfo>;
  vapidPublicKey?: Maybe<Scalars['String']['output']>;
};

export type PushSubscriptionInfo = {
  __typename?: 'PushSubscriptionInfo';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  lastUsedAt?: Maybe<Scalars['String']['output']>;
  userAgent?: Maybe<Scalars['String']['output']>;
};

export type PushSubscriptionKeysInput = {
  auth: Scalars['String']['input'];
  p256dh: Scalars['String']['input'];
};

export type Query = {
  __typename?: 'Query';
  acpCapabilities: Array<AcpCapability>;
  acpServerOptions: AcpServerOptions;
  authProviders: Array<AuthProviderInfo>;
  /** 触发器执行历史（按 createdAt,_id 倒序稳定游标分页；first 缺省 20，最大 100） */
  automationRuns: AutomationRunConnection;
  /** 单条自动化触发器详情（仅当前工作区可见） */
  automationTrigger?: Maybe<AutomationTrigger>;
  /** 当前工作区自动化触发器列表（可按类型与启用态筛选） */
  automationTriggers: Array<AutomationTrigger>;
  /** 内置外部系统 Webhook 模板预设列表（GitLab / Linear / Jira / 监控告警） */
  automationWebhookPresets: Array<AutomationWebhookPreset>;
  bot?: Maybe<Bot>;
  /** 指定 Bot 的 IM 频道路由绑定（Bot 所属工作区可见） */
  botImChannelBindings: Array<BotImChannelBinding>;
  botModelCandidates: Array<Model>;
  botToolGroups: Array<BotToolGroupMeta>;
  bots: Array<Bot>;
  browseFolder: Array<FolderEntry>;
  cloudHost?: Maybe<CloudHost>;
  cloudHostBillingQuote: CloudHostBillingQuote;
  cloudHostCapabilities: CloudHostCapabilities;
  cloudHostIssuesLinkages: Array<CloudHostIssuesLinkage>;
  cloudHostSetupOperation?: Maybe<CloudHostSetupOperation>;
  cloudHostSpecBillingQuote: CloudHostSpecBillingQuote;
  cloudHostSpecs: Array<CloudHostSpec>;
  cloudHostStopImpact: CloudHostStopImpact;
  cloudHostWorkloadCatalog: Array<CloudHostWorkloadItem>;
  cloudHostWorkloads: Array<CloudHostWorkloadItem>;
  cloudStorage?: Maybe<CloudStorage>;
  cloudStorageBillingQuote: CloudStorageBillingQuote;
  cloudStorageCapabilities: CloudStorageCapabilities;
  cloudStorages: Array<CloudStorage>;
  /** 当前成员的提交人设置（对云容器与本地 Worktree 生效（本地非 Worktree 提交仍由本机 git 配置决定））；从未保存返回 UNSET 默认值 */
  commitSettings: CommitSettings;
  configuredWorkflow?: Maybe<ConfiguredWorkflow>;
  configuredWorkflows: Array<ConfiguredWorkflow>;
  controller?: Maybe<Controller>;
  controllerKeys: Array<ControllerKey>;
  /** @deprecated use workingDirectories */
  controllerWorkspaces: Array<ControllerWorkspace>;
  controllers: Array<Controller>;
  customMcpServer?: Maybe<CustomMcpServer>;
  customMcpServers: Array<CustomMcpServer>;
  customTool?: Maybe<CustomTool>;
  customTools: Array<CustomTool>;
  detectGitRepo: GitRepoInfo;
  gateways: GatewayList;
  getHomeDirectory?: Maybe<Scalars['String']['output']>;
  getTodoList: Array<TodoItem>;
  getUnreadTodoCount: Scalars['Int']['output'];
  githubAccounts: Array<GitHubAccount>;
  githubAppUrl: GitHubAppUrl;
  harnessLoginStatus: HarnessLoginStatus;
  homeOverview: HomeOverview;
  /** 单条 IM 应用配置（仅租户管理员） */
  imAppConnection?: Maybe<ImAppConnection>;
  /** 租户级 IM 应用配置列表（仅租户管理员可见；凭据仅返回已配置键名） */
  imAppConnections: Array<ImAppConnection>;
  /** 当前用户可显式绑定的已启用 IM 平台接入（成员视图） */
  imBindableApps: Array<ImBindableApp>;
  /** 本人已绑定与被解绑的 IM 账号（仅本人可见；不返回他人绑定） */
  imUserBindings: Array<ImUserBinding>;
  knowledgeBaseDocument?: Maybe<KnowledgeBaseDocument>;
  knowledgeBaseDocuments: Array<KnowledgeBaseDocumentMeta>;
  knowledgeBaseEvents: Array<KnowledgeBaseEvent>;
  knowledgeBaseTree: Array<KnowledgeBaseTreeItem>;
  knowledgeBases: Array<KnowledgeBase>;
  listHistorySessions: HistorySessionPage;
  mcpProxyKeys: Array<McpProxyKey>;
  mcpServer?: Maybe<McpServer>;
  mcpServers: Array<McpServer>;
  me?: Maybe<User>;
  models: Array<Model>;
  modelsByProvider: Array<Model>;
  myBillingAccount: BillingAccount;
  myBillingApiCalls: Array<BillingApiCall>;
  myBillingApiKeys: Array<BillingApiKey>;
  myBillingInvoices: Array<BillingInvoice>;
  myBillingReceipt?: Maybe<BillingReceipt>;
  myBillingReceipts: Array<BillingReceipt>;
  myBillingRollups: Array<BillingRollup>;
  myCloudHosts: Array<CloudHost>;
  myExternalLogins: Array<ExternalLoginInfo>;
  myTenants: Array<TenantMembership>;
  myWorkspaces: Array<Workspace>;
  needsYouInbox: NeedsYouInbox;
  /** 通知设置聚合（偏好 + 推送状态 + Webhook 列表；分支独立、按需查询） */
  notificationSettings: NotificationSettings;
  pendingExternalLoginInfo?: Maybe<PendingExternalLoginInfo>;
  personalAccessTokens: Array<PersonalAccessToken>;
  /** 当前账户对应的个人租户绑定的全部 GitHub 帐号（「导入Github帐号信息」弹窗数据源） */
  personalGithubAccounts: Array<GitHubAccount>;
  previewCheckpointRevert: CheckpointRevertPreview;
  /** 实时校验 5 段 Cron 与 IANA 时区，并预览未来 count（1~10，默认 5）次运行时间 */
  previewCronSchedule: CronSchedulePreview;
  projectBotMemory: ProjectBotMemory;
  providerModelOptions: Array<ProviderModelOption>;
  providers: Array<Provider>;
  queuedPrompt?: Maybe<QueuedPrompt>;
  quickJumpSearch: QuickJumpResult;
  repoIssueDetail: RepoIssueDetail;
  repoIssues: RepoIssueConnection;
  repoKnowledgeBaseDocument?: Maybe<RepoKnowledgeBaseDocument>;
  repoKnowledgeBaseDocumentChildren: Array<RepoKnowledgeBaseNode>;
  repoKnowledgeBaseHosts: Array<RepoKnowledgeBaseHost>;
  repoKnowledgeBases: Array<RepoKnowledgeBase>;
  /**
   * 仓库已有标签列表只读查询（Issue #949 方案）。
   * 鉴权、来源解析、缓存隔离与错误码口径与 repoIssues 完全一致：
   * - App 授权命中优先（只读权限档案 token 调用 REST GET /repos/{owner}/{repo}/labels）；
   * - 未命中且提供 controllerId + workingDirectoryId 成对上下文时经只读 gh `label_list` 回退；
   * - 未授权/不存在/跨工作区统一 GITHUB_REPO_NOT_AUTHORIZED（不泄露仓库存在性）；
   * - controllerId 与 workingDirectoryId 必须成对提供，否则 GITHUB_VALIDATION_ERROR。
   */
  repoLabels: RepoLabelList;
  repoPullRequestDetail: RepoPullRequestDetail;
  repoPullRequests: RepoPullRequestConnection;
  repoWorkflowTemplates: Array<RepoWorkflowTemplate>;
  searchAccounts: Array<AccountSummary>;
  session?: Maybe<Session>;
  sessionCheckpoints: Array<SessionCheckpoint>;
  sessionFileContent: SessionFileContent;
  sessionGitDiff: SessionGitDiff;
  sessionGitStatus: SessionGitStatus;
  sessionInteractions: Array<SessionInteraction>;
  sessionMessages: Array<AcpMessage>;
  sessionPullRequest?: Maybe<SessionPullRequest>;
  sessionPullRequestDetails?: Maybe<RepoPullRequestDetail>;
  sessionReview?: Maybe<SessionReview>;
  sessionReviews: Array<SessionReview>;
  sessionSubagents: Array<SubagentNode>;
  sessionTerminals: Array<SessionTerminal>;
  sessions: Array<Session>;
  settingsOverview: SettingsOverview;
  tenantMembers: Array<WorkspaceMember>;
  valutEntries: Array<ValutNamespaceGroup>;
  valutManualOptions: Array<ValutEntry>;
  visibleWorkingDirectories: Array<WorkingDirectory>;
  /** 查询本人发起的个人微信扫码授权会话状态（轮询用） */
  wechatQrAuthSession: WechatQrAuthPayload;
  workflowInstance?: Maybe<WorkflowInstance>;
  workflowInstances: WorkflowInstanceConnection;
  workflowTemplate?: Maybe<WorkflowTemplate>;
  workflowTemplates: Array<WorkflowTemplate>;
  workgroup?: Maybe<Workgroup>;
  workgroupMessageBody?: Maybe<WorkgroupMessageBody>;
  workgroupSharedWorktree?: Maybe<WorkgroupSharedWorktree>;
  workgroupSummaries: Array<WorkgroupSummary>;
  workgroupWorktrees: Array<WorkgroupWorktree>;
  workgroups: Array<Workgroup>;
  workingDirectories: Array<WorkingDirectory>;
  workingDirectoryGitHubRepo: WorkingDirectoryGitHubRepo;
  workingDirectoryWorktrees: Array<WorkingDirectoryWorktree>;
  workspaceBotMemory?: Maybe<WorkspaceBotMemory>;
  workspaceBotMemoryEvents: Array<WorkspaceBotMemoryEvent>;
  workspaceMembers: Array<WorkspaceMember>;
  /** @deprecated use workingDirectoryWorktrees */
  workspaceWorktrees: Array<WorkspaceWorktree>;
  /** @deprecated use visibleWorkingDirectories */
  workspaces: Array<ControllerWorkspace>;
};


export type QueryAcpCapabilitiesArgs = {
  controllerId: Scalars['ID']['input'];
};


export type QueryAcpServerOptionsArgs = {
  acpServerType: Scalars['String']['input'];
  controllerId: Scalars['ID']['input'];
};


export type QueryAutomationRunsArgs = {
  after?: InputMaybe<Scalars['String']['input']>;
  first?: InputMaybe<Scalars['Int']['input']>;
  triggerId: Scalars['ID']['input'];
};


export type QueryAutomationTriggerArgs = {
  id: Scalars['ID']['input'];
};


export type QueryAutomationTriggersArgs = {
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  kind?: InputMaybe<AutomationTriggerKind>;
};


export type QueryBotArgs = {
  id: Scalars['ID']['input'];
};


export type QueryBotImChannelBindingsArgs = {
  botId: Scalars['ID']['input'];
};


export type QueryBotsArgs = {
  scope?: InputMaybe<BotScope>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryBrowseFolderArgs = {
  controllerId: Scalars['ID']['input'];
  path?: InputMaybe<Scalars['String']['input']>;
};


export type QueryCloudHostArgs = {
  id: Scalars['ID']['input'];
};


export type QueryCloudHostIssuesLinkagesArgs = {
  controllerId: Scalars['ID']['input'];
};


export type QueryCloudHostSetupOperationArgs = {
  id: Scalars['ID']['input'];
};


export type QueryCloudHostSpecBillingQuoteArgs = {
  specId: Scalars['ID']['input'];
};


export type QueryCloudHostStopImpactArgs = {
  id: Scalars['ID']['input'];
};


export type QueryCloudHostWorkloadCatalogArgs = {
  containerKey?: InputMaybe<Scalars['String']['input']>;
};


export type QueryCloudHostWorkloadsArgs = {
  controllerId: Scalars['ID']['input'];
};


export type QueryCloudStorageArgs = {
  id: Scalars['ID']['input'];
};


export type QueryCloudStorageBillingQuoteArgs = {
  sizeGi?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryCloudStoragesArgs = {
  includeDestroyed?: InputMaybe<Scalars['Boolean']['input']>;
  onlyAttachable?: InputMaybe<Scalars['Boolean']['input']>;
};


export type QueryConfiguredWorkflowArgs = {
  id: Scalars['ID']['input'];
};


export type QueryConfiguredWorkflowsArgs = {
  controllerId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryControllerArgs = {
  id: Scalars['ID']['input'];
};


export type QueryControllerWorkspacesArgs = {
  controllerId: Scalars['ID']['input'];
};


export type QueryCustomMcpServerArgs = {
  id: Scalars['ID']['input'];
};


export type QueryCustomToolArgs = {
  id: Scalars['ID']['input'];
};


export type QueryDetectGitRepoArgs = {
  controllerId: Scalars['ID']['input'];
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryGatewaysArgs = {
  controllerId: Scalars['ID']['input'];
};


export type QueryGetHomeDirectoryArgs = {
  controllerId: Scalars['ID']['input'];
};


export type QueryHarnessLoginStatusArgs = {
  controllerId: Scalars['ID']['input'];
  serverType: Scalars['String']['input'];
};


export type QueryImAppConnectionArgs = {
  id: Scalars['ID']['input'];
};


export type QueryImUserBindingsArgs = {
  platform?: InputMaybe<ImPlatform>;
};


export type QueryKnowledgeBaseDocumentArgs = {
  knowledgeBaseId: Scalars['ID']['input'];
  path: Scalars['String']['input'];
};


export type QueryKnowledgeBaseDocumentsArgs = {
  knowledgeBaseId: Scalars['ID']['input'];
  prefix?: InputMaybe<Scalars['String']['input']>;
};


export type QueryKnowledgeBaseEventsArgs = {
  before?: InputMaybe<Scalars['String']['input']>;
  knowledgeBaseId: Scalars['ID']['input'];
  limit?: InputMaybe<Scalars['Int']['input']>;
  path?: InputMaybe<Scalars['String']['input']>;
};


export type QueryListHistorySessionsArgs = {
  acpServerType?: InputMaybe<Scalars['String']['input']>;
  controllerId: Scalars['ID']['input'];
  cursor?: InputMaybe<Scalars['String']['input']>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryMcpServerArgs = {
  id: Scalars['ID']['input'];
};


export type QueryModelsByProviderArgs = {
  providerId: Scalars['ID']['input'];
};


export type QueryMyBillingApiCallsArgs = {
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
  status?: InputMaybe<Scalars['String']['input']>;
};


export type QueryMyBillingInvoicesArgs = {
  category?: InputMaybe<BillingCategory>;
  from?: InputMaybe<Scalars['String']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
  to?: InputMaybe<Scalars['String']['input']>;
  type?: InputMaybe<BillingLedgerType>;
};


export type QueryMyBillingReceiptArgs = {
  invoiceId: Scalars['ID']['input'];
};


export type QueryMyBillingReceiptsArgs = {
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryMyBillingRollupsArgs = {
  from: Scalars['String']['input'];
  granularity: BillingRollupGranularity;
  to: Scalars['String']['input'];
};


export type QueryNeedsYouInboxArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryPendingExternalLoginInfoArgs = {
  pendingToken: Scalars['String']['input'];
};


export type QueryPreviewCheckpointRevertArgs = {
  checkpointId: Scalars['ID']['input'];
  sessionId: Scalars['ID']['input'];
};


export type QueryPreviewCronScheduleArgs = {
  count?: InputMaybe<Scalars['Int']['input']>;
  cronExpr: Scalars['String']['input'];
  timezone: Scalars['String']['input'];
};


export type QueryProjectBotMemoryArgs = {
  botId: Scalars['ID']['input'];
};


export type QueryProviderModelOptionsArgs = {
  providerId: Scalars['ID']['input'];
};


export type QueryQueuedPromptArgs = {
  queuedPromptId: Scalars['ID']['input'];
  sessionId: Scalars['ID']['input'];
};


export type QueryQuickJumpSearchArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
  query: Scalars['String']['input'];
};


export type QueryRepoIssueDetailArgs = {
  controllerId?: InputMaybe<Scalars['ID']['input']>;
  number: Scalars['Int']['input'];
  refresh?: InputMaybe<Scalars['Boolean']['input']>;
  repoFullName: Scalars['String']['input'];
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryRepoIssuesArgs = {
  controllerId?: InputMaybe<Scalars['ID']['input']>;
  labels?: InputMaybe<Array<Scalars['String']['input']>>;
  page?: InputMaybe<Scalars['Int']['input']>;
  perPage?: InputMaybe<Scalars['Int']['input']>;
  refresh?: InputMaybe<Scalars['Boolean']['input']>;
  repoFullName: Scalars['String']['input'];
  state?: InputMaybe<RepoListState>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryRepoKnowledgeBaseDocumentArgs = {
  id: Scalars['ID']['input'];
  path: Scalars['String']['input'];
};


export type QueryRepoKnowledgeBaseDocumentChildrenArgs = {
  id: Scalars['ID']['input'];
  path?: InputMaybe<Scalars['String']['input']>;
};


export type QueryRepoKnowledgeBasesArgs = {
  refresh?: InputMaybe<Scalars['Boolean']['input']>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryRepoLabelsArgs = {
  controllerId?: InputMaybe<Scalars['ID']['input']>;
  refresh?: InputMaybe<Scalars['Boolean']['input']>;
  repoFullName: Scalars['String']['input'];
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryRepoPullRequestDetailArgs = {
  controllerId?: InputMaybe<Scalars['ID']['input']>;
  number: Scalars['Int']['input'];
  refresh?: InputMaybe<Scalars['Boolean']['input']>;
  repoFullName: Scalars['String']['input'];
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryRepoPullRequestsArgs = {
  controllerId?: InputMaybe<Scalars['ID']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  perPage?: InputMaybe<Scalars['Int']['input']>;
  refresh?: InputMaybe<Scalars['Boolean']['input']>;
  repoFullName: Scalars['String']['input'];
  state?: InputMaybe<RepoListState>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryRepoWorkflowTemplatesArgs = {
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};


export type QuerySearchAccountsArgs = {
  keyword: Scalars['String']['input'];
};


export type QuerySessionArgs = {
  id: Scalars['ID']['input'];
};


export type QuerySessionCheckpointsArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QuerySessionFileContentArgs = {
  path: Scalars['String']['input'];
  sessionId: Scalars['ID']['input'];
};


export type QuerySessionGitDiffArgs = {
  baseBranch?: InputMaybe<Scalars['String']['input']>;
  filePath?: InputMaybe<Scalars['String']['input']>;
  fromCheckpointId?: InputMaybe<Scalars['ID']['input']>;
  scope: GitDiffScope;
  sessionId: Scalars['ID']['input'];
  staged?: InputMaybe<Scalars['Boolean']['input']>;
  toCheckpointId?: InputMaybe<Scalars['ID']['input']>;
};


export type QuerySessionGitStatusArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QuerySessionInteractionsArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QuerySessionMessagesArgs = {
  before?: InputMaybe<Scalars['ID']['input']>;
  limit?: InputMaybe<Scalars['Int']['input']>;
  sessionId: Scalars['ID']['input'];
  subagentId?: InputMaybe<Scalars['String']['input']>;
};


export type QuerySessionPullRequestArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QuerySessionPullRequestDetailsArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QuerySessionReviewArgs = {
  id: Scalars['ID']['input'];
};


export type QuerySessionReviewsArgs = {
  sessionId?: InputMaybe<Scalars['ID']['input']>;
  status?: InputMaybe<SessionReviewStatus>;
  statuses?: InputMaybe<Array<SessionReviewStatus>>;
};


export type QuerySessionSubagentsArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QuerySessionTerminalsArgs = {
  sessionId: Scalars['ID']['input'];
};


export type QuerySessionsArgs = {
  archived?: InputMaybe<Scalars['Boolean']['input']>;
  controllerId?: InputMaybe<Scalars['ID']['input']>;
  includeWorkflowSessions?: InputMaybe<Scalars['Boolean']['input']>;
};


export type QueryTenantMembersArgs = {
  tenantId: Scalars['ID']['input'];
};


export type QueryWechatQrAuthSessionArgs = {
  qrId: Scalars['ID']['input'];
};


export type QueryWorkflowInstanceArgs = {
  id: Scalars['ID']['input'];
};


export type QueryWorkflowInstancesArgs = {
  after?: InputMaybe<Scalars['String']['input']>;
  archived?: InputMaybe<Scalars['Boolean']['input']>;
  controllerId?: InputMaybe<Scalars['ID']['input']>;
  first?: InputMaybe<Scalars['Int']['input']>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryWorkflowTemplateArgs = {
  id: Scalars['ID']['input'];
};


export type QueryWorkgroupArgs = {
  id: Scalars['ID']['input'];
};


export type QueryWorkgroupMessageBodyArgs = {
  id: Scalars['ID']['input'];
};


export type QueryWorkgroupSharedWorktreeArgs = {
  id: Scalars['ID']['input'];
};


export type QueryWorkgroupSummariesArgs = {
  archived?: InputMaybe<Scalars['Boolean']['input']>;
};


export type QueryWorkgroupWorktreesArgs = {
  id: Scalars['ID']['input'];
};


export type QueryWorkgroupsArgs = {
  archived?: InputMaybe<Scalars['Boolean']['input']>;
};


export type QueryWorkingDirectoriesArgs = {
  controllerId: Scalars['ID']['input'];
};


export type QueryWorkingDirectoryGitHubRepoArgs = {
  controllerId: Scalars['ID']['input'];
  workingDirectoryId: Scalars['ID']['input'];
};


export type QueryWorkingDirectoryWorktreesArgs = {
  controllerId: Scalars['ID']['input'];
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};


export type QueryWorkspaceBotMemoryArgs = {
  botId: Scalars['ID']['input'];
};


export type QueryWorkspaceBotMemoryEventsArgs = {
  before?: InputMaybe<Scalars['ID']['input']>;
  botId: Scalars['ID']['input'];
  limit?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryWorkspaceMembersArgs = {
  workspaceId: Scalars['ID']['input'];
};


export type QueryWorkspaceWorktreesArgs = {
  controllerId: Scalars['ID']['input'];
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
  workspaceId?: InputMaybe<Scalars['ID']['input']>;
};

export type QueuedPrompt = {
  __typename?: 'QueuedPrompt';
  content: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  error?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  mode: QueuedPromptMode;
  parts: Array<PromptPart>;
  sessionId: Scalars['ID']['output'];
  status: QueuedPromptStatus;
  updatedAt: Scalars['String']['output'];
};

export type QueuedPromptMode =
  | 'QUEUE'
  | 'STEER';

export type QueuedPromptStatus =
  | 'CANCELLED'
  | 'DISPATCHING'
  | 'PENDING';

export type QuickJumpItem = {
  __typename?: 'QuickJumpItem';
  id: Scalars['ID']['output'];
  kind: QuickJumpKind;
  route: Scalars['String']['output'];
  subtitle?: Maybe<Scalars['String']['output']>;
  title: Scalars['String']['output'];
  updatedAt?: Maybe<Scalars['String']['output']>;
  workspaceId?: Maybe<Scalars['ID']['output']>;
};

export type QuickJumpKind =
  | 'BOT'
  | 'CONTROLLER'
  | 'KNOWLEDGE_BASE_DOCUMENT'
  | 'SESSION'
  | 'WORKFLOW_INSTANCE'
  | 'WORKGROUP'
  | 'WORKING_DIRECTORY';

export type QuickJumpResult = {
  __typename?: 'QuickJumpResult';
  items: Array<QuickJumpItem>;
  partial: Scalars['Boolean']['output'];
  truncated: Scalars['Boolean']['output'];
};

export type QuietHours = {
  __typename?: 'QuietHours';
  enabled: Scalars['Boolean']['output'];
  endTime: Scalars['String']['output'];
  startTime: Scalars['String']['output'];
  timezone: Scalars['String']['output'];
};

export type QuietHoursInput = {
  enabled: Scalars['Boolean']['input'];
  endTime: Scalars['String']['input'];
  startTime: Scalars['String']['input'];
  timezone: Scalars['String']['input'];
};

export type RegenerateControllerKeyInput = {
  controllerId: Scalars['ID']['input'];
};

export type RegisterPushSubscriptionInput = {
  endpoint: Scalars['String']['input'];
  expirationTime?: InputMaybe<Scalars['String']['input']>;
  keys: PushSubscriptionKeysInput;
};

export type RenameInput = {
  id: Scalars['ID']['input'];
  name: Scalars['String']['input'];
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

export type RepoCheckRun = {
  __typename?: 'RepoCheckRun';
  completedAt?: Maybe<Scalars['String']['output']>;
  conclusion?: Maybe<RepoCheckConclusion>;
  failureExcerpt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  startedAt?: Maybe<Scalars['String']['output']>;
  status: RepoCheckStatus;
  summary?: Maybe<Scalars['String']['output']>;
  url?: Maybe<Scalars['String']['output']>;
};

export type RepoCheckStatus =
  | 'COMPLETED'
  | 'IN_PROGRESS'
  | 'QUEUED';

export type RepoIssueComment = {
  __typename?: 'RepoIssueComment';
  authorAvatarUrl?: Maybe<Scalars['String']['output']>;
  authorLogin?: Maybe<Scalars['String']['output']>;
  body: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  updatedAt: Scalars['String']['output'];
  url?: Maybe<Scalars['String']['output']>;
};

export type RepoIssueConnection = {
  __typename?: 'RepoIssueConnection';
  fetchedAt: Scalars['String']['output'];
  hasMore: Scalars['Boolean']['output'];
  items: Array<RepoIssueSummary>;
  page: Scalars['Int']['output'];
  perPage: Scalars['Int']['output'];
  source: GitHubTrackerSource;
};

export type RepoIssueDetail = {
  __typename?: 'RepoIssueDetail';
  body: Scalars['String']['output'];
  comments: Array<RepoIssueComment>;
  commentsTruncated: Scalars['Boolean']['output'];
  fetchedAt: Scalars['String']['output'];
  issue: RepoIssueSummary;
  repoFullName: Scalars['String']['output'];
  source: GitHubTrackerSource;
};

export type RepoIssueLabel = {
  __typename?: 'RepoIssueLabel';
  color?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
};

export type RepoIssueState =
  | 'CLOSED'
  | 'OPEN';

export type RepoIssueSummary = {
  __typename?: 'RepoIssueSummary';
  authorAvatarUrl?: Maybe<Scalars['String']['output']>;
  authorLogin?: Maybe<Scalars['String']['output']>;
  commentCount: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  labels: Array<RepoIssueLabel>;
  number: Scalars['Int']['output'];
  repoFullName: Scalars['String']['output'];
  state: RepoIssueState;
  title: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
  url: Scalars['String']['output'];
};

export type RepoKnowledgeBase = {
  __typename?: 'RepoKnowledgeBase';
  /** @deprecated use controllerId */
  cloudHostId: Scalars['ID']['output'];
  /** @deprecated use controllerName */
  cloudHostName: Scalars['String']['output'];
  controllerId: Scalars['ID']['output'];
  controllerName: Scalars['String']['output'];
  description: Scalars['String']['output'];
  documentCount: Scalars['Int']['output'];
  errors: Array<Scalars['String']['output']>;
  folder: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  source: RepoKnowledgeBaseSource;
  truncated: Scalars['Boolean']['output'];
  valid: Scalars['Boolean']['output'];
  workingDirectoryId: Scalars['ID']['output'];
  /** @deprecated use workingDirectoryId */
  workspaceId: Scalars['ID']['output'];
};

export type RepoKnowledgeBaseDocument = {
  __typename?: 'RepoKnowledgeBaseDocument';
  content: Scalars['String']['output'];
  path: Scalars['String']['output'];
  title: Scalars['String']['output'];
};

export type RepoKnowledgeBaseHost = {
  __typename?: 'RepoKnowledgeBaseHost';
  /** @deprecated use controllerId */
  cloudHostId: Scalars['ID']['output'];
  /** @deprecated use controllerName */
  cloudHostName: Scalars['String']['output'];
  controllerId: Scalars['ID']['output'];
  controllerName: Scalars['String']['output'];
  controllerType: ControllerType;
  scanSupported: Scalars['Boolean']['output'];
  workingDirectoryId: Scalars['ID']['output'];
  workingDirectoryName: Scalars['String']['output'];
  /** @deprecated use workingDirectoryId */
  workspaceId: Scalars['ID']['output'];
  /** @deprecated use workingDirectoryName */
  workspaceName: Scalars['String']['output'];
};

export type RepoKnowledgeBaseNode = {
  __typename?: 'RepoKnowledgeBaseNode';
  error?: Maybe<Scalars['String']['output']>;
  kind: RepoKnowledgeBaseNodeKind;
  name: Scalars['String']['output'];
  path: Scalars['String']['output'];
};

export type RepoKnowledgeBaseNodeKind =
  | 'DOCUMENT'
  | 'FOLDER';

export type RepoKnowledgeBaseSource =
  | 'DOCS'
  | 'DOCS_ROOT'
  | 'ZAG'
  | 'ZAG_BOTS';

/** 仓库标签列表只读派生结果（不落库；与 Tracker 读模型同权限/缓存/来源口径） */
export type RepoLabelList = {
  __typename?: 'RepoLabelList';
  /** 数据获取时间（ISO 8601）；命中缓存时保留写入时时间 */
  fetchedAt: Scalars['String']['output'];
  /** 当前仓库标签，按名称升序（大小写不敏感）去重排序；最多返回 500 项 */
  items: Array<RepoIssueLabel>;
  /** 数据来源（平台 GitHub App 只读 token 或本地 gh 只读回退） */
  source: GitHubTrackerSource;
  /** 仓库标签总数超过单次上限（500）时为 true；前端提示可手动输入其他标签 */
  truncated: Scalars['Boolean']['output'];
};

export type RepoListState =
  | 'ALL'
  | 'CLOSED'
  | 'OPEN';

export type RepoPullRequestConnection = {
  __typename?: 'RepoPullRequestConnection';
  fetchedAt: Scalars['String']['output'];
  hasMore: Scalars['Boolean']['output'];
  items: Array<RepoPullRequestSummary>;
  page: Scalars['Int']['output'];
  perPage: Scalars['Int']['output'];
  source: GitHubTrackerSource;
};

export type RepoPullRequestDetail = {
  __typename?: 'RepoPullRequestDetail';
  additions: Scalars['Int']['output'];
  body: Scalars['String']['output'];
  changedFiles: Scalars['Int']['output'];
  checkRuns: Array<RepoCheckRun>;
  checkRunsTruncated: Scalars['Boolean']['output'];
  comments: Array<RepoIssueComment>;
  commits: Scalars['Int']['output'];
  deletions: Scalars['Int']['output'];
  fetchedAt: Scalars['String']['output'];
  pullRequest: RepoPullRequestSummary;
  repoFullName: Scalars['String']['output'];
  reviewThreads: Array<RepoReviewThread>;
  reviewThreadsTruncated: Scalars['Boolean']['output'];
  source: GitHubTrackerSource;
};

export type RepoPullRequestState =
  | 'CLOSED'
  | 'MERGED'
  | 'OPEN';

export type RepoPullRequestSummary = {
  __typename?: 'RepoPullRequestSummary';
  authorAvatarUrl?: Maybe<Scalars['String']['output']>;
  authorLogin?: Maybe<Scalars['String']['output']>;
  baseBranch: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  draft: Scalars['Boolean']['output'];
  headBranch: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  number: Scalars['Int']['output'];
  repoFullName: Scalars['String']['output'];
  state: RepoPullRequestState;
  title: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
  url: Scalars['String']['output'];
};

export type RepoReviewComment = {
  __typename?: 'RepoReviewComment';
  authorAvatarUrl?: Maybe<Scalars['String']['output']>;
  authorLogin?: Maybe<Scalars['String']['output']>;
  body: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  url?: Maybe<Scalars['String']['output']>;
};

export type RepoReviewThread = {
  __typename?: 'RepoReviewThread';
  authorLogin?: Maybe<Scalars['String']['output']>;
  body: Scalars['String']['output'];
  comments: Array<RepoReviewComment>;
  diffHunk: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  isOutdated: Scalars['Boolean']['output'];
  isResolved: Scalars['Boolean']['output'];
  line?: Maybe<Scalars['Int']['output']>;
  path: Scalars['String']['output'];
  side?: Maybe<Scalars['String']['output']>;
  url?: Maybe<Scalars['String']['output']>;
};

export type RepoWorkflowTemplate = {
  __typename?: 'RepoWorkflowTemplate';
  description?: Maybe<Scalars['String']['output']>;
  errors: Array<Scalars['String']['output']>;
  fileName: Scalars['String']['output'];
  name?: Maybe<Scalars['String']['output']>;
  nodeCount?: Maybe<Scalars['Int']['output']>;
  nodes: Array<WorkflowTemplateNode>;
  valid: Scalars['Boolean']['output'];
};

export type ResourceCreatedBy =
  | 'AI'
  | 'HUMAN';

export type ResourceScope = {
  __typename?: 'ResourceScope';
  activeSessionCount: Scalars['Int']['output'];
  canRelease: Scalars['Boolean']['output'];
  canRetryRelease: Scalars['Boolean']['output'];
  children: Array<ResourceScopeChild>;
  controllerId: Scalars['ID']['output'];
  createdAt: Scalars['String']['output'];
  degradeReason?: Maybe<Scalars['String']['output']>;
  gateways: Array<Gateway>;
  id: Scalars['ID']['output'];
  isolationMode: ResourceScopeIsolationMode;
  releaseError?: Maybe<Scalars['String']['output']>;
  releasedAt?: Maybe<Scalars['String']['output']>;
  resourceUnreleased: Scalars['Boolean']['output'];
  rootId: Scalars['ID']['output'];
  rootKind: ResourceScopeRootKind;
  rootName: Scalars['String']['output'];
  runtime?: Maybe<ResourceScopeRuntime>;
  staleBindings: Array<ResourceScopeStaleBinding>;
  status: ResourceScopeStatus;
  updatedAt: Scalars['String']['output'];
};

export type ResourceScopeChild = {
  __typename?: 'ResourceScopeChild';
  id: Scalars['ID']['output'];
  kind: ResourceScopeRootKind;
  name: Scalars['String']['output'];
};

export type ResourceScopeIsolationMode =
  | 'SHARED'
  | 'SUB_WORKER';

export type ResourceScopeRelation =
  | 'INHERITED'
  | 'OWNED';

export type ResourceScopeRootKind =
  | 'WORKFLOW'
  | 'WORKGROUP';

export type ResourceScopeRuntime = {
  __typename?: 'ResourceScopeRuntime';
  cgroupV2: Scalars['Boolean']['output'];
  dockerProxy: Scalars['Boolean']['output'];
};

export type ResourceScopeStaleBinding = {
  __typename?: 'ResourceScopeStaleBinding';
  controllerId: Scalars['ID']['output'];
  controllerName?: Maybe<Scalars['String']['output']>;
  error?: Maybe<Scalars['String']['output']>;
  recordedAt: Scalars['String']['output'];
  status: ResourceScopeStaleBindingStatus;
};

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

export type ResumeSessionPayload = {
  __typename?: 'ResumeSessionPayload';
  error?: Maybe<Scalars['String']['output']>;
  status: SessionStatus;
  success: Scalars['Boolean']['output'];
};

export type RevertCheckpointPayload = {
  __typename?: 'RevertCheckpointPayload';
  error?: Maybe<Scalars['String']['output']>;
  preRevertCheckpointId?: Maybe<Scalars['ID']['output']>;
  restoredPromptText?: Maybe<Scalars['String']['output']>;
  success: Scalars['Boolean']['output'];
};

export type RotateAutomationWebhookSecretPayload = {
  __typename?: 'RotateAutomationWebhookSecretPayload';
  trigger: AutomationTrigger;
  webhookSecret: Scalars['String']['output'];
};

export type Session = {
  __typename?: 'Session';
  acpServerType?: Maybe<Scalars['String']['output']>;
  agentCapabilities?: Maybe<AgentCapabilitySnapshot>;
  agentInfo?: Maybe<AgentInfo>;
  archived: Scalars['Boolean']['output'];
  authMethods?: Maybe<Array<AuthMethodInfo>>;
  authRequired: Scalars['Boolean']['output'];
  availableModels?: Maybe<Array<AgentModelInfo>>;
  botId?: Maybe<Scalars['ID']['output']>;
  cliAttentionActive: Scalars['Boolean']['output'];
  cliAttentionMessage?: Maybe<Scalars['String']['output']>;
  cloudHost?: Maybe<CloudHost>;
  configOptions?: Maybe<Array<SessionConfigOption>>;
  controllerId?: Maybe<Scalars['ID']['output']>;
  controllerName?: Maybe<Scalars['String']['output']>;
  controllerType?: Maybe<ControllerType>;
  createdAt: Scalars['String']['output'];
  currentModeId?: Maybe<Scalars['String']['output']>;
  currentModel?: Maybe<AgentModelInfo>;
  currentModelId?: Maybe<Scalars['String']['output']>;
  cwd?: Maybe<Scalars['String']['output']>;
  endedAt?: Maybe<Scalars['String']['output']>;
  externalSessionId?: Maybe<Scalars['String']['output']>;
  features: Array<AgentFeatureSupport>;
  forkedFromSessionId?: Maybe<Scalars['ID']['output']>;
  handedOffFromSessionId?: Maybe<Scalars['ID']['output']>;
  id: Scalars['ID']['output'];
  modelAccessMode?: Maybe<ModelAccessMode>;
  modes?: Maybe<Array<AgentMode>>;
  permissionTimeoutAction?: Maybe<PermissionTimeoutAction>;
  plans: Array<SessionPlan>;
  promptCapabilities?: Maybe<PromptCapabilities>;
  protocolMode: HarnessProtocolMode;
  ptyAvailable: Scalars['Boolean']['output'];
  queuedPrompts: Array<QueuedPrompt>;
  readOnlyReason?: Maybe<SessionReadOnlyReason>;
  runtimeKind: SessionRuntimeKind;
  status: SessionStatus;
  supportsAdditionalDirectories: Scalars['Boolean']['output'];
  systemPrompt?: Maybe<Scalars['String']['output']>;
  terminalTakeoverActive: Scalars['Boolean']['output'];
  title?: Maybe<Scalars['String']['output']>;
  tuiAttachAvailable: Scalars['Boolean']['output'];
  updatedAt: Scalars['String']['output'];
  userId: Scalars['ID']['output'];
  workflowInstanceId?: Maybe<Scalars['ID']['output']>;
  workflowNodeId?: Maybe<Scalars['ID']['output']>;
  workgroupInstanceId?: Maybe<Scalars['ID']['output']>;
  workgroupMemberId?: Maybe<Scalars['ID']['output']>;
  workingDirectoryId?: Maybe<Scalars['ID']['output']>;
  worktreeBranch?: Maybe<Scalars['String']['output']>;
  worktreePath?: Maybe<Scalars['String']['output']>;
};

export type SessionCheckpoint = {
  __typename?: 'SessionCheckpoint';
  baseHeadSha?: Maybe<Scalars['String']['output']>;
  changedFilesCount: Scalars['Int']['output'];
  commitSha: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  isPreRevert: Scalars['Boolean']['output'];
  partial: Scalars['Boolean']['output'];
  revertMode?: Maybe<CheckpointRevertMode>;
  sessionId: Scalars['ID']['output'];
  skippedPaths: Array<Scalars['String']['output']>;
  treeSha: Scalars['String']['output'];
  turnMessageId?: Maybe<Scalars['ID']['output']>;
  turnSeq: Scalars['Int']['output'];
  undoneAt?: Maybe<Scalars['String']['output']>;
};

export type SessionConfigOption = {
  __typename?: 'SessionConfigOption';
  category?: Maybe<Scalars['String']['output']>;
  currentValue?: Maybe<Scalars['String']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  id: Scalars['String']['output'];
  name: Scalars['String']['output'];
  options?: Maybe<Array<SessionConfigOptionValue>>;
  type: Scalars['String']['output'];
};

export type SessionConfigOptionValue = {
  __typename?: 'SessionConfigOptionValue';
  name?: Maybe<Scalars['String']['output']>;
  value: Scalars['String']['output'];
};

export type SessionFileContent = {
  __typename?: 'SessionFileContent';
  content: Scalars['String']['output'];
  path: Scalars['String']['output'];
  sizeBytes: Scalars['Int']['output'];
  truncated: Scalars['Boolean']['output'];
};

export type SessionGitDiff = {
  __typename?: 'SessionGitDiff';
  baseBranch?: Maybe<Scalars['String']['output']>;
  filePath?: Maybe<Scalars['String']['output']>;
  files: Array<GitDiffFileSummary>;
  fromRef?: Maybe<Scalars['String']['output']>;
  generatedAt: Scalars['String']['output'];
  patch?: Maybe<Scalars['String']['output']>;
  scope: GitDiffScope;
  sizeBytes: Scalars['Int']['output'];
  toRef?: Maybe<Scalars['String']['output']>;
  truncated: Scalars['Boolean']['output'];
};

export type SessionGitStatus = {
  __typename?: 'SessionGitStatus';
  ahead: Scalars['Int']['output'];
  baseBranch?: Maybe<Scalars['String']['output']>;
  behind: Scalars['Int']['output'];
  currentBranch?: Maybe<Scalars['String']['output']>;
  isGitRepo: Scalars['Boolean']['output'];
  staged: Array<GitFileEntry>;
  totalCount: Scalars['Int']['output'];
  unstaged: Array<GitFileEntry>;
  untracked: Array<GitFileEntry>;
};

export type SessionInteraction = {
  __typename?: 'SessionInteraction';
  createdAt: Scalars['String']['output'];
  elicitationId?: Maybe<Scalars['String']['output']>;
  expiresAt?: Maybe<Scalars['String']['output']>;
  history: Array<SessionInteractionEvent>;
  id: Scalars['ID']['output'];
  interactionId: Scalars['String']['output'];
  kind: SessionInteractionKind;
  message?: Maybe<Scalars['String']['output']>;
  mode?: Maybe<Scalars['String']['output']>;
  options?: Maybe<Scalars['JSON']['output']>;
  requestedSchema?: Maybe<Scalars['JSON']['output']>;
  resolvedAt?: Maybe<Scalars['String']['output']>;
  respondedAt?: Maybe<Scalars['String']['output']>;
  response?: Maybe<SessionInteractionResponse>;
  sessionId: Scalars['ID']['output'];
  status: SessionInteractionStatus;
  subagentId?: Maybe<Scalars['String']['output']>;
  toolCall?: Maybe<Scalars['JSON']['output']>;
  toolCallId?: Maybe<Scalars['String']['output']>;
  url?: Maybe<Scalars['String']['output']>;
};

export type SessionInteractionEvent = {
  __typename?: 'SessionInteractionEvent';
  actor: Scalars['String']['output'];
  at: Scalars['String']['output'];
  detail?: Maybe<Scalars['String']['output']>;
  state: SessionInteractionStatus;
};

export type SessionInteractionKind =
  | 'ELICITATION'
  | 'PERMISSION';

export type SessionInteractionResponse = {
  __typename?: 'SessionInteractionResponse';
  action?: Maybe<Scalars['String']['output']>;
  optionId?: Maybe<Scalars['String']['output']>;
  outcome?: Maybe<Scalars['String']['output']>;
  values?: Maybe<Scalars['JSON']['output']>;
};

export type SessionInteractionStatus =
  | 'ACCEPTED'
  | 'CANCELLED'
  | 'DECLINED'
  | 'EXPIRED'
  | 'FAILED'
  | 'PENDING';

export type SessionPlan = {
  __typename?: 'SessionPlan';
  content?: Maybe<Scalars['String']['output']>;
  entries: Array<SessionPlanEntry>;
  path?: Maybe<Scalars['String']['output']>;
  planId: Scalars['ID']['output'];
  planType: SessionPlanType;
  updatedAt: Scalars['String']['output'];
};

export type SessionPlanEntry = {
  __typename?: 'SessionPlanEntry';
  content: Scalars['String']['output'];
  priority: Scalars['String']['output'];
  status: Scalars['String']['output'];
};

export type SessionPlanType =
  | 'ITEMS'
  | 'MARKDOWN'
  | 'UNKNOWN';

export type SessionPtyLaunchMode =
  | 'PTY_CLI'
  | 'SHELL'
  | 'TUI_ATTACH';

/**
 * 交互式 PTY 终端一次性接入令牌（Issue #725）。
 * token 为一次性短时效令牌（Redis GETDEL 消费，TTL 60s）；
 * cwd 由服务端按 `worktreePath ?? cwd` 锁定，客户端不可自选；
 * ptyId 为平台预分配的 PTY 标识（{sessionId}:{uuid}）。
 */
export type SessionPtyToken = {
  __typename?: 'SessionPtyToken';
  attach: Scalars['Boolean']['output'];
  controllerId: Scalars['ID']['output'];
  cwd: Scalars['String']['output'];
  endpoint: Scalars['String']['output'];
  expiresAt: Scalars['String']['output'];
  launchMode: SessionPtyLaunchMode;
  ptyId: Scalars['String']['output'];
  sessionId: Scalars['ID']['output'];
  token: Scalars['String']['output'];
};

export type SessionPullRequest = {
  __typename?: 'SessionPullRequest';
  baseBranch: Scalars['String']['output'];
  draft: Scalars['Boolean']['output'];
  headBranch: Scalars['String']['output'];
  number: Scalars['Int']['output'];
  source: Scalars['String']['output'];
  state: Scalars['String']['output'];
  title: Scalars['String']['output'];
  url: Scalars['String']['output'];
};

export type SessionReadOnlyReason =
  | 'CLOUD_HOST_DESTROYED'
  | 'CONTROLLER_MISSING'
  | 'WORKGROUP_ARCHIVED'
  | 'WORKGROUP_MEMBER_DESTROYED'
  | 'WORKGROUP_MEMBER_FAILED'
  | 'WORKSPACE_MISSING';

export type SessionReview = {
  __typename?: 'SessionReview';
  cancelReason?: Maybe<Scalars['String']['output']>;
  comment?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  fileReviews?: Maybe<Scalars['JSON']['output']>;
  files: Array<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  resolvedAt?: Maybe<Scalars['String']['output']>;
  sessionId: Scalars['ID']['output'];
  sessionTitle?: Maybe<Scalars['String']['output']>;
  status: SessionReviewStatus;
  summary?: Maybe<Scalars['String']['output']>;
};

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

export type SessionTerminal = {
  __typename?: 'SessionTerminal';
  cancelState: SessionTerminalCancelState;
  cancelable: Scalars['Boolean']['output'];
  cols?: Maybe<Scalars['Int']['output']>;
  command?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  cwd?: Maybe<Scalars['String']['output']>;
  exitCode?: Maybe<Scalars['Int']['output']>;
  id: Scalars['ID']['output'];
  output: Scalars['String']['output'];
  outputBytes: Scalars['Int']['output'];
  outputTruncated: Scalars['Boolean']['output'];
  rows?: Maybe<Scalars['Int']['output']>;
  seq: Scalars['Int']['output'];
  sessionId: Scalars['ID']['output'];
  signal?: Maybe<Scalars['String']['output']>;
  status: SessionTerminalStatus;
  terminalId: Scalars['String']['output'];
  toolCallId?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['String']['output'];
};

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

export type SessionTerminalTakeoverPayload = {
  __typename?: 'SessionTerminalTakeoverPayload';
  ptyToken: SessionPtyToken;
  session: Session;
};

export type SettingsOverview = {
  __typename?: 'SettingsOverview';
  authProviders: Array<AuthProviderInfo>;
  cloudStorageCapabilities: CloudStorageCapabilities;
  cloudStorages: Array<CloudStorage>;
  commitSettings: CommitSettings;
  controllerKeys: Array<ControllerKey>;
  customMcpServers: Array<CustomMcpServer>;
  customTools: Array<CustomTool>;
  githubAccounts: Array<GitHubAccount>;
  githubAppUrl: GitHubAppUrl;
  harnessLoginStatus: HarnessLoginStatus;
  mcpServers: Array<McpServer>;
  models: Array<Model>;
  myExternalLogins: Array<ExternalLoginInfo>;
  personalAccessTokens: Array<PersonalAccessToken>;
  providers: Array<Provider>;
  valutEntries: Array<ValutNamespaceGroup>;
};

export type SetupCloudHostGithubProjectInput = {
  accountId: Scalars['ID']['input'];
  controllerId: Scalars['ID']['input'];
  createSession?: InputMaybe<Scalars['Boolean']['input']>;
  repoFullName: Scalars['String']['input'];
  targetPath: Scalars['String']['input'];
  workloadIds?: InputMaybe<Array<Scalars['ID']['input']>>;
};

export type StageGitFilesPayload = {
  __typename?: 'StageGitFilesPayload';
  code?: Maybe<GitErrorCode>;
  error?: Maybe<Scalars['String']['output']>;
  status?: Maybe<SessionGitStatus>;
  success: Scalars['Boolean']['output'];
};

export type StartHarnessLoginInput = {
  controllerId: Scalars['ID']['input'];
  serverType: Scalars['String']['input'];
};

export type StartHarnessLoginPayload = {
  __typename?: 'StartHarnessLoginPayload';
  dispatched: Scalars['Boolean']['output'];
  requestId: Scalars['String']['output'];
};

export type SubagentNode = {
  __typename?: 'SubagentNode';
  cancelSupported: Scalars['Boolean']['output'];
  description?: Maybe<Scalars['String']['output']>;
  endedAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  parentSubagentId?: Maybe<Scalars['String']['output']>;
  path: Array<Scalars['String']['output']>;
  sessionId: Scalars['ID']['output'];
  startedAt: Scalars['String']['output'];
  state?: Maybe<SubagentState>;
  stopReason?: Maybe<Scalars['String']['output']>;
  subagentId: Scalars['String']['output'];
  title?: Maybe<Scalars['String']['output']>;
  toolCallId?: Maybe<Scalars['String']['output']>;
  updatedAt: Scalars['String']['output'];
};

export type SubagentState =
  | 'idle'
  | 'requires_action'
  | 'running';

export type SubmitSessionReviewInput = {
  comment?: InputMaybe<Scalars['String']['input']>;
  fileReviews: Scalars['JSON']['input'];
  status: SessionReviewAction;
};

export type SuppressionMode =
  | 'DELAY'
  | 'OFF'
  | 'SUPPRESS';

export type Tenant = {
  __typename?: 'Tenant';
  id: Scalars['ID']['output'];
  memberCount: Scalars['Int']['output'];
  name: Scalars['String']['output'];
  type: TenantType;
};

export type TenantMembership = {
  __typename?: 'TenantMembership';
  role: TenantRole;
  tenant: Tenant;
};

export type TenantRole =
  | 'admin'
  | 'developer';

export type TenantType =
  | 'personal'
  | 'team';

export type TestAutomationTriggerInput = {
  dryRun?: InputMaybe<Scalars['Boolean']['input']>;
  sampleHeaders?: InputMaybe<Scalars['JSON']['input']>;
  samplePayloadJson?: InputMaybe<Scalars['String']['input']>;
};

export type TestAutomationTriggerPayload = {
  __typename?: 'TestAutomationTriggerPayload';
  dryRun: Scalars['Boolean']['output'];
  extractedDedupeKey?: Maybe<Scalars['String']['output']>;
  renderedPrompt: Scalars['String']['output'];
  run?: Maybe<AutomationRun>;
  truncated: Scalars['Boolean']['output'];
};

export type TodoItem = {
  __typename?: 'TodoItem';
  cliAttentionData?: Maybe<CliAttentionRequestData>;
  createdAt: Scalars['String']['output'];
  data?: Maybe<PermissionRequestData>;
  description?: Maybe<Scalars['String']['output']>;
  elicitationData?: Maybe<ElicitationRequestData>;
  expiresAt?: Maybe<Scalars['String']['output']>;
  harnessLoginData?: Maybe<HarnessLoginRequestData>;
  id: Scalars['ID']['output'];
  isRead: Scalars['Boolean']['output'];
  priority: TodoPriority;
  resolution?: Maybe<ElicitationResolution>;
  resolvedAt?: Maybe<Scalars['String']['output']>;
  title: Scalars['String']['output'];
  type: TodoType;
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
  authMode?: InputMaybe<AutomationWebhookAuthMode>;
  cooldownSec?: InputMaybe<Scalars['Int']['input']>;
  cronExpr?: InputMaybe<Scalars['String']['input']>;
  dedupeKeyExpr?: InputMaybe<Scalars['String']['input']>;
  dedupeWindowSec?: InputMaybe<Scalars['Int']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
  payloadTemplate?: InputMaybe<Scalars['String']['input']>;
  rateLimitPerMinute?: InputMaybe<Scalars['Int']['input']>;
  signatureFormat?: InputMaybe<AutomationSignatureFormat>;
  signatureHeader?: InputMaybe<Scalars['String']['input']>;
  targetConfig?: InputMaybe<AutomationTargetConfigInput>;
  targetKind?: InputMaybe<AutomationTargetKind>;
  timezone?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateBotImChannelBindingInput = {
  channelName?: InputMaybe<Scalars['String']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  redactSensitiveContent?: InputMaybe<Scalars['Boolean']['input']>;
};

export type UpdateBotInput = {
  autoDistillMemory?: InputMaybe<Scalars['Boolean']['input']>;
  autoWakeCloudHost?: InputMaybe<Scalars['Boolean']['input']>;
  avatar?: InputMaybe<Scalars['String']['input']>;
  controllerId?: InputMaybe<Scalars['ID']['input']>;
  defaultHarnessKey?: InputMaybe<Scalars['String']['input']>;
  defaultModeId?: InputMaybe<Scalars['String']['input']>;
  defaultModelId?: InputMaybe<Scalars['ID']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  enabledToolGroups?: InputMaybe<Array<Scalars['String']['input']>>;
  name?: InputMaybe<Scalars['String']['input']>;
  repoWriteAcknowledged?: InputMaybe<Scalars['Boolean']['input']>;
  runtimeMode?: InputMaybe<BotRuntimeMode>;
  soulMarkdown?: InputMaybe<Scalars['String']['input']>;
  workingDirectoryId?: InputMaybe<Scalars['ID']['input']>;
};

export type UpdateCustomMcpServerInput = {
  auth?: InputMaybe<CustomMcpAuthInput>;
  customHeaders?: InputMaybe<Array<CustomMcpHeaderInput>>;
  description?: InputMaybe<Scalars['String']['input']>;
  endpoint?: InputMaybe<Scalars['String']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
};

export type UpdateCustomToolInput = {
  args?: InputMaybe<Array<CustomToolArgInput>>;
  description?: InputMaybe<Scalars['String']['input']>;
  http?: InputMaybe<CustomToolHttpConfigInput>;
  name?: InputMaybe<Scalars['String']['input']>;
  prompt?: InputMaybe<Array<FragmentInput>>;
  type?: InputMaybe<CustomToolType>;
};

export type UpdateImAppConnectionInput = {
  credentials?: InputMaybe<Array<ImCredentialInput>>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  mode?: InputMaybe<ImConnectionMode>;
  name?: InputMaybe<Scalars['String']['input']>;
  publicConfig?: InputMaybe<Scalars['JSON']['input']>;
};

export type UpdateSessionTitleInput = {
  sessionId: Scalars['ID']['input'];
  title: Scalars['String']['input'];
};

export type UpdateSessionTitlePayload = {
  __typename?: 'UpdateSessionTitlePayload';
  session: Session;
  syncedToAgent: Scalars['Boolean']['output'];
};

export type UpdateWebhookEndpointInput = {
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  eventCategories?: InputMaybe<Array<NotificationCategory>>;
  name?: InputMaybe<Scalars['String']['input']>;
  secret?: InputMaybe<Scalars['String']['input']>;
  url?: InputMaybe<Scalars['String']['input']>;
};

export type User = {
  __typename?: 'User';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  tenant: Tenant;
};

export type ValutEntry = {
  __typename?: 'ValutEntry';
  createdAt: Scalars['String']['output'];
  createdBy: Scalars['String']['output'];
  deletable: Scalars['Boolean']['output'];
  editable: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  key: Scalars['String']['output'];
  namespace: Scalars['String']['output'];
  namespaceDisplayName: Scalars['String']['output'];
  refs: Array<ValutRef>;
  updatedAt: Scalars['String']['output'];
};

export type ValutNamespace = {
  __typename?: 'ValutNamespace';
  displayName: Scalars['String']['output'];
  managed: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
};

export type ValutNamespaceGroup = {
  __typename?: 'ValutNamespaceGroup';
  entries: Array<ValutEntry>;
  namespace: ValutNamespace;
};

export type ValutRef = {
  __typename?: 'ValutRef';
  createdAt: Scalars['String']['output'];
  feature: Scalars['String']['output'];
  refId: Scalars['ID']['output'];
  refLabel?: Maybe<Scalars['String']['output']>;
};

export type WebActiveSuppression = {
  __typename?: 'WebActiveSuppression';
  delaySeconds: Scalars['Int']['output'];
  mode: SuppressionMode;
};

export type WebActiveSuppressionInput = {
  delaySeconds: Scalars['Int']['input'];
  mode: SuppressionMode;
};

export type WebhookDeliveryStatus =
  | 'DEAD_LETTER'
  | 'DELIVERED'
  | 'FAILED'
  | 'PENDING'
  | 'SKIPPED';

export type WebhookEndpoint = {
  __typename?: 'WebhookEndpoint';
  createdAt: Scalars['String']['output'];
  enabled: Scalars['Boolean']['output'];
  eventCategories: Array<NotificationCategory>;
  id: Scalars['ID']['output'];
  lastDeliveryAt?: Maybe<Scalars['String']['output']>;
  lastDeliveryStatus?: Maybe<WebhookDeliveryStatus>;
  name: Scalars['String']['output'];
  scope: WebhookScope;
  secretSet: Scalars['Boolean']['output'];
  url: Scalars['String']['output'];
};

export type WebhookScope =
  | 'USER'
  | 'WORKSPACE';

export type WebhookTestResult = {
  __typename?: 'WebhookTestResult';
  durationMs: Scalars['Int']['output'];
  error?: Maybe<Scalars['String']['output']>;
  statusCode?: Maybe<Scalars['Int']['output']>;
  success: Scalars['Boolean']['output'];
};

export type WechatQrAuthPayload = {
  __typename?: 'WechatQrAuthPayload';
  errorCode?: Maybe<Scalars['String']['output']>;
  expiresAt: Scalars['String']['output'];
  qrContent?: Maybe<Scalars['String']['output']>;
  qrId: Scalars['ID']['output'];
  qrImageDataUrl?: Maybe<Scalars['String']['output']>;
  status: WechatQrAuthStatus;
};

export type WechatQrAuthStatus =
  | 'CONFIRMED'
  | 'EXPIRED'
  | 'FAILED'
  | 'PENDING'
  | 'SCANNED';

export type WorkflowAdditionalPrompt = {
  __typename?: 'WorkflowAdditionalPrompt';
  key: Scalars['String']['output'];
  value: Scalars['String']['output'];
};

export type WorkflowContinuation = {
  __typename?: 'WorkflowContinuation';
  at: Scalars['String']['output'];
  fromControllerId: Scalars['ID']['output'];
  fromWorkingDirectoryId: Scalars['ID']['output'];
  /** @deprecated use fromWorkingDirectoryId */
  fromWorkspaceId: Scalars['ID']['output'];
  toControllerId: Scalars['ID']['output'];
  toWorkingDirectoryId: Scalars['ID']['output'];
  /** @deprecated use toWorkingDirectoryId */
  toWorkspaceId: Scalars['ID']['output'];
};

export type WorkflowInstance = {
  __typename?: 'WorkflowInstance';
  additionalPrompts: Array<WorkflowAdditionalPrompt>;
  archived: Scalars['Boolean']['output'];
  blackboard: Array<BlackboardEntry>;
  blackboardTrash: Array<BlackboardEntry>;
  configuredWorkflowId?: Maybe<Scalars['ID']['output']>;
  continuationHistory: Array<WorkflowContinuation>;
  controller?: Maybe<Controller>;
  controllerId: Scalars['ID']['output'];
  createdAt: Scalars['String']['output'];
  currentNodeNames: Array<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  isolationMode?: Maybe<ResourceScopeIsolationMode>;
  lastNodeName?: Maybe<Scalars['String']['output']>;
  lastNodeStatus?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  nodes: Array<WorkflowNode>;
  pendingInteractionSessionIds: Array<Scalars['ID']['output']>;
  pullRequestLinks: Array<WorkflowPullRequestLink>;
  resourceScope?: Maybe<ResourceScope>;
  resourceScopeRelation?: Maybe<ResourceScopeRelation>;
  resourceUnreleased: Scalars['Boolean']['output'];
  resourceWorkspaceId: Scalars['ID']['output'];
  unavailableReason?: Maybe<WorkflowInstanceUnavailableReason>;
  updatedAt: Scalars['String']['output'];
  workflowWorktreeBranch?: Maybe<Scalars['String']['output']>;
  workflowWorktreePath?: Maybe<Scalars['String']['output']>;
  workingDirectory?: Maybe<WorkingDirectory>;
  workingDirectoryId: Scalars['ID']['output'];
  /** @deprecated use workingDirectory */
  workspace?: Maybe<ControllerWorkspace>;
  /** @deprecated use workingDirectoryId */
  workspaceId: Scalars['ID']['output'];
};

export type WorkflowInstanceConnection = {
  __typename?: 'WorkflowInstanceConnection';
  hasNextPage: Scalars['Boolean']['output'];
  items: Array<WorkflowInstance>;
  nextCursor?: Maybe<Scalars['String']['output']>;
};

export type WorkflowInstanceUnavailableReason =
  | 'CONTROLLER_DELETED'
  | 'CONTROLLER_OFFLINE';

export type WorkflowIsolationPreference =
  | 'SHARED'
  | 'SUB_WORKER_PREFERRED';

export type WorkflowNode = {
  __typename?: 'WorkflowNode';
  agentConfig?: Maybe<AgentNodeConfig>;
  artifactTitles?: Maybe<Array<Scalars['String']['output']>>;
  createdAt: Scalars['String']['output'];
  dependsOn?: Maybe<Array<Scalars['String']['output']>>;
  description?: Maybe<Scalars['String']['output']>;
  failInfo?: Maybe<WorkflowNodeFailInfo>;
  id: Scalars['ID']['output'];
  linkUpstreamPullRequest: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nextRetryAt?: Maybe<Scalars['String']['output']>;
  nodeKey: Scalars['String']['output'];
  prefilledInput?: Maybe<Scalars['String']['output']>;
  prompts?: Maybe<Array<Scalars['String']['output']>>;
  queuePosition?: Maybe<Scalars['Int']['output']>;
  queuedAt?: Maybe<Scalars['String']['output']>;
  rejectInfo?: Maybe<WorkflowNodeRejectInfo>;
  requiresWorktree?: Maybe<Scalars['Boolean']['output']>;
  resumeCompactOriginalContext?: Maybe<Scalars['Boolean']['output']>;
  resumeSessionBehavior?: Maybe<WorkflowNodeSessionBehavior>;
  retryCount: Scalars['Int']['output'];
  reworkCompactOriginalContext?: Maybe<Scalars['Boolean']['output']>;
  reworkCount: Scalars['Int']['output'];
  reworkSessionBehavior?: Maybe<WorkflowNodeSessionBehavior>;
  reworkedAt?: Maybe<Scalars['String']['output']>;
  sessionId?: Maybe<Scalars['ID']['output']>;
  sortOrder?: Maybe<Scalars['Int']['output']>;
  stage: Scalars['String']['output'];
  startedAt?: Maybe<Scalars['String']['output']>;
  status: WorkflowNodeStatus;
  tokenUsage?: Maybe<Scalars['Int']['output']>;
  type: WorkflowNodeType;
};

export type WorkflowNodeFailInfo = {
  __typename?: 'WorkflowNodeFailInfo';
  at: Scalars['String']['output'];
  reason: Scalars['String']['output'];
  source: Scalars['String']['output'];
};

export type WorkflowNodeRejectInfo = {
  __typename?: 'WorkflowNodeRejectInfo';
  at: Scalars['String']['output'];
  fromNodeId?: Maybe<Scalars['String']['output']>;
  reason: Scalars['String']['output'];
};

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
  agentConfig?: InputMaybe<AgentNodeConfigInput>;
  artifactTitles?: InputMaybe<Array<Scalars['String']['input']>>;
  description?: InputMaybe<Scalars['String']['input']>;
  linkUpstreamPullRequest?: InputMaybe<Scalars['Boolean']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
  prompts?: InputMaybe<Array<Scalars['String']['input']>>;
  requiresWorktree?: InputMaybe<Scalars['Boolean']['input']>;
  resumeCompactOriginalContext?: InputMaybe<Scalars['Boolean']['input']>;
  resumeSessionBehavior?: InputMaybe<WorkflowNodeSessionBehavior>;
  reworkCompactOriginalContext?: InputMaybe<Scalars['Boolean']['input']>;
  reworkSessionBehavior?: InputMaybe<WorkflowNodeSessionBehavior>;
  sortOrder?: InputMaybe<Scalars['Int']['input']>;
  stage?: InputMaybe<Scalars['String']['input']>;
};

export type WorkflowPullRequestLink = {
  __typename?: 'WorkflowPullRequestLink';
  checkRunUrl?: Maybe<Scalars['String']['output']>;
  lastSyncAt?: Maybe<Scalars['String']['output']>;
  lastSyncError?: Maybe<Scalars['String']['output']>;
  lastSyncedCommitSha?: Maybe<Scalars['String']['output']>;
  nodeId: Scalars['String']['output'];
  nodeName?: Maybe<Scalars['String']['output']>;
  prUrl?: Maybe<Scalars['String']['output']>;
  pullRequestId: Scalars['String']['output'];
  registeredAt: Scalars['String']['output'];
};

export type WorkflowTemplate = {
  __typename?: 'WorkflowTemplate';
  createdAt: Scalars['String']['output'];
  createdBy: ResourceCreatedBy;
  description?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  isBuiltin: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nodes: Array<WorkflowTemplateNode>;
  resourceWorkspaceId?: Maybe<Scalars['ID']['output']>;
  updatedAt: Scalars['String']['output'];
  version: Scalars['Int']['output'];
};

export type WorkflowTemplateInput = {
  description?: InputMaybe<Scalars['String']['input']>;
  name: Scalars['String']['input'];
  nodes: Array<WorkflowTemplateNodeInput>;
};

export type WorkflowTemplateNode = {
  __typename?: 'WorkflowTemplateNode';
  artifactTitles?: Maybe<Array<Scalars['String']['output']>>;
  dependsOn: Array<Scalars['String']['output']>;
  description?: Maybe<Scalars['String']['output']>;
  linkUpstreamPullRequest: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  nodeKey: Scalars['String']['output'];
  prompts?: Maybe<Array<Scalars['String']['output']>>;
  requiresWorktree: Scalars['Boolean']['output'];
  resumeCompactOriginalContext?: Maybe<Scalars['Boolean']['output']>;
  resumeSessionBehavior?: Maybe<WorkflowNodeSessionBehavior>;
  reworkCompactOriginalContext?: Maybe<Scalars['Boolean']['output']>;
  reworkSessionBehavior?: Maybe<WorkflowNodeSessionBehavior>;
  sortOrder?: Maybe<Scalars['Int']['output']>;
  stage: Scalars['String']['output'];
  type: WorkflowNodeType;
};

export type WorkflowTemplateNodeInput = {
  artifactTitles?: InputMaybe<Array<Scalars['String']['input']>>;
  dependsOn: Array<Scalars['String']['input']>;
  description?: InputMaybe<Scalars['String']['input']>;
  linkUpstreamPullRequest?: InputMaybe<Scalars['Boolean']['input']>;
  name: Scalars['String']['input'];
  nodeKey: Scalars['String']['input'];
  prompts?: InputMaybe<Array<Scalars['String']['input']>>;
  requiresWorktree: Scalars['Boolean']['input'];
  resumeCompactOriginalContext?: InputMaybe<Scalars['Boolean']['input']>;
  resumeSessionBehavior?: InputMaybe<WorkflowNodeSessionBehavior>;
  reworkCompactOriginalContext?: InputMaybe<Scalars['Boolean']['input']>;
  reworkSessionBehavior?: InputMaybe<WorkflowNodeSessionBehavior>;
  sortOrder?: InputMaybe<Scalars['Int']['input']>;
  stage: Scalars['String']['input'];
  type: WorkflowNodeType;
};

export type Workgroup = {
  __typename?: 'Workgroup';
  agentConfig?: Maybe<WorkgroupAgentConfig>;
  controllerId: Scalars['ID']['output'];
  createdAt: Scalars['String']['output'];
  goal: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  initNewWorktree: Scalars['Boolean']['output'];
  isolationMode?: Maybe<ResourceScopeIsolationMode>;
  members: Array<WorkgroupMember>;
  messages: Array<WorkgroupMessage>;
  name: Scalars['String']['output'];
  /** @deprecated use workingDirectory */
  projectWorkspace?: Maybe<WorkgroupProjectWorkspace>;
  resourceScope?: Maybe<ResourceScope>;
  resourceScopeRelation?: Maybe<ResourceScopeRelation>;
  resourceUnreleased: Scalars['Boolean']['output'];
  status: WorkgroupStatus;
  unreadForHuman: Scalars['Int']['output'];
  workingDirectory?: Maybe<WorkgroupWorkingDirectory>;
  workspaceId: Scalars['ID']['output'];
  worktreeBranch?: Maybe<Scalars['String']['output']>;
  worktreeCleanupAttemptedAt?: Maybe<Scalars['String']['output']>;
  worktreeCleanupError?: Maybe<Scalars['String']['output']>;
  worktreeCleanupState: WorkgroupWorktreeCleanupState;
  worktreeMode: WorktreeMode;
  worktreePath?: Maybe<Scalars['String']['output']>;
  worktreeRemovedAt?: Maybe<Scalars['String']['output']>;
};

export type WorkgroupAgentConfig = {
  __typename?: 'WorkgroupAgentConfig';
  acpServerType: Scalars['String']['output'];
  modeId?: Maybe<Scalars['String']['output']>;
  modelId?: Maybe<Scalars['String']['output']>;
};

export type WorkgroupMember = {
  __typename?: 'WorkgroupMember';
  agentConfig?: Maybe<WorkgroupMemberAgentConfig>;
  availableModels?: Maybe<Array<WorkgroupMemberModelOption>>;
  availableModes?: Maybe<Array<WorkgroupMemberModeOption>>;
  createdAt: Scalars['String']['output'];
  destroyedAt?: Maybe<Scalars['String']['output']>;
  effectiveModeId?: Maybe<Scalars['String']['output']>;
  effectiveModelId?: Maybe<Scalars['String']['output']>;
  failReason?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  idleActionAt?: Maybe<Scalars['String']['output']>;
  idleActionCount: Scalars['Int']['output'];
  idleStalled: Scalars['Boolean']['output'];
  kind: WorkgroupMemberKind;
  lastSessionActivityAt?: Maybe<Scalars['String']['output']>;
  sessionId?: Maybe<Scalars['ID']['output']>;
  sessionStatus?: Maybe<Scalars['String']['output']>;
  slug: Scalars['String']['output'];
  state: WorkgroupMemberState;
  statusDescription?: Maybe<Scalars['String']['output']>;
  statusSubject?: Maybe<Scalars['String']['output']>;
  statusUpdatedAt?: Maybe<Scalars['String']['output']>;
  subject: Scalars['String']['output'];
  worktreeBranch?: Maybe<Scalars['String']['output']>;
  worktreeMode: WorkgroupMemberWorktreeMode;
  worktreePath?: Maybe<Scalars['String']['output']>;
  worktreeScope?: Maybe<WorkgroupWorktreeScope>;
};

export type WorkgroupMemberAgentConfig = {
  __typename?: 'WorkgroupMemberAgentConfig';
  acpServerType: Scalars['String']['output'];
  modeId?: Maybe<Scalars['String']['output']>;
  modelId?: Maybe<Scalars['String']['output']>;
};

export type WorkgroupMemberKind =
  | 'HUMAN'
  | 'MEMBER'
  | 'ORCHESTRATOR';

export type WorkgroupMemberModeOption = {
  __typename?: 'WorkgroupMemberModeOption';
  description?: Maybe<Scalars['String']['output']>;
  id: Scalars['String']['output'];
  name: Scalars['String']['output'];
};

export type WorkgroupMemberModelOption = {
  __typename?: 'WorkgroupMemberModelOption';
  id: Scalars['String']['output'];
  name: Scalars['String']['output'];
  provider?: Maybe<Scalars['String']['output']>;
};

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

export type WorkgroupMessage = {
  __typename?: 'WorkgroupMessage';
  createdAt: Scalars['String']['output'];
  delivery: WorkgroupMessageDelivery;
  description: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  receivers: Array<Scalars['String']['output']>;
  sender: Scalars['String']['output'];
  slug: Scalars['String']['output'];
  subject: Scalars['String']['output'];
  unreadForHuman: Scalars['Boolean']['output'];
};

export type WorkgroupMessageBody = {
  __typename?: 'WorkgroupMessageBody';
  body: Scalars['String']['output'];
  id: Scalars['ID']['output'];
};

export type WorkgroupMessageDelivery =
  | 'INTERRUPT'
  | 'QUEUE';

export type WorkgroupMessageInput = {
  body: Scalars['String']['input'];
  delivery?: InputMaybe<WorkgroupMessageDelivery>;
  description?: InputMaybe<Scalars['String']['input']>;
  receivers?: InputMaybe<Array<Scalars['String']['input']>>;
  slug?: InputMaybe<Scalars['String']['input']>;
  subject?: InputMaybe<Scalars['String']['input']>;
};

export type WorkgroupMessagesReadResult = {
  __typename?: 'WorkgroupMessagesReadResult';
  markedCount: Scalars['Int']['output'];
  unreadForHuman: Scalars['Int']['output'];
};

export type WorkgroupProjectWorkspace = {
  __typename?: 'WorkgroupProjectWorkspace';
  controllerName?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  path: Scalars['String']['output'];
};

export type WorkgroupSharedWorktree = {
  __typename?: 'WorkgroupSharedWorktree';
  activeSessionCount: Scalars['Int']['output'];
  cleanupAttemptedAt?: Maybe<Scalars['String']['output']>;
  cleanupError?: Maybe<Scalars['String']['output']>;
  cleanupRetryable: Scalars['Boolean']['output'];
  cleanupState: WorkgroupWorktreeCleanupState;
  removedAt?: Maybe<Scalars['String']['output']>;
  worktreeBranch?: Maybe<Scalars['String']['output']>;
  worktreePath?: Maybe<Scalars['String']['output']>;
};

export type WorkgroupSharedWorktreeDestroyResult = {
  __typename?: 'WorkgroupSharedWorktreeDestroyResult';
  error?: Maybe<Scalars['String']['output']>;
  rejected: Scalars['Boolean']['output'];
  skipped: Scalars['Boolean']['output'];
  success: Scalars['Boolean']['output'];
};

export type WorkgroupStatus =
  | 'ACTIVE'
  | 'ARCHIVED';

export type WorkgroupSummary = {
  __typename?: 'WorkgroupSummary';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  memberCount: Scalars['Int']['output'];
  name: Scalars['String']['output'];
  resourceUnreleased: Scalars['Boolean']['output'];
  status: WorkgroupStatus;
  unreadForHuman: Scalars['Int']['output'];
};

export type WorkgroupWorkingDirectory = {
  __typename?: 'WorkgroupWorkingDirectory';
  controllerName?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  path: Scalars['String']['output'];
};

export type WorkgroupWorktree = {
  __typename?: 'WorkgroupWorktree';
  acpServerType: Scalars['String']['output'];
  activeSessionCount: Scalars['Int']['output'];
  cleanupAttemptedAt?: Maybe<Scalars['String']['output']>;
  cleanupError?: Maybe<Scalars['String']['output']>;
  cleanupRetryable: Scalars['Boolean']['output'];
  cleanupState: WorkgroupWorktreeCleanupState;
  id: Scalars['ID']['output'];
  kind: WorkgroupMemberKind;
  memberSlug: Scalars['String']['output'];
  memberState: WorkgroupMemberState;
  removedAt?: Maybe<Scalars['String']['output']>;
  sessionId?: Maybe<Scalars['ID']['output']>;
  sessionStatus?: Maybe<Scalars['String']['output']>;
  subject: Scalars['String']['output'];
  worktreeBranch?: Maybe<Scalars['String']['output']>;
  worktreePath?: Maybe<Scalars['String']['output']>;
};

export type WorkgroupWorktreeCleanupState =
  | 'FAILED'
  | 'NONE'
  | 'PENDING'
  | 'REMOVED';

export type WorkgroupWorktreeDestroyResult = {
  __typename?: 'WorkgroupWorktreeDestroyResult';
  destroyed: Scalars['Int']['output'];
  failed: Scalars['Int']['output'];
  rejected: Scalars['Int']['output'];
  results: Array<WorkgroupWorktreeItemResult>;
  shared?: Maybe<WorkgroupSharedWorktreeDestroyResult>;
  skipped: Scalars['Int']['output'];
};

export type WorkgroupWorktreeItemResult = {
  __typename?: 'WorkgroupWorktreeItemResult';
  error?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  memberSlug: Scalars['String']['output'];
  rejected: Scalars['Boolean']['output'];
  skipped: Scalars['Boolean']['output'];
  success: Scalars['Boolean']['output'];
};

export type WorkgroupWorktreeScope =
  | 'GROUP_SHARED'
  | 'MEMBER_ISOLATED';

export type WorkingDirectory = {
  __typename?: 'WorkingDirectory';
  controllerId: Scalars['ID']['output'];
  createdAt: Scalars['String']['output'];
  defaultBranch?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  isEnabled: Scalars['Boolean']['output'];
  isGitRepo?: Maybe<Scalars['Boolean']['output']>;
  name: Scalars['String']['output'];
  path: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
  userId: Scalars['ID']['output'];
  worktrees: Array<WorkingDirectoryWorktree>;
};

export type WorkingDirectoryArchiveImpact = {
  __typename?: 'WorkingDirectoryArchiveImpact';
  sessionCount: Scalars['Int']['output'];
};

export type WorkingDirectoryGitHubRepo = {
  __typename?: 'WorkingDirectoryGitHubRepo';
  canBrowse: Scalars['Boolean']['output'];
  code?: Maybe<GitHubTrackerErrorCode>;
  repoFullName?: Maybe<Scalars['String']['output']>;
  source?: Maybe<GitHubTrackerSource>;
};

export type WorkingDirectoryWorktree = {
  __typename?: 'WorkingDirectoryWorktree';
  branch?: Maybe<Scalars['String']['output']>;
  path: Scalars['String']['output'];
  sessionCount: Scalars['Int']['output'];
  sessions: Array<Session>;
};

export type Workspace = {
  __typename?: 'Workspace';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  memberCount: Scalars['Int']['output'];
  myRole: TenantRole;
  name: Scalars['String']['output'];
  readOnly: Scalars['Boolean']['output'];
  tenant: Tenant;
  type: WorkspaceType;
};

export type WorkspaceArchiveImpact = {
  __typename?: 'WorkspaceArchiveImpact';
  sessionCount: Scalars['Int']['output'];
};

export type WorkspaceBotMemory = {
  __typename?: 'WorkspaceBotMemory';
  botId: Scalars['ID']['output'];
  contentMarkdown: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
  version: Scalars['Int']['output'];
};

export type WorkspaceBotMemoryEvent = {
  __typename?: 'WorkspaceBotMemoryEvent';
  action: WorkspaceBotMemoryEventAction;
  actorName: Scalars['String']['output'];
  botId: Scalars['ID']['output'];
  contentMarkdown: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  sourceSessionId?: Maybe<Scalars['ID']['output']>;
  summary?: Maybe<Scalars['String']['output']>;
  version: Scalars['Int']['output'];
};

export type WorkspaceBotMemoryEventAction =
  | 'APPEND'
  | 'CREATE'
  | 'DISTILL'
  | 'REVERT'
  | 'UPDATE';

export type WorkspaceContext = {
  __typename?: 'WorkspaceContext';
  myTenants: Array<TenantMembership>;
  myWorkspaces: Array<Workspace>;
};

export type WorkspaceMember = {
  __typename?: 'WorkspaceMember';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  role?: Maybe<TenantRole>;
  username: Scalars['String']['output'];
};

export type WorkspaceType =
  | 'global'
  | 'normal';

export type WorkspaceWorktree = {
  __typename?: 'WorkspaceWorktree';
  branch?: Maybe<Scalars['String']['output']>;
  path: Scalars['String']['output'];
  sessionCount: Scalars['Int']['output'];
  sessions: Array<Session>;
};

export type WorktreeDeleteFailure = {
  __typename?: 'WorktreeDeleteFailure';
  error: Scalars['String']['output'];
  sessionId: Scalars['ID']['output'];
};

export type WorktreeMode =
  | 'GROUP_SHARED'
  | 'NONE'
  | 'PER_MEMBER';
