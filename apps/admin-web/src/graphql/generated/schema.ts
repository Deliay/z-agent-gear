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

export type AdminAuthPayload = {
  __typename?: 'AdminAuthPayload';
  admin: AdminUser;
  token: Scalars['String']['output'];
};

export type AdminAuthProviderInfo = {
  __typename?: 'AdminAuthProviderInfo';
  displayName: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  type: AuthProviderType;
};

/** 容器规格（admin-api 唯一写方） */
export type AdminCloudSpec = {
  __typename?: 'AdminCloudSpec';
  /** 白名单租户 ID；whitelistEnabled=false 时恒为空 */
  allowedTenantIds: Array<Scalars['ID']['output']>;
  /** CPU 核数；普通规格 1..64，不限制规格恒 0 */
  cpu: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  /** 临时存储 GiB；普通规格 1..512，不限制规格恒 0 */
  ephemeralStorageGi: Scalars['Int']['output'];
  id: Scalars['ID']['output'];
  /** 预制规格标识 */
  isPreset: Scalars['Boolean']['output'];
  /** 内存 GiB；普通规格 1..256，不限制规格恒 0 */
  memoryGi: Scalars['Int']['output'];
  /** 展示名，trim 后 1..64，全局唯一 */
  name: Scalars['String']['output'];
  /** 预制播种键；非预制为 null */
  presetKey?: Maybe<Scalars['String']['output']>;
  /** 派生：三项全 0（不限制容器） */
  unlimited: Scalars['Boolean']['output'];
  updatedAt: Scalars['String']['output'];
  /** true 时仅 allowedTenantIds 内租户可见 */
  whitelistEnabled: Scalars['Boolean']['output'];
};

export type AdminCloudSpecInput = {
  /** whitelistEnabled=false 时服务端置空 */
  allowedTenantIds: Array<Scalars['ID']['input']>;
  cpu: Scalars['Int']['input'];
  ephemeralStorageGi: Scalars['Int']['input'];
  memoryGi: Scalars['Int']['input'];
  name: Scalars['String']['input'];
  whitelistEnabled: Scalars['Boolean']['input'];
};

export type AdminExternalLogin = {
  __typename?: 'AdminExternalLogin';
  createdAt: Scalars['String']['output'];
  externalUsername: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  providerDisplayName: Scalars['String']['output'];
  providerId: Scalars['ID']['output'];
};

export type AdminTenant = {
  __typename?: 'AdminTenant';
  balance?: Maybe<Scalars['Float']['output']>;
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  memberCount: Scalars['Int']['output'];
  name: Scalars['String']['output'];
  type: TenantType;
};

export type AdminTenantDetail = {
  __typename?: 'AdminTenantDetail';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  type: TenantType;
  users: Array<AdminTenantUser>;
  workspaces: Array<AdminWorkspace>;
};

export type AdminTenantUser = {
  __typename?: 'AdminTenantUser';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  role: TenantRole;
  username: Scalars['String']['output'];
};

export type AdminUser = {
  __typename?: 'AdminUser';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  mustChangePassword: Scalars['Boolean']['output'];
  updatedAt: Scalars['String']['output'];
  username: Scalars['String']['output'];
};

export type AdminWorkspace = {
  __typename?: 'AdminWorkspace';
  createdAt: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  memberCount: Scalars['Int']['output'];
  name: Scalars['String']['output'];
  type: WorkspaceType;
};

export type AuthProviderType =
  | 'github_oauth'
  | 'oidc';

export type BaseImage = {
  __typename?: 'BaseImage';
  createdAt: Scalars['String']['output'];
  description?: Maybe<Scalars['String']['output']>;
  dockerfile: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  name: Scalars['String']['output'];
  updatedAt: Scalars['String']['output'];
};

