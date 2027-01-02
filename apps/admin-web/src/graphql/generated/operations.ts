/** Internal type. DO NOT USE DIRECTLY. */
type Exact<T extends { [key: string]: unknown }> = { [K in keyof T]: T[K] };
/** Internal type. DO NOT USE DIRECTLY. */
export type Incremental<T> = T | { [P in keyof T]?: P extends ' $fragmentName' | '__typename' ? T[P] : never };
export type AdminCloudSpecInput = {
  /** whitelistEnabled=false 时服务端置空 */
  allowedTenantIds: Array<string | number>;
  cpu: number;
  ephemeralStorageGi: number;
  memoryGi: number;
  name: string;
  whitelistEnabled: boolean;
};

export type AuthProviderType =
  | 'github_oauth'
  | 'oidc';

export type BaseImageInput = {
  description?: string | null | undefined;
  dockerfile: string;
  name: string;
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

/** 工作负载分类：standard = 运行环境/工具，harness = 云容器 harness，container = 容器基础镜像 */
export type CloudWorkloadKind =
  | 'CONTAINER'
  | 'HARNESS'
  | 'STANDARD';

export type CloudWorkloadLogPhase =
  | 'INIT'
  | 'POST';

export type CloudWorkloadLogStatus =
  | 'FAILED'
  | 'PENDING'
  | 'RUNNING'
  | 'SUCCESS'
  | 'TIMEOUT';

export type CloudWorkloadParamFieldInput = {
  defaultValue: unknown;
  key: string;
  label: string;
  options?: Array<string> | null | undefined;
  type: CloudWorkloadParamType;
};

export type CloudWorkloadParamType =
  | 'BOOLEAN'
  | 'MULTI_SELECT'
  | 'SELECT'
  | 'TEXT';

export type CloudWorkloadSelectionInput = {
  params?: unknown;
  required?: boolean | null | undefined;
  workloadId: string | number;
};

export type CloudWorkloadVisibility =
  | 'HIDDEN'
  | 'PUBLIC';

export type ConfigScope =
  | 'global'
  | 'user';

export type CreateCloudWorkloadInput = {
  acpArgs?: Array<string> | null | undefined;
  acpCommand?: string | null | undefined;
  compactCommand?: string | null | undefined;
  containerImage?: string | null | undefined;
  containerKey?: string | null | undefined;
  dependsOnWorkloadIds?: Array<string | number> | null | undefined;
  displayName?: string | null | undefined;
  harnessKey?: string | null | undefined;
  hookEnvName?: string | null | undefined;
  initScript?: string | null | undefined;
  name: string;
  paramSchema?: Array<CloudWorkloadParamFieldInput> | null | undefined;
  postScript?: string | null | undefined;
  probeCommand?: string | null | undefined;
  protocolMode?: HarnessProtocolMode | null | undefined;
  ptyCliCommand?: Array<string> | null | undefined;
  visibility?: CloudWorkloadVisibility | null | undefined;
  visibleTenantIds?: Array<string | number> | null | undefined;
  workloadKind?: CloudWorkloadKind | null | undefined;
};

export type CredentialType =
  | 'api_key';

export type CustomModelInput = {
  contextLength?: number | null | undefined;
  name: string;
  providerId: string | number;
};

export type GithubOauthInput = {
  clientId?: string | null | undefined;
  clientSecret?: string | null | undefined;
  enableAdminLogin?: boolean | null | undefined;
  enableFrontLogin?: boolean | null | undefined;
  enabled?: boolean | null | undefined;
};

export type HarnessConfigSource =
  | 'BUILTIN'
  | 'CUSTOM';

export type HarnessProtocolMode =
  | 'ACP'
  | 'PTY_CLI';

export type HarnessRuntimeConfigInput = {
  hookEnvName?: string | null | undefined;
  protocolMode?: HarnessProtocolMode | null | undefined;
  ptyCliCommand?: Array<string> | null | undefined;
  tuiAttachCommand?: Array<string> | null | undefined;
};

export type ModelPricingInput = {
  cachedInputPerMillion: number;
  inputPerMillion: number;
  isBillable?: boolean;
  outputPerMillion: number;
};

export type OidcProviderInput = {
  clientId?: string | null | undefined;
  clientSecret?: string | null | undefined;
  displayName?: string | null | undefined;
  enableAdminLogin?: boolean | null | undefined;
  enableFrontLogin?: boolean | null | undefined;
  enabled?: boolean | null | undefined;
  issuer?: string | null | undefined;
  scopes?: string | null | undefined;
};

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
  acpArgs?: Array<string> | null | undefined;
  acpCommand?: string | null | undefined;
  compactCommand?: string | null | undefined;
  containerImage?: string | null | undefined;
  dependsOnWorkloadIds?: Array<string | number> | null | undefined;
  displayName?: string | null | undefined;
  hookEnvName?: string | null | undefined;
  initScript?: string | null | undefined;
  name?: string | null | undefined;
  paramSchema?: Array<CloudWorkloadParamFieldInput> | null | undefined;
  postScript?: string | null | undefined;
  probeCommand?: string | null | undefined;
  protocolMode?: HarnessProtocolMode | null | undefined;
  ptyCliCommand?: Array<string> | null | undefined;
  visibility?: CloudWorkloadVisibility | null | undefined;
  visibleTenantIds?: Array<string | number> | null | undefined;
};

