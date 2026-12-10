# API Tests

跨服务 API 集成测试套件（Vitest），覆盖 `agent-api`、`admin-api`、`controller-api`、`cloud-controller` 与可观测性横切契约。

## Prerequisites & 测试步骤

> 仅允许使用 Aspire 编排服务，禁止直接使用 Docker 命令；重跑测试需从步骤 1 重启 Aspire 实例。

```bash
# 1. 启动服务并等待就绪（项目根目录）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# 2. 查看各服务 endpoint
aspire describe agent-api
aspire describe admin-api
aspire describe controller-api

# 3. 填入实际端口执行测试
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> \
CREDENTIAL_ENCRYPTION_KEY=<admin-api 32-byte hex key> \
pnpm test
```

## 测试脚本

| 脚本 | 说明 |
|------|------|
| `pnpm test` | 运行全部常规集成测试（`fileParallelism: false` 串行，不含 `acp-real-*` 与 `agent-gear-*` CLI 组） |
| `pnpm run test:real` | 仅运行 `acp-real-*`（启动真实 `agent-gear` 进程，共享 `/tmp/agent-controller.pid` 与端口 34519，须串行） |
| `pnpm run test:cli` | 仅运行 `agent-gear-*`（`vitest.cli.config.ts`，本机 service/SSH 引导 API-CLI 组，须串行且依赖已构建的 `packages/agent-controller/dist`） |
| `pnpm run test:all` | 依次运行 `acp-real-*` → `agent-gear-*` → 常规测试（无重复） |

## 关键环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `API_URL` / `ADMIN_API_URL` | `agent-api` / `admin-api` GraphQL 地址 | `http://localhost:10001/graphql` / `10003/graphql` |
| `CONTROLLER_API_URL` | `controller-api` 基础地址（**不带 `/graphql`**） | `http://localhost:35273` |
| `CLOUD_CONTROLLER_URL` | `cloud-controller` 地址 | `http://localhost:10004` |
| `INTERNAL_API_TOKEN` | 前台测试用户开户（`createFrontUser` → `POST /internal/users`）与内部回调必填，缺参显式失败 | - |
| `CLOUD_CONTROLLER_INTERNAL_TOKEN` | `cloud-controller` 内部 REST Bearer token（与 Aspire `internal-api-token` 一致） | - |
| `ADMIN_INITIAL_PASSWORD` | `admin-api` 种子管理员初始密码（Aspire 随机生成或 `Parameters__admin-initial-password` 注入） | - |
| `MONGODB_URI` | DB 断言用连接串（Aspire 自签 TLS 需追加 `tlsAllowInvalidCertificates=true`） | - |
| `CREDENTIAL_ENCRYPTION_KEY` | `admin-api` 供应商凭据加解密密钥（与 Aspire 同源）；`API-PRVB*` 夹具必须用其加密上游 Key | - |
| `ACP_PROVIDERS_SYNC_ENABLED` | 置 `true` 运行 `API-PRV*`（providers/* 动态同步平台灰度）；`API-PRV4b` 需置 `false` 并使用关闭态 agent-api 实例 | `false` |
| `CLOUD_HOST_MODEL_BASE_URL` | agent-api 下发 spec 的网关地址（`API-PRV1` 逐字断言） | - |
| `REDIS_URL` | Redis 断言用连接串（Aspire `rediss://` 需 `NODE_EXTRA_CA_CERTS` 或 `NODE_TLS_REJECT_UNAUTHORIZED=0`） | `redis://localhost:6379` |
| `HARNESS_ENABLED` | 置 `true` 运行云电脑 harness 套件 | `false` |
| `EVENT_CALLBACK_TOKEN` / `GITHUB_WEBHOOK_SECRET` / `GITHUB_API_BASE` | 工作流 PR 联动、Webhook 验签与 Check Runs（mock 端口默认 19418） | - |
| `OTEL_*` | 可观测性导出（可选；未设 `OTEL_EXPORTER_OTLP_ENDPOINT` 则零外发，见 `contracts/observability.md`） | - |

## 约束与约定

- **禁止多 worker 并行**：套件包含共享 `admin` 口令轮换与全局状态断言，`vitest.config.ts` 已强制串行；**不要与 `tests/e2e` 并行跑在同一套服务上**。
- **Mock 协议保真**：`src/mock-github-server.ts` 等本地 mock 必须忠实复现上游约束（如拒绝非法状态），避免假绿。
- **不维护手工用例清单**：禁止在本文件列举具体测试用例；直接按 `src/<service>/*.test.ts` 目录检索。

## Related Rules

- [Common Rules](../../docs/engineering/common-rules.md)（含 Test Pitfalls）
- [TDD Skill](../../.agents/skills/tdd/SKILL.md) | [Test Skill](../../.agents/skills/z-test/SKILL.md)
