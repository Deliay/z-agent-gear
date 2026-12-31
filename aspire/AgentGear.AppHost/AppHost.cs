using Aspire.Hosting.Docker.Resources.ComposeNodes;
using Aspire.Hosting.Docker.Resources.ServiceNodes;

var builder = DistributedApplication.CreateBuilder(args);

// 敏感参数：优先使用配置注入（`Parameters:<name>` / 环境变量 `Parameters__<name>`），
// 否则每次启动随机生成——绝不提交字面量默认值（问题 4/47，CWE-798）。
string SecretOrDefault(string name, int bytes = 32)
{
    var configured = builder.Configuration[$"Parameters:{name}"];
    if (!string.IsNullOrWhiteSpace(configured))
    {
        return configured;
    }
    return Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(bytes))
        .Replace("+", string.Empty)
        .Replace("/", string.Empty)
        .Replace("=", string.Empty);
}

// 需要「固定长度 hex」语义的密钥（如 AES-256 的 32 字节 = 64 位 hex）。
// 不能用 SecretOrDefault：base64 去符号后的随机串长度不恒定，agent-api 按 hex 解析会得到
// ERR_CRYPTO_INVALID_KEYLEN（GitHub 帐号绑定必然 500）。
string HexSecretOrDefault(string name, int bytes = 32)
{
    var configured = builder.Configuration[$"Parameters:{name}"];
    if (!string.IsNullOrWhiteSpace(configured))
    {
        return configured;
    }
    return Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(bytes))
        .ToLowerInvariant();
}

var compose = builder.AddDockerComposeEnvironment("z-agent-gear")
    .WithProperties(env =>
    {
        env.DashboardEnabled = false;
    })
    .ConfigureComposeFile(composeFile =>
    {
        composeFile.Services.Remove("agent-controller");
        // 🟡9/D-5：把 RabbitMQ healthcheck 与依赖条件固化进 AppHost（发布时生成，不再依赖手工改
        // manifest），避免下次 `aspire publish` 漂移回 `image: rabbitmq:3-management`/无健康检查。
        if (composeFile.Services.TryGetValue("rabbitmq", out var rabbit))
        {
            rabbit.Healthcheck = new Healthcheck
            {
                Test = new List<string> { "CMD", "rabbitmq-diagnostics", "-q", "ping" },
                Interval = "10s",
                Timeout = "5s",
                Retries = 10,
                StartPeriod = "20s",
            };
        }
        foreach (var name in new[] { "admin-api", "cloud-controller" })
        {
            if (!composeFile.Services.TryGetValue(name, out var service)) continue;
            service.DependsOn["rabbitmq"] = new ServiceDependency { Condition = "service_healthy" };
            service.DependsOn["mongodb"] = new ServiceDependency { Condition = "service_started" };
        }
    });

var mongodb = builder.AddMongoDB("mongodb")
    .WithImage("mongo", "7")
    .PublishAsDockerComposeService((resource, service) =>
    {
        service.Name = "mongodb";
        service.Image = "registry.cn-hangzhou.aliyuncs.com/zero-tools/mongo:7";
    });

if (builder.ExecutionContext.IsPublishMode)
{
    mongodb = mongodb.WithDataVolume();
}

var redis = builder.AddRedis("redis")
    .PublishAsDockerComposeService((resource, service) =>
    {
        service.Name = "redis";
        service.Image = "registry.cn-hangzhou.aliyuncs.com/zero-tools/redis:8.6";
    });

// 计费事件骨干（费用中心）：topic exchange + 重试/DLQ；本地 dev 与 compose 均复用同一 RabbitMQ。
// 仅当显式 RABBITMQ_DISABLED=true 时跳过（无镜像的受限环境跑其余服务；MQ 客户端会自行重试并降级）。
var rabbitmqDisabled = string.Equals(
    builder.Configuration["RABBITMQ_DISABLED"], "true", StringComparison.OrdinalIgnoreCase);
