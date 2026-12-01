---
description: Review 模块优化 API 集成测试 spec——sessionReviews statuses 过滤与 sessionTitle 补齐的用例清单与断言、零回归基线（T-API-SR1~15）、环境与数据准备、失败判定
type: Permanent
---

# Review 模块优化 - API 集成测试 Spec（spec-review-module-optimization-api）

**功能名称**: Review 模块优化（会话侧边栏 Review 待办收纳）
**关联 PRD**: `docs/product/draft/20261130-review-module-optimization.md`
**关联契约**: `proposal-review-module-optimization-contract.md`（断言口径唯一来源）
**Spec 版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-review-module-optimization`
**领域模型影响**: 无（测试 spec；被测口径见 `docs/knowledges/domain/50-会话与交互/`）

## 1. 范围

### 1.1 被测对象

| 对象 | 契约位置 | 本次动作 |
|---|---|---|
| `Query.sessionReviews(status, statuses, sessionId)` | `contracts/agent-session.graphql` | **增量**：`statuses` 过滤、互斥校验、上限口径、`sessionTitle` 补齐 |
| `Query.sessionReview(id)` | 同上 | **增量**：`sessionTitle` 补齐 |
| `Query.sessionFileContent` / `Mutation.submitSessionReview` | 同上 | 零回归 |
| `HomeOverview.sessionReviews` | `contracts/home.graphql` | 零回归（可见性判定数据源） |
| SSE `GET /api/user/stream`（`session_review_requested` / `session_review_updated`） | `contracts/agent-session.openapi.yaml` | 零回归 |
| 平台 MCP `agent-session-preview-tools.review`（创建/等待/回执） | `contracts/agent-session-websocket.md` §2.12.1 | 零回归 |

### 1.2 不在范围

- 前端收纳行交互（组件单测 T-RSEC* 与 E2E-RV* 覆盖）；
- 超时取消的进程内等待器细节（服务层单测 T-SR5 覆盖；本 spec 以独立短超时轮次 T-API-SR14 验证端到端语义）；
- admin-api / controller-api / cloud-controller（本次零变更）。

## 2. 环境

### 2.1 前置条件

```bash
# 项目根目录（只允许 Aspire 编排，禁止裸 docker 命令）
aspire start && aspire wait agent-api controller-api admin-api
aspire describe agent-api        # 取 http://localhost:10001
aspire describe controller-api   # 取 http://localhost:35273
aspire describe admin-api        # 取 http://localhost:10003
```

### 2.2 环境变量（执行 `tests/api` 时注入）

| 变量 | 值 | 必需 |
|---|---|---|
| `API_URL` | `http://localhost:10001/graphql` | ✅ |
| `ADMIN_API_URL` | `http://localhost:10003/graphql` | ✅ |
| `CONTROLLER_API_URL` | `http://localhost:35273`（**不带** `/graphql`） | ✅ |
| `INTERNAL_API_TOKEN` | Aspire 注入值（`createFrontUser` 开户唯一引导） | ✅ |
| `MONGODB_URI` | `aspire describe mongodb`（DB 断言：索引命中/上限口径/同租户造数） | ✅（SR11/SR16） |
| `MCP_REVIEW_TIMEOUT_MS` | `5000`（仅 T-API-SR14 独立轮次） | ⬜（单列轮次） |

### 2.3 运行命令

```bash
cd tests/api
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI='<mongodb-uri>' \
pnpm test -- session-review
```

执行纪律：套件串行（`fileParallelism: false` 既有配置）；与 tests/e2e 不并行；重跑必须从 §2.1 重新拉起 Aspire（`tests/api/AGENTS.md` 测试步骤）。

## 3. 数据准备