export type WorkspaceType =
  | 'global'
  | 'normal';

export type OidcProvidersQueryVariables = Exact<{ [key: string]: never; }>;


export type OidcProvidersQuery = { oidcProviders: Array<{ id: string, type: AuthProviderType, displayName: string, issuer: string, clientId: string, scopes: string, enabled: boolean, enableFrontLogin: boolean, enableAdminLogin: boolean, hasSecret: boolean, callbackUrl: string, createdAt: string, updatedAt: string }> };

export type GithubOauthConfigQueryVariables = Exact<{ [key: string]: never; }>;


export type GithubOauthConfigQuery = { githubOauthConfig: { id: string, type: AuthProviderType, clientId: string, enabled: boolean, enableFrontLogin: boolean, enableAdminLogin: boolean, hasSecret: boolean, callbackUrl: string, createdAt: string, updatedAt: string } | null };

export type CreateOidcProviderMutationVariables = Exact<{
  input: OidcProviderInput;
}>;


export type CreateOidcProviderMutation = { createOidcProvider: { id: string } };

export type UpdateOidcProviderMutationVariables = Exact<{
  id: string | number;
  input: OidcProviderInput;
}>;


export type UpdateOidcProviderMutation = { updateOidcProvider: { id: string } };

export type DeleteOidcProviderMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteOidcProviderMutation = { deleteOidcProvider: boolean };

export type UpsertGithubOauthConfigMutationVariables = Exact<{
  input: GithubOauthInput;
}>;


export type UpsertGithubOauthConfigMutation = { upsertGithubOauthConfig: { id: string } };

export type AdminExternalLoginsQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminExternalLoginsQuery = { adminExternalLogins: Array<{ id: string, providerId: string, providerDisplayName: string, externalUsername: string, createdAt: string }> };

export type AdminAuthProvidersQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminAuthProvidersQuery = { adminAuthProviders: Array<{ id: string, type: AuthProviderType, displayName: string }> };

export type CreateAdminBindTicketMutationVariables = Exact<{
  providerId: string | number;
}>;


export type CreateAdminBindTicketMutation = { createAdminBindTicket: string };

export type UnbindAdminExternalLoginMutationVariables = Exact<{
  id: string | number;
}>;


export type UnbindAdminExternalLoginMutation = { unbindAdminExternalLogin: boolean };

export type AdminHarnessConfigsQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminHarnessConfigsQuery = { adminHarnessConfigs: Array<{ harnessKey: string, displayName: string, source: HarnessConfigSource, compactCommand: string, protocolMode: HarnessProtocolMode, tuiAttachCommand: Array<string>, ptyCliCommand: Array<string>, hookEnvName: string | null, updatedAt: string }> };

export type UpsertHarnessConfigMutationVariables = Exact<{
  harnessKey: string;
  compactCommand: string;
  runtime?: HarnessRuntimeConfigInput | null | undefined;
}>;