IResourceBuilder<RabbitMQServerResource>? rabbitmq = null;
if (!rabbitmqDisabled)
{
    rabbitmq = builder.AddRabbitMQ("rabbitmq")
        .WithDataVolume()
        .PublishAsDockerComposeService((resource, service) =>
        {
            service.Name = "rabbitmq";
            // D-5：与 mongo/redis 同口径走国内镜像源 registry.cn-hangzhou.aliyuncs.com（直接拉 Docker Hub 可能失败，
            // 计费事件骨干将整体空转）。可用 RABBITMQ_IMAGE 覆盖。
            service.Image = builder.Configuration["RABBITMQ_IMAGE"]
                ?? "registry.cn-hangzhou.aliyuncs.com/zero-tools/rabbitmq:3-management";
        });
}

var corsOrigin = builder.AddParameter("cors-origin");
var mcpJwtSecret = builder.AddParameter("mcp-jwt-secret", secret: true, value: SecretOrDefault("mcp-jwt-secret"));
var jwtSecret = builder.AddParameter("jwt-secret", secret: true, value: SecretOrDefault("jwt-secret"));
var adminJwtSecret = builder.AddParameter("admin-jwt-secret", secret: true, value: SecretOrDefault("admin-jwt-secret"));
var credentialEncryptionKey = builder.AddParameter("credential-encryption-key", secret: true, value: "0000000000000000000000000000000000000000000000000000000000000000");
// admin-api 首次种子管理员初始密码（问题 4/47）：不再提交任何字面量默认值——
// 每次启动随机生成（admin-api 首次种子时一次性打印到日志），或经配置 `Parameters:admin-initial-password` 注入。
var adminInitialPassword = builder.AddParameter("admin-initial-password", secret: true, value: SecretOrDefault("admin-initial-password", 18));
var githubAppId = builder.AddParameter("github-app-id", value: "4253594");
var githubAppUrl = builder.AddParameter("github-app-url", value: "https://github.com/apps/z-agent-bot-test");
var githubSetupUrl = builder.AddParameter("github-setup-url", value: "http://localhost:10001/api/github/setup");
var githubTokenEncryptionKey = builder.AddParameter("github-token-encryption-key", secret: true, value: HexSecretOrDefault("github-token-encryption-key"));
// GitHub API base：本地/API 测试可指向进程内 mock（`GITHUB_API_BASE=http://127.0.0.1:<port>`）
var githubApiBase = builder.AddParameter(
    "github-api-base",
    value: builder.Configuration["GITHUB_API_BASE"] ?? "https://api.github.com");
// 事件回调鉴权（工作流 PR 联动）：平台回调凭据与 GitHub Webhook 签名密钥
var eventCallbackToken = builder.AddParameter("event-callback-token", secret: true, value: SecretOrDefault("event-callback-token"));
var githubWebhookSecret = builder.AddParameter("github-webhook-secret", secret: true, value: SecretOrDefault("github-webhook-secret"));
var githubAppPrivateKeyPath = Path.Combine(AppContext.BaseDirectory, "github-app-private-key.pem");
var githubAppPrivateKeyValue = File.Exists(githubAppPrivateKeyPath) ? File.ReadAllText(githubAppPrivateKeyPath) : "";
var githubAppPrivateKey = builder.AddParameter("github-app-private-key", secret: true, value: githubAppPrivateKeyValue);

var logLevel = builder.AddParameter("log-level", value: "info");

var controllerApi = builder.AddNodeApp("controller-api", "../../servers/controller-api", "src/index.ts")
    .WithPnpm()
    .WithEnvironment("NODE_OPTIONS", "--import tsx")
    .WithEnvironment("LOG_LEVEL", logLevel)
    .WithHttpEndpoint(env: "PORT")
    .WithReference(mongodb)
    .WithReference(redis)
    .WithExternalHttpEndpoints()
    .PublishAsDockerComposeService((resource, service) =>
    {
        service.Name = "controller-api";
        service.Restart = "unless-stopped";
    });

// 后台前端地址（OAuth 登录/绑定 302 目标）与 agent-api 对外基地址（redirect_uri 唯一事实源）
var adminFrontendUrl = builder.AddParameter("admin-frontend-url", value: "http://localhost:5174");
var agentApiPublicUrl = builder.AddParameter("agent-api-public-url", value: "http://localhost:10001");
// ACP providers/* 平台级灰度/一键止损开关（缺省 false，API 测试环境可经
// `Parameters:acp-providers-sync-enabled=true` 覆盖为 true）
var acpProvidersSyncEnabled = builder.AddParameter(
    "acp-providers-sync-enabled",
    value: builder.Configuration["Parameters:acp-providers-sync-enabled"] ?? "false");