export type BaseImageInput = {
  description?: InputMaybe<Scalars['String']['input']>;
  dockerfile: Scalars['String']['input'];
  name: Scalars['String']['input'];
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
  billable: Scalars['Boolean']['output'];
  cachedInputTokens: Scalars['Int']['output'];
  cloudHostId?: Maybe<Scalars['ID']['output']>;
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
  cloudHostId?: Maybe<Scalars['ID']['output']>;
  createdAt: Scalars['String']['output'];
  expiresAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  keyPrefix: Scalars['String']['output'];
  lastUsedAt?: Maybe<Scalars['String']['output']>;
  name: Scalars['String']['output'];
  scope: BillingApiKeyScope;
  status: Scalars['String']['output'];
};

export type BillingApiKeyPayload = {
  __typename?: 'BillingApiKeyPayload';
  apiKey: BillingApiKey;
  secret: Scalars['String']['output'];
};

export type BillingApiKeyScope =
  | 'ACCOUNT'
  | 'CLOUD_HOST';

export type BillingCategory =
  | 'container'
  | 'manual'
  | 'model'
  | 'storage';

export type BillingDeadLetter = {
  __typename?: 'BillingDeadLetter';
  attempts: Scalars['Int']['output'];
  createdAt: Scalars['String']['output'];
  error?: Maybe<Scalars['String']['output']>;
  eventId?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  queue: Scalars['String']['output'];
  routingKey: Scalars['String']['output'];
};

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

