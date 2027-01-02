// 手写 GraphQL 类型（无 codegen），与 contracts/admin-*.graphql 人工对齐。

export type ConfigScope = 'user' | 'global';

// ---------- 认证（contracts/admin-auth.graphql） ----------

export interface AdminUserData {
  id: string;
  username: string;
  mustChangePassword: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface AdminAuthPayloadData {
  token: string;
  admin: AdminUserData;
}

export interface GetAdminMeQuery {
  adminMe: AdminUserData | null;
}

export interface AdminLoginMutation {
  adminLogin: AdminAuthPayloadData;
}

export interface ChangeAdminPasswordMutation {
  changeAdminPassword: AdminAuthPayloadData;
}

// ---------- 全局供应商/模型（contracts/admin-llm.graphql） ----------

export interface AdminProviderModelData {
  id: string;
  providerId: string;
  name: string;
  isCustom: boolean;
  isEnabled: boolean;
  sortOrder: number;
  scope: ConfigScope;
}

export interface AdminProviderData {
  id: string;
  name: string;
  type: string;
  endpoint: string;
  credentialType: string;
  credentialValue: string;
  isEnabled: boolean;
  scope: ConfigScope;
  models: AdminProviderModelData[];
  createdAt: string;
  updatedAt: string;
}

export interface AdminModelProviderData {
  id: string;
  name: string;
  type: string;
  isEnabled: boolean;
  scope: ConfigScope;
}

export interface AdminModelData {
  id: string;
  providerId: string;
  provider?: AdminModelProviderData;
  name: string;
  isCustom: boolean;
  isEnabled: boolean;
  sortOrder: number;
  scope: ConfigScope;
  pricing?: ModelPricingData | null;
  /** 最长上下文大小（token）；null/未设置表示未配置 */
  contextLength?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ModelPricingData {
  inputPerMillion: number;
  cachedInputPerMillion: number;
  outputPerMillion: number;
  isBillable: boolean;
}

export interface ProviderInputData {
  name: string;
  type: string;
  endpoint: string;
  credentialType: string;
  credentialValue: string;
}

export interface GetAdminProvidersQuery {
  adminProviders: AdminProviderData[];
}

export interface GetAdminModelsQuery {
  adminModels: AdminModelData[];
}

export interface GetAdminModelsByProviderQuery {
  adminModelsByProvider: AdminModelData[];
}

/** 上游模型清单条目（导入弹窗数据源） */
export interface ProviderModelOptionData {
  name: string;
  isImported: boolean;
  isDuplicate: boolean;
}

export interface ListGlobalProviderModelsQuery {
  listGlobalProviderModels: ProviderModelOptionData[];
}

export interface ImportGlobalModelsMutation {
  importGlobalModels: AdminProviderModelData[];
}

/** 历史重名整理台账（迁移 005 写入，只读） */
export interface ModelRenameRecordData {
  id: string;
  modelId: string;
  providerId: string;
  providerName: string;
  oldName: string;
  newName: string;
  batchId: string;
  renamedAt: string;
}

export interface ModelRenameRecordsQuery {
  modelRenameRecords: ModelRenameRecordData[];
}

export interface BatchPayloadData {
  successCount: number;
}

export interface BatchEnableGlobalProvidersMutation {
  batchEnableGlobalProviders: BatchPayloadData;
}

export interface BatchDisableGlobalProvidersMutation {
  batchDisableGlobalProviders: BatchPayloadData;
}

export interface BatchDeleteGlobalProvidersMutation {
  batchDeleteGlobalProviders: BatchPayloadData;
}

// ---------- 基础镜像（contracts/admin-base-image.graphql） ----------

export interface BaseImageData {
  id: string;
  name: string;
  description: string | null;
  dockerfile: string;
  createdAt: string;
  updatedAt: string;
}

export interface BaseImageInputData {
  name: string;
  description: string | null;
  dockerfile: string;
}

export interface GetBaseImagesQuery {
  baseImages: BaseImageData[];
}

export interface GetBaseImageQuery {
  baseImage: BaseImageData | null;
}

// ---------- 工作负载（contracts/admin-cloud-workload.graphql） ----------

/** 参数字段类型（契约 CloudWorkloadParamType）。 */
export type CloudWorkloadParamType = 'SELECT' | 'MULTI_SELECT' | 'TEXT' | 'BOOLEAN';

/** 工作负载分类（契约 CloudWorkloadKind）：standard = 运行环境/工具，harness = 云容器 */
export type CloudWorkloadKind = 'STANDARD' | 'HARNESS' | 'CONTAINER';

/** 工作负载可见性（契约 CloudWorkloadVisibility）：PUBLIC 默认；HIDDEN 仅名单内租户可见。 */
export type CloudWorkloadVisibility = 'PUBLIC' | 'HIDDEN';

/** Harness 运行形态（契约 HarnessProtocolMode）：结构化 ACP 会话 / 通用终端 CLI 托管。 */
export type HarnessProtocolModeValue = 'ACP' | 'PTY_CLI';

/**
 * 参数值/默认值（JSON scalar）：字符串（TEXT/SELECT）、字符串数组（MULTI_SELECT）或布尔（BOOLEAN）。
 * 服务端为唯一事实源，前端仅做预校验。
 */
export type CloudWorkloadParamValue = string | string[] | boolean;

/** 单个参数定义（契约 CloudWorkloadParamField）。 */
export interface CloudWorkloadParamFieldData {
  /** 参数标识，工作负载内唯一，脚本中以 WORKLOAD_PARAM_<KEY_UPPER> 引用 */
  key: string;
  label: string;
  type: CloudWorkloadParamType;
  /** SELECT/MULTI_SELECT 的可选项；其他类型为 [] */
  options: string[];
  /** 必填：string | string[] | boolean */
  defaultValue: CloudWorkloadParamValue;
}

/** 参数定义入参（契约 CloudWorkloadParamFieldInput）。 */
export interface CloudWorkloadParamFieldInputData {
  key: string;
  label: string;
  type: CloudWorkloadParamType;
  options?: string[] | null;
  defaultValue: CloudWorkloadParamValue;
}

export interface CloudWorkloadData {
  id: string;
  name: string;
  initScript: string | null;
  postScript: string | null;
  /** 参数定义；空数组表示无参数配置 */
  paramSchema: CloudWorkloadParamFieldData[];
  /** 依赖的工作负载，按配置顺序初始化；一期最多 5 个 */
  dependsOnWorkloadIds: string[];
  /** 是否为预制工作负载（仅展示用） */
  isPreset: boolean;
  /** 工作负载分类；历史数据缺省 STANDARD */
  workloadKind?: CloudWorkloadKind;
  /** 历史 harness 类型列（deprecated）；standard 为 null */
  harnessType?: string | null;
  /** Harness 标识（小写 slug，同时是 ACP server type）；standard/container 为 null */
  harnessKey?: string | null;
  /** 容器基础镜像标识（小写 slug）；仅 CONTAINER 有值 */
  containerKey?: string | null;
  /** 容器 OCI 镜像地址；仅 CONTAINER 有值 */
  containerImage?: string | null;
  /** 展示名称；缺省回退 name */
  displayName?: string;
  /** ACP 启动命令（仅 HARNESS） */
  acpCommand?: string | null;
  /** ACP 启动参数（仅 HARNESS） */
  acpArgs?: string[];
  /** 运行形态（HARNESS 缺省 ACP；STANDARD 恒 ACP） */
  protocolMode?: HarnessProtocolModeValue;
  /** 通用终端 CLI 启动命令模板（PTY_CLI 必填；ACP 恒 []） */
  ptyCliCommand?: string[];
  /** Hook 环境变量名覆盖（仅 PTY_CLI 可非空） */
  hookEnvName?: string | null;
  /** 可用性探测命令（仅 HARNESS；空 = 检测 ACP 命令可执行） */
  probeCommand?: string | null;
  /** 可见性（缺省 PUBLIC） */
  visibility?: CloudWorkloadVisibility;
  /** 可见租户名单（PUBLIC 时恒为 []; 上限 200） */
  visibleTenantIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CloudWorkloadInputData {
  name: string;
  initScript: string | null;
  postScript: string | null;
  paramSchema: CloudWorkloadParamFieldInputData[];
  dependsOnWorkloadIds: string[];
  /** 新建时可选；更新不提交（不可变） */
  workloadKind?: CloudWorkloadKind;
  /** 新建时可选；更新不提交（不可变） */
  harnessKey?: string;
  /** 新建时可选；更新不提交（不可变，仅 CONTAINER） */
  containerKey?: string;
  /** 容器 OCI 镜像地址（仅 CONTAINER） */
  containerImage?: string;
  displayName?: string | null;
  acpCommand?: string;
  acpArgs?: string[];
  protocolMode?: HarnessProtocolModeValue;
  ptyCliCommand?: string[];
  hookEnvName?: string | null;
  probeCommand?: string | null;
  /** 新建/编辑 Harness 时可维护压缩指令；留空不提交 */
  compactCommand?: string;
  visibility?: CloudWorkloadVisibility;
  visibleTenantIds?: string[];
}

/** 启动容器运行时实例时对单个工作负载的选择与参数值（契约 CloudWorkloadSelectionInput）。 */
export interface CloudWorkloadSelectionData {
  workloadId: string;
  /** 缺省/缺字段 = 使用该字段默认值 */
  params?: Record<string, CloudWorkloadParamValue>;
  /**
   * 本次启动是否将该项标记为「必须」（缺省非必须，仅 true 生效且仅作用于初始化阶段）：
   * 其初始化失败/超时会中断剩余初始化并强制注销容器。前端只做展示与提交，不做本地硬失败预判。
   */
  required?: boolean;
}

/**
 * 容器挂载工作负载的精简形态：`ADMIN_CLOUD_CONTAINERS` 只查询 `{ id name }`
 * （`CloudContainer.workloads` 仅用于展示名称），据此收窄类型避免类型撒谎。
 */
export type CloudContainerWorkloadData = Pick<CloudWorkloadData, 'id' | 'name'>;

export type CloudWorkloadLogPhase = 'INIT' | 'POST';

export type CloudWorkloadLogStatus = 'PENDING' | 'RUNNING' | 'SUCCESS' | 'FAILED' | 'TIMEOUT';

export interface CloudWorkloadLogData {
  id: string;
  containerId: string;
  workloadId: string;
  /** 名称快照：工作负载被编辑/删除后记录仍可读 */
  workloadName: string;
  phase: CloudWorkloadLogPhase;
  status: CloudWorkloadLogStatus;
  /** 当时实际执行的脚本内容快照（留档） */
  script: string;
  /** 本次执行实际使用的参数值快照（已归一，含默认值）；历史记录缺省为 {} */
  params: Record<string, unknown>;
  /** 本次启动该项是否为「必须」（快照）；历史记录缺省 false */
  required: boolean;
  exitCode: number | null;
  log: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface GetAdminCloudWorkloadsQuery {
  adminCloudWorkloads: CloudWorkloadData[];
}

export interface GetAdminCloudContainerWorkloadLogsQuery {
  adminCloudContainerWorkloadLogs: CloudWorkloadLogData[];
}

export interface AdminCreateCloudWorkloadMutation {
  adminCreateCloudWorkload: CloudWorkloadData;
}

export interface AdminUpdateCloudWorkloadMutation {
  adminUpdateCloudWorkload: CloudWorkloadData;
}

export interface AdminDeleteCloudWorkloadMutation {
  adminDeleteCloudWorkload: boolean;
}

// ---------- 容器运行时实例（contracts/admin-cloud-container.graphql） ----------

export type CloudContainerStatus =
  | 'CREATING'
  | 'CONNECTING'
  | 'INITIALIZING'
  | 'ONLINE'
  | 'DESTROYING'
  | 'EXITED'
  | 'FAILED';

export type CloudContainerPurpose = 'IDLE' | 'HARNESS' | 'ADMIN_TASK' | 'WORKFLOW' | 'SESSION';

export interface CloudContainerData {
  id: string;
  name: string;
  status: CloudContainerStatus;
  purpose: CloudContainerPurpose;
  refId: string | null;
  createdAt: string;
  connectedAt: string | null;
  exitedAt: string | null;
  exitReason: string | null;
  /** 容器启动时挂载的工作负载（仅 id/name），按选择顺序返回；已删除项会被省略 */
  workloads: CloudContainerWorkloadData[];
  /** 初始化中当前执行的工作负载名称；非初始化中为 null */
  currentWorkloadName: string | null;
  /** 容器基础镜像标识（如 ubuntu-container）；历史数据可空 */
  containerKey?: string | null;
  /** 容器实际使用的镜像地址；历史数据可空 */
  image?: string | null;
}

export interface CloudContainerControlPlaneData {
  online: boolean;
  message: string | null;
}

export interface GetAdminCloudContainersQuery {
  adminCloudContainers: CloudContainerData[];
  adminCloudContainerControlPlane: CloudContainerControlPlaneData;
}

export interface AdminStartCloudContainerMutationVariables {
  purpose: CloudContainerPurpose;
  workloadIds?: string[] | null;
  workloads?: CloudWorkloadSelectionData[] | null;
  containerKey?: string | null;
}

export interface AdminStartCloudContainerMutation {
  adminStartCloudContainer: CloudContainerData;
}

export interface AdminDestroyCloudContainerMutation {
  adminDestroyCloudContainer: boolean;
}

// ---------- 费用中心（contracts/admin-billing.graphql） ----------

export type BillingOwnerType = 'front_user' | 'admin_user' | 'tenant';
export type BillingLedgerType = 'charge' | 'recharge' | 'adjust';
export type BillingCategory = 'container' | 'model' | 'manual' | 'storage';
export type BillingRollupGranularity = 'minute' | 'hour' | 'day';
export type ReservationStatus = 'PENDING' | 'ACTIVE' | 'SETTLING' | 'SETTLED' | 'RELEASE_PENDING';

export interface BillingAccountData {
  id: string;
  ownerType: BillingOwnerType;
  ownerId: string;
  ownerName: string;
  cashBalance: number;
  giftBalance: number;
  creditLimit: number;
  frozenAmount: number;
  availableBalance: number;
  status: string;
  insufficientSince: string | null;
  ledgerCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface InvoiceItemData {
  productId: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  meteringRef: string | null;
  segment?: string | null;
}

export interface BillingInvoiceData {
  id: string;
  accountId: string;
  seq: number;
  type: BillingLedgerType;
  category: BillingCategory;
  amount: number;
  balanceAfter: number;
  refType: string | null;
  refId: string | null;
  description: string;
  items: InvoiceItemData[];
  receiptId: string | null;
  createdAt: string;
}

export interface BillingReceiptData {
  id: string;
  receiptNo: string;
  invoiceId: string;
  accountId: string;
  amount: number;
  balanceAfter: number;
  issuedAt: string;
}

export interface BillingRollupData {
  bucketStart: string;
  chargeTotal: number;
  rechargeTotal: number;
  chargeCount: number;
}

export interface BillingReservationData {
  id: string;
  accountId: string;
  resourceId: string;
  status: ReservationStatus;
  reservedTotal: number;
  settledTotal: number;
  releasedTotal: number;
  startedAt: string;
  lastSettleAt: string | null;
}

export interface BillingApiKeyData {
  id: string;
  name: string;
  keyPrefix: string;
  status: string;
  lastUsedAt: string | null;
  createdAt: string;
}

export interface BillingApiKeyPayloadData {
  apiKey: BillingApiKeyData;
  secret: string;
}

export interface ReconciliationReportData {
  line: string;
  ranAt: string;
  checkedCount: number;
  errorCount: number;
  errors: Array<Record<string, unknown>>;
}

export interface GetAdminBillingAccountsQuery {
  adminBillingAccounts: BillingAccountData[];
}

export interface GetAdminBillingAccountQuery {
  adminBillingAccount: BillingAccountData;
}

export interface GetAdminBillingInvoicesQuery {
  adminBillingInvoices: BillingInvoiceData[];
}

export interface GetAdminBillingReceiptsQuery {
  adminBillingReceipts: BillingReceiptData[];
}

export interface GetAdminBillingReceiptQuery {
  adminBillingReceipt: BillingReceiptData | null;
}

export interface GetAdminBillingRollupsQuery {
  adminBillingRollups: BillingRollupData[];
}

export interface GetAdminBillingReservationsQuery {
  adminBillingReservations: BillingReservationData[];
}

export interface GetAdminReconciliationReportsQuery {
  adminReconciliationReports: ReconciliationReportData[];
}

export interface GetAdminBillingApiKeysQuery {
  adminBillingApiKeys: BillingApiKeyData[];
}

export interface BillingApiCallData {
  id: string;
  requestId: string;
  modelId: string;
  modelName: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  cost: number;
  status: string;
  estimated: boolean;
  invoiceSeq: number | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface GetAdminBillingApiCallsQuery {
  adminBillingApiCalls: BillingApiCallData[];
}

// ---------- 租户管理（contracts/admin-tenant.graphql） ----------

export type TenantType = 'personal' | 'team';

/** 租户内角色（契约 TenantRole）：管理员可管理租户全部资源/工作区/成员；开发仅读写所在普通工作区。 */
export type TenantRole = 'admin' | 'developer';

/** 租户工作区类型（契约 WorkspaceType）：global = 全局工作区（每租户恰一个），normal = 普通工作区。 */
export type WorkspaceType = 'global' | 'normal';

export interface AdminTenantData {
  id: string;
  name: string;
  type: TenantType;
  memberCount: number;
  balance: number | null;
  createdAt: string;
}

/** 后台只读工作区视图（contracts/admin-tenant.graphql AdminWorkspace）。 */
export interface AdminWorkspaceData {
  id: string;
  name: string;
  type: WorkspaceType;
  memberCount: number;
  createdAt: string;
}

export interface AdminTenantUserData {
  id: string;
  name: string;
  username: string;
  /** 租户内角色；personal 租户唯一成员恒 admin */
  role: TenantRole;
  createdAt: string;
}

export interface AdminTenantDetailData {
  id: string;
  name: string;
  type: TenantType;
  /** 经 tenantmembers 展开（含 role） */
  users: AdminTenantUserData[];
  /** 只读工作区列表 */
  workspaces: AdminWorkspaceData[];
  createdAt: string;
}

export interface GetAdminTenantsQuery {
  adminTenants: AdminTenantData[];
}

export interface GetAdminTenantQuery {
  adminTenant: AdminTenantDetailData | null;
}

export interface AdminCreateFrontUserMutation {
  adminCreateFrontUser: AdminTenantUserData;
}

export interface AdminCreateTeamTenantMutation {
  adminCreateTeamTenant: AdminTenantData;
}

export interface AdminAddTenantMemberMutation {
  adminAddTenantMember: AdminTenantUserData;
}

export interface AdminRemoveTenantMemberMutation {
  adminRemoveTenantMember: boolean;
}

// ---------- 云容器规格（contracts/admin-cloud-spec.graphql） ----------

/** 后台云容器规格视图（AdminCloudSpec）。 */
export interface AdminCloudSpecData {
  id: string;
  /** trim 后 1..64，全局唯一 */
  name: string;
  /** CPU 核数；不限制规格恒 0 */
  cpu: number;
  /** 内存 GiB；不限制规格恒 0 */
  memoryGi: number;
  /** 临时存储 GiB；不限制规格恒 0 */
  ephemeralStorageGi: number;
  /** 派生：三项全 0（不限制云容器） */
  unlimited: boolean;
  /** true 时仅 allowedTenantIds 内租户可见；空名单 = 无租户可见 */
  whitelistEnabled: boolean;
  /** 白名单租户 ID；whitelistEnabled=false 时恒为空 */
  allowedTenantIds: string[];
  isPreset: boolean;
  presetKey: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminCloudSpecInputData {
  name: string;
  cpu: number;
  memoryGi: number;
  ephemeralStorageGi: number;
  whitelistEnabled: boolean;
  allowedTenantIds: string[];
}

export interface GetAdminCloudSpecsQuery {
  adminCloudSpecs: AdminCloudSpecData[];
}

export interface AdminCreateCloudSpecMutation {
  adminCreateCloudSpec: AdminCloudSpecData;
}

export interface AdminUpdateCloudSpecMutation {
  adminUpdateCloudSpec: AdminCloudSpecData;
}

export interface AdminDeleteCloudSpecMutation {
  adminDeleteCloudSpec: boolean;
}
