import dotenv from 'dotenv';
import { logger } from '../observability/logger.js';

dotenv.config();

function toBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  return fallback;
}

/** 可选布尔兼容开关：非法值按安全缺省 false 并显式告警。 */
function toOptionalBooleanWithWarn(name: string, value: string | undefined, fallback = false): boolean {
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') return true;
  if (normalized === 'false' || normalized === '0') return false;
  logger.warn({ envVar: name, invalidValue: value }, 'invalid boolean env value, falling back to default');
  return fallback;
}

function toPositiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const trimmed = value.trim();
  if (trimmed === '') return fallback;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * 严格正整数解析（新增配置项）：缺省/空白取默认；显式非法（非数字/<=0/小数）fail-fast。
 */
function toPositiveIntStrict(value: string | undefined, envName: string, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${envName}: expected a positive integer, got "${value}"`);
  }
  return parsed;
}

/** 严格整数解析（允许 <=0 关闭语义；非数字/小数显式值 fail-fast）。 */
function toIntegerStrict(value: string | undefined, envName: string, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw new Error(`Invalid ${envName}: expected an integer, got "${value}"`);
  }
  return parsed;
}

/**
 * 非负整数解析（允许 `0`）：用于「0 = 关闭周期刷新」类开关（计划 D12）。
 * 非法值返回 fallback，并由调用方按需 WARN（此处保持纯函数、零日志）。
 */
function toNonNegativeInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

const NODE_ENV = process.env.NODE_ENV || 'development';

/** 平台 API 基址：仅非生产允许运维 env 覆盖，生产强制官方地址（不接受用户可控 URL）。 */
function resolvePlatformBaseUrl(envValue: string | undefined, officialUrl: string): string {
  const official = officialUrl.replace(/\/+$/, '');
  if (NODE_ENV === 'production') return official;
  const override = (envValue ?? '').trim();
  return override ? override.replace(/\/+$/, '') : official;
}

export const config = {
  port: parseInt(process.env.PORT || '4000', 10),
  mongodbUri: process.env.MONGODB_URI || process.env.MONGODB_CONNECTION_STRING || 'mongodb://localhost:27017/agent-gear',
  redisUri: process.env.REDIS_URI || process.env.REDIS_CONNECTION_STRING || 'redis://localhost:6379',
  nodeEnv: process.env.NODE_ENV || 'development',
  jwtSecret: process.env.JWT_SECRET || 'dev-secret-change-in-production',
  mcpEndpointJwtSecret: process.env.MCP_ENDPOINT_JWT_SECRET || 'default-dev-secret-key-for-testing',
  mcpEndpointTokenTtl: parseInt(process.env.MCP_ENDPOINT_TOKEN_TTL || '86400', 10),
  credentialEncryptionKey: process.env.CREDENTIAL_ENCRYPTION_KEY || '0000000000000000000000000000000000000000000000000000000000000000',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  gatewayMaxPerController: parseInt(process.env.GATEWAY_MAX_PER_CONTROLLER || '5', 10),
  githubAppId: process.env.GITHUB_APP_ID || '',
  githubAppUrl: process.env.GITHUB_APP_URL || '',
  githubAppPrivateKey: process.env.GITHUB_APP_PRIVATE_KEY || '',
  githubSetupUrl: process.env.GITHUB_SETUP_URL || 'http://localhost:4000/api/github/setup',
  githubTokenEncryptionKey: process.env.GITHUB_TOKEN_ENCRYPTION_KEY || '0000000000000000000000000000000000000000000000000000000000000000',
  // GitHub API base（测试指向本地 mock；默认官方 API）
  githubApiBaseUrl: process.env.GITHUB_API_BASE || 'https://api.github.com',
  // Web Push VAPID（缺省空串 → 推送能力降级：PushStatus.vapidPublicKey=null，前端禁用开关）
  vapidPublicKey: process.env.VAPID_PUBLIC_KEY || '',
  vapidPrivateKey: process.env.VAPID_PRIVATE_KEY || '',
  vapidSubject: process.env.VAPID_SUBJECT || 'mailto:notifications@localhost',
  // Webhook SSRF 精确 host:port 放行白名单（仅非生产生效；本地/CI fake 接收方 18080/18081）
  webhookSsrfAllowlist: process.env.WEBHOOK_SSRF_ALLOWLIST || '',
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  // agent-api 对外基地址：拼 OAuth redirect_uri 的唯一事实源（`{PUBLIC_BASE_URL}/api/auth/oauth/callback`）。
  // 缺省 dev 回退 `http://localhost:10001`（与 AppHost dev 端口一致）。
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || 'http://localhost:10001').replace(/\/+$/, ''),
  // 后台前端地址（后台 OAuth 登录/绑定 302 目标）
  adminFrontendUrl: (process.env.ADMIN_FRONTEND_URL || 'http://localhost:5174').replace(/\/+$/, ''),
  // GitHub OAuth 三端点（测试可覆盖指向 fake；缺省官方地址）
  githubOauthAuthorizeUrl:
    process.env.GITHUB_OAUTH_AUTHORIZE_URL || 'https://github.com/login/oauth/authorize',
  githubOauthTokenUrl:
    process.env.GITHUB_OAUTH_TOKEN_URL || 'https://github.com/login/oauth/access_token',
  githubOauthApiBase: (process.env.GITHUB_OAUTH_API_BASE || 'https://api.github.com').replace(/\/+$/, ''),
  // 费用中心：agent-api 不直写计费库，经 admin-api `/internal/billing/*` 转发（缺失时不 fail-fast）
  adminApiUrl: process.env.ADMIN_API_URL || '',
  internalApiToken: process.env.INTERNAL_API_TOKEN || '',
  // 前台云容器（harness）：默认关闭，由发布参数/灰度打开
  harnessEnabled: toBool(process.env.HARNESS_ENABLED, false),
  // 兼容窗口临时开关：true 时 workgroupmembers.worktreeMode 新写入 canonical WORKING_DIRECTORY，
  // false（默认）写旧值 WORKSPACE 以兼容滚动期旧实例；同时门控迁移 047。
  workgroupMemberWorktreeModeWriteCanonical: toOptionalBooleanWithWarn(
    'WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL',
    process.env.WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL,
    false,
  ),
  // 云存储能力开关：默认开启；关闭时隐藏入口并拦截创建/挂载（存量仍可只读展示）
  cloudStorageEnabled: toBool(process.env.CLOUD_STORAGE_ENABLED, true),
  // ARCHIVING 对账周期（回调最终丢失兜底），默认 5 分钟
  cloudStorageReconcileMs: toPositiveInt(process.env.CLOUD_STORAGE_RECONCILE_MS, 300_000),
  harnessContainerTtlSeconds: toPositiveInt(process.env.HARNESS_CONTAINER_TTL_SECONDS, 86400),
  // cloud-controller 内部 API
  cloudControllerUrl: process.env.CLOUD_CONTROLLER_URL || '',
  // 云容器销毁请求独立长超时（默认 180s，覆盖 post/停机/删 Job 重试；非法/缺省回落 180000）
  cloudControllerDestroyTimeoutMs: toPositiveInt(
    process.env.CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS,
    180_000,
  ),
  // 容器内标准连接地址与模型网关地址（随创建请求下发，不落库）
  // PUBLIC：浏览器可达地址（如 PTY endpoint 下发）；INTERNAL：云容器/容器内可达地址，
  // 未配置时回退 PUBLIC（单地址部署保持既有行为）。
  controllerApiPublicEndpoint: process.env.CONTROLLER_API_PUBLIC_WS_ENDPOINT || '',
  controllerApiInternalEndpoint:
    process.env.CONTROLLER_API_INTERNAL_WS_ENDPOINT ||
    process.env.CONTROLLER_API_PUBLIC_WS_ENDPOINT ||
    '',
  cloudHostModelBaseUrl: process.env.CLOUD_HOST_MODEL_BASE_URL || '',
  // 跨 Harness 会话接力增量摘要生成模型（可选；空则回退源会话 currentModelId → availableModels[0]）
  handoffSummaryModel: process.env.HANDOFF_SUMMARY_MODEL || '',
  // 平台级 providers/* 灰度与一键止损开关（缺省关闭：全部会话走文件同步）
  providersSyncEnabled: toBool(process.env.ACP_PROVIDERS_SYNC_ENABLED, false),
  cloudHostDefaultWorkspace: process.env.CLOUD_HOST_DEFAULT_WORKSPACE || '/home/worker/workspace',
  // agent-gear 最新版本（云容器设置页版本展示 / 立即升级）：
  // - registry 元数据来源（包级 URL，读取 dist-tags.latest；内网部署可指向 Nexus 代理）
  // - 刷新周期（ms；0 = 关闭定时刷新，查询路径仍可 single-flight 触发单次抓取）
  // - 透出给前端的自动升级检查周期（分钟，须与 worker ZAG_AGENT_GEAR_AUTO_UPDATE_INTERVAL_MS 一致）
  agentGearRegistryUrl: (
    process.env.AGENT_GEAR_REGISTRY_URL || 'https://registry.npmjs.org/agent-gear'
  ).replace(/\/+$/, ''),
  agentGearVersionRefreshIntervalMs: toNonNegativeInt(
    process.env.AGENT_GEAR_VERSION_REFRESH_INTERVAL_MS,
    600_000,
  ),
  agentGearAutoUpdateIntervalMinutes: toPositiveInt(
    process.env.AGENT_GEAR_AUTO_UPDATE_INTERVAL_MINUTES,
    10,
  ),
  // Review 过期单后台兜底扫描：周期（ms；0 = 仅启动扫一次，非法回退 60s）与单轮批量
  sessionReviewSweepIntervalMs: toNonNegativeInt(
    process.env.SESSION_REVIEW_SWEEP_INTERVAL_MS,
    60_000,
  ),
  sessionReviewSweepBatchSize: toPositiveInt(process.env.SESSION_REVIEW_SWEEP_BATCH_SIZE, 200),
  // 云容器操作单步超时（等待工作负载执行完成，默认 10 分钟）
  cloudHostSetupStepTimeoutMs: toPositiveInt(
    process.env.CLOUD_HOST_SETUP_STEP_TIMEOUT_MS,
    600_000,
  ),
  // 操作 RUNNING 超过该时长视为中断（查询时标记 FAILED，默认 30 分钟）
  cloudHostSetupStaleMs: toPositiveInt(process.env.CLOUD_HOST_SETUP_STALE_MS, 1_800_000),
  // 原生 TUI 双轨（Issue #893）接管/PTY_CLI 可调参数（全部有安全默认值）
  takeoverCleanupTimeoutMs: toPositiveIntStrict(
    process.env.TAKEOVER_CLEANUP_TIMEOUT_MS,
    'TAKEOVER_CLEANUP_TIMEOUT_MS',
    8000,
  ),
  takeoverLeaseTtlSeconds: toPositiveIntStrict(
    process.env.TAKEOVER_LEASE_TTL_SECONDS,
    'TAKEOVER_LEASE_TTL_SECONDS',
    1800,
  ),
  takeoverSweepIntervalMs: toPositiveIntStrict(
    process.env.TAKEOVER_SWEEP_INTERVAL_MS,
    'TAKEOVER_SWEEP_INTERVAL_MS',
    30000,
  ),
  takeoverSweepBatchSize: toPositiveIntStrict(
    process.env.TAKEOVER_SWEEP_BATCH_SIZE,
    'TAKEOVER_SWEEP_BATCH_SIZE',
    100,
  ),
  takeoverPendingStartedTimeoutMs: toPositiveIntStrict(
    process.env.TAKEOVER_PENDING_STARTED_TIMEOUT_MS,
    'TAKEOVER_PENDING_STARTED_TIMEOUT_MS',
    120000,
  ),
  takeoverLeaseRenewThrottleMs: toPositiveIntStrict(
    process.env.TAKEOVER_LEASE_RENEW_THROTTLE_MS,
    'TAKEOVER_LEASE_RENEW_THROTTLE_MS',
    60000,
  ),
  harnessSpecsSyncTimeoutMs: toPositiveIntStrict(
    process.env.HARNESS_SPECS_SYNC_TIMEOUT_MS,
    'HARNESS_SPECS_SYNC_TIMEOUT_MS',
    60000,
  ),
  // Issues 联动：首个人类节点自动完成等待上限（默认 24 小时）
  issuesTriggerHumanNodeTimeoutMs: toPositiveInt(
    process.env.ISSUES_TRIGGER_HUMAN_NODE_TIMEOUT_MS,
    86_400_000,
  ),
  // 事件回调鉴权（两者都未配置时回调端点一律 401，默认拒绝）
  eventCallbackToken: process.env.EVENT_CALLBACK_TOKEN || '',
  githubWebhookSecret: process.env.GITHUB_WEBHOOK_SECRET || '',
  // 平台控制面 MCP（PAT）per-PAT 每分钟请求上限；非法/缺省回落 60
  controlPlaneMcpRateLimitPerMin: toPositiveInt(
    process.env.CONTROL_PLANE_MCP_RATE_LIMIT_PER_MIN,
    60,
  ),
  // 中间态云容器定期对账（<=0 关闭；周期 60s，陈旧阈值 120s，批次 50）
  cloudHostReconcileIntervalMs: toIntegerStrict(
    process.env.CLOUD_HOST_RECONCILE_INTERVAL_MS,
    'CLOUD_HOST_RECONCILE_INTERVAL_MS',
    60_000,
  ),
  cloudHostReconcileAfterMs: toPositiveIntStrict(
    process.env.CLOUD_HOST_RECONCILE_AFTER_MS,
    'CLOUD_HOST_RECONCILE_AFTER_MS',
    120_000,
  ),
  cloudHostReconcileBatchSize: toPositiveIntStrict(
    process.env.CLOUD_HOST_RECONCILE_BATCH_SIZE,
    'CLOUD_HOST_RECONCILE_BATCH_SIZE',
    50,
  ),
  // 分布式锁与模型刷新跨副本 single-flight
  distributedLockTtlMs: toPositiveIntStrict(
    process.env.DISTRIBUTED_LOCK_TTL_MS,
    'DISTRIBUTED_LOCK_TTL_MS',
    30_000,
  ),
  distributedLockRenewIntervalMs: toPositiveIntStrict(
    process.env.DISTRIBUTED_LOCK_RENEW_INTERVAL_MS,
    'DISTRIBUTED_LOCK_RENEW_INTERVAL_MS',
    10_000,
  ),
  distributedLockWaitMs: toPositiveIntStrict(
    process.env.DISTRIBUTED_LOCK_WAIT_MS,
    'DISTRIBUTED_LOCK_WAIT_MS',
    30_000,
  ),
  distributedLockCallbackWaitMs: toPositiveIntStrict(
    process.env.DISTRIBUTED_LOCK_CALLBACK_WAIT_MS,
    'DISTRIBUTED_LOCK_CALLBACK_WAIT_MS',
    4_000,
  ),
  modelRefreshPendingTtlMs: toPositiveIntStrict(
    process.env.MODEL_REFRESH_PENDING_TTL_MS,
    'MODEL_REFRESH_PENDING_TTL_MS',
    300_000,
  ),
  // 工作流并发出队预约租约与周期对账（Issue #882；严格正整数，非法 fail-fast）
  workflowDequeueClaimLeaseMs: toPositiveIntStrict(
    process.env.WORKFLOW_DEQUEUE_CLAIM_LEASE_MS,
    'WORKFLOW_DEQUEUE_CLAIM_LEASE_MS',
    120_000,
  ),
  workflowConcurrencyReconcileIntervalMs: toPositiveIntStrict(
    process.env.WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS,
    'WORKFLOW_CONCURRENCY_RECONCILE_INTERVAL_MS',
    10_000,
  ),
  // 工作流压缩流程时间参数（Issue #946；严格正整数，缺省/空白取默认，非法 fail-fast）
  workflowCompactIdleFallbackMs: toPositiveIntStrict(
    process.env.WORKFLOW_COMPACT_IDLE_FALLBACK_MS,
    'WORKFLOW_COMPACT_IDLE_FALLBACK_MS',
    5_000,
  ),
  workflowCompactActivityWatchMs: toPositiveIntStrict(
    process.env.WORKFLOW_COMPACT_ACTIVITY_WATCH_MS,
    'WORKFLOW_COMPACT_ACTIVITY_WATCH_MS',
    20_000,
  ),
  workflowCompactFlowTtlMs: toPositiveIntStrict(
    process.env.WORKFLOW_COMPACT_FLOW_TTL_MS,
    'WORKFLOW_COMPACT_FLOW_TTL_MS',
    300_000,
  ),
  // 端口网关预览令牌与 WS/响应上限（Issue #891；严格正整数，非法 fail-fast）
  gatewayPreviewSecret: process.env.GATEWAY_PREVIEW_SECRET || '',
  gatewayPreviewTokenTtlSeconds: toPositiveIntStrict(
    process.env.GATEWAY_PREVIEW_TOKEN_TTL_SECONDS,
    'GATEWAY_PREVIEW_TOKEN_TTL_SECONDS',
    7_200,
  ),
  gatewayWsHandshakeTimeoutMs: toPositiveIntStrict(
    process.env.GATEWAY_WS_HANDSHAKE_TIMEOUT_MS,
    'GATEWAY_WS_HANDSHAKE_TIMEOUT_MS',
    5_000,
  ),
  gatewayWsIdleTimeoutMs: toPositiveIntStrict(
    process.env.GATEWAY_WS_IDLE_TIMEOUT_MS,
    'GATEWAY_WS_IDLE_TIMEOUT_MS',
    600_000,
  ),
  gatewayWsMaxPerController: toPositiveIntStrict(
    process.env.GATEWAY_WS_MAX_PER_CONTROLLER,
    'GATEWAY_WS_MAX_PER_CONTROLLER',
    16,
  ),
  gatewayMaxResponseBytes: toPositiveIntStrict(
    process.env.GATEWAY_MAX_RESPONSE_BYTES,
    'GATEWAY_MAX_RESPONSE_BYTES',
    20 * 1024 * 1024,
  ),
  // 定时自动化（Cron）调度：扫描周期（0=禁用）、停机宽限窗口、单轮批量与并发
  automationCronPollIntervalMs: toNonNegativeInt(
    process.env.AUTOMATION_CRON_POLL_INTERVAL_MS,
    30_000,
  ),
  automationCronMisfireGraceMs: toPositiveIntStrict(
    process.env.AUTOMATION_CRON_MISFIRE_GRACE_MS,
    'AUTOMATION_CRON_MISFIRE_GRACE_MS',
    120_000,
  ),
  automationCronBatchSize: toPositiveIntStrict(
    process.env.AUTOMATION_CRON_BATCH_SIZE,
    'AUTOMATION_CRON_BATCH_SIZE',
    50,
  ),
  automationCronConcurrency: toPositiveIntStrict(
    process.env.AUTOMATION_CRON_CONCURRENCY,
    'AUTOMATION_CRON_CONCURRENCY',
    5,
  ),
  // 常驻项目 Bot 休眠云电脑唤醒等待上限（Issue #889；严格正整数，默认 180s）
  botCloudHostWakeTimeoutMs: toPositiveIntStrict(
    process.env.BOT_CLOUD_HOST_WAKE_TIMEOUT_MS,
    'BOT_CLOUD_HOST_WAKE_TIMEOUT_MS',
    180_000,
  ),
  // IM 双向交互闭环（Issue #895）
  humanNodeNotificationWindowMs: toPositiveIntStrict(
    process.env.HUMAN_NODE_NOTIFICATION_WINDOW_MS,
    'HUMAN_NODE_NOTIFICATION_WINDOW_MS',
    86_400_000,
  ),
  imWechatContextTokenTtlSeconds: toPositiveIntStrict(
    process.env.IM_WECHAT_CONTEXT_TOKEN_TTL_SECONDS,
    'IM_WECHAT_CONTEXT_TOKEN_TTL_SECONDS',
    604_800,
  ),
  imWechatMaxActivePollers: toPositiveIntStrict(
    process.env.IM_WECHAT_MAX_ACTIVE_POLLERS,
    'IM_WECHAT_MAX_ACTIVE_POLLERS',
    100,
  ),
  imHttpTimeoutMs: toPositiveIntStrict(
    process.env.IM_HTTP_TIMEOUT_MS,
    'IM_HTTP_TIMEOUT_MS',
    10_000,
  ),
  imActionTokenSecret: process.env.IM_ACTION_TOKEN_SECRET || '',
  // 平台 API 基址（仅非生产/测试运维注入 fake；生产强制官方域名）
  imSlackApiBaseUrl: resolvePlatformBaseUrl(
    process.env.IM_SLACK_API_BASE_URL,
    'https://slack.com/api',
  ),
  imFeishuApiBaseUrl: resolvePlatformBaseUrl(
    process.env.IM_FEISHU_API_BASE_URL,
    'https://open.feishu.cn/open-apis',
  ),
  imQqApiBaseUrl: resolvePlatformBaseUrl(
    process.env.IM_QQ_API_BASE_URL,
    'https://api.sgroup.qq.com',
  ),
  imWechatApiBaseUrl: resolvePlatformBaseUrl(
    process.env.IM_WECHAT_API_BASE_URL,
    'https://ilinkai.weixin.qq.com',
  ),
  imWecomApiBaseUrl: resolvePlatformBaseUrl(
    process.env.IM_WECOM_API_BASE_URL,
    'https://qyapi.weixin.qq.com',
  ),
};