export type UpsertHarnessConfigMutation = { upsertHarnessConfig: { harnessKey: string, displayName: string, source: HarnessConfigSource, compactCommand: string, protocolMode: HarnessProtocolMode, tuiAttachCommand: Array<string>, ptyCliCommand: Array<string>, hookEnvName: string | null, updatedAt: string } };

export type AdminLoginMutationVariables = Exact<{
  username: string;
  password: string;
}>;


export type AdminLoginMutation = { adminLogin: { token: string, admin: { id: string, username: string, mustChangePassword: boolean } } };

export type ChangeAdminPasswordMutationVariables = Exact<{
  oldPassword: string;
  newPassword: string;
}>;


export type ChangeAdminPasswordMutation = { changeAdminPassword: { token: string, admin: { id: string, username: string, mustChangePassword: boolean } } };

export type AdminProviderFieldsFragment = { id: string, name: string, type: ProviderType, endpoint: string, credentialType: CredentialType, credentialValue: string, isEnabled: boolean, scope: ConfigScope, createdAt: string, updatedAt: string, models: Array<{ id: string, providerId: string, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, scope: ConfigScope }> };

export type CreateGlobalProviderMutationVariables = Exact<{
  input: ProviderInput;
}>;


export type CreateGlobalProviderMutation = { createGlobalProvider: { id: string, name: string, type: ProviderType, endpoint: string, credentialType: CredentialType, credentialValue: string, isEnabled: boolean, scope: ConfigScope, createdAt: string, updatedAt: string, models: Array<{ id: string, providerId: string, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, scope: ConfigScope }> } };

export type UpdateGlobalProviderMutationVariables = Exact<{
  id: string | number;
  input: ProviderInput;
}>;


export type UpdateGlobalProviderMutation = { updateGlobalProvider: { id: string, name: string, type: ProviderType, endpoint: string, credentialType: CredentialType, credentialValue: string, isEnabled: boolean, scope: ConfigScope, createdAt: string, updatedAt: string, models: Array<{ id: string, providerId: string, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, scope: ConfigScope }> } };

export type DeleteGlobalProviderMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteGlobalProviderMutation = { deleteGlobalProvider: boolean };

export type ToggleGlobalProviderMutationVariables = Exact<{
  id: string | number;
}>;


export type ToggleGlobalProviderMutation = { toggleGlobalProvider: { id: string, isEnabled: boolean, models: Array<{ id: string, isEnabled: boolean }> } };

export type BatchEnableGlobalProvidersMutationVariables = Exact<{
  ids: Array<string | number> | string | number;
}>;


export type BatchEnableGlobalProvidersMutation = { batchEnableGlobalProviders: { successCount: number } };

export type BatchDisableGlobalProvidersMutationVariables = Exact<{
  ids: Array<string | number> | string | number;
}>;


export type BatchDisableGlobalProvidersMutation = { batchDisableGlobalProviders: { successCount: number } };

export type BatchDeleteGlobalProvidersMutationVariables = Exact<{
  ids: Array<string | number> | string | number;
}>;


export type BatchDeleteGlobalProvidersMutation = { batchDeleteGlobalProviders: { successCount: number } };

export type CreateGlobalCustomModelMutationVariables = Exact<{
  input: CustomModelInput;
}>;


export type CreateGlobalCustomModelMutation = { createGlobalCustomModel: { id: string, providerId: string, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, scope: ConfigScope, contextLength: number | null } };

export type UpdateModelContextLengthMutationVariables = Exact<{
  modelId: string | number;
  contextLength?: number | null | undefined;
}>;


export type UpdateModelContextLengthMutation = { updateModelContextLength: { id: string, name: string, contextLength: number | null } };

export type DeleteGlobalModelMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteGlobalModelMutation = { deleteGlobalModel: { id: string } };

export type ImportGlobalModelsMutationVariables = Exact<{
  providerId: string | number;
  names: Array<string> | string;
}>;


export type ImportGlobalModelsMutation = { importGlobalModels: Array<{ id: string, providerId: string, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, scope: ConfigScope }> };

export type ToggleGlobalModelMutationVariables = Exact<{
  id: string | number;
}>;


export type ToggleGlobalModelMutation = { toggleGlobalModel: { id: string, isEnabled: boolean } };