| 步骤 | 方式 | 说明 |
|---|---|---|
| 1. 造用户 | `tests/api/src/support/front-users.ts` `createFrontUser()`（`POST /internal/users` + `login`） | 用户 A/B（跨租户隔离）；SR16 另经 `/internal/tenants` 建团队租户并把 A/B 加成成员（同租户双成员，显式带 `x-workspace-id`）；缺 `INTERNAL_API_TOKEN` 时用例**显式报错**不静默跳过 |
| 2. 造会话 | 既有会话创建辅助（fake controller 接入） | 会话带 `title`（验证 `sessionTitle` 补齐）；另备 1 个将删除的会话（验证缺失回 `null`） |
| 3. 造 Review | fake controller `mcp:request` 中继调用 `agent-session-preview-tools` `tools/call review`（`{files:['src/app.ts'], summary}`） | 与线上发起链路同源（沿用 T-API-SR1 同法）；同会话可造多条（互不合并） |
| 4. 造终态四态 | `submitSessionReview`（`approve` / `reject` / `comment`）+ 关闭会话自动取消（`session_closed`）+ 短超时轮次（`timeout`） | 覆盖 APPROVED / REJECTED / COMMENTED / CANCELLED |
| 5. 清理 | 每用例独立用户/会话，互不串扰 | 用例间零共享状态 |

## 4. 用例清单与断言

> 断言文案均**逐字**比对（契约 §3.3）。GraphQL 经 `API_URL`，SSE 经 `GET /api/user/stream?token=…`（undici fetch 流式解析 `event: message` 行）。

### 4.1 零回归基线（既有用例，冻结重跑）

| 用例 | 场景 | 断言 |
|---|---|---|
| T-API-SR1 | MCP `review` 创建 | `sessionReviews` 含该条且 `status=PENDING`；`files` 与入参一致 |
| T-API-SR2 | 提交通过 | PENDING→APPROVED，`fileReviews`/`comment` 落库回读一致 |
| T-API-SR3 | 重复提交 | 报错文案逐字 `Review not found or already resolved` |
| T-API-SR4 | MCP 回执形态 | 等待唤醒后回执 `{file_reviews, comment, status: 'Approve'\|'Reject'\|'Comment'}` |
| T-API-SR5 | homeOverview 聚合 | `sessionReviews` PENDING 在前、总量上限 20；分支失败降级 `[]` |
| T-API-SR6 | 会话关闭自动取消 | PENDING 批量 CANCELLED（`cancelReason=session_closed`） |

### 4.2 新增用例（本次契约）

| 用例 | 场景 | 断言（判据） |
|---|---|---|
| T-API-SR7 | `sessionReviews(statuses: [PENDING])` 过滤 | ① 仅返回 PENDING；混入四态终态造数不出现在结果；② 排序 `createdAt` 倒序；③ 同会话多条逐条返回互不合并（对应 PRD「全部进行中的 Review 请求」） |
| T-API-SR8 | `sessionReviews(statuses: [APPROVED, REJECTED, COMMENTED, CANCELLED])` | ① 仅返回终态、PENDING 不出现；② 排序 `resolvedAt` 倒序（CANCELLED 同口径含 `resolvedAt`）；③ 四态齐备可区分（`status` 值逐条正确） |
| T-API-SR9 | `status` 与 `statuses` 同时给出 | 报错文案逐字 `Provide either status or statuses, not both`，`extensions.code=BAD_USER_INPUT`；`statuses: []` 等价无过滤（返回与无参调用一致） |
| T-API-SR10 | `sessionTitle` 补齐 | ① `sessionReviews` / `sessionReview(id)` 的 `sessionTitle` == 会话 `title`；② 删除会话后为 `null`；③ `homeOverview.sessionReviews` 口径不变（仍补齐） |
| T-API-SR11 | 上限口径 | ① 造 55 条终态 → `statuses` 过滤返回 50 条；② 造 25 条混合（含 PENDING）→ 无过滤调用返回 20 条且 PENDING 在前；③ 以 `MONGODB_URI` 复核查询走 `{userId,status,createdAt}` 索引（explain 命中，可选断言） |
| T-API-SR12 | 归属与多租户隔离（跨租户） | ① 用户 A 查询看不到用户 B 的 Review（列表 `[]`、详情 `null`）；② SSE 仅推送给归属用户（B 的 stream 无 A 的事件） |
| T-API-SR16 | 同租户跨用户隔离（团队工作区双成员） | ① 团队租户 T 的成员 A/B 均带 `x-workspace-id`（T 的全局工作区）请求；② A 在 T 下的 Review：A 列表可见，B 列表不含、详情 `null`、`submitSessionReview` 报逐字 `Review not found or already resolved`；③ A 仍可正常提交（归属校验未误伤） |
| T-API-SR13 | 会话关闭不计入待审查 | 关闭会话后 `sessionReviews(statuses: [PENDING])` 不含被取消条目；`statuses` 终态查询可见 CANCELLED（`cancelReason=session_closed`）；SSE `session_review_updated` 每条一次 |
| T-API-SR14 | 等待超时自动取消（独立轮次，`MCP_REVIEW_TIMEOUT_MS=5000`） | MCP `review` 等待约 5s 后回执 `{cancelled: true, reason: 'timeout'}`；条目 CANCELLED（`cancelReason=timeout`）；`statuses: [PENDING]` 不含该条 |
| T-API-SR15 | SSE 事件序列 | ① 创建 → `session_review_requested`（载荷 `review.id/status/files` 形态与 openapi 一致）；② 提交/取消 → `session_review_updated` 终态载荷；③ 事件仅归属用户可见、无跨用户泄露 |