// Review 过期单后台扫描周期（ms；0 = 仅启动扫一次）。QA 扫描轮次经
// `Parameters__session-review-sweep-interval-ms=1500` 覆盖，生产保持 60s 默认。
var sessionReviewSweepIntervalMs = builder.AddParameter(
    "session-review-sweep-interval-ms",
    value: builder.Configuration["Parameters:session-review-sweep-interval-ms"] ?? "60000");
// 自动化 Cron 调度周期（ms；0=禁用）与停机恢复宽限窗口（ms）
var automationCronPollIntervalMs = builder.AddParameter(
    "automation-cron-poll-interval-ms",
    value: builder.Configuration["Parameters:automation-cron-poll-interval-ms"] ?? "30000");
var automationCronMisfireGraceMs = builder.AddParameter(
    "automation-cron-misfire-grace-ms",
    value: builder.Configuration["Parameters:automation-cron-misfire-grace-ms"] ?? "120000");
// AddParameter 的显式 value 不读取配置，QA/本地需用 `Parameters__vapid-public-key` /
// `Parameters__vapid-private-key` 注入真实密钥跑 API-NT10~13，故此处显式回读配置。
var vapidPublicKey = builder.AddParameter(
    "vapid-public-key",
    value: builder.Configuration["Parameters:vapid-public-key"] ?? "");
var vapidPrivateKey = builder.AddParameter(
    "vapid-private-key",
    secret: true,
    value: builder.Configuration["Parameters:vapid-private-key"] ?? "");
var vapidSubject = builder.AddParameter(
    "vapid-subject",
    value: builder.Configuration["Parameters:vapid-subject"] ?? "mailto:notifications@localhost");
var webhookSsrfAllowlist = builder.AddParameter(
    "webhook-ssrf-allowlist",
    value: "127.0.0.1:18080,127.0.0.1:18081");

var agentApi = builder.AddNodeApp("agent-api", "../../servers/agent-api", "src/index.ts")
    .WithPnpm()
    .WithEnvironment("NODE_OPTIONS", "--import tsx")
    .WithEnvironment("LOG_LEVEL", logLevel)
    .WithEnvironment("CORS_ORIGIN", corsOrigin)
    .WithEnvironment("JWT_SECRET", jwtSecret)
    .WithEnvironment("MCP_ENDPOINT_JWT_SECRET", mcpJwtSecret)
    .WithEnvironment("GITHUB_APP_ID", githubAppId)
    .WithEnvironment("GITHUB_APP_URL", githubAppUrl)
    .WithEnvironment("GITHUB_SETUP_URL", githubSetupUrl)
    .WithEnvironment("GITHUB_APP_PRIVATE_KEY", githubAppPrivateKey)
    .WithEnvironment("GITHUB_TOKEN_ENCRYPTION_KEY", githubTokenEncryptionKey)
    .WithEnvironment("GITHUB_API_BASE", githubApiBase)
    .WithEnvironment("EVENT_CALLBACK_TOKEN", eventCallbackToken)
    .WithEnvironment("GITHUB_WEBHOOK_SECRET", githubWebhookSecret)
    // 第三方登录：OIDC client secret 解密密钥（与 admin-api 同一来源）与后台 302 目标
    .WithEnvironment("CREDENTIAL_ENCRYPTION_KEY", credentialEncryptionKey)
    .WithEnvironment("ADMIN_FRONTEND_URL", adminFrontendUrl)
    .WithEnvironment("VAPID_PUBLIC_KEY", vapidPublicKey)
    .WithEnvironment("VAPID_PRIVATE_KEY", vapidPrivateKey)
    .WithEnvironment("VAPID_SUBJECT", vapidSubject)
    .WithEnvironment("WEBHOOK_SSRF_ALLOWLIST", webhookSsrfAllowlist)
    .WithReference(mongodb)
    .WithReference(redis)
    .WithExternalHttpEndpoints()
    .PublishAsDockerComposeService((resource, service) =>
    {
        service.Name = "agent-api";
        service.Restart = "unless-stopped";
    });

