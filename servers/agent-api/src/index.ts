import './observability/register.js';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { createYoga } from 'graphql-yoga';
import { GraphQLError } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import mongoose from 'mongoose';
import { config } from './config/index.js';
import { logger as rootLogger } from './observability/logger.js';
import { httpContext } from './observability/http-context.js';
import { typeDefs } from './graphql/schemas/index.js';
import { resolvers } from './graphql/resolvers/index.js';
import { createWorkflowInstanceLoaders } from './graphql/loaders/workflow-instance-loaders.js';
import { startWorkflowConcurrencyRuntime } from './services/workflow/workflow-concurrency-runtime.js';
import { createCloudHostLoaders } from './graphql/loaders/cloud-host-loaders.js';
import { authenticateUser, resolveWorkspaceAccess } from './middleware/auth.js';
import { compressionMiddleware } from './middleware/compression.js';
import { getRedisClient } from './middleware/redis.js';
import { sessionStreamRouter } from './routes/session-stream.js';
import { gatewayProxyRouter } from './routes/gateway-proxy.js';
import { handleGatewayWsUpgrade } from './routes/gateway-ws-proxy.js';
import { githubRouter } from './routes/github.js';
import { internalCloudHostRouter } from './routes/internal-cloud-host.js';
import { internalCloudStorageRouter } from './routes/internal-cloud-storage.js';
import { internalModelConfigRouter } from './routes/internal-model-config.js';
import { internalHarnessRegistryRouter } from './routes/internal-harness-registry.js';
import { eventCallbackRouter } from './routes/event-callback.js';
import { githubWebhookRouter } from './routes/github-webhook.js';
import { automationWebhookRouter } from './routes/automation-webhook.js';
import { authOauthRouter } from './routes/auth-oauth.js';
import { runMigrations, type Migration } from './migrations/runner.js';
import * as migration001 from './migrations/001-unify-content-format.js';
import * as migration002 from './migrations/002-rename-portforward-to-gateway.js';
import * as migration003 from './migrations/003-mcp-server-registry-fields.js';
import * as migration004 from './migrations/004-provider-scope-name-index.js';
import * as migration005 from './migrations/005-cloud-host-active-unique-index.js';
import * as migration006 from './migrations/006-todo-elicitation-request-id-index.js';
import * as migration007 from './migrations/007-workflow-pr-handler-index.js';
import * as migration008 from './migrations/008-workflow-pr-handler-lower-id.js';
import * as migration009 from './migrations/009-todo-harness-login.js';
import * as migration010 from './migrations/010-issues-linkage-indexes.js';
import * as migration011CloudHostActiveUniqueIndexDrop from './migrations/011-drop-cloud-host-active-unique-index.js';
import * as migration011UserCommitSettingsIndex from './migrations/011-user-commit-settings-index.js';
import * as migration012AccountUserTenant from './migrations/012-account-user-tenant.js';
import * as migration013TenantIdBackfill from './migrations/013-tenant-id-backfill.js';
import * as migration014TenantIdRebackfill from './migrations/014-tenant-id-rebackfill.js';
import * as migration015TeamWorkspaces from './migrations/015-team-workspaces.js';
import * as migration016GithubInstallationGithubUserId from './migrations/016-github-installation-github-user-id.js';
import * as migration017NormalizeStringWorkspaceId from './migrations/017-normalize-string-workspace-id.js';
import * as migration018DropLegacyUniqueIndexes from './migrations/018-drop-legacy-tenantless-unique-indexes.js';
import * as migration019CommitSettingsPerMember from './migrations/019-commit-settings-per-member.js';
import * as migration020CloudStorageIndexes from './migrations/020-cloud-storage-indexes.js';
import * as migration021WorkflowInterruptRetry from './migrations/021-workflow-interrupt-retry.js';
import * as migration022SessionArchiveIndexes from './migrations/022-session-archive-indexes.js';
import * as migration022CloudStorageFork from './migrations/022-cloud-storage-fork.js';
import * as migration023ValutFoundations from './migrations/023-valut-foundations.js';
import * as migration023SessionReviews from './migrations/023-session-reviews.js';
import * as migration024ResourceWorkspaceBackfill from './migrations/024-resource-workspace-backfill.js';
import * as migration025SessionInteractions from './migrations/025-session-interactions.js';
import * as migration026CustomTools from './migrations/026-custom-tools.js';
import * as migration026ExternalLogins from './migrations/026-external-logins.js';
import * as migration027OidcBindingOptimization from './migrations/027-oidc-binding-optimization.js';
import * as migration028KnowledgeBase from './migrations/028-knowledge-base.js';
import * as migration029GithubBindingPerRepo from './migrations/029-github-binding-per-repo.js';
import * as migration030WorkgroupIndexes from './migrations/030-workgroup-indexes.js';
import * as migration031IssuesLinkageWorkspaceLabelIndex from './migrations/031-issues-linkage-workspace-label-index.js';
import * as migration032IssueTriggerLinkageIndex from './migrations/032-issue-trigger-linkage-index.js';
import * as migration033WorkgroupWorktreeBackfill from './migrations/033-workgroup-worktree-backfill.js';
import * as migration034SessionReviewTenantBackfill from './migrations/034-session-review-tenant-backfill.js';
import * as migration035SessionQueuedPrompts from './migrations/035-session-queued-prompts.js';
import * as migration036SessionCheckpoints from './migrations/036-session-checkpoints.js';
import * as migration037PersonalAccessTokens from './migrations/037-personal-access-tokens.js';
import * as migration038SessionHandoff from './migrations/038-session-handoff.js';
import * as migration039NotificationCollections from './migrations/039-notification-collections.js';
import * as migration040AcpMessageUsageIndex from './migrations/040-acp-message-usage-index.js';
import * as migration041WorkflowInstancePageIndexes from './migrations/041-workflow-instance-page-indexes.js';
import * as migration042CloudHostHarnessKeysBackfill from './migrations/042-cloud-host-harness-keys-backfill.js';
import * as migration043WorkgroupWorktreeModes from './migrations/043-workgroup-worktree-modes.js';
import * as migration044SessionReviewStatusCreatedAtIndex from './migrations/044-session-review-status-created-at-index.js';
import * as migration045ResourceScopeIndexes from './migrations/045-resource-scope-indexes.js';
import * as migration049CloudHostCloudStorageQueryIndexes from './migrations/049-cloud-host-cloud-storage-query-indexes.js';
import * as migration050CloudHostSetupGithubRunningIndex from './migrations/050-cloud-host-setup-github-running-index.js';
import * as migration051WorkflowConcurrencyIndexes from './migrations/051-workflow-concurrency-indexes.js';
import * as migration052AutomationIndexes from './migrations/052-automation-indexes.js';
import * as migration052BotIndexes from './migrations/052-bot-indexes.js';
import * as migration053NativeTuiIndexes from './migrations/053-native-tui-dual-track-indexes.js';
import * as migration053ImIndexes from './migrations/053-im-indexes.js';
import * as migration053SessionInteractionInboxIndex from './migrations/053-session-interaction-inbox-index.js';
import { imCallbacksRouter } from './routes/im-callbacks.js';
import { imOauthRouter } from './routes/im-oauth.js';
import { startImRuntime, stopImRuntime } from './services/im/im-bootstrap.js';
import * as migration046WorkingDirectoryExpand from './migrations/046-working-directory-expand.js';
import * as migration047WorkingDirectoryMigrate from './migrations/047-working-directory-migrate.js';
import { selectStartupMigrations } from './migrations/startup-migrations.js';
import { internalUsersRouter } from './routes/internal-users.js';
import { internalTenantsRouter } from './routes/internal-tenants.js';
import { controlPlaneMcpRouter } from './routes/control-plane-mcp.js';
import { usePatNoStore } from './graphql/plugins/pat-no-store.js';
import { enterWithWorkspace, getRequestAuth, runWithRequestAuth } from './services/workspace-context.js';
import { scheduleTenantSelfCheck } from './services/tenant-self-check.js';
import { scheduleCloudStorageReconcile } from './services/cloud-storage-service.js';
import { startCloudHostReconciler } from './services/cloud-host-reconciler.js';
import { startAgentGearVersionRefresh } from './services/agent-gear-version.js';
import { startSessionReviewSweeper } from './services/session-review-sweeper.js';
import { ensureBotRuntimeWired } from './services/bot/bootstrap.js';
import { hostedRunner } from './services/bot/hosted-runner.js';
import { valutService } from './services/valut-service.js';
import { permissionSubscriberService } from './services/permission-subscriber.js';
import { elicitationSubscriberService } from './services/elicitation-subscriber.js';
import { harnessLoginSubscriberService } from './services/harness-login-subscriber.js';
import { sessionAuthSubscriberService } from './services/session-auth-subscriber.js';
import { mcpEndpointRevokeSubscriber } from './services/mcp-endpoint-subscriber.js';
import { checkpointSubscriber } from './services/checkpoint-subscriber.js';
import { mcpRelayConsumer } from './services/mcp-relay-consumer.js';
import { sessionLifecycleSubscriber } from './services/session-lifecycle-subscriber.js';
import { terminalTakeoverSubscriber } from './services/terminal-takeover-subscriber.js';
import { terminalTakeoverSweeper } from './services/terminal-takeover-sweeper.js';
import { harnessSpecsSyncService } from './services/harness-specs-sync.js';
import { notificationWorker } from './services/notification/worker.js';
import { sessionService } from './services/session.js';
import { sessionReviewService } from './services/session-review-service.js';
import { workflowOrchestrator } from './services/workflow/orchestrator.js';
import { registerWorkflowHumanPendingHooks } from './services/workflow/human-pending-notifier.js';
import { prHandlerRegistry } from './services/workflow/pr-handler-registry.js';
import { registerResourceScopeWorkflowHooks } from './services/resource-scope/workflow-hooks.js';
import { scopeStatusSubscriber } from './services/resource-scope/scope-status-subscriber.js';
import { issuesTriggerRunner } from './services/workflow/issues-event-handler.js';
import { interruptRetryScheduler } from './services/workflow/interrupt-retry-scheduler.js';
import { registerPrCheckRunSyncHooks } from './services/workflow/pr-check-run-sync.js';
import { prCheckRunSubscriber } from './services/workflow/pr-check-run-subscriber.js';
import { seedBuiltinWorkflowTemplate } from './services/workflow/seed.js';
import { startWorkgroupMemberStatusSync } from './services/workgroup/member-status-sync.js';
import { startWorkgroupSessionResumeHook } from './services/workgroup/service.js';
import { startWorkgroupIdleDetector } from './services/workgroup/member-idle-detector.js';
import { automationCronScheduler } from './services/automation/cron-scheduler.js';

