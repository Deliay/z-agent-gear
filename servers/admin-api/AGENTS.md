# admin-api

管理后台后端：为 `admin-web` 提供管理员认证、第三方登录配置（OIDC / GitHub OAuth）、全局 LLM 供应商/模型、Harness 配置、容器规格、云端容器与工作负载管理、租户只读管理与开户、费用中心（Credits 计费）等能力；经内部 REST 调用 `agent-api` / `cloud-controller`，不直连 K8s。

## Tech Stack

- **Runtime**: Node.js 24+ with TypeScript (strict mode, ESM)
- **Framework**: Express v5 + GraphQL-Yoga
- **ODM / MQ**: Mongoose (MongoDB) + RabbitMQ (`amqplib`，计费事件 outbox → MQ)
- **Testing**: Vitest

## Architecture

```
src/
├── config/          # 环境配置
├── graphql/         # GraphQL schemas & resolvers（auth/provider/model/base-image/harness/spec/cloud-container/workload/billing/tenant）
├── models/          # Mongoose 模型（billing / authproviders / harnessconfigs / cloudhostspecs 唯一写方；其余为只读镜像）
├── services/        # 业务逻辑（billing 含 MQ 消费与对账、cloud-controller-client、llm-api）
├── routes/          # 内部 REST 端点（internal-billing、billing-openai）
├── middleware/      # 管理员鉴权、billing key、client-ip
├── migrations/      # 数据迁移（账本 admin_migrations）
├── observability/   # vendored 观测模块（唯一写方 packages/observability/src，禁止手改）
└── index.ts         # 入口（首行 import './observability/register.js'）
```

## Dev Commands

```bash
aspire start             # Aspire 编排启动全部服务（aspire describe 查看 endpoint）
pnpm run build           # tsc 编译检查
pnpm test                # Vitest 单元测试
LOG_PRETTY=1 pnpm run dev # 单独启动并输出人类可读日志
```

## 核心约束

- **写权边界**：`billing` 集合、`authproviders`、`harnessconfigs`、`cloudhostspecs`、`cloudworkloads` 写方仅本服务；`cloudcontainers` / `cloudhosts` / `tenants` / `accounts` 等为只读镜像，不得写入，镜像字段变更须双服务同 PR。
- **密钥红线**：`authproviders` 与渠道密钥入库前加密，出参白名单恒不返回明文/密文（用 `hasSecret` 表达）。
- **日志审计例外**：`bootstrapAdminPassword` 是 `contracts/observability.md` §6.2 唯一明文审计例外（仅首次 seed 输出一次），其余凭据一律脱敏；`src/**/*.ts`（含 `migrations`）禁止 `console.*`。
- **文档归属**：禁止按 PR 追加功能细目；领域模型更新至 `docs/knowledges/domain/`，契约先改 `contracts/`。

## Related Rules & Contracts

- [Common Rules](../../docs/engineering/common-rules.md) | [Backend Rules](../../docs/engineering/backend-rules.md)
- [领域模型知识库](../../docs/knowledges/domain/00-领域模型库-索引.md)
- [可观测性契约](../../contracts/observability.md) | [OAuth 契约](../../contracts/auth-oauth.md)
- [TDD Skill](../../.agents/skills/tdd/SKILL.md)
