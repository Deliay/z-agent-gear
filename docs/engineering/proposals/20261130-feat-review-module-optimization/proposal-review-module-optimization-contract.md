---
description: Review 模块优化契约方案——冻结会话侧边栏 Review 收纳需求所依赖的 API 契约（GraphQL / SSE / MCP review 工具 / 错误码 / 鉴权与多租户边界），并定义 sessionReviews 的 statuses 过滤与 sessionTitle 补齐两处增量
type: Permanent
---

# Review 模块优化 - 技术提案（contract）

**功能名称**: Review 模块优化（会话侧边栏 Review 待办收纳）
**关联 PRD**: `docs/product/draft/20261130-review-module-optimization.md`
**技术提案版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-review-module-optimization`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（对外契约/口径陷阱补查询口径事实）、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`（SessionReview 查询派生字段注记）；聚合、状态机、权限与上下文边界均无变化，`02-上下文地图.md` 不改

## 1. 概述

### 1.1 背景

Issue [#649](https://github.com/Deliay/z-agent-gear/issues/649) 要求把会话侧边栏的 Review 待办由「常驻置顶区块」改为与「已归档」一致的底部折叠收纳行：仅有待审查时出现、默认收起、无数量徽标、展开按需加载、待审查清零即隐藏。上游产品方案见 `docs/product/draft/20261130-review-module-optimization.md`。

本方案是五个角色（contract / backend / frontend / infra / qa）的**共同输入**：冻结本需求触达的全部 API 契约，前后端实现均以本文件为准；与实现冲突时以本文件裁决，改动须先改本文件。

### 1.2 目标

1. 冻结本需求依赖的 GraphQL / SSE（OpenAPI）/ MCP `review` 工具契约现状（基线零漂移）；
2. 定义并冻结两处最小契约增量：`Query.sessionReviews` 的 `statuses` 过滤参数、`SessionReview.sessionTitle` 查询补齐；
3. 明确错误码逐字文案、鉴权与多租户可见性边界，作为后端实现、API 集成测试（`spec-review-module-optimization-api.md`）与前端消费的唯一口径。

### 1.3 范围

**做**：`contracts/agent-session.graphql` 两处增量（`sessionReviews` 参数、`SessionReview.sessionTitle` 注释口径）与本契约文档。
**不做**：SSE 事件结构、`contracts/agent-session.openapi.yaml`、`contracts/home.graphql`、MCP `review` 工具语义、`submitSessionReview` / `sessionFileContent` 行为、数据模型与索引——全部保持冻结（理由见 §3.4）。

## 2. 技术架构

### 2.1 契约依赖图

```mermaid
graph TD
    subgraph 契约面
        GQL["contracts/agent-session.graphql<br/>SessionReview 族 / Query.sessionReviews*"]
        HOME["contracts/home.graphql<br/>HomeOverview.sessionReviews"]
        SSE["contracts/agent-session.openapi.yaml<br/>GET /api/user/stream"]
        MCP["contracts/agent-session-websocket.md §2.12.1<br/>平台 MCP agent-session-preview-tools.review"]
    end
    FE[agent-web 会话侧边栏 Review 收纳行] -->|可见性判定| HOME
    FE -->|展开按需拉取| GQL
    FE -->|状态实时同步| SSE
    AGENT[Agent 会话内 review 工具] --> MCP
    MCP -->|创建 PENDING + 唤醒等待器| GQL
    GQL -->|终态回写| MCP
    GQL -.->|session_review_requested / updated| SSE
```

### 2.2 契约文件清单

| 契约文件 | 本次动作 | 说明 |
|---|---|---|
| `contracts/agent-session.graphql` | **增量** | `Query.sessionReviews` 新增 `statuses`；`SessionReview.sessionTitle` 注释口径修订 |
| `contracts/home.graphql` | 冻结 | `HomeOverview.sessionReviews` 语义（PENDING 在前、总量 20、降级 `[]`）不变 |
| `contracts/agent-session.openapi.yaml` | 冻结 | `GET /api/user/stream` 事件族不变 |
| `contracts/agent-session-websocket.md` | 冻结 | §2.12.1 MCP `review` 长等待与路由表不变 |

## 3. API 设计（契约冻结）

### 3.1 GraphQL：SessionReview 族（冻结基线）

```graphql
enum SessionReviewStatus { PENDING APPROVED REJECTED COMMENTED CANCELLED }
enum SessionReviewAction { approve reject comment }

type SessionReview {
  id: ID!
  sessionId: ID!
  files: [String!]!          # 仅 path；≤50，越界剔除、去重
  sessionTitle: String       # 查询派生，见 §3.2
  status: SessionReviewStatus!
  fileReviews: JSON          # {file: ReviewComment[]}；PENDING/CANCELLED 为 null
  comment: String
  cancelReason: String       # timeout | session_closed
  createdAt: String!
  resolvedAt: String         # 终态时间（含 CANCELLED）
}

input SubmitSessionReviewInput {
  fileReviews: JSON!
  comment: String
  status: SessionReviewAction!   # approve→APPROVED / reject→REJECTED / comment→COMMENTED
}
```

冻结的 Query / Mutation 语义：

| 操作 | 语义（冻结） |
|---|---|
| `sessionReview(id: ID!): SessionReview` | 单条；非本人 / 不存在 / 非法 ObjectId 一律 `null`（不泄露存在性） |
| `sessionReviews(status: SessionReviewStatus, sessionId: ID): [SessionReview!]!` | 列表；排序 PENDING 在前（`createdAt` 倒序）、终态按 `resolvedAt` 倒序；上限 20 |
| `sessionFileContent(sessionId: ID!, path: String!): SessionFileContent!` | 只读会话允许；路径限定会话 worktreePath ?? cwd 之内 |
| `submitSessionReview(id: ID!, input: SubmitSessionReviewInput!): SessionReview!` | PENDING→终态 CAS，重复提交报错（见 §3.3） |

### 3.2 契约增量（本次变更，逐字冻结）

**增量 1：`Query.sessionReviews` 增加 `statuses` 过滤**

```graphql
sessionReviews(status: SessionReviewStatus, statuses: [SessionReviewStatus!], sessionId: ID): [SessionReview!]!
```

- `statuses` 可选；命中条件为 `status ∈ statuses`（去重后按集合语义求值，空数组等价于无过滤）。
- **互斥**：`status` 与 `statuses` 同时给出时拒绝，错误文案逐字 `Provide either status or statuses, not both`，`extensions.code = BAD_USER_INPUT`。
- **上限口径**：按 `statuses` 过滤时上限 **50**；不带 `statuses` 的既有调用维持 **20** 不变（冻结）。排序口径不变。
- 用途：侧边栏 Review 收纳行展开时按「待审查 / 已审查」两组按需拉取（前端单文档别名双查询，见 backend/frontend 方案）。

**增量 2：`SessionReview.sessionTitle` 查询补齐**

- 契约注释由「HomeOverview 聚合时补齐，其余查询为 null」修订为：**`homeOverview.sessionReviews`、`sessionReview(id)`、`sessionReviews` 三类查询统一补齐**（批量回填 `Session.title`；会话已删除或不可见时为 `null`），其余派生场景（MCP 回执、SSE 载荷）不含 `sessionTitle`、维持现状。
- 用途：收纳行展开列表展示「所属会话」，不再依赖 homeOverview 聚合补数。

### 3.3 错误码（逐字文案，冻结）

| 场景 | 文案（逐字） | extensions.code | 触发点 |
|---|---|---|---|
| `submitSessionReview` CAS 未命中（重复提交 / 已取消） | `Review not found or already resolved` | — | `SessionReviewService.submit` |
| `sessionReviews` 同时给出 `status` 与 `statuses` | `Provide either status or statuses, not both` | `BAD_USER_INPUT` | resolver 入参校验（**新增**） |
| `sessionFileContent` 会话非本人 / 不存在 | `Session not found` | — | resolver 归属校验 |
| `sessionFileContent` 路径越界 | `path out of session workspace` | `BAD_USER_INPUT` | 路径守卫 |
| `sessionFileContent` 控制器离线 / 读取超时 | `Controller offline or file read timeout` | — | fs:read-file 轮询超时 |
| `sessionReview(id)` / `sessionReviews` 非本人 | 不报错：`null` / `[]` | — | 归属过滤 |

### 3.4 零变更声明（冻结，禁止顺手扩散）

| 契约面 | 冻结内容 |
|---|---|
| SSE 事件 | `session_review_requested`（创建）/ `session_review_updated`（提交/超时/会话关闭终态）载荷 `{ review: {...} }` 结构不变；推送目标仍为 Review 归属用户（`pushToUser`） |
| OpenAPI | `GET /api/user/stream`（`contracts/agent-session.openapi.yaml`）不变 |
| `contracts/home.graphql` | `HomeOverview.sessionReviews`（PENDING 在前、上限 20、单分支降级 `[]`）不变——它是收纳行**可见性判定**与首页关注列表、ActivityRail 徽标的既有数据源 |
| MCP `review` 工具 | 入参 `files`（≤50、越界剔除、去重）、`summary`；回执 `{file_reviews, comment, status: 'Approve'\|'Reject'\|'Comment'}` 与取消回执 `{cancelled: true, reason}` 不变；长等待 `MCP_REVIEW_TIMEOUT_MS`（默认 1 800 000 ms）不变 |
| `submitSessionReview` / `sessionFileContent` | 行为与错误文案不变 |
| 数据模型 / 索引 / 迁移 | **无字段/索引变更**；复用迁移 023 的 `{userId,status,createdAt}`、`{sessionId,status}`；新增 1 个幂等数据回填迁移 `033-session-review-tenant-backfill`（仅对齐存量 `tenantId`，不改字段/索引/可见性） |

### 3.5 鉴权与多租户边界（冻结）

```mermaid
flowchart LR
    U[登录用户 token] --> A[GraphQL runWithRequestAuth]
    A --> W{x-workspace-id 上下文?}
    W -->|有| O["userOwnedFilter(userId)<br/>{ userId, tenantId: 当前租户 }"]
    W -->|无| F["{ userId }<br/>tenant-scope 注入 tenantId=userId"]
    O --> DB[(sessionreviews<br/>userId 为主键、tenantId 辅助隔离)]
    F --> DB
    DB --> SSE["SSE pushToUser(userId)<br/>仅本人事件流"]
```

- 所有 SessionReview 读写按 **`userId` 为主键** + 当前 `tenantId` 为辅（`userOwnedFilter`）过滤：有工作区上下文时 `{ userId, tenantId }`，无上下文 `{ userId }`（模型级 `applyTenantScope` 注入 `tenantId=userId`）。**禁止仅按 `tenantId` 过滤**（会放大为同租户成员互见）；本次**不新增也不放宽**任何可见性规则。
- SSE `/api/user/stream` 按用户签发与推送，`session_review_*` 事件不会跨用户泄露。
- MCP `review` 工具创建链路沿用「会话归属校验 → userId 取会话归属用户」，并显式继承会话 `tenantId` 落库；读写归属仍以 `userId` 为准，Review 可见范围与现状一致（PRD §4.2）。

## 4. 数据模型

无字段/索引变更。`sessionreviews` 集合字段、索引（迁移 023）与状态机（PENDING → APPROVED / REJECTED / COMMENTED / CANCELLED）全部冻结，详见 `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`。`sessionTitle` 为**查询派生字段**（不落库）。新增迁移 033 为幂等数据回填（对齐存量 `sessionreviews.tenantId` 与 `sessions.tenantId`），不改字段/索引。

## 5. 技术实现方案（契约侧）

1. `contracts/agent-session.graphql`：按 §3.2 改写 `sessionReviews` 签名与 `SessionReview.sessionTitle` 注释；同步手写 schema 双写（`servers/agent-api/src/graphql/schemas/session.ts`），由既有契约守卫测试（`servers/agent-api/src/graphql/schemas/session.test.ts` 族）扩展断言防漂移。
2. 前端消费口径（写入 frontend 方案）：
   - 可见性：`homeOverview.sessionReviews` 存在 `status === 'PENDING'` 即展示收纳行（PENDING 在前的排序保证该判定不受 20 条上限影响）；
   - 展开列表：`sessionReviews(statuses: [PENDING])` + `sessionReviews(statuses: [APPROVED, REJECTED, COMMENTED, CANCELLED])` 单文档别名双查询、`skip: !open` 按需拉取。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D1 列表按需口径 | 复用 `homeOverview.sessionReviews` 直接渲染展开列表（零请求） | 展开时独立懒加载 `sessionReviews(statuses)` | **B** | PRD §4.1 明确「展开时才获取 Review 列表（与已归档分组同口径）」；独立查询可完整承载「全部进行中」并刷新保鲜 |
| D2 分组过滤 | 前端 5 个单 status 别名查询 | `statuses` 数组参数一次过滤 | **B** | 一次往返、语义直给；新增参数可选，旧调用零影响 |
| D3 可见性信号 | 新增 `sessionReviewSummary { pendingCount }` | 复用 `homeOverview.sessionReviews` 的 PENDING 存在性 | **B** | 该聚合已随首页/侧边栏单次加载（服务 ActivityRail 徽标与首页关注列表），再加摘要字段是冗余请求；PENDING 在前排序使存在性判定可靠 |
| D4 `sessionTitle` 补齐范围 | 仅 `sessionReviews` 列表 | `sessionReview(id)` 与 `sessionReviews` 一致补齐 | **B** | 单一契约口径（三类查询统一补齐），避免「同类型字段一处有值一处恒 null」的消费歧义 |
| D5 上限口径 | 全部维持 20 | `statuses` 过滤 50、其余 20 | **B** | 验收要求「展开后待审查列表包含全部进行中的 Review 请求」，50 为完整与载荷的平衡点；既有调用 20 冻结零回归 |
| D6 `status`/`statuses` 共存 | 静默取交集 | 显式拒绝 `BAD_USER_INPUT` | **B** | 静默语义会产生「过滤条件成谜」的隐性 bug，显式报错可测可控 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 SessionReview 领域服务与 SSE 通道 | 无新依赖 |
| 约束 | 契约与手写 schema 双写 + 守卫测试 | `contracts/agent-session.graphql` 与 `graphql/schemas/session.ts` 必须同改 |
| 约束 | 发布顺序：先 agent-api 后 agent-web | 新前端依赖 `statuses` 参数，旧后端会拒绝该参数（见 infra 上线单） |

## 7. 项目结构

```
contracts/
├── agent-session.graphql          # 增量：sessionReviews statuses / sessionTitle 注释
├── home.graphql                   # 冻结
├── agent-session.openapi.yaml     # 冻结
└── agent-session-websocket.md     # 冻结
docs/engineering/proposals/20261130-feat-review-module-optimization/
├── proposal-review-module-optimization-contract.md   # 本文件（共同输入）
├── proposal-review-module-optimization-backend.md
├── proposal-review-module-optimization-frontend.md
├── proposal-review-module-optimization-infra.md
├── proposal-review-module-optimization-qa.md
└── spec-review-module-optimization-api.md            # API 集成测试 spec
```

## 8. 测试策略

契约侧由 `spec-review-module-optimization-api.md`（API 集成测试）与 schema 守卫单测承载：

- 契约- schema 双写守卫：`session.test.ts` 族扩展 `statuses` 参数断言（防漂移）；
- 错误文案逐字断言：`Provide either status or statuses, not both`；
- 详细用例映射见 QA 方案与 API spec。

## 9. 验收标准

- [x] 本需求 API 契约全部冻结并可独立评审（§3）
- [x] 增量参数向后兼容：不带 `statuses` 的既有查询行为逐字节不变（上限 20、排序、归属）
- [x] 错误码、鉴权与多租户边界逐字明确（§3.3、§3.5）
- [x] 契约与手写 schema 双写、守卫测试覆盖
- [ ] 实现阶段零契约漂移（以本文件为唯一裁决面）

## 10. 相关文档

- PRD：`docs/product/draft/20261130-review-module-optimization.md`（Issue #649）
- 同目录方案：backend / frontend / infra / qa 与 `spec-review-module-optimization-api.md`
- 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md`
- 规范：`docs/engineering/common-rules.md`（Domain Model Sync、契约先行）、`docs/engineering/backend-rules.md`
- 原始能力方案：`docs/product/draft/20261105-session-interaction-content-preview.md`（SessionReview 领域与侧边栏 Review 分区）
- 按需加载口径先例：`docs/product/draft/20261126-api-performance-optimization.md`（「已归档」无计数按需加载）