export type UpdateGlobalModelSortOrderMutationVariables = Exact<{
  ids: Array<string | number> | string | number;
}>;


export type UpdateGlobalModelSortOrderMutation = { updateGlobalModelSortOrder: Array<{ id: string, sortOrder: number }> };

export type CreateBaseImageMutationVariables = Exact<{
  input: BaseImageInput;
}>;


export type CreateBaseImageMutation = { createBaseImage: { id: string, name: string, description: string | null, dockerfile: string, createdAt: string, updatedAt: string } };

export type UpdateBaseImageMutationVariables = Exact<{
  id: string | number;
  input: BaseImageInput;
}>;


export type UpdateBaseImageMutation = { updateBaseImage: { id: string, name: string, description: string | null, dockerfile: string, createdAt: string, updatedAt: string } };

export type DeleteBaseImageMutationVariables = Exact<{
  id: string | number;
}>;


export type DeleteBaseImageMutation = { deleteBaseImage: boolean };

export type AdminCloudContainerFieldsFragment = { id: string, name: string, status: CloudContainerStatus, purpose: CloudContainerPurpose, refId: string | null, createdAt: string, connectedAt: string | null, exitedAt: string | null, exitReason: string | null, currentWorkloadName: string | null, containerKey: string | null, image: string | null, workloads: Array<{ id: string, name: string }> };

export type AdminStartCloudContainerMutationVariables = Exact<{
  purpose: CloudContainerPurpose;
  workloadIds?: Array<string | number> | string | number | null | undefined;
  workloads?: Array<CloudWorkloadSelectionInput> | CloudWorkloadSelectionInput | null | undefined;
  containerKey?: string | null | undefined;
}>;


export type AdminStartCloudContainerMutation = { adminStartCloudContainer: { id: string, name: string, status: CloudContainerStatus, purpose: CloudContainerPurpose, refId: string | null, createdAt: string, connectedAt: string | null, exitedAt: string | null, exitReason: string | null, currentWorkloadName: string | null, containerKey: string | null, image: string | null, workloads: Array<{ id: string, name: string }> } };

export type AdminDestroyCloudContainerMutationVariables = Exact<{
  id: string | number;
}>;


export type AdminDestroyCloudContainerMutation = { adminDestroyCloudContainer: boolean };

export type AdminCloudWorkloadFieldsFragment = { id: string, name: string, initScript: string | null, postScript: string | null, dependsOnWorkloadIds: Array<string>, isPreset: boolean, workloadKind: CloudWorkloadKind, harnessType: string | null, harnessKey: string | null, containerKey: string | null, containerImage: string | null, displayName: string, acpCommand: string | null, acpArgs: Array<string>, protocolMode: HarnessProtocolMode, ptyCliCommand: Array<string>, hookEnvName: string | null, probeCommand: string | null, visibility: CloudWorkloadVisibility, visibleTenantIds: Array<string>, createdAt: string, updatedAt: string, paramSchema: Array<{ key: string, label: string, type: CloudWorkloadParamType, options: Array<string>, defaultValue: unknown }> };

export type AdminCreateCloudWorkloadMutationVariables = Exact<{
  input: CreateCloudWorkloadInput;
}>;


export type AdminCreateCloudWorkloadMutation = { adminCreateCloudWorkload: { id: string, name: string, initScript: string | null, postScript: string | null, dependsOnWorkloadIds: Array<string>, isPreset: boolean, workloadKind: CloudWorkloadKind, harnessType: string | null, harnessKey: string | null, containerKey: string | null, containerImage: string | null, displayName: string, acpCommand: string | null, acpArgs: Array<string>, protocolMode: HarnessProtocolMode, ptyCliCommand: Array<string>, hookEnvName: string | null, probeCommand: string | null, visibility: CloudWorkloadVisibility, visibleTenantIds: Array<string>, createdAt: string, updatedAt: string, paramSchema: Array<{ key: string, label: string, type: CloudWorkloadParamType, options: Array<string>, defaultValue: unknown }> } };

export type AdminUpdateCloudWorkloadMutationVariables = Exact<{
  id: string | number;
  input: UpdateCloudWorkloadInput;
}>;


