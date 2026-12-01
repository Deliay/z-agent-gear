# agent-api

面向前台 `agent-web` 的核心业务后端：承载身份认证、多租户工作区、控制器与云电脑编排、ACP 会话与交互卡片、工作流引擎、工作群组（Workgroup）、知识库、Valut/自定义 MCP/自定义工具与模型网关代理等能力。

## Tech Stack

- **Runtime**: Node.js 24+ with TypeScript (strict mode, ESM)
- **Framework**: Express v5 + GraphQL-Yoga（SSE 推送实时会话与交互事件）
- **ODM / Cache**: Mongoose (MongoDB) + Redis (ioredis)
- **Testing**: Vitest

## Architecture

```
src/
├── config/          # 环境变量配置
├── graphql/
│   ├── schemas/     # GraphQL 类型定义
│   └── resolvers/   # GraphQL resolvers
├── models/          # Mongoose 模型（多租户与工作区隔离）
├── services/        # 领域服务（session / workflow / workgroup / cloud-host / mcp / knowledge-base / valut / oauth 等）
├── routes/          # REST 端点（SSE、GitHub Webhook、OAuth 回调、/internal/*、MCP 代理）
├── middleware/      # 鉴权、工作区只读拦截、日志上下文
├── migrations/      # 数据迁移（启动自检）
├── observability/   # vendored 观测模块（唯一写方 packages/observability/src，禁止手改）
└── index.ts         # 入口（首行 import './observability/register.js'）
```

## Dev Commands

```bash
aspire start             # 启动全部服务（默认方式；aspire describe 查看 endpoint）
pnpm run build           # tsc 编译检查
pnpm test                # Vitest 单元测试
pnpm run lint            # ESLint 检查
```

## 核心约束与踩坑教训

- **单一写方与只读镜像**：`authproviders`、`harnessconfigs`、`cloudhostspecs`、`cloudworkloads`、`billing` 集合由 `admin-api` 独占写权；`cloudcontainers` 由 `cloud-controller` 独占写权；本服务仅只读引用，索引/字段镜像变更须双服务同 PR。
- **Webhook 原始字节验签**：`routes/event-callback.ts` 与 `routes/github-webhook.ts` 必须在全局 `express.json()` 之前挂载，否则 HMAC-SHA256 验签失败。
- **多租户与工作区隔离**：带 `userId` 的模型须声明 `tenantId` 并接入 `applyTenantScope`；普通工作区与全局工作区写权限由 `context.readOnly` 统一拦截（知识库按库级四档权限矩阵判定）。
- **日志与可观测性**：禁止 `console.*`（`no-console` 守卫覆盖 `src/**/*.ts` 含 `migrations`）；统一使用 pino 原生签名 `logger.<level>(obj, msg)`，详见 `contracts/observability.md`。
- **重构测试纪律**：拆解链式 DB 操作（如 `findOneAndDelete` → `findOne` + `deleteOne`）时必须显式断言所有关键副作用（含无返回值写操作），并保持 `vi.mock` 列表与源码调用同步。
- **文档归属**：禁止在本文件按 PR 追加功能细目；领域模型变更同步至 `docs/knowledges/domain/`，接口变更先改 `contracts/`。

## Related Rules & Contracts

- [Common Rules](../../docs/engineering/common-rules.md) | [Backend Rules](../../docs/engineering/backend-rules.md)
- [领域模型知识库](../../docs/knowledges/domain/00-领域模型库-索引.md)
- [API 契约目录](../../contracts/)（GraphQL schemas、`observability.md`、`auth-oauth.md`、`fragment-template.md`）
- [TDD Skill](../../.agents/skills/tdd/SKILL.md)