export type BillingReservation = {
  __typename?: 'BillingReservation';
  accountId: Scalars['ID']['output'];
  id: Scalars['ID']['output'];
  lastSettleAt?: Maybe<Scalars['String']['output']>;
  releasedTotal: Scalars['Float']['output'];
  reservedTotal: Scalars['Float']['output'];
  resourceId: Scalars['String']['output'];
  settledTotal: Scalars['Float']['output'];
  startedAt: Scalars['String']['output'];
  status: ReservationStatus;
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

export type CloudContainer = {
  __typename?: 'CloudContainer';
  billingAccountId?: Maybe<Scalars['ID']['output']>;
  billingStartedAt?: Maybe<Scalars['String']['output']>;
  connectedAt?: Maybe<Scalars['String']['output']>;
  containerKey?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  currentWorkloadName?: Maybe<Scalars['String']['output']>;
  exitReason?: Maybe<Scalars['String']['output']>;
  exitedAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  image?: Maybe<Scalars['String']['output']>;
  installedWorkloads?: Maybe<Array<CloudContainerInstalledWorkload>>;
  name: Scalars['String']['output'];
  purpose: CloudContainerPurpose;
  refId?: Maybe<Scalars['String']['output']>;
  status: CloudContainerStatus;
  workloads: Array<CloudWorkload>;
};

export type CloudContainerControlPlane = {
  __typename?: 'CloudContainerControlPlane';
  message?: Maybe<Scalars['String']['output']>;
  online: Scalars['Boolean']['output'];
};

export type CloudContainerInstalledWorkload = {
  __typename?: 'CloudContainerInstalledWorkload';
  installedAt: Scalars['String']['output'];
  name: Scalars['String']['output'];
  source: Scalars['String']['output'];
  workloadId: Scalars['ID']['output'];
};

export type CloudContainerPurpose =
  | 'ADMIN_TASK'
  | 'HARNESS'
  | 'IDLE'
  | 'SESSION'
  | 'WORKFLOW';

export type CloudContainerStatus =
  | 'CONNECTING'
  | 'CREATING'
  | 'DESTROYING'
  | 'EXITED'
  | 'FAILED'
  | 'INITIALIZING'
  | 'ONLINE';

export type CloudWorkload = {
  __typename?: 'CloudWorkload';
  acpArgs: Array<Scalars['String']['output']>;
  acpCommand?: Maybe<Scalars['String']['output']>;
  containerImage?: Maybe<Scalars['String']['output']>;
  containerKey?: Maybe<Scalars['String']['output']>;
  createdAt: Scalars['String']['output'];
  dependsOnWorkloadIds: Array<Scalars['ID']['output']>;
  displayName: Scalars['String']['output'];
  harnessKey?: Maybe<Scalars['String']['output']>;
  /** @deprecated use harnessKey */
  harnessType?: Maybe<Scalars['String']['output']>;
  hookEnvName?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  initScript?: Maybe<Scalars['String']['output']>;
  isPreset: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
  paramSchema: Array<CloudWorkloadParamField>;
  postScript?: Maybe<Scalars['String']['output']>;
  probeCommand?: Maybe<Scalars['String']['output']>;
  protocolMode: HarnessProtocolMode;
  ptyCliCommand: Array<Scalars['String']['output']>;
  updatedAt: Scalars['String']['output'];
  visibility: CloudWorkloadVisibility;
  visibleTenantIds: Array<Scalars['ID']['output']>;
  workloadKind: CloudWorkloadKind;
};

/** 工作负载分类：standard = 运行环境/工具，harness = 云容器 harness，container = 容器基础镜像 */
export type CloudWorkloadKind =
  | 'CONTAINER'
  | 'HARNESS'
  | 'STANDARD';

export type CloudWorkloadLog = {
  __typename?: 'CloudWorkloadLog';
  containerId: Scalars['ID']['output'];
  exitCode?: Maybe<Scalars['Int']['output']>;
  finishedAt?: Maybe<Scalars['String']['output']>;
  id: Scalars['ID']['output'];
  log: Scalars['String']['output'];
  params: Scalars['JSON']['output'];
  phase: CloudWorkloadLogPhase;
  required: Scalars['Boolean']['output'];
  script: Scalars['String']['output'];
  source?: Maybe<CloudWorkloadLogSource>;
  startedAt?: Maybe<Scalars['String']['output']>;
  status: CloudWorkloadLogStatus;
  trigger?: Maybe<CloudWorkloadLogTrigger>;
  workloadId: Scalars['ID']['output'];
  workloadName: Scalars['String']['output'];
};

export type CloudWorkloadLogPhase =
  | 'INIT'
  | 'POST';

export type CloudWorkloadLogSource =
  | 'ADMIN'
  | 'MCP'
  | 'SYSTEM'
  | 'USER';

export type CloudWorkloadLogStatus =
  | 'FAILED'
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCESS'
  | 'TIMEOUT';

export type CloudWorkloadLogTrigger =
  | 'RUNTIME'
  | 'START';

export type CloudWorkloadParamField = {
  __typename?: 'CloudWorkloadParamField';
  defaultValue: Scalars['JSON']['output'];
  key: Scalars['String']['output'];
  label: Scalars['String']['output'];
  options: Array<Scalars['String']['output']>;
  type: CloudWorkloadParamType;
};

export type CloudWorkloadParamFieldInput = {
  defaultValue: Scalars['JSON']['input'];
  key: Scalars['String']['input'];
  label: Scalars['String']['input'];
  options?: InputMaybe<Array<Scalars['String']['input']>>;
  type: CloudWorkloadParamType;
};

export type CloudWorkloadParamType =
  | 'BOOLEAN'
  | 'MULTI_SELECT'
  | 'SELECT'
  | 'TEXT';

export type CloudWorkloadSelectionInput = {
  params?: InputMaybe<Scalars['JSON']['input']>;
  required?: InputMaybe<Scalars['Boolean']['input']>;
  workloadId: Scalars['ID']['input'];
};

export type CloudWorkloadVisibility =
  | 'HIDDEN'
  | 'PUBLIC';

export type ConfigScope =
  | 'global'
  | 'user';

export type CreateCloudWorkloadInput = {
  acpArgs?: InputMaybe<Array<Scalars['String']['input']>>;
  acpCommand?: InputMaybe<Scalars['String']['input']>;
  compactCommand?: InputMaybe<Scalars['String']['input']>;
  containerImage?: InputMaybe<Scalars['String']['input']>;
  containerKey?: InputMaybe<Scalars['String']['input']>;
  dependsOnWorkloadIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  displayName?: InputMaybe<Scalars['String']['input']>;
  harnessKey?: InputMaybe<Scalars['String']['input']>;
  hookEnvName?: InputMaybe<Scalars['String']['input']>;
  initScript?: InputMaybe<Scalars['String']['input']>;
  name: Scalars['String']['input'];
  paramSchema?: InputMaybe<Array<CloudWorkloadParamFieldInput>>;
  postScript?: InputMaybe<Scalars['String']['input']>;
  probeCommand?: InputMaybe<Scalars['String']['input']>;
  protocolMode?: InputMaybe<HarnessProtocolMode>;
  ptyCliCommand?: InputMaybe<Array<Scalars['String']['input']>>;
  visibility?: InputMaybe<CloudWorkloadVisibility>;
  visibleTenantIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  workloadKind?: InputMaybe<CloudWorkloadKind>;
};

export type CredentialType =
  | 'api_key';

export type CustomModelInput = {
  contextLength?: InputMaybe<Scalars['Int']['input']>;
  name: Scalars['String']['input'];
  providerId: Scalars['ID']['input'];
};

export type GithubOauthConfig = {
  __typename?: 'GithubOauthConfig';
  callbackUrl: Scalars['String']['output'];
  clientId: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  enableAdminLogin: Scalars['Boolean']['output'];
  enableFrontLogin: Scalars['Boolean']['output'];
  enabled: Scalars['Boolean']['output'];
  hasSecret: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  type: AuthProviderType;
  updatedAt: Scalars['String']['output'];
};

export type GithubOauthInput = {
  clientId?: InputMaybe<Scalars['String']['input']>;
  clientSecret?: InputMaybe<Scalars['String']['input']>;
  enableAdminLogin?: InputMaybe<Scalars['Boolean']['input']>;
  enableFrontLogin?: InputMaybe<Scalars['Boolean']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
};

export type HarnessConfig = {
  __typename?: 'HarnessConfig';
  compactCommand: Scalars['String']['output'];
  displayName: Scalars['String']['output'];
  harnessKey: Scalars['String']['output'];
  hookEnvName?: Maybe<Scalars['String']['output']>;
  protocolMode: HarnessProtocolMode;
  ptyCliCommand: Array<Scalars['String']['output']>;
  source: HarnessConfigSource;
  tuiAttachCommand: Array<Scalars['String']['output']>;
  updatedAt: Scalars['String']['output'];
};

export type HarnessConfigSource =
  | 'BUILTIN'
  | 'CUSTOM';

export type HarnessProtocolMode =
  | 'ACP'
  | 'PTY_CLI';

export type HarnessRuntimeConfigInput = {
  hookEnvName?: InputMaybe<Scalars['String']['input']>;
  protocolMode?: InputMaybe<HarnessProtocolMode>;
  ptyCliCommand?: InputMaybe<Array<Scalars['String']['input']>>;
  tuiAttachCommand?: InputMaybe<Array<Scalars['String']['input']>>;
};

export type HarnessType =
  | 'DEEPSEEK_HARNESS'
  | 'KIMI_CODE'
  | 'OPENCODE';

export type InvoiceItem = {
  __typename?: 'InvoiceItem';
  amount: Scalars['Float']['output'];
  meteringRef?: Maybe<Scalars['ID']['output']>;
  productId: Scalars['String']['output'];
  quantity: Scalars['Float']['output'];
  segment?: Maybe<Scalars['String']['output']>;
  unitPrice: Scalars['Float']['output'];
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
  provider?: Maybe<Provider>;
  providerId: Scalars['ID']['output'];
  scope: ConfigScope;
  sortOrder: Scalars['Int']['output'];
  updatedAt: Scalars['String']['output'];
};

export type ModelPricing = {
  __typename?: 'ModelPricing';
  cachedInputPerMillion: Scalars['Float']['output'];
  inputPerMillion: Scalars['Float']['output'];
  isBillable: Scalars['Boolean']['output'];
  outputPerMillion: Scalars['Float']['output'];
};

export type ModelPricingInput = {
  cachedInputPerMillion: Scalars['Float']['input'];
  inputPerMillion: Scalars['Float']['input'];
  isBillable?: Scalars['Boolean']['input'];
  outputPerMillion: Scalars['Float']['input'];
};

export type ModelRenameRecord = {
  __typename?: 'ModelRenameRecord';
  batchId: Scalars['String']['output'];
  id: Scalars['ID']['output'];
  modelId: Scalars['ID']['output'];
  newName: Scalars['String']['output'];
  oldName: Scalars['String']['output'];
  providerId: Scalars['ID']['output'];
  providerName: Scalars['String']['output'];
  renamedAt: Scalars['String']['output'];
};

export type Mutation = {
  __typename?: 'Mutation';
  adminAddTenantMember: AdminTenantUser;
  adminCreateCloudSpec: AdminCloudSpec;
  adminCreateCloudWorkload: CloudWorkload;
  adminCreateFrontUser: AdminTenantUser;
  adminCreateTeamTenant: AdminTenant;
  adminDeleteCloudSpec: Scalars['Boolean']['output'];
  adminDeleteCloudWorkload: Scalars['Boolean']['output'];
  adminDestroyCloudContainer: Scalars['Boolean']['output'];
  adminExchangeLoginTicket: AdminAuthPayload;
  adminLogin: AdminAuthPayload;
  adminRemoveTenantMember: Scalars['Boolean']['output'];
  adminStartCloudContainer: CloudContainer;
  adminUpdateCloudSpec: AdminCloudSpec;
  adminUpdateCloudWorkload: CloudWorkload;
  batchDeleteGlobalProviders: ProviderBatchPayload;
  batchDisableGlobalProviders: ProviderBatchPayload;
  batchEnableGlobalProviders: ProviderBatchPayload;
  changeAdminPassword: AdminAuthPayload;
  createAdminBindTicket: Scalars['String']['output'];
  createBaseImage: BaseImage;
  createBillingApiKey: BillingApiKeyPayload;
  createGlobalCustomModel: Model;
  createGlobalProvider: Provider;
  createOidcProvider: OidcProvider;
  deleteBaseImage: Scalars['Boolean']['output'];
  deleteGlobalModel: Model;
  deleteGlobalProvider: Scalars['Boolean']['output'];
  deleteOidcProvider: Scalars['Boolean']['output'];
  importGlobalModels: Array<Model>;
  rechargeBillingAccount: BillingInvoice;
  reconcileBillingAccount: BillingAccount;
  revokeBillingApiKey: BillingApiKey;
  runReconciliation: Array<ReconciliationReport>;
  setBillingAccountCreditLimit: BillingAccount;
  setBillingAccountStatus: BillingAccount;
  toggleGlobalModel: Model;
  toggleGlobalProvider: Provider;
  unbindAdminExternalLogin: Scalars['Boolean']['output'];
  updateBaseImage: BaseImage;
  updateGlobalModelSortOrder: Array<Model>;
  updateGlobalProvider: Provider;
  updateModelContextLength: Model;
  updateModelPricing: Model;
  updateOidcProvider: OidcProvider;
  upsertGithubOauthConfig: GithubOauthConfig;
  upsertHarnessConfig: HarnessConfig;
};


export type MutationAdminAddTenantMemberArgs = {
  role?: InputMaybe<TenantRole>;
  tenantId: Scalars['ID']['input'];
  username: Scalars['String']['input'];
};


export type MutationAdminCreateCloudSpecArgs = {
  input: AdminCloudSpecInput;
};


export type MutationAdminCreateCloudWorkloadArgs = {
  input: CreateCloudWorkloadInput;
};


export type MutationAdminCreateFrontUserArgs = {
  password: Scalars['String']['input'];
  username: Scalars['String']['input'];
};


export type MutationAdminCreateTeamTenantArgs = {
  name: Scalars['String']['input'];
};


export type MutationAdminDeleteCloudSpecArgs = {
  id: Scalars['ID']['input'];
};


export type MutationAdminDeleteCloudWorkloadArgs = {
  id: Scalars['ID']['input'];
};


export type MutationAdminDestroyCloudContainerArgs = {
  id: Scalars['ID']['input'];
};


export type MutationAdminExchangeLoginTicketArgs = {
  ticket: Scalars['String']['input'];
};


export type MutationAdminLoginArgs = {
  password: Scalars['String']['input'];
  username: Scalars['String']['input'];
};


export type MutationAdminRemoveTenantMemberArgs = {
  tenantId: Scalars['ID']['input'];
  userId: Scalars['ID']['input'];
};


export type MutationAdminStartCloudContainerArgs = {
  billingAccountId?: InputMaybe<Scalars['ID']['input']>;
  containerKey?: InputMaybe<Scalars['String']['input']>;
  purpose: CloudContainerPurpose;
  workloadIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  workloads?: InputMaybe<Array<CloudWorkloadSelectionInput>>;
};


export type MutationAdminUpdateCloudSpecArgs = {
  id: Scalars['ID']['input'];
  input: AdminCloudSpecInput;
};


export type MutationAdminUpdateCloudWorkloadArgs = {
  id: Scalars['ID']['input'];
  input: UpdateCloudWorkloadInput;
};


export type MutationBatchDeleteGlobalProvidersArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationBatchDisableGlobalProvidersArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationBatchEnableGlobalProvidersArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationChangeAdminPasswordArgs = {
  newPassword: Scalars['String']['input'];
  oldPassword: Scalars['String']['input'];
};


export type MutationCreateAdminBindTicketArgs = {
  providerId: Scalars['ID']['input'];
};


export type MutationCreateBaseImageArgs = {
  input: BaseImageInput;
};


export type MutationCreateBillingApiKeyArgs = {
  name: Scalars['String']['input'];
};


export type MutationCreateGlobalCustomModelArgs = {
  input: CustomModelInput;
};


export type MutationCreateGlobalProviderArgs = {
  input: ProviderInput;
};


export type MutationCreateOidcProviderArgs = {
  input: OidcProviderInput;
};


export type MutationDeleteBaseImageArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteGlobalModelArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteGlobalProviderArgs = {
  id: Scalars['ID']['input'];
};


export type MutationDeleteOidcProviderArgs = {
  id: Scalars['ID']['input'];
};


export type MutationImportGlobalModelsArgs = {
  names: Array<Scalars['String']['input']>;
  providerId: Scalars['ID']['input'];
};


export type MutationRechargeBillingAccountArgs = {
  accountId: Scalars['ID']['input'];
  amount: Scalars['Float']['input'];
  idempotencyKey?: InputMaybe<Scalars['String']['input']>;
  note?: InputMaybe<Scalars['String']['input']>;
};


export type MutationReconcileBillingAccountArgs = {
  accountId: Scalars['ID']['input'];
};


export type MutationRevokeBillingApiKeyArgs = {
  id: Scalars['ID']['input'];
};


export type MutationRunReconciliationArgs = {
  line?: InputMaybe<Scalars['String']['input']>;
};


export type MutationSetBillingAccountCreditLimitArgs = {
  accountId: Scalars['ID']['input'];
  creditLimit: Scalars['Float']['input'];
};


export type MutationSetBillingAccountStatusArgs = {
  accountId: Scalars['ID']['input'];
  status: Scalars['String']['input'];
};


export type MutationToggleGlobalModelArgs = {
  id: Scalars['ID']['input'];
};


export type MutationToggleGlobalProviderArgs = {
  id: Scalars['ID']['input'];
};


export type MutationUnbindAdminExternalLoginArgs = {
  id: Scalars['ID']['input'];
};


export type MutationUpdateBaseImageArgs = {
  id: Scalars['ID']['input'];
  input: BaseImageInput;
};


export type MutationUpdateGlobalModelSortOrderArgs = {
  ids: Array<Scalars['ID']['input']>;
};


export type MutationUpdateGlobalProviderArgs = {
  id: Scalars['ID']['input'];
  input: ProviderInput;
};


export type MutationUpdateModelContextLengthArgs = {
  contextLength?: InputMaybe<Scalars['Int']['input']>;
  modelId: Scalars['ID']['input'];
};


export type MutationUpdateModelPricingArgs = {
  modelId: Scalars['ID']['input'];
  pricing: ModelPricingInput;
};


export type MutationUpdateOidcProviderArgs = {
  id: Scalars['ID']['input'];
  input: OidcProviderInput;
};


export type MutationUpsertGithubOauthConfigArgs = {
  input: GithubOauthInput;
};


export type MutationUpsertHarnessConfigArgs = {
  compactCommand: Scalars['String']['input'];
  harnessKey: Scalars['String']['input'];
  runtime?: InputMaybe<HarnessRuntimeConfigInput>;
};

export type OidcProvider = {
  __typename?: 'OidcProvider';
  callbackUrl: Scalars['String']['output'];
  clientId: Scalars['String']['output'];
  createdAt: Scalars['String']['output'];
  displayName: Scalars['String']['output'];
  enableAdminLogin: Scalars['Boolean']['output'];
  enableFrontLogin: Scalars['Boolean']['output'];
  enabled: Scalars['Boolean']['output'];
  hasSecret: Scalars['Boolean']['output'];
  id: Scalars['ID']['output'];
  issuer: Scalars['String']['output'];
  scopes: Scalars['String']['output'];
  type: AuthProviderType;
  updatedAt: Scalars['String']['output'];
};

export type OidcProviderInput = {
  clientId?: InputMaybe<Scalars['String']['input']>;
  clientSecret?: InputMaybe<Scalars['String']['input']>;
  displayName?: InputMaybe<Scalars['String']['input']>;
  enableAdminLogin?: InputMaybe<Scalars['Boolean']['input']>;
  enableFrontLogin?: InputMaybe<Scalars['Boolean']['input']>;
  enabled?: InputMaybe<Scalars['Boolean']['input']>;
  issuer?: InputMaybe<Scalars['String']['input']>;
  scopes?: InputMaybe<Scalars['String']['input']>;
};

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
  isDuplicate: Scalars['Boolean']['output'];
  isImported: Scalars['Boolean']['output'];
  name: Scalars['String']['output'];
};