export type AdminUpdateCloudWorkloadMutation = { adminUpdateCloudWorkload: { id: string, name: string, initScript: string | null, postScript: string | null, dependsOnWorkloadIds: Array<string>, isPreset: boolean, workloadKind: CloudWorkloadKind, harnessType: string | null, harnessKey: string | null, containerKey: string | null, containerImage: string | null, displayName: string, acpCommand: string | null, acpArgs: Array<string>, protocolMode: HarnessProtocolMode, ptyCliCommand: Array<string>, hookEnvName: string | null, probeCommand: string | null, visibility: CloudWorkloadVisibility, visibleTenantIds: Array<string>, createdAt: string, updatedAt: string, paramSchema: Array<{ key: string, label: string, type: CloudWorkloadParamType, options: Array<string>, defaultValue: unknown }> } };

export type AdminDeleteCloudWorkloadMutationVariables = Exact<{
  id: string | number;
}>;


export type AdminDeleteCloudWorkloadMutation = { adminDeleteCloudWorkload: boolean };

export type RechargeBillingAccountMutationVariables = Exact<{
  accountId: string | number;
  amount: number;
  note?: string | null | undefined;
}>;


export type RechargeBillingAccountMutation = { rechargeBillingAccount: { id: string, accountId: string, seq: number, type: BillingLedgerType, category: BillingCategory, amount: number, balanceAfter: number, description: string, createdAt: string } };

export type SetBillingAccountCreditLimitMutationVariables = Exact<{
  accountId: string | number;
  creditLimit: number;
}>;


export type SetBillingAccountCreditLimitMutation = { setBillingAccountCreditLimit: { id: string, creditLimit: number, availableBalance: number } };

export type SetBillingAccountStatusMutationVariables = Exact<{
  accountId: string | number;
  status: string;
}>;


export type SetBillingAccountStatusMutation = { setBillingAccountStatus: { id: string, status: string } };

export type ReconcileBillingAccountMutationVariables = Exact<{
  accountId: string | number;
}>;


export type ReconcileBillingAccountMutation = { reconcileBillingAccount: { id: string, cashBalance: number, frozenAmount: number, availableBalance: number } };

export type RunReconciliationMutationVariables = Exact<{
  line?: string | null | undefined;
}>;


export type RunReconciliationMutation = { runReconciliation: Array<{ line: string, ranAt: string, checkedCount: number, errorCount: number, errors: Array<unknown> }> };

export type UpdateModelPricingMutationVariables = Exact<{
  modelId: string | number;
  pricing: ModelPricingInput;
}>;


export type UpdateModelPricingMutation = { updateModelPricing: { id: string, name: string, pricing: { inputPerMillion: number, cachedInputPerMillion: number, outputPerMillion: number, isBillable: boolean } | null } };

export type CreateBillingApiKeyMutationVariables = Exact<{
  name: string;
}>;


export type CreateBillingApiKeyMutation = { createBillingApiKey: { secret: string, apiKey: { id: string, name: string, keyPrefix: string, status: string, lastUsedAt: string | null, createdAt: string } } };

export type RevokeBillingApiKeyMutationVariables = Exact<{
  id: string | number;
}>;


export type RevokeBillingApiKeyMutation = { revokeBillingApiKey: { id: string, name: string, keyPrefix: string, status: string, lastUsedAt: string | null, createdAt: string } };

export type AdminCreateFrontUserMutationVariables = Exact<{
  username: string;
  password: string;
}>;


export type AdminCreateFrontUserMutation = { adminCreateFrontUser: { id: string, name: string, username: string, role: TenantRole, createdAt: string } };

export type AdminCreateTeamTenantMutationVariables = Exact<{
  name: string;
}>;


export type AdminCreateTeamTenantMutation = { adminCreateTeamTenant: { id: string, name: string, type: TenantType, memberCount: number, balance: number | null, createdAt: string } };

export type AdminAddTenantMemberMutationVariables = Exact<{
  tenantId: string | number;
  username: string;
  role?: TenantRole | null | undefined;
}>;


export type AdminAddTenantMemberMutation = { adminAddTenantMember: { id: string, name: string, username: string, role: TenantRole, createdAt: string } };

export type AdminRemoveTenantMemberMutationVariables = Exact<{
  tenantId: string | number;
  userId: string | number;
}>;


