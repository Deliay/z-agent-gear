---
description: Review 触发体验与评审背景透传打磨（#759）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖 SessionReview.summary 在 GraphQL/SSE/MCP 全链路透传与空值口径、cancelSessionReview（PENDING→CANCELLED/user_cancelled）与提交/超时/会话关闭的单终态 CAS、取消原因与等待器/MCP 回执一致、SSE 用户隔离、同租户跨用户与同用户跨租户隔离、归属边界与 20 条上限兼容
type: Permanent
---

# Review 触发体验与评审背景透传打磨 - API 集成测试 Spec（spec-review-experience-polish-api）

**功能名称**：Review 触发体验与评审背景透传打磨（Issue #759）
**关联 PRD**：[[../../product/draft/20261214-review-experience-polish.md]]
**关联实现计划**：[[20261214-feat-review-experience-polish.md]]
**关联技术提案**：[[../proposals/20261214-feat-review-experience-polish.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-14
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261214-review-experience-polish`
**领域模型影响**：无（测试规格）；被测口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`「评审状态机（SessionReview）」与 `01-聚合与实体.md`「SessionReview（sessionreviews）」。

> 本 spec 是 [[20261214-feat-review-experience-polish.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/review-experience-polish.test.ts` 落地 API-RXP1~18，夹具与 helper 收敛在 `review-experience-polish-support.ts`。
> 契约口径以 `contracts/agent-session.graphql`（本期增量 `SessionReview.summary`、`cancelSessionReview`）与 `contracts/agent-session.openapi.yaml`（SSE 载荷说明）为准；**本 spec 不引入契约变更**，只验证新契约/既有契约的输出正确性、状态机竞争与兼容读取。
> 测试底座复用 `tests/api/src/agent-api/session-review.test.ts`（fake controller + MCP relay + `openUserStream`）；**不要另写一套协议 mock**。前端展示（背景折叠、移动单屏、防呆、徽标）由 `T-RXP-WEB*` / `T-RXP-WEB-B*` 覆盖，不在本 spec。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| `summary` 查询 | `sessionReview(id)` / `sessionReviews(...)` / `homeOverview.sessionReviews` | PRD 功能点 2；提案 §3.1.1 |
| `summary` 事件 | 用户级 SSE `session_review_requested` / `session_review_updated` | PRD 功能点 1/2；提案 §3.2 |
| `summary` MCP 创建 | `agent-session-preview-tools.review(files, summary)` | PRD 功能点 2；提案 §2.3 |
| 空值/纯空白口径 | 同上 | PRD §3.5「未提供不占位」；D9 |
| 用户取消 | `cancelSessionReview(id)` | PRD 功能点 5；提案 §3.1.2 |
| 终态竞争 | 取消 × 提交 / 取消 × 会话关闭 | 提案 §3.1.2 / §3.3；D11 |
| 取消回执 | MCP `review` 等待器返回 `{cancelled:true,reason:'user_cancelled'}` | PRD 功能点 5；提案 §2.3 |
| 鉴权/租户 | 他人评审、无 token、非法 id | PRD §4.2；提案 §3.4 |
| 同租户/跨租户 | 团队工作区 `x-workspace-id` 下同租户成员互斥；同一用户个人租户上下文与团队租户上下文隔离 | PRD §4.2；提案 §3.4；领域模型口径陷阱 #9 |
| 兼容读取 | 历史行无 `summary`；列表上限 20 | 提案 §4.1；D7 |

### 1.2 不在本 spec 范围

- 桌面评审背景折叠、提交防呆、批注汇总、取消确认弹窗、轮询停止、文件树折叠、标签编号——由实现计划 §5 的 `T-RXP-WEB4~9` 覆盖。
- 移动端单屏评审、移动端引导条、375px 溢出——由 `T-RXP-WEB11~13` 与 `T-RXP-WEB-B2/B3` 覆盖。
- SSE 收口为 `MainLayout` 单连接、事件总线分发——由 `T-RXP-WEB16~19` 覆盖（前端内部实现，不是服务端协议）。
- 30 分钟超时与用户取消的精确竞争——服务端单测 `T-RXP5` 用 fake timers 覆盖；本 spec 不等待 30 分钟，也不假设 `MCP_REVIEW_TIMEOUT_MS` 可注入。
- Agent 侧 Review 生成质量、文件解析策略、通知渠道投递。
- `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` / `admin-web`——本期零改动，不在范围。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api controller-api

# 查看 endpoint
aspire describe agent-api
aspire describe controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/review-experience-polish.test.ts
```

- `tests/api` 已强制串行（`fileParallelism: false`），**禁止**与 `tests/e2e` 并行跑在同一套服务上（common-rules Test Pitfalls）。
- 本 spec 每个用例独立用户 + 独立 fake controller + 独立会话；仅「竞争」用例内部多步承接，不跨用例依赖。
- 真实 agent 不参与：会话由 fake controller 的 `acp:start` 回执拉起；MCP `review` 经 `mcp:request` relay 调用，与线上同源。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址 |
| `CONTROLLER_API_URL` | 必需 | controller-api 基础地址（不带 `/graphql`），fake controller 注册与 MCP relay |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser()` 开户 + `POST /internal/tenants` / `POST /internal/tenants/{id}/members` 团队租户夹具；缺省整套显式失败 |
| `MONGODB_URI` | **核心用例必需** | 直读 `sessionreviews`（终态/原因断言）、直写历史行与 20 条上限夹具；缺省时相关用例显式 `skip` 并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 可选 | 仅在需要观察 `session:review` 旁路/SSE 分发时使用；本 spec 的断言以 GraphQL/SSE/DB 为准 |
| `MCP_REVIEW_TIMEOUT_MS` | 不需要 | 不等待 30 分钟，不依赖超时注入 |
| `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` / `HARNESS_ENABLED` | 不需要 | 不涉及供应商凭据、Webhook 与云电脑 |

### 2.3 helpers（置于 `review-experience-polish-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `registerFakeController(token, tag)` | 复用 `session-review.test.ts` 样板：注册控制器、回执 `acp:start`、记录 `mcpEndpoint.token`、提供 `callTool` | 全部 |
| `createProjectFixture(token, tag)` | `createControllerKey` → fake controller 注册 → `createWorkspace(path=/tmp/...)` → `createSession` → `awaitAcpStart`，返回 `{controllerId, workspaceId, sessionId, socket}` | 全部 |
| `callReviewTool(fixture, args, timeoutMs)` | `mcp:request` 调 `agent-session-preview-tools.review`，返回 `{httpStatus, body}` | API-RXP1/3/6/10/14 |
| `parseToolResult(body)` | 取 `result.content[0].text` 并 `JSON.parse` | API-RXP6/14 |
| `gqlJson(query, vars, token, workspaceId?)` | GraphQL POST；`workspaceId` 非空时附 `x-workspace-id`（复用 `session-review.test.ts` 的 `gqlRequest`/`gqlJson`） | API-RXP17~18 及所有团队上下文查询 |
| `internalApi(path, method, body?)` | `Authorization: Bearer INTERNAL_API_TOKEN` 调 `/internal/tenants` 与 `/internal/tenants/{id}/members` | API-RXP17~18 |
| `createTeamWithMembers(usernames, role?)` | 建团队租户 + 批量加成员，返回 `{teamId, teamGlobalId}`；角色默认 `admin`（复用 T-API-SR16 样板） | API-RXP17~18 |
| `queryReview(token, id, workspaceId?)` | `sessionReview(id){ id sessionId files summary status fileReviews comment cancelReason createdAt resolvedAt }` | 全部 |
| `queryReviews(token, vars, workspaceId?)` | `sessionReviews(status,statuses,sessionId)` 同字段集 | API-RXP2/11/15/17/18 |
| `queryHomeReviews(token, workspaceId?)` | `homeOverview{ sessionReviews{ id sessionId sessionTitle files summary status cancelReason resolvedAt } }` | API-RXP2/15/17/18 |
| `submitReview(token, id, input, workspaceId?)` | `submitSessionReview` mutation | API-RXP8/9 |
| `cancelReview(token, id, workspaceId?)` | `cancelSessionReview(id)` mutation | API-RXP6~10/12/13/17/18 |
| `openStream(token)` | 复用 `support/user-stream.ts` 的 `openUserStream` | API-RXP1/6/8/16/17 |
| `waitForReview(fn, timeoutMs, label)` | 轮询 GraphQL/DB 直到条件成立；超时抛错 | 全部 |
| `readReviewDoc(id)` | `mongoose.connection.db.collection('sessionreviews').findOne(...)` | 终态/原因/`summary` 事实源 |
| `seedReviewDoc(overrides)` | 直写 `sessionreviews`（历史行缺 `summary`、21 条上限、指定终态）；仅在正常入口无法构造时使用 | API-RXP4/15 |
| `sleep(ms)` | 仅用于负向 SSE 隔离断言的短等待（≤2s） | API-RXP16 |

> 通用约定：GraphQL 先断言 `errors` 为空再取 `data`；错误用例断言 `errors[0].message` 包含契约文案；DB 是事实源，GraphQL 是输出；SSE 用 `stream.next(predicate, 10_000)`，**超时即失败**，不用固定 sleep 替代等待。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 A / B | `createFrontUser()` ×2（独立 token） | 全部；越权/SSE 隔离用 B 访问/监听 A |
| F2 | fake controller + 项目工作区 + 会话 | `createProjectFixture`：`createControllerKey` → socket `register` → `createWorkspace` → `createSession` → 回执 `acp:start`，记录 MCP token | 全部 |
| F3 | MCP Review | `callReviewTool({files:['src/a.ts','README.md'], summary})`；同步长等待，调用方按需 `Promise` 持有 | API-RXP1/3/6/10/14 |
| F4 | 用户 SSE | `openStream(tokenA)` / `openStream(tokenB)`；连接建立后先消费 `ready`（可忽略心跳） | API-RXP1/6/8/16 |
| F5 | 历史行 | `seedReviewDoc({ summary: 缺省, status:'PENDING', userId/sessionId/controllerId/tenantId })` | API-RXP4 |
| F6 | 20 条上限 | `seedReviewDoc` ×21（同一用户，PENDING，`createdAt` 递增） | API-RXP15 |
| F7 | 团队租户 + A/B 双成员 | `createTeamWithMembers([A.username,B.username],'admin')`；A 的团队 Review #1 直写 `tenantId=teamId`（模拟 MCP 团队链路，文件 `team-scope.ts`），查询/取消带 `x-workspace-id: teamGlobalId` | API-RXP17 |
| F8 | 同一用户双租户上下文 | 复用 F7 的团队租户与成员，**另建团队 Review #2**（文件 `cross-tenant.ts`，A `userId` + `teamId`）；A 不带 `x-workspace-id`（个人租户上下文）与带 `teamGlobalId` 两种调用对比 | API-RXP18 |

> 团队租户夹具注意：`sessionreviews` 无 `workspaceId`、不挂 workspace-scope 插件；`x-workspace-id` 只用于建立 `applyTenantScope` 的当前租户上下文。归属仍以 `userId` 为主键，**不可**用 `actorFilter`（无工作区上下文时退化为空过滤）。

> 构造纪律：**写业务状态必须走真实入口**（MCP `review` / `cancelSessionReview` / `submitSessionReview` / `closeSession`）；直写仅用于「历史行缺字段」「>20 条上限」这类正常入口成本过高的夹具，并在断言中注明模拟的是同一字段语义。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**`summary` 不得丢失/被二次转义**、**纯空白 `summary` 必须为 null**、**取消只能作用于 PENDING**、**取消与提交/会话关闭竞争时只能有一个终态**、**SSE/等待器/MCP 回执原因必须与 DB 终态一致**、**他人评审不可见/不可取消**、**同租户其他成员不可见/不可取消**、**同一用户跨租户上下文不得越权读写**、**无 token 不可调用**、**历史行缺 `summary` 不报错**、**`homeOverview.sessionReviews` 仍为 PENDING 优先且不超过 20**。

### 4.1 `summary` 全链路（API-RXP1~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RXP1 | MCP 创建携带 `summary` | F4 打开 A 的 SSE；F3 调 `review({files:['src/a.ts','README.md'], summary:'本次修改了鉴权中间件与错误码，请重点看 token 刷新路径'})`（不等结果） | `session_review_requested` 事件 `data.review` 含 `sessionId=fixture.sessionId`、`files` 两项、`summary` 逐字一致、`status='PENDING'`；随后 `sessionReview(id)` 返回同值；DB `sessionreviews.summary` 同值 |
| API-RXP2 | 列表/首页透传 | 用 API-RXP1 的数据查 `sessionReviews(status:PENDING, sessionId)` 与 `homeOverview.sessionReviews` | 两条查询均含 `summary` 且逐字一致；`sessionTitle` 仍为派生值；首页 PENDING 在前 |
| API-RXP3 | 纯空白/空串 `summary` | 分别以 `summary:'   '`、`summary:''`、省略 `summary` 创建 3 条 | 3 条查询均 `summary=null`；SSE 事件 `summary=null`；无空白说明条数据（前端不占位由 L2 覆盖） |
| API-RXP4 | 历史行无 `summary` | F5 直写一条缺 `summary` 的 PENDING → `sessionReview(id)` | `summary=null`、查询不报错；其它字段正常 |
| API-RXP5 | 终态 SSE 携带 `summary` | 对 API-RXP1 的 Review 提交 `approve`（`comment:'ok'`） | `session_review_updated` 的 `data.review` 含 `summary` 原值、`status='APPROVED'`、`fileReviews/comment/resolvedAt`；DB 同值 |

### 4.2 用户取消（API-RXP6~9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RXP6 | 取消成功 + SSE + MCP 回执 | 打开 A 的 SSE；F3 `callReviewTool({files:['src/a.ts']})` 持有 Promise；`waitForReview(PENDING)` 后 `cancelSessionReview(id)` | mutation `data.cancelSessionReview` 为 `status='CANCELLED'`、`cancelReason='user_cancelled'`、`resolvedAt` 非空、`fileReviews=null`；`session_review_updated` 事件同值；DB 同值；MCP Promise 返回 `{cancelled:true,reason:'user_cancelled'}` 且 `isError` 缺省 false |
| API-RXP7 | 重复取消 | 对 API-RXP6 的 Review 再次 `cancelSessionReview(id)` | `errors[0].message` 含 `Review not found or already resolved`；DB 仍单条 `CANCELLED/user_cancelled`，`resolvedAt` 不变（不二次写入） |
| API-RXP8 | 提交后取消 | 新建 PENDING → `submitSessionReview(approve)` → `cancelSessionReview(id)` | 提交成功 `APPROVED`；取消报统一文案；DB 保持 `APPROVED`、`cancelReason=null`；不产生 `user_cancelled` 覆盖 |
| API-RXP9 | 取消后提交 | 新建 PENDING → `cancelSessionReview(id)` → `submitSessionReview(comment)` | 取消成功 `CANCELLED/user_cancelled`；提交报统一文案；DB 保持 `CANCELLED`、`fileReviews/comment` 未被写入 |

### 4.3 终态竞争与一致性（API-RXP10~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RXP10 | 取消 × 会话关闭竞争 | 每轮独立 fixture：MCP `callReviewTool` 持有 Promise → `waitForReview(PENDING)` **且确认 MCP 仍挂起** → 打开 SSE → 并发 `cancelSessionReview(id)` 与 `closeSession(sessionId)`（`Promise.allSettled`）；重复 5 次 | 每次 DB 只有一个终态且 `status='CANCELLED'`；`cancelReason ∈ {'user_cancelled','session_closed'}`；**短窗口（2s）内不得收到第二条 `session_review_updated` 且 `cancelReason` 与首条不同**；SSE 首末事件、MCP `reason`、DB `cancelReason` 三者一致；若取消 mutation 失败，错误文案统一，且不得出现「DB=user_cancelled、回执=session_closed」错配 |
| API-RXP11 | 会话关闭的普通收敛不回归 | 新建 2 条 PENDING（不同文件）→ `closeSession(sessionId)` | 两条均 `CANCELLED/session_closed`；`homeOverview.sessionReviews` 不再含 PENDING；`sessionReviews(status:PENDING)` 为空；无 `user_cancelled` 误写 |

> 说明：30 分钟超时与取消的精确竞争由服务端单测 `T-RXP5` 用 fake timers 覆盖；本 spec 不等待 30 分钟，避免慢用例与不稳定。

### 4.4 鉴权、租户与错误口径（API-RXP12~14）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RXP12 | 他人评审不可取消/不可见 | A 创建 PENDING；B 调 `cancelSessionReview(id)` 与 `sessionReview(id)` | 取消报 `Review not found or already resolved`；`sessionReview` 返回 `null`；`sessionReviews`/`homeOverview` 不含该 id；DB 仍 `PENDING`（B 零写入） |
| API-RXP13 | 无 token / 非法 id | 无 Authorization 调 `cancelSessionReview`；带 token 调 `cancelSessionReview(id:'not-an-object-id')` | 无 token 报 `Not authenticated`；非法 id 报 `Review not found or already resolved`；均零写入 |
| API-RXP14 | 取消不改写既有内容 | 新建 PENDING（`summary` 非空），直接取消 | DB `summary` 保留原值；`fileReviews` 仍 `null`；`comment` 仍 `null`；取消只写 `status/cancelReason/resolvedAt` |

### 4.5 兼容与上限（API-RXP15~16）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RXP15 | 20 条上限与 PENDING 优先 | F6 直写 21 条 PENDING；查 `sessionReviews()` 与 `homeOverview.sessionReviews` | 两者均返回 20 条；全部 `status='PENDING'`；`summary` 可空但字段存在；不因新增字段破坏上限/排序 |
| API-RXP16 | SSE 用户隔离 | B 打开 SSE；A 创建 Review | B 在 2s 内**收不到** `session_review_requested` 且 `data.review.id` 为 A 的该条；A 能收到；B 的连接保持可接收后续 heartbeat/事件（不断言关闭） |

### 4.6 同租户与跨租户隔离（API-RXP17~18）

> 前置：F7 团队租户 + A/B 双成员；A 的 Review 直写 `tenantId=teamId`（模拟 MCP 团队链路）。所有团队上下文调用带 `x-workspace-id: teamGlobalId`。**禁止**用 `actorFilter` 判定（无工作区上下文时退化为空过滤）。

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RXP17 | 同租户跨用户不可取消 | 打开 A/B 的 SSE；① A 带 `teamGlobalId` 查 `sessionReview(id)`/`sessionReviews` → 可见；② B 带 `teamGlobalId` 查同 id → `sessionReview=null`、列表不含；③ B 带 `teamGlobalId` 调 `cancelSessionReview(id)`；④ A 带 `teamGlobalId` 调 `cancelSessionReview(id)` | ① A 正控制可见（证明租户上下文生效）；②③ B 详情不可见、取消报 `Review not found or already resolved`，DB 仍 `PENDING`（B 零写入）；④ A 取消成功 `CANCELLED/user_cancelled`；B 的 SSE 在 2s 内无该 review 的 `session_review_updated`（A 的流收到） |
| API-RXP18 | 同用户跨租户隔离 | 使用 F8 的团队 Review #2：① A 不带 `x-workspace-id`（个人租户上下文）查 `sessionReview(id)`/`sessionReviews`；② A 不带 `x-workspace-id` 调 `cancelSessionReview(id)`；③ A 带 `teamGlobalId` 查同 id；④ A 带 `teamGlobalId` 调 `cancelSessionReview(id)` | ①② 个人租户上下文下详情 `null`/列表不含、取消报统一文案，DB 仍 `PENDING`（零写入）；③ 团队上下文可见；④ 团队上下文取消成功 `CANCELLED/user_cancelled`；证明 `tenantId` 是隔离辅助而非可绕过 `userId` 归属 |

## 5. 失败判定

任一条件成立即判失败：

1. GraphQL 返回非空 `errors`（错误用例除外），或 `data` 缺失/字段形状与契约不符。
2. SSE 事件在超时（10s）内未到达，或 `data.review` 缺 `id/sessionId/status`，或 `summary` 与 DB 不一致。
3. 取消后 DB 不是 `CANCELLED + user_cancelled + resolvedAt`，或重复取消/终态后取消未返回统一文案。
4. 取消 × 会话关闭后 DB 出现第二个终态、`cancelReason` 与 SSE/MCP 回执不一致，或出现「DB=user_cancelled、回执=session_closed」。
5. MCP `review` 在用户取消后未返回 `{cancelled:true,reason:'user_cancelled'}`，或等待超过用例超时（建议 30s）。
6. 他人/无 token 可取消或读取到评审（越权）。
7. 同租户成员 B 能读到/取消 A 的团队 Review，或同一用户不带团队 `x-workspace-id` 时仍能读写团队 Review（租户隔离失效）。
8. 历史行缺 `summary` 导致查询报错，或纯空白 `summary` 未归一为 `null`。
9. `sessionReviews` / `homeOverview.sessionReviews` 超过 20 条或 PENDING 排序被破坏。
10. 直接写 DB 的夹具未标注原因，或用直写替代本可正常构造的业务状态（测试失真）。

## 6. 执行顺序与清理

1. `beforeAll`：创建用户 A/B；`createProjectFixture` 注册 fake controller 与项目会话；打开 A/B SSE 并消费 `ready`。
2. 按 §4 顺序执行：`summary` 链路 → 取消 → 竞争 → 鉴权 → 兼容 → 同/跨租户；共享 fixture 的用例在用例内承接，跨用例用独立用户/会话，禁止顺序依赖。`API-RXP17` 与 `API-RXP18` 使用**两条独立团队 Review**（F7/F8），互不依赖终态。
3. 每条用例结束：关闭本次打开的 SSE、取消挂起的 MCP `review`（若仍等待，关闭会话触发 `cancelBySession` 收敛）、`socket.close()`。
4. `afterAll`：关闭 A/B 流与 fake controller socket；不删除用户/工作区（与其他 API 套件一致，依赖独立用户前缀隔离）。
5. 串行执行：`tests/api` 全量 `fileParallelism: false`；本 spec 单独运行时也应保持串行语义。

## 7. 相关文档

- 关联实现计划：[[20261214-feat-review-experience-polish.md]]
- 关联技术提案：[[../proposals/20261214-feat-review-experience-polish.md]]
- 关联 PRD：[[../../product/draft/20261214-review-experience-polish.md]]
- 既有 API 套件：`tests/api/src/agent-api/session-review.test.ts`（MCP relay / fake controller / 会话关闭收敛样板）
- 测试底座：`tests/api/src/support/user-stream.ts`（用户级 SSE 读取器）
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 工程规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-testing-architecture.md]]