var internalApiToken = builder.AddParameter("internal-api-token", secret: true, value: SecretOrDefault("internal-api-token"));
var workerImage = builder.AddParameter("worker-image", value: "registry.cn-hangzhou.aliyuncs.com/zero-tools/worker:latest");
var publicWsEndpoint = builder.AddParameter("public-ws-endpoint", value: "localhost:10004");
// 前台云电脑开关：publish 默认关闭（灰度时置 true）；dev 固定 true 便于联调。
var harnessEnabled = builder.AddParameter("harness-enabled", value: "false");
// admin-web 运行在浏览器，需要一个可达的 admin-api 地址（容器运行时注入 config.js，见 40-generate-config-js.sh）
var adminApiUrl = builder.AddParameter("admin-api-url", value: "http://localhost:8002");

// cloud-controller / admin-api 的发布镜像已构建为 dist（见各自 Dockerfile），
// 运行时不依赖 tsx；NODE_OPTIONS=--import tsx 仅在本地 dev（直跑 TS 源码）时注入。
var cloudController = builder.AddNodeApp("cloud-controller", "../../servers/cloud-controller", "src/index.ts")
    .WithPnpm()
    .WithEnvironment("INTERNAL_API_TOKEN", internalApiToken)
    .WithEnvironment("LOG_LEVEL", logLevel)
    .WithEnvironment("K8S_NAMESPACE", "zag-cloud")
    .WithEnvironment("WORKER_IMAGE", workerImage)
    .WithEnvironment("PUBLIC_WS_ENDPOINT", publicWsEndpoint)
    // 工作负载（可选，代码内已有默认值，此处显式声明便于本地调参）
    .WithEnvironment("WORKLOAD_INIT_TIMEOUT_MS", "300000")
    .WithEnvironment("WORKLOAD_POST_BUDGET_MS", "90000")
    .WithEnvironment("WORKLOAD_LOG_MAX_BYTES", "262144")
    // 云电脑 Job 临时存储上限（仅 limits，不设 requests）
    .WithEnvironment("JOB_EPHEMERAL_STORAGE", "10Gi")
    // 云存储（需求 #405）：dev 默认 K8S_ENABLED=false 走 InMemory，补齐 env 便于 API/E2E 全链路 mock；
    // 空 StorageClass → 省略 storageClassName（集群默认，dev 无真实集群亦不影响）。
    .WithEnvironment("CLOUD_STORAGE_CLASS", "")
    .WithEnvironment("CLOUD_ARCHIVE_STORAGE_CLASS", "")
    .WithEnvironment("CLOUD_ARCHIVE_PVC_SIZE", "100Gi")
    .WithEnvironment("CLOUD_ARCHIVE_ACCESS_MODE", "ReadWriteOnce")
    .WithEnvironment("ARCHIVER_IMAGE", "registry.cn-hangzhou.aliyuncs.com/zero-tools/archiver:latest")
    .WithEnvironment("ARCHIVE_TIMEOUT_MS", "1800000")
    .WithEnvironment("STORAGE_PVC_PREFIX", "zag-storage-")
    .WithEnvironment("ARCHIVE_PVC_PREFIX", "zag-archive-")
    // 本地开发默认不依赖真实集群（InMemoryK8sClient）；publish 覆盖为 true
    .WithEnvironment("K8S_ENABLED", "false")
    .WithReference(mongodb)
    .WithExternalHttpEndpoints()
    .PublishAsDockerComposeService((resource, service) =>
    {
        service.Name = "cloud-controller";
        service.Restart = "unless-stopped";
    });
if (rabbitmq is not null) cloudController.WithReference(rabbitmq);

var agentController = builder.AddNodeApp("agent-controller", "../../packages/agent-controller", "src/index.ts")
    .WithPnpm()
    .WithEnvironment("NODE_OPTIONS", "--import tsx")
    .WithEnvironment("LOG_LEVEL", logLevel)
    .WithEnvironment("ZAG_SERVER_ENDPOINT", controllerApi.GetEndpoint("http"))
    .WithExplicitStart()
    .WaitFor(controllerApi)
    .ExcludeFromManifest();