### 4.3 断言实现提示

- **逐字文案**：`expect(err.message).toBe('Provide either status or statuses, not both')`（不使用 contains）。
- **SSE**：`fetch(`${API_BASE}/api/user/stream?token=…`)` 读 `ReadableStream`，按 `data:` 行 `JSON.parse` 归类 `type`；超时上限 30s。
- **上限口径**：批量创建走同一 fake controller 中继循环；`MONGODB_URI` 断言用 `sessionreviews` 计数对照。

## 5. 失败判定

| 判定 | 规则 |
|---|---|
| **用例失败** | 任一断言不满足即失败；错误文案不逐字一致即失败；排序/上限/过滤口径偏差即失败 |
| **套件失败** | 4.1 基线任一红 = **零回归破坏**（阻断发布）；4.2 任一红 = 契约未落地（阻断合并） |
| **环境失败** | 缺 `INTERNAL_API_TOKEN` / 服务未就绪 / fake controller 注册超时 → 显式报错终止（不静默 skip、不降级为通过）；重跑须从 §2.1 重建环境 |
| **跳过豁免** | 仅 T-API-SR14 允许在未注入短超时 env 的主轮中标注跳过；跳过必须在报告中显式列出，验收前须以独立轮次补跑通过 |
| **不稳定（flaky）** | 一律视为失败处理；禁止重试掩盖（竞态类时序问题按 `common-rules.md` Test Pitfalls 用 fake 延迟变体定位） |

## 6. 与方案文档的映射

| Spec 用例 | 上游方案引用 |
|---|---|
| T-API-SR7/8/9/11 | contract §3.2（增量冻结）、backend §5.2 实现点 1/3 |
| T-API-SR10 | contract §3.2 增量 2、backend §5.2 实现点 2 |
| T-API-SR12/13/15/16 | contract §3.5 鉴权与多租户边界、§3.4 零变更声明；SR16 覆盖同租户双成员（userId 主键），SR12 覆盖跨租户 |
| T-API-SR14 | contract §3.4 MCP `review` 长等待冻结、domain 50 评审状态机 |
| 全部 | qa §3 验收映射（F3/F5 链路）、infra §3.1 API 冒烟（同判据） |

## 7. 相关文档

- 契约：`proposal-review-module-optimization-contract.md`
- backend / qa：`proposal-review-module-optimization-backend.md`、`proposal-review-module-optimization-qa.md`
- 运行规范：`tests/api/AGENTS.md`（Aspire 步骤、env 表、串行纪律）
- 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（评审状态机、口径陷阱）