const app = express();

const logger = rootLogger.child({ component: 'agent-api' });

app.use(cors({ origin: config.corsOrigin }));
// HTTP 请求上下文（requestId/traceparent/SERVER span/访问日志）：挂在 cors 之后、
// webhook/事件回调路由之前（F10：webhook 需在 express.json() 前验签，httpContext 只读 header）。
app.use(httpContext());
app.use(compressionMiddleware());
app.use(cookieParser());
// 事件回调需读取原始报文验签：必须在全局 express.json() 之前挂载
app.use('/api', eventCallbackRouter);
app.use('/api', githubWebhookRouter);
// 端口网关代理：必须在全局 express.json() 之前挂载，避免消费被代理 POST JSON 请求体流（Issue #891 §5.2）
app.use('/api', gatewayProxyRouter);
app.use('/api', automationWebhookRouter);
// IM 入站回调/OAuth 回调：原始字节验签，必须在全局 express.json() 之前挂载
app.use('/api', imCallbacksRouter);
app.use('/api', imOauthRouter);
// 图片提示词片段（合计 ≤10MB，base64 ≈13.4MB）需要放宽 body 上限（裁决 8 / F22）；
// webhook/事件回调路由在其之前挂载、读原始报文验签，不受影响。
app.use(express.json({ limit: '20mb' }));