export type ProviderType =
  | 'Anthropic'
  | 'OpenAI';

export type Query = {
  __typename?: 'Query';
  adminAuthProviders: Array<AdminAuthProviderInfo>;
  adminBillingAccount: BillingAccount;
  adminBillingAccounts: Array<BillingAccount>;
  adminBillingApiCalls: Array<BillingApiCall>;
  adminBillingApiKeys: Array<BillingApiKey>;
  adminBillingDeadLetters: Array<BillingDeadLetter>;
  adminBillingInvoices: Array<BillingInvoice>;
  adminBillingReceipt?: Maybe<BillingReceipt>;
  adminBillingReceipts: Array<BillingReceipt>;
  adminBillingReservations: Array<BillingReservation>;
  adminBillingRollups: Array<BillingRollup>;
  adminCloudContainerControlPlane: CloudContainerControlPlane;
  adminCloudContainerWorkloadLogs: Array<CloudWorkloadLog>;
  adminCloudContainers: Array<CloudContainer>;
  adminCloudSpec?: Maybe<AdminCloudSpec>;
  adminCloudSpecs: Array<AdminCloudSpec>;
  adminCloudWorkloads: Array<CloudWorkload>;
  adminExternalLogins: Array<AdminExternalLogin>;
  adminHarnessConfigs: Array<HarnessConfig>;
  adminMe?: Maybe<AdminUser>;
  adminModels: Array<Model>;
  adminModelsByProvider: Array<Model>;
  adminProviders: Array<Provider>;
  adminReconciliationReports: Array<ReconciliationReport>;
  adminTenant?: Maybe<AdminTenantDetail>;
  adminTenants: Array<AdminTenant>;
  baseImage?: Maybe<BaseImage>;
  baseImages: Array<BaseImage>;
  githubOauthConfig?: Maybe<GithubOauthConfig>;
  listGlobalProviderModels: Array<ProviderModelOption>;
  modelRenameRecords: Array<ModelRenameRecord>;
  oidcProviders: Array<OidcProvider>;
};


