# E2E Tests

端到端浏览器测试套件（Playwright），覆盖 `agent-web` 与 `admin-web` 的跨服务用户旅程。

## Prerequisites & 测试步骤

> 仅允许使用 Aspire 编排服务，禁止直接使用 Docker 命令；重跑测试需从步骤 1 重启 Aspire 实例，且**不要与 `tests/api` 并行跑在同一套服务上**。

```bash
# 1. 启动服务并等待就绪（项目根目录）
aspire start && aspire wait admin-web admin-api agent-api && aspire wait agent-web

# 2. 查看各服务 endpoint（端口由 Aspire 动态分配）
aspire describe agent-web
aspire describe admin-web
aspire describe agent-api
aspire describe admin-api
aspire describe controller-api

# 3. 填入实际端口执行测试
BASE_URL=http://localhost:<agent-web-port> \
ADMIN_WEB_URL=http://localhost:<admin-web-port> \
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
pnpm --dir tests/e2e test
```

## 执行命令与 Project 分组

`playwright.config.ts` 将 spec 拆分为互斥的 `isolated` 与 `serial` 两个 Project（配合 `src/global-setup.ts` 预归一化管理员凭据）：

| 命令 | 说明 | 并发策略 |
|------|------|----------|
| `pnpm --dir tests/e2e run test:smoke` | 仅跑 `{ tag: '@smoke' }` 标记的 P0 黄金路径 | `--workers=1` |
| `pnpm --dir tests/e2e run test:isolated` | 仅跑 `isolated` project（独立随机用户/租户隔离） | 默认 4 workers（可用 `E2E_WORKERS` 覆盖） |
| `pnpm --dir tests/e2e run test:serial` | 仅跑 `serial` project（登记在 `SERIAL_SPECS`） | 强制 `--workers=1` |
| `pnpm --dir tests/e2e test` | 先并行 `isolated`，再串行 `serial`（全量覆盖） | 混合 |
| `pnpm --dir tests/e2e run typecheck` | TypeScript 类型检查（`tsc --noEmit`） | - |

### Project 归属规则

- **`serial`（须登记入 `playwright.config.ts` 的 `SERIAL_SPECS`）**：全部 `admin-*.spec.ts`、绑定固定 mock 端口的 OAuth 用例、以及改写全局模型/规格/Redis 键/共享集合的用例。
- **`isolated`（默认）**：通过 `createFrontUser` / `registerUser` 创建独立用户与租户、不修改全局状态的 spec。
- 直接调用 `playwright test` 未指定 `--project=isolated` 时自动回落 `workers: 1`。

## 关键环境变量

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `BASE_URL` / `ADMIN_WEB_URL` | `agent-web` / `admin-web` 地址 | `http://localhost:35273` / 回落 `BASE_URL` |
| `API_URL` / `ADMIN_API_URL` | `agent-api` / `admin-api` GraphQL 地址 | `http://localhost:10001/graphql` / `10003/graphql` |
| `CONTROLLER_API_URL` / `CLOUD_CONTROLLER_URL` | `controller-api` / `cloud-controller` 地址 | `http://localhost:35273` / `10004` |
| `INTERNAL_API_TOKEN` | 前台开户与内部回调 Bearer token（缺省时开户回落 `adminCreateFrontUser`） | - |
| `MONGODB_URI` / `REDIS_URL` | 种子管理员重置与特定夹具直写（Aspire `rediss://` 需 CA 或 `NODE_TLS_REJECT_UNAUTHORIZED=0`） | - |
| `EVENT_CALLBACK_TOKEN` / `GITHUB_WEBHOOK_SECRET` | 工作流 PR 联动与回调验签（可选） | - |
| `E2E_WORKERS` | 覆盖 `isolated` 并行 worker 数 | `4` |

## 约束与约定

- **纯 UI 行为下沉至 L2**：不依赖真实后端/跨服务联动的纯交互校验优先落在 `apps/*/src/__tests__/`，E2E 聚焦真实跨服务旅程（详见 `docs/engineering/frontend-testing-architecture.md`）。
- **不维护手工用例清单**：禁止在本文件列举各 spec 的具体用例；直接按 `src/*.spec.ts` 检索。

## Related Rules

- [Common Rules](../../docs/engineering/common-rules.md)（含 Test Pitfalls）
- [Frontend Testing Architecture](../../docs/engineering/frontend-testing-architecture.md)
- [TDD Skill](../../.agents/skills/tdd/SKILL.md) | [Test Skill](../../.agents/skills/z-test/SKILL.md)