// 平台控制面 MCP（PAT）：必须在全局 express.json 之后、/graphql 之前挂载
app.use('/mcp/control-plane', controlPlaneMcpRouter);

const schema = makeExecutableSchema({ typeDefs, resolvers });

const yoga = createYoga({
  schema,
  context: async ({ request }) => {
    const requestAuth = getRequestAuth();
    if (requestAuth) {
      if (requestAuth.error) {
        throw new GraphQLError(requestAuth.error.message);
      }
      enterWithWorkspace(requestAuth.workspace);
      return {
        currentUser: requestAuth.user,
        tenantId: requestAuth.user?.tenantId ?? null,
        workspaceAccess: requestAuth.workspace ?? null,
        userAgent: request.headers.get('user-agent'),
        loaders: requestAuth.user?.id
          ? createWorkflowInstanceLoaders({ userId: requestAuth.user.id })
          : undefined,
        cloudHostLoaders: requestAuth.user?.id
          ? createCloudHostLoaders({ userId: requestAuth.user.id })
          : undefined,
      };
    }
    // 兜底（直接调用 yoga handler 的非 Express 场景，如单测）
    const currentUser = await authenticateUser(request);
    if (!currentUser) {
      enterWithWorkspace(undefined);
      return { currentUser: null, tenantId: null, userAgent: request.headers.get('user-agent') };
    }
    const workspace = await resolveWorkspaceAccess(request, currentUser);
    enterWithWorkspace(workspace);
    return {
      currentUser,
      tenantId: currentUser.tenantId,
      workspaceAccess: workspace ?? null,
      userAgent: request.headers.get('user-agent'),
      loaders: createWorkflowInstanceLoaders({ userId: currentUser.id }),
      cloudHostLoaders: createCloudHostLoaders({ userId: currentUser.id }),
    };
  },
  graphiql: true,
  plugins: [usePatNoStore()],
});