var adminApi = builder.AddNodeApp("admin-api", "../../servers/admin-api", "src/index.ts")
    .WithPnpm()
    .WithEnvironment("ADMIN_JWT_SECRET", adminJwtSecret)
    .WithEnvironment("LOG_LEVEL", logLevel)
    .WithEnvironment("CREDENTIAL_ENCRYPTION_KEY", credentialEncryptionKey)
    .WithEnvironment("ADMIN_INITIAL_PASSWORD", adminInitialPassword)
    .WithEnvironment("CORS_ORIGIN", corsOrigin)
    .WithEnvironment("CLOUD_CONTROLLER_URL", cloudController.GetEndpoint("http"))
    .WithEnvironment("INTERNAL_API_TOKEN", internalApiToken)
    // 后台开户转发目标（agent-api `POST /internal/users`）；缺失时开户返回 AGENT_API_UNAVAILABLE
    .WithEnvironment("AGENT_API_URL", agentApi.GetEndpoint("http"))
    // 第三方登录：回调地址展示与后台 OAuth 302 目标
    .WithEnvironment("AGENT_API_PUBLIC_URL", agentApiPublicUrl)
    .WithEnvironment("ADMIN_FRONTEND_URL", adminFrontendUrl)
    // 销毁容器超时（工作负载清理脚本批次需 > post 预算 90s + 宽限 10s + 删 Job 重试）
    .WithEnvironment("CLOUD_CONTROLLER_DESTROY_TIMEOUT_MS", "180000")
    .WithReference(mongodb)
    // 第三方登录一次性票据（oauth:ticket / oauth:bind-ticket）写 Redis：缺失时回退
    // localhost:6379 导致 createAdminBindTicket 永久 Connection is closed（AD-OA2/T-OA-API9）
    .WithReference(redis)
    .WithExternalHttpEndpoints()
    .PublishAsDockerComposeService((resource, service) =>
    {
        service.Name = "admin-api";
        service.Restart = "unless-stopped";
    });
if (rabbitmq is not null) adminApi.WithReference(rabbitmq);

// 前台云电脑（harness）：dev 默认开启便于联调，publish 默认关闭（灰度时经参数/环境打开）。
// CLOUD_HOST_MODEL_BASE_URL 必须是容器内可达的 admin-api 计费网关地址；
// 本地 API 测试可用同名环境变量指向进程内 mock（不改变生产/发布默认）。
var cloudHostModelBaseUrl = builder.Configuration["CLOUD_HOST_MODEL_BASE_URL"];
agentApi
    .WithEnvironment("CLOUD_CONTROLLER_URL", cloudController.GetEndpoint("http"))
    .WithEnvironment("CONTROLLER_API_PUBLIC_WS_ENDPOINT", controllerApi.GetEndpoint("http"))
    .WithEnvironment("CONTROLLER_API_INTERNAL_WS_ENDPOINT", controllerApi.GetEndpoint("http"))
    .WithEnvironment(
        "CLOUD_HOST_MODEL_BASE_URL",
        string.IsNullOrWhiteSpace(cloudHostModelBaseUrl) ? $"{adminApi.GetEndpoint("http")}/v1" : cloudHostModelBaseUrl!)
    .WithEnvironment("ACP_PROVIDERS_SYNC_ENABLED", acpProvidersSyncEnabled)
    .WithEnvironment("SESSION_REVIEW_SWEEP_INTERVAL_MS", sessionReviewSweepIntervalMs)
    .WithEnvironment("AUTOMATION_CRON_POLL_INTERVAL_MS", automationCronPollIntervalMs)
    .WithEnvironment("AUTOMATION_CRON_MISFIRE_GRACE_MS", automationCronMisfireGraceMs)
    .WithEnvironment("CLOUD_HOST_DEFAULT_WORKSPACE", "/home/worker/workspace")
    .WithEnvironment("HARNESS_CONTAINER_TTL_SECONDS", "86400");

// cloud-controller → agent-api ready/terminal 回调、→ admin-api 按宿主撤销模型 Key。
cloudController
    .WithEnvironment("AGENT_API_URL", agentApi.GetEndpoint("http"))
    .WithEnvironment("AGENT_API_TIMEOUT_MS", "5000")
    .WithEnvironment("ADMIN_API_URL", adminApi.GetEndpoint("http"));