export type QueryAdminBillingAccountArgs = {
  id: Scalars['ID']['input'];
};


export type QueryAdminBillingAccountsArgs = {
  keyword?: InputMaybe<Scalars['String']['input']>;
  ownerType?: InputMaybe<BillingOwnerType>;
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryAdminBillingApiCallsArgs = {
  accountId: Scalars['ID']['input'];
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
  status?: InputMaybe<Scalars['String']['input']>;
};


export type QueryAdminBillingDeadLettersArgs = {
  limit?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryAdminBillingInvoicesArgs = {
  accountId: Scalars['ID']['input'];
  category?: InputMaybe<BillingCategory>;
  from?: InputMaybe<Scalars['String']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
  to?: InputMaybe<Scalars['String']['input']>;
  type?: InputMaybe<BillingLedgerType>;
};


export type QueryAdminBillingReceiptArgs = {
  invoiceId: Scalars['ID']['input'];
};


export type QueryAdminBillingReceiptsArgs = {
  accountId: Scalars['ID']['input'];
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryAdminBillingReservationsArgs = {
  accountId?: InputMaybe<Scalars['ID']['input']>;
  status?: InputMaybe<ReservationStatus>;
};


export type QueryAdminBillingRollupsArgs = {
  accountId: Scalars['ID']['input'];
  from: Scalars['String']['input'];
  granularity: BillingRollupGranularity;
  to: Scalars['String']['input'];
};


export type QueryAdminCloudContainerWorkloadLogsArgs = {
  containerId: Scalars['ID']['input'];
};


export type QueryAdminCloudSpecArgs = {
  id: Scalars['ID']['input'];
};


export type QueryAdminCloudSpecsArgs = {
  keyword?: InputMaybe<Scalars['String']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryAdminModelsByProviderArgs = {
  providerId: Scalars['ID']['input'];
};


export type QueryAdminReconciliationReportsArgs = {
  line?: InputMaybe<Scalars['String']['input']>;
};


export type QueryAdminTenantArgs = {
  id: Scalars['ID']['input'];
};


export type QueryAdminTenantsArgs = {
  keyword?: InputMaybe<Scalars['String']['input']>;
  page?: InputMaybe<Scalars['Int']['input']>;
  pageSize?: InputMaybe<Scalars['Int']['input']>;
};


export type QueryBaseImageArgs = {
  id: Scalars['ID']['input'];
};


export type QueryListGlobalProviderModelsArgs = {
  providerId: Scalars['ID']['input'];
};

export type ReconciliationReport = {
  __typename?: 'ReconciliationReport';
  checkedCount: Scalars['Int']['output'];
  errorCount: Scalars['Int']['output'];
  errors: Array<Scalars['JSON']['output']>;
  line: Scalars['String']['output'];
  ranAt: Scalars['String']['output'];
};

export type ReservationStatus =
  | 'ACTIVE'
  | 'PENDING'
  | 'RELEASE_PENDING'
  | 'SETTLED'
  | 'SETTLING';

export type TenantRole =
  | 'admin'
  | 'developer';

export type TenantType =
  | 'personal'
  | 'team';

export type UpdateCloudWorkloadInput = {
  acpArgs?: InputMaybe<Array<Scalars['String']['input']>>;
  acpCommand?: InputMaybe<Scalars['String']['input']>;
  compactCommand?: InputMaybe<Scalars['String']['input']>;
  containerImage?: InputMaybe<Scalars['String']['input']>;
  dependsOnWorkloadIds?: InputMaybe<Array<Scalars['ID']['input']>>;
  displayName?: InputMaybe<Scalars['String']['input']>;
  hookEnvName?: InputMaybe<Scalars['String']['input']>;
  initScript?: InputMaybe<Scalars['String']['input']>;
  name?: InputMaybe<Scalars['String']['input']>;
  paramSchema?: InputMaybe<Array<CloudWorkloadParamFieldInput>>;
  postScript?: InputMaybe<Scalars['String']['input']>;
  probeCommand?: InputMaybe<Scalars['String']['input']>;
  protocolMode?: InputMaybe<HarnessProtocolMode>;
  ptyCliCommand?: InputMaybe<Array<Scalars['String']['input']>>;
  visibility?: InputMaybe<CloudWorkloadVisibility>;
  visibleTenantIds?: InputMaybe<Array<Scalars['ID']['input']>>;
};

export type WorkspaceType =
  | 'global'
  | 'normal';
