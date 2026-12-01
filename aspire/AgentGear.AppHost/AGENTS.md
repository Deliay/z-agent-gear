# AgentGear.AppHost

.NET Aspire 服务编排入口：统一拉起本地开发与集成测试所需的全部后端服务、前端应用与基础设施容器，并支持发布为 Docker Compose 产物。

## Tech Stack

- **Orchestrator**: .NET Aspire 13.x / .NET 10
- **Infrastructure**: MongoDB、Redis、RabbitMQ（容器）
- **Services**: `agent-api`、`admin-api`、`controller-api`、`cloud-controller`、`agent-web`、`admin-web`

## Managed Resources

| Resource | Type | Compose Service |
|----------|------|-----------------|
| `agent-api` / `admin-api` / `controller-api` / `cloud-controller` | Node.js | 同名服务 |
| `agent-web` / `admin-web` | Node.js / Vite | `agent-web` 仅 dev；`admin-web` 发布为 Caddy |
| `mongodb` / `redis` / `rabbitmq` | Container | 同名服务 |

## 核心编排约束

- **无默认硬编码密钥**：`admin-jwt-secret`、`internal-api-token`、`admin-initial-password` 等参数不提交默认值，默认每次启动随机生成，可通过 `Parameters__<name>=...` 注入固定值。
- **本地开发隔离**：dev 模式自动注入 `K8S_ENABLED=false`（`cloud-controller` 使用 `InMemoryK8sClient`）；`RABBITMQ_DISABLED=true` 可在无镜像环境下跳过 RabbitMQ（计费事件保留在 outbox）。
- **可观测性**：OTel 由 Aspire 自带能力提供，AppHost 不额外编排采集端；生产环境按 `contracts/observability.md` 配置 `OTEL_EXPORTER_OTLP_ENDPOINT`。

## Dev Commands

```bash
# Aspire 编排（默认）
aspire start                             # 启动全部服务
aspire describe                          # 查看各服务状态与 endpoint
aspire stop                              # 停止编排
LOG_LEVEL=debug LOG_PRETTY=1 aspire start # 人类可读调试日志

# Docker Compose 产物发布
aspire publish -o ../manifest
rm -f ../manifest/*.Dockerfile
docker compose -f ../manifest/docker-compose.yaml up -d
docker compose -f ../manifest/docker-compose.yaml down
```

## Related Rules

- [Common Rules](../../docs/engineering/common-rules.md)
- [可观测性契约](../../contracts/observability.md)