/**
 * 多租户二期：请求级鉴权 + 工作区上下文必须包裹整个下游执行链（Yoga resolver 在
 * context 工厂之后的新异步资源中执行，单独 `enterWith` 无法可靠传播到 Mongoose 插件）。
 */
app.use('/graphql', async (req, res, next) => {
  const headers = new Headers();
  const authorization = req.headers.authorization;
  if (typeof authorization === 'string') headers.set('authorization', authorization);
  const workspaceHeader = req.headers['x-workspace-id'];
  if (typeof workspaceHeader === 'string' && workspaceHeader) {
    headers.set('x-workspace-id', workspaceHeader);
  }
  const webRequest = new Request('http://localhost/graphql', { method: 'POST', headers });
  let currentUser = null;
  try {
    currentUser = await authenticateUser(webRequest);
  } catch {
    currentUser = null;
  }
  if (!currentUser) {
    runWithRequestAuth({ user: null, workspace: undefined }, () => next());
    return;
  }
  try {
    const workspace = await resolveWorkspaceAccess(webRequest, currentUser);
    runWithRequestAuth({ user: currentUser, workspace }, () => next());
  } catch (err) {
    runWithRequestAuth(
      { user: currentUser, workspace: undefined, error: err as Error },
      () => next(),
    );
  }
});

app.use('/graphql', yoga);

app.use('/api', sessionStreamRouter);
app.use('/api', githubRouter);
app.use('/api', authOauthRouter);
app.use('/internal/cloud-hosts', internalCloudHostRouter);
app.use('/internal/cloud-storages', internalCloudStorageRouter);
app.use('/internal/model-config', internalModelConfigRouter);
app.use('/internal/harness-registry', internalHarnessRegistryRouter);
app.use('/internal/users', internalUsersRouter);
app.use('/internal/tenants', internalTenantsRouter);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