if (!builder.ExecutionContext.IsPublishMode)
{
    // 本地 dev 直跑 TS 源码，需要 tsx 加载器
    cloudController.WithEnvironment("NODE_OPTIONS", "--import tsx");
    adminApi.WithEnvironment("NODE_OPTIONS", "--import tsx");

    var agentWeb = builder.AddViteApp("agent-web", "../../apps/agent-web")
        .WithPnpm()
        .WithEnvironment("VITE_CONTROLLER_API_URL", controllerApi.GetEndpoint("http"))
        .WithEnvironment("VITE_API_URL", agentApi.GetEndpoint("http"))
        .WithReference(agentApi)
        .PublishAsDockerComposeService((resource, service) =>
        {
            service.Name = "agent-web";
        });
    agentApi.WithEnvironment("FRONTEND_URL", agentWeb.GetEndpoint("http"))
        .WithEnvironment("PUBLIC_BASE_URL", agentApi.GetEndpoint("http"))
        .WithEnvironment("ADMIN_API_URL", adminApi.GetEndpoint("http"))
        .WithEnvironment("INTERNAL_API_TOKEN", internalApiToken)
        .WithEnvironment("HARNESS_ENABLED", "true")
        .WithHttpEndpoint(port: 10001, env: "PORT");

    adminApi.WithHttpEndpoint(port: 10003, env: "PORT");
    cloudController.WithHttpEndpoint(port: 10004, env: "PORT");
    var adminWeb = builder.AddViteApp("admin-web", "../../apps/admin-web")
        .WithPnpm()
        .WithEnvironment("VITE_ADMIN_API_URL", adminApi.GetEndpoint("http"))
        .WithEnvironment("VITE_AGENT_API_URL", agentApi.GetEndpoint("http"));

    // dev 下 admin-web 端口由 Aspire 动态分配：OAuth/绑定回跳必须指向实际 endpoint，
    // 否则固定 5174 会导致 AD-OA2 回调落点不可达（导航不完成）。
    adminApi.WithEnvironment("ADMIN_FRONTEND_URL", adminWeb.GetEndpoint("http"));
    agentApi.WithEnvironment("ADMIN_FRONTEND_URL", adminWeb.GetEndpoint("http"));
}
else
{
    agentApi.WithEnvironment("FRONTEND_URL", builder.AddParameter("frontend-url"))
        .WithEnvironment("PUBLIC_BASE_URL", agentApiPublicUrl)
        // D9：server-side 调用必须指向 admin-api 容器 DNS，而不是浏览器可达的 localhost:8002
        // （`admin-api-url` 仅供 admin-web 注入 config.js）。
        .WithEnvironment("ADMIN_API_URL", adminApi.GetEndpoint("http"))
        .WithEnvironment("INTERNAL_API_TOKEN", internalApiToken)
        .WithEnvironment("HARNESS_ENABLED", harnessEnabled)
        .WithHttpEndpoint(port: 8000, env: "PORT")
        .WithExternalHttpEndpoints();

    controllerApi
        .WithHttpEndpoint(port: 8001, env: "PORT")
        .WithExternalHttpEndpoints();

    adminApi
        .WithHttpEndpoint(port: 8002, env: "PORT")
        .WithExternalHttpEndpoints();

    cloudController
        .WithEnvironment("K8S_ENABLED", "true")
        .WithHttpEndpoint(port: 8003, env: "PORT")
        .WithExternalHttpEndpoints();

    // admin-web 使用自身 Dockerfile 构建镜像（node 构建 + Caddy 托管），
    // publish 时镜像名参数化为 ${ADMIN_WEB_IMAGE}，与 AGENT_API_IMAGE/CONTROLLER_API_IMAGE 一致
    builder.AddDockerfile("admin-web", "../../apps/admin-web")
        .WithEnvironment("ADMIN_API_URL", adminApiUrl)
        .WithEnvironment("AGENT_API_URL", agentApiPublicUrl)
        .WithBuildArg("VITE_AGENT_API_URL", agentApiPublicUrl)
        .WithHttpEndpoint(port: 80, targetPort: 80)
        .WithExternalHttpEndpoints()
        .PublishAsDockerComposeService((resource, service) =>
        {
            service.Name = "admin-web";
            service.Restart = "unless-stopped";
        });
}

builder.Build().Run();