export type AdminRemoveTenantMemberMutation = { adminRemoveTenantMember: boolean };

export type AdminCloudSpecFieldsFragment = { id: string, name: string, cpu: number, memoryGi: number, ephemeralStorageGi: number, unlimited: boolean, whitelistEnabled: boolean, allowedTenantIds: Array<string>, isPreset: boolean, presetKey: string | null, createdAt: string, updatedAt: string };

export type AdminCreateCloudSpecMutationVariables = Exact<{
  input: AdminCloudSpecInput;
}>;


export type AdminCreateCloudSpecMutation = { adminCreateCloudSpec: { id: string, name: string, cpu: number, memoryGi: number, ephemeralStorageGi: number, unlimited: boolean, whitelistEnabled: boolean, allowedTenantIds: Array<string>, isPreset: boolean, presetKey: string | null, createdAt: string, updatedAt: string } };

export type AdminUpdateCloudSpecMutationVariables = Exact<{
  id: string | number;
  input: AdminCloudSpecInput;
}>;


export type AdminUpdateCloudSpecMutation = { adminUpdateCloudSpec: { id: string, name: string, cpu: number, memoryGi: number, ephemeralStorageGi: number, unlimited: boolean, whitelistEnabled: boolean, allowedTenantIds: Array<string>, isPreset: boolean, presetKey: string | null, createdAt: string, updatedAt: string } };

export type AdminDeleteCloudSpecMutationVariables = Exact<{
  id: string | number;
}>;


export type AdminDeleteCloudSpecMutation = { adminDeleteCloudSpec: boolean };

export type AdminMeQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminMeQuery = { adminMe: { id: string, username: string, mustChangePassword: boolean, createdAt: string, updatedAt: string } | null };

export type AdminProvidersQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminProvidersQuery = { adminProviders: Array<{ id: string, name: string, type: ProviderType, endpoint: string, credentialType: CredentialType, credentialValue: string, isEnabled: boolean, scope: ConfigScope, createdAt: string, updatedAt: string, models: Array<{ id: string, providerId: string, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, scope: ConfigScope }> }> };

export type AdminModelsQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminModelsQuery = { adminModels: Array<{ id: string, providerId: string, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, scope: ConfigScope, contextLength: number | null, createdAt: string, updatedAt: string, provider: { id: string, name: string, type: ProviderType, isEnabled: boolean, scope: ConfigScope } | null, pricing: { inputPerMillion: number, cachedInputPerMillion: number, outputPerMillion: number, isBillable: boolean } | null }> };

export type AdminModelsByProviderQueryVariables = Exact<{
  providerId: string | number;
}>;


export type AdminModelsByProviderQuery = { adminModelsByProvider: Array<{ id: string, providerId: string, name: string, isCustom: boolean, isEnabled: boolean, sortOrder: number, scope: ConfigScope }> };

export type ListGlobalProviderModelsQueryVariables = Exact<{
  providerId: string | number;
}>;


export type ListGlobalProviderModelsQuery = { listGlobalProviderModels: Array<{ name: string, isImported: boolean, isDuplicate: boolean }> };

export type ModelRenameRecordsQueryVariables = Exact<{ [key: string]: never; }>;


export type ModelRenameRecordsQuery = { modelRenameRecords: Array<{ id: string, modelId: string, providerId: string, providerName: string, oldName: string, newName: string, batchId: string, renamedAt: string }> };

export type BaseImagesQueryVariables = Exact<{ [key: string]: never; }>;


export type BaseImagesQuery = { baseImages: Array<{ id: string, name: string, description: string | null, dockerfile: string, createdAt: string, updatedAt: string }> };

export type BaseImageQueryVariables = Exact<{
  id: string | number;
}>;


export type BaseImageQuery = { baseImage: { id: string, name: string, description: string | null, dockerfile: string, createdAt: string, updatedAt: string } | null };

export type AdminCloudContainersQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminCloudContainersQuery = { adminCloudContainers: Array<{ id: string, name: string, status: CloudContainerStatus, purpose: CloudContainerPurpose, refId: string | null, createdAt: string, connectedAt: string | null, exitedAt: string | null, exitReason: string | null, currentWorkloadName: string | null, containerKey: string | null, image: string | null, workloads: Array<{ id: string, name: string }> }>, adminCloudContainerControlPlane: { online: boolean, message: string | null } };

export type AdminCloudWorkloadsQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminCloudWorkloadsQuery = { adminCloudWorkloads: Array<{ id: string, name: string, initScript: string | null, postScript: string | null, dependsOnWorkloadIds: Array<string>, isPreset: boolean, workloadKind: CloudWorkloadKind, harnessType: string | null, harnessKey: string | null, containerKey: string | null, containerImage: string | null, displayName: string, acpCommand: string | null, acpArgs: Array<string>, protocolMode: HarnessProtocolMode, ptyCliCommand: Array<string>, hookEnvName: string | null, probeCommand: string | null, visibility: CloudWorkloadVisibility, visibleTenantIds: Array<string>, createdAt: string, updatedAt: string, paramSchema: Array<{ key: string, label: string, type: CloudWorkloadParamType, options: Array<string>, defaultValue: unknown }> }> };

export type AdminCloudContainerWorkloadLogsQueryVariables = Exact<{
  containerId: string | number;
}>;


export type AdminCloudContainerWorkloadLogsQuery = { adminCloudContainerWorkloadLogs: Array<{ id: string, containerId: string, workloadId: string, workloadName: string, phase: CloudWorkloadLogPhase, status: CloudWorkloadLogStatus, script: string, params: unknown, required: boolean, exitCode: number | null, log: string, startedAt: string | null, finishedAt: string | null }> };

export type AdminBillingAccountFieldsFragment = { id: string, ownerType: BillingOwnerType, ownerId: string, ownerName: string, cashBalance: number, giftBalance: number, creditLimit: number, frozenAmount: number, availableBalance: number, status: string, insufficientSince: string | null, ledgerCount: number, createdAt: string, updatedAt: string };

export type AdminBillingInvoiceFieldsFragment = { id: string, accountId: string, seq: number, type: BillingLedgerType, category: BillingCategory, amount: number, balanceAfter: number, refType: string | null, refId: string | null, description: string, receiptId: string | null, createdAt: string, items: Array<{ productId: string, quantity: number, unitPrice: number, amount: number, meteringRef: string | null, segment: string | null }> };

export type AdminBillingReceiptFieldsFragment = { id: string, receiptNo: string, invoiceId: string, accountId: string, amount: number, balanceAfter: number, issuedAt: string };

export type AdminBillingAccountsQueryVariables = Exact<{
  keyword?: string | null | undefined;
  ownerType?: BillingOwnerType | null | undefined;
  page?: number | null | undefined;
  pageSize?: number | null | undefined;
}>;


export type AdminBillingAccountsQuery = { adminBillingAccounts: Array<{ id: string, ownerType: BillingOwnerType, ownerId: string, ownerName: string, cashBalance: number, giftBalance: number, creditLimit: number, frozenAmount: number, availableBalance: number, status: string, insufficientSince: string | null, ledgerCount: number, createdAt: string, updatedAt: string }> };

export type AdminBillingAccountQueryVariables = Exact<{
  id: string | number;
}>;


export type AdminBillingAccountQuery = { adminBillingAccount: { id: string, ownerType: BillingOwnerType, ownerId: string, ownerName: string, cashBalance: number, giftBalance: number, creditLimit: number, frozenAmount: number, availableBalance: number, status: string, insufficientSince: string | null, ledgerCount: number, createdAt: string, updatedAt: string } };

export type AdminBillingInvoicesQueryVariables = Exact<{
  accountId: string | number;
  from?: string | null | undefined;
  to?: string | null | undefined;
  type?: BillingLedgerType | null | undefined;
  category?: BillingCategory | null | undefined;
  page?: number | null | undefined;
  pageSize?: number | null | undefined;
}>;


export type AdminBillingInvoicesQuery = { adminBillingInvoices: Array<{ id: string, accountId: string, seq: number, type: BillingLedgerType, category: BillingCategory, amount: number, balanceAfter: number, refType: string | null, refId: string | null, description: string, receiptId: string | null, createdAt: string, items: Array<{ productId: string, quantity: number, unitPrice: number, amount: number, meteringRef: string | null, segment: string | null }> }> };