async function start() {
  // 注册工作流引擎 hook（节点会话编排）与会话结束兜底回调
  workflowOrchestrator.register();
  // 工作流完成时注销 PR 联动登记
  prHandlerRegistry.registerPrHandlerLifecycleHooks();
  // 根工作流全部 DONE 时触发资源进程域整体释放（与 PR 注销监听并存）
  registerResourceScopeWorkflowHooks();
  // 节点状态变化投影到 GitHub Check Runs（先于注销 hook 触发）
  registerPrCheckRunSyncHooks();
  // HUMAN 节点进入待审批（READY/RUNNING）时入队 workflow.human.pending（追加监听）
  registerWorkflowHumanPendingHooks();


  try {
    await mongoose.connect(config.mongodbUri);
    logger.info({}, 'connected to MongoDB');
    // 幂等 upsert 内置「开发工作流」模板
    await seedBuiltinWorkflowTemplate();
    // 重建 PR 联动进程内索引（失败只告警，不阻断启动）
    const rebuilt = await prHandlerRegistry.rebuild();
    logger.info({ component: 'workflow', rebuilt }, 'PR handler registry rebuilt');
  } catch (err) {
    logger.warn({ err }, 'MongoDB not available, starting without database');
  }

  try {
    await runMigrations(selectStartupMigrations<Migration>([
      migration001,
      migration002,
      migration003,
      migration004,
      migration005,
      migration006,
      migration007,
      migration008,
      migration009,
      migration010,
      migration011CloudHostActiveUniqueIndexDrop,
      migration011UserCommitSettingsIndex,
      migration012AccountUserTenant,
      migration013TenantIdBackfill,
      migration014TenantIdRebackfill,
      migration015TeamWorkspaces,
      migration016GithubInstallationGithubUserId,
      migration017NormalizeStringWorkspaceId,
      migration018DropLegacyUniqueIndexes,
      migration019CommitSettingsPerMember,
      migration020CloudStorageIndexes,
      migration021WorkflowInterruptRetry,
      migration022SessionArchiveIndexes,
      migration022CloudStorageFork,
      migration023ValutFoundations,
      migration023SessionReviews,
      migration024ResourceWorkspaceBackfill,
      migration025SessionInteractions,
      migration026CustomTools,
      migration026ExternalLogins,
      migration027OidcBindingOptimization,
      migration028KnowledgeBase,
      migration029GithubBindingPerRepo,
      migration030WorkgroupIndexes,
      migration031IssuesLinkageWorkspaceLabelIndex,
      migration032IssueTriggerLinkageIndex,
      migration033WorkgroupWorktreeBackfill,
      migration034SessionReviewTenantBackfill,
      migration035SessionQueuedPrompts,
      migration036SessionCheckpoints,
      migration037PersonalAccessTokens,
      migration038SessionHandoff,
      migration039NotificationCollections,
      migration040AcpMessageUsageIndex,
      migration041WorkflowInstancePageIndexes,
      migration042CloudHostHarnessKeysBackfill,
      migration043WorkgroupWorktreeModes,
      migration044SessionReviewStatusCreatedAtIndex,
      migration045ResourceScopeIndexes,
      migration049CloudHostCloudStorageQueryIndexes,
      migration050CloudHostSetupGithubRunningIndex,
      migration051WorkflowConcurrencyIndexes,
      migration052AutomationIndexes,
      migration052BotIndexes,
      migration053NativeTuiIndexes,
      migration053ImIndexes,
      migration053SessionInteractionInboxIndex,
    ], migration046WorkingDirectoryExpand, migration047WorkingDirectoryMigrate, config.workgroupMemberWorktreeModeWriteCanonical));
  } catch (err) {
    logger.warn({ component: 'migration', err }, 'migration runner failed');
  }

  // 自动化 Cron 调度器：迁移完成后启动（AUTOMATION_CRON_POLL_INTERVAL_MS=0 时禁用）
  try {
    automationCronScheduler.start();
  } catch (err) {
    logger.warn({ component: 'automation-cron', err }, 'automation cron scheduler start failed');
  }

  // 工作流并发调度运行时：启动对账（无条件回收残留预约/修复异常/补调度）→ 周期对账定时器
  try {
    await startWorkflowConcurrencyRuntime();
  } catch (err) {
    logger.warn({ component: 'workflow-concurrency-runtime', err }, 'workflow concurrency runtime start failed');
  }

  // 常驻 Bot 运行时装配与崩溃遗留托管会话对账
  try {
    ensureBotRuntimeWired();
    hostedRunner.ensureSubscriptions();
    await hostedRunner.reconcileStaleHostedSessions();
  } catch (err) {
    logger.warn({ component: 'bot-hosted-runner', err }, 'hosted runner startup reconcile failed');
  }

  // 第三方登录配置自检（D1/D14）：存在启用中的 provider 且加密键/对外地址为缺省值时仅告警，不阻塞启动。
  try {
    const { AuthProvider } = await import('./models/auth-provider.js');
    const enabledProviders = await AuthProvider.countDocuments({ enabled: true });
    if (enabledProviders > 0) {
      const DEFAULT_KEY = '0'.repeat(64);
      if (config.credentialEncryptionKey === DEFAULT_KEY) {
        logger.warn(
          { enabledProviders },
          'OAuth providers are enabled but CREDENTIAL_ENCRYPTION_KEY is the default placeholder; client secret decryption will fail',
        );
      }
      if (config.nodeEnv === 'production' && !process.env.PUBLIC_BASE_URL) {
        logger.warn(
          { enabledProviders },
          'OAuth providers are enabled but PUBLIC_BASE_URL is not configured; redirect_uri will fall back to localhost',
        );
      }
    }
  } catch (err) {
    logger.warn({ err }, 'auth provider self-check failed');
  }

  // Valut namespace 启动自检（D13）：迁移完成后、就绪之前注册 service-mcp-bearer-tokens；
  // 失败仅告警不阻塞就绪（PRD 非功能要求：不阻塞服务就绪）。
  try {
    const registered = await valutService.ensureNamespace('mcp-bearer-tokens', 'MCP Bearer Tokens');
    logger.info(
      { component: 'valut', namespace: registered.name },
      'valut namespace self-check completed',
    );
  } catch (err) {
    logger.warn({ component: 'valut', err }, 'valut namespace self-check failed');
  }

  // Issues 联动触发状态机：启动扫描 + 1s 定时（Redis 不可用也照常运行）
  issuesTriggerRunner.start();

  // 工作流节点中断自动重试：30s 扫描到期排期与超时 RECONNECTING（单实例部署约束）
  interruptRetryScheduler.start();

  try {
    getRedisClient();
    logger.info({}, 'connected to Redis');

    // Start permission subscriber
    permissionSubscriberService.start();
    logger.info({ component: 'permission-subscriber' }, 'permission subscriber started');

    // Start elicitation subscriber
    elicitationSubscriberService.start();
    logger.info({ component: 'elicitation-subscriber' }, 'elicitation subscriber started');

    // Start harness login subscriber (Kimi Code login guidance)
    harnessLoginSubscriberService.start();
    logger.info({ component: 'harness-login-subscriber' }, 'harness login subscriber started');

    // ACP 认证状态事件（auth:required / auth:changed）→ SSE 增量推送
    sessionAuthSubscriberService.start();
    logger.info({ component: 'session-auth-subscriber' }, 'session auth subscriber started');

    // Revoke session MCP endpoints when sessions reach a terminal status
    mcpEndpointRevokeSubscriber.start();
    logger.info({ component: 'mcp-endpoint-subscriber' }, 'MCP endpoint revoke subscriber started');

    // 轮次快照上报落库（session:checkpoint:ingest；幂等 + 首插者二次发布）
    checkpointSubscriber.start();
    logger.info({ component: 'checkpoint-subscriber' }, 'checkpoint subscriber started');

    // Consume MCP requests bridged from controller-api over Redis
    mcpRelayConsumer.start();
    logger.info({ component: 'mcp-relay-consumer' }, 'MCP relay consumer started');

    // Workflow session lifecycle events (removed / prompt-completed idling)
    sessionLifecycleSubscriber.start();
    logger.info({ component: 'session-lifecycle-subscriber' }, 'session lifecycle subscriber started');

    // 原生 TUI 双轨：接管事件订阅 / 超时扫描 / 本地 Harness 规格同步
    terminalTakeoverSubscriber.start();
    terminalTakeoverSweeper.start();
    harnessSpecsSyncService.start();
    logger.info({ component: 'terminal-takeover' }, 'native tui dual-track runtimes started');

    // 控制器资源进程域接管对账 / 状态事件（scope:status）
    void scopeStatusSubscriber.start().catch((err: unknown) => {
      logger.warn({ err }, 'scope status subscriber start failed');
    });
    logger.info({ component: 'scope-status-subscriber' }, 'scope status subscriber started');

    // 统一通知底座：Redis Stream 唤醒 + 30s Mongo 兜底扫描（认领租约，多副本安全）
    void notificationWorker.start().catch((err: unknown) => {
      logger.error({ err }, 'notification worker start failed');
    });
    logger.info({ component: 'notification-worker' }, 'notification worker started');

    // IM 入站 Worker / 网关监督 / 会话进度投影（Redis 不可用时 fail-closed 不启动网关）
    void startImRuntime().catch((err: unknown) => {
      logger.error({ err }, 'im runtime start failed');
    });
    logger.info({ component: 'im-gateway' }, 'IM runtime starting');

    // Review 自动取消（T-SR5）：会话 close/ended/removed 收敛其 PENDING Review（session_closed）
    sessionService.onSessionStatus((event) => {
      if (event.status === 'ended' || event.status === 'removed') {
        void sessionReviewService.cancelBySession(event.sessionId, 'session_closed').catch((err: unknown) => {
          logger.warn(
            { err, sessionId: event.sessionId, source: 'session' },
            'review.cancel.failed',
          );
        });
      }
    });

    // 工作组成员会话意外 ended/removed → 成员置 FAILED（Dashboard 显示异常，PRD 3.5）
    startWorkgroupMemberStatusSync();
    logger.info({ component: 'workgroup-member-status-sync' }, 'workgroup member status sync started');

    // 失效成员手动「继续」恢复：acp:resume 受理成功 → CAS FAILED→ACTIVE + 恢复提示（#686）
    startWorkgroupSessionResumeHook();
    logger.info({ component: 'workgroup-session-resume-hook' }, 'workgroup session resume hook started');

    // 成员非预期停滞检测：onSessionStatus 多监听（不占工作流 onSessionIdled 单槽位）
    startWorkgroupIdleDetector();
    logger.info({ component: 'workgroup-idle-detector' }, 'workgroup idle detector started');

    // Workflow todo panel → check-run 子项同步
    prCheckRunSubscriber.start();
    logger.info({ component: 'pr-check-run-subscriber' }, 'PR check-run subscriber started');
  } catch (err) {
    logger.warn({ err }, 'Redis not available');
  }

  process.once('SIGTERM', () => {
    automationCronScheduler.stop();
    void stopImRuntime()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  });
  process.once('SIGINT', () => {
    automationCronScheduler.stop();
    void stopImRuntime()
      .catch(() => undefined)
      .finally(() => process.exit(0));
  });

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port }, 'Agent Gear API running');
    // 多租户一期：启动后轻量异步自检（不阻塞对外服务，异常仅告警）
    scheduleTenantSelfCheck();
    // 云存储 ARCHIVING 对账（回调最终丢失兜底；定时器 unref，不阻塞退出）
    scheduleCloudStorageReconcile(config.cloudStorageReconcileMs);
    // 中间态云容器定期对账（证据驱动收敛；interval<=0 不启动；timer unref）
    startCloudHostReconciler(config.cloudHostReconcileIntervalMs);
    // agent-gear 最新版本刷新（启动即抓一次 + 周期刷新；interval=0 时仅启动一次）
    startAgentGearVersionRefresh();
    // Review 过期单后台兜底扫描（重启后遗留 PENDING 的权威收敛通道；interval=0 仅启动扫一次）
    startSessionReviewSweeper({
      intervalMs: config.sessionReviewSweepIntervalMs,
      batchSize: config.sessionReviewSweepBatchSize,
    });
  });
  // 端口网关 WebSocket / HMR Upgrade 透传（Issue #891）
  server.on('upgrade', (req, socket, head) => {
    // 原始 Upgrade socket 在任何异步鉴权前先绑定 error 守卫，防止客户端 RST 触发未捕获异常
    socket.on('error', (err: Error) => {
      logger.warn({ err }, 'gateway ws upgrade socket error');
      socket.destroy();
    });
    void handleGatewayWsUpgrade(req, socket, head)
      .then((handled) => {
        if (!handled) socket.destroy();
      })
      .catch((err: unknown) => {
        logger.warn({ err }, 'gateway ws upgrade handler failed');
        socket.destroy();
      });
  });
}

start();