export type AdminBillingReceiptsQueryVariables = Exact<{
  accountId: string | number;
  page?: number | null | undefined;
  pageSize?: number | null | undefined;
}>;


export type AdminBillingReceiptsQuery = { adminBillingReceipts: Array<{ id: string, receiptNo: string, invoiceId: string, accountId: string, amount: number, balanceAfter: number, issuedAt: string }> };

export type AdminBillingReceiptQueryVariables = Exact<{
  invoiceId: string | number;
}>;


export type AdminBillingReceiptQuery = { adminBillingReceipt: { id: string, receiptNo: string, invoiceId: string, accountId: string, amount: number, balanceAfter: number, issuedAt: string } | null };

export type AdminBillingRollupsQueryVariables = Exact<{
  accountId: string | number;
  granularity: BillingRollupGranularity;
  from: string;
  to: string;
}>;


export type AdminBillingRollupsQuery = { adminBillingRollups: Array<{ bucketStart: string, chargeTotal: number, rechargeTotal: number, chargeCount: number }> };

export type AdminBillingReservationsQueryVariables = Exact<{
  accountId?: string | number | null | undefined;
  status?: ReservationStatus | null | undefined;
}>;


export type AdminBillingReservationsQuery = { adminBillingReservations: Array<{ id: string, accountId: string, resourceId: string, status: ReservationStatus, reservedTotal: number, settledTotal: number, releasedTotal: number, startedAt: string, lastSettleAt: string | null }> };

export type AdminReconciliationReportsQueryVariables = Exact<{
  line?: string | null | undefined;
}>;


export type AdminReconciliationReportsQuery = { adminReconciliationReports: Array<{ line: string, ranAt: string, checkedCount: number, errorCount: number, errors: Array<unknown> }> };

export type AdminBillingApiKeysQueryVariables = Exact<{ [key: string]: never; }>;


export type AdminBillingApiKeysQuery = { adminBillingApiKeys: Array<{ id: string, name: string, keyPrefix: string, status: string, lastUsedAt: string | null, createdAt: string }> };

export type AdminBillingApiCallsQueryVariables = Exact<{
  accountId: string | number;
  status?: string | null | undefined;
  page?: number | null | undefined;
  pageSize?: number | null | undefined;
}>;


export type AdminBillingApiCallsQuery = { adminBillingApiCalls: Array<{ id: string, requestId: string, modelId: string, modelName: string, inputTokens: number, cachedInputTokens: number, outputTokens: number, cost: number, status: string, estimated: boolean, invoiceSeq: number | null, startedAt: string, finishedAt: string | null }> };

export type AdminTenantsQueryVariables = Exact<{
  keyword?: string | null | undefined;
  page?: number | null | undefined;
  pageSize?: number | null | undefined;
}>;


export type AdminTenantsQuery = { adminTenants: Array<{ id: string, name: string, type: TenantType, memberCount: number, balance: number | null, createdAt: string }> };

export type AdminTenantQueryVariables = Exact<{
  id: string | number;
}>;


export type AdminTenantQuery = { adminTenant: { id: string, name: string, type: TenantType, createdAt: string, users: Array<{ id: string, name: string, username: string, role: TenantRole, createdAt: string }>, workspaces: Array<{ id: string, name: string, type: WorkspaceType, memberCount: number, createdAt: string }> } | null };

export type AdminCloudSpecsQueryVariables = Exact<{
  keyword?: string | null | undefined;
  page?: number | null | undefined;
  pageSize?: number | null | undefined;
}>;


export type AdminCloudSpecsQuery = { adminCloudSpecs: Array<{ id: string, name: string, cpu: number, memoryGi: number, ephemeralStorageGi: number, unlimited: boolean, whitelistEnabled: boolean, allowedTenantIds: Array<string>, isPreset: boolean, presetKey: string | null, createdAt: string, updatedAt: string }> };

export type AdminExchangeLoginTicketMutationVariables = Exact<{
  ticket: string;
}>;


export type AdminExchangeLoginTicketMutation = { adminExchangeLoginTicket: { token: string, admin: { id: string, username: string, mustChangePassword: boolean } } };
